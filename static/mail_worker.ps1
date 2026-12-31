param([Parameter(Mandatory=$true)][string]$ConfigPath,[string]$JobPath='')
$ErrorActionPreference='Stop'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Web.Extensions
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.IO.Compression.FileSystem
$workerRoot=Split-Path -Parent $ConfigPath
$helperPath=Join-Path $workerRoot 'mail_cdp_worker.cs'
Add-Type -Path $helperPath -ReferencedAssemblies @('System.dll','System.Core.dll','System.Net.Http.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll')
function Read-Protected([string]$Path) {
    $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($Path),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    return ([Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json)
}
function Write-Protected([string]$Path,$Value) {
    $bytes=[Text.Encoding]::UTF8.GetBytes(($Value|ConvertTo-Json -Depth 30 -Compress))
    $encrypted=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    [IO.File]::WriteAllBytes($Path,$encrypted)
}
$config=Read-Protected $ConfigPath
$origin=[Uri]$config.origin
if($origin.Scheme -ne 'https' -and -not $origin.IsLoopback){throw 'HTTPS required'}
function Api([string]$Action,$Body) {
    if($Action -eq 'poll' -and (Get-Command curl.exe -ErrorAction SilentlyContinue)){
        # Send the public worker ID separately. Keep the pairing token off the command line.
        $payload=$Body|ConvertTo-Json -Depth 30 -Compress
        $workerIdHeader='X-Mail-Worker-Id: '+$config.id
        $tokenHeader='X-Mail-Worker-Token: '+$config.token
        $OutputEncoding=[Text.Encoding]::ASCII
        # A comment absorbs any leading bytes added by the Windows native pipe.
        $headerInput=@('# TikFlow worker headers', $tokenHeader)
        $bodyFile=[IO.Path]::GetTempFileName()
        try {
            [IO.File]::WriteAllBytes($bodyFile,[Text.Encoding]::UTF8.GetBytes($payload))
            $reply=@($headerInput | curl.exe -q -sS --max-time 30 --header $workerIdHeader --header '@-' -H 'Content-Type: application/json' --data-binary ('@'+$bodyFile) --write-out '\n%{http_code}' ($config.origin+'/api/outlook-oauth/worker/poll'))
            if($LASTEXITCODE -ne 0){throw ('Worker poll curl exit '+$LASTEXITCODE)}
        } finally {
            Remove-Item -LiteralPath $bodyFile -Force -ErrorAction SilentlyContinue
        }
        $raw=($reply -join "`n") -split '\n(?=\d{3}$)',2
        if($raw.Count -ne 2){throw 'Invalid worker poll response'}
        if($raw[1] -eq '403'){throw (New-Object UnauthorizedAccessException('Worker revoked or rejected (HTTP 403)'))}
        if($raw[1] -ne '200'){throw ('Worker poll HTTP '+$raw[1])}
        return ($raw[0]|ConvertFrom-Json)
    }
    try {
        return Invoke-RestMethod -UseBasicParsing -Uri ($config.origin+'/api/outlook-oauth/worker/'+$Action) -Method Post -Headers @{'X-Mail-Worker-Token'=$config.token;'X-Mail-Worker-Id'=$config.id} -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($Body|ConvertTo-Json -Depth 30 -Compress))) -TimeoutSec 30
    } catch {
        if($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 403){throw (New-Object UnauthorizedAccessException('Worker revoked'))}
        throw
    }
}
function Stop-OwnedProcess($Process) {
    try { if(-not $Process.HasExited){$p=Start-Process -FilePath taskkill.exe -WindowStyle Hidden -ArgumentList @('/PID',[string]$Process.Id,'/T','/F') -PassThru -Wait} } catch {}
}
if(-not $JobPath) {
    $mutex=New-Object Threading.Mutex($false,('Local\TikFlowMailWorker-'+$config.id))
    if(-not $mutex.WaitOne(0)){exit}
    $children=@{}
    $connectionLog=Join-Path $workerRoot 'connection.log'
    $connected=$false
    [IO.File]::WriteAllText((Join-Path $workerRoot 'worker.pid'),[string]$PID)
    try {
        while(-not (Test-Path -LiteralPath (Join-Path $workerRoot 'stop.flag'))) {
            foreach($pending in @(Get-ChildItem -LiteralPath $workerRoot -Filter 'result-*.bin')){
                try {
                    $resultBody=Read-Protected $pending.FullName
                    $null=Api 'event' $resultBody
                    Remove-Item -LiteralPath $pending.FullName -Force
                } catch {
                    if($_.Exception -is [UnauthorizedAccessException]){throw}
                }
            }
            foreach($id in @($children.Keys)){
                if($children[$id].process.HasExited){Remove-Item -LiteralPath $children[$id].path -Force -ErrorAction SilentlyContinue;$children.Remove($id)}
            }
            try {
                $reply=Api 'poll' @{name=$env:COMPUTERNAME;active=@($children.Keys);manual_oauth=$true;manual_recovery_code=$true;progressive_oauth=$true;tray_device=$env:TIKFLOW_MAIL_TRAY_DEVICE}
                if(-not $connected){
                    [IO.File]::WriteAllText($connectionLog,('Web connected at '+[DateTime]::UtcNow.ToString('o')))
                    $connected=$true
                }
                foreach($id in @($reply.cancel)) { if($children.ContainsKey($id)){Stop-OwnedProcess $children[$id].process} }
                foreach($job in @($reply.jobs)) {
                    if($null -eq $job -or $children.ContainsKey([string]$job.id)){continue}
                    $slot=0
                    $usedSlots=@($children.Values | ForEach-Object {$_.slot})
                    while($slot -in $usedSlots){$slot++}
                    $payload=@{job=$job;runtime=$reply.runtime;window_slot=$slot}
                    $path=Join-Path $workerRoot ('job-'+$job.id+'.bin')
                    Write-Protected $path $payload
                    $childArguments=@('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',('"'+$PSCommandPath+'"'),'-ConfigPath',('"'+$ConfigPath+'"'),'-JobPath',('"'+$path+'"'))
                    $proc=Start-Process powershell.exe -WindowStyle Hidden -ArgumentList $childArguments -PassThru
                    $children[[string]$job.id]=@{process=$proc;path=$path;slot=$slot}
                }
            } catch { # Keep authorized jobs alive through temporary network outages.
                $connected=$false
                if($_.Exception -is [UnauthorizedAccessException]){
                    [IO.File]::WriteAllText($connectionLog,('Web rejected worker at '+[DateTime]::UtcNow.ToString('o')+' (HTTP 403)'))
                    Write-Warning 'Web rejected worker (HTTP 403). See connection.log.'
                    break
                }
                $detail=$_.Exception.GetType().Name
                if($_.Exception.Response){$detail+=' HTTP '+[int]$_.Exception.Response.StatusCode}
                if($_.Exception.Message -match '^Worker poll (?:HTTP|curl exit) \d+$'){$detail=$_.Exception.Message}
                [IO.File]::WriteAllText($connectionLog,('Web connection unavailable at '+[DateTime]::UtcNow.ToString('o')+' ('+$detail+')'))
            }
            Start-Sleep -Milliseconds 1000
        }
    } finally {foreach($entry in $children.Values){Stop-OwnedProcess $entry.process};$mutex.ReleaseMutex();$mutex.Dispose();Remove-Item -LiteralPath (Join-Path $workerRoot 'worker.pid') -Force -ErrorAction SilentlyContinue}
    exit
}

$payload=Read-Protected $JobPath
$job=$payload.job
$script:lastLog=''
# Claiming the job has just refreshed its heartbeat on the server.
$script:lastHeartbeat=[DateTime]::UtcNow
function Event([string]$Kind,[string]$Text='',$Extra=@{}) {
    $body=@{job_id=$job.id;lease=$job.lease;kind=$Kind;text=$Text}
    foreach($key in $Extra.Keys){$body[$key]=$Extra[$key]}
    $result=Api 'event' $body
    if($result.cancel){throw (New-Object OperationCanceledException('Cancelled by web'))}
    return $result
}
function Stage([string]$Text) {
    if($Text -ne $script:lastLog){
        try{$null=Event 'log' $Text;$script:lastLog=$Text}
        catch{
            if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            # A temporary status-upload outage must not close the login page.
        }
    }
}
function Heartbeat {
    if(([DateTime]::UtcNow-$script:lastHeartbeat).TotalSeconds -ge 2){
        $script:lastHeartbeat=[DateTime]::UtcNow
        try{$null=Event 'heartbeat'}
        catch{
            if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            # Parent polling still owns cancellation; retry this heartbeat later.
        }
    }
}
function Ensure-Browser {
    $root=Join-Path $env:LOCALAPPDATA ('TikFlowUploader\fingerprint-chromium\runtime\'+$payload.runtime.version+'\browser')
    $lock=New-Object Threading.Mutex($false,'Local\TikFlowMailChromiumInstall148')
    while(-not $lock.WaitOne(1000)){Heartbeat}
    try {
        $exe=Get-ChildItem -LiteralPath $root -Filter chrome.exe -Recurse -ErrorAction SilentlyContinue|Select-Object -First 1
        if($exe){return $exe.FullName}
        Stage ([regex]::Unescape('\u0110ang t\u1ea3i Chromium tr\u00ean m\u00e1y kh\u00e1ch (ch\u1ec9 l\u1ea7n \u0111\u1ea7u)'))
        $zip=Join-Path $workerRoot 'chromium.zip'
        $client=New-Object Net.WebClient
        try {
            $download=$client.DownloadFileTaskAsync([Uri]$payload.runtime.url,$zip)
            while(-not $download.IsCompleted){Heartbeat;Start-Sleep -Milliseconds 500}
            $null=$download.GetAwaiter().GetResult()
        } finally {$client.Dispose()}
        if((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower() -ne $payload.runtime.sha256){throw 'Chromium SHA256 mismatch'}
        Stage ([regex]::Unescape('\u0110ang gi\u1ea3i n\u00e9n Chromium \u0111\u00e3 ki\u1ec3m tra tr\u00ean m\u00e1y kh\u00e1ch'))
        $staging=$root+'.staging-'+[Guid]::NewGuid().ToString('N')
        New-Item -ItemType Directory -Force -Path $staging|Out-Null
        [IO.Compression.ZipFile]::ExtractToDirectory($zip,$staging)
        if(-not (Get-ChildItem -LiteralPath $staging -Filter chrome.exe -Recurse|Select-Object -First 1)){throw 'Incomplete Chromium archive'}
        Move-Item -LiteralPath $staging -Destination $root
        Remove-Item -LiteralPath $zip -Force
        $exe=Get-ChildItem -LiteralPath $root -Filter chrome.exe -Recurse|Select-Object -First 1
        if(-not $exe){throw 'Chromium executable missing'}
        return $exe.FullName
    } finally {$lock.ReleaseMutex();$lock.Dispose()}
}
function Cdp($Session,[string]$Method,$Parameters=@{}) {
    return $Session.SendAsync($Method,$Parameters,15000).GetAwaiter().GetResult()
}
function Evaluate($Session,[string]$Expression,[int]$TimeoutMs=10000) {
    $text=$Session.EvalJsonAsync($Expression,$TimeoutMs).GetAwaiter().GetResult()
    if($text){return ($text|ConvertFrom-Json)}
    return $null
}
function Probe($Session,[int]$TimeoutMs=10000) {
    $expr=@'
JSON.stringify((()=>{const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&parseFloat(s.opacity||'1')>0&&!e.closest('[aria-hidden="true"]')};const inputs=[...document.querySelectorAll("input")],buttons=[...document.querySelectorAll("button,input[type=submit],input[type=button],a,[role=button],[role=listitem],li")];const point=(e,group)=>{const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,group,index:(group==="input"?inputs:buttons).indexOf(e),nestedAction:group==="button"&&!!e.querySelector("button,a,[role=button]")}};return{url:location.href,body:(document.body?.innerText||'').slice(0,24000),inputs:inputs.filter(e=>visible(e)&&!['hidden','submit','button','checkbox','radio'].includes(e.type)).map(e=>({...point(e,'input'),type:e.type,id:e.id,name:e.name,label:(e.getAttribute('aria-label')||e.placeholder||'').trim(),placeholder:(e.placeholder||'').trim(),auto:e.autocomplete,inputMode:e.inputMode,disabled:Boolean(e.disabled),max:e.maxLength})),buttons:buttons.filter(visible).map(e=>({...point(e,'button'),text:(e.innerText||e.value||e.getAttribute('aria-label')||'').trim(),id:e.id,disabled:Boolean(e.disabled)||e.getAttribute('aria-disabled')==='true'}))}})())
'@
    return Evaluate $Session $expr $TimeoutMs
}
function Drain-OAuthCallback($Session) {
    if(-not $Session -or -not ($Session.PSObject.Methods.Match('DrainEventsJson').Count -or $Session.GetType().GetMethod('DrainEventsJson'))){return}
    $raw=$null
    try{$raw=$Session.DrainEventsJson()}catch{return}
    if(-not $raw){return}
    $events=@($raw|ConvertFrom-Json)
    foreach($event in $events){
        if($event -and $event.method -eq 'Fetch.requestPaused'){
            $script:oauthCallbackUrl=[string]$event.params.request.url
            try{$null=Cdp $Session 'Fetch.fulfillRequest' @{requestId=$event.params.requestId;responseCode=200;responseHeaders=@(@{name='Content-Type';value='text/html'});body=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('<h3>OAuth authorization received. Returning result to TikFlow.</h3>'))}}catch{}
        }
    }
}
function Is-TransientCdpError($ErrRecord) {
    if(-not $ErrRecord){return $false}
    $cause=$ErrRecord.Exception
    while($cause){
        if($cause -is [TimeoutException] -or $cause -is [Threading.Tasks.TaskCanceledException] -or $cause -is [Net.WebSockets.WebSocketException]){return $true}
        if([string]$cause.Message -match 'CDP timeout|CDP error|Execution context was destroyed|Cannot find context|Inspected target navigated or closed|Target closed'){return $true}
        $cause=$cause.InnerException
    }
    return $false
}
function Resolve-MailElement($Session,$Element,[bool]$Focus=$false) {
    if(-not $Element){return $null}
    if(-not $Element.group){return $Element}
    $ref=@{group=$Element.group;index=$Element.index;id=$Element.id;text=$Element.text;type=$Element.type;name=$Element.name;focus=$Focus}|ConvertTo-Json -Compress
    return Evaluate $Session ('JSON.stringify((()=>{const ref='+$ref+';
        const selector=ref.group==="input"?"input":"button,input[type=submit],input[type=button],a,[role=button],[role=listitem],li";
        const e=document.querySelectorAll(selector)[ref.index];
        if(!e||e.id!==ref.id||e.disabled||e.getAttribute("aria-disabled")==="true"||!e.getClientRects().length||getComputedStyle(e).visibility!=="visible")return null;
        if(ref.group==="input"){
            if(e.type!==ref.type||e.name!==ref.name||e.readOnly)return null;
        }else if((e.innerText||e.value||e.getAttribute("aria-label")||"").trim()!==ref.text)return null;
        e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
        if(ref.focus){e.focus();try{e.select()}catch(_){}return document.activeElement===e?{focused:true}:null;}
        const rect=e.getBoundingClientRect();
        const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
        const hit=document.elementFromPoint(x,y);
        return hit&&(hit===e||e.contains(hit))?{x,y}:null;
    })())')
}
function Click($Session,$Element) {
    $point=Resolve-MailElement $Session $Element
    if($point){$null=$Session.ClickPointAsync([double]$point.x,[double]$point.y).GetAwaiter().GetResult();Start-Sleep -Milliseconds 250}
}
function Fill($Session,$Element,[string]$Value) {
    if(-not $Element){return}
    if($Element.group){
        if(-not (Resolve-MailElement $Session $Element $true)){return}
    }else{
        Click $Session $Element
        $null=Cdp $Session 'Input.dispatchKeyEvent' @{type='keyDown';key='a';code='KeyA';windowsVirtualKeyCode=65;modifiers=2}
        $null=Cdp $Session 'Input.dispatchKeyEvent' @{type='keyUp';key='a';code='KeyA';windowsVirtualKeyCode=65;modifiers=2}
    }
    $null=Cdp $Session 'Input.insertText' @{text=$Value}
}
function Button($Probe,[string]$Pattern) {return @($Probe.buttons|Where-Object {$_.text -match $Pattern -and -not $_.disabled}|Select-Object -First 1)[0]}
function New-Tab([string]$Base,[string]$Url) {
    $page=Invoke-RestMethod -UseBasicParsing -Method Put -Uri ($Base+'/json/new?'+[Uri]::EscapeDataString($Url))
    $session=New-Object TikFlowMailHelper.CdpSession
    try{$null=$session.ConnectAsync($page.webSocketDebuggerUrl,12000).GetAwaiter().GetResult()}
    catch{$session.Dispose();throw}
    return $session
}
function Connect-InitialTab([string]$Base) {
    $pages=@(Invoke-RestMethod -UseBasicParsing -Uri ($Base+'/json/list')|Where-Object {$_.type -eq 'page' -and $_.webSocketDebuggerUrl})
    if($pages.Count -gt 0){
        $page=$pages[0]
        $session=New-Object TikFlowMailHelper.CdpSession
        try{$null=$session.ConnectAsync($page.webSocketDebuggerUrl,12000).GetAwaiter().GetResult()}
        catch{$session.Dispose();throw}
        return $session
    }
    return New-Tab $Base 'about:blank'
}
function Find-VerifiedEdge {
    foreach($base in @(${env:ProgramFiles(x86)},$env:ProgramFiles)){
        if(-not $base){continue}
        $candidate=Join-Path $base 'Microsoft\Edge\Application\msedge.exe'
        if(Test-Path -LiteralPath $candidate -PathType Leaf){
            $signature=Get-AuthenticodeSignature -LiteralPath $candidate
            if($signature.Status -eq 'Valid' -and $signature.SignerCertificate.Subject -match 'O=Microsoft Corporation'){
                return $candidate
            }
        }
    }
}
function Get-MailWindowBounds($Area,[int]$Slot,[bool]$Interactive) {
    $topInset=[Math]::Min(64,[Math]::Max(0,$Area.Height-360))
    if($Interactive){
        return @{x=($Area.X+24);y=($Area.Y+$topInset);width=[Math]::Min(1000,$Area.Width-48);height=[Math]::Min(800,$Area.Height-$topInset-24)}
    }
    $columns=[Math]::Max(1,[int][Math]::Floor($Area.Width / 625))
    $availableHeight=$Area.Height-$topInset
    $rows=[Math]::Max(1,[int][Math]::Floor($availableHeight / 360))
    $width=[int][Math]::Floor($Area.Width / $columns)
    $height=[int][Math]::Floor($availableHeight / $rows)
    $position=[Math]::Max(0,$Slot) % ($columns*$rows)
    $column=$position % $columns
    $row=[int][Math]::Floor($position / $columns)
    $y=$Area.Y+$topInset+$row*$height
    return @{x=($Area.X+$column*$width);y=$y;width=$width;height=$height}
}
function Start-ClientBrowser([string]$Executable,[string[]]$BrowserArguments) {
    try{return Start-Process -FilePath $Executable -ArgumentList $BrowserArguments -WindowStyle Normal -PassThru}
    catch{
        $errorRecord=$_
        $cause=$_.Exception;$nativeCode=0
        while($cause){if($cause -is [ComponentModel.Win32Exception]){$nativeCode=$cause.NativeErrorCode};$cause=$cause.InnerException}
        $blocked=$nativeCode -in @(577,1260,4551) -or $errorRecord.Exception.Message -match 'Application Control policy|blocked by group policy'
        if(-not $blocked){throw}
        $edge=Find-VerifiedEdge
        if(-not $edge){$script:failureCode='browser_policy_blocked';throw 'Application Control blocked Chromium; no verified Microsoft Edge fallback is installed'}
        Stage ([regex]::Unescape('Windows ch\u1eb7n Fingerprint Chromium; \u0111ang d\u00f9ng Microsoft Edge \u0111\u00e3 x\u00e1c th\u1ef1c tr\u00ean m\u00e1y kh\u00e1ch'))
        $script:activeBrowser='Microsoft Edge (Application Control fallback)'
        return Start-Process -FilePath $edge -ArgumentList $BrowserArguments -WindowStyle Normal -PassThru
    }
}
function Raise-LoginWindow($Browser,[bool]$Visible,[int]$Attempts=1) {
    if(-not $Visible -or -not $Browser){return}
    for($attempt=0;$attempt -lt $Attempts;$attempt++){
        try{
            if($Browser.HasExited -or [TikFlowMailHelper.LoginWindow]::BringForward($Browser)){return}
        }catch{return}
        if($attempt+1 -lt $Attempts){Start-Sleep -Milliseconds 80}
    }
}
function Code-Inputs($Probe) {
    $namedDigits=@($Probe.inputs|Where-Object {$_.id -match '^codeEntry-\d+$' -or $_.label -match '^Enter code digit \d+$'})
    if($namedDigits.Count -eq 6){return $namedDigits}
    $digits=@($Probe.inputs|Where-Object {$_.max -eq 1 -and $_.type -in @('text','tel','number','')})
    if($digits.Count -eq 6){return $digits}
    $bodyText=[string]$Probe.body
    $isCodeScreen=($bodyText -match 'enter (?:your |the )?(?:security |verification )?code|security code|code we (?:just )?sent|nh\u1eadp m\u00e3') -and ($bodyText -notmatch 'verify that this is your email|enter it below|complete the hidden part')
    $identified=@($Probe.inputs|Where-Object {-not $_.disabled -and $_.type -ne 'email' -and $_.id -notmatch 'proof-confirmation|i0116|iProofEmail' -and ($_.name -match 'otc|ott|code' -or $_.id -match 'otc|ott|code' -or $_.auto -eq 'one-time-code' -or $_.label -match 'verification code|security code|enter.*code|\bcode\b|m\u00e3 x\u00e1c minh|m\u00e3 b\u1ea3o m\u1eadt' -or $_.placeholder -match 'verification code|security code|enter.*code|\bcode\b|m\u00e3' -or $_.max -in @(6,7,8))}|Select-Object -First 1)
    if($identified.Count){return $identified}
    $textInputs=@($Probe.inputs|Where-Object {$_.type -in @('text','tel','number','') -and -not $_.disabled -and $_.id -notmatch 'proof-confirmation|i0116|iProofEmail'})
    if($isCodeScreen){
        if($textInputs.Count -ge 1){
            $labeledText=@($textInputs|Where-Object {$_.placeholder -match 'code|m\u00e3' -or $_.label -match 'code|m\u00e3'}|Select-Object -First 1)
            if($labeledText.Count){return $labeledText}
            return @($textInputs[0])
        }
        $anyEnabled=@($Probe.inputs|Where-Object {$_.type -ne 'password' -and -not $_.disabled})
        $anyLabeled=@($anyEnabled|Where-Object {$_.placeholder -match '\bcode\b|m\u00e3' -or $_.label -match '\bcode\b|m\u00e3'}|Select-Object -First 1)
        if($anyLabeled.Count){return $anyLabeled}
        if($anyEnabled.Count -eq 1){return @($anyEnabled[0])}
    }
    return @()

}
function Password-Matches($Session,[string]$Password) {
    if(-not $Password){return $false}
    $expected=$Password|ConvertTo-Json -Compress
    return (Evaluate $Session ('JSON.stringify((()=>{const e=[...document.querySelectorAll("input[type=password]")].find(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility==="visible"&&!e.disabled&&!e.readOnly});return !!e&&e.value==='+$expected+'})())')) -eq $true
}
function Fill-Password($Session,[string]$Password) {
    if(-not $Password){return $false}
    $field=Evaluate $Session 'JSON.stringify((()=>{const e=[...document.querySelectorAll("input[type=password]")].find(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility==="visible"&&!e.disabled&&!e.readOnly});if(!e)return null;const r=e.getBoundingClientRect();return {id:e.id,x:r.x+r.width/2,y:r.y+r.height/2}})())'
    if(-not $field){return $false}
    Fill $Session $field $Password
    Start-Sleep -Milliseconds 200
    if(Password-Matches $Session $Password){return $true}
    # The omnibox or a rerender can take focus from the field. In that case,
    # update the real input and notify the login form before checking again.
    $value=$Password|ConvertTo-Json -Compress
    $null=Evaluate $Session ('JSON.stringify((()=>{const e=[...document.querySelectorAll("input[type=password]")].find(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility==="visible"&&!e.disabled&&!e.readOnly});if(!e)return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+$value+');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));return true})())')
    Start-Sleep -Milliseconds 200
    return Password-Matches $Session $Password
}
function Submit-PasswordNext($Session,[string]$Password,[bool]$UseKeyboard=$false) {
    if(-not $Password){return $false}
    $expected=$Password|ConvertTo-Json -Compress
    $keyboard=if($UseKeyboard){'true'}else{'false'}
    $script=@'
JSON.stringify((()=>{
    if (!["login.live.com","login.microsoftonline.com"].includes(location.hostname) || location.protocol!=="https:") return false;
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility==="visible"&&!e.disabled&&e.getAttribute("aria-disabled")!=="true"};
    const field=[...document.querySelectorAll("input[type=password]")].find(visible);
    if (!field || field.value!==__EXPECTED_VALUE__) return false;
    const buttons=[...document.querySelectorAll("button,input[type=submit],input[type=button],[role=button]")]
        .filter(e=>visible(e)&&/^(next|sign in|continue|tiếp theo|tiếp tục|đăng nhập)$/i.test((e.innerText||e.value||e.getAttribute("aria-label")||"").trim()));
    const next=buttons.find(e=>field.form&&(e.form===field.form||field.form.contains(e))) || (buttons.length===1?buttons[0]:null);
    if (!next) return false;
    if (__USE_KEYBOARD__) {
        next.focus();
        return document.activeElement===next;
    }
    next.click();
    return true;
})())
'@
    # Replace the boolean placeholder before inserting data from the password.
    $script=$script.Replace('__USE_KEYBOARD__',$keyboard).Replace('__EXPECTED_VALUE__',$expected)
    if(-not (Evaluate $Session $script)){return $false}
    if($UseKeyboard){
        $null=Cdp $Session 'Input.dispatchKeyEvent' @{type='rawKeyDown';key=' ';code='Space';windowsVirtualKeyCode=32}
        $null=Cdp $Session 'Input.dispatchKeyEvent' @{type='keyUp';key=' ';code='Space';windowsVirtualKeyCode=32}
    }
    return $true
}
function Password-First($Session,$Probe,$Submitted,[string]$Password,[bool]$AllowEmailProof=$false) {
    $choice=Button $Probe '^(use your password|use password instead|sign in with (?:a |your )?password|s\u1eed d\u1ee5ng m\u1eadt kh\u1ea9u|nh\u1eadp m\u1eadt kh\u1ea9u)$'
    $input=@($Probe.inputs|Where-Object {$_.type -eq 'password'}|Select-Object -First 1)[0]
    $next=Button $Probe '^(next|sign in|continue|ti.p t.c|ti.p theo|dang nh.p)$'
    if($input -and -not $input.disabled -and -not (Password-Matches $Session $Password)){
        $Submitted.password=$false
        $Submitted.passwordFilled=$false
        if([int]$Submitted.passwordFillAttempts -ge 3 -or -not $Password){
            $script:passwordNeedsInspection=$true
            if($Password){
                Stage 'Worker có mật khẩu đã lưu nhưng Microsoft chưa nhận giá trị trong ô. Hãy nhập tay để tiếp tục.'
            }else{
                Stage 'Worker không nhận được mật khẩu từ bảng. Hãy nhập tay để tiếp tục.'
            }
            Start-Sleep -Milliseconds 700;return $true
        }
        Stage ([regex]::Unescape('\u0110ang \u0111i\u1ec1n v\u00e0 ki\u1ec3m tra \u0111\u00fang \u00f4 m\u1eadt kh\u1ea9u tr\u01b0\u1edbc khi b\u1ea5m Next'))
        $Submitted.passwordFillAttempts=[int]$Submitted.passwordFillAttempts+1
        if(-not (Fill-Password $Session $Password)){
            Start-Sleep -Milliseconds 350;return $true
        }
        $Submitted.passwordFilled=$true
        $script:passwordNeedsInspection=$false
    }
    if($Submitted.password){
        if(-not $input){$script:passwordNeedsInspection=$false;return $false}
        if($input.disabled -or -not $next -or ([DateTime]::UtcNow-$Submitted.passwordSentAt).TotalSeconds -lt 5){
            Stage ([regex]::Unescape('\u0110\u00e3 b\u1ea5m Next; \u0111ang ch\u1edd Microsoft x\u00e1c nh\u1eadn m\u1eadt kh\u1ea9u'))
            Start-Sleep -Milliseconds 350;return $true
        }
        if([int]$Submitted.passwordClicks -lt 2){
            if(-not (Password-Matches $Session $Password)){return $true}
            if(Submit-PasswordNext $Session $Password $true){
                Stage 'Trang mật khẩu chưa chuyển. Đã thử kích hoạt nút Next bằng bàn phím trong đúng tab.'
                $Submitted.passwordClicks=[int]$Submitted.passwordClicks+1
                $Submitted.passwordSentAt=[DateTime]::UtcNow
            }else{
                Start-Sleep -Milliseconds 500
            }
            return $true
        }
        $script:passwordNeedsInspection=$true
        Stage ([regex]::Unescape('Microsoft ch\u01b0a chuy\u1ec3n sau n\u00fat Next. Gi\u1eef nguy\u00ean tr\u00ecnh duy\u1ec7t \u0111\u1ec3 ki\u1ec3m tra; kh\u00f4ng nh\u1eadp l\u1ea1i pass ho\u1eb7c g\u1eedi l\u1eb7p li\u00ean t\u1ee5c.'))
        Start-Sleep -Milliseconds 700;return $true
    }
    if($input){
        # Filling can reflow the form or briefly disable Next. Never use the
        # button coordinates captured before filling the password.
        $fresh=Probe $Session
        $ready=Button $fresh '^(next|sign in|continue|ti.p t.c|ti.p theo|dang nh.p)$'
        if($ready -and (Submit-PasswordNext $Session $Password)){
            $Submitted.password=$true
            $Submitted.passwordSentAt=[DateTime]::UtcNow
            $Submitted.passwordClicks=1
            Stage 'Đã gửi Next trong tab đăng nhập Microsoft. Đang chờ trang chuyển.'
        }else{
            Stage ([regex]::Unescape('\u0110\u00e3 \u0111i\u1ec1n m\u1eadt kh\u1ea9u; \u0111ang ch\u1edd n\u00fat Next s\u1eb5n s\u00e0ng'))
            Start-Sleep -Milliseconds 350
        }
    }elseif($choice){
        Stage ([regex]::Unescape('\u0110ang ch\u1ecdn \u0111\u0103ng nh\u1eadp b\u1eb1ng m\u1eadt kh\u1ea9u; ch\u01b0a y\u00eau c\u1ea7u m\u00e3 email'))
        Click $Session $choice
    }else{
        $alternative=Button $Probe "^(other ways to sign in|sign.in options|sign in another way|use another (?:sign.in )?method|didn.t get a code\??)$"
        if(-not $alternative -and $AllowEmailProof){return $false}
        Stage ([regex]::Unescape('\u0110ang t\u00ecm c\u00e1ch \u0111\u0103ng nh\u1eadp b\u1eb1ng m\u1eadt kh\u1ea9u; ch\u01b0a nh\u1eadp mail kh\u00f4i ph\u1ee5c ho\u1eb7c xin m\u00e3'))
        if($alternative){Click $Session $alternative}else{Start-Sleep -Milliseconds 700}
    }
    # Always reprobe after a password action. Recovery is forbidden until the
    # password has been submitted and the password form is no longer visible.
    return $true
}
function Is-RecoveryMessage($Record) {
    return [string]$Record.from -match 'account-security-noreply' -and [string]$Record.subject -match 'single[- ]use code|security code|verify your|verification code|Microsoft\s*\u5e10\u6237\u5b89\u5168\u4ee3\u7801|Microsoft\s*\u5e33\u6236\u5b89\u5168\u4ee3\u78bc|m\u00e3 b\u1ea3o m\u1eadt|x\u00e1c minh'
}
function Recovery-DestinationMatches([string]$Label,[string]$Address) {
    $bullet=[string][char]0x2022
    $found=[regex]::Matches($Label,'[A-Za-z0-9._+*\u2022\-]+@[A-Za-z0-9.\-]+')
    foreach($item in $found){
        $escaped=[regex]::Escape($item.Value.TrimEnd('.')).Replace('\*','.*').Replace($bullet,'.*')
        $pattern='^'+$escaped+'$'
        if($Address -match $pattern){return $true}
    }
    return $false
}
function Select-RecoveryProofOption($Session,[string]$Address) {
    $result=@{changed=$false;matched=$false;selectedText=''}
    if(-not $Session -or -not $Address){return $result}
    $selects=@(Evaluate $Session 'JSON.stringify((()=>{const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none"};return [...document.querySelectorAll("select")].filter(e=>visible(e)&&!e.disabled).map((sel,selectIndex)=>({selectIndex,selectedIndex:sel.selectedIndex,options:[...sel.options].map((o,index)=>({index,text:(o.text||o.label||"").trim(),value:String(o.value||"")}))}))})())')
    $selectedTexts=@()
    foreach($sel in $selects){
        if(-not $sel -or -not $sel.options){continue}
        $opts=@($sel.options)
        $curOpt=@($opts|Where-Object {[int]$_.index -eq [int]$sel.selectedIndex}|Select-Object -First 1)[0]
        if($curOpt){
            if($curOpt.text){$selectedTexts+=[string]$curOpt.text}
            if((Recovery-DestinationMatches ([string]$curOpt.text) $Address) -or (Recovery-DestinationMatches ([string]$curOpt.value) $Address)){
                return @{changed=$false;matched=$true;selectedText=[string]$curOpt.text}
            }
        }
        foreach($opt in $opts){
            if((Recovery-DestinationMatches ([string]$opt.text) $Address) -or (Recovery-DestinationMatches ([string]$opt.value) $Address)){
                $si=[int]$sel.selectIndex
                $oi=[int]$opt.index
                $ov=([string]$opt.value)|ConvertTo-Json -Compress
                $switched=Evaluate $Session ('JSON.stringify((()=>{const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none"};const sel=[...document.querySelectorAll("select")].filter(e=>visible(e)&&!e.disabled)['+$si+'];if(!sel)return false;sel.selectedIndex='+$oi+';if('+$ov+'!=="")sel.value='+$ov+';sel.dispatchEvent(new Event("input",{bubbles:true}));sel.dispatchEvent(new Event("change",{bubbles:true}));return true})())')
                if($switched -eq $true){
                    return @{changed=$true;matched=$true;selectedText=[string]$opt.text}
                }
            }
        }
    }
    $result.selectedText=$selectedTexts -join "`n"
    return $result
}
function ProofEmail-Matches($Session,$Element,[string]$Address) {
    if(-not $Session -or -not $Element -or -not $Address){return $false}
    $expected=$Address.Trim().ToLowerInvariant()|ConvertTo-Json -Compress
    $ref=@{group=[string]$Element.group;index=[int]$Element.index;id=[string]$Element.id;type=[string]$Element.type;name=[string]$Element.name}|ConvertTo-Json -Compress
    return (Evaluate $Session ('JSON.stringify((()=>{const ref='+$ref+';const e=(ref.group==="input"?document.querySelectorAll("input")[ref.index]:null)||(ref.id?document.getElementById(ref.id):null);return !!e&&String(e.value||"").trim().toLowerCase()==='+$expected+'})())')) -eq $true
}
function Fill-ProofEmail($Session,$Element,[string]$Address) {
    if(-not $Session -or -not $Element -or -not $Address){return $false}
    $clean=$Address.Trim()
    Fill $Session $Element $clean
    Start-Sleep -Milliseconds 180
    if(ProofEmail-Matches $Session $Element $clean){return $true}
    $expectedRaw=$clean|ConvertTo-Json -Compress
    $expectedLower=$clean.ToLowerInvariant()|ConvertTo-Json -Compress
    $ref=@{group=[string]$Element.group;index=[int]$Element.index;id=[string]$Element.id;type=[string]$Element.type;name=[string]$Element.name}|ConvertTo-Json -Compress
    $setOk=Evaluate $Session ('JSON.stringify((()=>{const ref='+$ref+';const e=(ref.group==="input"?document.querySelectorAll("input")[ref.index]:null)||(ref.id?document.getElementById(ref.id):null);if(!e||e.disabled||e.readOnly)return false;e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+$expectedRaw+');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));e.dispatchEvent(new KeyboardEvent("keyup",{bubbles:true}));return String(e.value||"").trim().toLowerCase()==='+$expectedLower+'})())')
    Start-Sleep -Milliseconds 180
    return ($setOk -eq $true) -or (ProofEmail-Matches $Session $Element $clean)
}
function Find-FullRecoveryAddress($Rows,[string]$PrimaryAddress) {
    $label='(?im)^\s*(?:email(?:\s+(?:me\s+)?(?:a\s+)?(?:security\s+)?code)?|send\s+(?:a\s+)?code\s+(?:by|via)\s+e-?mail|recovery email|alternate email|e-mail|mail kh\u00f4i ph\u1ee5c|email kh\u00f4i ph\u1ee5c|g\u1eedi\s+m\u00e3\s+qua\s+e-?mail|enviar(?:me)?\s+(?:un\s+)?c\u00f3digo\s+(?:por\s+)?correo(?: electr\u00f3nico)?|envoyer\s+(?:un\s+)?code\s+par\s+e-?mail|code\s+per\s+e-?mail\s+(?:senden|erhalten)|\u30e1\u30fc\u30eb\u3067\u30b3\u30fc\u30c9\u3092\u9001\u4fe1|\u901a\u8fc7\u7535\u5b50\u90ae\u4ef6\u53d1\u9001\u4ee3\u7801|\uc774\uba54\uc77c\ub85c\s*\ucf54\ub4dc\s*\ubcf4\ub0b4\uae30)(?=\s|:|$)'
    $candidates=@(foreach($row in $Rows){
        $rowText=if($row -is [string]){$row}else{[string]$row.text}
        if($rowText.Length -gt 360 -or ($row.emailMethod -ne $true -and $rowText -notmatch $label)){continue}
        foreach($match in [regex]::Matches($rowText,'[\w.!#$%&''+*=?^{}|~\u2022\u2026\-]+@[\w.*\u2022\u2026\-]+')){
            $address=$match.Value.TrimEnd('.').ToLowerInvariant()
            if($address -and $address -ne $PrimaryAddress){$address}
        }
    })
    $unique=@($candidates|Sort-Object -Unique)
    if($unique.Count -eq 1 -and $unique[0] -match "^[A-Za-z0-9.!#`$%&'+=?^{}|~_-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$"){
        return $unique[0]
    }
    return ''
}
function Is-MicrosoftAccountNotice($Url) {
    return $Url.Scheme -eq 'https' -and $Url.Host -eq 'privacynotice.account.microsoft.com' -and $Url.AbsolutePath -match '^/notice/?$'
}
function Is-MicrosoftTermsNotice($Url) {
    return $Url.Scheme -eq 'https' -and $Url.Host -eq 'account.live.com' -and $Url.AbsolutePath -match '^/tou/accrue/?$'
}
function Advance-MicrosoftAccountNotice($Session,$Probe,$State) {
    if($State.clicks -ge 2 -or [DateTime]::UtcNow -lt $State.nextClick){return}
    if(-not (Is-MicrosoftAccountNotice ([Uri]$Probe.url))){return}
    $ok=Button $Probe '^(ok|okay|continue|tiếp tục|đồng ý)$'
    if($ok){
        Click $Session $ok
        $State.clicks++
        $State.nextClick=[DateTime]::UtcNow.AddSeconds(2)
    }
}
function Read-MicrosoftRecoveryAddress($Session,[string]$PrimaryAddress) {
    $null=Cdp $Session 'Page.navigate' @{url='https://account.live.com/proofs/manage/'}
    $expires=[DateTime]::UtcNow.AddSeconds(35)
    $noticeState=@{clicks=0;nextClick=[DateTime]::MinValue}
    $noticeSeen=$false
    $previous=''
    do {
        Heartbeat
        try {
        $page=Evaluate $Session @'
JSON.stringify((()=>{
    const empty = {rows: []};
    if (location.protocol === 'https:' && location.hostname === 'privacynotice.account.microsoft.com' &&
        /^\/notice\/?$/i.test(location.pathname)) return {notice:true, rows:[]};
    if (location.protocol !== 'https:' ||
        !['account.live.com','account.microsoft.com'].includes(location.hostname) ||
        !/^\/proofs\/manage(?:\/additional)?\/?$/i.test(location.pathname)) return empty;
    const main = document.body;
    if (!main) return empty;
    const heading = [...main.querySelectorAll('h1,h2,h3,h4,[role=heading]')].find(element =>
        /ways to prove who you are|ways to verify/i.test(element.textContent || ''));
    const visible = element => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' &&
            !element.closest('[aria-hidden="true"]');
    };
    const address = /[^\s@]+@[^\s@]+\.[^\s@]+/u;
    const emailMarker = '[data-proof-type="email" i], [data-method-type="email" i], [data-icon-name="mail" i], [data-icon-name="email" i], [data-testid*="email-proof" i], svg[data-icon="mail" i], svg[data-icon="envelope" i]';
    const accordion = '[aria-expanded], summary';
    const rowSelector = 'tr, li, [role=row], [role=listitem]';
    const matches = new Map();
    const compactText = element => {
        const value = element.innerText?.trim();
        return value && value.length <= 360 && address.test(value) && visible(element) ? value : '';
    };
    const proofLabel = /^(?:email(?:\s+(?:me\s+)?(?:a\s+)?(?:security\s+)?code)?|send\s+(?:me\s+)?(?:a\s+)?code\s+(?:by|via|to)\s+e-?mail|gửi\s+mã\s+qua\s+e-?mail|recovery email|alternate email)$/iu;
    for (const element of main.querySelectorAll('span, div, p, label, button, [role=button]')) {
        const label = (element.innerText || '').trim().replace(/\s+/g, ' ');
        if (!proofLabel.test(label) || !visible(element)) continue;
        for (let row = element, depth = 0; row && row !== main && depth < 6; row = row.parentElement, depth++) {
            if (row.querySelectorAll(accordion).length > 1) break;
            const value = compactText(row);
            if (!value) continue;
            matches.set(row, {text:value, emailMethod:true});
            break;
        }
    }
    for (const expander of main.querySelectorAll(accordion)) {
        if (!visible(expander)) continue;
        let row = expander;
        for (let depth = 0; row && row !== main && depth < 4; depth++, row = row.parentElement) {
            const value = compactText(row);
            if (!value) continue;
            if (row !== expander && row.querySelectorAll(accordion).length > 1) break;
            const peers = [...(row.parentElement?.children || [])].some(sibling =>
                sibling !== row && visible(sibling) && (sibling.matches(accordion) || sibling.querySelector(accordion)));
            const marker = row.matches(emailMarker) || row.querySelector(emailMarker) || value.includes('\uE715');
            // Repeated proof controls identify a verification row even without a localized label or icon.
            if (!matches.has(row)) matches.set(row, {text:value, emailMethod:Boolean(marker || peers)});
            break;
        }
    }
    for (const element of main.querySelectorAll(rowSelector + ', article, div, button, [role=button]')) {
        if (matches.has(element) || element.querySelectorAll(accordion).length > 1) continue;
        const value = compactText(element);
        if (value) matches.set(element, {text:value, emailMethod:Boolean(element.matches(emailMarker) || element.querySelector(emailMarker) || value.includes('\uE715'))});
    }
    const emailRow = [...matches].find(([, detail]) => detail.emailMethod)?.[0];
    const emailControl = [...main.querySelectorAll(accordion)].find(element => {
        if (!visible(element)) return false;
        const label = (element.innerText || element.getAttribute('aria-label') || '').trim();
        return element.matches(emailMarker) || element.querySelector(emailMarker) ||
            /^\s*(?:e-?mail|recovery email|alternate email|send (?:me )?a code by e-?mail)\b/i.test(label);
    });
    const target = emailControl || emailRow;
    if (target) {
        const box = target.getBoundingClientRect();
        if (box.top < 0 || box.bottom > innerHeight) {
            target.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
        }
        if (target === emailControl && !emailRow && target.getAttribute('aria-expanded') === 'false') {
            target.click();
        }
    } else if (heading) {
        const scroller = document.scrollingElement;
        if (scroller && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2) {
            scroller.scrollBy({top: Math.max(120, Math.floor(innerHeight * 0.7)), behavior: 'instant'});
        }
    }
    return {rows:[...matches.values()]};
})())
'@
        if($page.notice){
            $previous=''
            if(-not $noticeSeen){
                $noticeSeen=$true
                $expires=[DateTime]::UtcNow.AddSeconds(60)
            }
            Stage 'Đang xử lý thông báo tài khoản Microsoft. Nếu còn thấy nút OK, bạn có thể bấm để tiếp tục.'
            Advance-MicrosoftAccountNotice $Session (Probe $Session) $noticeState
            Start-Sleep -Milliseconds 500
            continue
        }
        }catch{
            if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            $previous=''
            Start-Sleep -Milliseconds 500
            continue
        }
        $address=Find-FullRecoveryAddress $page.rows $PrimaryAddress
        if($address -and $address -ceq $previous){return $address}
        $previous=$address
        Start-Sleep -Milliseconds 500
    }while([DateTime]::UtcNow -lt $expires)
    return ''
}
function Recovery-ReceivedEpoch($Record) {
    $value=[string]$Record.createdAt
    $number=0.0
    if([double]::TryParse($value,[Globalization.NumberStyles]::Float,[Globalization.CultureInfo]::InvariantCulture,[ref]$number)){
        if($number -ge 1000000000000){$number=$number/1000}
        if($number -gt 0 -and $number -lt 253402300799){return [long][Math]::Floor($number)}
    }
    $stamp=[DateTimeOffset]::MinValue
    if($value -match '^\d{4}-\d{2}-\d{2}T' -and
        [DateTimeOffset]::TryParse($value,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeUniversal,[ref]$stamp)){
        return $stamp.ToUnixTimeSeconds()
    }
    return 0
}
function Newest-RecoveryRecord($Records,$Baseline,[DateTime]$Requested,[bool]$SecurityOnly=$false) {
    $since=([DateTimeOffset]$Requested).ToUnixTimeSeconds()
    # IDs exclude pre-existing mail. A two-second margin covers rounded HTTP
    # Date/createdAt clocks and transit time without reusing baseline mail.
    return @($Records|Where-Object {
        (Is-RecoveryMessage $_) -and (-not $SecurityOnly -or [string]$_.subject -notmatch 'single[- ]use code') -and $_.id -and -not $Baseline.ContainsKey([string]$_.id) -and (Recovery-ReceivedEpoch $_) -ge ($since-2)
    }|Sort-Object {Recovery-ReceivedEpoch $_} -Descending|Select-Object -First 1)
}
function Recovery-Time([DateTime]$Utc) {
    return $Utc.ToUniversalTime().AddHours(7).ToString('yyyy-MM-dd HH:mm:ss')+' VN'
}
function Extract-RecoveryCode($Payload) {
    $text=if($Payload -is [string]){$Payload}else{$Payload|ConvertTo-Json -Depth 20 -Compress}
    $text=$text -replace '(?is)<(style|script)\b[^>]*>.*?</\1>',' '
    $text=[Net.WebUtility]::HtmlDecode(($text -replace '<[^>]+>',' '))
    $match=[regex]::Match($text,'(?i)(?:your\s+single[- ]use\s+code\s+is|security\s+code(?:\s+is)?|verification\s+code(?:\s+is)?|\u5b89\u5168\u4ee3\u7801|\u5b89\u5168\u4ee3\u78bc|m\u00e3\s+b\u1ea3o\s+m\u1eadt)\s*[:\uff1a]?\s*(\d{4,8})(?!\d)')
    if($match.Success){return $match.Groups[1].Value}
    $text=$text -replace '"(?:id|createdAt|timestamp)"\s*:\s*(?:"[^"\\]*"|\d+)',''
    $codes67=@([regex]::Matches($text,'(?<!\d)\d{6,7}(?!\d)')|ForEach-Object {$_.Value}|Select-Object -Unique)
    if($codes67.Count -eq 1){return $codes67[0]}
    $codes=@([regex]::Matches($text,'(?<!\d)\d{4,8}(?!\d)')|ForEach-Object {$_.Value}|Select-Object -Unique)
    if($codes.Count -eq 1){return $codes[0]}
    return ''
}
function Submit-RecoveryCode($Session,$Probe,[string]$Code) {
    if($Code -notmatch '^\d{4,8}$'){return $false}
    $null=Cdp $Session 'Page.bringToFront'
    $boxes=@(Code-Inputs $Probe)
    if($boxes.Count -gt 1 -and $boxes.Count -eq $Code.Length -and $boxes[0].max -eq $Code.Length){Fill-CodeInput $Session $boxes[0] $Code}
    elseif($boxes.Count -gt 1 -and $boxes.Count -eq $Code.Length){for($di=0;$di -lt $Code.Length;$di++){Fill-CodeInput $Session $boxes[$di] ([string]$Code[$di])}}
    elseif($boxes.Count -eq 1){
        Fill $Session $boxes[0] $Code
        if($Session){
            $expected=$Code|ConvertTo-Json -Compress
            $ref=@{group=[string]$boxes[0].group;index=[int]$boxes[0].index;id=[string]$boxes[0].id;type=[string]$boxes[0].type;name=[string]$boxes[0].name}|ConvertTo-Json -Compress
            $hasValue=$false
            try{
                $hasValue=(Evaluate $Session ('JSON.stringify((()=>{const ref='+$ref+';const e=(ref.group==="input"?document.querySelectorAll("input")[ref.index]:null)||(ref.id?document.getElementById(ref.id):null);return !!e&&String(e.value||"").trim()==='+$expected+'})())') 3000) -eq $true
            }catch{
                if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            }
            if(-not $hasValue){
                try{
                    $hasValue=(Evaluate $Session ('JSON.stringify((()=>{const ref='+$ref+';const e=(ref.group==="input"?document.querySelectorAll("input")[ref.index]:null)||(ref.id?document.getElementById(ref.id):null);if(!e||e.disabled||e.readOnly)return false;e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+$expected+');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));e.dispatchEvent(new KeyboardEvent("keyup",{bubbles:true}));return String(e.value||"").trim()==='+$expected+'})())') 3000) -eq $true
                }catch{
                    if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
                }
            }
            $hasDrainEarly=[bool](Get-Command Drain-OAuthCallback -ErrorAction SilentlyContinue)
            if($hasDrainEarly){Drain-OAuthCallback $Session}
            if(-not $hasValue -and -not $script:oauthCallbackUrl){return $false}
        }
    }
    else{return $false}
    Start-Sleep -Milliseconds 250
    $hasDrain=[bool](Get-Command Drain-OAuthCallback -ErrorAction SilentlyContinue)
    if($hasDrain){Drain-OAuthCallback $Session}
    if($script:oauthCallbackUrl){return $true}
    try{
        $freshCodeProbe=Probe $Session 3000
        $codeNext=Button $freshCodeProbe '^(next|verify|continue|submit|ti.p t.c|ti.p theo|x.c minh)$'
        if($codeNext){
            Click $Session $codeNext
        }elseif(-not $freshCodeProbe -or -not $freshCodeProbe.url -or $freshCodeProbe.url -eq $Probe.url){
            $fallbackNext=Button $Probe '^(next|verify|continue|submit|ti.p t.c|ti.p theo|x.c minh)$'
            if($fallbackNext){Click $Session $fallbackNext}
        }
    }catch{
        if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
    }
    if($hasDrain){Drain-OAuthCallback $Session}
    return $true
}
function Fill-CodeInput($Session,$Element,[string]$Value) {
    if($Element.group){
        if(-not (Resolve-MailElement $Session $Element $true)){throw 'OTP input could not be focused'}
        $null=Cdp $Session 'Input.insertText' @{text=$Value}
        Start-Sleep -Milliseconds 150
        return
    }
    $id=[string]$Element.id|ConvertTo-Json -Compress
    $point=@{x=$Element.x;y=$Element.y}|ConvertTo-Json -Compress
    $focused=Evaluate $Session ('JSON.stringify((()=>{const p='+$point+';const e=document.getElementById('+$id+')||document.elementFromPoint(p.x,p.y);if(!(e instanceof HTMLInputElement))return false;e.focus();e.select();return document.activeElement===e})())')
    if(-not $focused){throw 'OTP input could not be focused'}
    # Microsoft handles Ctrl+A across the OTP group. Select this input directly
    # so clearing digit N cannot reset digits 1..N-1.
    $null=Cdp $Session 'Input.insertText' @{text=$Value}
    Start-Sleep -Milliseconds 150
}
function Show-RecoveryInbox($Session) {
    $null=Evaluate $Session ('JSON.stringify((()=>{
        if(location.origin!=="https://fviainboxes.com"&&location.origin!=="https://www.fviainboxes.com")return false;
        const title=[...document.querySelectorAll("h1,h2,h3,h4,[role=heading]")].find(e=>
            e.getClientRects().length&&/^(?:inbox|messages|email list)$/i.test(e.textContent.trim()));
        if(title){
            const r=title.getBoundingClientRect();
            if(r.top<0||r.bottom>innerHeight)title.scrollIntoView({block:"start",behavior:"instant"});
        }else{
            const scroller=document.scrollingElement;
            if(scroller&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight-2)
                scroller.scrollBy({top:Math.max(120,Math.floor(innerHeight*0.7)),behavior:"instant"});
        }
        return true;
    })())')
}
function Recovery-Item($Session,[string]$Subject) {
    $encoded=$Subject|ConvertTo-Json -Compress
    return Evaluate $Session ('JSON.stringify((()=>{
        const subject='+$encoded+';
        const e=[...document.querySelectorAll("[role=listitem],li,button,a,p,span,div")].find(e=>
            e.textContent.trim()===subject&&e.getClientRects().length&&getComputedStyle(e).visibility==="visible");
        if(!e)return null;
        const row=e.closest("button,a,[role=button],[role=listitem],li")||e;
        e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
        const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        const hit=document.elementFromPoint(x,y);
        return hit&&(hit===row||row.contains(hit))?{x,y}:null;
    })())')
}
$script:recoveryCache=@{}
function Update-RecoveryCache($Session) {
    $key=[string]$Session.GetHashCode()
    if(-not $script:recoveryCache.ContainsKey($key)){$script:recoveryCache[$key]=@{pending=@{};records=@();messages=@{}}}
    $cache=$script:recoveryCache[$key]
    foreach($event in ($Session.DrainEventsJson()|ConvertFrom-Json)){
        $rid=[string]$event.params.requestId
        if($event.method -eq 'Network.responseReceived' -and $event.params.response.url -match '/messages?\?'){
            $cache.pending[$rid]=@{url=[string]$event.params.response.url;finished=$false;at=[DateTime]::UtcNow}
        }elseif($event.method -eq 'Network.loadingFinished' -and $cache.pending.ContainsKey($rid)){$cache.pending[$rid].finished=$true}
        elseif($event.method -eq 'Network.loadingFailed'){$cache.pending.Remove($rid)}
    }
    foreach($rid in @($cache.pending.Keys)){
        $pending=$cache.pending[$rid]
        if(([DateTime]::UtcNow-$pending.at).TotalSeconds -gt 25){$cache.pending.Remove($rid);continue}
        if(-not $pending.finished){continue}
        try{
            $response=Cdp $Session 'Network.getResponseBody' @{requestId=$rid}
            $text=[string]$response['body']
            if($response['base64Encoded']){$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text))}
            $data=$text|ConvertFrom-Json
            if($pending.url -match '/messages\?'){$cache.records=@($data.result);$cache.recordsUrl=$pending.url}
            else{
                $messageId=[Web.HttpUtility]::ParseQueryString(([Uri]$pending.url).Query)['id']
                if($messageId){$cache.messages[$messageId]=$data}
            }
            $cache.pending.Remove($rid)
        }catch{ # Keep completed requests and retry; responseReceived can precede body availability.
        }
    }
    return $cache
}
function Recovery-Records($Session,[string]$Part) {
    try{
        $inbox=Recovery-Api $Session '/messages' @{username=$Part;domain='fviainboxes.com'}
        return @($inbox.result)
    }catch{}
    $cache=Update-RecoveryCache $Session
    if($cache.recordsUrl -like ('*'+[Uri]::EscapeDataString($Part)+'*')){return $cache.records}
    return @()
}
$script:recoveryClocks=@{}
function Recovery-RequestTime($Session) {
    $key=[string]$Session.GetHashCode()
    if($script:recoveryClocks.ContainsKey($key)){
        $clock=$script:recoveryClocks[$key]
        return $clock.server.Add(([DateTime]::UtcNow-$clock.sampled))
    }
    return [DateTime]::UtcNow
}
function Recovery-Api($Session,[string]$Path,$Query) {
    if($Path -notin @('/messages','/message')){throw 'Unexpected recovery endpoint'}
    $pairs=($Query.GetEnumerator()|ForEach-Object {[Uri]::EscapeDataString($_.Key)+'='+[Uri]::EscapeDataString([string]$_.Value)}) -join '&'
    $resource=($Path+'?'+$pairs)|ConvertTo-Json -Compress
    $reply=Evaluate $Session ('(async()=>{if(location.origin!=="https://fviainboxes.com"&&location.origin!=="https://www.fviainboxes.com")throw Error("Unexpected recovery origin");const r=await fetch('+$resource+',{cache:"no-store",credentials:"same-origin"});if(!r.ok)throw Error("Recovery request failed: "+r.status);const payload=await r.json();const stamp=Date.parse(r.headers.get("date")||"");return JSON.stringify({__tfMailPayload:payload,serverEpoch:Number.isFinite(stamp)?Math.floor(stamp/1000):null})})()')
    if($reply -and $reply.PSObject.Properties.Name -contains '__tfMailPayload'){
        if($null -ne $reply.serverEpoch){$script:recoveryClocks[[string]$Session.GetHashCode()]=@{server=[DateTimeOffset]::FromUnixTimeSeconds([long]$reply.serverEpoch).UtcDateTime;sampled=[DateTime]::UtcNow}}
        return $reply.__tfMailPayload
    }
    return $reply
}
function Open-RecoveryTab($Session,$CdpBase,[ref]$RecoverySessionRef,[ref]$BaselineRef,[string]$Address,[datetime]$CodeRequestedAt) {
    $part=$Address.Split('@')[0]
    if($RecoverySessionRef.Value){
        try{$RecoverySessionRef.Value.Dispose()}catch{}
        $RecoverySessionRef.Value=$null
    }
    $BaselineRef.Value=@{}
    $tab=New-Tab $CdpBase 'https://fviainboxes.com/'
    $null=Cdp $tab 'Network.enable'
    $until=[DateTime]::UtcNow.AddSeconds(20)
    $recIn=$null
    do{$rp=Probe $tab;$recIn=@($rp.inputs|Where-Object {$_.type -in @('text','email')}|Select-Object -First 1)[0];if($recIn){break};Start-Sleep -Milliseconds 400;Heartbeat}while([DateTime]::UtcNow -lt $until)
    if(-not $recIn){throw 'Recovery mailbox UI unavailable'}
    Fill $tab $recIn $part
    Click $tab (Button $rp 'Get Email|Refresh')
    Start-Sleep -Seconds 2
    foreach($record in @(Recovery-Records $tab $part)){
        if((Recovery-ReceivedEpoch $record) -lt ([DateTimeOffset]$CodeRequestedAt).ToUnixTimeSeconds()-5){$BaselineRef.Value[[string]$record.id]=$true}
    }
    $RecoverySessionRef.Value=$tab
    $null=Cdp $Session 'Page.bringToFront'
}
function Remove-OldRecoveryProof($Session,[string]$OldAddress,[string]$NewAddress) {
    $oldJson=$OldAddress|ConvertTo-Json -Compress
    $newJson=$NewAddress|ConvertTo-Json -Compress
    return Evaluate $Session ('JSON.stringify((()=>{const oldMail='+$oldJson+'.toLowerCase(),newMail='+$newJson+'.toLowerCase();const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none"};const getTxt=e=>(e.innerText||e.value||e.getAttribute("aria-label")||"").trim();const scrollClick=e=>{e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});e.click()};const rmRe=/^(remove|xóa|gỡ)$/i;const btnSel="button,a,[role=button],input[type=button],input[type=submit]";const modal=[...document.querySelectorAll(".proof-removal-modal,.modal-dialog,[role=dialog],.ms-Dialog,[aria-modal=true]")].find(visible);if(modal){const ack=modal.querySelector("#RemoveAcknowledgement,input[type=checkbox]");if(ack&&!ack.checked){scrollClick(ack);return "checked_ack"}const act=[...modal.querySelectorAll("#iBtn_action,"+btnSel)].find(e=>visible(e)&&!e.disabled&&(e.id==="iBtn_action"||/^(remove|schedule removal|delete|yes|confirm|ok|xóa|gỡ|có)$/i.test(getTxt(e))));if(act){scrollClick(act);return "confirmed"}}const emailExp=[...document.querySelectorAll("[id^=Email] [aria-expanded=false]")].filter(visible);if(emailExp.length){scrollClick(emailExp[0]);return "expanded"}const collapsed=[...document.querySelectorAll("[aria-expanded=false],summary")].filter(e=>{if(!visible(e))return false;const t=(e.innerText||e.getAttribute("aria-label")||"").toLowerCase();if(/authenticator|two-step|recovery code|passkey|password|phone|sms|\btext\b|\bapp\b|help|account manager|launcher/.test(t))return false;return t.includes("email")||t.includes("e-mail")||t.includes("@")});if(collapsed.length){scrollClick(collapsed[0]);return "expanded"}const emailRe=/[a-z0-9._+*\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i;const emailDivs=[...document.querySelectorAll("[id^=Email]")].filter(visible);for(const d of emailDivs){const txt=(d.innerText||"").toLowerCase();if(!emailRe.test(txt))continue;if(newMail&&txt.includes(newMail))continue;const rm=[...d.querySelectorAll("#Remove,"+btnSel)].find(e=>visible(e)&&rmRe.test(getTxt(e)));if(rm){scrollClick(rm);return "clicked_remove"}}const btns=[...document.querySelectorAll(btnSel)].filter(visible);const rmBtns=btns.filter(e=>rmRe.test(getTxt(e)));for(const rm of rmBtns){let cur=rm.parentElement;for(let k=0;k<10&&cur;k++){const cnt=[...cur.querySelectorAll(btnSel)].filter(b=>visible(b)&&rmRe.test(getTxt(b))).length;if(cnt>1)break;const txt=(cur.innerText||"").toLowerCase();if(emailRe.test(txt)){if(newMail&&txt.includes(newMail))break;scrollClick(rm);return "clicked_remove"}cur=cur.parentElement}}const hasAnyEmailRow=emailDivs.length>0||[...document.querySelectorAll("button,div,li,tr,[role=listitem],[role=row]")].some(e=>visible(e)&&e.innerText&&e.innerText.length<300&&emailRe.test(e.innerText));const scroller=document.scrollingElement||document.documentElement;if(!hasAnyEmailRow&&scroller&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight-20){const h=[...document.querySelectorAll("h1,h2,h3,div,span")].find(e=>/ways to prove who you are/i.test((e.innerText||"").trim()));if(h&&h.getBoundingClientRect().top>window.innerHeight*0.6){h.scrollIntoView({block:"start",behavior:"instant"})}else{scroller.scrollBy({top:300,behavior:"instant"})}return "scrolled"}return "none"})())')
}
$browser=$null;$proxy=$null;$session=$null;$recoverySession=$null
$manualOAuth=([string]$job.mode -eq 'manual_oauth')
$manualRecoveryCode=([string]$job.mode -in @('manual_recovery_code','progressive_oauth'))
$verifyOAuthAccount=$manualOAuth -or $manualRecoveryCode
$noSavedRecovery=-not ([string]$job.account.recovery_email).Trim()
$visibleLogin=[bool]$job.show_browser -or $verifyOAuthAccount -or $noSavedRecovery
$authorizedEmail=''
$discoveredRecovery=''
$acctEmailClean=([string]$job.account.email).Trim().ToLowerInvariant()
if($acctEmailClean -and -not $verifyOAuthAccount){
    $shaAcct=[Security.Cryptography.SHA256]::Create()
    $acctHash=([BitConverter]::ToString($shaAcct.ComputeHash([Text.Encoding]::UTF8.GetBytes($acctEmailClean)))).Replace('-','').ToLowerInvariant().Substring(0,24)
    $shaAcct.Dispose()
    $profileRoot=Join-Path (Join-Path (Split-Path -Parent $workerRoot) '_profiles') $acctHash
}else{
    $profileRoot=Join-Path $workerRoot ('profile-'+$job.id)
}
$ok=$false;$refresh='';$recovery=([string]$job.account.recovery_email).Trim()
$doChangeRecovery=([string]$job.mode -in @('change_recovery','change_both')) -and [bool]$job.new_recovery_email
$doChangePassword=([string]$job.mode -in @('change_password','change_both')) -and [bool]$job.new_password
$needOAuth=(-not $doChangeRecovery -and -not $doChangePassword) -or $doChangePassword
$readRecoveryAfterLogin=$verifyOAuthAccount -or ($noSavedRecovery -and -not $doChangeRecovery -and -not $doChangePassword)
$recoveryDone=-not $doChangeRecovery
$passwordChanged=-not $doChangePassword
$oldRecovery=$recovery
$newRecovery=[string]$job.new_recovery_email
$autoAddRecovery=([string]$job.auto_add_recovery_email).Trim()
if(-not $autoAddRecovery){
    if($recovery -and $recovery -match '@fviainboxes\.com$'){$autoAddRecovery=$recovery}
    elseif($acctEmailClean -and $acctEmailClean -match '@'){$autoAddRecovery=$acctEmailClean.Split('@')[0]+'@fviainboxes.com'}
}
$autoAddRecoveryActive=$false
$autoAddSubmitted=$false
$activePassword=[string]$job.account.password
$newPassword=[string]$job.new_password
$script:phase='runtime';$failureCode='';$failureLine=0;$failureType='';$browserExit=$null;$nativeError=$null
$script:activeBrowser="Fingerprint Chromium $($payload.runtime.version)"
try {
    try {
        $exe=Ensure-Browser
    } catch {
        $runtimeError=$_
        $exe=Find-VerifiedEdge
        if(-not $exe){throw $runtimeError}
        $script:activeBrowser='Microsoft Edge (Chromium runtime fallback)'
        Stage ([regex]::Unescape('Kh\u00f4ng chu\u1ea9n b\u1ecb \u0111\u01b0\u1ee3c Chromium; \u0111ang d\u00f9ng Microsoft Edge \u0111\u00e3 x\u00e1c th\u1ef1c tr\u00ean m\u00e1y kh\u00e1ch'))
    }
    $proxyArgument=''
    $raw=[string]$job.account.proxy
    if($raw){
        if($raw -match '^http://'){$u=[Uri]$raw;$hostName=$u.Host;$port=$u.Port;$auth=$u.UserInfo.Split(':',2);$userName=[Uri]::UnescapeDataString($auth[0]);$password=if($auth.Count -gt 1){[Uri]::UnescapeDataString($auth[1])}else{''}}
        elseif($raw -notmatch '://'){$parts=$raw.Split(':',4);if($parts.Count -lt 2){throw 'Invalid HTTP proxy'};$hostName=$parts[0];$port=[int]$parts[1];$userName=if($parts.Count -ge 4){$parts[2]}else{''};$password=if($parts.Count -ge 4){$parts[3]}else{''}}
        else{throw 'This client worker requires an HTTP proxy'}
        if($port -lt 1 -or $port -gt 65535){throw 'Invalid proxy port'}
        if($userName){$proxy=New-Object TikFlowMailHelper.LocalProxyForwarder($hostName,$port,$userName,$password);$proxyArgument='--proxy-server=http://127.0.0.1:'+$proxy.LocalPort}
        else{$proxyArgument='--proxy-server=http://'+$hostName+':'+$port}
    }
    $script:phase='browser_start'
    New-Item -ItemType Directory -Force -Path $profileRoot|Out-Null
    $activePort=Join-Path $profileRoot 'DevToolsActivePort'
    Remove-Item -LiteralPath $activePort -Force -ErrorAction SilentlyContinue
    $browserArguments=@(('--user-data-dir="'+$profileRoot+'"'),'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--no-first-run','--no-default-browser-check',
        '--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling',
        '--disable-features=CalculateNativeWinOcclusion','--hide-crash-restore-bubble')
    if($visibleLogin){
        Add-Type -AssemblyName System.Windows.Forms
        $bounds=Get-MailWindowBounds ([Windows.Forms.Screen]::PrimaryScreen.WorkingArea) ([int]$payload.window_slot) $verifyOAuthAccount
        $browserArguments+=@("--window-position=$($bounds.x),$($bounds.y)","--window-size=$($bounds.width),$($bounds.height)")
    }
    if($proxyArgument){$browserArguments+=$proxyArgument}
    if(-not $visibleLogin){$browserArguments+='--headless=new'}
    $browserArguments+='about:blank'
    $browser=Start-ClientBrowser $exe $browserArguments
    $until=[DateTime]::UtcNow.AddSeconds(20)
    while(-not (Test-Path -LiteralPath $activePort)){
        Heartbeat
        if($browser.HasExited){$browserExit=$browser.ExitCode;$failureCode='browser_exited';throw 'Client Chromium exited before CDP was ready'}
        if([DateTime]::UtcNow -gt $until){$failureCode='browser_start_timeout';throw 'Client Chromium did not start'}
        Start-Sleep -Milliseconds 250
    }
    $script:phase='cdp_connect'
    $port=0
    do {
        try{$port=[int]([IO.File]::ReadAllLines($activePort)[0])}catch{}
        if($port -gt 0 -and $port -le 65535){break}
        if([DateTime]::UtcNow -gt $until){throw 'Chromium control port file was not ready'}
        Heartbeat;Start-Sleep -Milliseconds 150
    }while($true)
    $cdpBase='http://127.0.0.1:'+$port
    do {
        try{$session=Connect-InitialTab $cdpBase;break}
        catch{if([DateTime]::UtcNow -gt $until){throw};Heartbeat;Start-Sleep -Milliseconds 300}
    }while($true)
    $script:phase='oauth_setup'
    $verifier='';$oauthState='';$query='';$nonce=''
    $scopes='openid offline_access https://graph.microsoft.com/Mail.Read'
    if($needOAuth){
        $rng=New-Object Security.Cryptography.RNGCryptoServiceProvider
        $bytes=New-Object byte[] 48;$rng.GetBytes($bytes);$verifier=[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
        $bytes=New-Object byte[] 32;$rng.GetBytes($bytes);$oauthState=[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
        if($readRecoveryAfterLogin){
            $rng.GetBytes($bytes);$nonce=[Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
            $scopes+=' profile email'
        }
        $rng.Dispose()
        $sha=[Security.Cryptography.SHA256]::Create();$challenge=[Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier))).TrimEnd('=').Replace('+','-').Replace('/','_');$sha.Dispose()
        $params=@{client_id=$job.client_id;redirect_uri='https://localhost';response_type='code';scope=$scopes;code_challenge=$challenge;code_challenge_method='S256';state=$oauthState;login_hint=$job.account.email;prompt='select_account'}
        if($readRecoveryAfterLogin){$params['nonce']=$nonce}
        if($verifyOAuthAccount){$params['prompt']='login'}
        $query=($params.GetEnumerator()|ForEach-Object {[Uri]::EscapeDataString($_.Key)+'='+[Uri]::EscapeDataString([string]$_.Value)}) -join '&'
    }
    $script:phase='microsoft_login'
    if($doChangeRecovery){
        if(-not $oldRecovery){$oldRecovery=([string]$job.account.email).Split('@')[0]+'@fviainboxes.com'}
        $recovery=$oldRecovery
        $null=Cdp $session 'Page.navigate' @{url='https://account.live.com/proofs/Manage?mkt=en-US'}
        Stage ([regex]::Unescape('\u0110ang m\u1edf trang b\u1ea3o m\u1eadt Microsoft \u0111\u1ec3 \u0111\u1ed5i mail kh\u00f4i ph\u1ee5c'))
    }elseif($doChangePassword){
        if(-not $oldRecovery){$oldRecovery=([string]$job.account.email).Split('@')[0]+'@fviainboxes.com'}
        $recovery=$oldRecovery
        $null=Cdp $session 'Page.navigate' @{url='https://account.live.com/password/change?mkt=en-US'}
        Stage ([regex]::Unescape('\u0110ang m\u1edf trang \u0111\u1ed5i m\u1eadt kh\u1ea9u Microsoft'))
    }else{
        $null=Cdp $session 'Fetch.enable' @{patterns=@(@{urlPattern='https://localhost*';requestStage='Request'})}
        $null=Cdp $session 'Page.navigate' @{url=('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?'+$query)}
        Stage ([regex]::Unescape('\u0110ang m\u1edf trang \u0111\u0103ng nh\u1eadp Microsoft tr\u00ean m\u00e1y kh\u00e1ch'))
        if($manualOAuth){Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n \u0111\u0103ng nh\u1eadp v\u00e0 c\u1ea5p quy\u1ec1n tr\u00ean Microsoft'))}
        if([string]$job.mode -eq 'progressive_oauth'){
            if($activePassword){Stage 'Đăng nhập tay · Worker đã nhận mật khẩu từ bảng.'}
            else{Stage 'Đăng nhập tay · Worker chưa nhận được mật khẩu từ bảng.'}
        }
    }
    if($visibleLogin){
        try{$null=Cdp $session 'Page.bringToFront'}catch{}
        Raise-LoginWindow $browser $true 8
    }
    $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
    $script:oauthCallbackUrl=''
    $submitted=@{};$recoverySteps=@{};$callback='';$baseline=@{};$lastRecovery=[DateTime]::UtcNow.AddMinutes(-1);$codeRequested=[DateTime]::UtcNow;$manualRecovery=$false
    $rcState=@{addedNew=$false;navigatedAdd=$false;addBtnClicks=0;checkedExpand=0;switchedToNew=$false;removeClicks=0;noneCount=0;lastAction=[DateTime]::UtcNow.AddSeconds(-10);nextClicks=0;nextClickedAt=[DateTime]::MinValue}
    $autoAddClicks=0;$autoAddClickedAt=[DateTime]::MinValue
    $pwState=@{submitted=$false;submittedAt=[DateTime]::MinValue;saveClicks=0}
    $loginNotice=@{clicks=0;nextClick=[DateTime]::MinValue}
    $loginNoticeSeen=$false
    $termsNoticeSeen=$false
    $termsNoticeClicked=$false
    while([DateTime]::UtcNow -lt $deadline){
        Heartbeat
        Drain-OAuthCallback $session
        if($script:oauthCallbackUrl){$callback=$script:oauthCallbackUrl}
        if($callback -and $recoveryDone -and $passwordChanged){
            $uri=[Uri]$callback;$qs=[Web.HttpUtility]::ParseQueryString($uri.Query)
            if($uri.Scheme -ne 'https' -or $uri.Host -ne 'localhost' -or $qs['state'] -cne $oauthState -or -not $qs['code']){throw 'OAuth callback validation failed'}
            Stage ([regex]::Unescape('\u0110ang nh\u1eadn token OAuth v\u1edbi quy\u1ec1n ch\u1ec9 \u0111\u1ecdc th\u01b0'))
            $tokenArgs=@{Uri='https://login.microsoftonline.com/consumers/oauth2/v2.0/token';Method='Post';UseBasicParsing=$true;TimeoutSec=30;Body=@{client_id=$job.client_id;redirect_uri='https://localhost';grant_type='authorization_code';code=$qs['code'];code_verifier=$verifier;scope=$scopes}}
            if($proxyArgument){$tokenArgs['Proxy']=$proxyArgument.Substring('--proxy-server='.Length)}
            $tokens=Invoke-RestMethod @tokenArgs
            if(-not $tokens.refresh_token){throw 'Microsoft did not grant offline access'}
            if($readRecoveryAfterLogin){
                $failureCode='oauth_account_mismatch'
                $idSegments=([string]$tokens.id_token).Split('.')
                if($idSegments.Count -ne 3){throw 'Microsoft ID token missing'}
                # The ID token comes directly from Microsoft's HTTPS token endpoint.
                $encoded=$idSegments[1].Replace('-','+').Replace('_','/')
                $encoded+='='*((4-$encoded.Length%4)%4)
                $claims=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) | ConvertFrom-Json
                $accountMatches=@($claims.email,$claims.preferred_username) -contains $acctEmailClean
                if($claims.nonce -cne $nonce -or $claims.aud -ne $job.client_id -or -not $accountMatches){throw 'Microsoft account does not match the selected mailbox'}
                $authorizedEmail=$acctEmailClean
                $failureCode=''
            }
            $graphArgs=@{Uri='https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=1&$select=id';UseBasicParsing=$true;TimeoutSec=25;Headers=@{Authorization=('Bearer '+$tokens.access_token)}}
            if($tokenArgs.ContainsKey('Proxy')){$graphArgs['Proxy']=$tokenArgs.Proxy}
            $mailCheck=Invoke-RestMethod @graphArgs
            if($null -eq $mailCheck.value){throw 'Mail.Read verification failed'}
            $refresh=[string]$tokens.refresh_token
            if($readRecoveryAfterLogin){
                Stage ([regex]::Unescape('\u0110ang xem mail kh\u00f4i ph\u1ee5c tr\u00ean trang b\u1ea3o m\u1eadt Microsoft'))
                try{
                    if($visibleLogin){
                        $null=Cdp $session 'Page.bringToFront'
                        Raise-LoginWindow $browser $true
                    }
                    $discoveredRecovery=Read-MicrosoftRecoveryAddress $session $authorizedEmail
                }
                catch{
                    if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
                }
                if(-not $discoveredRecovery){Stage ([regex]::Unescape('Microsoft kh\u00f4ng hi\u1ec7n r\u00f5 mail kh\u00f4i ph\u1ee5c; \u0111ang l\u01b0u OAuth2'))}
            }
            $ok=$true;break
        }
        if($verifyOAuthAccount -and $browser.HasExited){$failureCode='browser_closed';throw 'Microsoft login window closed'}
        try{
        try{$p=Probe $session}catch{Start-Sleep -Milliseconds 400;continue}
        $url=[Uri]$p.url
        if(Is-MicrosoftTermsNotice $url){
            if(-not $termsNoticeSeen){
                $termsNoticeSeen=$true
                $termsDeadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                if($termsDeadline -gt $deadline){$deadline=$termsDeadline}
                $null=Cdp $session 'Page.bringToFront'
                Raise-LoginWindow $browser $visibleLogin
                Stage 'Đang xử lý trang cập nhật điều khoản Microsoft.'
            }
            if(-not $termsNoticeClicked){
                $termsNext=Button $p '^(next|tiếp theo)$'
                if($termsNext){
                    Click $session $termsNext
                    $termsNoticeClicked=$true
                    Stage 'Đã bấm Next trên trang cập nhật điều khoản Microsoft.'
                }
            }
            Start-Sleep -Milliseconds 500
            continue
        }
        $termsNoticeSeen=$false
        $termsNoticeClicked=$false
        if(Is-MicrosoftAccountNotice $url){
            if(-not $loginNoticeSeen){
                $loginNoticeSeen=$true
                $noticeDeadline=[DateTime]::UtcNow.AddSeconds(60)
                if($noticeDeadline -gt $deadline){$deadline=$noticeDeadline}
            }
            Stage 'Đang xử lý thông báo tài khoản Microsoft. Nếu còn thấy nút OK, bạn có thể bấm để tiếp tục.'
            try { Advance-MicrosoftAccountNotice $session $p $loginNotice }
            catch {
                if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            }
            Start-Sleep -Milliseconds 500
            continue
        }
        $consentText=([string]$p.body).ToLowerInvariant()
        $isMicrosoftConsent=$url.Scheme -eq 'https' -and $url.Host -in @('account.live.com','login.live.com','login.microsoftonline.com') -and $url.AbsolutePath -match '/consent(?:/|$)' -and $consentText -match 'let this app access|permissions requested|cho ph.p .ng d.ng'
        if($isMicrosoftConsent){
            if($consentText -match 'send mail as|delete mail'){throw 'Consent exceeds Mail.Read'}
            if(-not $submitted.oauthConsent){
                $consentButton=Button $p '^(accept|yes|allow|ch.p nh.n|cho ph.p|c.)$'
                $consentPoint=Resolve-MailElement $session $consentButton
                if($consentPoint){
                    $submitted.oauthConsent=$true
                    $null=$session.ClickPointAsync([double]$consentPoint.x,[double]$consentPoint.y).GetAwaiter().GetResult()
                    Stage ([regex]::Unescape('\u0110ang x\u00e1c nh\u1eadn quy\u1ec1n OAuth ch\u1ec9 \u0111\u1ecdc th\u01b0'))
                }
            }
            Start-Sleep -Milliseconds 500
            continue
        }
        $submitted.oauthConsent=$false
        if($manualOAuth){
            Start-Sleep -Milliseconds 500
            continue
        }
        if($url.Host -and $url.Host -notmatch '(^|\.)(live\.com|microsoftonline\.com|microsoft\.com)$'){throw 'Login left Microsoft domains'}
        $body=([string]$p.body).ToLowerInvariant()
        if($submitted.code -and $body -match "that code is incorrect|that code didn't work|code has expired|m\u00e3 \u0111\u00f3 kh\u00f4ng ch\u00ednh x\u00e1c|m\u00e3 \u0111\u00f3 kh\u00f4ng c\u00f3 t\u00e1c d\u1ee5ng"){
            $manualRecovery=$true
        }
        if($manualRecovery){
            if(@(Code-Inputs $p).Count -gt 0){
                Stage ([regex]::Unescape('Microsoft b\u00e1o m\u00e3 sai. Gi\u1eef nguy\u00ean tr\u00ecnh duy\u1ec7t \u0111\u1ec3 ki\u1ec3m tra ho\u1eb7c nh\u1eadp tay; b\u1ea5m D\u1eebng L\u1ea1i tr\u00ean web \u0111\u1ec3 \u0111\u00f3ng.'))
                $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                Start-Sleep -Milliseconds 700;continue
            }
            $manualRecovery=$false
        }
        if($body -match 'account has been locked|account has been suspended|password is incorrect|that password is incorrect'){throw 'Microsoft rejected account access'}
        $passwordInput=@($p.inputs|Where-Object {$_.type -eq 'password'}|Select-Object -First 1)[0]
        # Recovery text can appear on the password page. Wait for an actual
        # verification prompt only after Microsoft has left the password form.
        $next=Button $p '^(next|sign in|continue|ti.p t.c|ti.p theo|dang nh.p|yes|accept|ch.p nh.n|c.)$'
        $codeBoxes=@(Code-Inputs $p)
        $codeInput=@($codeBoxes|Select-Object -First 1)[0]
        $identityProof=$url.AbsolutePath -match '^/identity/confirm(?:/|$)'
        $recoveryPrompt=$identityProof -or $codeInput -or $body -match 'help us protect your account|verify that this is your email address|verify your email|confirm your email|recovery email|ways to prove|almost there'
        $emailInput=@($p.inputs|Where-Object {$_.type -eq 'email' -or $_.id -in @('i0116','usernameEntry') -or $_.name -eq 'loginfmt' -or $_.label -match 'email,?\s*phone|email or phone'}|Select-Object -First 1)[0]
        $isSecurityManagePage=($url.Host -match 'account\.live\.com|account\.microsoft\.com') -and ($url.AbsolutePath -match '/proofs/|/password/|/security')
        $isManualChallenge=(-not $emailInput) -and (($body -match 'captcha|prove.*human|verify.*human') -or ((-not $isSecurityManagePage) -and ($body -match 'authenticator|approve.*request|add (?:a |your )?phone number|enter (?:a |your )?phone number|verify (?:your )?phone number')))
        if($isManualChallenge){
            if(-not $submitted.waiting_for_manual_challenge){Raise-LoginWindow $browser $visibleLogin;$submitted.waiting_for_manual_challenge=$true}
            Stage ([regex]::Unescape('C\u1ea7n x\u00e1c minh b\u1ea3o m\u1eadt th\u1ee7 c\u00f4ng trong tr\u00ecnh duy\u1ec7t tr\u00ean m\u00e1y kh\u00e1ch'));Start-Sleep -Milliseconds 700;continue
        }
        $submitted.waiting_for_manual_challenge=$false
        if($body -match 'pick an account|choose an account' -and -not $emailInput -and -not $passwordInput){
            $acctTile=Button $p ([regex]::Escape([string]$job.account.email))
            if($acctTile){Stage ([regex]::Unescape('\u0110ang ch\u1ecdn t\u00e0i kho\u1ea3n \u0111\u00e3 \u0111\u0103ng nh\u1eadp'));Click $session $acctTile;Start-Sleep -Milliseconds 500;continue}
        }
        $pwInputs=@($p.inputs|Where-Object {$_.type -eq 'password'})
        if($doChangePassword -and -not $passwordChanged -and $recoveryDone){
            if($pwState.submitted){
                $pwDone=$false
                if($body -match 'your password has been changed|password has been updated|m\u1eadt kh\u1ea9u c\u1ee7a b\u1ea1n \u0111\u00e3 \u0111\u01b0\u1ee3c \u0111\u1ed5i'){$pwDone=$true}
                elseif($url.AbsolutePath -notmatch '/password/change' -and $pwInputs.Count -eq 0 -and ([DateTime]::UtcNow-$pwState.submittedAt).TotalSeconds -ge 2 -and $url.Host -match 'account\.live\.com|account\.microsoft\.com|login\.live\.com|login\.microsoftonline\.com'){$pwDone=$true}
                if($pwDone){
                    $passwordChanged=$true
                    $activePassword=$newPassword
                    $submitted=@{}
                    $script:oauthCallbackUrl=''
                    $callback=''
                    $recoverySteps.Clear()
                    Stage ([regex]::Unescape('\u0110\u00e3 \u0111\u1ed5i m\u1eadt kh\u1ea9u Microsoft th\u00e0nh c\u00f4ng; \u0111ang l\u1ea5y l\u1ea1i OAuth2 m\u1edbi'))
                    $null=Cdp $session 'Fetch.enable' @{patterns=@(@{urlPattern='https://localhost*';requestStage='Request'})}
                    $null=Cdp $session 'Page.navigate' @{url=('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?'+$query)}
                    Start-Sleep -Milliseconds 800;continue
                }
                if(([DateTime]::UtcNow-$pwState.submittedAt).TotalSeconds -ge 2 -and $body -match "choose a stronger password|you've used that password|password must contain|doesn't match|make sure your password|m\u1eadt kh\u1ea9u.*y\u1ebfu|\u0111\u00e3 d\u00f9ng m\u1eadt kh\u1ea9u"){
                    $failureCode='password_change_failed';throw 'Microsoft rejected new password'
                }
            }
            if($url.AbsolutePath -match '/password/change' -and $pwInputs.Count -ge 2){
                if(-not $pwState.submitted){
                    $curBox=@($pwInputs|Where-Object {$_.id -match 'cur|old' -or $_.name -match 'current|old' -or $_.label -match 'current|old|hi\u1ec7n t\u1ea1i'}|Select-Object -First 1)[0]
                    $newBox=@($pwInputs|Where-Object {$_.id -match 'new' -or $_.name -match 'new' -or $_.label -match '^new password|m\u1eadt kh\u1ea9u m\u1edbi'}|Select-Object -First 1)[0]
                    $retypeBox=@($pwInputs|Where-Object {$_.id -match 'retype|confirm' -or $_.name -match 'retype|confirm' -or $_.label -match 'reenter|re-enter|confirm|nh\u1eadp l\u1ea1i'}|Select-Object -First 1)[0]
                    if($pwInputs.Count -ge 3 -and (-not $curBox -or -not $newBox -or -not $retypeBox)){$curBox=$pwInputs[0];$newBox=$pwInputs[1];$retypeBox=$pwInputs[2]}
                    elseif($pwInputs.Count -eq 2 -and (-not $newBox -or -not $retypeBox)){$newBox=$pwInputs[0];$retypeBox=$pwInputs[1]}
                    Stage ([regex]::Unescape('\u0110ang \u0111i\u1ec1n m\u1eadt kh\u1ea9u m\u1edbi tr\u00ean trang \u0111\u1ed5i m\u1eadt kh\u1ea9u Microsoft'))
                    if($curBox){Fill $session $curBox $activePassword}
                    if($newBox){Fill $session $newBox $newPassword}
                    if($retypeBox){Fill $session $retypeBox $newPassword}
                    Start-Sleep -Milliseconds 200
                    $freshPw=Probe $session
                    $savePwBtn=Button $freshPw '^(save|change password|update|next|submit|l\u01b0u|\u0111\u1ed5i m\u1eadt kh\u1ea9u|ti\u1ebfp theo)$'
                    if($savePwBtn){Click $session $savePwBtn;$pwState.submitted=$true;$pwState.submittedAt=[DateTime]::UtcNow;$pwState.saveClicks=1}
                    Start-Sleep -Milliseconds 600;continue
                }elseif($pwState.saveClicks -lt 4 -and ([DateTime]::UtcNow-$pwState.submittedAt).TotalSeconds -ge 3.0){
                    $freshPw=Probe $session
                    $savePwBtn=Button $freshPw '^(save|change password|update|next|submit|l\u01b0u|\u0111\u1ed5i m\u1eadt kh\u1ea9u|ti\u1ebfp theo)$'
                    if($savePwBtn){Click $session $savePwBtn;$pwState.submittedAt=[DateTime]::UtcNow;$pwState.saveClicks=$pwState.saveClicks+1}
                    Start-Sleep -Milliseconds 600;continue
                }
                Start-Sleep -Milliseconds 500;continue
            }
        }
        if($emailInput -and $submitted.email -and $body -match 'enter a valid email address|nh\u1eadp \u0111\u1ecba ch\u1ec9 email h\u1ee3p l\u1ec7' -and ([int]$submitted.emailRetries -lt 3)){
            $submitted.email=$false
            $submitted.emailRetries=([int]$submitted.emailRetries)+1
        }
        if($emailInput -and -not $recoveryPrompt -and $url.AbsolutePath -notmatch '/proofs/|/password/' -and $body -notmatch 'security info|verify.*identity|recovery|add.*email|send.*code|ways to prove|what email' -and -not $submitted.email){
            Stage ([regex]::Unescape('\u0110ang nh\u1eadp \u0111\u1ecba ch\u1ec9 mail \u0111\u00e3 ch\u1ecdn'))
            Fill $session $emailInput ([string]$job.account.email)
            Start-Sleep -Milliseconds 220
            $freshEmail=Probe $session
            $readyNext=Button $freshEmail '^(next|sign in|continue|ti.p t.c|ti.p theo|dang nh.p)$'
            if($readyNext){Click $session $readyNext;$submitted.email=$true}
            Start-Sleep -Milliseconds 400
            continue
        }
        if($manualRecoveryCode -and $passwordInput -and -not $activePassword){
            if(-not $submitted.waiting_for_manual_password){
                $submitted.waiting_for_manual_password=$true
                $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                Raise-LoginWindow $browser $visibleLogin
            }
            Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n nh\u1eadp m\u1eadt kh\u1ea9u trong c\u1eeda s\u1ed5 Microsoft'))
            Start-Sleep -Milliseconds 500;continue
        }
        $microsoftProofPage=$url.Scheme -eq 'https' -and $url.Host -in @('login.live.com','account.live.com','account.microsoft.com','login.microsoftonline.com')
        $mailProofChoices=@($p.buttons|Where-Object {$_.text -match '^send a code to\s+[^\s@]+@[^\s@]+$' -and -not $_.disabled -and -not $_.nestedAction})
        $emailProofOnly=$microsoftProofPage -and -not $passwordInput -and -not $codeInput -and -not $autoAddRecoveryActive -and $mailProofChoices.Count -eq 1 -and @($p.inputs).Count -eq 0 -and $body -match 'almost there|verify it.s you|verify your identity'
        $emailProofInProgress=$submitted.emailProofSelected -and $recoveryPrompt -and -not $passwordInput
        $isInterruptAdd=($url.AbsolutePath -match '/interrupt/credentialaction|/proofs/add') -or ($body -match 'help protect your account|add an email so you can safely sign in|b.o v. t.i kho.n c.a b.n')
        $alreadyPastPassword=(($isSecurityManagePage -or $isInterruptAdd -or $identityProof -or ($body -match 'stay signed in') -or ($codeInput -and $recoverySession)) -and -not $passwordInput)
        if(-not $emailProofInProgress -and -not $alreadyPastPassword -and (Password-First $session $p $submitted $activePassword $emailProofOnly)){
            if($script:passwordNeedsInspection){$deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)}
            continue
        }
        # Wait for Microsoft to leave the password form before recovery handling.
        if($passwordInput){Start-Sleep -Milliseconds 500;continue}

        if($emailProofOnly -and (-not $recovery -or (Recovery-DestinationMatches $mailProofChoices[0].text $recovery))){
            $proofKey=$url.AbsolutePath+'|'+$mailProofChoices[0].text
            if(-not $recoverySteps.ContainsKey($proofKey)){
                $point=Resolve-MailElement $session $mailProofChoices[0]
                if($point){
                    $recoverySteps[$proofKey]=$true
                    $submitted.emailProofSelected=$true
                    $null=$session.ClickPointAsync([double]$point.x,[double]$point.y).GetAwaiter().GetResult()
                    Start-Sleep -Milliseconds 250
                    $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                    Stage ([regex]::Unescape('\u0110\u00e3 ch\u1ecdn g\u1eedi m\u00e3 Microsoft. Ch\u1edd b\u1ea1n x\u00e1c nh\u1eadn email ho\u1eb7c nh\u1eadp m\u00e3 trong tr\u00ecnh duy\u1ec7t.'))
                    continue
                }
            }
        }
        if($noSavedRecovery -and -not $passwordInput -and -not $autoAddRecoveryActive -and -not $doChangeRecovery -and -not $doChangePassword -and -not ($autoAddRecovery -and $isInterruptAdd -and -not $codeInput) -and $recoveryPrompt){
            if(-not $submitted.waiting_for_unsupplied_recovery){
                $submitted.waiting_for_unsupplied_recovery=$true
                $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                $null=Cdp $session 'Page.bringToFront'
                Raise-LoginWindow $browser $visibleLogin
                Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n t\u1ef1 nh\u1eadp mail kh\u00f4i ph\u1ee5c ho\u1eb7c m\u00e3 x\u00e1c minh trong c\u1eeda s\u1ed5 Microsoft'))
            }
            Start-Sleep -Milliseconds 500
            continue
        }
        $submitted.waiting_for_unsupplied_recovery=$false
        if($manualRecoveryCode -and -not $passwordInput -and -not $autoAddRecoveryActive -and $codeInput -and $codeInput.id -notmatch 'proof-confirmation'){
            if(-not $submitted.waiting_for_manual_code){
                $submitted.waiting_for_manual_code=$true
                $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                $null=Cdp $session 'Page.bringToFront'
                Raise-LoginWindow $browser $visibleLogin
            }
            Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n nh\u1eadp m\u00e3 x\u00e1c minh trong c\u1eeda s\u1ed5 Microsoft'))
            Start-Sleep -Milliseconds 500;continue
        }
        $submitted.waiting_for_manual_code=$false

        if($doChangeRecovery -and -not $recoveryDone){
            $doneBtn=Button $p '^(done|looks good|ho.n t.t|xong|tr.ng .n|c. v. .n)$'
            if($doneBtn -and $url.AbsolutePath -match '/proofs/'){
                Click $session $doneBtn;Start-Sleep -Milliseconds 500;continue
            }
            $hasManageHeading=$body -match 'ways to prove who you are|manage sign-in and verification|change password|two-step verification'
            $isManageScreen=($url.Host -match 'account\.live\.com|account\.microsoft\.com') -and ($url.AbsolutePath -match '/proofs/manage') -and (-not $codeInput) -and ($hasManageHeading -or ($body -notmatch 'verify your identity|send a code to|enter your security code'))
            if($isManageScreen){
                if(($body -match [regex]::Escape($newRecovery.ToLowerInvariant())) -or (Recovery-DestinationMatches ([string]$p.body) $newRecovery) -or ($rcState.switchedToNew -and $submitted.code)){$rcState.addedNew=$true}
                if(-not $rcState.addedNew -and $rcState.checkedExpand -lt 6){
                    $didExp=Evaluate $session 'JSON.stringify((()=>{const e=[...document.querySelectorAll("[id^=Email] [aria-expanded=false]")].find(x=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0});if(!e)return false;e.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});e.click();return true})())'
                    if($didExp -eq $true){
                        $rcState.checkedExpand=$rcState.checkedExpand+1
                        Start-Sleep -Milliseconds 450;continue
                    }
                    $rcState.checkedExpand=6
                }
                if(-not $rcState.addedNew){
                    $addMethodBtn=Button $p '(add a new way to sign in or verify|add security info|th.m c.ch m.i|th.m th.ng tin b.o m.t)'
                    if($addMethodBtn -and $rcState.addBtnClicks -lt 2){
                        $rcState.addBtnClicks=$rcState.addBtnClicks+1
                        Stage ([regex]::Unescape('\u0110ang m\u1edf trang th\u00eam mail kh\u00f4i ph\u1ee5c m\u1edbi'))
                        Click $session $addMethodBtn;Start-Sleep -Milliseconds 700;continue
                    }elseif(-not $rcState.navigatedAdd){
                        $rcState.navigatedAdd=$true
                        Stage ([regex]::Unescape('\u0110ang chuy\u1ec3n t\u1edbi trang th\u00eam mail kh\u00f4i ph\u1ee5c m\u1edbi'))
                        $null=Cdp $session 'Page.navigate' @{url='https://account.live.com/proofs/Add?mkt=en-US'}
                        Start-Sleep -Milliseconds 800;continue
                    }
                }else{
                    if($rcState.removeClicks -lt 20 -and $rcState.noneCount -lt 2){
                        if(([DateTime]::UtcNow-$rcState.lastAction).TotalSeconds -ge 0.9){
                            $rmRes=Remove-OldRecoveryProof $session $oldRecovery $newRecovery
                            $rcState.lastAction=[DateTime]::UtcNow
                            if($rmRes -eq 'none'){
                                $rcState.noneCount=$rcState.noneCount+1
                            }else{
                                $rcState.noneCount=0
                                if($rmRes -eq 'checked_ack'){Start-Sleep -Milliseconds 400}
                                elseif($rmRes -eq 'confirmed'){Start-Sleep -Milliseconds 1500}
                                if($rmRes -in @('clicked_remove','checked_ack','confirmed')){$rcState.removeClicks=$rcState.removeClicks+1}
                            }
                            Stage ([regex]::Unescape('\u0110ang ki\u1ec3m tra v\u00e0 g\u1ee1 mail kh\u00f4i ph\u1ee5c c\u0169 [')+$rmRes+']')
                        }
                        Start-Sleep -Milliseconds 500;continue
                    }
                    $recovery=$newRecovery;$recoveryDone=$true
                    if(-not $doChangePassword){$ok=$true;break}
                    Stage ([regex]::Unescape('\u0110\u00e3 \u0111\u1ed5i mail KP xong; \u0111ang chuy\u1ec3n sang trang \u0111\u1ed5i m\u1eadt kh\u1ea9u Microsoft'))
                    $submitted.code=$false;$recoverySteps.Clear()
                    $null=Cdp $session 'Page.navigate' @{url='https://account.live.com/password/change?mkt=en-US'}
                    Start-Sleep -Milliseconds 800;continue
                }
            }
            $isAddScreen=($url.AbsolutePath -match '/proofs/add') -or ($body -match 'add a new way|what email do you want to add|enter your email|add an alternate email|g\u1eedi m\u00e3 qua email')
            if($isAddScreen -and -not $codeInput -and $body -notmatch 'verify your identity|someone else'){
                $emailWayBtn=Button $p '^(email a code|alternate email|email|g\u1eedi m\u00e3 qua email)$'
                $newMailInput=@($p.inputs|Where-Object {$_.type -in @('email','text') -and $_.id -notmatch 'otc|code|proof-confirmation'}|Select-Object -First 1)[0]
                if($emailWayBtn -and -not $newMailInput){
                    Stage ([regex]::Unescape('\u0110ang ch\u1ecdn th\u00eam ph\u01b0\u01a1ng th\u1ee9c Email'))
                    Click $session $emailWayBtn;Start-Sleep -Milliseconds 600;continue
                }
                if($newMailInput -and $next -and -not $rcState.switchedToNew){
                    $recovery=$newRecovery
                    $rcState.switchedToNew=$true
                    $submitted.code=$false
                    $recoverySteps.Clear()
                    $codeRequested=[DateTime]::UtcNow
                    Stage ([regex]::Unescape('\u0110ang m\u1edf h\u1ed9p th\u01b0 kh\u00f4i ph\u1ee5c m\u1edbi (')+$newRecovery+')')
                    Open-RecoveryTab $session $cdpBase ([ref]$recoverySession) ([ref]$baseline) $newRecovery $codeRequested
                    foreach($record in @(Recovery-Records $recoverySession $newRecovery.Split('@')[0])){$baseline[[string]$record.id]=$true}
                    $codeRequested=Recovery-RequestTime $recoverySession
                    Fill $session $newMailInput $newRecovery
                    Start-Sleep -Milliseconds 300
                    $freshAdd=Probe $session
                    $freshNext=Button $freshAdd '^(next|send code|ti.p theo|g.i m.|continue|verify|save|l.u)$'
                    Stage ([regex]::Unescape('\u0110ang g\u1eedi y\u00eau c\u1ea7u m\u00e3 x\u00e1c minh t\u1edbi ')+$newRecovery)
                    Click $session $(if($freshNext){$freshNext}else{$next})
                    $rcState.nextClicks=1
                    $rcState.nextClickedAt=[DateTime]::UtcNow
                    Start-Sleep -Milliseconds 800;continue
                }elseif($newMailInput -and $rcState.switchedToNew -and $rcState.nextClicks -lt 5 -and ([DateTime]::UtcNow-$rcState.nextClickedAt).TotalSeconds -ge 2.5){
                    $retryBtn=Button $p '^(next|send code|ti.p theo|g.i m.|continue|verify|save|l.u)$'
                    if($retryBtn){Click $session $retryBtn}
                    if($rcState.nextClicks -ge 2){
                        $null=Resolve-MailElement $session $newMailInput $true
                        $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyDown';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                        $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyUp';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                    }
                    $rcState.nextClicks=$rcState.nextClicks+1
                    $rcState.nextClickedAt=[DateTime]::UtcNow
                    Stage ([regex]::Unescape('\u0110ang b\u1ea5m Next g\u1eedi m\u00e3 x\u00e1c minh t\u1edbi ')+$newRecovery)
                    Start-Sleep -Milliseconds 800;continue
                }
            }
        }
        if(-not $doChangeRecovery -and -not $doChangePassword -and $autoAddRecovery -and $isInterruptAdd -and -not $identityProof -and -not $codeInput){
            $addEmailBtn=Button $p '^(add email|th.m email|add an email|add a new way to sign in or verify)$'
            $addMailInput=@($p.inputs|Where-Object {$_.type -in @('email','text') -and $_.id -notmatch 'otc|code|proof-confirmation'}|Select-Object -First 1)[0]
            if($addEmailBtn -and -not $addMailInput){
                Stage ([regex]::Unescape('\u0110ang b\u1ea5m Add email \u0111\u1ec3 t\u1ef1 th\u00eam mail kh\u00f4i ph\u1ee5c (')+$autoAddRecovery+')')
                Click $session $addEmailBtn;Start-Sleep -Milliseconds 700;continue
            }
            $submitAddBtn=Button $p '^(next|send code|ti.p theo|g.i m.|continue|verify|save|l.u)$'
            if($addMailInput -and $submitAddBtn -and -not $autoAddSubmitted -and $body -notmatch 'sign in to your account|create one|no account'){
                $recovery=$autoAddRecovery
                $discoveredRecovery=$autoAddRecovery
                $autoAddRecoveryActive=$true
                $autoAddSubmitted=$true
                $submitted.code=$false
                $recoverySteps.Clear()
                $codeRequested=[DateTime]::UtcNow
                Stage ([regex]::Unescape('\u0110ang m\u1edf fviainboxes.com t\u1ea1o mail KP (')+$autoAddRecovery+')')
                Open-RecoveryTab $session $cdpBase ([ref]$recoverySession) ([ref]$baseline) $autoAddRecovery $codeRequested
                foreach($record in @(Recovery-Records $recoverySession $autoAddRecovery.Split('@')[0])){$baseline[[string]$record.id]=$true}
                $codeRequested=Recovery-RequestTime $recoverySession
                Fill $session $addMailInput $autoAddRecovery
                Start-Sleep -Milliseconds 300
                $freshInt=Probe $session
                $freshSubmit=Button $freshInt '^(next|send code|ti.p theo|g.i m.|continue|verify|save|l.u)$'
                Stage ([regex]::Unescape('\u0110\u00e3 \u0111i\u1ec1n mail KP (')+$autoAddRecovery+([regex]::Unescape(') v\u00e0 y\u00eau c\u1ea7u m\u00e3 x\u00e1c minh')))
                Click $session $(if($freshSubmit){$freshSubmit}else{$submitAddBtn})
                $autoAddClicks=1
                $autoAddClickedAt=[DateTime]::UtcNow
                Start-Sleep -Milliseconds 800;continue
            }elseif($addMailInput -and $autoAddSubmitted -and $autoAddClicks -lt 5 -and ([DateTime]::UtcNow-$autoAddClickedAt).TotalSeconds -ge 2.5){
                $retryAddBtn=Button $p '^(next|send code|ti.p theo|g.i m.|continue|verify|save|l.u)$'
                if($retryAddBtn){Click $session $retryAddBtn}
                if($autoAddClicks -ge 2){
                    $null=Resolve-MailElement $session $addMailInput $true
                    $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyDown';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                    $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyUp';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                }
                $autoAddClicks=$autoAddClicks+1
                $autoAddClickedAt=[DateTime]::UtcNow
                Stage ([regex]::Unescape('\u0110ang b\u1ea5m Next g\u1eedi m\u00e3 x\u00e1c minh t\u1edbi ')+$autoAddRecovery)
                Start-Sleep -Milliseconds 800;continue
            }
        }
        $sendCode=Button $p '(send.*code|email.*code|get.*code|g.i m.)'
        $proofConfirmInput=@($p.inputs|Where-Object {$_.type -in @('email','text') -and $_.id -notmatch 'otc|ott|code' -and $_.name -notmatch 'otc|ott|code'}|Select-Object -First 1)[0]
        $isCodeScreenBody=($body -match 'enter (?:your |the )?(?:security |verification )?code|code we (?:just )?sent|nh\u1eadp m\u00e3 b\u1ea3o m\u1eadt|nh\u1eadp m\u00e3 x\u00e1c minh') -and ($body -notmatch 'verify that this is your email|enter it below|complete the hidden part')
        $isProofConfirmPrompt=($identityProof -or ($recoveryPrompt -and ($body -match 'verify that this is your email|enter it below|confirm your email|complete the hidden part|to verify that this is your|nh\u1eadp \u0111\u1ecba ch\u1ec9 email'))) -and -not $codeInput -and -not $passwordInput -and -not $isCodeScreenBody
        $proofSubmitBtn=if($sendCode){$sendCode}elseif($isProofConfirmPrompt){Button $p '^(next|send code|get code|continue|verify|ti.p theo|ti.p t.c|g.i m.|x.c minh)$'}else{$null}
        $recoveryDestText=[string]$p.body
        if($recovery -and ($isProofConfirmPrompt -or $sendCode) -and -not $codeInput){
            $proofSelectInfo=Select-RecoveryProofOption $session $recovery
            if($proofSelectInfo.changed){
                Stage ([regex]::Unescape('\u0110ang ch\u1ecdn ph\u01b0\u01a1ng th\u1ee9c g\u1eedi m\u00e3 qua mail kh\u00f4i ph\u1ee5c'))
                Start-Sleep -Milliseconds 400;continue
            }
            if($proofSelectInfo.selectedText){
                $recoveryDestText=$recoveryDestText+"`n"+[string]$proofSelectInfo.selectedText
            }
        }
        $recoveryStep=([string][bool]$submitted.password)+'|'+$url.AbsolutePath+'|'+[string]$proofSubmitBtn.text+'|'+(($p.inputs|ForEach-Object {$_.id}) -join ',')
        if($manualRecoveryCode -and -not $recovery -and ($proofSubmitBtn -or $body -match 'security info|recovery email|verify.*identity|ways to prove|confirm your email|email a code|kh\u00f4i ph\u1ee5c')){
            if(-not $submitted.waiting_for_manual_recovery){
                $submitted.waiting_for_manual_recovery=$true
                $deadline=[DateTime]::UtcNow.AddSeconds([int]$job.timeout)
                $null=Cdp $session 'Page.bringToFront'
                Raise-LoginWindow $browser $visibleLogin
            }
            Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n ch\u1ecdn ho\u1eb7c nh\u1eadp mail kh\u00f4i ph\u1ee5c tr\u00ean Microsoft'))
            Start-Sleep -Milliseconds 500;continue
        }
        if($manualRecoveryCode -and $proofSubmitBtn -and -not $recoverySteps.ContainsKey($recoveryStep)){
            $destinationLabel=if([string]$proofSubmitBtn.text -match '@'){[string]$proofSubmitBtn.text}else{$recoveryDestText}
            if(-not (Recovery-DestinationMatches $destinationLabel $recovery)){
                Stage ([regex]::Unescape('Ch\u1edd b\u1ea1n x\u00e1c nh\u1eadn \u0111\u00fang mail kh\u00f4i ph\u1ee5c tr\u00ean Microsoft'))
                Start-Sleep -Milliseconds 500;continue
            }
            if($proofConfirmInput -and -not $codeInput){
                $null=Fill-ProofEmail $session $proofConfirmInput $recovery
                Start-Sleep -Milliseconds 200
            }
            $freshManual=Probe $session
            $freshManualBtn=if($sendCode){Button $freshManual '(send.*code|email.*code|get.*code|g.i m.)'}else{Button $freshManual '^(next|send code|get code|continue|verify|ti.p theo|ti.p t.c|g.i m.|x.c minh)$'}
            $recoverySteps[$recoveryStep]=@{at=[DateTime]::UtcNow;clicks=1}
            Click $session $(if($freshManualBtn){$freshManualBtn}else{$proofSubmitBtn})
            Stage ([regex]::Unescape('\u0110\u00e3 y\u00eau c\u1ea7u Microsoft g\u1eedi m\u00e3 v\u00e0o mail kh\u00f4i ph\u1ee5c'))
            Start-Sleep -Milliseconds 500;continue
        }
        if(-not $manualRecoveryCode -and $recovery -and ($proofSubmitBtn -or $codeInput -or $identityProof -or $body -match 'security info|recovery|verify.*identity|verify that this is your email|help us protect your account') -and -not $recoverySession){
            if($recovery -notmatch '@fviainboxes\.com$'){Stage ([regex]::Unescape('C\u1ea7n x\u00e1c minh b\u1eb1ng ph\u01b0\u01a1ng th\u1ee9c kh\u00f4i ph\u1ee5c \u0111\u00e3 c\u1ea5u h\u00ecnh trong tr\u00ecnh duy\u1ec7t'));Start-Sleep -Milliseconds 700;continue}
            Stage ([regex]::Unescape('\u0110ang m\u1edf h\u1ed9p th\u01b0 kh\u00f4i ph\u1ee5c tr\u00ean m\u00e1y kh\u00e1ch'))
            $recoverySession=New-Tab $cdpBase 'https://fviainboxes.com/'
            $null=Cdp $recoverySession 'Network.enable'
            $until=[DateTime]::UtcNow.AddSeconds(20)
            do{$rp=Probe $recoverySession;$recoveryInput=@($rp.inputs|Where-Object {$_.type -in @('text','email')}|Select-Object -First 1)[0];if($recoveryInput){break};Start-Sleep -Milliseconds 400;Heartbeat}while([DateTime]::UtcNow -lt $until)
            if(-not $recoveryInput){throw 'Recovery mailbox UI unavailable'}
            Fill $recoverySession $recoveryInput $recovery.Split('@')[0]
            Click $recoverySession (Button $rp 'Get Email|Refresh')
            Start-Sleep -Seconds 2
            foreach($record in @(Recovery-Records $recoverySession $recovery.Split('@')[0])){
                if((Recovery-ReceivedEpoch $record) -lt ([DateTimeOffset]$codeRequested).ToUnixTimeSeconds()-5){$baseline[[string]$record.id]=$true}
            }
            $null=Cdp $session 'Page.bringToFront'
            continue
        }
        if($recoverySession -and $proofSubmitBtn -and -not $recoverySteps.ContainsKey($recoveryStep)){
            if(-not (Recovery-DestinationMatches $recoveryDestText $recovery)){Stage ([regex]::Unescape('\u0110\u1ecba ch\u1ec9 nh\u1eadn m\u00e3 kh\u00f4ng kh\u1edbp mail kh\u00f4i ph\u1ee5c; c\u1ea7n ki\u1ec3m tra th\u1ee7 c\u00f4ng'));Start-Sleep -Milliseconds 700;continue}
            if([string]$proofSubmitBtn.text -match '^(send a code to|g\u1eedi m\u00e3 \u0111\u1ebfn)'){
                foreach($record in @(Recovery-Records $recoverySession $recovery.Split('@')[0])){$baseline[[string]$record.id]=$true}
                $codeRequested=Recovery-RequestTime $recoverySession;$submitted.code=$false
                $recoverySteps[$recoveryStep]=@{at=[DateTime]::UtcNow;clicks=1}
                Stage ([regex]::Unescape('\u0110ang ch\u1ecdn nh\u1eadn m\u00e3 qua mail kh\u00f4i ph\u1ee5c \u0111\u00e3 c\u1ea5u h\u00ecnh'))
                Click $session $proofSubmitBtn;continue
            }
            if($proofConfirmInput -and -not $codeInput){
                if(-not (Fill-ProofEmail $session $proofConfirmInput $recovery)){
                    Stage ([regex]::Unescape('Ch\u01b0a \u0111i\u1ec1n \u0111\u01b0\u1ee3c mail kh\u00f4i ph\u1ee5c v\u00e0o \u00f4 x\u00e1c minh; \u0111ang th\u1eed l\u1ea1i'))
                    Start-Sleep -Milliseconds 400;continue
                }
                Start-Sleep -Milliseconds 250
            }
            foreach($record in @(Recovery-Records $recoverySession $recovery.Split('@')[0])){$baseline[[string]$record.id]=$true}
            $codeRequested=Recovery-RequestTime $recoverySession;$submitted.code=$false
            $freshProof=Probe $session
            $freshProofBtn=if($sendCode){Button $freshProof '(send.*code|email.*code|get.*code|g.i m.)'}else{Button $freshProof '^(next|send code|get code|continue|verify|ti.p theo|ti.p t.c|g.i m.|x.c minh)$'}
            Stage (([regex]::Unescape('\u0110ang y\u00eau c\u1ea7u m\u00e3 Microsoft l\u00fac '))+(Recovery-Time $codeRequested))
            Click $session $(if($freshProofBtn){$freshProofBtn}else{$proofSubmitBtn})
            $recoverySteps[$recoveryStep]=@{at=[DateTime]::UtcNow;clicks=1}
            Stage ([regex]::Unescape('\u0110ang ch\u1edd m\u00e3 Microsoft m\u1edbi g\u1eedi t\u1edbi mail kh\u00f4i ph\u1ee5c'))
            Start-Sleep -Milliseconds 700;continue
        }elseif($recoverySession -and $proofSubmitBtn -and $recoverySteps.ContainsKey($recoveryStep) -and -not $codeInput -and $isProofConfirmPrompt){
            $stepState=$recoverySteps[$recoveryStep]
            if($stepState -is [hashtable] -and [int]$stepState.clicks -lt 4 -and ([DateTime]::UtcNow-$stepState.at).TotalSeconds -ge 3.0){
                if($proofConfirmInput){$null=Fill-ProofEmail $session $proofConfirmInput $recovery;Start-Sleep -Milliseconds 200}
                $freshProof=Probe $session
                $freshProofBtn=if($sendCode){Button $freshProof '(send.*code|email.*code|get.*code|g.i m.)'}else{Button $freshProof '^(next|send code|get code|continue|verify|ti.p theo|ti.p t.c|g.i m.|x.c minh)$'}
                $targetBtn=if($freshProofBtn){$freshProofBtn}else{$proofSubmitBtn}
                Click $session $targetBtn
                if([int]$stepState.clicks -ge 2){
                    if($proofConfirmInput){
                        $null=Resolve-MailElement $session $proofConfirmInput $true
                        $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyDown';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                        $null=Cdp $session 'Input.dispatchKeyEvent' @{type='keyUp';key='Enter';code='Enter';windowsVirtualKeyCode=13}
                    }
                    if($targetBtn -and $targetBtn.group -eq 'button'){
                        $btnRef=@{index=[int]$targetBtn.index;id=[string]$targetBtn.id;text=[string]$targetBtn.text}|ConvertTo-Json -Compress
                        $null=Evaluate $session ('JSON.stringify((()=>{const ref='+$btnRef+';const e=document.querySelectorAll("button,input[type=submit],input[type=button],a,[role=button],[role=listitem],li")[ref.index];if(!e||e.id!==ref.id||e.disabled)return false;if((e.innerText||e.value||e.getAttribute("aria-label")||"").trim()!==ref.text)return false;e.click();return true})())')
                    }
                }
                $stepState.clicks=[int]$stepState.clicks+1
                $stepState.at=[DateTime]::UtcNow
                Stage ([regex]::Unescape('\u0110ang b\u1ea5m l\u1ea1i Next \u0111\u1ec3 g\u1eedi m\u00e3 x\u00e1c minh t\u1edbi mail kh\u00f4i ph\u1ee5c'))
                Start-Sleep -Milliseconds 700;continue
            }
        }
        if($codeInput -and $recoverySession -and -not $submitted.code -and ([DateTime]::UtcNow-$lastRecovery).TotalSeconds -ge 4){
            $lastRecovery=[DateTime]::UtcNow
            $records=@(Recovery-Records $recoverySession $recovery.Split('@')[0])
            if(-not $submitted.recoveryInboxShown){
                Show-RecoveryInbox $recoverySession
                $submitted.recoveryInboxShown=$true
            }
            # Microsoft can send a single-use sign-in message even after a
            # password submission. Keep the stricter filter on security pages.
            $isSignInCode=$url.Host -in @('login.live.com','login.microsoftonline.com') -and -not $doChangePassword -and -not $doChangeRecovery
            $securityOnly=[bool]$submitted.password -and -not $isSignInCode -and -not $rcState.switchedToNew -and -not $autoAddRecoveryActive
            if(-not $submitted.triedMessageIds){$submitted.triedMessageIds=@{}}
            $candidates=@(Newest-RecoveryRecord $records $baseline $codeRequested $securityOnly)
            $since=([DateTimeOffset]$codeRequested).ToUnixTimeSeconds()
            $nowSrvEpoch=([DateTimeOffset](Recovery-RequestTime $recoverySession)).ToUnixTimeSeconds()
            if(-not $candidates.Count -and (([DateTime]::UtcNow-$codeRequested).TotalSeconds -ge 12 -or ($nowSrvEpoch-$since) -ge 12)){
                $recent=@($records|Where-Object {
                    (Is-RecoveryMessage $_) -and (-not $securityOnly -or [string]$_.subject -notmatch 'single[- ]use code') -and $_.id -and -not $submitted.triedMessageIds.ContainsKey([string]$_.id) -and (Recovery-ReceivedEpoch $_) -ge ($since-900)
                }|Sort-Object {Recovery-ReceivedEpoch $_} -Descending|Select-Object -First 1)
                if($recent.Count){
                    $candidates=$recent
                    Stage ([regex]::Unescape('Kh\u00f4ng th\u1ea5y th\u01b0 m\u1edbi sau 12s; \u0111ang th\u1eed m\u00e3 Microsoft g\u1ea7n nh\u1ea5t trong h\u1ed9p th\u01b0'))
                }
            }
            if(-not $candidates.Count){
                $recognized=@($records|Where-Object {Is-RecoveryMessage $_})
                $oldCount=@($recognized|Where-Object {$baseline.ContainsKey([string]$_.id) -or (Recovery-ReceivedEpoch $_) -lt ($since-2)}).Count
                $details="$($records.Count) th\u01b0; $($records.Count-$recognized.Count) kh\u00f4ng kh\u1edbp d\u1ea1ng; $oldCount c\u0169 ho\u1eb7c sai th\u1eddi gian"
                Stage ([regex]::Unescape('Ch\u1edd th\u01b0 Microsoft hi\u1ec7n t\u1ea1i: '+$details))
            }
            foreach($record in $candidates){
                $received=[DateTimeOffset]::FromUnixTimeSeconds((Recovery-ReceivedEpoch $record)).UtcDateTime
                Stage (([regex]::Unescape('\u0110ang \u0111\u1ecdc th\u01b0 Microsoft m\u1edbi nh\u1ea5t \u0111\u1ebfn l\u00fac '))+(Recovery-Time $received)+([regex]::Unescape('; y\u00eau c\u1ea7u m\u00e3 l\u00fac '))+(Recovery-Time $codeRequested))
                Stage (([regex]::Unescape('\u0110ang \u0111\u1ecdc ti\u00eau \u0111\u1ec1 th\u01b0: '))+[string]$record.subject)
                $code=''
                try{
                    $message=Recovery-Api $recoverySession '/message' @{id=[string]$record.id;username=$recovery.Split('@')[0];domain='fviainboxes.com'}
                    $code=Extract-RecoveryCode $message
                }catch{}
                if($code -and (Submit-RecoveryCode $session $p $code)){
                    $baseline[[string]$record.id]=$true
                    $submitted.triedMessageIds[[string]$record.id]=$true
                    $submitted.code=$true;Stage ([regex]::Unescape('\u0110\u00e3 nh\u1eadp m\u00e3 t\u1eeb th\u01b0 m\u1edbi nh\u1ea5t; \u0111ang ch\u1edd Microsoft x\u00e1c minh'))
                    $null=Cdp $session 'Page.bringToFront'
                    break
                }
                $cache=Update-RecoveryCache $recoverySession
                $messageId=[string]$record.id
                if(-not $cache.messages.ContainsKey($messageId)){
                    $button=Button (Probe $recoverySession) ('^'+[regex]::Escape([string]$record.subject)+'$')
                    if(-not $button){$button=Recovery-Item $recoverySession ([string]$record.subject)}
                    Click $recoverySession $button
                    $messageDeadline=[DateTime]::UtcNow.AddSeconds(6)
                    do{
                        Start-Sleep -Milliseconds 250;Heartbeat
                        $cache=Update-RecoveryCache $recoverySession
                    }while(-not $cache.messages.ContainsKey($messageId) -and [DateTime]::UtcNow -lt $messageDeadline)
                }
                $code=if($cache.messages.ContainsKey($messageId)){Extract-RecoveryCode $cache.messages[$messageId]}else{''}
                if($code -and (Submit-RecoveryCode $session $p $code)){
                    $baseline[[string]$record.id]=$true
                    $submitted.triedMessageIds[[string]$record.id]=$true
                    $submitted.code=$true;Stage ([regex]::Unescape('\u0110\u00e3 nh\u1eadp m\u00e3 t\u1eeb th\u01b0 m\u1edbi nh\u1ea5t; \u0111ang ch\u1edd Microsoft x\u00e1c minh'))
                    $null=Cdp $session 'Page.bringToFront'
                    break
                }
            }
            $lastRecovery=[DateTime]::UtcNow;continue
        }
        if($codeInput -and $recoverySession -and -not $submitted.code){
            Start-Sleep -Milliseconds 500;continue
        }
        if($isCodeScreenBody -and -not $codeInput -and -not $submitted.code){
            $inSummary=(@($p.inputs|ForEach-Object {"$($_.type):$($_.id):$($_.name)"}) -join ',')
            Stage ([regex]::Unescape('\u0110ang \u1edf m\u00e0n h\u00ecnh nh\u1eadp m\u00e3 nh\u01b0ng ch\u01b0a th\u1ea5y \u00f4 m\u00e3 (')+@($p.inputs).Count+': '+$inSummary+')')
            Start-Sleep -Milliseconds 600;continue
        }
        if($body -match 'stay signed in'){
            $stayYes=Button $p '^(yes|c.|stay signed in)$'
            Click $session $(if($stayYes){$stayYes}else{Button $p '^(no|kh.ng)$'})
            Start-Sleep -Milliseconds 400;continue
        }
        Stage ([regex]::Unescape('\u0110ang ch\u1edd Microsoft; ki\u1ec3m tra c\u1eeda s\u1ed5 tr\u00ecnh duy\u1ec7t tr\u00ean m\u00e1y kh\u00e1ch n\u1ebfu c\u1ea7n x\u00e1c minh th\u00eam'))
        Start-Sleep -Milliseconds 500
        }catch{
            if($_.Exception -is [OperationCanceledException] -or $_.Exception -is [UnauthorizedAccessException]){throw}
            if(-not $browser -or $browser.HasExited){throw}
            Drain-OAuthCallback $session
            if($script:oauthCallbackUrl){$callback=$script:oauthCallbackUrl;continue}
            if(Is-TransientCdpError $_){
                Start-Sleep -Milliseconds 400
                continue
            }
            throw
        }
    }
    if(-not $ok){$failureCode='verification_timeout';throw 'Login or verification timed out'}
} catch {
    $ok=$false
    if(-not $failureCode){$failureCode=$script:phase}
    $failureLine=[int]$_.InvocationInfo.ScriptLineNumber
    $failureType=$_.Exception.GetType().Name
    $cause=$_.Exception
    while($cause){if($cause -is [ComponentModel.Win32Exception]){$nativeError=$cause.NativeErrorCode};$cause=$cause.InnerException}
    # Never upload exception messages: upstream responses may contain credentials.
    try{$null=Event 'log' (([regex]::Unescape('L\u1ed7i worker: '))+$failureCode+'; '+$failureType+([regex]::Unescape('; d\u00f2ng '))+$failureLine)}catch{}
}
finally {
    if($session){$session.Dispose()};if($recoverySession){$recoverySession.Dispose()}
    if($browser){Stop-OwnedProcess $browser};if($proxy){$proxy.Dispose()}
    # Only this job's disposable profile may be removed, never a user browser profile.
    $resolved=[IO.Path]::GetFullPath($profileRoot);$allowed=[IO.Path]::GetFullPath($workerRoot)+[IO.Path]::DirectorySeparatorChar
    if($resolved.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase) -and (Split-Path -Leaf $resolved) -eq ('profile-'+$job.id)){
        Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
}
$resultPath=Join-Path $workerRoot ('result-'+$job.id+'.bin')
$finalRecovery=if($doChangeRecovery -and -not $recoveryDone){$oldRecovery}elseif(-not $recovery -and $discoveredRecovery){$discoveredRecovery}else{$recovery}
$resultBody=@{job_id=$job.id;lease=$job.lease;kind='result';ok=$ok;refresh_token=$refresh;authorized_email=$authorizedEmail;recovery_email=$finalRecovery;discovered_recovery_email=$discoveredRecovery;recovery_changed=$recoveryDone;password_changed=$passwordChanged;failure_code=$failureCode;failure_line=$failureLine;failure_type=$failureType;browser_exit=$browserExit;native_error=$nativeError}
Write-Protected $resultPath $resultBody
for($attempt=0;$attempt -lt 3;$attempt++){
    try {$null=Api 'event' $resultBody;Remove-Item -LiteralPath $resultPath -Force -ErrorAction SilentlyContinue;break}
    catch {Start-Sleep -Seconds 5}
}

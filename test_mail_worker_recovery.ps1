$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Web
$source=Join-Path $PSScriptRoot 'static\mail_worker.ps1'
$parseErrors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($source,[ref]$null,[ref]$parseErrors)
if($parseErrors.Count){throw 'Full worker script does not parse in Windows PowerShell'}
$workerBytes=[IO.File]::ReadAllBytes($source)
if($workerBytes.Length -lt 3 -or [BitConverter]::ToString($workerBytes,0,3) -ne 'EF-BB-BF'){throw 'Worker needs its UTF-8 BOM for Windows PowerShell 5.1'}
$names=@('Code-Inputs','Is-RecoveryMessage','Extract-RecoveryCode','Submit-RecoveryCode','Update-RecoveryCache','Recovery-Records','Button','Recovery-DestinationMatches','Find-FullRecoveryAddress','Is-MicrosoftAccountNotice','Advance-MicrosoftAccountNotice','Read-MicrosoftRecoveryAddress','Newest-RecoveryRecord','Event','Stage','Heartbeat','Password-First','Password-Matches','Fill-Password','Recovery-RequestTime')
foreach($fn in $ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names},$true)){Invoke-Expression $fn.Extent.Text}
function Assert($Condition,[string]$Message){if(-not $Condition){throw $Message}}
$boxes=@(1..6|ForEach-Object {@{id='digit'+$_;name='';type='tel';max=1;label=''}})
$probe=@{inputs=$boxes;buttons=@()}
Assert (@(Code-Inputs $probe).Count -eq 6) 'Six anonymous digit inputs were not recognized'
Assert (@(Code-Inputs @{inputs=@(@{type='text';max=6;id='otc'})}).Count -eq 1) 'Single OTP input not recognized'
Assert (Is-RecoveryMessage @{from='account-security-noreply@example.com';subject='Your single-use code'}) 'Microsoft single-use subject was rejected'
Assert (-not (Is-RecoveryMessage @{from='other@example.com';subject='Your single-use code'})) 'Unrelated sender accepted'
Assert ((Extract-RecoveryCode @{id='999888';body='Your single-use code is 012345'}) -ceq '012345') 'Code extraction lost a leading zero or used metadata'
Assert ((Extract-RecoveryCode @{id='999888';createdAt=123456;body='No verification code here'}) -ceq '') 'Code extracted from message metadata'
Assert ((Extract-RecoveryCode '<b>Security code: 012345</b>') -ceq '012345') 'HTML code extraction failed'
$global:digits=@()
function Fill($Session,$Element,[string]$Value){$global:digits+=,$Value}
function Fill-CodeInput($Session,$Element,[string]$Value){$global:digits+=,$Value}
function Cdp($Session,[string]$Method,$Parameters){}
function Click($Session,$Element){}
Assert (Submit-RecoveryCode $null $probe '012345') 'Six-box submission failed'
Assert (($global:digits -join '') -ceq '012345' -and $global:digits.Count -eq 6) 'Code was not split into six separate inputs'
$mixed=@(0..5|ForEach-Object {@{id=('codeEntry-'+$_);type='text';max=if($_ -eq 0){6}else{1};label=('Enter code digit '+($_+1))}})
$global:digits=@()
Assert (Submit-RecoveryCode $null @{inputs=$mixed;buttons=@()} '012345') 'Actual Microsoft mixed maxlength layout was not recognized'
Assert ($global:digits.Count -eq 1 -and $global:digits[0] -ceq '012345') 'Microsoft paste-compatible input did not receive the full code'
Assert (Recovery-DestinationMatches 'Send a code to te*****@fviainboxes.com' 'test123@fviainboxes.com') 'Matching masked recovery proof was rejected'
Assert (Recovery-DestinationMatches "We'll send a code to te*****@fviainboxes.com. To verify this is your email, enter it here." 'test123@fviainboxes.com') 'Sentence punctuation broke proof matching'
Assert (-not (Recovery-DestinationMatches 'Send a code to xx*****@fviainboxes.com' 'test123@fviainboxes.com')) 'Different recovery account was accepted'
Assert (-not (Recovery-DestinationMatches 'Send a code to te*****@other.example' 'test123@fviainboxes.com')) 'Different recovery domain was accepted'
Assert ((Find-FullRecoveryAddress @("Email a code`nexample+recovery@outlook.com","Account`nprimary@outlook.com") 'primary@outlook.com') -ceq 'example+recovery@outlook.com') 'Explicit recovery address was not found'
Assert ((Find-FullRecoveryAddress @('Email a code: t***@outlook.com') 'primary@outlook.com') -ceq '') 'A masked address was accepted'
Assert ((Find-FullRecoveryAddress @('Email: primary@outlook.com','Contact support@outlook.com') 'primary@outlook.com') -ceq '') 'The primary account or an unrelated address was accepted'
Assert ((Find-FullRecoveryAddress @('Email: first@outlook.com','Alternate email: second@outlook.com') 'primary@outlook.com') -ceq '') 'An ambiguous list was accepted'
$viLabel=[regex]::Unescape('G\u1eedi m\u00e3 qua email')
$frLabel='Envoyer un code par e-mail'
foreach($label in @($viLabel, $frLabel, 'Send a code via email')){
    Assert ((Find-FullRecoveryAddress @("$label`nproof@example.com`nStatus") 'primary@example.com') -ceq 'proof@example.com') 'Localized proof row not read'
}
Assert ((Find-FullRecoveryAddress @(@{text="Unrecognized locale`nproof@example.com";emailMethod=$true}) 'primary@example.com') -ceq 'proof@example.com') 'Structural email proof not read'
Assert ((Find-FullRecoveryAddress @(@{text="Unrecognized locale`npr***@example.com";emailMethod=$true}) 'primary@example.com') -ceq '') 'Masked structural email proof was accepted'
$request=[DateTimeOffset]::FromUnixTimeSeconds(1800000000).UtcDateTime
$messages=@(
    @{id='new';createdAt=1800000002;from='account-security-noreply@example.com';subject='Your single-use code'},
    @{id='old';createdAt=1799999940;from='account-security-noreply@example.com';subject='Your single-use code'},
    @{id='newest';createdAt=1800000005;from='account-security-noreply@example.com';subject='Your single-use code'},
    @{id='unrelated';createdAt=1800000008;from='other@example.com';subject='Your single-use code'}
)
$selected=@(Newest-RecoveryRecord $messages @{} $request)
Assert ($selected.Count -eq 1 -and $selected[0].id -eq 'newest') 'Did not select exactly the newest security mail'
Assert (@(Newest-RecoveryRecord $messages @{new=$true;newest=$true} $request).Count -eq 0) 'Selected old or previously seen code'
Assert (@(Newest-RecoveryRecord @($messages[1]) @{} $request).Count -eq 0) 'Accepted a mail received before the request'
Assert (Is-RecoveryMessage @{from='account-security-noreply@accountprotection.microsoft.com';subject='Personal Microsoft account security code'}) 'Post-password security-code subject rejected'
$security=@{id='security';createdAt=1800000004;from='account-security-noreply@accountprotection.microsoft.com';subject='Personal Microsoft account security code'}
$securityPick=@(Newest-RecoveryRecord (@($messages)+@($security)) @{} $request $true)
Assert ($securityPick.Count -eq 1 -and $securityPick[0].id -eq 'security') 'Selected newer passwordless code instead of post-password security code'
Assert ((Extract-RecoveryCode '<style>.x{color:#123456}</style><p>Security code: 012345</p>') -ceq '012345') 'Security code was confused with HTML styling'
Assert (@(Code-Inputs @{body='Enter your code';inputs=@(@{id='verificationInput';type='text';max=-1;name='';label=''})}).Count -eq 1) 'Unlabelled security input was not recognized'
Assert (@(Code-Inputs @{body='Verify your email';inputs=@(@{id='proof-confirmation-email-input';type='text';max=-1;name='';label=''})}).Count -eq 0) 'Recovery email field was mistaken for OTP'
$skewed=@{id='arrived-one-second-before-client-clock';createdAt=1799999999;from='account-security-noreply@accountprotection.microsoft.com';subject='Personal Microsoft account security code'}
Assert (@(Newest-RecoveryRecord @($skewed) @{} $request $true).Count -eq 1) 'One-second clock skew rejected a fresh security mail'
Assert (@(Newest-RecoveryRecord @($skewed) @{'arrived-one-second-before-client-clock'=$true} $request $true).Count -eq 0) 'Clock tolerance reused a baseline message'
$script:recoveryClocks=@{}
$clockSession=New-Object PSObject
$script:recoveryClocks[[string]$clockSession.GetHashCode()]=@{server=$request;sampled=[DateTime]::UtcNow}
$clockTime=Recovery-RequestTime $clockSession
Assert ([Math]::Abs(($clockTime-$request).TotalSeconds) -lt 2) 'Recovery request time ignored mailbox server clock'
$script:recoveryCache=@{}
$global:fixtureEvents=@(
    @{method='Page.frameNavigated';params=@{}},
    @{method='Network.responseReceived';params=@{requestId='r1';response=@{url='https://fixture.invalid/messages?email=fixture'}}}
)
$session=New-Object PSObject
$session|Add-Member ScriptMethod DrainEventsJson { $value=ConvertTo-Json -InputObject @($global:fixtureEvents) -Depth 10 -Compress;$global:fixtureEvents=@();return $value }
$global:bodyCalls=0
function Cdp($Session,[string]$Method,$Parameters){
    $global:bodyCalls++
    if($global:bodyCalls -eq 1){throw 'Fixture body is not yet ready'}
    return @{body='{"result":[{"id":"fixture-message","subject":"Your single-use code","from":"account-security-noreply@example.com"}]}';base64Encoded=$false}
}
$null=Update-RecoveryCache $session
Assert ($global:bodyCalls -eq 0) 'Read response body before Network.loadingFinished'
$global:fixtureEvents=@(
    @{method='Network.dataReceived';params=@{requestId='r1'}},
    @{method='Network.loadingFinished';params=@{requestId='r1'}}
)
$null=Update-RecoveryCache $session
Assert ($global:bodyCalls -eq 1) 'Response body was never attempted'
$records=@(Recovery-Records $session 'fixture')
Assert ($records.Count -eq 1) 'Delayed response body was discarded instead of retried'
Assert (@(Recovery-Records $session 'fixture').Count -eq 1) 'Inbox records disappeared on the next poll'
Assert (@(Recovery-Records $session 'different-mailbox').Count -eq 0) 'Records leaked across mailbox names'
$api=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Recovery-Api'},$true)
Invoke-Expression $api.Extent.Text
function Evaluate($Session,[string]$Expression){$script:recoveryExpression=$Expression;return [PSCustomObject]@{result=@(@{id='fixture-message'})}}
$null=Recovery-Api $session '/message' @{id='fixture-id';username='fixture';domain='fviainboxes.com'}
Assert ($script:recoveryExpression.Contains('id=fixture-id') -and $script:recoveryExpression.Contains('username=fixture') -and $script:recoveryExpression.Contains('domain=fviainboxes.com')) 'Message fetch omitted required mailbox parameters'
Assert ($script:recoveryExpression.Contains('cache:"no-store"') -and $script:recoveryExpression.Contains('location.origin')) 'Client inbox fetch lacks cache/origin safeguards'
Assert (@(Recovery-Records $session 'fixture').Count -eq 1) 'Direct client fetch did not return inbox records'
$script:recoveryClocks=@{}
function Evaluate($Session,[string]$Expression){return [PSCustomObject]@{__tfMailPayload=[PSCustomObject]@{result=@(@{id='clock-fixture'})};serverEpoch=1800000000}}
$clockPayload=Recovery-Api $session '/messages' @{username='fixture';domain='fviainboxes.com'}
Assert ($clockPayload.result[0].id -eq 'clock-fixture') 'Mailbox server-clock wrapper changed the inbox payload'
Assert ($script:recoveryClocks.ContainsKey([string]$session.GetHashCode())) 'Mailbox HTTP Date was not captured'
function Evaluate($Session,[string]$Expression){return [PSCustomObject]@{__tfMailPayload='Security code: 012345';serverEpoch=1800000000}}
Assert ((Recovery-Api $session '/message' @{id='fixture';username='fixture';domain='fviainboxes.com'}) -ceq 'Security code: 012345') 'Server-clock wrapper corrupted string message body'
$job=@{id='fixture';lease='fixture'}
$global:apiFixture='network'
function Api([string]$Action,$Body){
    if($global:apiFixture -eq 'network'){throw (New-Object Net.WebException('Fixture temporary outage'))}
    if($global:apiFixture -eq 'cancel'){return @{cancel=$true}}
    return @{cancel=$false}
}
$script:lastLog=''
$script:lastHeartbeat=[DateTime]::UtcNow.AddMinutes(-1)
Stage 'Fixture inspection'
Heartbeat
Assert ($script:lastLog -eq '') 'Failed log upload was marked delivered'
$global:apiFixture='ok'
Stage 'Fixture inspection'
Assert ($script:lastLog -eq 'Fixture inspection') 'Log was not retried after network recovery'
$global:apiFixture='cancel'
$cancelled=$false
try{Stage 'Fixture stop'}catch [OperationCanceledException]{$cancelled=$true}
Assert $cancelled 'Explicit web cancellation was swallowed'
# Password-first routing across actual Microsoft page variants.
function Stage([string]$Text){}
$global:routeClicks=@();$global:routeFills=@()
function Click($Session,$Element){if($Element){$global:routeClicks+=,[string]$Element.text;$global:lastClickedId=$Element.id}}
function Fill($Session,$Element,[string]$Value){$global:routeFills+=,[string]$Element.id}
$state=@{}
$confirm=@{inputs=@(@{id='proof-confirmation-email-input';type='text'});buttons=@(@{text='Send code'},@{text='Other ways to sign in'})}
Assert (Password-First $null $confirm $state 'fixture-password') 'Recovery must be blocked before password submission'
Assert ($global:routeClicks[-1] -eq 'Other ways to sign in' -and $global:routeFills.Count -eq 0) 'Recovery email was filled or code requested before password'
# Repeated initial proof screens must never fill recovery, even when Send code
# is available. Only a password field may receive text before password submit.
Assert (Password-First $null $confirm $state 'fixture-password') 'Initial confirmation page did not remain in password routing'
Assert ($global:routeFills.Count -eq 0 -and $global:routeClicks[-1] -eq 'Other ways to sign in') 'Initial recovery form was touched'
$initialCode=@{inputs=$mixed;buttons=@(@{text="Didn't get a code?"})}
Assert (Password-First $null $initialCode $state 'fixture-password') 'Code page must remain in password routing'
Assert ($global:routeClicks[-1] -eq "Didn't get a code?" -and $global:routeFills.Count -eq 0) 'Unexpected email or code entry before password'
$choice=@{inputs=@();buttons=@(@{text='Use your password'},@{text='Send a code to fixture@example.com'})}
Assert (Password-First $null $choice $state 'fixture-password') 'Password method selection must reprobe'
Assert ($global:routeClicks[-1] -eq 'Use your password') 'Code method was selected instead of password'
$global:passwordValue=''
$global:failPasswordFill=$false
function Password-Matches($Session,[string]$Password){return $Password -ne '' -and $global:passwordValue -ceq $Password}
function Fill-Password($Session,[string]$Password){$global:routeFills+=,'password';if($global:failPasswordFill){return $false};$global:passwordValue=$Password;return $true}
$form=@{inputs=@(@{id='password';type='password'});buttons=@(@{text='Sign in';id='stale-button'})}
$global:passwordFreshProbe=@{inputs=$form.inputs;buttons=@(@{text='Next';id='fresh-button'})}
function Probe($Session){return $global:passwordFreshProbe}
function Submit-PasswordNext($Session,[string]$Password,[bool]$UseKeyboard=$false){
    if(-not (Password-Matches $Session $Password)){return $false}
    $button=Button (Probe $Session) '^Next$'
    if(-not $button){return $false}
    $global:passwordUsedKeyboard=$UseKeyboard
    Click $Session $button
    return $true
}
Assert (Password-First $null $form $state 'fixture-password') 'Password submission must reprobe'
Assert ($state.password -and $global:routeFills[-1] -eq 'password') 'Password was not submitted'
Assert ($global:lastClickedId -eq 'fresh-button') 'Used button coordinates captured before password fill'
$state.passwordSentAt=[DateTime]::UtcNow.AddSeconds(-6)
Assert (Password-First $null $global:passwordFreshProbe $state 'fixture-password') 'Unchanged password page was treated as success'
Assert ($state.passwordClicks -eq 2) 'Did not retry the unchanged password page once'
Assert $global:passwordUsedKeyboard 'Password retry did not switch to per-tab keyboard submit'
$state.passwordSentAt=[DateTime]::UtcNow.AddSeconds(-6)
Assert (Password-First $null $global:passwordFreshProbe $state 'fixture-password') 'Inspection state released recovery prematurely'
Assert ($state.passwordClicks -eq 2 -and $script:passwordNeedsInspection) 'Repeated password requests beyond retry bound'
Assert ($global:routeFills.Count -eq 1) 'Password was filled repeatedly'
Assert (-not (Button @{buttons=@(@{text='Next';disabled=$true})} '^Next$')) 'Disabled Next button was treated as ready'
Assert (-not (Password-First $null $confirm $state 'fixture-password')) 'Recovery remained blocked after password submission'
$global:passwordValue='';$global:failPasswordFill=$true
$state=@{password=$true;passwordFilled=$true;passwordClicks=1;passwordSentAt=[DateTime]::UtcNow.AddSeconds(-10)}
$clicksBefore=$global:routeClicks.Count
Assert (Password-First $null $form $state 'fixture-password') 'Cleared password must stay in password routing'
Assert ($global:routeClicks.Count -eq $clicksBefore -and -not $state.password) 'Clicked Next while password was blank after failed fill'
$global:failPasswordFill=$false
Assert (Password-First $null $form $state 'fixture-password') 'Password refill did not resume routing'
Assert ($state.password -and $global:passwordValue -ceq 'fixture-password') 'Cleared password was not filled and verified before resubmission'
$global:passwordValue='';$state=@{}
$clicksBefore=$global:routeClicks.Count
Assert (Password-First $null $form $state '') 'Missing account password must not advance'
Assert ($global:routeClicks.Count -eq $clicksBefore) 'Clicked Next without a configured password'
# The same Microsoft notice may appear twice after OAuth, before the security page.
$script:noticeClicks=0
$script:proofReads=0
function Heartbeat {}
function Probe($Session){
    return @{url='https://privacynotice.account.microsoft.com/notice';buttons=@(@{text='OK'})}
}
function Click($Session,$Element){
    Assert ($Element.text -ceq 'OK') 'Clicked the wrong control on the notice'
    $script:noticeClicks++
}
$noticeState=@{clicks=0;nextClick=[DateTime]::MinValue}
Advance-MicrosoftAccountNotice $null @{url='https://login.live.com/login.srf';buttons=@(@{text='OK'})} $noticeState
Assert ($script:noticeClicks -eq 0) 'Login controls must be left alone by the notice handler'
function Evaluate($Session,[string]$Expression){
    if($script:noticeClicks -lt 2){return @{notice=$true;rows=@()}}
    $script:proofReads++
    if($script:proofReads -eq 1){throw 'Navigation replaced the document'}
    return @{rows=@(@{text="Send a code via email`nproof@example.com";emailMethod=$true})}
}
Assert ((Read-MicrosoftRecoveryAddress $null 'primary@example.com') -ceq 'proof@example.com') 'Failed to read proof after two notices and a navigation race'
Assert ($script:noticeClicks -eq 2 -and $script:proofReads -ge 3) 'The recovery lookup did not wait for the new document'
Write-Output 'PASS: recovery code routing and post-OAuth Microsoft notices'

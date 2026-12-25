param([Parameter(Mandatory=$true)][string]$ConfigPath,[switch]$Install)

$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root=Split-Path -Parent $ConfigPath
$worker=Join-Path $root 'mail_worker.ps1'
$stopFile=Join-Path $root 'stop.flag'
$connectionLog=Join-Path $root 'connection.log'
$trayReady=Join-Path $root 'tray-ready.txt'
$traySetupLog=Join-Path $root 'tray-setup-error.log'
$activeInstall=Join-Path (Split-Path -Parent $root) 'tray-install.txt'
$runKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runName='TikFlowMailWorker'
$workerId=Split-Path -Leaf $root
$powershell=Join-Path $PSHOME 'powershell.exe'
$trayArguments=@('-NoLogo','-NoProfile','-STA','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
    '-File',('"'+$PSCommandPath+'"'),'-ConfigPath',('"'+$ConfigPath+'"'))
$startupCommand='"'+$powershell+'" '+($trayArguments -join ' ')

function Set-Autostart([bool]$Enabled) {
    if($Enabled){
        if(-not (Test-Path -LiteralPath $runKey)){New-Item -Path $runKey -Force|Out-Null}
        New-ItemProperty -LiteralPath $runKey -Name $runName -Value $startupCommand -PropertyType String -Force|Out-Null
    }else{
        $current=Get-ItemProperty -LiteralPath $runKey -Name $runName -ErrorAction SilentlyContinue
        if($current -and $current.$runName -eq $startupCommand){
            Remove-ItemProperty -LiteralPath $runKey -Name $runName
        }
    }
}

if($Install){
    Remove-Item -LiteralPath $traySetupLog -Force -ErrorAction SilentlyContinue
    try{
        $programs=[Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
        if(-not $programs){throw 'Windows did not provide a Start Menu folder.'}
        New-Item -ItemType Directory -Path $programs -Force|Out-Null
        $shell=New-Object -ComObject WScript.Shell
        $shortcut=$shell.CreateShortcut((Join-Path $programs 'TikFlow Mail Worker.lnk'))
        $shortcut.TargetPath=$powershell
        $shortcut.Arguments=$trayArguments -join ' '
        $shortcut.WorkingDirectory=$root
        $shortcut.Description='TikFlow Mail Worker'
        $shortcut.Save()
    }catch{
        [IO.File]::AppendAllText($traySetupLog,('Start Menu: '+$_.Exception.Message+[Environment]::NewLine))
    }
    if(-not (Test-Path -LiteralPath $activeInstall) -or (Get-Content -LiteralPath $activeInstall -Raw).Trim() -ne $workerId){
        [IO.File]::WriteAllText($activeInstall,$workerId)
        try{Set-Autostart $true}
        catch{[IO.File]::AppendAllText($traySetupLog,('Windows startup: '+$_.Exception.Message+[Environment]::NewLine))}
    }
}

$mutex=New-Object Threading.Mutex($false,('Local\TikFlowMailTray-'+$workerId))
$owned=$false
try{
    try{$owned=$mutex.WaitOne(0)}catch [Threading.AbandonedMutexException]{$owned=$true}
    if(-not $owned){return}

    $script:workerProcess=$null
    $env:TIKFLOW_MAIL_TRAY_DEVICE=[string](Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid -ErrorAction SilentlyContinue)
    if($env:TIKFLOW_MAIL_TRAY_DEVICE){
        $sha=[Security.Cryptography.SHA256]::Create()
        try{$env:TIKFLOW_MAIL_TRAY_DEVICE=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($env:TIKFLOW_MAIL_TRAY_DEVICE)))).Replace('-','').ToLowerInvariant()}
        finally{$sha.Dispose()}
    }
    $script:nextStart=[DateTime]::MinValue
    $script:lastStatus=''
    $context=New-Object Windows.Forms.ApplicationContext
    $icon=New-Object Windows.Forms.NotifyIcon
    $icon.Icon=[Drawing.SystemIcons]::Application
    $menu=New-Object Windows.Forms.ContextMenuStrip
    $statusItem=$menu.Items.Add('TikFlow Mail Worker - Starting')
    $statusItem.Enabled=$false
    $openItem=$menu.Items.Add('Mở Quản Lý Mail')
    $startupItem=$menu.Items.Add('Tự khởi động cùng Windows')
    $exitItem=$menu.Items.Add('Thoát Mail Worker')
    $icon.ContextMenuStrip=$menu
    $icon.Text='TikFlow Mail Worker'
    $icon.Visible=$true
    [IO.File]::WriteAllText($trayReady,[string]$PID)
    if($Install){
        if(Test-Path -LiteralPath $traySetupLog){
            $icon.ShowBalloonTip(5500,'TikFlow Mail Worker','Đã mở dưới khay. Kiểm tra tùy chọn khởi động và tray-setup-error.log.',[Windows.Forms.ToolTipIcon]::Warning)
        }else{
            $icon.ShowBalloonTip(4500,'TikFlow Mail Worker','Đã cài. Worker nằm trong khay Windows và sẽ tự kết nối.',[Windows.Forms.ToolTipIcon]::Info)
        }
    }
    $openMail={
        Add-Type -AssemblyName System.Security
        $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($ConfigPath),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $config=[Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json
        $uri=[Uri]$config.origin
        if($uri.Scheme -eq 'https' -or $uri.IsLoopback){
            Start-Process ($uri.AbsoluteUri.TrimEnd('/')+'/studio')
        }
    }
    $openItem.add_Click($openMail)
    $icon.add_DoubleClick($openMail)
    $menu.add_Opening({
        $current=Get-ItemProperty -LiteralPath $runKey -Name $runName -ErrorAction SilentlyContinue
        $startupItem.Checked=($current -and $current.$runName -eq $startupCommand)
    })
    $startupItem.add_Click({
        try{
            Set-Autostart (-not $startupItem.Checked)
            $startupItem.Checked=-not $startupItem.Checked
        }catch{
            $icon.ShowBalloonTip(3000,'TikFlow Mail Worker','Không lưu được tùy chọn khởi động.',[Windows.Forms.ToolTipIcon]::Warning)
        }
    })
    $exitItem.add_Click({$context.ExitThread()})
    $timer=New-Object Windows.Forms.Timer
    $timer.Interval=1500
    $timer.add_Tick({
        if((Test-Path -LiteralPath $activeInstall) -and (Get-Content -LiteralPath $activeInstall -Raw).Trim() -ne $workerId){
            $context.ExitThread()
            return
        }
        $log=if(Test-Path -LiteralPath $connectionLog){Get-Content -LiteralPath $connectionLog -Raw -ErrorAction SilentlyContinue}else{''}
        $state=if($log -like 'Web rejected*'){'Cần kết nối lại'}
            elseif($script:workerProcess -and -not $script:workerProcess.HasExited -and $log -like 'Web connected*'){'Online'}
            elseif($script:workerProcess -and -not $script:workerProcess.HasExited -and $log -like 'Web connection unavailable*'){'Đang kết nối lại'}
            else{'Đang kết nối'}
        if($state -ne $script:lastStatus){
            $script:lastStatus=$state
            $statusItem.Text='Trạng thái: '+$state
            $icon.Text='TikFlow Mail Worker - '+$state
        }
        if($log -notlike 'Web rejected*' -and [DateTime]::UtcNow -ge $script:nextStart -and
                (-not $script:workerProcess -or $script:workerProcess.HasExited)){
            $script:nextStart=[DateTime]::UtcNow.AddSeconds(8)
            if($script:workerProcess){$script:workerProcess.Dispose()}
            Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $connectionLog -Force -ErrorAction SilentlyContinue
            try{
                $script:workerProcess=Start-Process -FilePath $powershell -WindowStyle Hidden -PassThru -ArgumentList @(
                    '-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',('"'+$worker+'"'),'-ConfigPath',('"'+$ConfigPath+'"'))
            }catch{$script:workerProcess=$null}
        }
    })
    $timer.Start()
    try{[Windows.Forms.Application]::Run($context)}
    finally{
        $timer.Stop()
        $timer.Dispose()
        if($script:workerProcess){
            if(-not $script:workerProcess.HasExited){[IO.File]::WriteAllText($stopFile,'exit')}
            $script:workerProcess.Dispose()
        }
        $icon.Visible=$false
        Remove-Item -LiteralPath $trayReady -Force -ErrorAction SilentlyContinue
        $icon.Dispose()
        $menu.Dispose()
        $context.Dispose()
    }
}finally{
    if($owned){$mutex.ReleaseMutex()}
    $mutex.Dispose()
}

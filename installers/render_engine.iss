[Setup]
AppName=TikFlow Render Engine
AppVersion=1.0
AppPublisher=TikFlow
DefaultDirName={localappdata}\TikFlowPresetEditor\app
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
Uninstallable=no
OutputDir=..\static\tikflow-test
OutputBaseFilename=Setup_TikFlow_Render_Engine
WizardStyle=modern

[Files]
Source: "install_render_engine.ps1"; Flags: dontcopy

[Code]
var
  DownloadPage: TDownloadWizardPage;

procedure InitializeWizard;
begin
  DownloadPage := CreateDownloadPage('TikFlow Render Engine',
    'Đang tải bộ render Native D3D (234 MB).', nil);
  DownloadPage.ShowBaseNameInsteadOfUrl := True;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
  ErrorFile: String;
  ErrorText: AnsiString;
  ScriptOptions: String;
begin
  Result := '';
  DownloadPage.Clear;
  DownloadPage.Add('https://checktiktok.site/static/tikflow-test/TikFlow_Preset_Editor_With_Worker.zip',
    'TikFlow_Render_Engine.zip', 'dc1505ec055232fb2260162b0f22cca6274484d9e04545c60083f9d88f106f36');
  DownloadPage.Show;
  try
    try
      DownloadPage.Download;
    except
      Result := 'Không tải được bộ render. ' + GetExceptionMessage;
    end;
  finally
    DownloadPage.Hide;
  end;
  if Result <> '' then Exit;

  ExtractTemporaryFile('install_render_engine.ps1');
  ErrorFile := ExpandConstant('{tmp}\render_install_error.txt');
  ScriptOptions := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' +
    AddQuotes(ExpandConstant('{tmp}\install_render_engine.ps1')) + ' ' +
    AddQuotes(ExpandConstant('{tmp}\TikFlow_Render_Engine.zip')) + ' ' +
    AddQuotes(ExpandConstant('{app}')) + ' ' + AddQuotes(ErrorFile);
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      ScriptOptions, '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then
    Result := 'Không khởi chạy được trình giải nén Windows.'
  else if ExitCode <> 0 then begin
    Result := 'Không cài được Render Engine. Hãy đóng Preset Editor và dừng lượt render rồi thử lại.';
    if LoadStringFromFile(ErrorFile, ErrorText) then Log(String(ErrorText));
  end;
end;

[Setup]
AppId=CapitalDesk.Desktop
AppName=Capital Desk
AppVersion=1.2.0
AppPublisher=Capital Desk
DefaultDirName={localappdata}\Programs\CapitalDesk
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\CapitalDesk.exe
CloseApplications=no
RestartApplications=no
WizardStyle=modern
Compression=zip
OutputDir=..\..
#ifdef Bundled
OutputBaseFilename=CapitalDesk-Setup-Local
#else
OutputBaseFilename=CapitalDesk-Setup
#endif

[Files]
Source: "{#Stage}\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
#ifdef Bundled
Source: "{#Stage}\sdk\*"; DestDir: "{app}\sdk"; Flags: ignoreversion
#endif

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "CapitalDesk"; ValueData: """{app}\CapitalDesk.exe"" --background"; Flags: uninsdeletevalue

[Icons]
Name: "{userprograms}\Capital Desk"; Filename: "{app}\CapitalDesk.exe"
Name: "{userprograms}\Capital Desk - Stop"; Filename: "{app}\CapitalDesk.exe"; Parameters: "--stop"

[Run]
Filename: "{app}\CapitalDesk.exe"; Parameters: "--background"; Flags: nowait runhidden
Filename: "{app}\CapitalDesk.exe"; Description: "Open Capital Desk"; Flags: postinstall nowait skipifsilent

[Code]
function StopDesktop(): Boolean;
var
  Code: Integer;
  Launcher: String;
begin
  Launcher := ExpandConstant('{app}\CapitalDesk.exe');
  Result := True;
  if FileExists(Launcher) then
    Result := Exec(Launcher, '--stop', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  if not StopDesktop() then Result := 'Please close Capital Desk and retry.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopDesktop();
end;

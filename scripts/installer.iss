; Used by package-windows.mjs, which passes the version.
#ifndef Version
  #error Run "pnpm package:windows" instead.
#endif

[Setup]
AppId={{7A6E2B0C-53E4-4C0B-9C1D-2F4C7E1B8A95}
AppName=PhonePilot
AppVersion={#Version}
AppPublisher=Axcel Blade
AppPublisherURL=https://github.com/axcel-blade/PhonePilot-Desktop
VersionInfoVersion={#Version}
; For this Windows user only, so it never asks for administrator rights.
PrivilegesRequired=lowest
DefaultDirName={autopf}\PhonePilot
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
SourceDir=..
OutputDir=release
OutputBaseFilename=PhonePilot-Setup-{#Version}
SetupIconFile=apps\desktop\assets\icon.ico
UninstallDisplayIcon={app}\PhonePilot.exe
WizardStyle=modern
WizardImageFile=scripts\images\side-164.bmp,scripts\images\side-328.bmp
Compression=lzma2/max
SolidCompression=yes
; AI clients run the MCP server from the same program, which would keep files in use.
CloseApplications=force
CloseApplicationsFilter=*.exe,*.dll,*.pak,*.bin
RestartApplications=no

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[InstallDelete]
; Nothing from an older version may stay behind.
Type: filesandordirs; Name: "{app}\resources"

[Files]
Source: "release\PhonePilot\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\PhonePilot"; Filename: "{app}\PhonePilot.exe"; AppUserModelID: "app.phonepilot.desktop"
Name: "{autodesktop}\PhonePilot"; Filename: "{app}\PhonePilot.exe"; AppUserModelID: "app.phonepilot.desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\PhonePilot.exe"; Description: "{cm:LaunchProgram,PhonePilot}"; Flags: nowait postinstall skipifsilent
; PhonePilot started this update itself, so it opens again.
Filename: "{app}\PhonePilot.exe"; Flags: nowait; Check: IsUpdate

[UninstallDelete]
; Only the browser engine's cache. Pairings and settings are handled below.
Type: filesandordirs; Name: "{userappdata}\PhonePilot"

[Code]
function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:update|no}') = 'yes';
end;

procedure QuitPhonePilot(Folder: String);
var
  Code: Integer;
begin
  if not FileExists(Folder + '\PhonePilot.exe') then
    exit;
  Exec(Folder + '\PhonePilot.exe', '--quit', Folder, SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(3000);
  { adb keeps running in the background. Other programs that use it start it again by themselves. }
  Exec(Folder + '\resources\scrcpy\adb.exe', 'kill-server', Folder, SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  QuitPhonePilot(ExpandConstant('{app}'));
  Result := '';
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Code: Integer;
  Data: String;
begin
  if Step = usUninstall then
  begin
    QuitPhonePilot(ExpandConstant('{app}'));
    { MCP servers that an AI client still runs. }
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM PhonePilot.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Sleep(500);
  end;
  if Step = usPostUninstall then
  begin
    Data := GetEnv('USERPROFILE') + '\.phonepilot';
    if DirExists(Data) and (SuppressibleMsgBox(
      'Also delete your paired phones, settings, action log and transferred files?' + #13#10 + Data,
      mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES) then
      DelTree(Data, True, True, True);
  end;
end;

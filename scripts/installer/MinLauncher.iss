#define AppName "MinLauncher"
#define AppVersion GetEnv("MINLAUNCHER_APP_VERSION")
#define AppFileVersion GetEnv("MINLAUNCHER_FILE_VERSION")
#define AppSemVer GetEnv("MINLAUNCHER_PACKAGE_VERSION")
#define AppExe GetEnv("MINLAUNCHER_APP_EXE")
#define WebView2Bootstrapper GetEnv("MINLAUNCHER_WEBVIEW2_BOOTSTRAPPER")
#define OutputDirectory GetEnv("MINLAUNCHER_SETUP_OUTPUT")

#if AppVersion == ""
  #error "MINLAUNCHER_APP_VERSION is required"
#endif
#if AppFileVersion == ""
  #error "MINLAUNCHER_FILE_VERSION is required"
#endif
#if AppSemVer == ""
  #error "MINLAUNCHER_PACKAGE_VERSION is required"
#endif
#if AppExe == ""
  #error "MINLAUNCHER_APP_EXE is required"
#endif
#if WebView2Bootstrapper == ""
  #error "MINLAUNCHER_WEBVIEW2_BOOTSTRAPPER is required"
#endif
#if OutputDirectory == ""
  #error "MINLAUNCHER_SETUP_OUTPUT is required"
#endif

[Setup]
AppId={{8F11F2D9-7C5C-41E2-B40E-50ACDB1B9A06}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
UninstallDisplayName={#AppName} {#AppVersion}
DefaultDirName={localappdata}\MinLauncher
DefaultGroupName=MinLauncher
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\minlaucher.exe
OutputDir={#OutputDirectory}
OutputBaseFilename=MinLauncher_{#AppSemVer}_x64-setup
SetupIconFile=..\..\crates\ml-desktop\icons\icon.ico
WizardImageFile=..\..\crates\ml-desktop\icons\setup-sidebar.bmp
WizardSmallImageFile=..\..\crates\ml-desktop\icons\setup-wizard-small.bmp
WizardImageStretch=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
CloseApplications=yes
RestartApplications=no
WizardStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes
VersionInfoVersion={#AppFileVersion}
VersionInfoProductName=MinLauncher
VersionInfoProductVersion={#AppFileVersion}
VersionInfoCompany=Mingle
VersionInfoDescription=MinLauncher Windows x64 Setup

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на рабочем столе"; GroupDescription: "Дополнительные ярлыки:"; Flags: unchecked

[Files]
Source: "{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#WebView2Bootstrapper}"; DestDir: "{tmp}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: deleteafterinstall

[Icons]
Name: "{group}\MinLauncher"; Filename: "{app}\minlaucher.exe"
Name: "{autodesktop}\MinLauncher"; Filename: "{app}\minlaucher.exe"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Устанавливается Microsoft Edge WebView2 Runtime..."; Flags: runhidden waituntilterminated; Check: not IsWebView2Installed
Filename: "{app}\minlaucher.exe"; Description: "Запустить MinLauncher"; Flags: postinstall nowait skipifsilent

[Code]
function IsWebView2Installed: Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(HKLM64,
    'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'pv', Version) and (Version <> '') and (Version <> '0.0.0.0');
  if Result then
    Exit;

  Result := RegQueryStringValue(HKLM32,
    'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'pv', Version) and (Version <> '') and (Version <> '0.0.0.0');
  if Result then
    Exit;

  Result := RegQueryStringValue(HKCU,
    'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'pv', Version) and (Version <> '') and (Version <> '0.0.0.0');
end;

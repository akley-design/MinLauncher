$ErrorActionPreference = "Stop"

$securityModule = Join-Path $PSHOME "Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1"
if (Test-Path -LiteralPath $securityModule -PathType Leaf) {
  Import-Module -Name $securityModule -ErrorAction Stop
} else {
  Import-Module Microsoft.PowerShell.Security -ErrorAction Stop
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$targetDirectory = $env:CARGO_TARGET_DIR
if ([string]::IsNullOrWhiteSpace($targetDirectory)) {
  $cargoConfig = Join-Path $repoRoot ".cargo\config.toml"
  $cargoConfigText = Get-Content -LiteralPath $cargoConfig -Raw
  if ($cargoConfigText -notmatch '(?m)^target-dir\s*=\s*"([^"]+)"') {
    throw "Could not resolve target-dir from $cargoConfig"
  }
  $targetDirectory = $Matches[1]
}
$targetDirectory = [System.IO.Path]::GetFullPath($targetDirectory)

$package = Get-Content -LiteralPath (Join-Path $repoRoot "package.json") -Raw | ConvertFrom-Json
$uiPackage = Get-Content -LiteralPath (Join-Path $repoRoot "apps\ui\package.json") -Raw | ConvertFrom-Json
$tauriConfig = Get-Content -LiteralPath (Join-Path $repoRoot "crates\ml-desktop\tauri.conf.json") -Raw | ConvertFrom-Json
$installerConfigPath = Join-Path $repoRoot "crates\ml-desktop\tauri.installer.conf.json"
$installerConfig = Get-Content -LiteralPath $installerConfigPath -Raw | ConvertFrom-Json
$cargoManifest = Get-Content -LiteralPath (Join-Path $repoRoot "Cargo.toml") -Raw
$packageVersion = [string]$package.version
$cargoVersionMatch = [System.Text.RegularExpressions.Regex]::Match(
  $cargoManifest,
  '(?ms)^\[workspace\.package\].*?^version\s*=\s*"([^"]+)"'
)
if (-not $cargoVersionMatch.Success) {
  throw "Could not read the Cargo workspace package version."
}
$cargoVersion = $cargoVersionMatch.Groups[1].Value
$versions = @{
  "Cargo.toml" = $cargoVersion
  "package.json" = $packageVersion
  "apps/ui/package.json" = [string]$uiPackage.version
  "tauri.conf.json" = [string]$tauriConfig.version
  "tauri.installer.conf.json" = [string]$installerConfig.version
}
if (@($versions.Values | Select-Object -Unique).Count -ne 1) {
  $versionSummary = ($versions.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ", "
  throw "Release versions differ: $versionSummary"
}
$packageVersionMatch = [System.Text.RegularExpressions.Regex]::Match(
  $packageVersion,
  '^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$'
)
if (-not $packageVersionMatch.Success) {
  throw "Application version is not valid SemVer: $packageVersion"
}
$displayVersion = "$($packageVersionMatch.Groups[1].Value).$($packageVersionMatch.Groups[2].Value)$($packageVersionMatch.Groups[4].Value)"
$fileVersion = "$($packageVersionMatch.Groups[1].Value).$($packageVersionMatch.Groups[2].Value).$($packageVersionMatch.Groups[3].Value).0"

$appExe = Join-Path $targetDirectory "release\minlaucher.exe"
$installerScript = Join-Path $PSScriptRoot "installer\MinLauncher.iss"
$publicDirectory = Join-Path $repoRoot "apps\site\public"
$webViewDirectory = Join-Path $targetDirectory "inno"
$webViewBootstrapper = Join-Path $webViewDirectory "MicrosoftEdgeWebview2Setup.exe"
$newSetup = Join-Path $publicDirectory "MinLauncher_${packageVersion}_x64-setup.exe"

if (-not (Test-Path -LiteralPath $appExe -PathType Leaf)) {
  throw "Tauri application executable not found: $appExe. Run npm run tauri:build:installer first."
}
if (-not (Test-Path -LiteralPath $installerScript -PathType Leaf)) {
  throw "Inno Setup script not found: $installerScript"
}

$isccCandidates = @(
  (Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1),
  (Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe"),
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
  (Join-Path $env:LOCALAPPDATA "Inno Setup 6\ISCC.exe")
) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) }
if (-not $isccCandidates) {
  throw "ISCC.exe was not found. Install Inno Setup 6.7.3 or newer and retry."
}
$iscc = [string]($isccCandidates | Select-Object -First 1)

New-Item -ItemType Directory -Path $webViewDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $publicDirectory -Force | Out-Null
Invoke-WebRequest `
  -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" `
  -OutFile $webViewBootstrapper
$signature = Get-AuthenticodeSignature -LiteralPath $webViewBootstrapper
if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Subject -notmatch "Microsoft Corporation") {
  throw "Microsoft WebView2 bootstrapper signature verification failed: $($signature.Status)"
}

$env:MINLAUNCHER_APP_VERSION = $displayVersion
$env:MINLAUNCHER_FILE_VERSION = $fileVersion
$env:MINLAUNCHER_PACKAGE_VERSION = $packageVersion
$env:MINLAUNCHER_APP_EXE = [System.IO.Path]::GetFullPath($appExe)
$env:MINLAUNCHER_WEBVIEW2_BOOTSTRAPPER = [System.IO.Path]::GetFullPath($webViewBootstrapper)
$env:MINLAUNCHER_SETUP_OUTPUT = [System.IO.Path]::GetFullPath($publicDirectory)
& $iscc $installerScript
if ($LASTEXITCODE -ne 0) {
  throw "ISCC.exe failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path -LiteralPath $newSetup -PathType Leaf)) {
  throw "Inno Setup did not create the expected installer: $newSetup"
}

$publicRoot = [System.IO.Path]::GetFullPath($publicDirectory).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$obsoleteInstallers = @(
  "MinLauncher_0.1.1-beta_x64-setup.exe",
  "MinLauncher_0.1.2.0-alpha.beta_x64-setup.exe"
)
foreach ($obsoleteName in $obsoleteInstallers) {
  $obsoletePath = [System.IO.Path]::GetFullPath((Join-Path $publicDirectory $obsoleteName))
  if (-not $obsoletePath.StartsWith($publicRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to remove a path outside the site assets: $obsoletePath"
  }
  if (Test-Path -LiteralPath $obsoletePath -PathType Leaf) {
    Remove-Item -LiteralPath $obsoletePath -Force
  }
}

$setupInfo = Get-Item -LiteralPath $newSetup
$setupHash = Get-FileHash -LiteralPath $newSetup -Algorithm SHA256
Write-Output "Inno Setup: $iscc"
Write-Output "Version: $displayVersion ($packageVersion)"
Write-Output "Installer: $newSetup"
Write-Output "Size: $($setupInfo.Length) bytes"
Write-Output "SHA-256: $($setupHash.Hash)"

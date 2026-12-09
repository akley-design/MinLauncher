$ErrorActionPreference = "Stop"

# Inno Setup builder for MinLauncher.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File setup/build-inno.ps1
#
# The version comes from Cargo.toml (the single source of truth). The
# launcher exe defaults to the Cargo target directory and can be
# overridden with $env:MINLAUNCHER_EXE_PATH; ISCC.exe is located via
# $env:INNO_ISCC or the usual install spots.

$repoRoot = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $PSScriptRoot "build"
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

$cargoToml = Get-Content -LiteralPath (Join-Path $repoRoot "Cargo.toml") -Raw
$version = [regex]::Match($cargoToml, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if (-not $version) { throw "Cargo.toml: workspace version not found" }
$core = ($version -split '-')[0]
$parts = @($core -split '\.')
while ($parts.Count -lt 4) { $parts += "0" }
$fileVersion = ($parts[0..3] -join '.')

function Resolve-TargetDir {
    if ($env:CARGO_TARGET_DIR) { return $env:CARGO_TARGET_DIR }
    $cfgPath = Join-Path $repoRoot ".cargo\config.toml"
    if (Test-Path -LiteralPath $cfgPath) {
        $cfg = Get-Content -LiteralPath $cfgPath -Raw
        $m = [regex]::Match($cfg, 'target-dir\s*=\s*"([^"]+)"')
        if ($m.Success) { return $m.Groups[1].Value }
    }
    return Join-Path $repoRoot "target"
}

$exe = $env:MINLAUNCHER_EXE_PATH
if (-not $exe) { $exe = Join-Path (Resolve-TargetDir) "release\minlaucher.exe" }
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "launcher exe not found: $exe (build it first or set MINLAUNCHER_EXE_PATH)"
}

$webview2 = Join-Path $buildDir "MicrosoftEdgeWebview2Setup.exe"
if (-not (Test-Path -LiteralPath $webview2 -PathType Leaf)) {
    Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $webview2
}

$iscc = @(
    $env:INNO_ISCC,
    (Join-Path $env:LOCALAPPDATA "minlaucher-build\inno-app\ISCC.exe"),
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $iscc) { throw "ISCC.exe not found; set INNO_ISCC or install Inno Setup 6" }

$env:MINLAUNCHER_APP_VERSION = $version
$env:MINLAUNCHER_FILE_VERSION = $fileVersion
$env:MINLAUNCHER_PACKAGE_VERSION = $version
$env:MINLAUNCHER_APP_EXE = $exe
$env:MINLAUNCHER_WEBVIEW2_BOOTSTRAPPER = $webview2
$env:MINLAUNCHER_SETUP_OUTPUT = $buildDir

& $iscc (Join-Path $repoRoot "scripts\installer\MinLauncher.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE" }

$setup = Get-ChildItem -LiteralPath $buildDir -Filter "MinLauncher_*_x64-setup.exe" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw "Inno did not produce a setup exe in $buildDir" }
$setupHash = (Get-FileHash -LiteralPath $setup.FullName -Algorithm SHA256).Hash.ToLower()
Write-Output "Setup: $($setup.FullName)"
Write-Output "Setup size: $($setup.Length) bytes"
Write-Output "Setup SHA-256: $setupHash"

if (Get-Command node -ErrorAction SilentlyContinue) {
    & node (Join-Path $repoRoot "scripts\check-size.mjs") $exe
    if ($LASTEXITCODE -ne 0) { throw "installed size exceeds the budget" }
}

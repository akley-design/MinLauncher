$ErrorActionPreference = "Stop"

# Custom MinLauncher setup builder.
# Reads setup/setup.toml, packs the payload, bakes the manifest and links
# the tiny native stub. No admin rights needed.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File setup/build.ps1

$repoRoot = Split-Path -Parent $PSScriptRoot
$tomlPath = Join-Path $repoRoot "setup\setup.toml"
$nativeDir = Join-Path $repoRoot "setup\native"
$buildDir = Join-Path $repoRoot "setup\build"

function Get-TomlValue([string]$text, [string]$key) {
    $match = [regex]::Match($text, '(?m)^\s*' + [regex]::Escape($key) + '\s*=\s*"([^"]*)"')
    if (-not $match.Success) { throw "setup.toml: missing key $key" }
    return $match.Groups[1].Value
}

function Get-TomlList([string]$text, [string]$key) {
    $match = [regex]::Match($text, '(?m)^\s*' + [regex]::Escape($key) + '\s*=\s*\[([^\]]*)\]')
    if (-not $match.Success) { throw "setup.toml: missing list key $key" }
    return @($match.Groups[1].Value -split ',' | ForEach-Object { $_.Trim().Trim('"') } | Where-Object { $_ -ne '' })
}

$toml = Get-Content -LiteralPath $tomlPath -Raw
$appName = Get-TomlValue $toml "app_name"
$version = Get-TomlValue $toml "version"
# The workspace version in Cargo.toml is the single source of truth;
# setup.toml carries placeholder names derived from it at build time.
$cargoToml = Get-Content -LiteralPath (Join-Path $repoRoot "Cargo.toml") -Raw
$cargoVersion = [regex]::Match($cargoToml, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if ($cargoVersion -and $cargoVersion -ne $version) {
    $payloadUrl = $payloadUrl.Replace($version, $cargoVersion)
    $payloadLocal = $payloadLocal.Replace($version, $cargoVersion)
    $outputRel = $outputRel.Replace($version, $cargoVersion)
    $version = $cargoVersion
}
$exeName = Get-TomlValue $toml "exe"
$installSubdir = Get-TomlValue $toml "install_subdir"
$payloadUrl = Get-TomlValue $toml "payload_url"
$payloadLocal = Get-TomlValue $toml "payload_local"
$webview2Url = Get-TomlValue $toml "webview2_url"
$iconRel = Get-TomlValue $toml "icon"
$outputRel = Get-TomlValue $toml "output"
$payloadFiles = Get-TomlList $toml "payload_files"
if ($env:MINLAUNCHER_EXE_PATH) { $payloadFiles = @($env:MINLAUNCHER_EXE_PATH) }

$versionMatch = [regex]::Match($version, '^(\d+)\.(\d+)\.(\d+)')
if (-not $versionMatch.Success) { throw "setup.toml: version is not SemVer: $version" }

New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

# --- payload -------------------------------------------------------------
$payloadPath = Join-Path $buildDir (Split-Path $payloadLocal -Leaf)
if (Test-Path -LiteralPath $payloadPath) { Remove-Item -LiteralPath $payloadPath -Force }
$stageDir = Join-Path $buildDir "payload-stage"
if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
foreach ($relative in $payloadFiles) {
    if ([System.IO.Path]::IsPathRooted($relative)) {
        $source = $relative
    } else {
        $source = Join-Path $repoRoot $relative
    }
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "payload file not found: $source" }
    Copy-Item -LiteralPath $source -Destination (Join-Path $stageDir (Split-Path $source -Leaf)) -Force
}
Compress-Archive -Path (Join-Path $stageDir '*') -DestinationPath $payloadPath -Force
Remove-Item -LiteralPath $stageDir -Recurse -Force
$payloadHash = (Get-FileHash -LiteralPath $payloadPath -Algorithm SHA256).Hash.ToLower()
$payloadSize = (Get-Item -LiteralPath $payloadPath).Length

# --- generated headers ---------------------------------------------------
@'
#define APP_NAME "{0}"
#define APP_NAME_W L"{0}"
#define APP_VERSION "{1}"
#define PAYLOAD_URL "{2}"
#define PAYLOAD_SHA256 "{3}"
#define PAYLOAD_EXE "{4}"
#define PAYLOAD_LOCAL_W L"{5}"
#define INSTALL_SUBDIR_W L"{6}"
#define WEBVIEW2_URL_A "{7}"
'@ -f $appName, $version, $payloadUrl, $payloadHash, $exeName, $payloadLocal, $installSubdir, $webview2Url |
    Set-Content -LiteralPath (Join-Path $nativeDir "setup_manifest.h") -Encoding Ascii -NoNewline

@'
#define ML_VER_MAJ {0}
#define ML_VER_MIN {1}
#define ML_VER_PAT {2}
#define ML_VER_STR "{3}"
'@ -f $versionMatch.Groups[1].Value, $versionMatch.Groups[2].Value, $versionMatch.Groups[3].Value, $version |
    Set-Content -LiteralPath (Join-Path $nativeDir "setup_version.h") -Encoding Ascii -NoNewline

Copy-Item -LiteralPath (Join-Path $repoRoot $iconRel) -Destination (Join-Path $nativeDir "app.ico") -Force

# --- compile ---------------------------------------------------------------
$winlibsDir = Join-Path $env:LOCALAPPDATA "minlaucher-build\winlibs\mingw64\bin"
$gcc = Join-Path $winlibsDir "x86_64-w64-mingw32-gcc.exe"
$windres = Join-Path $winlibsDir "windres.exe"
if (-not (Test-Path -LiteralPath $gcc)) { throw "MinGW gcc not found: $gcc" }
$env:RUSTUP_TOOLCHAIN = $null
$output = Join-Path $repoRoot $outputRel
$objs = @()
Push-Location $nativeDir
try {
    & $windres setup.rc setup_res.o 2>&1 | ForEach-Object { Write-Output $_ }
    if ($LASTEXITCODE -ne 0) { throw "windres failed with exit code $LASTEXITCODE" }
    $sources = @('stub.c', 'miniz.c', 'miniz_tdef.c', 'miniz_tinfl.c', 'miniz_zip.c', 'setup_res.o')
    $gccArgs = @('-Os', '-s', '-mwindows', '-ffunction-sections', '-fdata-sections', '-Wl,--gc-sections') +
        $sources +
        @('-o', $output, '-lwinhttp', '-lbcrypt', '-lcrypt32', '-lwintrust', '-lshell32', '-lole32', '-loleaut32', '-luuid',
          '-lcomctl32', '-DMINIZ_NO_ARCHIVE_WRITING_APIS')
    & $gcc @gccArgs 2>&1 | ForEach-Object { Write-Output $_ }
    if ($LASTEXITCODE -ne 0) { throw "gcc failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

$setupSize = (Get-Item -LiteralPath $output).Length
$setupHash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLower()
Write-Output "Payload: $payloadPath"
Write-Output "Payload size: $payloadSize bytes"
Write-Output "Payload SHA-256: $payloadHash"
Write-Output "Setup: $output"
Write-Output "Setup size: $setupSize bytes"
Write-Output "Setup SHA-256: $setupHash"

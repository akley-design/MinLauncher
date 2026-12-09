$ErrorActionPreference = "Stop"

$targetRoot = Join-Path $env:PUBLIC "minlaucher-target"
$nsisDirectory = Join-Path $targetRoot "release\nsis\x64"
$installerScript = Join-Path $nsisDirectory "installer.nsi"
$makensis = Join-Path $env:LOCALAPPDATA "tauri\NSIS\makensis.exe"
$outputInstaller = Join-Path $nsisDirectory "nsis-output.exe"
$bundleDirectory = Join-Path $targetRoot "release\bundle\nsis"
$installerConfig = Join-Path $PSScriptRoot "..\crates\ml-desktop\tauri.installer.conf.json"
if (-not (Test-Path -LiteralPath $installerConfig -PathType Leaf)) {
  throw "Tauri installer configuration was not found: $installerConfig"
}
$installerVersion = (Get-Content -LiteralPath $installerConfig -Raw | ConvertFrom-Json).version
if ($installerVersion -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
  throw "Tauri installer version is not valid SemVer: $installerVersion"
}
$bundleInstaller = Join-Path $bundleDirectory "MinLauncher_${installerVersion}_x64-setup.exe"

foreach ($requiredPath in @($installerScript, $makensis)) {
  if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
    throw "Required NSIS build file was not found: $requiredPath"
  }
}

$scriptText = [System.IO.File]::ReadAllText($installerScript)
$newline = if ($scriptText.Contains("`r`n")) { "`r`n" } else { "`n" }

$pageMarker = "Var ReinstallPageCheck"
if (-not $scriptText.Contains($pageMarker)) {
  throw "Could not find the Tauri reinstall-page variable in $installerScript"
}
$scriptText = $scriptText.Replace(
  $pageMarker,
  "Var AutoUninstall$newline$pageMarker"
)

$pageBlock = @(
  '    ${NSD_SetFocus} $R2',
  '    nsDialogs::Show'
) -join $newline
$autoPageBlock = @(
  '    ${NSD_SetFocus} $R2',
  '    StrCpy $AutoUninstall 1',
  '    Call PageLeaveReinstall',
  '    StrCpy $AutoUninstall 0',
  '    StrCmp $0 0 reinstall_removed 0',
  '    Quit',
  '  reinstall_removed:',
  '    Abort',
  '    nsDialogs::Show'
) -join $newline
if (-not $scriptText.Contains($pageBlock)) {
  throw "Could not find the Tauri reinstall-page body in $installerScript"
}
$scriptText = $scriptText.Replace($pageBlock, $autoPageBlock)

$leaveMarker = @(
  'Function PageLeaveReinstall',
  '  ${NSD_GetState} $R2 $R1'
) -join $newline
$leaveReplacement = @(
  'Function PageLeaveReinstall',
  '  ${If} $AutoUninstall = 1',
  '    Goto reinst_uninstall',
  '  ${EndIf}',
  '  ${NSD_GetState} $R2 $R1'
) -join $newline
if (-not $scriptText.Contains($leaveMarker)) {
  throw "Could not find the Tauri reinstall-page leave handler in $installerScript"
}
$scriptText = $scriptText.Replace($leaveMarker, $leaveReplacement)

$uninstallMarker = @(
  '      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"',
  '      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE'
) -join $newline
$uninstallReplacement = @(
  '      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"',
  '      ${IfThen} $AutoUninstall = 1 ${|} StrCpy $R1 "$R1 /S" ${|} ; run old uninstaller without a blocking page',
  '      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE'
) -join $newline
if (-not $scriptText.Contains($uninstallMarker)) {
  throw "Could not find the Tauri uninstall command in $installerScript"
}
$scriptText = $scriptText.Replace($uninstallMarker, $uninstallReplacement)

[System.IO.File]::WriteAllText(
  $installerScript,
  $scriptText,
  [System.Text.UTF8Encoding]::new($false)
)

Push-Location $nsisDirectory
try {
  & $makensis /INPUTCHARSET UTF8 /V2 "installer.nsi"
  if ($LASTEXITCODE -ne 0) {
    throw "makensis failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

if (-not (Test-Path -LiteralPath $outputInstaller -PathType Leaf)) {
  throw "makensis did not create the expected installer: $outputInstaller"
}
New-Item -ItemType Directory -Path $bundleDirectory -Force | Out-Null
Copy-Item -LiteralPath $outputInstaller -Destination $bundleInstaller -Force
Write-Output "Final installer: $bundleInstaller"

# Install only on the disposable Actions runner, never on a developer's machine.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or -not $env:RUNNER_TEMP) {
    throw 'This package smoke check requires a Windows GitHub Actions runner.'
}

$repoRoot = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json).version
$installer = Join-Path $repoRoot "release\epub-ts-$version-x86_64-pc-windows.exe"
$source = Join-Path $repoRoot 'release\epub.ts.exe'
$defaultInstallDir = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'epub.ts'
$installDir = Join-Path $env:RUNNER_TEMP 'epub ts package check\app'
$installed = Join-Path $installDir 'epub.ts.exe'
$uninstallKey = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\epub.ts'
$associationKey = 'HKLM:\Software\Classes\epub.ts.Document\shell\open\command'
$startupShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'epub.ts.lnk'
$commonStartupShortcut = Join-Path ([Environment]::GetFolderPath('CommonStartup')) 'epub.ts.lnk'
$legacyStartupScript = Join-Path $installDir 'epub.ts-startup.cmd'

function Invoke-PackageProcess([string] $Path, [string] $Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
    if (-not $process.WaitForExit(120000)) {
        $process.Kill()
        throw "Process timed out: $Path $Arguments"
    }
    if ($process.ExitCode -ne 0) {
        throw "Process failed ($($process.ExitCode)): $Path $Arguments"
    }
}

function Invoke-PackageUninstall([string] $Directory) {
    $uninstaller = Join-Path $env:RUNNER_TEMP 'epub ts package check uninstall.exe'
    Copy-Item -LiteralPath (Join-Path $Directory 'Uninstall.exe') -Destination $uninstaller
    try {
        # _?= must be the final, unquoted argument and makes this process waitable.
        Invoke-PackageProcess $uninstaller "/S _?=$Directory"
    } finally {
        Remove-Item -LiteralPath $uninstaller
    }
}

# Confirm the linked executable is x64 GUI PE with an embedded resource table.
$bytes = [IO.File]::ReadAllBytes($source)
$pe = [BitConverter]::ToInt32($bytes, 0x3c)
if ([BitConverter]::ToUInt32($bytes, $pe) -ne 0x4550 -or
    [BitConverter]::ToUInt16($bytes, $pe + 4) -ne 0x8664 -or
    [BitConverter]::ToUInt16($bytes, $pe + 24) -ne 0x20b -or
    [BitConverter]::ToUInt16($bytes, $pe + 24 + 68) -ne 2 -or
    [BitConverter]::ToUInt32($bytes, $pe + 24 + 112 + 16) -eq 0) {
    throw 'Launcher must be a Windows x64 GUI executable with embedded resources.'
}

# Verify the default path on a clean install before testing the /D override.
Invoke-PackageProcess $installer '/S'
if ((Get-ItemProperty $uninstallKey).InstallLocation -ne $defaultInstallDir -or
    -not (Test-Path -LiteralPath (Join-Path $defaultInstallDir 'epub.ts.exe') -PathType Leaf)) {
    throw 'Clean installation did not use the default Program Files directory.'
}
Invoke-PackageUninstall $defaultInstallDir
if ((Test-Path $defaultInstallDir) -or (Test-Path $uninstallKey)) {
    throw 'Uninstall left the default installation directory or registration behind.'
}

# /D must be the final, unquoted argument, even for paths with spaces.
Invoke-PackageProcess $installer "/S /D=$installDir"
if ((Test-Path $startupShortcut) -or (Test-Path $commonStartupShortcut) -or (Test-Path $legacyStartupScript)) {
    throw 'Startup must be opt-in and must not install a CMD script.'
}
if ((Get-FileHash $installed).Hash -ne (Get-FileHash $source).Hash) {
    throw 'Installed launcher differs from the packaged executable.'
}
$registration = Get-ItemProperty $uninstallKey
if ($registration.DisplayVersion -ne $version -or $registration.InstallLocation -ne $installDir) {
    throw 'Installed application version or location is incorrect.'
}
$openCommand = (Get-Item $associationKey).GetValue('')
if ($openCommand -ne ('"' + $installed + '" open "%1"')) {
    throw 'EPUB file association points to an incorrect command.'
}
$openWith = Get-Item 'HKLM:\Software\Classes\.epub\OpenWithProgids'
if ($openWith.GetValueNames() -notcontains 'epub.ts.Document') {
    throw 'EPUB Open With registration is missing.'
}

Invoke-PackageProcess $installed 'start'
Invoke-PackageProcess $installed 'status'

# Simulate an older install with an all-users shortcut and the legacy CMD file.
$shell = New-Object -ComObject WScript.Shell
$legacyShortcut = $shell.CreateShortcut($commonStartupShortcut)
$legacyShortcut.TargetPath = $installed
$legacyShortcut.Arguments = 'daemon'
$legacyShortcut.Save()
Set-Content -LiteralPath $legacyStartupScript -Value 'rem legacy startup script'
Invoke-PackageProcess $installer '/S'
if ((Get-ItemProperty $uninstallKey).InstallLocation -ne $installDir) {
    throw 'Upgrade did not reuse the registered installation directory.'
}
if ((Test-Path $commonStartupShortcut) -or (Test-Path $legacyStartupScript)) {
    throw 'Upgrade left legacy startup files behind.'
}
$shortcut = $shell.CreateShortcut($startupShortcut)
if (-not (Test-Path $startupShortcut) -or $shortcut.TargetPath -ne $installed -or $shortcut.Arguments -ne 'daemon') {
    throw 'Upgrade did not migrate the startup shortcut to the current user.'
}

Invoke-PackageProcess $installer '/S'
if (-not (Test-Path $startupShortcut)) {
    throw 'Upgrade did not preserve startup opt-in.'
}
if ((Get-FileHash $installed).Hash -ne (Get-FileHash $source).Hash) {
    throw 'Launcher was not preserved during reinstallation.'
}
Invoke-PackageProcess $installed 'start'
Invoke-PackageProcess $installer '/S /AUTOSTART=0'
if (Test-Path $startupShortcut) { throw 'Explicit startup opt-out failed.' }
Invoke-PackageProcess $installer '/S /AUTOSTART=1'
if (-not (Test-Path $startupShortcut)) { throw 'Explicit startup opt-in failed.' }
$legacyShortcut.Save()
Invoke-PackageUninstall $installDir
if ((Test-Path $installed) -or (Test-Path $uninstallKey) -or (Test-Path $associationKey) -or
    (Test-Path $startupShortcut) -or (Test-Path $commonStartupShortcut)) {
    throw 'Uninstall left the executable or application registration behind.'
}
Write-Host 'Windows package verified: resources, install, daemon startup, shortcut migration, upgrade and uninstall.'

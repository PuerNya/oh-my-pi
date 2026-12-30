$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:OS -ne 'Windows_NT') { throw 'Explorer menu tests require Windows.' }

$installer = Join-Path $PSScriptRoot '..\install.ps1'
$tokens = $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
foreach ($name in 'Get-InstallerMessage', 'Invoke-Native', 'Update-ExplorerMenu') {
    $definition = $ast.EndBlock.Statements | Where-Object {
        $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -eq $name
    }
    if (-not $definition) { throw "Missing installer function: $name" }
    . ([scriptblock]::Create($definition.Extent.Text))
}

function Assert-RegistryValue($Key, $Name, $Expected) {
    $actual = [Microsoft.Win32.Registry]::GetValue($Key, $Name, $null)
    if ($actual -cne $Expected) { throw "Expected '$Expected' at $Key [$Name], got '$actual'" }
}

function Assert-Menu($Launcher, $Label = 'Open with OMP') {
    foreach ($key in $folder, $background) {
        Assert-RegistryValue $key '' $Label
        Assert-RegistryValue $key 'Icon' ('"{0}",0' -f $Launcher)
        Assert-RegistryValue $key 'OmpInstaller' 'install.ps1'
    }
    Assert-RegistryValue "$folder\command" '' ('"{0}" --cwd "%1"' -f $Launcher)
    Assert-RegistryValue "$background\command" '' ('"{0}" --cwd "%V\."' -f $Launcher)
}

$id = [guid]::NewGuid().ToString('N')
$ExplorerClasses = "HKEY_CURRENT_USER\Software\OmpMenuTest-$id"
$folder = "$ExplorerClasses\Directory\shell\OhMyPi"
$background = "$ExplorerClasses\Directory\Background\shell\OhMyPi"
$InstallDir = Join-Path ([IO.Path]::GetTempPath()) "OMP menu $id"
$sourceBin = Join-Path $InstallDir 'source bin'
$binary = Join-Path $InstallDir 'omp.exe'
$link = Join-Path $sourceBin 'omp.exe'
$originalBin = $env:BUN_INSTALL_BIN
$originalLanguage = $env:OMP_LANG
$root = $directory = $null
try {
    $root = New-Item -Path "Registry::$ExplorerClasses"
    [Microsoft.Win32.Registry]::SetValue($ExplorerClasses, 'TestOwner', $id)
    $directory = New-Item -ItemType Directory -Path $InstallDir
    New-Item -ItemType Directory -Path $sourceBin | Out-Null
    New-Item -ItemType File -Path $binary, $link | Out-Null

    $Source = $false
    $env:OMP_LANG = 'en-US'
    Update-ExplorerMenu
    Assert-Menu $binary
    $env:OMP_LANG = 'zh-CN'
    Update-ExplorerMenu
    Assert-Menu $binary ([regex]::Unescape('\u4f7f\u7528 OMP \u6253\u5f00'))
    $env:OMP_LANG = 'zh-Hant'

    $env:BUN_INSTALL_BIN = $sourceBin
    $Source = $true
    Update-ExplorerMenu
    Assert-Menu $link

    Update-ExplorerMenu -Remove
    foreach ($key in $folder, $background) {
        if (Test-Path -LiteralPath "Registry::$key") { throw "Menu not removed: $key" }
    }

    [Microsoft.Win32.Registry]::SetValue($folder, '', 'Other application')
    [Microsoft.Win32.Registry]::SetValue("$folder\command", '', 'other.exe "%1"')
    [Microsoft.Win32.Registry]::SetValue($background, 'OmpInstaller', 'other installer')
    $Source = $false
    foreach ($remove in $false, $true) {
        Update-ExplorerMenu -Remove:$remove
        Assert-RegistryValue $folder '' 'Other application'
        Assert-RegistryValue "$folder\command" '' 'other.exe "%1"'
        Assert-RegistryValue $folder 'OmpInstaller' $null
        Assert-RegistryValue $background 'OmpInstaller' 'other installer'
        if (Test-Path -LiteralPath "Registry::$background\command") { throw 'Modified foreign background menu' }
    }
} finally {
    $env:BUN_INSTALL_BIN = $originalBin
    $env:OMP_LANG = $originalLanguage
    try {
        if ($root) {
            $root.Dispose()
            Assert-RegistryValue $ExplorerClasses 'TestOwner' $id
            Remove-Item -LiteralPath "Registry::$ExplorerClasses" -Recurse -Force
            if (Test-Path -LiteralPath "Registry::$ExplorerClasses") { throw "Registry cleanup failed: $ExplorerClasses" }
        }
    } finally {
        if ($directory) {
            [IO.File]::Delete($link)
            [IO.File]::Delete($binary)
            if ([IO.Directory]::Exists($sourceBin)) { [IO.Directory]::Delete($sourceBin) }
            [IO.Directory]::Delete($InstallDir)
        }
    }
}
Write-Host 'Explorer menu registration, reinstall, source switch, removal and foreign entry protection passed.'

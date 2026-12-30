# Run in a fresh PowerShell process. Load only functions, never installer entry points.
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '..\install.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
foreach ($statement in $ast.EndBlock.Statements) {
    if ($statement -is [Management.Automation.Language.FunctionDefinitionAst]) {
        . ([scriptblock]::Create($statement.Extent.Text))
    }
}

function Assert-Equal($Actual, $Expected) {
    if ($Actual -cne $Expected) { throw "Expected '$Expected', got '$Actual'" }
}
function Expect-Failure([scriptblock]$Action, [string]$Pattern) {
    try { & $Action } catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw }
        return
    }
    throw "Expected failure: $Pattern"
}
function Configure-BashShell {}
function git {
    if ($args[0] -eq 'checkout') {
        New-Item -ItemType Directory -Path 'packages\natives\native' -Force | Out-Null
        Set-Content 'packages\natives\package.json' '{"version":"1.2.3"}'
    }
    $global:LASTEXITCODE = 0
}
function bun {
    $global:LASTEXITCODE = 0
    switch ($args[0]) {
        '-e' { 'win32-arm64' }
        'install' {
            if ($args[1] -eq '--no-save') {
                Assert-Equal $args[3] '@oh-my-pi/pi-natives-win32-arm64@1.2.3'
                Assert-Equal $args[4] '--minimum-release-age-excludes=@oh-my-pi/pi-natives-win32-arm64'
                $leaf = 'node_modules\@oh-my-pi\pi-natives-win32-arm64'
                New-Item -ItemType Directory -Path $leaf -Force | Out-Null
                $version = if ($scenario -eq 'mismatch') { '1.2.2' } else { '1.2.3' }
                @{ name = '@oh-my-pi/pi-natives-win32-arm64'; version = $version } | ConvertTo-Json | Set-Content "$leaf\package.json"
                Set-Content "$leaf\pi_natives.win32-arm64.node" '1.2.3'
            }
        }
        'scripts/install-tests/native-version.ts' { Get-Content -LiteralPath $args[1] }
        'packages/coding-agent/src/cli.ts' {
            Assert-Equal $args[1] '--smoke-test'
            Assert-Equal (Get-Content 'packages\natives\native\pi_natives.win32-arm64.node') '1.2.3'
            if ($scenario -eq 'smoke-fail') { $global:LASTEXITCODE = 7 } else { $script:smoked = $true }
        }
        '--cwd=packages/coding-agent' {
            Assert-Equal $args[1] 'link'
            Assert-Equal $script:smoked $true
            $script:linked = $true
        }
        default { throw "Unexpected Bun arguments: $args" }
    }
}
function Get-OmpVersionOutput {
    param([string]$Path, [string]$Format)
    if ($Path.EndsWith('.ps1')) {
        return '{"name":"omp","version":"20.0.0","buildMode":"bytecode","canConvertAot":true}'
    }
    Get-Content -LiteralPath $Path -Raw
    if ($scenario -eq 'rollback') { Remove-Item -LiteralPath $Path }
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('omp installer ' + [guid]::NewGuid())
$previousBun = $env:BUN_INSTALL
$previousLanguage = $env:OMP_LANG
New-Item -ItemType Directory -Path $root | Out-Null
try {
    $env:BUN_INSTALL = $root
    $scenario = 'mismatch'
    $env:OMP_LANG = 'zh-Hans'
    Expect-Failure { Install-ViaBun } '\u539f\u751f\u5305\u4e0d\u7b26\uff1a@oh-my-pi/pi-natives-win32-arm64@1\.2\.2'
    $env:OMP_LANG = 'en-US'
    Expect-Failure { Install-ViaBun } 'Unexpected native package'
    $scenario = 'smoke-fail'
    Expect-Failure { Install-ViaBun } 'smoke test failed'
    Assert-Equal ([bool]$script:linked) $false
    $scenario = 'success'
    Install-ViaBun
    Assert-Equal $script:linked $true

    $Aot = $true
    $stage = Join-Path $root 'stage'
    New-Item -ItemType Directory -Path $stage | Out-Null
    $download = Join-Path $stage 'release.ps1'
    $launcher = Join-Path $root 'omp.exe'
    $companion = Join-Path $root 'omp-bytecode.exe'
    $lockFile = Join-Path $root '.omp-install.lock'
    Set-Content -LiteralPath $download -Value @'
Assert-Equal $args[0] 'convert-aot'
Assert-Equal $args[1] '--out'
Assert-Equal (Split-Path -Parent $args[2]) $PSScriptRoot
Assert-Equal (Get-Content $launcher) 'old'
Assert-Equal (Get-Content $companion) 'sibling'
Assert-Equal (Test-Path -LiteralPath $lockFile -PathType Container) $true
if ($scenario -eq 'success') {
    Expect-Failure $install 'Move'
    Assert-Equal (Test-Path -LiteralPath $lockFile -PathType Container) $true
}
if ($scenario -eq 'launcher-only') { Set-Content $launcher 'winner' }
$scriptPath = Join-Path $PSScriptRoot 'converted'
Set-Content $scriptPath 'yes'
if ($scenario -like 'race*') {
    Set-Content $launcher 'winner'
    Set-Content $companion 'winning-companion'
}
if ($scenario -like '*fail') { exit 7 }
$mode = if ($scenario -eq 'invalid') { 'bytecode' } else { 'aot' }
@{name='omp'; version='20.0.0'; buildMode=$mode} | ConvertTo-Json | Set-Content $args[2]
exit 0
'@
    $digest = (Get-FileHash -LiteralPath $download).Hash
    $install = { Install-VerifiedBinary $download $launcher '20.0.0' $digest }
    Set-Content $lockFile 'occupied'
    Expect-Failure $install '.*'
    Assert-Equal (Get-Content $lockFile) 'occupied'
    Remove-Item -LiteralPath $lockFile
    $marker = Join-Path $root 'omp.bunx'
    Set-Content $marker 'managed'
    Set-Content $launcher 'shim'
    foreach ($Aot in $false, $true) {
        Expect-Failure $install 'omp\.bunx'
        Assert-Equal (Get-Content $launcher) 'shim'
        Assert-Equal (Get-Content $marker) 'managed'
    }
    Remove-Item -LiteralPath $marker
    foreach ($scenario in 'fail', 'invalid', 'race-fail', 'race-success', 'launcher-only', 'rollback', 'success') {
        Set-Content $launcher 'old'
        Set-Content $companion 'sibling'
        if ($scenario -eq 'success') {
            & $install
            Assert-Equal (Get-FileHash -LiteralPath $companion).Hash $digest
            Assert-Equal (Get-Content "$root\.omp-previous-*\omp-bytecode.exe") 'sibling'
            Assert-Equal (Get-Content "$root\.omp-previous-*\omp.exe") 'old'
            Assert-Equal (Get-OmpBuildInfo $launcher).buildMode 'aot'
        } else {
            $pattern = switch ($scenario) {
                invalid { 'verified AOT pair' }
                rollback { 'rolled back the installation' }
                'race-success' { 'changed during AOT conversion' }
                'launcher-only' { 'changed during AOT conversion' }
                default { 'exited with code 7' }
            }
            Expect-Failure $install $pattern
            if ($scenario -like 'race*') {
                Assert-Equal (Get-Content $launcher) 'winner'
                Assert-Equal (Get-Content $companion) 'winning-companion'
            } else {
                $expected = if ($scenario -eq 'launcher-only') { 'winner' } else { 'old' }
                Assert-Equal (Get-Content $launcher) $expected
                Assert-Equal (Get-Content $companion) 'sibling'
            }
        }
        Remove-Item -LiteralPath (Join-Path $stage 'converted')
        Assert-Equal (Test-Path -LiteralPath $lockFile) $false
    }
} finally {
    $env:OMP_LANG = $previousLanguage
    $env:BUN_INSTALL = $previousBun
    [IO.Directory]::Delete($root, $true)
}

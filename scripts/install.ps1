# OMP Coding Agent Installer for Windows
# Usage: irm https://raw.githubusercontent.com/PuerNya/oh-my-pi/main/scripts/install.ps1 | iex
# Or with options:
#   $install = [scriptblock]::Create((irm https://raw.githubusercontent.com/PuerNya/oh-my-pi/main/scripts/install.ps1))
#   & $install -Source
#   & $install -Binary -Ref v<version>
#   & $install -Aot
#   & $install -Uninstall
#   & $install -Purge
#
# The prebuilt binary is the default. A bare -Ref implies -Source.
# -Ref takes any tag/commit/branch with -Source; binary installs take a release
# tag (v<version>). gh verifies the provenance of the fork's GitHub Release
# checksums against the release commit before the binary is installed.
#
# Binary installs preserve detected AOT mode. -Aot requests conversion even
# for a fresh installation, and takes a release tag when used with -Ref.
# Both install modes add "Open with OMP" to File Explorer for the current user.
# -Uninstall removes the menu and omp: the binary this script installs (and its
# user PATH entry if the directory is gone), or the bun/npm global package. It keeps omp's state
# directory (%USERPROFILE%\.omp, or $env:PI_CONFIG_DIR under the profile)
# unless you confirm at the prompt; -Purge uninstalls and deletes that state
# without asking.

param(
    [switch]$Source,
    [switch]$Binary,
    [string]$Ref,
    [switch]$Uninstall,
    [switch]$Purge,
    [switch]$Aot
)

$ErrorActionPreference = "Stop"

if ($PSVersionTable.PSVersion -lt [version]"5.1") {
    throw "Windows PowerShell 5.1 or newer is required (found $($PSVersionTable.PSVersion)). Install PowerShell 7 from https://aka.ms/powershell and re-run the installer."
}

$Repo = "PuerNya/oh-my-pi"
$SourceRef = "main"
$Package = "@oh-my-pi/pi-coding-agent"
$InstallDir = if ($env:PI_INSTALL_DIR) { $env:PI_INSTALL_DIR } else { "$env:LOCALAPPDATA\omp" }
$ExplorerClasses = "HKEY_CURRENT_USER\Software\Classes"
# Windows PowerShell 5.1 (.NET Framework) does not reliably resolve
# [System.Runtime.InteropServices.RuntimeInformation] without an
# assembly-qualified name, while PowerShell 7+ (Core) loads that type from a
# different assembly — so read the OS architecture from the environment
# instead, which works on both. Prefer PROCESSOR_ARCHITEW6432 so a 32-bit
# host on 64-bit Windows still reports the OS architecture.
# Note: PROCESSOR_ARCHITEW6432 is only set for 32-bit (WOW64) processes, so
# x64 PowerShell under ARM64 emulation reports AMD64 and installs the x64
# binary (runs emulated, not natively). Native ARM64 and x86-on-ARM64 hosts
# still resolve to arm64.
$RawArchitecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if (-not $RawArchitecture) {
    throw "Unable to determine Windows architecture"
}
$BuildTarget = switch ($RawArchitecture.ToUpperInvariant()) {
    "AMD64" { "windows-x86_64" }
    "ARM64" { "windows-arm64" }
    default { throw "Unsupported Windows architecture: $RawArchitecture" }
}
$MinimumBunVersion = "1.4.4"

# PowerShell 5.1 raises a terminating NativeCommandError for any line a native
# executable writes to stderr while $ErrorActionPreference is "Stop", regardless
# of the process exit code. Tools like bun and git emit normal progress on
# stderr, so run them with the preference relaxed to "Continue" and let callers
# gate on $LASTEXITCODE. Keep "Stop" for the installer's own cmdlets.
function Invoke-Native {
    param([Parameter(Mandatory = $true)][scriptblock]$Command)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Command
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Test-BunInstalled {
    try {
        $null = Get-Command bun -ErrorAction Stop
        return $true
    } catch {
        return $false
    }
}

function Get-BunVersion {
    try {
        $versionText = (bun --version 2>$null)
        if (-not $versionText) {
            return $null
        }

        $clean = $versionText.Trim().Split("-")[0]
        return [version]$clean
    } catch {
        return $null
    }
}

function Test-BunVersion {
    param([string]$MinimumVersion)

    $currentVersion = Get-BunVersion
    if (-not $currentVersion) {
        return $false
    }

    return $currentVersion -ge [version]$MinimumVersion
}

function Assert-BunVersion {
    param([string]$MinimumVersion)

    if (-not (Test-BunVersion $MinimumVersion)) {
        $current = Get-BunVersion
        $currentText = if ($current) { $current.ToString() } else { "unknown" }
        throw "Bun $MinimumVersion or newer is required. Current version: $currentText. Upgrade Bun at https://bun.sh/docs/installation"
    }
}

function Test-GitInstalled {
    try {
        $null = Get-Command git -ErrorAction Stop
        return $true
    } catch {
        return $false
    }
}

function Find-BashShell {
    # Check Git Bash first (most common on Windows)
    $gitBash = "C:\Program Files\Git\bin\bash.exe"
    if (Test-Path $gitBash) {
        return $gitBash
    }

    # Check bash.exe on PATH (Cygwin, MSYS2, WSL)
    try {
        $bashCmd = Get-Command bash.exe -ErrorAction Stop
        return $bashCmd.Source
    } catch {
        return $null
    }
}

function Configure-BashShell {
    try {
        $settingsDir = Join-Path $env:USERPROFILE ".omp\agent"
        $settingsFile = Join-Path $settingsDir "settings.json"

        # Check if settings.json already has a shellPath configured
        if (Test-Path $settingsFile) {
            try {
                $existingSettings = Get-Content $settingsFile -Raw | ConvertFrom-Json
                if ($existingSettings.shellPath) {
                    Write-Host "Bash shell already configured: $($existingSettings.shellPath)" -ForegroundColor Cyan
                    return
                }
            } catch {
                # Invalid JSON, we'll overwrite it
            }
        }

        $bashPath = Find-BashShell

        if ($bashPath) {
            Write-Host "Found bash shell: $bashPath" -ForegroundColor Cyan

            # Create settings directory if needed
            if (-not (Test-Path $settingsDir)) {
                New-Item -ItemType Directory -Force -Path $settingsDir | Out-Null
            }

            # Read existing settings or create new. ConvertFrom-Json -AsHashtable
            # requires PowerShell 6+; build the hashtable manually so Windows
            # PowerShell 5.1 merges instead of clobbering existing settings.
            $settings = @{}
            if (Test-Path $settingsFile) {
                try {
                    $parsed = Get-Content $settingsFile -Raw | ConvertFrom-Json
                    foreach ($prop in $parsed.PSObject.Properties) {
                        $settings[$prop.Name] = $prop.Value
                    }
                } catch {
                    $settings = @{}
                }
            }

            # Set shellPath
            $settings["shellPath"] = $bashPath

            # Write settings
            $settings | ConvertTo-Json -Depth 10 | Set-Content $settingsFile -Encoding UTF8
            Write-Host "[OK] Configured shell path in $settingsFile" -ForegroundColor Green
        } else {
            Write-Host ""
            Write-Host "No bash shell found - OMP will use its built-in shell." -ForegroundColor Cyan
            Write-Host "  For shell snapshots and interactive terminals, install Git for Windows:" -ForegroundColor Cyan
            Write-Host "    https://git-scm.com/download/win" -ForegroundColor Cyan
            Write-Host "  Or set a custom path in:" -ForegroundColor Cyan
            Write-Host "    $settingsFile" -ForegroundColor Cyan
            Write-Host '    { "shellPath": "C:\\path\\to\\bash.exe" }' -ForegroundColor Cyan
        }
    } catch {
        Write-Host "[WARN] Could not configure bash shell: $_" -ForegroundColor Yellow
    }
}

function Update-ExplorerMenu {
    param([switch]$Remove)

    if (-not $Remove) {
        try {
            $binDir = $InstallDir
            if ($Source) {
                $binDir = @(Invoke-Native { bun pm bin -g 2>$null })[0]
                if ($LASTEXITCODE -ne 0 -or -not $binDir) {
                    throw "Could not locate bun's global bin directory"
                }
            }
            # PATH may still point to a different installation.
            $launcher = (Get-Item -LiteralPath (Join-Path $binDir "omp.exe")).FullName
        } catch {
            Write-Host "[WARN] Could not add the File Explorer menu: $_" -ForegroundColor Yellow
            return
        }
    }

    # A drive root ends in a backslash. Append a dot component so the trailing
    # backslash cannot escape the closing quote in the Windows command line.
    $locations = @{ "Directory" = "%1"; "Directory\Background" = "%V\." }
    foreach ($location in $locations.Keys) {
        $key = "$ExplorerClasses\$location\shell\OhMyPi"
        try {
            # GetValue returns null for a missing key and the default for a missing value.
            $owner = [Microsoft.Win32.Registry]::GetValue($key, "OmpInstaller", "")
            if ($null -ne $owner -and $owner -ne "install.ps1") {
                Write-Host "[WARN] Leaving an existing File Explorer menu at $key untouched." -ForegroundColor Yellow
                continue
            }
            if ($Remove) {
                if ($owner) {
                    Remove-Item -LiteralPath "Registry::$key" -Recurse -Force
                }
                continue
            }

            $command = '"{0}" --cwd "{1}"' -f $launcher, $locations[$location]
            [Microsoft.Win32.Registry]::SetValue($key, "OmpInstaller", "install.ps1")
            [Microsoft.Win32.Registry]::SetValue($key, "", "Open with OMP")
            [Microsoft.Win32.Registry]::SetValue($key, "Icon", ('"{0}",0' -f $launcher))
            [Microsoft.Win32.Registry]::SetValue("$key\command", "", $command)
        } catch {
            Write-Host "[WARN] Could not update the File Explorer menu at ${key}: $_" -ForegroundColor Yellow
        }
    }
}

function Install-Bun {
    Write-Host "Installing bun..."
    Invoke-Native { irm https://bun.sh/install.ps1 | iex }
    # Refresh PATH
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "User") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    Assert-BunVersion $MinimumBunVersion
}

function Install-ViaBun {
    if (-not (Test-GitInstalled)) { throw "git is required to install $Repo from source" }
    $revision = if ($Ref) { $Ref } else { $SourceRef }
    # bun link needs the checkout after installation. Never reuse a user's working tree.
    $bunRoot = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }
    $checkout = Join-Path $bunRoot ("omp-sources\omp-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $checkout -Force | Out-Null
    Write-Host "Installing $Repo at $revision from $checkout"
    $linking = $false
    Push-Location -LiteralPath $checkout
    try {
        Invoke-Native { git init -q }
        if ($LASTEXITCODE -ne 0) { throw "Failed to initialize $checkout" }
        Invoke-Native { git fetch --depth 1 -- "https://github.com/$Repo.git" $revision }
        if ($LASTEXITCODE -ne 0) { throw "Failed to fetch $revision from $Repo" }
        Invoke-Native { git checkout --detach FETCH_HEAD }
        if ($LASTEXITCODE -ne 0) { throw "Failed to check out $revision" }
        Invoke-Native { bun install --frozen-lockfile }
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install workspace dependencies' }
        $native = Get-Content -Raw -LiteralPath 'packages\natives\package.json' | ConvertFrom-Json
        $target = Invoke-Native { bun -e 'console.log(`${process.platform}-${process.arch}`)' }
        if ($LASTEXITCODE -ne 0 -or $target -cnotmatch '^win32-(x64|arm64)$') { throw "Unsupported Bun target: $target" }
        $addon = "@oh-my-pi/pi-natives-$target"
        # Exempt only the release's exact native leaf from the workspace's age floor.
        Invoke-Native { bun install --no-save --ignore-scripts "$addon@$($native.version)" "--minimum-release-age-excludes=$addon" }
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install the matching native addon' }
        # Workspace loads bypass node_modules. Validate the installed leaf before linking.
        $leafDir = Join-Path 'node_modules' $addon
        $leaf = Get-Content -Raw -LiteralPath (Join-Path $leafDir 'package.json') | ConvertFrom-Json
        if ($leaf.name -cne $addon -or $leaf.version -cne $native.version) {
            throw "Unexpected native package: $($leaf.name)@$($leaf.version)"
        }
        $file = "pi_natives.$target.node"
        Copy-Item -LiteralPath (Join-Path $leafDir $file) -Destination "packages\natives\native\$file"
        $stamp = Invoke-Native { bun scripts/install-tests/native-version.ts (Join-Path $checkout "packages\natives\native\$file") }
        if ($LASTEXITCODE -ne 0 -or $stamp -cne $native.version) { throw "Expected native addon version $($native.version)" }
        Invoke-Native { bun packages/coding-agent/src/cli.ts --smoke-test }
        if ($LASTEXITCODE -ne 0) { throw 'Source CLI smoke test failed' }
        # A failed link may already point at the checkout.
        $linking = $true
        Invoke-Native { bun --cwd=packages/coding-agent link }
        if ($LASTEXITCODE -ne 0) { throw "Failed to link omp from $checkout" }
    } finally {
        Pop-Location
        if (-not $linking) { [IO.Directory]::Delete($checkout, $true) }
    }
    Write-Host "Installed omp from $checkout. Keep this directory while the link is in use."
    Configure-BashShell
}

# Minimum accepted stable version for an unpinned installation.
$OmpVersionFloor = "19.8.16"

function Get-OmpVersionOutput {
    param([string]$Path, [string]$Format)
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $Path
    $start.Arguments = "--version $Format"
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)
    try {
        $process.StandardInput.Close()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $null = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(10000)) {
            $process.Kill()
            $null = $process.WaitForExit(5000)
            return
        }
        if ($process.ExitCode -eq 0 -and $stdout.Wait(1000)) { return $stdout.Result.Trim() }
    } finally {
        $process.Dispose()
    }
}

# Probe the actual destination, never an unrelated omp on PATH. Old versions may
# accept --json but still print the plain version and exit successfully.
function Get-OmpBuildInfo {
    param([string]$Path)
    try {
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
        $file = Get-Item -LiteralPath $Path -Force
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
        $report = Get-OmpVersionOutput $file.FullName '--json'
        if ($report -cmatch '^omp/(\d+\.\d+\.\d+(?:-[\w.-]+)?)$') {
            $legacyVersion = $Matches[1]
            $verbose = Get-OmpVersionOutput $file.FullName '--verbose'
            if ($verbose -ceq "omp/$legacyVersion (AOT)") {
                return @{ version = $legacyVersion; buildMode = 'aot' }
            }
            if ($verbose -ceq "omp/$legacyVersion (Bytecode)") {
                return @{ version = $legacyVersion; buildMode = 'bytecode' }
            }
            return
        }
        if (-not $report -or $report[0] -ne '{') { return }
        $info = $report | ConvertFrom-Json -ErrorAction Stop
        if ($info.name -is [string] -and $info.name -ceq 'omp' -and
            $info.version -is [string] -and $info.version -cmatch '^\d+\.\d+\.\d+(?:-[\w.-]+)?$' -and
            $info.buildMode -is [string]) { return $info }
    } catch {
        # A broken or older launcher must not prevent a regular binary repair.
        return
    }
}

function Get-InstallFileIdentity {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return 'absent' }
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer) { throw "Refusing to replace a directory at $Path" }
    return "$($file.CreationTimeUtc.Ticks):$($file.LastWriteTimeUtc.Ticks):$($file.Length):$($file.Attributes)"
}

function Install-VerifiedBinary {
    param([string]$DownloadPath, [string]$OutPath, [string]$Version, [string]$Sha256)
    $dir = Split-Path -Parent $OutPath
    $lock = Join-Path $dir '.omp-install.lock'
    $id = [Guid]::NewGuid().ToString('N')
    $pending = Join-Path $dir ".omp-lock-$id"
    $owned = $pending
    try {
        [IO.Directory]::CreateDirectory((Join-Path $pending $id)) | Out-Null
        [IO.Directory]::Move($pending, $lock)
        $owned = $lock
        Assert-NoBunShim $dir
        Publish-VerifiedBinary $DownloadPath $OutPath $Version $Sha256
    } finally {
        try {
            [IO.Directory]::Delete((Join-Path $owned $id))
            [IO.Directory]::Delete($owned)
        } catch {
            Write-Host "[WARN] Could not release ${owned}: $_" -ForegroundColor Yellow
        }
    }
}

function Assert-NoBunShim {
    param([string]$Directory)
    $marker = Join-Path $Directory 'omp.bunx'
    if (Test-Path -LiteralPath $marker) {
        throw "Conflicting Bun launcher metadata at $marker. Remove the Bun install or choose a different PI_INSTALL_DIR."
    }
}

function Publish-VerifiedBinary {
    param([string]$DownloadPath, [string]$OutPath, [string]$Version, [string]$Sha256)
    $original = Get-InstallFileIdentity $OutPath
    $previous = if (-not $Aot) { Get-OmpBuildInfo $OutPath }
    if (-not $Aot -and (-not $previous -or $previous.buildMode -cne 'aot')) {
        if ((Get-InstallFileIdentity $OutPath) -ne $original) { throw 'Launcher changed during installation' }
        Assert-NoBunShim (Split-Path -Parent $OutPath)
        Move-Item -Force -LiteralPath $DownloadPath -Destination $OutPath
        return
    }

    # Never send an unknown command to an older CLI: it could treat it as a prompt.
    $next = Get-OmpBuildInfo $DownloadPath
    if (-not $next -or $next.version -cne $Version -or $next.buildMode -cne 'bytecode' -or
        $next.canConvertAot -isnot [bool] -or -not $next.canConvertAot) {
        throw "omp $Version does not report support for convert-aot; installation unchanged."
    }
    $dir = Split-Path -Parent $OutPath
    $bytecode = Join-Path $dir 'omp-bytecode.exe'
    $sibling = Get-InstallFileIdentity $bytecode
    $hasBytecode = $sibling -ne 'absent'
    if ($hasBytecode -and -not $Aot) {
        $companion = Get-OmpBuildInfo $bytecode
        if (-not $companion -or $companion.buildMode -cne 'bytecode' -or $companion.version -cne $previous.version) {
            throw "Refusing to replace an unrelated $bytecode. Move it aside and retry."
        }
    }

    $staged = Join-Path (Split-Path -Parent $DownloadPath) 'omp.exe'
    Write-Host 'Converting the staged binary to AOT...'
    Invoke-Native { & $DownloadPath convert-aot --out $staged | Out-Host }
    if ($LASTEXITCODE -ne 0) { throw "convert-aot exited with code $LASTEXITCODE" }
    $actual = Get-OmpBuildInfo $staged
    if (-not $actual -or $actual.version -cne $Version -or $actual.buildMode -cne 'aot' -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $DownloadPath).Hash -ne $Sha256) {
        throw "Expected a verified AOT pair for omp $Version"
    }
    if ((Get-InstallFileIdentity $OutPath) -ne $original -or (Get-InstallFileIdentity $bytecode) -ne $sibling) {
        throw 'Installation changed during AOT conversion; refusing to overwrite it.'
    }

    Assert-NoBunShim $dir
    # File.Move never replaces a concurrent writer. Publish the launcher last.
    $saved = Join-Path $dir ('.omp-previous-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $saved -ErrorAction Stop | Out-Null
    $oldExe = Join-Path $saved 'omp.exe'
    $oldBytecode = Join-Path $saved 'omp-bytecode.exe'
    $installedIdentity = $null
    try {
        if ($hasBytecode) {
            [IO.File]::Move($bytecode, $oldBytecode)
            if ((Get-InstallFileIdentity $oldBytecode) -ne $sibling) { throw 'Bytecode changed during installation' }
        }
        [IO.File]::Move($DownloadPath, $bytecode)
        # NTFS may reuse the previous destination's creation time on rename.
        $installedIdentity = Get-InstallFileIdentity $bytecode
        if ((Get-InstallFileIdentity $OutPath) -ne $original -or
            (Get-FileHash -Algorithm SHA256 -LiteralPath $bytecode).Hash -ne $Sha256) { throw 'Installation changed during publication' }
        if ($original -ne 'absent') {
            [IO.File]::Move($OutPath, $oldExe)
            if ((Get-InstallFileIdentity $oldExe) -ne $original) { throw 'Launcher changed during installation' }
        }
        [IO.File]::Move($staged, $OutPath)
    } catch {
        $reason = $_
        try {
            if ([IO.File]::Exists($oldExe)) { [IO.File]::Move($oldExe, $OutPath) }
            if ($installedIdentity -and (Get-FileHash -Algorithm SHA256 -LiteralPath $bytecode).Hash -eq $Sha256 -and
                (Get-InstallFileIdentity $bytecode) -eq $installedIdentity) {
                [IO.File]::Move($bytecode, $DownloadPath)
            }
            if ([IO.File]::Exists($oldBytecode)) { [IO.File]::Move($oldBytecode, $bytecode) }
            [IO.Directory]::Delete($saved)
        } catch {
            throw "AOT installation failed: $reason. Recovery incomplete; check $saved and ${dir}: $_"
        }
        throw "AOT installation failed; rolled back the installation: $reason"
    }
    try {
        if ($Aot -and ($hasBytecode -or $original -ne 'absent')) {
            Write-Host "Previous files kept in $saved"
        } else {
            [IO.File]::Delete($oldExe)
            if ($hasBytecode) { [IO.File]::Delete($oldBytecode) }
            [IO.Directory]::Delete($saved)
        }
    } catch {
        Write-Host "[WARN] Previous binaries remain in ${saved}: $_" -ForegroundColor Yellow
    }
}

function Install-Binary {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        throw "Install and authenticate GitHub CLI (gh) to verify $Repo releases, or use -Source"
    }
    if ($Ref -and $Ref -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\z') {
        throw "Binary installs take a release tag (v<version>), got: $Ref"
    }
    $release = if ($Ref) { "tags/$Ref" } else { 'latest' }
    $tag = Invoke-Native { gh api --hostname github.com "repos/$Repo/releases/$release" --jq 'select(.draft == false) | .tag_name' }
    if ($LASTEXITCODE -ne 0 -or -not $tag) { throw "No accessible release ($release) in $Repo. Check gh auth status or use -Source." }
    if ($tag -isnot [string] -or ($Ref -and $tag -cne $Ref) -or (-not $Ref -and $tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+\z')) {
        throw "Unexpected release tag for $Repo $release`: $tag"
    }
    $Version = $tag.Substring(1)
    if (-not $Ref -and [version]$Version -lt [version]$OmpVersionFloor) {
        throw "Refusing $tag, older than the minimum $OmpVersionFloor"
    }
    $commit = Invoke-Native { gh api --hostname github.com "repos/$Repo/commits/tags/$tag" --jq .sha }
    if ($LASTEXITCODE -ne 0 -or $commit -isnot [string] -or $commit -cnotmatch '^[0-9a-f]{40}$') {
        throw "Could not resolve $Repo $tag"
    }
    $BinaryName = if ($BuildTarget -eq 'windows-arm64') { 'omp-windows-arm64.exe' } else { 'omp-windows-x64.exe' }
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $dir = (Get-Item -LiteralPath $InstallDir).FullName
    $OutPath = Join-Path $dir 'omp.exe'
    $stage = Join-Path $dir ('.omp-install-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage | Out-Null
    $sums = Join-Path $stage 'SHA256SUMS.txt'
    $DownloadPath = Join-Path $stage $BinaryName
    try {
        Invoke-Native { gh release download $tag --repo "github.com/$Repo" --pattern SHA256SUMS.txt --output $sums }
        if ($LASTEXITCODE -ne 0) { throw "Failed to download SHA256SUMS.txt for $Repo $tag" }
        Invoke-Native { gh attestation verify $sums --hostname github.com --repo $Repo --signer-workflow "$Repo/.github/workflows/fork-compile.yml" --source-ref "refs/tags/$tag" --source-digest $commit }
        if ($LASTEXITCODE -ne 0) { throw "Invalid checksum attestation for $Repo $tag" }
        $name = [regex]::Escape($BinaryName)
        $entries = @(Get-Content -LiteralPath $sums | Where-Object { $_ -cmatch "^\s*\S+\s+$name(\s|$)" })
        if ($entries.Count -ne 1 -or $entries[0] -cnotmatch "^([a-f0-9]{64})  $name$") {
            throw "Missing or ambiguous checksum for $BinaryName in $Repo $tag"
        }
        $ExpectedSha256 = $Matches[1]
        Write-Host "Downloading $BinaryName from $Repo $tag..."
        Invoke-Native { gh release download $tag --repo "github.com/$Repo" --pattern $BinaryName --output $DownloadPath }
        if ($LASTEXITCODE -ne 0) { throw "Failed to download $BinaryName for $Repo $tag" }
        $ActualSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $DownloadPath).Hash.ToLowerInvariant()
        if ($ActualSha256 -ne $ExpectedSha256) {
            throw "Checksum mismatch for ${BinaryName}: expected $ExpectedSha256, got $ActualSha256"
        }
        Install-VerifiedBinary -DownloadPath $DownloadPath -OutPath $OutPath -Version $Version -Sha256 $ExpectedSha256
    } finally {
        try { [IO.Directory]::Delete($stage, $true) }
        catch { Write-Host "[WARN] Could not remove ${stage}: $_" -ForegroundColor Yellow }
    }

    Write-Host ""
    Write-Host "[OK] Installed omp to $OutPath" -ForegroundColor Green

    # Add to PATH if not already there
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $needsRestart = $UserPath -notlike "*$InstallDir*"
    if ($needsRestart) {
        Write-Host "Adding $InstallDir to PATH..."
        [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
    }

    Configure-BashShell

    # An omp earlier on PATH (a previous `bun install -g`, Scoop, ...) keeps
    # winning over this install: $InstallDir is appended to PATH, not prepended.
    $Active = Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($Active -and $Active.Source -ne [System.IO.Path]::GetFullPath($OutPath)) {
        Write-Host "[WARN] 'omp' still resolves to $($Active.Source); remove that install or move $InstallDir ahead of it on PATH." -ForegroundColor Yellow
    }

    if ($needsRestart) {
        Write-Host "Restart your terminal, then run 'omp' to get started!"
    } else {
        Write-Host "Run 'omp' to get started!"
    }
}

function Remove-OmpPath {
    param([string]$Path)
    Write-Host "Removing $Path"
    try {
        Remove-Item -LiteralPath $Path -Recurse -Force
    } catch {
        throw "Could not remove ${Path}: $_`nClose any running omp sessions, then re-run the uninstall."
    }
}

# Remove what an update can leave beside launcher $Path: omp's self-update
# temporaries and backups (<name>.<timestamp>.<pid>[.<seq>].bak|.new|.patch,
# legacy <name>.bak and <name>.new, shims renamed aside by a takeover) and this
# script's .omp.download.exe.
function Remove-UpdateLeftovers {
    param([string]$Path)
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        return
    }
    $pattern = '^' + [regex]::Escape((Split-Path -Leaf $Path)) + '\.(?:\d+(?:\.\d+)*\.(?:bak|new|patch)|bak|new)$'
    Get-ChildItem -LiteralPath $dir -Force |
        Where-Object { $_.Name -match $pattern -or $_.Name -match '^\.omp\.download(?:\.[a-f0-9]{32})?\.exe$' } |
        ForEach-Object { Remove-OmpPath $_.FullName }
}

# After a package manager removed omp, an omp.exe still in its launcher
# directory is the standalone binary omp's self-update installed there.
function Remove-TakenOverLauncher {
    param([string]$Dir)
    $exe = Join-Path $Dir "omp.exe"
    if (Test-Path -LiteralPath $exe -PathType Leaf) {
        Remove-OmpPath $exe
    }
    foreach ($name in @("omp.exe", "omp", "omp.cmd", "omp.ps1", "omp.bat")) {
        Remove-UpdateLeftovers (Join-Path $Dir $name)
    }
}

function Remove-UserPathEntry {
    param([string]$Dir)
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $userPath) {
        return
    }
    $target = $Dir.TrimEnd("\")
    $entries = $userPath -split ";"
    $kept = @($entries | Where-Object { $_.TrimEnd("\") -ne $target })
    if ($kept.Count -eq $entries.Count) {
        return
    }
    Write-Host "Removing $Dir from your user PATH"
    [Environment]::SetEnvironmentVariable("Path", ($kept -join ";"), "User")
}

# Remove the binary this script installs. The installer also creates
# $InstallDir and adds it to the user PATH; once nothing else lives there,
# undo both. Returns whether omp.exe was there.
function Uninstall-Binary {
    $exe = Join-Path $InstallDir "omp.exe"
    $found = Test-Path -LiteralPath $exe
    if ($found) {
        Remove-OmpPath $exe
    }
    Remove-UpdateLeftovers $exe
    if ((Test-Path -LiteralPath $InstallDir -PathType Container) -and
        -not (Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)) {
        Remove-OmpPath $InstallDir
    }
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        Remove-UserPathEntry $InstallDir
    }
    return $found
}

# Remove the bun global package (what -Source installs). Returns whether it
# was installed.
function Uninstall-BunPackage {
    $bunRoot = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE ".bun" }
    $globalDir = if ($env:BUN_INSTALL_GLOBAL_DIR) { $env:BUN_INSTALL_GLOBAL_DIR } else { Join-Path $bunRoot "install\global" }
    if (-not (Test-Path -LiteralPath (Join-Path $globalDir "node_modules\$Package"))) {
        return $false
    }
    $bun = Get-Command bun -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $bunPath = if ($bun) { $bun.Source } else { Join-Path $bunRoot "bin\bun.exe" }
    if (-not (Test-Path -LiteralPath $bunPath)) {
        throw "Found $Package in bun's global packages ($globalDir), but bun is not available to remove it"
    }
    Write-Host "Removing the bun global package $Package..."
    Invoke-Native { & $bunPath remove -g $Package | Out-Host }
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to remove $Package with bun"
    }
    $binDir = if ($env:BUN_INSTALL_BIN) { $env:BUN_INSTALL_BIN } else { Join-Path $bunRoot "bin" }
    Remove-TakenOverLauncher $binDir
    return $true
}

# Remove an npm global install of the package. Returns whether there was one.
function Uninstall-NpmPackage {
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        return $false
    }
    $npmRoot = Invoke-Native { npm root -g 2>$null } | Select-Object -First 1
    if (-not $npmRoot -or -not (Test-Path -LiteralPath (Join-Path "$npmRoot".Trim() $Package))) {
        return $false
    }
    $npmPrefix = Invoke-Native { npm prefix -g 2>$null } | Select-Object -First 1
    Write-Host "Removing the npm global package $Package..."
    Invoke-Native { npm uninstall -g $Package | Out-Host }
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to remove $Package with npm"
    }
    # npm puts Windows launchers directly in the global prefix.
    if ($npmPrefix) {
        Remove-TakenOverLauncher "$npmPrefix".Trim()
    }
    return $true
}

# Delete omp's state directory with -Purge, or when an interactive user
# confirms; otherwise keep it and say how to delete it.
function Remove-OmpState {
    $dirName = if ($env:PI_CONFIG_DIR) { $env:PI_CONFIG_DIR } else { ".omp" }
    $stateRoot = [System.IO.Path]::GetFullPath((Join-Path $env:USERPROFILE $dirName))
    if (-not (Test-Path -LiteralPath $stateRoot -PathType Container)) {
        return
    }
    # A PI_CONFIG_DIR of "." or ".." would otherwise name the profile directory
    # or one of its ancestors.
    $sep = [System.IO.Path]::DirectorySeparatorChar
    $homeFull = [System.IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd($sep) + $sep
    if ($homeFull.StartsWith($stateRoot.TrimEnd($sep) + $sep, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to delete omp's state at ${stateRoot}: it contains your profile directory (check PI_CONFIG_DIR)"
    }

    if (-not $Purge) {
        $confirmed = $false
        $nonInteractive = [Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^-noni' }
        if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not $nonInteractive) {
            Write-Host ""
            Write-Host "omp's state is stored in $stateRoot"
            Write-Host "It holds your sessions, settings, credentials, caches and the git"
            Write-Host "worktrees omp created, which may contain uncommitted work."
            $answer = Read-Host "Delete it too? [y/N]"
            $confirmed = $answer -match '^(y|yes)$'
        }
        if (-not $confirmed) {
            Write-Host ""
            Write-Host "Kept omp's state (sessions, settings, credentials, caches, worktrees) in $stateRoot"
            Write-Host "To delete it as well, re-run with -Purge."
            return
        }
    }

    Remove-OmpPath $stateRoot
    Write-Host "[OK] Deleted omp's state" -ForegroundColor Green
}

function Uninstall-Omp {
    $removed = Uninstall-Binary
    if (Uninstall-BunPackage) {
        $removed = $true
    }
    if (Uninstall-NpmPackage) {
        $removed = $true
    }
    Update-ExplorerMenu -Remove

    if ($removed) {
        Write-Host ""
        Write-Host "[OK] Uninstalled omp" -ForegroundColor Green
    } else {
        Write-Host "No omp install found in $InstallDir or in bun's or npm's global packages."
    }

    $Active = Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($Active) {
        Write-Host "[WARN] 'omp' still resolves to $($Active.Source), which this script did not install; remove it with the tool that installed it." -ForegroundColor Yellow
    }

    Remove-OmpState
}

if ($Source -and $Aot) {
    throw "-Source and -Aot are mutually exclusive"
}
if ($Uninstall -or $Purge) {
    if ($Source -or $Binary -or $Aot -or $Ref) {
        throw "-Uninstall and -Purge do not combine with -Source, -Binary, -Aot or -Ref"
    }
    Uninstall-Omp
    return
}

# Main logic. A ref can name a branch or commit, which only a source install
# can build, so a bare -Ref selects source.
if ($Ref -and -not $Binary -and -not $Aot) {
    $Source = $true
}

if ($Source) {
    if (-not (Test-BunInstalled)) {
        Install-Bun
    }
    Assert-BunVersion $MinimumBunVersion
    Install-ViaBun
} else {
    Install-Binary
}
Update-ExplorerMenu

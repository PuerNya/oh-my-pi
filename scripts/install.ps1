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

function Get-InstallerMessage($MessageKey) {
    $language = $env:OMP_LANG
    if (-not $language -or $language -eq 'auto') { $language = $PSUICulture }
    $chinese = $language -match '^zh(?:[-_]Hans)?(?:[-_](?:CN|SG))?(?:[.@].*)?$'
    switch ($MessageKey) {
# BEGIN generated installer messages
        'bun' { $text = if ($chinese) { '\u6b63\u5728\u5b89\u88c5 Bun...' } else { 'Installing bun...' }; break }
        'git' { $text = if ($chinese) { '\u4ece\u6e90\u7801\u5b89\u88c5 {0} \u9700\u8981 git' } else { 'git is required to install {0} from source' }; break }
        'source' { $text = if ($chinese) { '\u6b63\u5728\u5b89\u88c5 {0} \u7684 {1} \u7248\u672c\uff0c\u6e90\u7801\u76ee\u5f55\uff1a{2}' } else { 'Installing {0} at {1} from {2}' }; break }
        'nativeVersion' { $text = if ($chinese) { '\u9884\u671f\u7684\u539f\u751f\u6269\u5c55\u7248\u672c\u4e3a {0}' } else { 'Expected native addon version {0}' }; break }
        'sourceKeep' { $text = if ($chinese) { '\u5df2\u4ece {0} \u5b89\u88c5 omp\u3002\u4f7f\u7528\u94fe\u63a5\u671f\u95f4\u8bf7\u4fdd\u7559\u6b64\u76ee\u5f55\u3002' } else { 'Installed omp from {0}. Keep this directory while the link is in use.' }; break }
        'directory' { $text = if ($chinese) { '\u62d2\u7edd\u66ff\u6362\u76ee\u5f55 {0}' } else { 'Refusing to replace a directory at {0}' }; break }
        'launcherChanged' { $text = if ($chinese) { '\u5b89\u88c5\u671f\u95f4\u542f\u52a8\u5668\u53d1\u751f\u4e86\u53d8\u5316' } else { 'Launcher changed during installation' }; break }
        'unsupportedAot' { $text = if ($chinese) { 'omp {0} \u672a\u62a5\u544a\u652f\u6301 convert-aot\uff0c\u539f\u6709\u5b89\u88c5\u672a\u53d8\u66f4\u3002' } else { 'omp {0} does not report support for convert-aot; installation unchanged.' }; break }
        'unrelated' { $text = if ($chinese) { '\u62d2\u7edd\u66ff\u6362\u65e0\u5173\u6587\u4ef6 {0}\u3002\u8bf7\u5148\u5c06\u5176\u79fb\u81f3\u522b\u5904\u518d\u91cd\u8bd5\u3002' } else { 'Refusing to replace an unrelated {0}. Move it aside and retry.' }; break }
        'converting' { $text = if ($chinese) { '\u6b63\u5728\u5c06\u6682\u5b58\u7684\u4e8c\u8fdb\u5236\u6587\u4ef6\u8f6c\u6362\u4e3a AOT...' } else { 'Converting the staged binary to AOT...' }; break }
        'pair' { $text = if ($chinese) { '\u9700\u8981\u4e00\u5bf9\u901a\u8fc7\u9a8c\u8bc1\u7684 omp {0} AOT \u6587\u4ef6' } else { 'Expected a verified AOT pair for omp {0}' }; break }
        'conversionRace' { $text = if ($chinese) { 'AOT \u8f6c\u6362\u671f\u95f4\u5b89\u88c5\u53d1\u751f\u4e86\u53d8\u5316\uff0c\u62d2\u7edd\u8986\u76d6\u3002' } else { 'Installation changed during AOT conversion; refusing to overwrite it.' }; break }
        'saved' { $text = if ($chinese) { '\u65e7\u6587\u4ef6\u5df2\u4fdd\u7559\u5728 {0}' } else { 'Previous files kept in {0}' }; break }
        'releaseRef' { $text = if ($chinese) { '\u5b89\u88c5\u4e8c\u8fdb\u5236\u6587\u4ef6\u9700\u8981\u53d1\u884c\u6807\u7b7e (v<version>)\uff0c\u6536\u5230\uff1a{0}' } else { 'Binary installs take a release tag (v<version>), got: {0}' }; break }
        'floor' { $text = if ($chinese) { '\u62d2\u7edd\u5b89\u88c5 {0}\uff0c\u7248\u672c\u4f4e\u4e8e\u6700\u4f4e\u8981\u6c42 {1}' } else { 'Refusing {0}, older than the minimum {1}' }; break }
        'resolve' { $text = if ($chinese) { '\u65e0\u6cd5\u89e3\u6790 {0} {1}' } else { 'Could not resolve {0} {1}' }; break }
        'missingChecksum' { $text = if ($chinese) { '\u6587\u4ef6 {0} \u5728 {1} {2} \u4e2d\u7684\u6821\u9a8c\u548c\u7f3a\u5931\u6216\u4e0d\u552f\u4e00' } else { 'Missing or ambiguous checksum for {0} in {1} {2}' }; break }
        'download' { $text = if ($chinese) { '\u6b63\u5728\u4e0b\u8f7d {0}\uff0c\u6765\u6e90\uff1a{1} {2}...' } else { 'Downloading {0} from {1} {2}...' }; break }
        'checksum' { $text = if ($chinese) { '{0} \u6821\u9a8c\u548c\u4e0d\u7b26\uff1a\u9884\u671f\u4e3a {1}\uff0c\u5b9e\u9645\u4e3a {2}' } else { 'Checksum mismatch for {0}: expected {1}, got {2}' }; break }
        'start' { $text = if ($chinese) { '\u8fd0\u884c ''omp'' \u5373\u53ef\u5f00\u59cb\u4f7f\u7528\uff01' } else { 'Run ''omp'' to get started!' }; break }
        'remove' { $text = if ($chinese) { '\u6b63\u5728\u79fb\u9664 {0}' } else { 'Removing {0}' }; break }
        'noBun' { $text = if ($chinese) { '\u5728 Bun \u5168\u5c40\u5305\u76ee\u5f55\u4e2d\u53d1\u73b0\u4e86 {0}\uff08{1}\uff09\uff0c\u4f46 Bun \u4e0d\u53ef\u7528\uff0c\u65e0\u6cd5\u79fb\u9664\u8be5\u5305' } else { 'Found {0} in bun''s global packages ({1}), but bun is not available to remove it' }; break }
        'removeBun' { $text = if ($chinese) { '\u6b63\u5728\u79fb\u9664 Bun \u5168\u5c40\u5305 {0}...' } else { 'Removing the bun global package {0}...' }; break }
        'bunFailed' { $text = if ($chinese) { '\u65e0\u6cd5\u4f7f\u7528 Bun \u79fb\u9664 {0}' } else { 'Failed to remove {0} with bun' }; break }
        'removeNpm' { $text = if ($chinese) { '\u6b63\u5728\u79fb\u9664 npm \u5168\u5c40\u5305 {0}...' } else { 'Removing the npm global package {0}...' }; break }
        'npmFailed' { $text = if ($chinese) { '\u65e0\u6cd5\u4f7f\u7528 npm \u79fb\u9664 {0}' } else { 'Failed to remove {0} with npm' }; break }
        'stateContents' { $text = if ($chinese) { '\u5176\u4e2d\u5305\u542b\u4f1a\u8bdd\u3001\u8bbe\u7f6e\u3001\u51ed\u636e\u3001\u7f13\u5b58\u548c omp \u521b\u5efa\u7684 Git \u5de5\u4f5c\u6811\uff0c' } else { 'It holds your sessions, settings, credentials, caches and the git' }; break }
        'stateRisk' { $text = if ($chinese) { '\u8fd9\u4e9b\u5de5\u4f5c\u6811\u53ef\u80fd\u5305\u542b\u5c1a\u672a\u63d0\u4ea4\u7684\u66f4\u6539\u3002' } else { 'worktrees omp created, which may contain uncommitted work.' }; break }
        'confirm' { $text = if ($chinese) { '\u662f\u5426\u540c\u65f6\u5220\u9664\uff1f[y/N]' } else { 'Delete it too? [y/N]' }; break }
        'absent' { $text = if ($chinese) { '\u5728 {0} \u548c Bun\u3001npm \u5168\u5c40\u5305\u4e2d\u5747\u672a\u627e\u5230 omp\u3002' } else { 'No omp install found in {0} or in bun''s or npm''s global packages.' }; break }
        'psVersion' { $text = if ($chinese) { '\u9700\u8981 Windows PowerShell 5.1 \u6216\u66f4\u9ad8\u7248\u672c\uff08\u5f53\u524d\u4e3a {0}\uff09\u3002\u8bf7\u4ece https://aka.ms/powershell \u5b89\u88c5 PowerShell 7 \u540e\u91cd\u65b0\u8fd0\u884c\u5b89\u88c5\u7a0b\u5e8f\u3002' } else { 'Windows PowerShell 5.1 or newer is required (found {0}). Install PowerShell 7 from https://aka.ms/powershell and re-run the installer.' }; break }
        'unknownArch' { $text = if ($chinese) { '\u65e0\u6cd5\u786e\u5b9a Windows \u67b6\u6784' } else { 'Unable to determine Windows architecture' }; break }
        'winArch' { $text = if ($chinese) { '\u4e0d\u652f\u6301\u7684 Windows \u67b6\u6784\uff1a{0}' } else { 'Unsupported Windows architecture: {0}' }; break }
        'unknown' { $text = if ($chinese) { '\u672a\u77e5' } else { 'unknown' }; break }
        'winBunVersion' { $text = if ($chinese) { '\u9700\u8981 Bun {0} \u6216\u66f4\u9ad8\u7248\u672c\u3002\u5f53\u524d\u7248\u672c\uff1a{1}\u3002\u8bf7\u5728 https://bun.sh/docs/installation \u5347\u7ea7 Bun' } else { 'Bun {0} or newer is required. Current version: {1}. Upgrade Bun at https://bun.sh/docs/installation' }; break }
        'configured' { $text = if ($chinese) { '\u5df2\u914d\u7f6e Bash\uff1a{0}' } else { 'Bash shell already configured: {0}' }; break }
        'found' { $text = if ($chinese) { '\u627e\u5230 Bash\uff1a{0}' } else { 'Found bash shell: {0}' }; break }
        'shell' { $text = if ($chinese) { '[\u6210\u529f] \u5df2\u5728 {0} \u4e2d\u914d\u7f6e Shell \u8def\u5f84' } else { '[OK] Configured shell path in {0}' }; break }
        'noShell' { $text = if ($chinese) { '\u672a\u627e\u5230 Bash\uff0cOMP \u5c06\u4f7f\u7528\u5185\u7f6e Shell\u3002' } else { 'No bash shell found - OMP will use its built-in shell.' }; break }
        'gitShell' { $text = if ($chinese) { '  \u5982\u9700 Shell \u5feb\u7167\u548c\u4ea4\u4e92\u5f0f\u7ec8\u7aef\uff0c\u8bf7\u5b89\u88c5 Git for Windows\uff1a' } else { '  For shell snapshots and interactive terminals, install Git for Windows:' }; break }
        'custom' { $text = if ($chinese) { '  \u4e5f\u53ef\u5728\u4ee5\u4e0b\u6587\u4ef6\u4e2d\u8bbe\u7f6e\u81ea\u5b9a\u4e49\u8def\u5f84\uff1a' } else { '  Or set a custom path in:' }; break }
        'shellWarning' { $text = if ($chinese) { '[\u8b66\u544a] \u65e0\u6cd5\u914d\u7f6e Bash\uff1a{0}' } else { '[WARN] Could not configure bash shell: {0}' }; break }
        'bin' { $text = if ($chinese) { '\u672a\u627e\u5230 Bun \u5168\u5c40\u53ef\u6267\u884c\u6587\u4ef6\u76ee\u5f55' } else { 'Could not locate bun''s global bin directory' }; break }
        'menuFailed' { $text = if ($chinese) { '[\u8b66\u544a] \u65e0\u6cd5\u6dfb\u52a0\u6587\u4ef6\u8d44\u6e90\u7ba1\u7406\u5668\u83dc\u5355\uff1a{0}' } else { '[WARN] Could not add the File Explorer menu: {0}' }; break }
        'menuForeign' { $text = if ($chinese) { '[\u8b66\u544a] \u5df2\u4fdd\u7559 {0} \u5904\u73b0\u6709\u7684\u6587\u4ef6\u8d44\u6e90\u7ba1\u7406\u5668\u83dc\u5355\u3002' } else { '[WARN] Leaving an existing File Explorer menu at {0} untouched.' }; break }
        'menu' { $text = if ($chinese) { '\u4f7f\u7528 OMP \u6253\u5f00' } else { 'Open with OMP' }; break }
        'menuWarning' { $text = if ($chinese) { '[\u8b66\u544a] \u65e0\u6cd5\u66f4\u65b0 {0} \u5904\u7684\u6587\u4ef6\u8d44\u6e90\u7ba1\u7406\u5668\u83dc\u5355\uff1a{1}' } else { '[WARN] Could not update the File Explorer menu at {0}: {1}' }; break }
        'init' { $text = if ($chinese) { '\u65e0\u6cd5\u521d\u59cb\u5316 {0}' } else { 'Failed to initialize {0}' }; break }
        'fetch' { $text = if ($chinese) { '\u65e0\u6cd5\u83b7\u53d6 {0}\uff08\u4ed3\u5e93\uff1a{1}\uff09' } else { 'Failed to fetch {0} from {1}' }; break }
        'checkout' { $text = if ($chinese) { '\u65e0\u6cd5\u68c0\u51fa {0}' } else { 'Failed to check out {0}' }; break }
        'dependencies' { $text = if ($chinese) { '\u65e0\u6cd5\u5b89\u88c5\u5de5\u4f5c\u533a\u4f9d\u8d56' } else { 'Failed to install workspace dependencies' }; break }
        'target' { $text = if ($chinese) { '\u4e0d\u652f\u6301\u7684 Bun \u76ee\u6807\u5e73\u53f0\uff1a{0}' } else { 'Unsupported Bun target: {0}' }; break }
        'addon' { $text = if ($chinese) { '\u65e0\u6cd5\u5b89\u88c5\u5339\u914d\u7684\u539f\u751f\u6269\u5c55' } else { 'Failed to install the matching native addon' }; break }
        'unexpected' { $text = if ($chinese) { '\u539f\u751f\u5305\u4e0d\u7b26\uff1a{0}@{1}' } else { 'Unexpected native package: {0}@{1}' }; break }
        'sourceSmoke' { $text = if ($chinese) { '\u6e90\u7801\u7248 CLI \u542f\u52a8\u68c0\u67e5\u5931\u8d25' } else { 'Source CLI smoke test failed' }; break }
        'link' { $text = if ($chinese) { '\u65e0\u6cd5\u4ece {0} \u94fe\u63a5 omp' } else { 'Failed to link omp from {0}' }; break }
        'releaseLock' { $text = if ($chinese) { '[\u8b66\u544a] \u65e0\u6cd5\u91ca\u653e {0}\uff1a{1}' } else { '[WARN] Could not release {0}: {1}' }; break }
        'metadata' { $text = if ($chinese) { '{0} \u5904\u7684 Bun \u542f\u52a8\u5668\u5143\u6570\u636e\u51b2\u7a81\u3002\u8bf7\u79fb\u9664 Bun \u5b89\u88c5\u6216\u9009\u62e9\u5176\u4ed6 PI_INSTALL_DIR\u3002' } else { 'Conflicting Bun launcher metadata at {0}. Remove the Bun install or choose a different PI_INSTALL_DIR.' }; break }
        'convertExit' { $text = if ($chinese) { 'convert-aot \u5df2\u9000\u51fa\uff0c\u9000\u51fa\u7801\u4e3a {0}' } else { 'convert-aot exited with code {0}' }; break }
        'bytecodeRace' { $text = if ($chinese) { '\u5b89\u88c5\u671f\u95f4\u5b57\u8282\u7801\u53d1\u751f\u4e86\u53d8\u5316' } else { 'Bytecode changed during installation' }; break }
        'publishRace' { $text = if ($chinese) { '\u53d1\u5e03\u671f\u95f4\u5b89\u88c5\u53d1\u751f\u4e86\u53d8\u5316' } else { 'Installation changed during publication' }; break }
        'partial' { $text = if ($chinese) { 'AOT \u5b89\u88c5\u5931\u8d25\uff1a{0}\u3002\u6062\u590d\u672a\u5b8c\u6210\uff0c\u8bf7\u68c0\u67e5 {1} \u548c {2}\uff1a{3}' } else { 'AOT installation failed: {0}. Recovery incomplete; check {1} and {2}: {3}' }; break }
        'rollback' { $text = if ($chinese) { 'AOT \u5b89\u88c5\u5931\u8d25\uff0c\u5df2\u56de\u6eda\u5b89\u88c5\uff1a{0}' } else { 'AOT installation failed; rolled back the installation: {0}' }; break }
        'old' { $text = if ($chinese) { '[\u8b66\u544a] \u65e7\u4e8c\u8fdb\u5236\u6587\u4ef6\u4ecd\u5728 {0} \u4e2d\uff1a{1}' } else { '[WARN] Previous binaries remain in {0}: {1}' }; break }
        'winGh' { $text = if ($chinese) { '\u8bf7\u5b89\u88c5 GitHub CLI (gh) \u5e76\u767b\u5f55\u4ee5\u9a8c\u8bc1 {0} \u7684\u53d1\u884c\u7248\uff0c\u6216\u4f7f\u7528 -Source' } else { 'Install and authenticate GitHub CLI (gh) to verify {0} releases, or use -Source' }; break }
        'winAccessible' { $text = if ($chinese) { '\u65e0\u6cd5\u8bbf\u95ee\u53d1\u884c\u7248 {0}\uff08\u4ed3\u5e93\uff1a{1}\uff09\u3002\u8bf7\u68c0\u67e5 gh auth status \u6216\u4f7f\u7528 -Source\u3002' } else { 'No accessible release ({0}) in {1}. Check gh auth status or use -Source.' }; break }
        'unexpectedTag' { $text = if ($chinese) { '{0} {1} \u7684\u53d1\u884c\u6807\u7b7e\u4e0d\u7b26\uff1a{2}' } else { 'Unexpected release tag for {0} {1}: {2}' }; break }
        'downloadChecksums' { $text = if ($chinese) { '\u65e0\u6cd5\u4e0b\u8f7d {0} {1} \u7684 SHA256SUMS.txt' } else { 'Failed to download SHA256SUMS.txt for {0} {1}' }; break }
        'attestation' { $text = if ($chinese) { '{0} {1} \u7684\u6821\u9a8c\u548c\u8bc1\u660e\u65e0\u6548' } else { 'Invalid checksum attestation for {0} {1}' }; break }
        'downloadFailed' { $text = if ($chinese) { '\u65e0\u6cd5\u4e0b\u8f7d {0}\uff08\u6765\u6e90\uff1a{1} {2}\uff09' } else { 'Failed to download {0} for {1} {2}' }; break }
        'cleanup' { $text = if ($chinese) { '[\u8b66\u544a] \u65e0\u6cd5\u79fb\u9664 {0}\uff1a{1}' } else { '[WARN] Could not remove {0}: {1}' }; break }
        'winInstalled' { $text = if ($chinese) { '[\u6210\u529f] \u5df2\u5c06 omp \u5b89\u88c5\u5230 {0}' } else { '[OK] Installed omp to {0}' }; break }
        'addPath' { $text = if ($chinese) { '\u6b63\u5728\u5c06 {0} \u6dfb\u52a0\u5230 PATH...' } else { 'Adding {0} to PATH...' }; break }
        'winShadow' { $text = if ($chinese) { '[\u8b66\u544a] ''omp'' \u4ecd\u6307\u5411 {0}\uff0c\u8bf7\u79fb\u9664\u8be5\u5b89\u88c5\u6216\u5c06 {1} \u653e\u5728 PATH \u4e2d\u8be5\u8def\u5f84\u4e4b\u524d\u3002' } else { '[WARN] ''omp'' still resolves to {0}; remove that install or move {1} ahead of it on PATH.' }; break }
        'restart' { $text = if ($chinese) { '\u8bf7\u91cd\u542f\u7ec8\u7aef\uff0c\u7136\u540e\u8fd0\u884c ''omp'' \u5373\u53ef\u5f00\u59cb\u4f7f\u7528\uff01' } else { 'Restart your terminal, then run ''omp'' to get started!' }; break }
        'removeFailed' { $text = if ($chinese) { '\u65e0\u6cd5\u79fb\u9664 {0}\uff1a{1}\u000a\u8bf7\u5173\u95ed\u6240\u6709\u6b63\u5728\u8fd0\u884c\u7684 omp \u4f1a\u8bdd\uff0c\u7136\u540e\u91cd\u65b0\u5378\u8f7d\u3002' } else { 'Could not remove {0}: {1}\u000aClose any running omp sessions, then re-run the uninstall.' }; break }
        'removePath' { $text = if ($chinese) { '\u6b63\u5728\u4ece\u7528\u6237 PATH \u4e2d\u79fb\u9664 {0}' } else { 'Removing {0} from your user PATH' }; break }
        'winUnsafe' { $text = if ($chinese) { '\u62d2\u7edd\u5220\u9664 {0} \u4e2d\u7684 omp \u72b6\u6001\uff1a\u8be5\u8def\u5f84\u5305\u542b\u7528\u6237\u914d\u7f6e\u6587\u4ef6\u76ee\u5f55\uff08\u8bf7\u68c0\u67e5 PI_CONFIG_DIR\uff09' } else { 'Refusing to delete omp''s state at {0}: it contains your profile directory (check PI_CONFIG_DIR)' }; break }
        'winState' { $text = if ($chinese) { 'omp \u72b6\u6001\u5b58\u50a8\u5728 {0}' } else { 'omp''s state is stored in {0}' }; break }
        'winKept' { $text = if ($chinese) { '\u5df2\u5728 {0} \u4e2d\u4fdd\u7559 omp \u72b6\u6001\uff08\u4f1a\u8bdd\u3001\u8bbe\u7f6e\u3001\u51ed\u636e\u3001\u7f13\u5b58\u3001\u5de5\u4f5c\u6811\uff09' } else { 'Kept omp''s state (sessions, settings, credentials, caches, worktrees) in {0}' }; break }
        'winPurge' { $text = if ($chinese) { '\u5982\u9700\u540c\u65f6\u5220\u9664\uff0c\u8bf7\u4f7f\u7528 -Purge \u91cd\u65b0\u8fd0\u884c\u3002' } else { 'To delete it as well, re-run with -Purge.' }; break }
        'winDeleted' { $text = if ($chinese) { '[\u6210\u529f] \u5df2\u5220\u9664 omp \u72b6\u6001' } else { '[OK] Deleted omp''s state' }; break }
        'winUninstalled' { $text = if ($chinese) { '[\u6210\u529f] \u5df2\u5378\u8f7d omp' } else { '[OK] Uninstalled omp' }; break }
        'winRemaining' { $text = if ($chinese) { '[\u8b66\u544a] ''omp'' \u4ecd\u6307\u5411 {0}\uff0c\u8be5\u7248\u672c\u4e0d\u662f\u7531\u6b64\u811a\u672c\u5b89\u88c5\u7684\uff0c\u8bf7\u4f7f\u7528\u539f\u5b89\u88c5\u5de5\u5177\u79fb\u9664\u3002' } else { '[WARN] ''omp'' still resolves to {0}, which this script did not install; remove it with the tool that installed it.' }; break }
        'winConflict' { $text = if ($chinese) { '-Source \u548c -Aot \u4e0d\u80fd\u540c\u65f6\u4f7f\u7528' } else { '-Source and -Aot are mutually exclusive' }; break }
        'winIncompatible' { $text = if ($chinese) { '-Uninstall \u548c -Purge \u4e0d\u80fd\u4e0e -Source\u3001-Binary\u3001-Aot \u6216 -Ref \u540c\u65f6\u4f7f\u7528' } else { '-Uninstall and -Purge do not combine with -Source, -Binary, -Aot or -Ref' }; break }
# END generated installer messages
        default { throw "Unknown installer message: $MessageKey" }
    }
    $text = [regex]::Unescape($text)
    if ($args.Count) { return $text -f $args }
    return $text
}

if ($PSVersionTable.PSVersion -lt [version]"5.1") {
    throw (Get-InstallerMessage psVersion "$($PSVersionTable.PSVersion)")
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
    throw (Get-InstallerMessage unknownArch)
}
$BuildTarget = switch ($RawArchitecture.ToUpperInvariant()) {
    "AMD64" { "windows-x86_64" }
    "ARM64" { "windows-arm64" }
    default { throw (Get-InstallerMessage winArch "$RawArchitecture") }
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
        $currentText = if ($current) { $current.ToString() } else { (Get-InstallerMessage unknown) }
        throw (Get-InstallerMessage winBunVersion "$MinimumVersion" "$currentText")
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
                    Write-Host (Get-InstallerMessage configured "$($existingSettings.shellPath)") -ForegroundColor Cyan
                    return
                }
            } catch {
                # Invalid JSON, we'll overwrite it
            }
        }

        $bashPath = Find-BashShell

        if ($bashPath) {
            Write-Host (Get-InstallerMessage found "$bashPath") -ForegroundColor Cyan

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
            Write-Host (Get-InstallerMessage shell "$settingsFile") -ForegroundColor Green
        } else {
            Write-Host ""
            Write-Host (Get-InstallerMessage noShell) -ForegroundColor Cyan
            Write-Host (Get-InstallerMessage gitShell) -ForegroundColor Cyan
            Write-Host "    https://git-scm.com/download/win" -ForegroundColor Cyan
            Write-Host (Get-InstallerMessage custom) -ForegroundColor Cyan
            Write-Host "    $settingsFile" -ForegroundColor Cyan
            Write-Host '    { "shellPath": "C:\\path\\to\\bash.exe" }' -ForegroundColor Cyan
        }
    } catch {
        Write-Host (Get-InstallerMessage shellWarning "$_") -ForegroundColor Yellow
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
                    throw (Get-InstallerMessage bin)
                }
            }
            # PATH may still point to a different installation.
            $launcher = (Get-Item -LiteralPath (Join-Path $binDir "omp.exe")).FullName
        } catch {
            Write-Host (Get-InstallerMessage menuFailed "$_") -ForegroundColor Yellow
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
                Write-Host (Get-InstallerMessage menuForeign "$key") -ForegroundColor Yellow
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
            [Microsoft.Win32.Registry]::SetValue($key, "", (Get-InstallerMessage menu))
            [Microsoft.Win32.Registry]::SetValue($key, "Icon", ('"{0}",0' -f $launcher))
            [Microsoft.Win32.Registry]::SetValue("$key\command", "", $command)
        } catch {
            Write-Host (Get-InstallerMessage menuWarning "${key}" "$_") -ForegroundColor Yellow
        }
    }
}

function Install-Bun {
    Write-Host (Get-InstallerMessage bun)
    Invoke-Native { irm https://bun.sh/install.ps1 | iex }
    # Refresh PATH
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "User") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    Assert-BunVersion $MinimumBunVersion
}

function Install-ViaBun {
    if (-not (Test-GitInstalled)) { throw (Get-InstallerMessage git "$Repo") }
    $revision = if ($Ref) { $Ref } else { $SourceRef }
    # bun link needs the checkout after installation. Never reuse a user's working tree.
    $bunRoot = if ($env:BUN_INSTALL) { $env:BUN_INSTALL } else { Join-Path $env:USERPROFILE '.bun' }
    $checkout = Join-Path $bunRoot ("omp-sources\omp-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $checkout -Force | Out-Null
    Write-Host (Get-InstallerMessage source "$Repo" "$revision" "$checkout")
    $linking = $false
    Push-Location -LiteralPath $checkout
    try {
        Invoke-Native { git init -q }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage init "$checkout") }
        Invoke-Native { git fetch --depth 1 -- "https://github.com/$Repo.git" $revision }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage fetch "$revision" "$Repo") }
        Invoke-Native { git checkout --detach FETCH_HEAD }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage checkout "$revision") }
        Invoke-Native { bun install --frozen-lockfile }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage dependencies) }
        $native = Get-Content -Raw -LiteralPath 'packages\natives\package.json' | ConvertFrom-Json
        $target = Invoke-Native { bun -e 'console.log(`${process.platform}-${process.arch}`)' }
        if ($LASTEXITCODE -ne 0 -or $target -cnotmatch '^win32-(x64|arm64)$') { throw (Get-InstallerMessage target "$target") }
        $addon = "@oh-my-pi/pi-natives-$target"
        # Exempt only the release's exact native leaf from the workspace's age floor.
        Invoke-Native { bun install --no-save --ignore-scripts "$addon@$($native.version)" "--minimum-release-age-excludes=$addon" }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage addon) }
        # Workspace loads bypass node_modules. Validate the installed leaf before linking.
        $leafDir = Join-Path 'node_modules' $addon
        $leaf = Get-Content -Raw -LiteralPath (Join-Path $leafDir 'package.json') | ConvertFrom-Json
        if ($leaf.name -cne $addon -or $leaf.version -cne $native.version) {
            throw (Get-InstallerMessage unexpected "$($leaf.name)" "$($leaf.version)")
        }
        $file = "pi_natives.$target.node"
        Copy-Item -LiteralPath (Join-Path $leafDir $file) -Destination "packages\natives\native\$file"
        $stamp = Invoke-Native { bun scripts/install-tests/native-version.ts (Join-Path $checkout "packages\natives\native\$file") }
        if ($LASTEXITCODE -ne 0 -or $stamp -cne $native.version) { throw (Get-InstallerMessage nativeVersion "$($native.version)") }
        Invoke-Native { bun packages/coding-agent/src/cli.ts --smoke-test }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage sourceSmoke) }
        # A failed link may already point at the checkout.
        $linking = $true
        Invoke-Native { bun --cwd=packages/coding-agent link }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage link "$checkout") }
    } finally {
        Pop-Location
        if (-not $linking) { [IO.Directory]::Delete($checkout, $true) }
    }
    Write-Host (Get-InstallerMessage sourceKeep "$checkout")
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
    if ($file.PSIsContainer) { throw (Get-InstallerMessage directory "$Path") }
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
            Write-Host (Get-InstallerMessage releaseLock "${owned}" "$_") -ForegroundColor Yellow
        }
    }
}

function Assert-NoBunShim {
    param([string]$Directory)
    $marker = Join-Path $Directory 'omp.bunx'
    if (Test-Path -LiteralPath $marker) {
        throw (Get-InstallerMessage metadata "$marker")
    }
}

function Publish-VerifiedBinary {
    param([string]$DownloadPath, [string]$OutPath, [string]$Version, [string]$Sha256)
    $original = Get-InstallFileIdentity $OutPath
    $previous = if (-not $Aot) { Get-OmpBuildInfo $OutPath }
    if (-not $Aot -and (-not $previous -or $previous.buildMode -cne 'aot')) {
        if ((Get-InstallFileIdentity $OutPath) -ne $original) { throw (Get-InstallerMessage launcherChanged) }
        Assert-NoBunShim (Split-Path -Parent $OutPath)
        Move-Item -Force -LiteralPath $DownloadPath -Destination $OutPath
        return
    }

    # Never send an unknown command to an older CLI: it could treat it as a prompt.
    $next = Get-OmpBuildInfo $DownloadPath
    if (-not $next -or $next.version -cne $Version -or $next.buildMode -cne 'bytecode' -or
        $next.canConvertAot -isnot [bool] -or -not $next.canConvertAot) {
        throw (Get-InstallerMessage unsupportedAot "$Version")
    }
    $dir = Split-Path -Parent $OutPath
    $bytecode = Join-Path $dir 'omp-bytecode.exe'
    $sibling = Get-InstallFileIdentity $bytecode
    $hasBytecode = $sibling -ne 'absent'
    if ($hasBytecode -and -not $Aot) {
        $companion = Get-OmpBuildInfo $bytecode
        if (-not $companion -or $companion.buildMode -cne 'bytecode' -or $companion.version -cne $previous.version) {
            throw (Get-InstallerMessage unrelated "$bytecode")
        }
    }

    $staged = Join-Path (Split-Path -Parent $DownloadPath) 'omp.exe'
    Write-Host (Get-InstallerMessage converting)
    Invoke-Native { & $DownloadPath convert-aot --out $staged | Out-Host }
    if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage convertExit "$LASTEXITCODE") }
    $actual = Get-OmpBuildInfo $staged
    if (-not $actual -or $actual.version -cne $Version -or $actual.buildMode -cne 'aot' -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $DownloadPath).Hash -ne $Sha256) {
        throw (Get-InstallerMessage pair "$Version")
    }
    if ((Get-InstallFileIdentity $OutPath) -ne $original -or (Get-InstallFileIdentity $bytecode) -ne $sibling) {
        throw (Get-InstallerMessage conversionRace)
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
            if ((Get-InstallFileIdentity $oldBytecode) -ne $sibling) { throw (Get-InstallerMessage bytecodeRace) }
        }
        [IO.File]::Move($DownloadPath, $bytecode)
        # NTFS may reuse the previous destination's creation time on rename.
        $installedIdentity = Get-InstallFileIdentity $bytecode
        if ((Get-InstallFileIdentity $OutPath) -ne $original -or
            (Get-FileHash -Algorithm SHA256 -LiteralPath $bytecode).Hash -ne $Sha256) { throw (Get-InstallerMessage publishRace) }
        if ($original -ne 'absent') {
            [IO.File]::Move($OutPath, $oldExe)
            if ((Get-InstallFileIdentity $oldExe) -ne $original) { throw (Get-InstallerMessage launcherChanged) }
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
            throw (Get-InstallerMessage partial "$reason" "$saved" "${dir}" "$_")
        }
        throw (Get-InstallerMessage rollback "$reason")
    }
    try {
        if ($Aot -and ($hasBytecode -or $original -ne 'absent')) {
            Write-Host (Get-InstallerMessage saved "$saved")
        } else {
            [IO.File]::Delete($oldExe)
            if ($hasBytecode) { [IO.File]::Delete($oldBytecode) }
            [IO.Directory]::Delete($saved)
        }
    } catch {
        Write-Host (Get-InstallerMessage old "${saved}" "$_") -ForegroundColor Yellow
    }
}

function Install-Binary {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        throw (Get-InstallerMessage winGh "$Repo")
    }
    if ($Ref -and $Ref -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\z') {
        throw (Get-InstallerMessage releaseRef "$Ref")
    }
    $release = if ($Ref) { "tags/$Ref" } else { 'latest' }
    $tag = Invoke-Native { gh api --hostname github.com "repos/$Repo/releases/$release" --jq 'select(.draft == false) | .tag_name' }
    if ($LASTEXITCODE -ne 0 -or -not $tag) { throw (Get-InstallerMessage winAccessible "$release" "$Repo") }
    if ($tag -isnot [string] -or ($Ref -and $tag -cne $Ref) -or (-not $Ref -and $tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+\z')) {
        throw (Get-InstallerMessage unexpectedTag "$Repo" "$release" "$tag")
    }
    $Version = $tag.Substring(1)
    if (-not $Ref -and [version]$Version -lt [version]$OmpVersionFloor) {
        throw (Get-InstallerMessage floor "$tag" "$OmpVersionFloor")
    }
    $commit = Invoke-Native { gh api --hostname github.com "repos/$Repo/commits/tags/$tag" --jq .sha }
    if ($LASTEXITCODE -ne 0 -or $commit -isnot [string] -or $commit -cnotmatch '^[0-9a-f]{40}$') {
        throw (Get-InstallerMessage resolve "$Repo" "$tag")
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
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage downloadChecksums "$Repo" "$tag") }
        Invoke-Native { gh attestation verify $sums --hostname github.com --repo $Repo --signer-workflow "$Repo/.github/workflows/fork-compile.yml" --source-ref "refs/tags/$tag" --source-digest $commit }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage attestation "$Repo" "$tag") }
        $name = [regex]::Escape($BinaryName)
        $entries = @(Get-Content -LiteralPath $sums | Where-Object { $_ -cmatch "^\s*\S+\s+$name(\s|$)" })
        if ($entries.Count -ne 1 -or $entries[0] -cnotmatch "^([a-f0-9]{64})  $name$") {
            throw (Get-InstallerMessage missingChecksum "$BinaryName" "$Repo" "$tag")
        }
        $ExpectedSha256 = $Matches[1]
        Write-Host (Get-InstallerMessage download "$BinaryName" "$Repo" "$tag")
        Invoke-Native { gh release download $tag --repo "github.com/$Repo" --pattern $BinaryName --output $DownloadPath }
        if ($LASTEXITCODE -ne 0) { throw (Get-InstallerMessage downloadFailed "$BinaryName" "$Repo" "$tag") }
        $ActualSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $DownloadPath).Hash.ToLowerInvariant()
        if ($ActualSha256 -ne $ExpectedSha256) {
            throw (Get-InstallerMessage checksum "${BinaryName}" "$ExpectedSha256" "$ActualSha256")
        }
        Install-VerifiedBinary -DownloadPath $DownloadPath -OutPath $OutPath -Version $Version -Sha256 $ExpectedSha256
    } finally {
        try { [IO.Directory]::Delete($stage, $true) }
        catch { Write-Host (Get-InstallerMessage cleanup "${stage}" "$_") -ForegroundColor Yellow }
    }

    Write-Host ""
    Write-Host (Get-InstallerMessage winInstalled "$OutPath") -ForegroundColor Green

    # Add to PATH if not already there
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $needsRestart = $UserPath -notlike "*$InstallDir*"
    if ($needsRestart) {
        Write-Host (Get-InstallerMessage addPath "$InstallDir")
        [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
    }

    Configure-BashShell

    # An omp earlier on PATH (a previous `bun install -g`, Scoop, ...) keeps
    # winning over this install: $InstallDir is appended to PATH, not prepended.
    $Active = Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($Active -and $Active.Source -ne [System.IO.Path]::GetFullPath($OutPath)) {
        Write-Host (Get-InstallerMessage winShadow "$($Active.Source)" "$InstallDir") -ForegroundColor Yellow
    }

    if ($needsRestart) {
        Write-Host (Get-InstallerMessage restart)
    } else {
        Write-Host (Get-InstallerMessage start)
    }
}

function Remove-OmpPath {
    param([string]$Path)
    Write-Host (Get-InstallerMessage remove "$Path")
    try {
        Remove-Item -LiteralPath $Path -Recurse -Force
    } catch {
        throw (Get-InstallerMessage removeFailed "${Path}" "$_")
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
    Write-Host (Get-InstallerMessage removePath "$Dir")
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
        throw (Get-InstallerMessage noBun "$Package" "$globalDir")
    }
    Write-Host (Get-InstallerMessage removeBun "$Package")
    Invoke-Native { & $bunPath remove -g $Package | Out-Host }
    if ($LASTEXITCODE -ne 0) {
        throw (Get-InstallerMessage bunFailed "$Package")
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
    Write-Host (Get-InstallerMessage removeNpm "$Package")
    Invoke-Native { npm uninstall -g $Package | Out-Host }
    if ($LASTEXITCODE -ne 0) {
        throw (Get-InstallerMessage npmFailed "$Package")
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
        throw (Get-InstallerMessage winUnsafe "${stateRoot}")
    }

    if (-not $Purge) {
        $confirmed = $false
        $nonInteractive = [Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^-noni' }
        if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not $nonInteractive) {
            Write-Host ""
            Write-Host (Get-InstallerMessage winState "$stateRoot")
            Write-Host (Get-InstallerMessage stateContents)
            Write-Host (Get-InstallerMessage stateRisk)
            $answer = Read-Host (Get-InstallerMessage confirm)
            $confirmed = $answer -match '^(y|yes)$'
        }
        if (-not $confirmed) {
            Write-Host ""
            Write-Host (Get-InstallerMessage winKept "$stateRoot")
            Write-Host (Get-InstallerMessage winPurge)
            return
        }
    }

    Remove-OmpPath $stateRoot
    Write-Host (Get-InstallerMessage winDeleted) -ForegroundColor Green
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
        Write-Host (Get-InstallerMessage winUninstalled) -ForegroundColor Green
    } else {
        Write-Host (Get-InstallerMessage absent "$InstallDir")
    }

    $Active = Get-Command omp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($Active) {
        Write-Host (Get-InstallerMessage winRemaining "$($Active.Source)") -ForegroundColor Yellow
    }

    Remove-OmpState
}

if ($Source -and $Aot) {
    throw (Get-InstallerMessage winConflict)
}
if ($Uninstall -or $Purge) {
    if ($Source -or $Binary -or $Aot -or $Ref) {
        throw (Get-InstallerMessage winIncompatible)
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

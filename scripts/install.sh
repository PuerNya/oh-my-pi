#!/bin/sh
set -e

# OMP Coding Agent Installer
# Usage: curl -fsSL https://raw.githubusercontent.com/PuerNya/oh-my-pi/main/scripts/install.sh | sh
#        Append -s -- --source, -s -- --binary --ref v<version>, or -s -- --uninstall to sh.
#
# Options:
#   --source       Install via bun (installs bun if needed)
#   --binary       Install the prebuilt binary (default)
#   --aot          Convert the prebuilt binary to AOT, even on a fresh install
#   --ref <ref>    Install specific tag/commit/branch (source mode); binary
#                  mode takes a release tag (v<version>)
#   -r <ref>       Shorthand for --ref
#   --uninstall    Remove omp: the binary this script installs, or the bun/npm
#                  global package. Keeps omp's state directory (~/.omp) unless
#                  you confirm at the prompt (interactive runs only)
#   --purge        Uninstall and also delete omp's state directory (~/.omp, or
#                  $HOME/$PI_CONFIG_DIR) without asking
#
# Prebuilt binaries come only from this fork's GitHub Releases. gh verifies
# the checksum file's provenance against the release commit before installation.

REPO="PuerNya/oh-my-pi"
PACKAGE="@oh-my-pi/pi-coding-agent"
INSTALL_DIR="${PI_INSTALL_DIR:-$HOME/.local/bin}"
SOURCE_REF="main"
MIN_BUN_VERSION="1.4.4"

installer_locale=${OMP_LANG:-auto}
case "$installer_locale" in
    [Aa][Uu][Tt][Oo]) installer_locale=${LC_ALL:-${LC_MESSAGES:-${LANG:-en-US}}} ;;
esac
installer_locale=${installer_locale%%[.@]*}
case "$installer_locale" in
    [Zz][Hh]|[Zz][Hh][-_][Cc][Nn]|[Zz][Hh][-_][Ss][Gg]|[Zz][Hh][-_][Hh][Aa][Nn][Ss]|[Zz][Hh][-_][Hh][Aa][Nn][Ss][-_][Cc][Nn]|[Zz][Hh][-_][Hh][Aa][Nn][Ss][-_][Ss][Gg]) installer_locale=zh ;;
    *) installer_locale=en ;;
esac

installer_message() {
    case "$installer_locale.$1" in
# BEGIN generated installer messages
        en.missingRef) printf '%s\n' 'Missing value for --ref' ;;
        zh.missingRef) printf '%s\n' '--ref 缺少参数值' ;;
        en.missingShort) printf '%s\n' 'Missing value for -r' ;;
        zh.missingShort) printf '%s\n' '-r 缺少参数值' ;;
        en.option) printf '%s\n' 'Unknown option: '"$2"'' ;;
        zh.option) printf '%s\n' '未知选项：'"$2"'' ;;
        en.conflict) printf '%s\n' '--source and --aot are mutually exclusive' ;;
        zh.conflict) printf '%s\n' '--source 和 --aot 不能同时使用' ;;
        en.incompatible) printf '%s\n' '--uninstall and --purge do not combine with --source, --binary, --aot or --ref' ;;
        zh.incompatible) printf '%s\n' '--uninstall 和 --purge 不能与 --source、--binary、--aot 或 --ref 同时使用' ;;
        en.bunRead) printf '%s\n' 'Failed to read bun version' ;;
        zh.bunRead) printf '%s\n' '无法读取 Bun 版本' ;;
        en.bunVersion) printf '%s\n' 'Bun '"$2"' or newer is required. Current version: '"$3"'' ;;
        zh.bunVersion) printf '%s\n' '需要 Bun '"$2"' 或更高版本。当前版本：'"$3"'' ;;
        en.upgrade) printf '%s\n' 'Upgrade Bun at https://bun.sh/docs/installation' ;;
        zh.upgrade) printf '%s\n' '请在 https://bun.sh/docs/installation 升级 Bun' ;;
        en.bun) printf '%s\n' 'Installing bun...' ;;
        zh.bun) printf '%s\n' '正在安装 Bun...' ;;
        en.bash) printf '%s\n' 'bash not found; attempting install with sh...' ;;
        zh.bash) printf '%s\n' '未找到 bash，正在尝试使用 sh 安装...' ;;
        en.git) printf '%s\n' 'git is required to install '"$2"' from source' ;;
        zh.git) printf '%s\n' '从源码安装 '"$2"' 需要 git' ;;
        en.musl) printf '%s\n' 'No musl native addon is published for source installs. Use --binary instead.' ;;
        zh.musl) printf '%s\n' '源码安装尚无适用于 musl 的原生扩展。请改用 --binary。' ;;
        en.source) printf '%s\n' 'Installing '"$2"' at '"$3"' from '"$4"'' ;;
        zh.source) printf '%s\n' '正在安装 '"$2"' 的 '"$3"' 版本，源码目录：'"$4"'' ;;
        en.nativeMismatch) printf '%s\n' 'Unexpected native package: '"$2"' (expected '"$3"'@'"$4"')' ;;
        zh.nativeMismatch) printf '%s\n' '原生包不符：'"$2"'（预期为 '"$3"'@'"$4"'）' ;;
        en.nativeVersion) printf '%s\n' 'Expected native addon version '"$2"'' ;;
        zh.nativeVersion) printf '%s\n' '预期的原生扩展版本为 '"$2"'' ;;
        en.sourceKeep) printf '%s\n' 'Installed omp from '"$2"'. Keep this directory while the link is in use.' ;;
        zh.sourceKeep) printf '%s\n' '已从 '"$2"' 安装 omp。使用链接期间请保留此目录。' ;;
        en.directory) printf '%s\n' 'Refusing to replace a directory at '"$2"'' ;;
        zh.directory) printf '%s\n' '拒绝替换目录 '"$2"'' ;;
        en.lock) printf '%s\n' 'Cannot acquire installation lock at '"$2"'' ;;
        zh.lock) printf '%s\n' '无法获取安装锁：'"$2"'' ;;
        en.unlock) printf '%s\n' 'Warning: could not release '"$2"'' ;;
        zh.unlock) printf '%s\n' '警告：无法释放 '"$2"'' ;;
        en.launcher) printf '%s\n' 'Refusing to replace an unrecognized launcher at '"$2"'. Move it aside and retry.' ;;
        zh.launcher) printf '%s\n' '拒绝替换无法识别的启动器 '"$2"'。请先将其移至别处再重试。' ;;
        en.launcherChanged) printf '%s\n' 'Launcher changed during installation' ;;
        zh.launcherChanged) printf '%s\n' '安装期间启动器发生了变化' ;;
        en.unsupportedAot) printf '%s\n' 'omp '"$2"' does not report support for convert-aot; installation unchanged.' ;;
        zh.unsupportedAot) printf '%s\n' 'omp '"$2"' 未报告支持 convert-aot，原有安装未变更。' ;;
        en.unrelated) printf '%s\n' 'Refusing to replace an unrelated '"$2"'. Move it aside and retry.' ;;
        zh.unrelated) printf '%s\n' '拒绝替换无关文件 '"$2"'。请先将其移至别处再重试。' ;;
        en.converting) printf '%s\n' 'Converting the staged binary to AOT...' ;;
        zh.converting) printf '%s\n' '正在将暂存的二进制文件转换为 AOT...' ;;
        en.pair) printf '%s\n' 'Expected a verified AOT pair for omp '"$2"'' ;;
        zh.pair) printf '%s\n' '需要一对通过验证的 omp '"$2"' AOT 文件' ;;
        en.conversionRace) printf '%s\n' 'Installation changed during AOT conversion; refusing to overwrite it.' ;;
        zh.conversionRace) printf '%s\n' 'AOT 转换期间安装发生了变化，拒绝覆盖。' ;;
        en.previousLauncher) printf '%s\n' 'Previous launcher kept at '"$2"'/omp' ;;
        zh.previousLauncher) printf '%s\n' '旧启动器已保留在 '"$2"'/omp' ;;
        en.saved) printf '%s\n' 'Previous files kept in '"$2"'' ;;
        zh.saved) printf '%s\n' '旧文件已保留在 '"$2"'' ;;
        en.remain) printf '%s\n' 'Warning: previous files remain in '"$2"'' ;;
        zh.remain) printf '%s\n' '警告：旧文件仍在 '"$2"' 中' ;;
        en.publish) printf '%s\n' 'Failed to publish the staged AOT pair.' ;;
        zh.publish) printf '%s\n' '未能发布暂存的 AOT 文件对。' ;;
        en.recovery) printf '%s\n' 'Recovery incomplete; previous bytecode retained at '"$2"'/omp-bytecode' ;;
        zh.recovery) printf '%s\n' '恢复未完成，旧字节码仍保留在 '"$2"'/omp-bytecode' ;;
        en.checkSaved) printf '%s\n' 'Warning: check previous files in '"$2"'' ;;
        zh.checkSaved) printf '%s\n' '警告：请检查 '"$2"' 中的旧文件' ;;
        en.checksumTool) printf '%s\n' 'sha256sum or shasum is required to verify the downloaded binary' ;;
        zh.checksumTool) printf '%s\n' '需要 sha256sum 或 shasum 才能验证下载的二进制文件' ;;
        en.gh) printf '%s\n' 'Install and authenticate GitHub CLI (gh) to verify '"$2"' releases, or use --source' ;;
        zh.gh) printf '%s\n' '请安装 GitHub CLI (gh) 并登录以验证 '"$2"' 的发行版，或使用 --source' ;;
        en.os) printf '%s\n' 'Unsupported OS: '"$2"'' ;;
        zh.os) printf '%s\n' '不支持的操作系统：'"$2"'' ;;
        en.arch) printf '%s\n' 'Unsupported architecture: '"$2"'' ;;
        zh.arch) printf '%s\n' '不支持的架构：'"$2"'' ;;
        en.releaseRef) printf '%s\n' 'Binary installs take a release tag (v<version>), got: '"$2"'' ;;
        zh.releaseRef) printf '%s\n' '安装二进制文件需要发行标签 (v<version>)，收到：'"$2"'' ;;
        en.accessible) printf '%s\n' 'No accessible release ('"$2"') in '"$3"'. Check gh auth status or use --source.' ;;
        zh.accessible) printf '%s\n' '无法访问发行版 '"$2"'（仓库：'"$3"'）。请检查 gh auth status 或使用 --source。' ;;
        en.tag) printf '%s\n' 'Expected '"$2"', got '"$3"'' ;;
        zh.tag) printf '%s\n' '预期为 '"$2"'，实际为 '"$3"'' ;;
        en.stable) printf '%s\n' 'Expected a stable release in '"$2"', got '"$3"'' ;;
        zh.stable) printf '%s\n' '预期为 '"$2"' 的稳定发行版，实际为 '"$3"'' ;;
        en.floor) printf '%s\n' 'Refusing '"$2"', older than the minimum '"$3"'' ;;
        zh.floor) printf '%s\n' '拒绝安装 '"$2"'，版本低于最低要求 '"$3"'' ;;
        en.resolve) printf '%s\n' 'Could not resolve '"$2"' '"$3"'' ;;
        zh.resolve) printf '%s\n' '无法解析 '"$2"' '"$3"'' ;;
        en.removeWarning) printf '%s\n' 'Warning: could not remove '"$2"'' ;;
        zh.removeWarning) printf '%s\n' '警告：无法移除 '"$2"'' ;;
        en.missingChecksum) printf '%s\n' 'Missing or ambiguous checksum for '"$2"' in '"$3"' '"$4"'' ;;
        zh.missingChecksum) printf '%s\n' '文件 '"$2"' 在 '"$3"' '"$4"' 中的校验和缺失或不唯一' ;;
        en.download) printf '%s\n' 'Downloading '"$2"' from '"$3"' '"$4"'...' ;;
        zh.download) printf '%s\n' '正在下载 '"$2"'，来源：'"$3"' '"$4"'...' ;;
        en.checksum) printf '%s\n' 'Checksum mismatch for '"$2"': expected '"$3"', got '"$4"'' ;;
        zh.checksum) printf '%s\n' ''"$2"' 校验和不符：预期为 '"$3"'，实际为 '"$4"'' ;;
        en.smoke) printf '%s\n' '✗ omp was downloaded to '"$2"'/omp but cannot start:' ;;
        zh.smoke) printf '%s\n' '✗ omp 已下载到 '"$2"'/omp，但无法启动：' ;;
        en.muslDeps) printf '%s\n' 'The musl build links libstdc++/libgcc dynamically. Install them, then re-run '\''omp'\'':' ;;
        zh.muslDeps) printf '%s\n' 'musl 版本动态链接 libstdc++ 和 libgcc。请先安装这两个库，再运行 '\''omp'\''：' ;;
        en.distro) printf '%s\n' '    (install the libstdc++ and libgcc runtime packages for your distro)' ;;
        zh.distro) printf '%s\n' '    （请安装适用于当前发行版的 libstdc++ 和 libgcc 运行时包）' ;;
        en.installed) printf '%s\n' '✓ Installed omp to '"$2"'/omp' ;;
        zh.installed) printf '%s\n' '✓ 已将 omp 安装到 '"$2"'/omp' ;;
        en.shadow) printf '%s\n' ''\''omp'\'' still resolves to '"$2"'; remove that install or put '"$3"' ahead of it on PATH.' ;;
        zh.shadow) printf '%s\n' ''\''omp'\'' 仍指向 '"$2"'，请移除该安装或将 '"$3"' 放在 PATH 中该路径之前。' ;;
        en.start) printf '%s\n' 'Run '\''omp'\'' to get started!' ;;
        zh.start) printf '%s\n' '运行 '\''omp'\'' 即可开始使用！' ;;
        en.path) printf '%s\n' ''"$2"' is not in your PATH. To add it, run:' ;;
        zh.path) printf '%s\n' ''"$2"' 不在 PATH 中。请运行以下命令添加：' ;;
        en.then) printf '%s\n' 'Then run '\''omp'\'' to get started!' ;;
        zh.then) printf '%s\n' '然后运行 '\''omp'\'' 即可开始使用！' ;;
        en.remove) printf '%s\n' 'Removing '"$2"'' ;;
        zh.remove) printf '%s\n' '正在移除 '"$2"'' ;;
        en.noBun) printf '%s\n' 'Found '"$2"' in bun'\''s global packages ('"$3"'), but bun is not available to remove it' ;;
        zh.noBun) printf '%s\n' '在 Bun 全局包目录中发现了 '"$2"'（'"$3"'），但 Bun 不可用，无法移除该包' ;;
        en.removeBun) printf '%s\n' 'Removing the bun global package '"$2"'...' ;;
        zh.removeBun) printf '%s\n' '正在移除 Bun 全局包 '"$2"'...' ;;
        en.bunFailed) printf '%s\n' 'Failed to remove '"$2"' with bun' ;;
        zh.bunFailed) printf '%s\n' '无法使用 Bun 移除 '"$2"'' ;;
        en.removeNpm) printf '%s\n' 'Removing the npm global package '"$2"'...' ;;
        zh.removeNpm) printf '%s\n' '正在移除 npm 全局包 '"$2"'...' ;;
        en.npmFailed) printf '%s\n' 'Failed to remove '"$2"' with npm' ;;
        zh.npmFailed) printf '%s\n' '无法使用 npm 移除 '"$2"'' ;;
        en.unsafe) printf '%s\n' 'Refusing to delete omp'\''s state at '"$2"': it contains the home directory (check PI_CONFIG_DIR)' ;;
        zh.unsafe) printf '%s\n' '拒绝删除 '"$2"' 中的 omp 状态：该路径包含主目录（请检查 PI_CONFIG_DIR）' ;;
        en.state) printf '%s\n' 'omp'\''s state is stored in:' ;;
        zh.state) printf '%s\n' 'omp 状态存储在以下位置：' ;;
        en.stateContents) printf '%s\n' 'It holds your sessions, settings, credentials, caches and the git' ;;
        zh.stateContents) printf '%s\n' '其中包含会话、设置、凭据、缓存和 omp 创建的 Git 工作树，' ;;
        en.stateRisk) printf '%s\n' 'worktrees omp created, which may contain uncommitted work.' ;;
        zh.stateRisk) printf '%s\n' '这些工作树可能包含尚未提交的更改。' ;;
        en.confirm) printf '%s\n' 'Delete it too? [y/N]' ;;
        zh.confirm) printf '%s\n' '是否同时删除？[y/N]' ;;
        en.kept) printf '%s\n' 'Kept omp'\''s state (sessions, settings, credentials, caches, worktrees):' ;;
        zh.kept) printf '%s\n' '已保留 omp 状态（会话、设置、凭据、缓存、工作树）：' ;;
        en.purge) printf '%s\n' 'To delete it as well, re-run with --purge.' ;;
        zh.purge) printf '%s\n' '如需同时删除，请使用 --purge 重新运行。' ;;
        en.deleted) printf '%s\n' '✓ Deleted omp'\''s state' ;;
        zh.deleted) printf '%s\n' '✓ 已删除 omp 状态' ;;
        en.brew) printf '%s\n' 'omp is installed with Homebrew; remove it with: brew uninstall omp' ;;
        zh.brew) printf '%s\n' 'omp 由 Homebrew 安装；请运行以下命令移除：brew uninstall omp' ;;
        en.uninstalled) printf '%s\n' '✓ Uninstalled omp' ;;
        zh.uninstalled) printf '%s\n' '✓ 已卸载 omp' ;;
        en.absent) printf '%s\n' 'No omp install found in '"$2"' or in bun'\''s or npm'\''s global packages.' ;;
        zh.absent) printf '%s\n' '在 '"$2"' 和 Bun、npm 全局包中均未找到 omp。' ;;
        en.remaining) printf '%s\n' ''\''omp'\'' still resolves to '"$2"', which this script did not install; remove it with the tool that installed it.' ;;
        zh.remaining) printf '%s\n' ''\''omp'\'' 仍指向 '"$2"'，该版本不是由此脚本安装的，请使用原安装工具移除。' ;;
        en.mismatch) printf '%s\n' 'Error: bun reports architecture '\'''"$2"''\'' but this host is '\'''"$3"''\''.' ;;
        zh.mismatch) printf '%s\n' '错误：Bun 报告的架构为 '\'''"$2"''\''，而本机架构为 '\'''"$3"''\''。' ;;
        en.mismatchSource) printf '%s\n' 'Installing from source with this bun would produce a mismatched binary' ;;
        zh.mismatchSource) printf '%s\n' '使用此 Bun 从源码安装会生成架构不匹配的二进制文件' ;;
        en.rosetta) printf '%s\n' '(e.g. x86_64 under Rosetta on Apple Silicon), causing slow startup and AVX warnings.' ;;
        zh.rosetta) printf '%s\n' '（例如在 Apple 芯片上通过 Rosetta 运行 x86_64），导致启动缓慢并出现 AVX 警告。' ;;
        en.native) printf '%s\n' 'Install a native bun for your architecture, or re-run without --source to fetch the prebuilt '"$2"' binary.' ;;
        zh.native) printf '%s\n' '请安装适用于本机架构的 Bun，或去掉 --source 重新运行以获取预构建的 '"$2"' 二进制文件。' ;;
# END generated installer messages
        *) return 1 ;;
    esac
}

# Parse arguments
MODE=""
AOT=""
SOURCE=""
REF=""
UNINSTALL=""
PURGE=""
while [ $# -gt 0 ]; do
    case "$1" in
        --aot)
            AOT=1
            MODE="binary"
            shift
            ;;
        --source)
            SOURCE=1
            MODE="source"
            shift
            ;;
        --binary)
            MODE="binary"
            shift
            ;;
        --ref)
            shift
            if [ -z "$1" ]; then
                installer_message missingRef
                exit 1
            fi
            REF="$1"
            shift
            ;;
        --ref=*)
            REF="${1#*=}"
            if [ -z "$REF" ]; then
                installer_message missingRef
                exit 1
            fi
            shift
            ;;
        --uninstall)
            UNINSTALL=1
            shift
            ;;
        --purge)
            UNINSTALL=1
            PURGE=1
            shift
            ;;
        -r)
            shift
            if [ -z "$1" ]; then
                installer_message missingShort
                exit 1
            fi
            REF="$1"
            shift
            ;;
        *)
            installer_message option "$1"
            exit 1
            ;;
    esac
done

if [ -n "$AOT" ] && [ -n "$SOURCE" ]; then
    installer_message conflict >&2
    exit 1
fi
if [ -n "$UNINSTALL" ] && { [ -n "$MODE" ] || [ -n "$REF" ]; }; then
    installer_message incompatible
    exit 1
fi

# A bare --ref selects source so it can name a branch or commit.
if [ -z "$MODE" ]; then
    if [ -n "$REF" ]; then
        MODE="source"
    else
        MODE="binary"
    fi
fi

# Check if bun is available
has_bun() {
    command -v bun >/dev/null 2>&1
}

# Normalized host architecture (x64|arm64). On macOS this uses
# `sysctl hw.optional.arm64` so it stays correct inside a Rosetta session,
# where `uname -m` reports the translated x86_64.
host_arch() {
    if [ "$(uname -s)" = "Darwin" ]; then
        if [ "$(sysctl -in hw.optional.arm64 2>/dev/null || /usr/sbin/sysctl -in hw.optional.arm64 2>/dev/null)" = "1" ]; then
            echo "arm64"
        else
            echo "x64"
        fi
        return
    fi
    case "$(uname -m)" in
        x86_64|amd64)  echo "x64" ;;
        arm64|aarch64) echo "arm64" ;;
        *)             uname -m ;;
    esac
}

# Bun's own architecture (x64|arm64), or empty when it can't be determined.
bun_arch() {
    bun -e 'process.stdout.write(process.arch)' 2>/dev/null
}

# True when Bun's architecture matches the host. If Bun's arch can't be read,
# assume a match rather than block the install.
bun_arch_matches_host() {
    ba="$(bun_arch)"
    [ -z "$ba" ] && return 0
    [ "$ba" = "$(host_arch)" ]
}

version_ge() {
    current="$1"
    minimum="$2"

    current_major="${current%%.*}"
    current_rest="${current#*.}"
    current_minor="${current_rest%%.*}"
    current_patch="${current_rest#*.}"
    current_patch="${current_patch%%.*}"

    minimum_major="${minimum%%.*}"
    minimum_rest="${minimum#*.}"
    minimum_minor="${minimum_rest%%.*}"
    minimum_patch="${minimum_rest#*.}"
    minimum_patch="${minimum_patch%%.*}"

    if [ "$current_major" -ne "$minimum_major" ]; then
        [ "$current_major" -gt "$minimum_major" ]
        return $?
    fi

    if [ "$current_minor" -ne "$minimum_minor" ]; then
        [ "$current_minor" -gt "$minimum_minor" ]
        return $?
    fi

    [ "$current_patch" -ge "$minimum_patch" ]
}

require_bun_version() {
    version_raw=$(bun --version 2>/dev/null || true)
    if [ -z "$version_raw" ]; then
        installer_message bunRead
        exit 1
    fi

    version_clean=${version_raw%%-*}
    if ! version_ge "$version_clean" "$MIN_BUN_VERSION"; then
        installer_message bunVersion "${MIN_BUN_VERSION}" "${version_clean}"
        installer_message upgrade
        exit 1
    fi
}

# Check if git is available
has_git() {
    command -v git >/dev/null 2>&1
}

# Install bun
install_bun() {
    installer_message bun
    if command -v bash >/dev/null 2>&1; then
        curl -fsSL https://bun.sh/install | bash
    else
        installer_message bash
        curl -fsSL https://bun.sh/install | sh
    fi
    export BUN_INSTALL="$HOME/.bun"
    export PATH="$BUN_INSTALL/bin:$PATH"
    require_bun_version
}

is_musl() {
    [ -f /etc/alpine-release ] || { command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; }
}

# Install via bun
install_via_bun() {
    if ! has_git; then
        installer_message git "$REPO" >&2
        exit 1
    fi
    if [ "$(uname -s)" = Linux ] && is_musl; then
        installer_message musl >&2
        exit 1
    fi
    ref=${REF:-$SOURCE_REF}
    # bun link needs the checkout after installation. Never reuse a user's working tree.
    source_root="${BUN_INSTALL:-$HOME/.bun}/omp-sources"
    mkdir -p "$source_root"
    checkout=$(mktemp -d "$source_root/omp-XXXXXXXX")
    trap 'rm -rf "$checkout"' EXIT
    installer_message source "$REPO" "$ref" "$checkout"
    git -C "$checkout" init -q
    git -C "$checkout" fetch --depth 1 -- "https://github.com/$REPO.git" "$ref"
    git -C "$checkout" checkout --detach FETCH_HEAD
    (
        cd "$checkout"
        bun install --frozen-lockfile
        target=$(bun -e 'console.log(`${process.platform}-${process.arch}`)')
        version=$(bun -e 'console.log(require("./packages/natives/package.json").version)')
        addon="@oh-my-pi/pi-natives-$target"
        # The release's exact native leaf can be newer than the workspace's age floor.
        bun install --no-save --ignore-scripts "$addon@$version" --minimum-release-age-excludes="$addon"
        # Workspace loads bypass node_modules. Validate the installed leaf before linking.
        installed=$(ADDON="$addon" bun -e 'const leaf = require(`./node_modules/${process.env.ADDON}/package.json`); console.log(`${leaf.name}@${leaf.version}`)')
        if [ "$installed" != "$addon@$version" ]; then
            installer_message nativeMismatch "$installed" "$addon" "$version" >&2
            exit 1
        fi
        file="pi_natives.$target.node"
        cp "node_modules/$addon/$file" "packages/natives/native/$file"
        if [ "$(bun scripts/install-tests/native-version.ts "$PWD/packages/natives/native/$file")" != "$version" ]; then
            installer_message nativeVersion "$version" >&2
            exit 1
        fi
        bun packages/coding-agent/src/cli.ts --smoke-test </dev/null
    )
    # A failed link may already point at the checkout.
    trap - EXIT
    bun --cwd="$checkout/packages/coding-agent" link
    installer_message sourceKeep "$checkout"
}

# Minimum accepted stable version for an unpinned installation.
OMP_VERSION_FLOOR="19.8.16"

# Whether version $1 is at least $2, comparing major.minor.patch numerically.
version_at_least() {
    old_ifs=$IFS
    IFS=.
    # shellcheck disable=SC2086 # split on dots on purpose
    set -- ${1%%[-+]*} ${2%%[-+]*}
    IFS=$old_ifs
    [ "$1" -gt "$4" ] && return 0
    [ "$1" -lt "$4" ] && return 1
    [ "$2" -gt "$5" ] && return 0
    [ "$2" -lt "$5" ] && return 1
    [ "$3" -ge "$6" ]
}

# Hex sha256 of file "$1".
sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d ' ' -f 1
    else
        shasum -a 256 "$1" | cut -d ' ' -f 1
    fi
}

omp_version_output() {
    if command -v timeout >/dev/null 2>&1; then
        timeout 10 "$1" --version "$2" </dev/null 2>/dev/null
    else
        "$1" --version "$2" </dev/null 2>/dev/null
    fi
}

native_executable() {
    [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] || return 1
    case "$(od -An -tx1 -N4 "$1" | tr -d '[:space:]')" in
        7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca) return 0 ;;
        *) return 1 ;;
    esac
}

# Probe only the launcher being replaced. Older CLIs ignore --json and return
# the plain version; accept their verbose mode only for that exact version.
omp_build_info() {
    native_executable "$1" || return 1
    report=$(omp_version_output "$1" --json) || return 1
    case "$report" in
        *'
'*) return 1 ;;
        omp/*)
            printf '%s\n' "$report" | grep -Eq '^omp/[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || return 1
            verbose=$(omp_version_output "$1" --verbose) || return 1
            case "$verbose" in
                "$report (AOT)") echo "aot/${report#omp/}" ;;
                "$report (Bytecode)") echo "bytecode/${report#omp/}" ;;
                *) return 1 ;;
            esac
            ;;
        *)
            # The version protocol is a single flat object of strings and booleans.
            # Reject partial or nested output without requiring jq for installation.
            printf '%s\n' "$report" | awk -F, '
                NR != 1 || $0 !~ /^[[:space:]]*\{.*\}[[:space:]]*$/ { bad=1; exit }
                {
                    sub(/^[[:space:]]*\{/, ""); sub(/\}[[:space:]]*$/, "")
                    for (i=1; i<=NF; i++) {
                        if ($i !~ /^[[:space:]]*"[a-zA-Z]+"[[:space:]]*:[[:space:]]*("[a-zA-Z0-9_.+-]+"|true|false)[[:space:]]*$/) { bad=1; exit }
                        gsub(/[[:space:]]/, "", $i)
                        split($i, pair, ":")
                        gsub(/"/, "", pair[1])
                        if (pair[1] in info) { bad=1; exit }
                        info[pair[1]]=pair[2]
                    }
                }
                END {
                    v=info["version"]; mode=info["buildMode"]
                    if (bad || info["name"] != "\"omp\"" || v !~ /^"[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?"$/) exit 1
                    if (mode != "\"aot\"" && mode != "\"bytecode\"") exit 1
                    gsub(/"/, "", v); gsub(/"/, "", mode)
                    print mode "/" v (mode == "bytecode" && info["canConvertAot"] == "true" ? "/convert" : "")
                }'
            ;;
    esac
}

file_identity() {
    if ! path_exists "$1"; then
        echo absent
    elif [ -d "$1" ]; then
        installer_message directory "$1" >&2
        return 1
    elif [ "$(uname -s)" = Darwin ]; then
        stat -f '%d:%i:%z:%m:%c' "$1"
    else
        stat -c '%d:%i:%s:%y:%z' "$1"
    fi
}

install_verified_binary() (
    launcher="$INSTALL_DIR/omp"
    lock="$INSTALL_DIR/.omp-install.lock"
    mkdir "$lock" || { installer_message lock "$lock" >&2; exit 1; }
    owner="$lock/${VERIFY_DIR##*/}"
    mkdir "$owner" || { rmdir "$lock"; exit 1; }
    trap 'rmdir "$owner" && rmdir "$lock" || installer_message unlock "$lock" >&2' EXIT
    trap 'exit 1' HUP INT TERM
    original=$(file_identity "$launcher")
    if [ -z "$AOT" ]; then
        previous=absent
        if [ "$original" != absent ]; then
            previous=$(omp_build_info "$launcher") || {
                installer_message launcher "$launcher" >&2
                exit 1
            }
        fi
        case "$previous" in
            aot/*) ;;
            *)
                [ "$(file_identity "$launcher")" = "$original" ] || { installer_message launcherChanged >&2; exit 1; }
                mv -f "$DOWNLOAD_PATH" "$launcher"
                return ;;
        esac
    fi

    # An older release may interpret an unknown subcommand as a prompt.
    if [ "$(omp_build_info "$DOWNLOAD_PATH" || :)" != "bytecode/$VERSION/convert" ]; then
        installer_message unsupportedAot "$VERSION" >&2
        exit 1
    fi
    bytecode="$INSTALL_DIR/omp-bytecode"
    sibling=$(file_identity "$bytecode")
    if [ "$sibling" != absent ] && [ -z "$AOT" ]; then
        companion=$(omp_build_info "$bytecode" || :)
        if [ "${companion%/convert}" != "bytecode/${previous#aot/}" ]; then
            installer_message unrelated "$bytecode" >&2
            exit 1
        fi
    fi

    staged="$VERIFY_DIR/omp"
    installer_message converting
    "$DOWNLOAD_PATH" convert-aot --out "$staged" </dev/null
    if [ "$(omp_build_info "$staged" || :)" != "aot/$VERSION" ] || [ "$(sha256_of "$DOWNLOAD_PATH")" != "$EXPECTED_SHA256" ]; then
        installer_message pair "$VERSION" >&2
        exit 1
    fi
    if [ "$(file_identity "$launcher")" != "$original" ] || [ "$(file_identity "$bytecode")" != "$sibling" ]; then
        installer_message conversionRace >&2
        exit 1
    fi

    # Publish the launcher last. Keep a hard link to identify our companion on rollback.
    saved=$(mktemp -d "$INSTALL_DIR/.omp-previous-XXXXXXXX")
    trap '' HUP INT TERM
    if [ -n "$AOT" ] && [ "$original" != absent ]; then
        ln -P "$launcher" "$saved/omp"
        original=$(file_identity "$launcher")
        installer_message previousLauncher "$saved"
    fi
    if [ "$sibling" != absent ] && ! mv "$bytecode" "$saved/omp-bytecode"; then
        [ -n "$AOT" ] || rmdir "$saved"
        exit 1
    fi
    published=""
    if ln "$DOWNLOAD_PATH" "$bytecode"; then published=1; fi
    if [ -n "$published" ] && [ "$(file_identity "$launcher")" = "$original" ] &&
        [ ! -L "$bytecode" ] && [ "$bytecode" -ef "$DOWNLOAD_PATH" ] && mv -f "$staged" "$launcher"; then
        if [ -n "$AOT" ] && { [ "$sibling" != absent ] || [ "$original" != absent ]; }; then
            installer_message saved "$saved"
        else
            rm -f "$saved/omp-bytecode" && rmdir "$saved" || installer_message remain "$saved" >&2
        fi
        return 0
    fi
    installer_message publish >&2
    if [ -n "$published" ] && [ ! -L "$bytecode" ] && [ "$bytecode" -ef "$DOWNLOAD_PATH" ]; then
        rm "$bytecode"
    fi
    if path_exists "$saved/omp-bytecode" && { path_exists "$bytecode" || ! mv -n "$saved/omp-bytecode" "$bytecode" || path_exists "$saved/omp-bytecode"; }; then
        installer_message recovery "$saved" >&2
        exit 1
    fi
    if path_exists "$saved/omp" && [ "$saved/omp" -ef "$launcher" ]; then rm "$saved/omp"; fi
    rmdir "$saved" || installer_message checkSaved "$saved" >&2
    exit 1
)

# Install a prebuilt release from the fork.
install_binary() {
    if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; then
        installer_message checksumTool
        exit 1
    fi
    if ! command -v gh >/dev/null 2>&1; then
        installer_message gh "$REPO" >&2
        exit 1
    fi

    # Detect platform
    OS="$(uname -s)"
    ARCH="$(host_arch)"

    case "$OS" in
        Linux)  PLATFORM="linux" ;;
        Darwin) PLATFORM="macos" ;;
        *)      installer_message os "$OS"; exit 1 ;;
    esac

    case "$ARCH" in
        x64|arm64) ;;
        *)     installer_message arch "$ARCH"; exit 1 ;;
    esac

    if [ "$PLATFORM" = "linux" ]; then
        if is_musl; then
            PLATFORM="linux-musl"
        fi
    fi

    case "$PLATFORM" in
        macos) BINARY="omp-darwin-${ARCH}" ;;
        *)     BINARY="omp-${PLATFORM}-${ARCH}" ;;
    esac
    release=latest
    if [ -n "$REF" ]; then
        if ! printf '%s' "$REF" | awk 'NR != 1 || !/^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/ { exit 1 }'; then
            installer_message releaseRef "$REF" >&2
            exit 1
        fi
        release="tags/$REF"
    fi
    if ! tag=$(gh api --hostname github.com "repos/$REPO/releases/$release" --jq 'select(.draft == false) | .tag_name') || [ -z "$tag" ]; then
        installer_message accessible "$release" "$REPO" >&2
        exit 1
    fi
    if [ -n "$REF" ]; then
        [ "$tag" = "$REF" ] || { installer_message tag "$REF" "$tag" >&2; exit 1; }
    elif ! printf '%s' "$tag" | awk 'NR != 1 || !/^v[0-9]+\.[0-9]+\.[0-9]+$/ { exit 1 }'; then
        installer_message stable "$REPO" "$tag" >&2
        exit 1
    fi
    VERSION=${tag#v}
    if [ -z "$REF" ] && ! version_at_least "$VERSION" "$OMP_VERSION_FLOOR"; then
        installer_message floor "$tag" "$OMP_VERSION_FLOOR" >&2
        exit 1
    fi
    commit=$(gh api --hostname github.com "repos/$REPO/commits/tags/$tag" --jq .sha)
    if [ "${#commit}" -ne 40 ] || ! printf '%s\n' "$commit" | grep -Eq '^[0-9a-f]{40}$'; then
        installer_message resolve "$REPO" "$tag" >&2
        exit 1
    fi
    mkdir -p "$INSTALL_DIR"
    VERIFY_DIR=$(mktemp -d "$INSTALL_DIR/.omp-install-XXXXXXXX")
    trap 'rm -rf "$VERIFY_DIR" || installer_message removeWarning "$VERIFY_DIR" >&2' EXIT
    sums="$VERIFY_DIR/SHA256SUMS.txt"
    gh release download "$tag" --repo "github.com/$REPO" --pattern SHA256SUMS.txt --output "$sums"
    gh attestation verify "$sums" --hostname github.com --repo "$REPO" \
        --signer-workflow "$REPO/.github/workflows/fork-compile.yml" --source-ref "refs/tags/$tag" --source-digest "$commit"
    if ! EXPECTED_SHA256=$(awk -v file="$BINARY" '
        $2 == file { count++; hash=$1; if ($0 != hash "  " file) exit 1 }
        END { if (count != 1 || length(hash) != 64 || hash !~ /^[0-9a-f]+$/) exit 1; print hash }
    ' "$sums"); then
        installer_message missingChecksum "$BINARY" "$REPO" "$tag" >&2
        exit 1
    fi
    DOWNLOAD_PATH="$VERIFY_DIR/$BINARY"
    installer_message download "$BINARY" "$REPO" "$tag"
    gh release download "$tag" --repo "github.com/$REPO" --pattern "$BINARY" --output "$DOWNLOAD_PATH"
    ACTUAL_SHA256="$(sha256_of "$DOWNLOAD_PATH")"
    if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
        installer_message checksum "${BINARY}" "${EXPECTED_SHA256}" "${ACTUAL_SHA256}"
        exit 1
    fi
    chmod +x "$DOWNLOAD_PATH"
    install_verified_binary

    # Verify the freshly installed binary can actually start before reporting
    # success. Bun's musl-target binaries link libstdc++/libgcc dynamically,
    # which stock Alpine/musl systems do not ship, so the download succeeds while
    # the binary exits 127 with relocation errors. Never claim success for a
    # binary that cannot run.
    if ! SMOKE_OUTPUT="$("${INSTALL_DIR}/omp" --version 2>&1)"; then
        echo ""
        installer_message smoke "${INSTALL_DIR}"
        echo "$SMOKE_OUTPUT" | sed 's/^/    /'
        if [ "$PLATFORM" = "linux-musl" ]; then
            echo ""
            installer_message muslDeps
            if command -v apk >/dev/null 2>&1; then
                echo "    apk add libstdc++ libgcc"
            else
                installer_message distro
            fi
        fi
        exit 1
    fi

    echo ""
    installer_message installed "${INSTALL_DIR}"

    # An omp earlier on PATH (a previous `bun install -g`, Homebrew, ...) keeps
    # winning over this install until it is removed or INSTALL_DIR moves ahead.
    ACTIVE_OMP="$(command -v omp 2>/dev/null || true)"
    if [ -n "$ACTIVE_OMP" ] && ! [ "$ACTIVE_OMP" -ef "${INSTALL_DIR}/omp" ]; then
        installer_message shadow "${ACTIVE_OMP}" "${INSTALL_DIR}"
        return
    fi

    # Check if in PATH
    case ":$PATH:" in
        *":$INSTALL_DIR:"*) installer_message start ;;
        *) print_path_hint ;;
    esac
}

# Print $1 in single quotes, so POSIX shells read it literally.
sh_quote() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# Print $1 in double quotes, so fish reads it literally. fish expands only $
# inside them and treats \ as an escape, so escape \, " and $.
fish_quote() {
    printf '"%s"' "$(printf '%s' "$1" | sed 's/[\\"$]/\\&/g')"
}

# Print path $1 for the user to paste: ~/<rest> when it is in the home
# directory and has no characters a shell treats specially, otherwise quoted
# with the quoting function $2.
display_path() {
    case "$1" in
        "$HOME"/*)
            rest="${1#"$HOME"/}"
            case "$rest" in
                *[!A-Za-z0-9._/+-]*) ;;
                *)
                    printf '%s/%s' "~" "$rest"
                    return
                    ;;
            esac
            ;;
    esac
    "$2" "$1"
}

# Tell the user that INSTALL_DIR is not on PATH and print one command, for
# their login shell, that adds it to the shell's startup file and loads it.
print_path_hint() {
    # The startup file each shell reads, and the command that loads it into
    # the current shell. fish needs no file: fish_add_path saves the change.
    rc_file=""
    load_cmd="source"
    case "$(basename "${SHELL:-sh}")" in
        zsh) rc_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
        bash)
            if [ "$(uname -s)" = "Darwin" ]; then
                # Terminals on macOS start bash as a login shell, which reads
                # only the first of these files that exists. Creating
                # ~/.bash_profile would hide an existing ~/.profile.
                rc_file="$HOME/.bash_profile"
                for login_file in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
                    if [ -f "$login_file" ]; then
                        rc_file="$login_file"
                        break
                    fi
                done
            else
                rc_file="$HOME/.bashrc"
            fi
            ;;
        fish) ;;
        *)
            rc_file="$HOME/.profile"
            load_cmd="."
            ;;
    esac

    if [ -z "$rc_file" ]; then
        path_cmd="fish_add_path $(display_path "$INSTALL_DIR" fish_quote)"
    else
        # Write $HOME instead of the expanded home directory so the line stays
        # correct if the home directory moves. The startup file reads the path
        # inside double quotes, so escape the characters those quotes expand.
        case "$INSTALL_DIR" in
            "$HOME"/*) dir_base="\$HOME/" dir_rest="${INSTALL_DIR#"$HOME"/}" ;;
            *) dir_base="" dir_rest="$INSTALL_DIR" ;;
        esac
        dir_rest="$(printf '%s' "$dir_rest" | sed 's/[\\"$`]/\\&/g')"
        rc_line="export PATH=\"${dir_base}${dir_rest}:\$PATH\""
        # zsh's and dash's echo turn backslashes into escape sequences.
        case "$rc_line" in
            *\\*) write_cmd="printf '%s\\n'" ;;
            *) write_cmd="echo" ;;
        esac
        rc_shown="$(display_path "$rc_file" sh_quote)"
        path_cmd="${write_cmd} $(sh_quote "$rc_line") >> ${rc_shown} && ${load_cmd} ${rc_shown}"
    fi

    # printf, not echo: the echo of macOS /bin/sh turns \n in a path into a
    # line break.
    printf '\n%s\n\n' "$(installer_message path "$INSTALL_DIR")"
    printf '  %s\n\n' "$path_cmd"
    installer_message then
}

# True when $1 exists, including as a dangling symlink.
path_exists() {
    [ -e "$1" ] || [ -L "$1" ]
}

# Remove file or directory $1, saying so.
remove_path() {
    installer_message remove "$1"
    rm -rf -- "$1"
}

# Remove what an update can leave beside launcher $1: omp's self-update
# temporaries and backups (<name>.<timestamp>.<pid>[.<seq>].bak|.new|.patch,
# legacy <name>.bak and <name>.new) and this script's .omp.download.<pid>.
remove_update_leftovers() {
    dir="$(dirname "$1")"
    base="$(basename "$1")"
    for leftover in "$dir/$base".* "$dir"/.omp.download.*; do
        path_exists "$leftover" || continue
        case "$leftover" in
            "$dir/.omp.download."*) ;;
            *)
                rest="${leftover#"$dir/$base".}"
                case "$rest" in
                    bak|new) ;;
                    *.bak|*.new|*.patch)
                        case "${rest%.*}" in
                            ""|*[!0-9.]*) continue ;;
                        esac
                        ;;
                    *) continue ;;
                esac
                ;;
        esac
        remove_path "$leftover"
    done
}

# After a package manager removed omp, a regular file still at launcher path $1
# is the standalone binary omp's self-update wrote over the manager's symlink.
# The managers' own launchers are symlinks, which they remove themselves.
remove_taken_over_launcher() {
    if [ -f "$1" ] && ! [ -L "$1" ]; then
        remove_path "$1"
    fi
    remove_update_leftovers "$1"
}

# Bun's executable, also when ~/.bun/bin is not on this shell's PATH.
bun_executable() {
    if has_bun; then
        command -v bun
    elif [ -x "${BUN_INSTALL:-$HOME/.bun}/bin/bun" ]; then
        echo "${BUN_INSTALL:-$HOME/.bun}/bin/bun"
    fi
}

# Remove the bun global package (what --source installs). Returns 1 when it is
# not installed.
uninstall_bun_package() {
    bun_root="${BUN_INSTALL:-$HOME/.bun}"
    bun_global="${BUN_INSTALL_GLOBAL_DIR:-$bun_root/install/global}"
    path_exists "$bun_global/node_modules/$PACKAGE" || return 1
    bun_cmd="$(bun_executable)"
    if [ -z "$bun_cmd" ]; then
        installer_message noBun "$PACKAGE" "${bun_global}"
        exit 1
    fi
    installer_message removeBun "$PACKAGE"
    "$bun_cmd" remove -g "$PACKAGE" || {
        installer_message bunFailed "$PACKAGE"
        exit 1
    }
    remove_taken_over_launcher "${BUN_INSTALL_BIN:-$bun_root/bin}/omp"
}

# Remove an npm global install of the package. Returns 1 when there is none.
uninstall_npm_package() {
    command -v npm >/dev/null 2>&1 || return 1
    npm_root="$(npm root -g 2>/dev/null)" || return 1
    [ -n "$npm_root" ] && path_exists "$npm_root/$PACKAGE" || return 1
    installer_message removeNpm "$PACKAGE"
    npm uninstall -g "$PACKAGE" || {
        installer_message npmFailed "$PACKAGE"
        exit 1
    }
    remove_taken_over_launcher "$(npm prefix -g)/bin/omp"
}

# Refuse to delete a state root that is the home directory, / or an ancestor of
# the home directory, as a PI_CONFIG_DIR of "." or ".." would name.
assert_safe_state_root() {
    root_real="$(cd "$1" && pwd -P)"
    home_real="$(cd "$HOME" && pwd -P)"
    case "$root_real" in
        /) unsafe=1 ;;
        *)
            case "$home_real/" in
                "$root_real"/*) unsafe=1 ;;
                *) unsafe="" ;;
            esac
            ;;
    esac
    if [ -n "$unsafe" ]; then
        installer_message unsafe "$1"
        exit 1
    fi
}

# Delete omp's state directories with --purge, or when an interactive user
# confirms; otherwise keep them and say how to delete them. They are the config
# root ($HOME/$PI_CONFIG_DIR, default ~/.omp) and any $XDG_*_HOME/omp that
# `omp config init-xdg` moved state to.
remove_state() {
    set --
    state_root="$HOME/${PI_CONFIG_DIR:-.omp}"
    if [ -d "$state_root" ]; then
        assert_safe_state_root "$state_root"
        set -- "$state_root"
    fi
    for xdg_home in "${XDG_DATA_HOME:-}" "${XDG_STATE_HOME:-}" "${XDG_CACHE_HOME:-}"; do
        [ -n "$xdg_home" ] && [ -d "$xdg_home/omp" ] || continue
        for listed in "$@"; do
            [ "$listed" = "$xdg_home/omp" ] && continue 2
        done
        set -- "$@" "$xdg_home/omp"
    done
    [ $# -gt 0 ] || return 0

    if [ -z "$PURGE" ]; then
        confirmed=""
        # Piped runs (curl ... | sh) read the script from stdin, so they never
        # prompt and never delete state without --purge.
        if [ -t 0 ]; then
            echo ""
            installer_message state
            printf '  %s\n' "$@"
            installer_message stateContents
            installer_message stateRisk
            printf '%s ' "$(installer_message confirm)"
            read -r answer || answer=""
            case "$answer" in
                y|Y|yes|Yes|YES) confirmed=1 ;;
            esac
        fi
        if [ -z "$confirmed" ]; then
            echo ""
            installer_message kept
            printf '  %s\n' "$@"
            installer_message purge
            return 0
        fi
    fi

    for state_dir in "$@"; do
        remove_path "$state_dir"
    done
    installer_message deleted
}

# Remove what this script installs (the binary in INSTALL_DIR or the bun global
# package), an npm global install, and, when confirmed, omp's state. Homebrew
# installs are left to brew.
uninstall_omp() {
    removed=""
    brewed=""
    if path_exists "${INSTALL_DIR}/omp"; then
        remove_path "${INSTALL_DIR}/omp"
        removed=1
    fi
    remove_update_leftovers "${INSTALL_DIR}/omp"
    if uninstall_bun_package; then
        removed=1
    fi
    if uninstall_npm_package; then
        removed=1
    fi
    if command -v brew >/dev/null 2>&1 && brew list --formula omp >/dev/null 2>&1; then
        brewed=1
        installer_message brew
    fi

    if [ -n "$removed" ]; then
        echo ""
        installer_message uninstalled
    elif [ -z "$brewed" ]; then
        installer_message absent "${INSTALL_DIR}"
    fi

    hash -r 2>/dev/null || true
    REMAINING_OMP="$(command -v omp 2>/dev/null || true)"
    if [ -n "$REMAINING_OMP" ] && [ -z "$brewed" ]; then
        installer_message remaining "${REMAINING_OMP}"
    fi

    remove_state
}

# Main logic
if [ -n "$UNINSTALL" ]; then
    uninstall_omp
    exit 0
fi

case "$MODE" in
    source)
        if ! has_bun; then
            install_bun
        fi
        require_bun_version
        if ! bun_arch_matches_host; then
            installer_message mismatch "$(bun_arch)" "$(host_arch)"
            installer_message mismatchSource
            installer_message rosetta
            installer_message native "$(host_arch)"
            exit 1
        fi
        install_via_bun
        ;;
    binary)
        install_binary
        ;;
esac

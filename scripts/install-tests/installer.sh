#!/bin/sh
set -eu

installer=$(cd "$(dirname "$0")/.." && pwd)/install.sh
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root/home" BUN_INSTALL="$root/bun" PI_INSTALL_DIR="$root/install bin"
mkdir -p "$root/bin" "$HOME" "$PI_INSTALL_DIR"
export PATH="$root/bin:$PATH" root installer
export OMP_LANG=en-US

for locale in auto zh zh-Hans zh-CN zh-SG zh-Hant zh-TW en-US; do
    if OMP_LANG=$locale LC_ALL= LC_MESSAGES=zh_CN.UTF-8 sh "$installer" --source --aot > "$root/conflict" 2>&1; then exit 1; fi
    case "$locale" in
        zh-Hant|zh-TW|en-US) grep -Fq -- '--source and --aot are mutually exclusive' "$root/conflict" ;;
        *) grep -Fq -- '--source 和 --aot 不能同时使用' "$root/conflict" ;;
    esac
done

cat > "$root/bin/git" <<'EOF'
#!/bin/sh
set -eu
if [ "$3" = checkout ]; then
    mkdir -p "$2/packages/natives/native" "$2/packages/coding-agent"
fi
EOF
cat > "$root/bin/bun" <<'EOF'
#!/bin/sh
set -eu
case "$1" in
    --version) echo 1.4.4 ;;
    -e)
        case "$2" in
            *leaf*) echo "@oh-my-pi/pi-natives-linux-x64@${leaf_version:-1.2.3}" ;;
            *process.platform*) echo linux-x64 ;;
            *process.arch*) echo x64 ;;
            *) echo 1.2.3 ;;
        esac ;;
    install)
        if [ "$2" = --no-save ]; then
            [ "$4" = '@oh-my-pi/pi-natives-linux-x64@1.2.3' ]
            [ "$5" = '--minimum-release-age-excludes=@oh-my-pi/pi-natives-linux-x64' ]
            dir=node_modules/@oh-my-pi/pi-natives-linux-x64
            mkdir -p "$dir"
            echo 1.2.3 > "$dir/pi_natives.linux-x64.node"
        fi ;;
    scripts/install-tests/native-version.ts) cat "$2" ;;
    packages/coding-agent/src/cli.ts)
        [ "$2" = --smoke-test ]
        [ "$(cat packages/natives/native/pi_natives.linux-x64.node)" = 1.2.3 ]
        [ "$scenario" != smoke-fail ]
        touch "$root/smoked" ;;
    --cwd=*) [ "$2" = link ] && test -f "$root/smoked" && touch "$root/linked" ;;
    *) exit 1 ;;
esac
EOF
export real_mv="$(command -v mv)"
cat > "$root/bin/mv" <<'EOF'
#!/bin/sh
set -eu
if [ "$scenario" = rollback ] && [ "$1" = -f ] && [ "$3" = "$PI_INSTALL_DIR/omp" ]; then
    exit 1
fi
exec "$real_mv" "$@"
EOF
cat > "$root/bin/uname" <<'EOF'
#!/bin/sh
case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac
EOF
cat > "$root/bin/ldd" <<'EOF'
#!/bin/sh
echo glibc
EOF
cat > "$root/fixture.c" <<'EOF'
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "--version")) {
#ifdef AOT
        puts("{\"name\":\"omp\",\"version\":\"20.0.0\",\"buildMode\":\"aot\"}");
#else
        puts("{\"name\":\"omp\",\"version\":\"20.0.0\",\"buildMode\":\"bytecode\",\"canConvertAot\":true}");
#endif
        return 0;
    }
    if (argc == 4) execl("/bin/sh", "sh", "-c", ". \"$root/convert\"", argv[0], argv[1], argv[2], argv[3], (char *)NULL);
    return 1;
}
EOF
cc "$root/fixture.c" -o "$root/release"
cc -DAOT "$root/fixture.c" -o "$root/aot"
cat > "$root/bin/same-file" <<'EOF'
#!/bin/sh
set -eu
if command -v sha256sum >/dev/null; then
    hash() { sha256sum < "$1"; }
else
    hash() { shasum -a256 < "$1"; }
fi
first=$(hash "$1")
second=$(hash "$2")
[ "$first" = "$second" ]
EOF
cat > "$root/convert" <<'EOF'
set -eu
[ "$1" = convert-aot ] && [ "$2" = --out ] || exit 1
[ "$(dirname "$3")" = "$(dirname "$0")" ]
if [ "$scenario" = automatic ]; then
    same-file "$root/aot" "$PI_INSTALL_DIR/omp"
    same-file "$root/release" "$PI_INSTALL_DIR/omp-bytecode"
else
    [ "$(cat "$PI_INSTALL_DIR/omp")" = old ]
    [ "$(cat "$PI_INSTALL_DIR/omp-bytecode")" = sibling ]
fi
[ -d "$PI_INSTALL_DIR/.omp-install.lock" ]
touch "$root/converted"
case "$scenario" in
    fail) exit 7 ;;
    launcher-only) echo winner > "$PI_INSTALL_DIR/omp" ;;
    success)
        if scenario=fail sh "$installer" --aot > "$root/contender" 2>&1; then exit 1; fi
        grep -q 'Cannot acquire installation lock' "$root/contender" ;;
    race*)
        echo winner > "$root/new"
        mv "$root/new" "$PI_INSTALL_DIR/omp"
        echo winning-companion > "$PI_INSTALL_DIR/omp-bytecode"
        if [ "$scenario" = race-fail ]; then exit 7; fi ;;
esac
cp "$root/aot" "$3"
if [ "$scenario" = invalid ]; then cp "$0" "$3"; fi
chmod +x "$3"
EOF
cat > "$root/bin/gh" <<'EOF'
#!/bin/sh
set -eu
case "$1" in
    api) case "$4" in */commits/*) printf '%040d\n' 0 ;; *) echo v20.0.0 ;; esac ;;
    attestation) exit 0 ;;
    release)
        if [ "$7" = SHA256SUMS.txt ]; then
            printf '%s  omp-linux-x64\n' "$digest" > "$9"
        else
            cp "$root/release" "$9"
        fi ;;
    *) exit 1 ;;
esac
EOF
chmod +x "$root/bin/"*
if command -v sha256sum >/dev/null; then
    digest=$(sha256sum "$root/release" | cut -d ' ' -f1)
else
    digest=$(shasum -a256 "$root/release" | cut -d ' ' -f1)
fi
export digest scenario
scenario=smoke-fail
if sh "$installer" --source; then exit 1; fi
[ ! -e "$root/linked" ]
scenario=success
if leaf_version=1.2.2 sh "$installer" --source; then exit 1; fi
[ ! -e "$root/linked" ] && [ ! -e "$root/smoked" ] || exit 1
OMP_LANG=zh-SG sh "$installer" --source > "$root/source-output"
grep -Fq '安装 omp。使用链接期间请保留此目录。' "$root/source-output"
[ -f "$root/linked" ]

cd "$PI_INSTALL_DIR"
mkdir .omp-install.lock
if sh "$installer" --aot; then exit 1; fi
rmdir .omp-install.lock
for scenario in fail invalid race-fail race-success launcher-only rollback success; do
    echo old > omp
    echo sibling > omp-bytecode
    rm -f "$root/converted"
    if sh "$installer" --aot; then
        [ "$scenario" = success ]
        same-file "$root/release" omp-bytecode
        [ "$(cat .omp-previous-*/omp-bytecode)" = sibling ]
        [ "$(cat .omp-previous-*/omp)" = old ]
        ./omp --version | grep -q '"aot"'
    else
        case "$scenario" in
            race*)
                [ "$(cat omp)" = winner ]
                [ "$(cat omp-bytecode)" = winning-companion ] ;;
            launcher-only)
                [ "$(cat omp)" = winner ]
                [ "$(cat omp-bytecode)" = sibling ] ;;
            success) exit 1 ;;
            *)
                [ "$(cat omp)" = old ]
                [ "$(cat omp-bytecode)" = sibling ] ;;
        esac
    fi
    [ -f "$root/converted" ]
    [ ! -e .omp-install.lock ]
done
scenario=automatic
rm "$root/converted"
sh "$installer" --binary > "$root/binary-output"
grep -Fq "Installed omp to $PI_INSTALL_DIR/omp" "$root/binary-output"
[ -f "$root/converted" ]
same-file "$root/aot" omp
same-file "$root/release" omp-bytecode
cat > "$root/wrapper" <<'EOF'
#!/bin/sh
touch "$root/wrapper-ran"
echo '{"name":"omp","version":"20.0.0","buildMode":"bytecode"}'
EOF
chmod +x "$root/wrapper"
cp "$root/wrapper" omp-bytecode
if sh "$installer" --binary; then exit 1; fi
same-file "$root/wrapper" omp-bytecode
same-file "$root/aot" omp
cp "$root/wrapper" omp
if sh "$installer" --binary; then exit 1; fi
same-file "$root/wrapper" omp
[ ! -e "$root/wrapper-ran" ]

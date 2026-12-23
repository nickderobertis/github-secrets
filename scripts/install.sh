#!/bin/sh
# gh-secrets installer.
#
# Detect the host platform, download the matching prebuilt binary from the
# GitHub release, verify its SHA-256 checksum, and install it onto your PATH.
#
# Install the latest release:
#   curl -fsSL https://raw.githubusercontent.com/nickderobertis/github-secrets/master/scripts/install.sh | sh
#
# Pin a version or choose where it lands (flags win over the env vars):
#   curl -fsSL .../install.sh | sh -s -- --version v0.1.0 --to ~/.local/bin
#
# Equivalent environment variables: GH_SECRETS_VERSION, GH_SECRETS_INSTALL_DIR.
# Set GITHUB_TOKEN to lift the GitHub API rate limit when resolving "latest".
#
# `--from-dir <dir>` (GH_SECRETS_ARCHIVE_DIR) reads the release archive and its
# `.sha256` from a local directory instead of the GitHub release — same names,
# same checksum verification, same install. CI uses it to prove this exact path
# against the archive built from a pull request's own commit; it needs --version.
#
# Covers Linux (x86_64, arm64), macOS (arm64), and Windows x86_64 under a POSIX shell
# (Git Bash / MSYS / WSL). For native Windows PowerShell or unpublished targets,
# use `cargo install gh-secrets --locked`.
#
# Like the tool it installs, this script never weakens silently: it aborts
# rather than install a binary it cannot checksum-verify.

set -eu

REPO="nickderobertis/github-secrets"
BIN="gh-secrets"
# Overridden to `gh-secrets.exe` on Windows targets by detect_target.
BIN_FILE="$BIN"

say() { printf '%s\n' "$*" >&2; }
err() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
    cat >&2 <<EOF
Install the prebuilt gh-secrets binary.

Usage: install.sh [--version <tag>] [--to <dir>] [--from-dir <dir>]

  --version <tag>     Release tag to install, e.g. v0.1.0 (default: latest).
  --to <dir>          Install directory (default: ~/.local/bin).
  --from-dir <dir>    Read the release archive + .sha256 from <dir> instead of
                      downloading them (requires --version).
  -h, --help          Show this help.

Environment: GH_SECRETS_VERSION, GH_SECRETS_INSTALL_DIR, GH_SECRETS_ARCHIVE_DIR,
GITHUB_TOKEN.
EOF
}

# Map `uname` output to a published Rust target triple, archive extension, and
# (on Windows) the `.exe` binary name. Unsupported pairs abort with guidance.
detect_target() {
    os="$(uname -s)"
    arch="$(uname -m)"

    case "$os" in
        Linux) os_part="unknown-linux-gnu"; ext="tar.gz" ;;
        Darwin) os_part="apple-darwin"; ext="tar.gz" ;;
        MINGW* | MSYS* | CYGWIN* | Windows_NT)
            os_part="pc-windows-msvc"; ext="zip"; BIN_FILE="${BIN}.exe" ;;
        *) err "unsupported operating system: $os" ;;
    esac

    case "$arch" in
        x86_64 | amd64) arch_part="x86_64" ;;
        arm64 | aarch64) arch_part="aarch64" ;;
        *) err "unsupported architecture: $arch" ;;
    esac

    # The release matrix publishes Windows for x86_64 only.
    if [ "$ext" = "zip" ] && [ "$arch_part" != "x86_64" ]; then
        err "no prebuilt Windows binary for $arch; install with 'cargo install $BIN --locked'"
    fi

    # Releases target Apple Silicon macOS only (see release.yml).
    if [ "$os_part" = "apple-darwin" ] && [ "$arch_part" != "aarch64" ]; then
        err "Intel macOS is no longer supported: releases ship for Apple Silicon (arm64) only; build from source with 'cargo install $BIN --locked'"
    fi

    TARGET="${arch_part}-${os_part}"
    EXT="$ext"
}

# Fetch a URL to stdout. Used only for the GitHub API call, so it carries the
# optional token; release-asset downloads stay tokenless to avoid sending an
# Authorization header to the redirected (signed) asset URL.
api_get() {
    _url="$1"
    if [ "$DL" = "curl" ]; then
        if [ -n "${GITHUB_TOKEN:-}" ]; then
            curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" "$_url"
        else
            curl -fsSL "$_url"
        fi
    else
        if [ -n "${GITHUB_TOKEN:-}" ]; then
            wget --header="Authorization: Bearer $GITHUB_TOKEN" -qO- "$_url"
        else
            wget -qO- "$_url"
        fi
    fi
}

# Download a release asset (follows redirects) to a file.
download() {
    _url="$1"
    _out="$2"
    if [ "$DL" = "curl" ]; then
        curl -fsSL -o "$_out" "$_url"
    else
        wget -qO "$_out" "$_url"
    fi
}

# Fetch a release asset by name: from the local --from-dir when set, else from
# the GitHub release.
fetch_asset() {
    _name="$1"
    _out="$2"
    if [ -n "$archive_dir" ]; then
        [ -f "${archive_dir}/${_name}" ] \
            || err "${_name} not found in ${archive_dir}; package it with release.yml's naming (see the install job in .github/workflows/ci.yml) or pass the --version it was packaged as"
        cp "${archive_dir}/${_name}" "$_out" \
            || err "could not copy ${archive_dir}/${_name}; check that it is readable and the temp dir has space"
    else
        download "${base_url}/${_name}" "$_out" \
            || err "download failed: ${base_url}/${_name}; check that ${version} is published at https://github.com/$REPO/releases (or install with 'cargo install $BIN --locked')"
    fi
}

# Resolve the latest release tag by reading "tag_name" from the GitHub API.
latest_tag() {
    _body="$(api_get "https://api.github.com/repos/$REPO/releases/latest")" \
        || err "could not query the latest release (set GITHUB_TOKEN if rate-limited)"
    _tag="$(printf '%s\n' "$_body" \
        | grep -m1 '"tag_name"' \
        | sed -E 's/.*"tag_name":[[:space:]]*"([^"]+)".*/\1/')"
    [ -n "$_tag" ] || err "could not parse the latest release tag from the GitHub API"
    printf '%s\n' "$_tag"
}

# Print the SHA-256 of a file using whichever tool is available. Aborts when
# none is found rather than skip verification.
sha256_of() {
    _f="$1"
    if have sha256sum; then
        sha256sum "$_f" | awk '{print $1}'
    elif have shasum; then
        shasum -a 256 "$_f" | awk '{print $1}'
    elif have openssl; then
        openssl dgst -sha256 "$_f" | awk '{print $NF}'
    else
        err "no SHA-256 tool (need sha256sum, shasum, or openssl); refusing to install unverified"
    fi
}

extract() {
    _archive="$1"
    _dest="$2"
    case "$_archive" in
        *.tar.gz) tar -xzf "$_archive" -C "$_dest" ;;
        *.zip)
            # Git Bash has no unzip, and its own GNU tar cannot read a zip; the
            # bsdtar Windows ships can, so name it by its full path.
            _wintar="${SYSTEMROOT:-C:/Windows}/System32/tar.exe"
            if have unzip; then
                unzip -q "$_archive" -d "$_dest"
            elif [ -x "$_wintar" ]; then
                # Relative, because a native .exe cannot resolve a POSIX path; main
                # puts the archive in the parent of $_dest.
                (cd "$_dest" && "$_wintar" -xf "../${_archive##*/}") \
                    || err "$_wintar could not extract ${_archive##*/}; install 'unzip' and re-run (or use 'cargo install $BIN --locked')"
            else
                err "need 'unzip' to extract ${_archive##*/} ($_wintar, which Windows 10 1803+ ships, was not found); install 'unzip' and re-run (or use 'cargo install $BIN --locked')"
            fi ;;
        *) err "unknown archive type: $_archive" ;;
    esac
}

main() {
    version="${GH_SECRETS_VERSION:-}"
    bindir="${GH_SECRETS_INSTALL_DIR:-}"
    archive_dir="${GH_SECRETS_ARCHIVE_DIR:-}"

    while [ $# -gt 0 ]; do
        case "$1" in
            --version) version="${2:?--version needs a value}"; shift 2 ;;
            --version=*) version="${1#*=}"; shift ;;
            --to | --bin-dir) bindir="${2:?--to needs a value}"; shift 2 ;;
            --to=* | --bin-dir=*) bindir="${1#*=}"; shift ;;
            --from-dir)
                [ $# -ge 2 ] && [ -n "$2" ] || err "--from-dir needs the directory holding the packaged archive (see --help)"
                archive_dir="$2"; shift 2 ;;
            --from-dir=*)
                archive_dir="${1#*=}"
                [ -n "$archive_dir" ] || err "--from-dir needs the directory holding the packaged archive (see --help)"
                shift ;;
            -h | --help) usage; exit 0 ;;
            *) err "unknown option: $1 (try --help)" ;;
        esac
    done

    [ -n "$bindir" ] || bindir="${HOME}/.local/bin"

    if [ -n "$archive_dir" ]; then
        [ -n "$version" ] || err "--from-dir needs --version (there is no release to resolve 'latest' from)"
        [ -d "$archive_dir" ] || err "--from-dir: no such directory: $archive_dir (pass the directory holding the packaged archive and its .sha256)"
    elif have curl; then
        DL="curl"
    elif have wget; then
        DL="wget"
    else
        err "need curl or wget to download"
    fi

    detect_target

    if [ -z "$version" ]; then
        say "resolving latest release..."
        version="$(latest_tag)"
    fi

    # Supplied or resolved, the tag becomes part of asset paths and URLs.
    case "$version" in
        */* | *..*) err "invalid version '$version': expected a release tag like v1.2.3" ;;
    esac
    printf '%s' "$version" | grep -Eq '^[A-Za-z0-9._+-]+$' \
        || err "invalid version '$version': expected a release tag like v1.2.3"

    archive="${BIN}-${version}-${TARGET}.${EXT}"
    # The release workflow names the checksum asset by appending `.sha256` to
    # the full archive name, e.g. gh-secrets-v0.1.0-<target>.tar.gz.sha256.
    sumfile="${archive}.sha256"
    base_url="https://github.com/$REPO/releases/download/${version}"

    tmp="$(mktemp -d 2>/dev/null || mktemp -d -t gh-secrets)" \
        || err "could not create a temporary directory"
    trap 'rm -rf "$tmp"' EXIT INT TERM

    [ -n "$archive_dir" ] || say "downloading ${archive} (${version})..."
    fetch_asset "$archive" "${tmp}/${archive}"
    fetch_asset "$sumfile" "${tmp}/${sumfile}"

    [ -n "$archive_dir" ] || say "verifying checksum..."
    expected="$(awk '{print $1}' "${tmp}/${sumfile}")"
    actual="$(sha256_of "${tmp}/${archive}")"
    [ -n "$expected" ] || err "empty checksum file for ${archive}"
    [ "$expected" = "$actual" ] \
        || err "checksum mismatch for ${archive} (expected ${expected}, got ${actual})"

    mkdir -p "${tmp}/unpack"
    extract "${tmp}/${archive}" "${tmp}/unpack"

    src="${tmp}/unpack/${BIN_FILE}"
    if [ ! -f "$src" ]; then
        # The release workflow packs the binary under a leading directory
        # (gh-secrets-<version>-<target>/), so search for it when it is not at
        # the archive root.
        src="$(find "${tmp}/unpack" -type f -name "$BIN_FILE" -print 2>/dev/null | head -n1)"
        [ -n "$src" ] && [ -f "$src" ] || err "binary '$BIN_FILE' not found in ${archive}"
    fi

    mkdir -p "$bindir" || err "could not create install directory: $bindir"
    dest="${bindir}/${BIN_FILE}"
    if have install; then
        install -m 0755 "$src" "$dest" || err "could not install to $dest"
    else
        cp "$src" "$dest" && chmod 0755 "$dest" || err "could not install to $dest"
    fi

    say "installed ${BIN} ${version} to ${dest}"

    case ":${PATH}:" in
        *":${bindir}:"*) ;;
        *)
            say ""
            say "NOTE: ${bindir} is not on your PATH. Add it to your shell profile:"
            say "  export PATH=\"${bindir}:\$PATH\""
            ;;
    esac
}

main "$@"

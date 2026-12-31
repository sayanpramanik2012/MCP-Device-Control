#!/bin/sh
set -eu

NO_SYSTEMD=0
CLI_DEVICE_ID=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-systemd) NO_SYSTEMD=1; shift ;;
    --device-id) CLI_DEVICE_ID="${2:-}"; shift 2 ;;
    --device-id=*) CLI_DEVICE_ID="${1#*=}"; shift ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; exit 1 ;;
  esac
done

OS="$(uname -s)"
ARCH_RAW="$(uname -m)"
if [ "$OS" != "Linux" ]; then
  printf 'Unsupported OS: %s (Linux ARM64 and Linux x64 only).\n' "$OS" >&2
  exit 1
fi

case "$ARCH_RAW" in
  aarch64|arm64) PLATFORM="linux-arm64" ;;
  x86_64|amd64)  PLATFORM="linux-x64" ;;
  *)
    printf 'Unsupported architecture: %s (Linux ARM64 and Linux x64 only).\n' "$ARCH_RAW" >&2
    exit 1
    ;;
esac

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    if ! command -v sudo >/dev/null 2>&1; then
      printf 'Missing prerequisite: sudo (or run as root).\n' >&2
      exit 1
    fi
    if [ -r /dev/tty ]; then
      sudo "$@" </dev/tty
    else
      sudo "$@"
    fi
  fi
}

has_libatomic() {
  if command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libatomic\.so\.1'; then
    return 0
  fi
  for p in /usr/lib/*/libatomic.so.1 /usr/lib64/libatomic.so.1 /lib/*/libatomic.so.1 /lib64/libatomic.so.1; do
    [ -e "$p" ] && return 0
  done
  return 1
}

NEED_CURL=0; command -v curl >/dev/null 2>&1 || NEED_CURL=1
NEED_PY=0; command -v python3 >/dev/null 2>&1 || NEED_PY=1
NEED_TAR=0; command -v tar >/dev/null 2>&1 || NEED_TAR=1
NEED_SHA=0; command -v sha256sum >/dev/null 2>&1 || NEED_SHA=1
NEED_ATOMIC=0; has_libatomic || NEED_ATOMIC=1

if [ "$NEED_CURL" -eq 1 ] || [ "$NEED_PY" -eq 1 ] || [ "$NEED_TAR" -eq 1 ] || [ "$NEED_SHA" -eq 1 ] || [ "$NEED_ATOMIC" -eq 1 ]; then
  PKGS=""
  if command -v apt-get >/dev/null 2>&1; then
    [ "$NEED_CURL" -eq 1 ] && PKGS="$PKGS curl"
    [ "$NEED_PY" -eq 1 ] && PKGS="$PKGS python3"
    [ "$NEED_TAR" -eq 1 ] && PKGS="$PKGS tar"
    [ "$NEED_SHA" -eq 1 ] && PKGS="$PKGS coreutils"
    [ "$NEED_ATOMIC" -eq 1 ] && PKGS="$PKGS libatomic1"
    printf 'Installing missing prerequisites:%s...\n' "$PKGS"
    run_root env DEBIAN_FRONTEND=noninteractive apt-get update -qq
    # shellcheck disable=SC2086
    run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $PKGS
  elif command -v dnf >/dev/null 2>&1; then
    [ "$NEED_CURL" -eq 1 ] && PKGS="$PKGS curl"
    [ "$NEED_PY" -eq 1 ] && PKGS="$PKGS python3"
    [ "$NEED_TAR" -eq 1 ] && PKGS="$PKGS tar"
    [ "$NEED_SHA" -eq 1 ] && PKGS="$PKGS coreutils"
    [ "$NEED_ATOMIC" -eq 1 ] && PKGS="$PKGS libatomic"
    printf 'Installing missing prerequisites:%s...\n' "$PKGS"
    # shellcheck disable=SC2086
    run_root dnf install -y -q $PKGS
  elif command -v yum >/dev/null 2>&1; then
    [ "$NEED_CURL" -eq 1 ] && PKGS="$PKGS curl"
    [ "$NEED_PY" -eq 1 ] && PKGS="$PKGS python3"
    [ "$NEED_TAR" -eq 1 ] && PKGS="$PKGS tar"
    [ "$NEED_SHA" -eq 1 ] && PKGS="$PKGS coreutils"
    [ "$NEED_ATOMIC" -eq 1 ] && PKGS="$PKGS libatomic"
    printf 'Installing missing prerequisites:%s...\n' "$PKGS"
    # shellcheck disable=SC2086
    run_root yum install -y -q $PKGS
  elif command -v apk >/dev/null 2>&1; then
    [ "$NEED_CURL" -eq 1 ] && PKGS="$PKGS curl"
    [ "$NEED_PY" -eq 1 ] && PKGS="$PKGS python3"
    [ "$NEED_TAR" -eq 1 ] && PKGS="$PKGS tar"
    [ "$NEED_SHA" -eq 1 ] && PKGS="$PKGS coreutils"
    [ "$NEED_ATOMIC" -eq 1 ] && PKGS="$PKGS libatomic"
    printf 'Installing missing prerequisites:%s...\n' "$PKGS"
    # shellcheck disable=SC2086
    run_root apk add --no-cache $PKGS
  elif command -v pacman >/dev/null 2>&1; then
    [ "$NEED_CURL" -eq 1 ] && PKGS="$PKGS curl"
    [ "$NEED_PY" -eq 1 ] && PKGS="$PKGS python"
    [ "$NEED_TAR" -eq 1 ] && PKGS="$PKGS tar"
    [ "$NEED_SHA" -eq 1 ] && PKGS="$PKGS coreutils"
    [ "$NEED_ATOMIC" -eq 1 ] && PKGS="$PKGS gcc-libs"
    printf 'Installing missing prerequisites:%s...\n' "$PKGS"
    # shellcheck disable=SC2086
    run_root pacman -Sy --noconfirm $PKGS
  else
    printf 'Missing prerequisites and no supported package manager (apt-get/dnf/yum/apk/pacman) found.\n' >&2
    exit 1
  fi
fi

for cmd in curl python3 tar sha256sum; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    printf 'Prerequisite still missing after install: %s\n' "$cmd" >&2
    exit 1
  fi
done
if ! has_libatomic; then
  printf 'Prerequisite still missing after install: libatomic.so.1\n' >&2
  exit 1
fi

VERSION="0.2.0-completion.2"
BASE_URL="${MCP_DC_BASE_URL:-https://devices.example.com/admin/releases/${VERSION}}"
ARCHIVE="desktopcontrol-${VERSION}-${PLATFORM}.tar.gz"
TMPDIR_WORK="$(mktemp -d /tmp/desktopcontrol-install.XXXXXX)"
cleanup() { rm -rf "$TMPDIR_WORK"; }
trap cleanup EXIT INT TERM

printf 'MCP Device Controller %s (%s)\n' "$VERSION" "$PLATFORM"
printf 'Downloading verified release archive...\n'
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMPDIR_WORK}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/${ARCHIVE}.sha256" -o "${TMPDIR_WORK}/${ARCHIVE}.sha256"

(cd "$TMPDIR_WORK" && sha256sum -c "${ARCHIVE}.sha256")
EXPECTED_SHA="$(awk '{print $1}' "${TMPDIR_WORK}/${ARCHIVE}.sha256")"
tar -xzf "${TMPDIR_WORK}/${ARCHIVE}" -C "$TMPDIR_WORK" install-linux.py

DEFAULT_ID="$(hostname -s 2>/dev/null || hostname || printf 'linux-host')"
DEFAULT_ID="$(printf '%s' "$DEFAULT_ID" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9._-]/-/g; s/^[^a-z0-9]*//; s/^-*//; s/-*$//' | cut -c1-48)"
[ -n "$DEFAULT_ID" ] || DEFAULT_ID="linux-host"

if [ -n "$CLI_DEVICE_ID" ]; then
  DEVICE_ID="$(printf '%s' "$CLI_DEVICE_ID" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9._-]/-/g; s/^[^a-z0-9]*//; s/^-*//; s/-*$//' | cut -c1-62)"
else
  DEVICE_ID="$DEFAULT_ID"
  if [ -r /dev/tty ]; then
    printf 'Device ID [%s]: ' "$DEFAULT_ID" >/dev/tty
    if IFS= read -r INPUT_ID </dev/tty && [ -n "$INPUT_ID" ]; then
      CLEAN_ID="$(printf '%s' "$INPUT_ID" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9._-]/-/g; s/^[^a-z0-9]*//; s/^-*//; s/-*$//' | cut -c1-62)"
      if [ -n "$CLEAN_ID" ]; then
        DEVICE_ID="$CLEAN_ID"
      fi
    fi
  fi
fi

EXTRA_FLAGS=""
if [ "$NO_SYSTEMD" -eq 1 ] || [ ! -d /run/systemd/system ]; then
  EXTRA_FLAGS="--no-systemd"
  printf 'Using --no-systemd mode (chroot/watchdog launcher)...\n'
fi

printf 'Installing and enrolling device "%s"...\n' "$DEVICE_ID"
# shellcheck disable=SC2086
run_root python3 "${TMPDIR_WORK}/install-linux.py" \
  --archive "${TMPDIR_WORK}/${ARCHIVE}" \
  --sha256 "$EXPECTED_SHA" \
  --device-id "$DEVICE_ID" \
  --enroll $EXTRA_FLAGS

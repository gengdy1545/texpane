#!/bin/sh
# TeXPane managed remote launcher (POSIX sh).
#
# Invocation over SSH (positional arguments only; user data is never eval'd):
#   sh -c '<launcher source>' texpane-remote \
#     <workspace> <payload-sha256> <payload-length> [node-path] [startup-timeout-seconds]
#
# The server runs in workspace mode; Orca owns workspace selection and TeXPane follows it.
#
# stdin:
#   17 bytes: 16 lowercase hex payload byte length + LF
#   65 bytes: 64 lowercase hex payload SHA-256 + LF
#   <payload-length> raw payload bytes (standalone server bundle)
#   then held open by the SSH client; EOF requests shutdown.
#
# stdout:
#   exactly one line: standalone server --json startup JSON. Private; contains the token.
# stderr:
#   "texpane-remote: error: <code>: <message>" without token or launch URL.
#
# Exit status: 0 clean EOF shutdown; 2 invalid args/header/project; 3 payload/runtime;
#              4 Node missing; 5 startup failure/timeout; 6 server exited;
#              7 signal-triggered shutdown; 8 Node too old; 9 Node verification failed.

set -u
umask 077
LC_ALL=C
export LC_ALL

# Preserve the launcher input on fd 3. POSIX assigns /dev/null to stdin of asynchronous lists
# before explicit redirections, so the watcher must attach to fd 3 explicitly. Main-shell helpers
# get /dev/null on fd 0; the server child and watchdog close fd 3.
exec 3<&0
exec 0</dev/null
unset NODE_OPTIONS NODE_PATH 2>/dev/null || true

PROG=texpane-remote
CLEANED=0
RUNTIME_BASE=
RUNTIME=
SERVER_PID=
WATCHER_PID=
WATCHDOG_PID=

cleanup() {
  if [ "${CLEANED:-0}" = 1 ]; then
    return 0
  fi
  CLEANED=1
  trap '' HUP INT TERM
  trap - 0
  if [ -n "${WATCHDOG_PID:-}" ]; then
    kill -KILL "$WATCHDOG_PID" 2>/dev/null || true
    wait "$WATCHDOG_PID" 2>/dev/null || true
    WATCHDOG_PID=
  fi
  if [ -n "${WATCHER_PID:-}" ]; then
    kill -KILL "$WATCHER_PID" 2>/dev/null || true
    wait "$WATCHER_PID" 2>/dev/null || true
    WATCHER_PID=
  fi
  if [ -n "${SERVER_PID:-}" ]; then
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill -TERM "$SERVER_PID" 2>/dev/null || true
      cleanup_tries=0
      while kill -0 "$SERVER_PID" 2>/dev/null && [ "$cleanup_tries" -lt 30 ]; do
        cleanup_tries=$((cleanup_tries + 1))
        sleep 0.1 2>/dev/null || sleep 1
      done
      if kill -0 "$SERVER_PID" 2>/dev/null; then
        kill -KILL "$SERVER_PID" 2>/dev/null || true
      fi
    fi
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=
  fi
  if [ -n "${RUNTIME:-}" ] && [ -n "${RUNTIME_BASE:-}" ]; then
    case "$RUNTIME" in
      "$RUNTIME_BASE"/texpane-remote.*)
        if [ -L "$RUNTIME" ]; then
          rm -f -- "$RUNTIME" 2>/dev/null || true
        elif [ -d "$RUNTIME" ]; then
          rm -rf -- "$RUNTIME" 2>/dev/null || true
        fi
        ;;
    esac
  fi
  RUNTIME=
  return 0
}

trap 'cleanup' 0
trap 'cleanup; exit 7' HUP INT TERM

die() {
  die_code=$1
  die_status=$2
  shift 2
  printf '%s: error: %s: %s\n' "$PROG" "$die_code" "$*" >&2
  exit "$die_status"
}

choose_runtime_base() {
  base=
  if [ -n "${XDG_RUNTIME_DIR:-}" ] && [ -d "$XDG_RUNTIME_DIR" ] && [ -w "$XDG_RUNTIME_DIR" ]; then
    base=$XDG_RUNTIME_DIR
  elif [ -n "${TMPDIR:-}" ] && [ -d "$TMPDIR" ] && [ -w "$TMPDIR" ]; then
    base=$TMPDIR
  else
    base=/tmp
  fi
  case "$base" in
    /*) ;;
    *) base=/tmp ;;
  esac
  while [ "$base" != "/" ] && [ "${base%/}" != "$base" ]; do
    base=${base%/}
  done
  printf '%s' "$base"
}

read_exact() {
  read_want=$1
  read_out=$2
  if [ -e "$read_out" ] || [ -L "$read_out" ]; then
    return 1
  fi
  : > "$read_out" 2>/dev/null || return 1
  read_got=0
  while [ "$read_got" -lt "$read_want" ]; do
    read_remain=$((read_want - read_got))
    read_chunk=$read_remain
    if [ "$read_chunk" -gt 65536 ]; then
      read_chunk=65536
    fi
    if ! dd bs="$read_chunk" count=1 <&3 2>/dev/null >> "$read_out"; then
      return 1
    fi
    read_size=$(wc -c < "$read_out" 2>/dev/null) || return 1
    read_size=$((read_size + 0))
    if [ "$read_size" -le "$read_got" ]; then
      return 1
    fi
    read_got=$read_size
  done
  return 0
}

sha256_of() {
  sha_file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha_out=$(sha256sum "$sha_file" 2>/dev/null) || return 1
    printf '%s' "${sha_out%% *}"
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    sha_out=$(shasum -a 256 "$sha_file" 2>/dev/null) || return 1
    printf '%s' "${sha_out%% *}"
    return 0
  fi
  if command -v openssl >/dev/null 2>&1; then
    sha_out=$(openssl dgst -sha256 "$sha_file" 2>/dev/null) || return 1
    printf '%s' "${sha_out##* }"
    return 0
  fi
  return 1
}

node_major() {
  nm_bin=$1
  nm_out=$("$nm_bin" --version < /dev/null 3<&- 2>/dev/null) || return 1
  case "$nm_out" in
    v*) nm_rest=${nm_out#v} ;;
    *) return 1 ;;
  esac
  nm_major=${nm_rest%%.*}
  case "$nm_major" in
    '' | *[!0-9]*) return 1 ;;
  esac
  printf '%s' "$nm_major"
  return 0
}

stat_meta() {
  sm_path=$1
  if sm_line=$(stat -c '%F|%a|%u|%s|%h' "$sm_path" 2>/dev/null); then
    printf '%s' "$sm_line"
    return 0
  fi
  if sm_line=$(stat -f '%HT|%Lp|%u|%z|%l' "$sm_path" 2>/dev/null); then
    printf '%s' "$sm_line"
    return 0
  fi
  return 1
}

# Read-only fallback to the already-provisioned Orca-managed Node runtime. Returns 0 when the
# exact pinned path exists and is verified, 1 when it is absent or unsupported on this host, and
# 2 when a candidate exists but fails symlink, ownership, permission, size or SHA-256 checks.
# A foreign-owned regular executable is copied to a private session file under the TeXPane
# runtime, and the copy is verified by size and SHA-256 before being made executable. No
# candidate is ever executed before all checks pass.
verify_orca_node() {
  orca_node_candidate=
  von_os=$(uname -s 2>/dev/null) || return 1
  [ "$von_os" = "Linux" ] || return 1
  von_arch=$(uname -m 2>/dev/null) || return 1
  case "$von_arch" in
    x86_64 | amd64)
      von_sha=a7ec1b37e6ff9d187e4198c5b6df9a4eb1c74dd31804fb3bac55cc4ceca1ac01
      von_size=126891984
      ;;
    aarch64 | arm64)
      von_sha=8f9c2a55879e9705cb285b6cdd649d95df642c6720f052cb30f300d2677da99f
      von_size=123446736
      ;;
    *) return 1 ;;
  esac
  [ -n "${HOME:-}" ] || return 1
  case "$HOME" in
    /*) ;;
    *) return 1 ;;
  esac
  von_uid=$(id -u 2>/dev/null) || return 2
  case "$von_uid" in
    '' | *[!0-9]*) return 2 ;;
  esac
  von_dir="$HOME/.orca-remote/runtimes/node-$von_sha"
  von_candidate="$von_dir/bin/node"
  von_index=0
  von_dir_write_mask=$((0022))
  for von_part in "$HOME" "$HOME/.orca-remote" "$HOME/.orca-remote/runtimes" "$von_dir" "$von_dir/bin" "$von_candidate"; do
    if [ ! -e "$von_part" ] && [ ! -L "$von_part" ]; then
      return 1
    fi
    if [ -L "$von_part" ]; then
      return 2
    fi
    von_meta=$(stat_meta "$von_part") || return 2
    von_type=${von_meta%%|*}
    von_rest=${von_meta#*|}
    von_mode=${von_rest%%|*}
    von_rest=${von_rest#*|}
    von_owner=${von_rest%%|*}
    von_rest=${von_rest#*|}
    von_bytes=${von_rest%%|*}
    von_links=${von_rest#*|}
    case "$von_mode" in
      '' | *[!0-7]*) return 2 ;;
    esac
    case "$von_owner" in
      '' | *[!0-9]*) return 2 ;;
    esac
    case "$von_bytes" in
      '' | *[!0-9]*) return 2 ;;
    esac
    case "$von_links" in
      '' | *[!0-9]*) return 2 ;;
    esac
    von_mode_num=$((0$von_mode))
    if [ "$von_index" -lt 5 ]; then
      case "$von_type" in
        directory | Directory) ;;
        *) return 2 ;;
      esac
      if [ "$von_owner" -ne "$von_uid" ] || [ $((von_mode_num & von_dir_write_mask)) -ne 0 ]; then
        return 2
      fi
      # Orca can create 0775 directories under its private 0700 root. Only
      # the owner can traverse that root. Keep rejecting world-writable paths.
      if [ "$von_part" = "$HOME/.orca-remote" ] && [ "$von_mode_num" -eq $((0700)) ]; then
        von_dir_write_mask=$((0002))
      fi
    else
      case "$von_type" in
        "regular file" | "Regular File") ;;
        *) return 2 ;;
      esac
      if [ "$von_links" -ne 1 ] || [ $((von_mode_num & 0022)) -ne 0 ]; then
        return 2
      fi
      if [ $((von_mode_num & 0100)) -eq 0 ]; then
        return 2
      fi
      if [ "$von_bytes" -ne "$von_size" ]; then
        return 2
      fi
      von_leaf_owner=$von_owner
    fi
    von_index=$((von_index + 1))
  done
  von_actual=$(sha256_of "$von_candidate") || return 2
  if [ "$von_actual" != "$von_sha" ]; then
    return 2
  fi
  if [ "$von_leaf_owner" -eq "$von_uid" ]; then
    orca_node_candidate=$von_candidate
    return 0
  fi
  von_copy="$RUNTIME/orca-node"
  if [ -e "$von_copy" ] || [ -L "$von_copy" ]; then
    return 2
  fi
  von_blocks=$(((von_size + 65535) / 65536))
  if ! dd if="$von_candidate" of="$von_copy" bs=65536 count="$von_blocks" < /dev/null 3<&- 2>/dev/null; then
    return 2
  fi
  if [ -L "$von_copy" ] || [ ! -f "$von_copy" ]; then
    return 2
  fi
  von_copy_bytes=$(wc -c < "$von_copy" 2>/dev/null) || return 2
  von_copy_bytes=$((von_copy_bytes + 0))
  if [ "$von_copy_bytes" -ne "$von_size" ]; then
    return 2
  fi
  von_copy_sha=$(sha256_of "$von_copy") || return 2
  if [ "$von_copy_sha" != "$von_sha" ]; then
    return 2
  fi
  chmod 500 "$von_copy" 2>/dev/null || return 2
  orca_node_candidate=$von_copy
  return 0
}

if [ "$#" -lt 4 ] || [ "$#" -gt 5 ]; then
  die invalid_args 2 "Expected 4 or 5 arguments: project payload-sha256 payload-length [node-path] [startup-timeout-seconds]."
fi

project=$1
expected_sha=$2
payload_len=$3
node_arg=${4:-}
timeout_arg=${5:-15}

case "$project" in
  '') die invalid_project 2 "Project path is empty." ;;
  /*) ;;
  *) die invalid_project 2 "Project path must be absolute." ;;
esac
case "$project" in
  *"
"* | *"$(printf '\r')"*)
    die invalid_project 2 "Project path must not contain newline or carriage return characters."
    ;;
esac
if [ ! -d "$project" ]; then
  die invalid_project 2 "Project directory does not exist or is not a directory."
fi

case "$expected_sha" in
  '' | *[!0-9a-f]*) die invalid_args 2 "Payload SHA-256 must be 64 lowercase hex characters." ;;
esac
if [ "${#expected_sha}" -ne 64 ]; then
  die invalid_args 2 "Payload SHA-256 must be 64 lowercase hex characters."
fi

case "$payload_len" in
  '' | *[!0-9]*) die invalid_args 2 "Payload length must be a positive decimal integer." ;;
  0*) die invalid_args 2 "Payload length must be a positive decimal integer without leading zeros." ;;
esac
if [ "$payload_len" -le 0 ] 2>/dev/null || [ "$payload_len" -gt 33554432 ] 2>/dev/null; then
  die invalid_args 2 "Payload length is out of range."
fi

if [ -n "$node_arg" ]; then
  case "$node_arg" in
    /*) ;;
    *) die invalid_args 2 "Node path must be absolute." ;;
  esac
  case "$node_arg" in
    *"
"* | *"$(printf '\r')"*)
      die invalid_args 2 "Node path must not contain newline or carriage return characters."
      ;;
  esac
fi

case "$timeout_arg" in
  '' | *[!0-9]*) die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds." ;;
  0*) die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds." ;;
esac
if [ "$timeout_arg" -lt 1 ] 2>/dev/null || [ "$timeout_arg" -gt 120 ] 2>/dev/null; then
  die invalid_args 2 "Startup timeout must be an integer from 1 to 120 seconds."
fi

if ! command -v mktemp >/dev/null 2>&1; then
  die runtime_setup 3 "mktemp is required to create a private runtime directory."
fi
RUNTIME_BASE=$(choose_runtime_base)
RUNTIME=$(mktemp -d "$RUNTIME_BASE/texpane-remote.XXXXXXXX" 2>/dev/null) || {
  die runtime_setup 3 "Could not create a private runtime directory."
}
case "$RUNTIME" in
  "$RUNTIME_BASE"/texpane-remote.*) ;;
  *) die runtime_setup 3 "Unexpected runtime directory path." ;;
esac
if [ -L "$RUNTIME" ] || [ ! -d "$RUNTIME" ]; then
  die runtime_setup 3 "Runtime directory is not a private directory."
fi
chmod 700 "$RUNTIME" 2>/dev/null || die runtime_setup 3 "Could not restrict runtime directory permissions."

hdr_len_file="$RUNTIME/header.len"
hdr_sha_file="$RUNTIME/header.sha"
if ! read_exact 17 "$hdr_len_file"; then
  die payload_incomplete 3 "stdin ended before the payload header was received."
fi
if ! read_exact 65 "$hdr_sha_file"; then
  die payload_incomplete 3 "stdin ended before the payload header was received."
fi
hdr_len=$(cat "$hdr_len_file" 2>/dev/null) || die runtime_setup 3 "Could not read the payload header."
hdr_sha=$(cat "$hdr_sha_file" 2>/dev/null) || die runtime_setup 3 "Could not read the payload header."
case "$hdr_len" in
  '' | *[!0-9a-f]*) die invalid_header 2 "Payload length header is invalid." ;;
esac
if [ "${#hdr_len}" -ne 16 ]; then
  die invalid_header 2 "Payload length header is invalid."
fi
case "$hdr_sha" in
  '' | *[!0-9a-f]*) die invalid_header 2 "Payload hash header is invalid." ;;
esac
if [ "${#hdr_sha}" -ne 64 ]; then
  die invalid_header 2 "Payload hash header is invalid."
fi
len_hex=$(printf '%016x' "$payload_len") || die invalid_header 2 "Could not format the payload length."
if [ "$hdr_len" != "$len_hex" ]; then
  die invalid_header 2 "Payload length header does not match the launch argument."
fi
if [ "$hdr_sha" != "$expected_sha" ]; then
  die invalid_header 2 "Payload hash header does not match the launch argument."
fi

payload_file="$RUNTIME/texpane-server.mjs"
if ! read_exact "$payload_len" "$payload_file"; then
  die payload_incomplete 3 "stdin ended before the complete server payload was received."
fi
if [ -L "$payload_file" ] || [ ! -f "$payload_file" ]; then
  die runtime_setup 3 "Payload path is not a regular file."
fi

actual_sha=$(sha256_of "$payload_file") || {
  die payload_hash_mismatch 3 "No SHA-256 tool (sha256sum, shasum or openssl) is available to verify the payload."
}
case "$actual_sha" in
  '' | *[!0-9a-f]*) die payload_hash_mismatch 3 "Could not compute the payload SHA-256." ;;
esac
if [ "${#actual_sha}" -ne 64 ]; then
  die payload_hash_mismatch 3 "Could not compute the payload SHA-256."
fi
if [ "$actual_sha" != "$expected_sha" ]; then
  die payload_hash_mismatch 3 "Payload SHA-256 does not match the expected verified server payload."
fi
chmod 400 "$payload_file" 2>/dev/null || die runtime_setup 3 "Could not restrict payload permissions."

state_dir="$RUNTIME/state"
mkdir -m 700 "$state_dir" 2>/dev/null || die runtime_setup 3 "Could not create the private state directory."
if [ -L "$state_dir" ] || [ ! -d "$state_dir" ]; then
  die runtime_setup 3 "State directory is not a private directory."
fi
chmod 700 "$state_dir" 2>/dev/null || die runtime_setup 3 "Could not restrict state directory permissions."

# Probe only conventional locations owned by the login user. Never source
# shell profiles or follow symlinks outside the verified directory chain.
safe_user_path() {
  sup_path=$1
  while :; do
    [ ! -L "$sup_path" ] || return 1
    sup_meta=$(stat_meta "$sup_path") || return 1
    sup_rest=${sup_meta#*|}
    sup_mode=${sup_rest%%|*}
    sup_rest=${sup_rest#*|}
    [ "${sup_rest%%|*}" = "$user_uid" ] || return 1
    case "$sup_mode" in
      '' | *[!0-7]*) return 1 ;;
    esac
    [ $((0$sup_mode & 0022)) -eq 0 ] || return 1
    if [ "$sup_path" = "$HOME" ]; then return 0; fi
    case "$sup_path" in
      "$HOME"/*) sup_path=${sup_path%/*} ;;
      *) return 1 ;;
    esac
  done
}

# Print only numeric version components for sorting. Limit the number of
# installations that will be executed, even if many NVM versions are present.
nvm_versions() {
  for nv_dir in "$HOME"/.nvm/versions/node/v[0-9]*; do
    nv=${nv_dir##*/v}
    case "$nv" in
      *[!0-9.]* | *..* | *.*.*.* | *.) continue ;;
      *.*.*) printf '%s\n' "$nv" ;;
    esac
  done
}

try_user_node() {
  [ -e "$1" ] || [ -L "$1" ] || return 1
  if [ ! -f "$1" ] || [ ! -x "$1" ] || ! safe_user_path "$1"; then
    invalid_node=1
    return 1
  fi
  try_node "$1"
}

find_user_node() {
  case "${HOME:-}" in
    /*) ;;
    *) return 1 ;;
  esac
  user_uid=$(id -u 2>/dev/null) || return 1
  for user_node in "$HOME/.local/bin/node" "$HOME/.local/node24/bin/node" "$HOME/.local/node22/bin/node"; do
    try_user_node "$user_node" && return 0
  done
  nvm_root="$HOME/.nvm/versions/node"
  [ -d "$nvm_root" ] || return 1
  if ! safe_user_path "$nvm_root"; then
    invalid_node=1
    return 1
  fi
  nvm_count=0
  for nvm_version in $(nvm_versions | sort -t. -k1,1nr -k2,2nr -k3,3nr); do
    nvm_count=$((nvm_count + 1))
    [ "$nvm_count" -le 8 ] || break
    try_user_node "$nvm_root/v$nvm_version/bin/node" && return 0
  done
  return 1
}

try_node() {
  candidate_major=$(node_major "$1") || {
    invalid_node=1
    return 1
  }
  if [ "$candidate_major" -lt 22 ] 2>/dev/null; then
    old_node=1
    return 1
  fi
  [ "$candidate_major" -ge 22 ] 2>/dev/null || { invalid_node=1; return 1; }
  node_bin=$1
}

node_bin=
old_node=0
invalid_node=0
if [ -n "$node_arg" ]; then
  # An explicit path must never silently select a different runtime.
  if [ -f "$node_arg" ] && [ -x "$node_arg" ]; then
    try_node "$node_arg"
  fi
else
  path_node=$(command -v node 2>/dev/null) || path_node=
  case "$path_node" in
    /*) try_node "$path_node" ;;
  esac
  if [ -z "$node_bin" ]; then
    verify_orca_node
    case $? in
      0) try_node "$orca_node_candidate" || invalid_node=1 ;;
      1) find_user_node ;;
      *) invalid_node=1 ;;
    esac
  fi
fi
if [ -z "$node_bin" ]; then
  if [ "$invalid_node" -eq 1 ]; then
    die node_runtime_invalid 9 "Node.js verification failed. Check the installation and permissions."
  elif [ "$old_node" -eq 1 ]; then
    die node_incompatible 8 "Node.js 22 or newer is required."
  fi
  die node_missing 4 "Node.js 22 or newer was not found. Add it to the SSH session PATH."
fi

if ! command -v mkfifo >/dev/null 2>&1; then
  die runtime_setup 3 "mkfifo is required to capture private startup data."
fi
startup_fifo="$RUNTIME/startup.fifo"
mkfifo -m 600 "$startup_fifo" 2>/dev/null || die runtime_setup 3 "Could not create the private startup channel."
if [ -L "$startup_fifo" ] || [ ! -p "$startup_fifo" ]; then
  die runtime_setup 3 "Startup channel is not a private FIFO."
fi

(
  cd "$RUNTIME" 2>/dev/null || exit 1
  exec "$node_bin" "$payload_file" --project "$project" --workspace --state-dir "$state_dir" --port 0 --json
) < /dev/null > "$startup_fifo" 2>/dev/null 3<&- &
SERVER_PID=$!

timeout_marker="$RUNTIME/startup.timeout"
(
  if sleep 0.2 2>/dev/null; then
    tick=0.2
    ticks_per_sec=5
  else
    tick=1
    ticks_per_sec=1
  fi
  limit=$((timeout_arg * ticks_per_sec))
  elapsed=0
  while [ "$elapsed" -lt "$limit" ]; do
    sleep "$tick" 2>/dev/null || true
    kill -0 "$SERVER_PID" 2>/dev/null || exit 0
    elapsed=$((elapsed + 1))
  done
  : > "$timeout_marker" 2>/dev/null || true
  kill -TERM "$SERVER_PID" 2>/dev/null || true
) < /dev/null 3<&- &
WATCHDOG_PID=$!

startup=
read_ok=0
if IFS= read -r startup < "$startup_fifo"; then
  read_ok=1
fi
kill -KILL "$WATCHDOG_PID" 2>/dev/null || true
wait "$WATCHDOG_PID" 2>/dev/null || true
WATCHDOG_PID=

if [ "$read_ok" -ne 1 ] || [ -z "$startup" ]; then
  if [ -f "$timeout_marker" ]; then
    die startup_timeout 5 "Server did not report startup data within the startup timeout."
  fi
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    die startup_failed 5 "Server did not report startup data."
  fi
  die startup_failed 5 "Server exited before reporting startup data."
fi
case "$startup" in
  '{'*) ;;
  *) die startup_failed 5 "Server returned invalid startup data." ;;
esac
if ! printf '%s\n' "$startup" 2>/dev/null; then
  die runtime_setup 3 "Could not write startup data to stdout."
fi
startup=

eof_marker="$RUNTIME/stdin.eof"
(
  exec 3<&-
  while IFS= read -r _line; do
    :
  done
  : > "$eof_marker" 2>/dev/null || true
  kill -TERM "$SERVER_PID" 2>/dev/null || true
) <&3 &
WATCHER_PID=$!
exec 3<&-

wait "$SERVER_PID"
server_status=$?
SERVER_PID=
if [ -n "${WATCHER_PID:-}" ]; then
  kill -KILL "$WATCHER_PID" 2>/dev/null || true
  wait "$WATCHER_PID" 2>/dev/null || true
  WATCHER_PID=
fi
if [ -f "$eof_marker" ]; then
  exit 0
fi
if [ "$server_status" -eq 0 ]; then
  die server_exited 6 "Server exited before the SSH session stdin closed."
fi
die server_exited 6 "Server exited unexpectedly before the SSH session stdin closed."

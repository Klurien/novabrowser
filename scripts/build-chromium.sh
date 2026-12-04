#!/usr/bin/env bash
#
# Build Chromium itself from source.
#
# This machine cannot run this build (42 GB free / 7 GB RAM). The script checks
# the hardware first and refuses with an explanation instead of filling the disk
# or OOM-killing the linker. Run it on a workstation with >= 100 GB free disk and
# >= 16 GB RAM (32 GB+ recommended).
#
# Usage:
#   CHROMIUM_DIR=$HOME/chromium ./scripts/build-chromium.sh
#   JOBS=8 ./scripts/build-chromium.sh
#
set -euo pipefail

CHROMIUM_DIR="${CHROMIUM_DIR:-$HOME/chromium}"
JOBS="${JOBS:-$(nproc)}"
MIN_DISK_GB=100
MIN_RAM_GB=16

log() { printf '\033[1;35m[chromium]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[chromium] %s\033[0m\n' "$*" >&2; exit 1; }

mkdir -p "$CHROMIUM_DIR"
AVAIL_GB=$(df -Pk "$CHROMIUM_DIR" | awk 'NR==2 {printf "%d", $4/1024/1024}')
TOTAL_RAM_GB=$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)

log "target: $CHROMIUM_DIR"
log "free disk: ${AVAIL_GB} GB (need >= ${MIN_DISK_GB} GB)"
log "RAM: ${TOTAL_RAM_GB} GB (need >= ${MIN_RAM_GB} GB)"
log "jobs: ${JOBS}"

if (( AVAIL_GB < MIN_DISK_GB )); then
  die "Not enough disk. Free at least ${MIN_DISK_GB} GB (150+ GB recommended), then re-run. See docs/FULL_CHROMIUM_BUILD.md."
fi

if (( TOTAL_RAM_GB < MIN_RAM_GB )); then
  die "Not enough RAM. Chromium's linker needs 16 GB+ (32 GB recommended) plus swap. See docs/FULL_CHROMIUM_BUILD.md."
fi

if [[ ! -d "$CHROMIUM_DIR/depot_tools" ]]; then
  log "cloning depot_tools"
  git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git "$CHROMIUM_DIR/depot_tools"
fi

export PATH="$CHROMIUM_DIR/depot_tools:$PATH"

if [[ ! -d "$CHROMIUM_DIR/src" ]]; then
  log "fetching Chromium (no git history; this still downloads ~35 GB)"
  ( cd "$CHROMIUM_DIR" && fetch --nohooks --no-history chromium )
fi

cd "$CHROMIUM_DIR/src"

log "installing build dependencies (sudo may prompt)"
./build/install-build-deps.sh --no-prompt

log "running gclient hooks"
gclient runhooks

log "generating release build"
gn gen out/Release --args="
  is_debug = false
  is_component_build = false
  is_official_build = true
  symbol_level = 0
  blink_symbol_level = 0
  enable_nacl = false
  use_thin_lto = false
  chrome_pgo_phase = 0
  treat_warnings_as_errors = false
"

log "compiling chrome with ${JOBS} jobs — expect 1–3 h on a 32-core box, 8–20 h on 8 cores"
autoninja -C out/Release -j "$JOBS" chrome

log "done: $CHROMIUM_DIR/src/out/Release/chrome"
log "Next: see docs/FULL_CHROMIUM_BUILD.md section 4 to add native Brave-style shields."

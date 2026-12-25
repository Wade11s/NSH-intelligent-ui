#!/usr/bin/env bash
# IU-044 iOS Simulator + Android Emulator verification (repeatable).
#
# What it does:
#   1. Boots an iPhone simulator (iOS runtime), runs the mobile smoke test
#      (lab/mobile.test.tsx) and the existing lab skeleton test
#      (lab/App.test.tsx) with `nsh test --target ios`, then packages the lab
#      app for the simulator with `nsh package --target ios-simulator --run`
#      and captures a screenshot with `xcrun simctl io ... screenshot`.
#   2. Boots the Android AVD headless (software GPU), waits for the package
#      manager service, runs the same two tests with
#      `nsh test --target android`, launches the lab app with
#      `nsh run App.tsx --target android`, and captures a screenshot with
#      `adb exec-out screencap -p`.
#   3. Curates screenshots into docs/qa/screens/mobile-*.png (<250 KiB each).
#   4. Stops every process it started (simulator, emulator, nsh run, adb
#      server) on exit or failure via traps.
#
# Exit code:
#   0 = at least one platform PASSED and no platform FAILED
#   1 = a platform was attempted and FAILED
#   2 = no platform failed, but all were SKIPPED (missing environment)
#
# Environment overrides:
#   IOS_DEVICE=<name-or-UDID>  pick a specific iPhone simulator
#   ANDROID_AVD=<name>         AVD name (default: iui_pixel)
#   ANDROID_SERIAL=<serial>    use an already-online device/emulator
#
# Logs and raw screenshots: lab-artifacts/mobile/ (gitignored).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT"

export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk}"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$JAVA_HOME/bin:$PATH"

ART_DIR="$ROOT/lab-artifacts/mobile"
SCREENS_DIR="$ROOT/docs/qa/screens"
IOS_DEVICE="${IOS_DEVICE:-}"
ANDROID_AVD="${ANDROID_AVD:-iui_pixel}"

mkdir -p "$ART_DIR" "$SCREENS_DIR"

IOS_UDID=""
IOS_PASS=0
IOS_SKIP_REASON=""
IOS_FAIL_REASON=""
IOS_BOOTED_BY_SCRIPT=0

ANDROID_SERIAL_USED=""
ANDROID_PASS=0
ANDROID_SKIP_REASON=""
ANDROID_FAIL_REASON=""
EMU_PID=""
EMU_STARTED=0
# Set only when this script started the adb server or the emulator itself;
# a pre-existing shared adb server is left running on exit.
ADB_KILL_ON_EXIT=0

RUN_PID=""

stop_pid() {
  local pid="${1:-}"
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  local children child
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do stop_pid "$child"; done
  kill "$pid" 2>/dev/null || true
  local i
  for i in $(seq 1 24); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.25
  done
  kill -9 "$pid" 2>/dev/null || true
}

stop_emulator() {
  if [ "$EMU_STARTED" != "1" ]; then return 0; fi
  if [ -n "$ANDROID_SERIAL_USED" ]; then
    adb -s "$ANDROID_SERIAL_USED" emu kill >/dev/null 2>&1 || true
  fi
  if [ -n "$EMU_PID" ]; then
    local i
    for i in $(seq 1 30); do
      kill -0 "$EMU_PID" 2>/dev/null || break
      sleep 0.5
    done
    if kill -0 "$EMU_PID" 2>/dev/null; then kill "$EMU_PID" 2>/dev/null || true; fi
    sleep 0.5
    if kill -0 "$EMU_PID" 2>/dev/null; then kill -9 "$EMU_PID" 2>/dev/null || true; fi
  fi
  EMU_STARTED=0
}

stop_simulator() {
  if [ -z "$IOS_UDID" ] || [ "$IOS_BOOTED_BY_SCRIPT" != "1" ]; then return 0; fi
  xcrun simctl terminate "$IOS_UDID" io.github.wade11s.intelligentuilab >/dev/null 2>&1 || true
  xcrun simctl shutdown "$IOS_UDID" >/dev/null 2>&1 || true
  IOS_BOOTED_BY_SCRIPT=0
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  stop_pid "$RUN_PID"
  stop_simulator
  stop_emulator
  if [ "$ADB_KILL_ON_EXIT" = "1" ]; then
    adb kill-server >/dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

curate_shot() {
  local src="$1" dst="$2"
  if [ ! -s "$src" ]; then
    echo "ERROR: missing screenshot source $src (required for $dst)" >&2
    return 1
  fi
  local maxdim size=""
  if [ "$(stat -f%z "$src")" -lt 245000 ]; then
    cp "$src" "$dst"
    size="$(stat -f%z "$dst")"
  else
    for maxdim in 1600 1400 1200 1100 1000 900 800 700 600; do
      sips -Z "$maxdim" "$src" --out "$dst" >/dev/null
      size="$(stat -f%z "$dst")"
      if [ "$size" -lt 245000 ]; then break; fi
    done
  fi
  if ! file "$dst" | grep -q "PNG image data"; then
    echo "ERROR: $dst is not a PNG" >&2
    return 1
  fi
  if [ "$size" -ge 250000 ]; then
    echo "ERROR: $dst is still ${size} bytes (>=250 KB)" >&2
    return 1
  fi
  echo "curated $(basename "$dst") ${size} bytes $(sips -g pixelWidth -g pixelHeight "$dst" | awk '/pixel/{printf "%s ", $2}')"
}

# ---------------------------------------------------------------------------
# Environment record
# ---------------------------------------------------------------------------
{
  echo "== nsh =="
  nsh --version
  echo
  echo "== nsh components =="
  nsh component list
  echo
  echo "== xcrun simctl runtimes =="
  xcrun simctl list runtimes 2>&1 || true
  echo
  echo "== xcodebuild -version =="
  xcodebuild -version 2>&1 || true
  echo
  echo "== android sdk =="
  echo "ANDROID_HOME=$ANDROID_HOME"
  echo "JAVA_HOME=$JAVA_HOME"
  java -version 2>&1 || true
  adb version 2>&1 || true
  "$ANDROID_HOME/emulator/emulator" -version 2>&1 | head -3 || true
  ls "$ANDROID_HOME/platforms" 2>&1 || true
  "$ANDROID_HOME/emulator/emulator" -list-avds 2>&1 || true
  echo
  echo "== rust targets =="
  rustup target list --installed 2>&1 || true
} > "$ART_DIR/env.txt" 2>&1

# ---------------------------------------------------------------------------
# iOS
# ---------------------------------------------------------------------------
verify_ios() {
  if ! command -v xcrun >/dev/null 2>&1; then
    IOS_SKIP_REASON="xcrun not found"
    return 0
  fi
  if ! xcrun simctl list runtimes 2>/dev/null | grep -q "iOS"; then
    IOS_SKIP_REASON="no iOS simulator runtime installed"
    return 0
  fi

  local udid
  udid="$(IOS_DEVICE="$IOS_DEVICE" python3 - <<'PY' 2>/dev/null || true
import json, os, subprocess, sys
want = os.environ.get("IOS_DEVICE", "").strip()
try:
    data = json.loads(subprocess.check_output(
        ["xcrun", "simctl", "list", "devices", "available", "-j"], text=True))
except Exception:
    sys.exit(1)
devices = []
for runtime, arr in data.get("devices", {}).items():
    if "iOS" not in runtime:
        continue
    for dev in arr:
        if dev.get("isAvailable", True):
            devices.append(dev)
if want:
    for dev in devices:
        if dev.get("udid") == want or dev.get("name") == want:
            print(dev["udid"])
            sys.exit(0)
    sys.exit(1)
for dev in devices:
    if dev.get("name", "").startswith("iPhone"):
        print(dev["udid"])
        sys.exit(0)
sys.exit(1)
PY
)"
  if [ -z "$udid" ]; then
    IOS_SKIP_REASON="no matching/available iPhone simulator (IOS_DEVICE=${IOS_DEVICE:-auto})"
    return 0
  fi
  IOS_UDID="$udid"
  echo "==> iOS: simulator $IOS_UDID"

  local state
  state="$(xcrun simctl list devices | grep "$udid" || true)"
  if [[ "$state" != *"(Booted)"* ]]; then
    if ! xcrun simctl boot "$udid" > "$ART_DIR/ios-boot.log" 2>&1; then
      IOS_FAIL_REASON="xcrun simctl boot failed"
      return 0
    fi
    IOS_BOOTED_BY_SCRIPT=1
  fi
  if ! xcrun simctl bootstatus "$udid" -b >> "$ART_DIR/ios-boot.log" 2>&1; then
    IOS_FAIL_REASON="simulator did not finish booting"
    return 0
  fi

  local rc
  set +e
  ( cd "$ROOT/lab" && nsh test mobile.test.tsx --target ios --device "$udid" ) 2>&1 | tee "$ART_DIR/ios-test-mobile.log"
  rc=${PIPESTATUS[0]}
  set -e
  if [ "$rc" -ne 0 ]; then
    IOS_FAIL_REASON="nsh test mobile.test.tsx --target ios failed (exit $rc)"
    return 0
  fi

  set +e
  ( cd "$ROOT/lab" && nsh test App.test.tsx --target ios --device "$udid" ) 2>&1 | tee "$ART_DIR/ios-test-app.log"
  rc=${PIPESTATUS[0]}
  set -e
  if [ "$rc" -ne 0 ]; then
    IOS_FAIL_REASON="nsh test App.test.tsx --target ios failed (exit $rc)"
    return 0
  fi

  rm -rf /tmp/iui-mobile-ios-pkg
  if ! nsh package lab/App.tsx --target ios-simulator --run --device "$udid" --out /tmp/iui-mobile-ios-pkg > "$ART_DIR/ios-package.log" 2>&1; then
    IOS_FAIL_REASON="nsh package --target ios-simulator --run failed"
    return 0
  fi
  if ! grep -q "Launched io.github.wade11s.intelligentuilab" "$ART_DIR/ios-package.log"; then
    IOS_FAIL_REASON="packaged iOS app was not launched"
    return 0
  fi
  sleep 2
  if ! xcrun simctl io "$udid" screenshot "$ART_DIR/ios-app.png" > "$ART_DIR/ios-screenshot.log" 2>&1; then
    IOS_FAIL_REASON="simctl screenshot failed"
    return 0
  fi
  if ! curate_shot "$ART_DIR/ios-app.png" "$SCREENS_DIR/mobile-ios-app.png"; then
    IOS_FAIL_REASON="iOS screenshot curation failed"
    return 0
  fi

  IOS_PASS=1
  stop_simulator
}

# ---------------------------------------------------------------------------
# Android
# ---------------------------------------------------------------------------
run_android_test() {
  local file="$1" log="$2" rc
  set +e
  ( cd "$ROOT/lab" && nsh test "$file" --target android --device "$ANDROID_SERIAL_USED" ) 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  set -e
  if [ "$rc" -ne 0 ] && grep -Eq "Activity class .* does not exist|Broken pipe|Can't find service: package" "$log"; then
    echo "retrying $file once after transient Android package-manager race..." | tee -a "$log"
    sleep 3
    set +e
    ( cd "$ROOT/lab" && nsh test "$file" --target android --device "$ANDROID_SERIAL_USED" ) 2>&1 | tee "${log%.log}-retry.log"
    rc=${PIPESTATUS[0]}
    set -e
  fi
  return "$rc"
}

verify_android() {
  if [ ! -d "$ANDROID_HOME" ]; then
    ANDROID_SKIP_REASON="ANDROID_HOME not found: $ANDROID_HOME"
    return 0
  fi
  if ! command -v adb >/dev/null 2>&1 || ! command -v emulator >/dev/null 2>&1; then
    ANDROID_SKIP_REASON="adb or emulator not on PATH (ANDROID_HOME=$ANDROID_HOME)"
    return 0
  fi
  if [ ! -f "$ANDROID_HOME/platforms/android-35/android.jar" ]; then
    ANDROID_SKIP_REASON="Android platform android-35 missing (run: sdkmanager 'platforms;android-35')"
    return 0
  fi

  # Track whether an adb server is already running before our first adb call.
  # Only stop the server on exit when we started it (or started the emulator).
  if ! lsof -nP -iTCP:5037 -sTCP:LISTEN >/dev/null 2>&1; then
    ADB_KILL_ON_EXIT=1
  fi
  local serial=""
  if [ -n "${ANDROID_SERIAL:-}" ]; then
    serial="$ANDROID_SERIAL"
  else
    serial="$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device"{print $1; exit}')"
  fi

  if [ -z "$serial" ]; then
    if ! "$ANDROID_HOME/emulator/emulator" -list-avds 2>/dev/null | grep -qx "$ANDROID_AVD"; then
      ANDROID_SKIP_REASON="AVD $ANDROID_AVD not found"
      return 0
    fi
    "$ANDROID_HOME/emulator/emulator" -avd "$ANDROID_AVD" \
      -no-window -no-audio -no-boot-anim -no-snapshot \
      -gpu swiftshader_indirect > "$ART_DIR/android-emulator.log" 2>&1 &
    EMU_PID=$!
    EMU_STARTED=1
    ADB_KILL_ON_EXIT=1
    local waited=0 booted=0 boot="" pkg=""
    while [ "$waited" -lt 300 ]; do
      if ! kill -0 "$EMU_PID" 2>/dev/null; then
        ANDROID_FAIL_REASON="emulator exited before booting (see android-emulator.log)"
        return 0
      fi
      serial="$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device"{print $1; exit}')"
      if [ -n "$serial" ]; then
        ANDROID_SERIAL_USED="$serial"
        boot="$(adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
        pkg="$(adb -s "$serial" shell service check package 2>/dev/null | tr -d '\r' || true)"
        if [ "$boot" = "1" ] && [[ "$pkg" == *found* ]]; then
          booted=1
          break
        fi
      fi
      sleep 2
      waited=$((waited + 2))
    done
    if [ "$booted" != "1" ]; then
      ANDROID_FAIL_REASON="emulator did not boot within 300s (serial=${serial:-none}, boot=${boot:-none}, package=${pkg:-none})"
      return 0
    fi
  fi
  ANDROID_SERIAL_USED="$serial"
  echo "==> Android: device $ANDROID_SERIAL_USED"

  # Emulator-only convenience settings: apply them only to the emulator this
  # script booted (discarded on exit), never to a pre-existing/shared device
  # that may have been selected via ANDROID_SERIAL or already online.
  if [ "$EMU_STARTED" = "1" ]; then
    adb -s "$ANDROID_SERIAL_USED" shell settings put global hide_error_dialogs 1 >/dev/null 2>&1 || true
    adb -s "$ANDROID_SERIAL_USED" shell svc power stayon true >/dev/null 2>&1 || true
  fi

  if ! run_android_test mobile.test.tsx "$ART_DIR/android-test-mobile.log"; then
    ANDROID_FAIL_REASON="nsh test mobile.test.tsx --target android failed"
    return 0
  fi
  if ! run_android_test App.test.tsx "$ART_DIR/android-test-app.log"; then
    ANDROID_FAIL_REASON="nsh test App.test.tsx --target android failed"
    return 0
  fi

  ( cd "$ROOT/lab" && exec nsh run App.tsx --target android --device "$ANDROID_SERIAL_USED" --port 8799 ) > "$ART_DIR/android-run.log" 2>&1 &
  RUN_PID=$!
  local connected=0 i
  for i in $(seq 1 120); do
    if grep -q "connected, build" "$ART_DIR/android-run.log" 2>/dev/null; then connected=1; break; fi
    if ! kill -0 "$RUN_PID" 2>/dev/null; then break; fi
    sleep 1
  done
  if [ "$connected" != "1" ]; then
    ANDROID_FAIL_REASON="nsh run App.tsx --target android did not connect"
    return 0
  fi

  local focus="" focused=0
  for i in $(seq 1 20); do
    focus="$(adb -s "$ANDROID_SERIAL_USED" shell dumpsys window 2>/dev/null | grep -E "mCurrentFocus" | head -1 || true)"
    if [[ "$focus" == *"io.github.wade11s.intelligentuilab"* ]]; then
      focused=1
      break
    fi
    sleep 1
  done
  if [ "$focused" != "1" ]; then
    ANDROID_FAIL_REASON="lab app did not take focus on Android (focus: ${focus:-unknown})"
    return 0
  fi
  sleep 1
  if ! adb -s "$ANDROID_SERIAL_USED" exec-out screencap -p > "$ART_DIR/android-app.png"; then
    ANDROID_FAIL_REASON="adb screencap failed"
    return 0
  fi
  stop_pid "$RUN_PID"
  RUN_PID=""
  if ! curate_shot "$ART_DIR/android-app.png" "$SCREENS_DIR/mobile-android-app.png"; then
    ANDROID_FAIL_REASON="Android screenshot curation failed"
    return 0
  fi

  ANDROID_PASS=1
  stop_emulator
}

echo "==> IU-044 mobile verification (root=$ROOT)"
nsh --version

verify_ios
verify_android

echo
echo "==> SUMMARY"
if [ -n "$IOS_FAIL_REASON" ]; then
  echo "iOS: FAIL - $IOS_FAIL_REASON"
elif [ "$IOS_PASS" = "1" ]; then
  echo "iOS: PASS (simulator $IOS_UDID)"
else
  echo "iOS: SKIP - ${IOS_SKIP_REASON:-unknown}"
fi
if [ -n "$ANDROID_FAIL_REASON" ]; then
  echo "Android: FAIL - $ANDROID_FAIL_REASON"
elif [ "$ANDROID_PASS" = "1" ]; then
  echo "Android: PASS (device $ANDROID_SERIAL_USED)"
else
  echo "Android: SKIP - ${ANDROID_SKIP_REASON:-unknown}"
fi
echo "logs: $ART_DIR"
echo "screens: $SCREENS_DIR/mobile-*.png"

if [ -n "$IOS_FAIL_REASON" ] || [ -n "$ANDROID_FAIL_REASON" ]; then
  exit 1
fi
if [ "$IOS_PASS" = "1" ] || [ "$ANDROID_PASS" = "1" ]; then
  exit 0
fi
exit 2

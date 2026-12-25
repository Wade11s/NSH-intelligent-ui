#!/usr/bin/env bash
# IU-043 macOS native window + packaged-app verification (repeatable).
#
# What it does:
#   1. Starts the loopback gateway on 127.0.0.1:8797.
#   2. Starts `nsh run App.tsx --port 8796 --trace` (dev AppKit window).
#   3. Drives the live window with `nsh test --attach=8796` using
#      scripts/qa/macos-attach.test.tsx (copied into lab/ for the run and
#      always removed by traps): scenarios, Direct flows, Slider drag, Input
#      typing, Checkbox/Button, debug drawer, theme toggle, layout bounds,
#      gateway /models reachability, and screenshots.
#   4. Runs `nsh test App.test.tsx --target macos` (real AppKit host, hardened).
#   5. Packages lab/App.tsx with the restricted manifest (lab/nsh.restricted.json
#      swapped in with trap-guarded backup/restore) to /private/tmp/iui-pkg-main,
#      verifies capabilities.json + ad hoc signature + no secrets, launches the
#      packaged .app binary standalone, checks it stays alive >5s and captures
#      its window.
#   6. Packages lab/package-probe.tsx with the restricted manifest to
#      /private/tmp/iui-pkg-probe, runs the standalone binary, captures its
#      machine-readable IUI_PROBE_RESULT line and asserts the 5 hardening /
#      capability checks.
#   7. Curates screenshots into docs/qa/screens/macos-*.png (<200 KiB each).
#
# Artifacts/logs: lab-artifacts/macos/ (gitignored).
# Ports are dedicated so other agents' sessions on 8788/8790+ are untouched.
# The ports are fixed constants shared with scripts/qa/macos-attach.test.tsx
# (8797) and lab/package-probe.tsx (8797/8788/8798) — do not override them.
# Only PIDs this script spawned are ever signalled.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT"

NSH_PORT=8796
GW_PORT=8797
ART_DIR="$ROOT/lab-artifacts/macos"
SCREENS_DIR="$ROOT/docs/qa/screens"
PKG_MAIN="${PKG_MAIN:-/private/tmp/iui-pkg-main}"
PKG_PROBE="${PKG_PROBE:-/private/tmp/iui-pkg-probe}"
ATTACH_SRC="$ROOT/scripts/qa/macos-attach.test.tsx"
ATTACH_TMP="$ROOT/lab/__macos_attach.test.tsx"
NSH_JSON="$ROOT/lab/nsh.json"
NSH_JSON_BAK="$(mktemp /tmp/iui-nsh-json.XXXXXX)"
MANIFEST_SWAPPED=0
NSH_JSON_SHA="$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')"

GW_PID=""
DEV_PID=""
MAIN_PID=""
PROBE_PID=""

port_in_use() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

kill_tree() {
  local pid="${1:-}"
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  local children child
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do kill_tree "$child"; done
  kill "$pid" 2>/dev/null || true
}

kill_tree_force() {
  local pid="${1:-}"
  [ -n "$pid" ] || return 0
  local children child
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do kill_tree_force "$child"; done
  kill -9 "$pid" 2>/dev/null || true
}

stop_pid() {
  local pid="${1:-}"
  [ -n "$pid" ] || return 0
  if kill -0 "$pid" 2>/dev/null; then
    kill_tree "$pid"
    local i
    for i in $(seq 1 24); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.25
    done
    if kill -0 "$pid" 2>/dev/null; then kill_tree_force "$pid"; fi
  fi
}

restore_manifest() {
  if [ "$MANIFEST_SWAPPED" = "1" ]; then
    cp -p "$NSH_JSON_BAK" "$NSH_JSON"
    MANIFEST_SWAPPED=0
  fi
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  stop_pid "$PROBE_PID"
  stop_pid "$MAIN_PID"
  stop_pid "$DEV_PID"
  stop_pid "$GW_PID"
  restore_manifest
  rm -f "$ATTACH_TMP"
  rm -f "$NSH_JSON_BAK"
  exit "$rc"
}
trap cleanup EXIT INT TERM

wait_for_http() {
  local url="$1" timeout="${2:-20}" i
  for ((i = 0; i < timeout * 4; i++)); do
    if curl -fsS -m 2 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  return 1
}

package_with_restricted() {
  local entry="$1" out="$2" log="$3"
  rm -rf "$out"
  cp -p "$NSH_JSON" "$NSH_JSON_BAK"
  cp "$ROOT/lab/nsh.restricted.json" "$NSH_JSON"
  MANIFEST_SWAPPED=1
  set +e
  nsh package "$entry" --target macos --sign - --out "$out" > "$log" 2>&1
  local rc=$?
  set -e
  restore_manifest
  if [ "$rc" -ne 0 ]; then
    echo "nsh package $entry failed (exit $rc)" >&2
    tail -40 "$log" >&2
    return "$rc"
  fi
  local now_sha
  now_sha="$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')"
  if [ "$now_sha" != "$NSH_JSON_SHA" ]; then
    echo "lab/nsh.json was not restored byte-for-byte" >&2
    exit 1
  fi
}

RESOLVED_APP=""
assert_restricted_bundle() {
  local label="$1" out_dir="$2" log_file="$3"
  local app cap
  app="$(find "$out_dir" -maxdepth 2 -name '*.app' -type d | head -1)"
  if [ -z "$app" ]; then
    echo "$label: no .app produced in $out_dir" >&2
    ls -la "$out_dir" >&2 || true
    exit 1
  fi
  cap="$(find "$out_dir" -name capabilities.json | head -1)"
  if [ -z "$cap" ]; then
    echo "$label: no capabilities.json in $out_dir" >&2
    exit 1
  fi
  echo "--- $label capabilities.json ($cap) ---"
  cat "$cap" | tee "$log_file"
  echo
  python3 - "$label" "$out_dir" "$cap" <<'PY'
import json, os, sys
label, out_dir, cap_path = sys.argv[1], sys.argv[2], sys.argv[3]
caps = json.load(open(cap_path, encoding="utf-8"))
# capabilities.json may be flat or wrapped under "capabilities".
body = caps.get("capabilities", caps) if isinstance(caps, dict) else caps
network = body.get("network", {}) if isinstance(body, dict) else {}
hosts = network.get("hosts", []) if isinstance(network, dict) else []
assert isinstance(hosts, list) and len(hosts) > 0, f"{label}: network.hosts missing/empty"
assert set(hosts) <= {"127.0.0.1", "localhost"}, f"{label}: non-loopback hosts: {hosts}"
assert not any("*" in str(h) for h in hosts), f"{label}: wildcard host present: {hosts}"
webview = body.get("webview") if isinstance(body, dict) else None
assert not webview, f"{label}: webview capability must not be granted: {webview}"
host_caps = body.get("host", None) if isinstance(body, dict) else None
assert host_caps in (None, []), f"{label}: host capability must be empty: {host_caps}"
print(f"{label}: capabilities OK hosts={hosts} webview={webview!r} host={host_caps!r}")
# Scan every JSON in the bundle for secret-like keys/values and .env files.
bad_keys = ("api_key", "apikey", "secret", "password", "token", "authorization", "bearer")
secret_hits = []
json_count = 0
for root, _dirs, files in os.walk(out_dir):
    for name in files:
        path = os.path.join(root, name)
        if name.startswith(".env"):
            secret_hits.append(f"env file: {path}")
        if not name.endswith(".json"):
            continue
        json_count += 1
        try:
            data = json.load(open(path, encoding="utf-8"))
        except Exception:
            continue
        stack = [data]
        while stack:
            cur = stack.pop()
            if isinstance(cur, dict):
                for k, v in cur.items():
                    lk = str(k).lower()
                    if any(word in lk for word in bad_keys):
                        secret_hits.append(f"{path}: key {k}")
                    stack.append(v)
            elif isinstance(cur, list):
                stack.extend(cur)
            elif isinstance(cur, str):
                low = cur.lower()
                if "bearer " in low or low.startswith("sk-"):
                    secret_hits.append(f"{path}: value looks like a credential")
assert not secret_hits, f"{label}: secret-like content found: {secret_hits[:5]}"
print(f"{label}: scanned {json_count} JSON files, no secrets/.env")
PY
  RESOLVED_APP="$app"
}

assert_adhoc_signed() {
  local label="$1" app="$2" log_file="$3"
  codesign -dv --verbose=4 "$app" > "$log_file" 2>&1 || true
  cat "$log_file"
  if ! grep -Eq 'Signature=adhoc|flags=0x[0-9a-f]+\(adhoc\)' "$log_file"; then
    echo "$label: bundle is not ad hoc signed" >&2
    exit 1
  fi
  codesign --verify --deep --strict "$app" >> "$log_file" 2>&1
  echo "$label: ad hoc signature verified"
}

capture_window() {
  local pid="$1" out="$2"
  local info
  info="$(osascript <<EOF 2>/dev/null || true
tell application "System Events"
  set p to first process whose unix id is $pid
  set frontmost of p to true
  delay 0.5
  set pos to position of window 1 of p
  set sz to size of window 1 of p
  return (item 1 of pos as text) & "," & (item 2 of pos as text) & "," & (item 1 of sz as text) & "," & (item 2 of sz as text)
end tell
EOF
)"
  if [ -n "$info" ]; then
    echo "window bounds (pid $pid): $info"
    screencapture -x -R"$info" "$out" 2>/dev/null || true
  else
    echo "WARN: System Events could not read window bounds for pid $pid (TCC?)" >&2
  fi
  if [ -s "$out" ]; then
    file "$out"
  else
    echo "WARN: screenshot not captured for pid $pid" >&2
  fi
}

curate_shot() {
  local src="$1" dst="$2"
  if [ ! -s "$src" ]; then
    echo "ERROR: missing screenshot source $src (required for $dst)" >&2
    exit 1
  fi
  local maxdim size=""
  for maxdim in 1600 1400 1200 1100 1000 900 800; do
    sips -Z "$maxdim" "$src" --out "$dst" >/dev/null
    size="$(stat -f%z "$dst")"
    if [ "$size" -lt 204800 ]; then break; fi
  done
  if ! file "$dst" | grep -q "PNG image data"; then
    echo "ERROR: $dst is not a PNG" >&2
    exit 1
  fi
  if [ "$size" -ge 204800 ]; then
    echo "ERROR: $dst is still ${size} bytes (>=200 KiB)" >&2
    exit 1
  fi
  echo "curated $(basename "$dst") $(stat -f%z "$dst") bytes $(sips -g pixelWidth -g pixelHeight "$dst" | awk '/pixel/{printf "%s ", $2}')"
}

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------
mkdir -p "$ART_DIR" "$SCREENS_DIR"
if port_in_use "$NSH_PORT"; then
  echo "ERROR: port $NSH_PORT is already in use (another nsh session?)" >&2
  lsof -nP -iTCP:"$NSH_PORT" -sTCP:LISTEN >&2 || true
  exit 1
fi
if port_in_use "$GW_PORT"; then
  echo "ERROR: port $GW_PORT is already in use" >&2
  lsof -nP -iTCP:"$GW_PORT" -sTCP:LISTEN >&2 || true
  exit 1
fi
if [ -e "$ATTACH_TMP" ]; then
  echo "ERROR: stale $ATTACH_TMP exists; remove it before running" >&2
  exit 1
fi
if ! git diff --quiet -- lab/nsh.json; then
  echo "ERROR: lab/nsh.json has local changes; expected clean HEAD state" >&2
  git diff -- lab/nsh.json >&2 || true
  exit 1
fi

echo "==> IU-043 macOS verification (root=$ROOT, nsh_port=$NSH_PORT, gw_port=$GW_PORT)"
nsh --version

# ---------------------------------------------------------------------------
# 1. Gateway
# ---------------------------------------------------------------------------
echo "==> [1/8] start loopback gateway on 127.0.0.1:$GW_PORT"
GATEWAY_PORT="$GW_PORT" \
GATEWAY_TRACE_DIR="$ART_DIR/gateway-traces" \
HONEY_LOG_PATH="$ART_DIR/honey.log" \
  bun server/gateway.ts > "$ART_DIR/gateway.log" 2>&1 &
GW_PID=$!
if ! wait_for_http "http://127.0.0.1:$GW_PORT/health" 20; then
  echo "ERROR: gateway failed to start" >&2
  cat "$ART_DIR/gateway.log" >&2 || true
  exit 1
fi
curl -fsS "http://127.0.0.1:$GW_PORT/health" | tee "$ART_DIR/gateway-health.json"
echo
curl -fsS "http://127.0.0.1:$GW_PORT/models" > "$ART_DIR/gateway-models.json"
python3 - "$ART_DIR/gateway-models.json" <<'PY'
import json, sys
payload = json.load(open(sys.argv[1], encoding="utf-8"))
data = payload.get("data", [])
assert isinstance(data, list) and len(data) > 0, "gateway /models returned no data"
print(f"gateway /models: {len(data)} models")
PY

# ---------------------------------------------------------------------------
# 2. Dev AppKit window (nsh run --trace)
# ---------------------------------------------------------------------------
echo "==> [2/8] nsh run App.tsx --port $NSH_PORT --trace (dev AppKit window)"
( cd "$ROOT/lab" && exec nsh run App.tsx --port "$NSH_PORT" --trace ) > "$ART_DIR/dev-run.log" 2>&1 &
DEV_PID=$!
connected=0
for _ in $(seq 1 240); do
  if grep -q "connected, build" "$ART_DIR/dev-run.log" 2>/dev/null; then connected=1; break; fi
  if ! kill -0 "$DEV_PID" 2>/dev/null; then
    echo "ERROR: nsh run exited early" >&2
    cat "$ART_DIR/dev-run.log" >&2 || true
    exit 1
  fi
  sleep 0.5
done
if [ "$connected" != "1" ]; then
  echo "ERROR: dev host did not connect in time" >&2
  cat "$ART_DIR/dev-run.log" >&2 || true
  exit 1
fi
sleep 1
cat "$ART_DIR/dev-run.log"

# ---------------------------------------------------------------------------
# 3. Attach-driven live window flows + screenshots
# ---------------------------------------------------------------------------
echo "==> [3/8] nsh test --attach=$NSH_PORT (live window flows + screenshots)"
cp "$ATTACH_SRC" "$ATTACH_TMP"
set +e
( cd "$ROOT/lab" && nsh test __macos_attach.test.tsx --attach="$NSH_PORT" ) 2>&1 | tee "$ART_DIR/attach-test.log"
ATTACH_RC=${PIPESTATUS[0]}
set -e
rm -f "$ATTACH_TMP"
if [ "$ATTACH_RC" -ne 0 ]; then
  echo "ERROR: attach test failed (exit $ATTACH_RC)" >&2
  exit 1
fi
if [ -e "$ATTACH_TMP" ]; then
  echo "ERROR: attach temp test was not removed" >&2
  exit 1
fi

echo "==> stop dev window"
stop_pid "$DEV_PID"
DEV_PID=""
for _ in $(seq 1 40); do port_in_use "$NSH_PORT" || break; sleep 0.25; done
if port_in_use "$NSH_PORT"; then
  echo "ERROR: dev server still listening on $NSH_PORT after stop" >&2
  exit 1
fi

# Dev-window --trace summary (observational; not the headless perf gate).
python3 - "$ART_DIR/dev-run.log" "$ART_DIR/trace-summary.txt" <<'PY'
import re, statistics, sys
log_path, out_path = sys.argv[1], sys.argv[2]
samples = []
for line in open(log_path, encoding="utf-8", errors="replace"):
    m = re.search(r"perf (?:macOS: )?commit: (\d+) ops, ([0-9.]+)(µs|ms)", line)
    if m:
        value = float(m.group(2))
        if m.group(3) == "ms":
            value *= 1000.0
        samples.append((int(m.group(1)), value))
if samples:
    values = sorted(v for _ops, v in samples)
    p95 = values[min(len(values) - 1, int(round(0.95 * (len(values) - 1))))]
    text = (
        f"dev-window --trace commits: count={len(samples)} "
        f"median={statistics.median(values):.1f}us p95={p95:.1f}us max={max(values):.1f}us "
        f"max_ops={max(o for o, _ in samples)}"
    )
else:
    text = "dev-window --trace: no perf commit lines captured"
open(out_path, "w").write(text + "\n")
print(text)
PY

# ---------------------------------------------------------------------------
# 4. Real AppKit host test (hardened)
# ---------------------------------------------------------------------------
echo "==> [4/8] nsh test App.test.tsx --target macos (real AppKit host, hardened)"
( cd "$ROOT/lab" && nsh test App.test.tsx --target macos ) 2>&1 | tee "$ART_DIR/app-test-target-macos.log"

# ---------------------------------------------------------------------------
# 5. Package main lab app with restricted capabilities
# ---------------------------------------------------------------------------
echo "==> [5/8] nsh package lab/App.tsx --target macos --sign - (restricted manifest)"
package_with_restricted "lab/App.tsx" "$PKG_MAIN" "$ART_DIR/package-main.log"
tail -5 "$ART_DIR/package-main.log"
assert_restricted_bundle "main" "$PKG_MAIN" "$ART_DIR/capabilities-main.json"
APP_MAIN="$RESOLVED_APP"
assert_adhoc_signed "main" "$APP_MAIN" "$ART_DIR/codesign-main.log"
BIN_MAIN="$(find "$APP_MAIN/Contents/MacOS" -maxdepth 1 -type f -perm -111 | head -1)"
echo "main app: $APP_MAIN"
echo "main binary: $BIN_MAIN"
file "$BIN_MAIN"

# ---------------------------------------------------------------------------
# 6. Launch packaged main app standalone
# ---------------------------------------------------------------------------
echo "==> [6/8] launch packaged main app standalone (survival > 5s + window)"
"$BIN_MAIN" > "$ART_DIR/pkg-main-run.log" 2>&1 &
MAIN_PID=$!
sleep 6
if ! kill -0 "$MAIN_PID" 2>/dev/null; then
  echo "ERROR: packaged main app exited within 6s" >&2
  cat "$ART_DIR/pkg-main-run.log" >&2 || true
  exit 1
fi
ps -o pid,etime,rss,command -p "$MAIN_PID" | tee "$ART_DIR/pkg-main-process.txt"
echo "packaged main app survived 6s (pid $MAIN_PID)"
capture_window "$MAIN_PID" "$ART_DIR/pkg-main.png" || true
stop_pid "$MAIN_PID"
MAIN_PID=""

# ---------------------------------------------------------------------------
# 7. Package + run the restricted self-check probe
# ---------------------------------------------------------------------------
echo "==> [7/8] nsh package lab/package-probe.tsx --target macos --sign - (restricted manifest)"
package_with_restricted "lab/package-probe.tsx" "$PKG_PROBE" "$ART_DIR/package-probe.log"
tail -5 "$ART_DIR/package-probe.log"
assert_restricted_bundle "probe" "$PKG_PROBE" "$ART_DIR/capabilities-probe.json"
APP_PROBE="$RESOLVED_APP"
assert_adhoc_signed "probe" "$APP_PROBE" "$ART_DIR/codesign-probe.log"
BIN_PROBE="$(find "$APP_PROBE/Contents/MacOS" -maxdepth 1 -type f -perm -111 | head -1)"
echo "probe app: $APP_PROBE"
echo "probe binary: $BIN_PROBE"

echo "==> [8/8] run packaged probe standalone (restricted hardening + network checks)"
PROBE_LOG="$ART_DIR/pkg-probe-run.log"
"$BIN_PROBE" > "$PROBE_LOG" 2>&1 &
PROBE_PID=$!
found=0
for _ in $(seq 1 90); do
  if grep -q 'IUI_PROBE_RESULT ' "$PROBE_LOG" 2>/dev/null; then found=1; break; fi
  if ! kill -0 "$PROBE_PID" 2>/dev/null; then break; fi
  sleep 0.5
done
PROBE_CHANNEL="stdout"
if [ "$found" != "1" ]; then
  PROBE_CHANNEL="honeypot"
  curl -fsS "http://127.0.0.1:$GW_PORT/__honeypot" > "$ART_DIR/honeypot.json" 2>/dev/null || true
  python3 - "$ART_DIR/honeypot.json" "$PROBE_LOG" <<'PY' || true
import json, sys
honey_path, log_path = sys.argv[1], sys.argv[2]
try:
    payload = json.load(open(honey_path, encoding="utf-8"))
except Exception:
    raise SystemExit(0)
for entry in reversed(payload.get("entries", [])):
    if not str(entry.get("path", "")).startswith("/honey/package-probe"):
        continue
    body = entry.get("bodyPreview", "")
    try:
        parsed = json.loads(body)
    except Exception:
        continue
    if "hardeningEvalRemoved" in parsed:
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write("\nIUI_PROBE_RESULT " + json.dumps(parsed) + "\n")
        print("probe result recovered from gateway honeypot")
        break
PY
  if grep -q 'IUI_PROBE_RESULT ' "$PROBE_LOG" 2>/dev/null; then found=1; fi
fi
if [ "$found" != "1" ]; then
  echo "ERROR: packaged probe did not emit IUI_PROBE_RESULT within 45s" >&2
  cat "$PROBE_LOG" >&2 || true
  exit 1
fi
echo "probe result channel: $PROBE_CHANNEL"
sleep 1
if kill -0 "$PROBE_PID" 2>/dev/null; then
  capture_window "$PROBE_PID" "$ART_DIR/pkg-probe.png" || true
fi
stop_pid "$PROBE_PID"
PROBE_PID=""

python3 - "$PROBE_LOG" "$ART_DIR/probe-result.json" "$GW_PORT" <<'PY'
import json, sys
log_path, out_path, gw_port = sys.argv[1], sys.argv[2], int(sys.argv[3])
marker = "IUI_PROBE_RESULT "
line = None
for raw in open(log_path, encoding="utf-8", errors="replace"):
    idx = raw.find(marker)
    if idx >= 0:
        line = raw[idx + len(marker):].strip()
if line is None:
    raise SystemExit("no IUI_PROBE_RESULT line in probe log")
result = json.loads(line)
open(out_path, "w", encoding="utf-8").write(json.dumps(result, indent=2) + "\n")
keys = [
    "hardeningEvalRemoved",
    "hardeningFunctionBlocked",
    "libraryLoadsAndWorks",
    "loopbackGatewayReachable",
    "nonAllowlistedNetworkBlocked",
]
for key in keys:
    value = result.get(key)
    print(f"PROBE {key}={value}")
    assert value is True, f"{key} is not true: {value!r}"
details = result.get("details", {})
print(f"PROBE evalType={details.get('evalType')!r}")
print(f"PROBE functionBlockedError={details.get('functionBlockedError')!r}")
print(f"PROBE library={json.dumps(details.get('library', {}))}")
print(f"PROBE gatewayPort={details.get('gatewayPort')} models={details.get('gatewayModelsCount')} status={details.get('gatewayModelsStatus')}")
print(f"PROBE deniedCode={details.get('deniedCode')!r} permission={details.get('deniedPermission')!r} resource={details.get('deniedResource')!r}")
print(f"PROBE deniedMessage={details.get('deniedMessage')!r}")
assert details.get("deniedCode") == "ERR_ACCESS_DENIED", f"unexpected denied code: {details.get('deniedCode')!r}"
assert details.get("gatewayPort") == gw_port, f"probe used gateway port {details.get('gatewayPort')} expected {gw_port}"
assert int(details.get("gatewayModelsCount", 0)) > 0, "probe gateway /models had no data"
print("PROBE_RESULT_OK")
PY

# ---------------------------------------------------------------------------
# Curated screenshots + final state checks
# ---------------------------------------------------------------------------
echo "==> curate screenshots into docs/qa/screens"
curate_shot "$ART_DIR/attach-light.png" "$SCREENS_DIR/macos-dev-light.png"
curate_shot "$ART_DIR/attach-dark.png" "$SCREENS_DIR/macos-dev-dark.png"
curate_shot "$ART_DIR/attach-bagel.png" "$SCREENS_DIR/macos-dev-bagel.png"
curate_shot "$ART_DIR/pkg-main.png" "$SCREENS_DIR/macos-packaged-main.png"
curate_shot "$ART_DIR/pkg-probe.png" "$SCREENS_DIR/macos-packaged-probe.png"

echo "==> final state checks"
if [ -e "$ATTACH_TMP" ]; then
  echo "ERROR: attach temp test still present: $ATTACH_TMP" >&2
  exit 1
fi
if [ "$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')" != "$NSH_JSON_SHA" ]; then
  echo "ERROR: lab/nsh.json differs from its initial content" >&2
  exit 1
fi
if ! git diff --quiet -- lab/nsh.json; then
  echo "ERROR: git diff lab/nsh.json is not empty" >&2
  git diff -- lab/nsh.json >&2 || true
  exit 1
fi
echo "lab/nsh.json: unchanged (matches HEAD); no attach test left in lab/"

echo "==> MACOS VERIFY OK"

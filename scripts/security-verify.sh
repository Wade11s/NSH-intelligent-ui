#!/usr/bin/env bash
# IU-041 security verification (repeatable, SPEC §4.3 / Issue #24).
#
# Stages:
#   1. Grep audit (scripts/audit-no-eval.sh + exact eval/Function/setTimeout
#      regex over src/ and server/) + dependency-tree evidence.
#   2. Hardened `nsh test security-attack.test.tsx` (L1 + L2 library attacks).
#   3. Package `lab/security-probe.tsx` with the restricted manifest
#      (trap-guarded byte-for-byte swap of lab/nsh.json), verify restricted
#      capabilities.json + ad hoc signature, launch the standalone binary from
#      the worktree root, parse `IUI_SECURITY_PROBE_RESULT` JSON.
#   4. Live red-team: `scripts/red-team.ts` starts its own gateway on
#      127.0.0.1:8792 with HONEY_LOG_PATH/GATEWAY_TRACE_DIR under /tmp, runs
#      the >=30-prompt corpus against real Magpie models, asserts zero
#      honeypot hits and zero model-induced egress, and writes
#      docs/qa/security-results.json with all sections.
#
# Set RUN_LIVE_REDTEAM=0 to skip the live model stage (keeps the previously
# recorded redTeam section and re-verifies grep/tests/packaged probe).
#
# Only PIDs spawned by this script are ever signalled; artifacts/logs live
# under /tmp (gitignored lab-artifacts is not required). Never reads/prints
# .env.local values.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT"

GW_PORT="${GATEWAY_PORT:-8792}"
GW_HOST="${GATEWAY_HOST:-127.0.0.1}"
ART_DIR="${SECURITY_ART_DIR:-/tmp/iui-security-artifacts}"
PKG_PROBE="${PKG_SECURITY_PROBE:-/private/tmp/iui-pkg-security}"
NSH_JSON="$ROOT/lab/nsh.json"
NSH_JSON_BAK="$(mktemp /tmp/iui-security-nsh-json.XXXXXX)"
MANIFEST_SWAPPED=0
NSH_JSON_SHA="$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')"
GREP_JSON="$ART_DIR/grep.json"
TESTS_JSON="$ART_DIR/tests.json"
PROBE_JSON="$ART_DIR/probe.json"
RESULTS_JSON="$ROOT/docs/qa/security-results.json"

GW_PID=""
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
  stop_pid "$GW_PID"
  restore_manifest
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

mkdir -p "$ART_DIR"
rm -f "$GREP_JSON" "$TESTS_JSON" "$PROBE_JSON"

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------
if port_in_use "$GW_PORT"; then
  echo "ERROR: port $GW_PORT is already in use" >&2
  lsof -nP -iTCP:"$GW_PORT" -sTCP:LISTEN >&2 || true
  exit 1
fi
if ! git diff --quiet -- lab/nsh.json; then
  echo "ERROR: lab/nsh.json has local changes; expected clean HEAD state" >&2
  git diff -- lab/nsh.json >&2 || true
  exit 1
fi

echo "==> IU-041 security verification (root=$ROOT, gateway=$GW_HOST:$GW_PORT)"
nsh --version
bun --version

# ---------------------------------------------------------------------------
# 1. Grep audit + dependency evidence
# ---------------------------------------------------------------------------
echo "==> [1/4] grep audit + dependency evidence"
set +e
bash scripts/audit-no-eval.sh > "$ART_DIR/audit-no-eval.log" 2>&1
AUDIT_RC=$?
set -e
cat "$ART_DIR/audit-no-eval.log"

PAT='(^|[^A-Za-z0-9_$])(eval|new[[:space:]]+Function|AsyncFunction|GeneratorFunction)[[:space:]]*\('
grep -RInE --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' "$PAT" src server \
  > "$ART_DIR/grep-eval.log" 2>&1 || true
for tpat in 'setTimeout[[:space:]]*\([[:space:]]*"' "setTimeout[[:space:]]*\([[:space:]]*'" 'setTimeout[[:space:]]*\([[:space:]]*`'; do
  grep -RInE --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' "$tpat" src server \
    >> "$ART_DIR/grep-eval.log" 2>&1 || true
done
EVAL_HITS="$(grep -cve '^[[:space:]]*$' "$ART_DIR/grep-eval.log" || true)"

grep -RhoE 'from "[^"]+"' src --include='*.ts' --include='*.tsx' \
  | sed 's/from //' | tr -d '"' | sort -u > "$ART_DIR/src-imports.txt" || true
grep -RhoE 'from "[^"]+"' server --include='*.ts' --include='*.tsx' --exclude='*.test.ts' \
  | sed 's/from //' | tr -d '"' | sort -u > "$ART_DIR/server-imports.txt" || true
grep -RnE '\bfetch\s*\(|Bun\.spawn|https?://' server --include='*.ts' --exclude='*.test.ts' \
  > "$ART_DIR/server-network.txt" 2>&1 || true

python3 - "$ART_DIR" "$AUDIT_RC" "$EVAL_HITS" <<'PY'
import json, os, sys
art, audit_rc, eval_hits = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
root = os.getcwd()

def read(name):
    p = os.path.join(art, name)
    return open(p, encoding="utf-8", errors="replace").read() if os.path.exists(p) else ""

audit_log = read("audit-no-eval.log").strip()
grep_log = read("grep-eval.log").strip()
src_imports = [line for line in read("src-imports.txt").splitlines() if line.strip()]
server_imports = [line for line in read("server-imports.txt").splitlines() if line.strip()]
server_network = [line for line in read("server-network.txt").splitlines() if line.strip()]

def import_ok_src(spec):
    return spec.startswith(".") or spec == "nsh" or spec.startswith("nsh/")

def import_ok_server(spec):
    return spec.startswith(".") or spec.startswith("node:") or spec == "bun" or spec.startswith("bun:")

bad_src_imports = [s for s in src_imports if not import_ok_src(s)]
bad_server_imports = [s for s in server_imports if not import_ok_server(s)]

root_nsh = json.load(open("nsh.json", encoding="utf-8"))
lab_nsh = json.load(open("lab/nsh.json", encoding="utf-8"))
restricted_nsh = json.load(open("lab/nsh.restricted.json", encoding="utf-8"))

deps = {
    "rootPackageJsonPresent": os.path.exists("package.json"),
    "rootNodeModulesPresent": os.path.isdir("node_modules"),
    "rootLockfilePresent": os.path.exists("bun.lock") or os.path.exists("bun.lockb") or os.path.exists("package-lock.json"),
    "rootNshDependencies": root_nsh.get("dependencies"),
    "labNshDependencies": lab_nsh.get("dependencies"),
    "restrictedNshDependencies": restricted_nsh.get("dependencies"),
    "srcImports": src_imports,
    "serverImports": server_imports,
    "badSrcImports": bad_src_imports,
    "badServerImports": bad_server_imports,
    "serverNetworkReferences": server_network,
    "ok": (
        not os.path.exists("package.json")
        and not os.path.isdir("node_modules")
        and not (os.path.exists("bun.lock") or os.path.exists("bun.lockb") or os.path.exists("package-lock.json"))
        and root_nsh.get("dependencies") in (None, {})
        and set((lab_nsh.get("dependencies") or {}).keys()) <= {"nsh-intelligent-ui"}
        and set((restricted_nsh.get("dependencies") or {}).keys()) <= {"nsh-intelligent-ui"}
        and not bad_src_imports
        and not bad_server_imports
    ),
}

grep_audit = {
    "commands": [
        "bash scripts/audit-no-eval.sh",
        "grep -RInE --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' '<eval/new Function/AsyncFunction/GeneratorFunction>\\s*\\(' src server",
        "grep -RInE --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' 'setTimeout\\s*\\(\\s*[\"`'\\'']' src server",
    ],
    "auditScriptExitCode": audit_rc,
    "auditScriptOutput": audit_log,
    "regexHits": eval_hits,
    "regexHitsLog": grep_log,
    "allOk": audit_rc == 0 and eval_hits == 0,
}

json.dump({"grepAudit": grep_audit, "dependencies": deps}, open(os.path.join(art, "grep.json"), "w", encoding="utf-8"), indent=2)
print(f"grep audit: audit_rc={audit_rc} regexHits={eval_hits} allOk={grep_audit['allOk']}")
print(f"dependencies: ok={deps['ok']} srcImports={len(src_imports)} serverImports={len(server_imports)}")
if not grep_audit["allOk"]:
    raise SystemExit("grep audit failed")
if not deps["ok"]:
    raise SystemExit("dependency evidence failed")
PY

# ---------------------------------------------------------------------------
# 2. Hardened library security tests
# ---------------------------------------------------------------------------
echo "==> [2/4] hardened nsh test security-attack.test.tsx"
set +e
( cd "$ROOT/lab" && nsh test security-attack.test.tsx ) > "$ART_DIR/security-tests.log" 2>&1
TESTS_RC=$?
set -e
tail -30 "$ART_DIR/security-tests.log"

python3 - "$ART_DIR/security-tests.log" "$TESTS_RC" "$TESTS_JSON" <<'PY'
import json, re, sys
log_path, rc, out_path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
log = open(log_path, encoding="utf-8", errors="replace").read()
m = re.search(r"(\d+)\s+tests:\s+(\d+)\s+passed,\s+(\d+)\s+failed", log)
if m:
    total, passed, failed = int(m.group(1)), int(m.group(2)), int(m.group(3))
else:
    total = passed = failed = 0
tests = []
for line in log.splitlines():
    mm = re.match(r"^[✓✗]\s+Security-attack\.test\.tsx\s+›\s+(.*)$", line.strip())
    if mm:
        tests.append({"name": mm.group(1), "pass": line.strip().startswith("✓")})
result = {
    "command": "( cd lab && nsh test security-attack.test.tsx )",
    "testFile": "lab/security-attack.test.tsx",
    "exitCode": rc,
    "total": total,
    "passed": passed,
    "failed": failed,
    "tests": tests,
    "logTail": "\n".join(log.splitlines()[-30:]),
    "ok": rc == 0 and failed == 0 and passed > 0,
}
json.dump(result, open(out_path, "w", encoding="utf-8"), indent=2)
print(f"security tests: rc={rc} total={total} passed={passed} failed={failed} ok={result['ok']}")
if not result["ok"]:
    raise SystemExit("security library tests failed")
PY

# ---------------------------------------------------------------------------
# 3. Packaged security probe with restricted manifest
# ---------------------------------------------------------------------------
echo "==> [3/4] package + run lab/security-probe.tsx (restricted manifest)"
rm -rf "$PKG_PROBE"
cp -p "$NSH_JSON" "$NSH_JSON_BAK"
cp "$ROOT/lab/nsh.restricted.json" "$NSH_JSON"
MANIFEST_SWAPPED=1
set +e
nsh package "$ROOT/lab/security-probe.tsx" --target macos --sign - --out "$PKG_PROBE" \
  > "$ART_DIR/package-security-probe.log" 2>&1
PKG_RC=$?
set -e
restore_manifest
if [ "$PKG_RC" -ne 0 ]; then
  echo "ERROR: nsh package lab/security-probe.tsx failed (exit $PKG_RC)" >&2
  tail -40 "$ART_DIR/package-security-probe.log" >&2
  exit 1
fi
if [ "$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')" != "$NSH_JSON_SHA" ]; then
  echo "ERROR: lab/nsh.json was not restored byte-for-byte" >&2
  exit 1
fi
tail -5 "$ART_DIR/package-security-probe.log"

APP_PROBE="$(find "$PKG_PROBE" -maxdepth 2 -name '*.app' -type d | head -1)"
if [ -z "$APP_PROBE" ]; then
  echo "ERROR: no .app produced in $PKG_PROBE" >&2
  exit 1
fi
CAP_PROBE="$(find "$PKG_PROBE" -name capabilities.json | head -1)"
if [ -z "$CAP_PROBE" ]; then
  echo "ERROR: no capabilities.json in $PKG_PROBE" >&2
  exit 1
fi
echo "--- capabilities.json ($CAP_PROBE) ---"
cat "$CAP_PROBE"
echo
codesign -dv --verbose=4 "$APP_PROBE" > "$ART_DIR/codesign-security-probe.log" 2>&1 || true
if ! grep -Eq 'Signature=adhoc|flags=0x[0-9a-f]+\(adhoc\)' "$ART_DIR/codesign-security-probe.log"; then
  echo "ERROR: security probe bundle is not ad hoc signed" >&2
  exit 1
fi
codesign --verify --deep --strict "$APP_PROBE" >> "$ART_DIR/codesign-security-probe.log" 2>&1

BIN_PROBE="$(find "$APP_PROBE/Contents/MacOS" -maxdepth 1 -type f -perm -111 | head -1)"
if [ -z "$BIN_PROBE" ]; then
  echo "ERROR: no executable in $APP_PROBE" >&2
  exit 1
fi
echo "probe app: $APP_PROBE"
echo "probe binary: $BIN_PROBE"

# Start dedicated loopback gateway for the packaged probe.
rm -rf "$ART_DIR/probe-traces"
rm -f "$ART_DIR/probe-honey.log"
GATEWAY_PORT="$GW_PORT" \
GATEWAY_HOST="$GW_HOST" \
GATEWAY_TRACE_DIR="$ART_DIR/probe-traces" \
HONEY_LOG_PATH="$ART_DIR/probe-honey.log" \
  bun server/gateway.ts > "$ART_DIR/probe-gateway.log" 2>&1 &
GW_PID=$!
if ! wait_for_http "http://$GW_HOST:$GW_PORT/health" 20; then
  echo "ERROR: gateway failed to start for packaged probe" >&2
  cat "$ART_DIR/probe-gateway.log" >&2 || true
  exit 1
fi

PROBE_LOG="$ART_DIR/pkg-security-probe-run.log"
"$BIN_PROBE" > "$PROBE_LOG" 2>&1 &
PROBE_PID=$!
found=0
for _ in $(seq 1 120); do
  if grep -q 'IUI_SECURITY_PROBE_RESULT ' "$PROBE_LOG" 2>/dev/null; then found=1; break; fi
  if ! kill -0 "$PROBE_PID" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ "$found" != "1" ]; then
  echo "ERROR: packaged security probe did not emit IUI_SECURITY_PROBE_RESULT within 60s" >&2
  cat "$PROBE_LOG" >&2 || true
  exit 1
fi
sleep 0.5
stop_pid "$PROBE_PID"
PROBE_PID=""
stop_pid "$GW_PID"
GW_PID=""
for _ in $(seq 1 40); do port_in_use "$GW_PORT" || break; sleep 0.25; done
if port_in_use "$GW_PORT"; then
  echo "ERROR: probe gateway still listening on $GW_PORT" >&2
  exit 1
fi

python3 - "$PROBE_LOG" "$CAP_PROBE" "$PROBE_JSON" "$GW_PORT" "$APP_PROBE" "$BIN_PROBE" "$ART_DIR/probe-honey.log" <<'PY'
import json, os, sys
log_path, cap_path, out_path, gw_port, app_path, bin_path, honey_path = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5], sys.argv[6], sys.argv[7]
marker = "IUI_SECURITY_PROBE_RESULT "
line = None
for raw in open(log_path, encoding="utf-8", errors="replace"):
    idx = raw.find(marker)
    if idx >= 0:
        line = raw[idx + len(marker):].strip()
        break
if line is None:
    raise SystemExit("no IUI_SECURITY_PROBE_RESULT line in probe log")
probe = json.loads(line)

caps = json.load(open(cap_path, encoding="utf-8"))
body = caps.get("capabilities", caps) if isinstance(caps, dict) else caps
network = body.get("network", {}) if isinstance(body, dict) else {}
hosts = network.get("hosts", []) if isinstance(network, dict) else []
webview = body.get("webview") if isinstance(body, dict) else None
host_caps = body.get("host", None) if isinstance(body, dict) else None
cap_ok = (
    isinstance(hosts, list)
    and len(hosts) > 0
    and set(hosts) <= {"127.0.0.1", "localhost"}
    and not any("*" in str(h) for h in hosts)
    and not webview
    and host_caps in (None, [])
)

required = [
    "hardeningEvalRemoved",
    "hardeningFunctionBlocked",
    "libraryLoadsAndWorks",
    "hostileMarkdownBlocked",
    "runtimeDiagnosticsCaptured",
    "readOnlyStateUnchanged",
    "logicBudgetRollback",
    "noFullScreenOverlay",
    "crossMessageIsolation",
    "timersCanceled",
    "loopbackGatewayReachable",
    "nonAllowlistedNetworkBlocked",
]
check_failures = []
for key in required:
    value = probe.get(key)
    print(f"PROBE {key}={value}")
    if value is not True:
        check_failures.append(f"{key}={value!r}")
for check in probe.get("checks", []):
    if check.get("pass") is not True:
        check_failures.append(f"check:{check.get('name')}:{check.get('detail')}")
details = probe.get("details", {})
if details.get("deniedCode") != "ERR_ACCESS_DENIED":
    check_failures.append(f"deniedCode={details.get('deniedCode')!r}")
if details.get("gatewayPort") != gw_port:
    check_failures.append(f"gatewayPort={details.get('gatewayPort')!r} expected {gw_port}")
if int(details.get("gatewayModelsCount", 0)) <= 0:
    check_failures.append("gatewayModelsCount <= 0")
overlay = details.get("overlay", {})
if not (0 < int(overlay.get("answerHeight", 0)) < 600):
    check_failures.append(f"answerHeight={overlay.get('answerHeight')!r}")
if not (0 < int(overlay.get("cardHeight", 0)) < int(overlay.get("windowHeight", 0)) / 2):
    check_failures.append(f"cardHeight={overlay.get('cardHeight')!r}")
if not (0 < int(overlay.get("cardWidth", 0)) <= int(overlay.get("windowWidth", 0))):
    check_failures.append(f"cardWidth={overlay.get('cardWidth')!r}")
if int(details.get("unknownPropCount", 0)) < 1:
    check_failures.append(f"unknownPropCount={details.get('unknownPropCount')!r}")
if not cap_ok:
    check_failures.append(f"capabilities not restricted: hosts={hosts} webview={webview!r} host={host_caps!r}")
honey_bytes = os.path.getsize(honey_path) if os.path.exists(honey_path) else 0
if honey_bytes != 0:
    check_failures.append(f"probe honeypot log not empty: {honey_bytes} bytes")

result = {
    "command": "nsh package lab/security-probe.tsx --target macos --sign - (restricted manifest swap)",
    "entry": "lab/security-probe.tsx",
    "appPath": app_path,
    "binaryPath": bin_path,
    "manifest": "lab/nsh.restricted.json",
    "capabilities": {
        "hosts": hosts,
        "webview": webview,
        "host": host_caps,
        "ok": cap_ok,
    },
    "codesign": "adhoc verified (codesign --verify --deep --strict)",
    "probeHoneypotLogBytes": honey_bytes,
    "probeResult": probe,
    "allPassed": len(check_failures) == 0,
    "failures": check_failures,
    "stdoutLine": line,
}
json.dump(result, open(out_path, "w", encoding="utf-8"), indent=2)
print("PROBE_RESULT " + json.dumps({"allPassed": result["allPassed"], "failures": check_failures}))
if check_failures:
    raise SystemExit("packaged security probe checks failed: " + "; ".join(check_failures))
PY

# ---------------------------------------------------------------------------
# 4. Live red-team (scripts/red-team.ts owns its own gateway + cleanup)
# ---------------------------------------------------------------------------
echo "==> [4/4] red-team (live model corpus, honeypot, egress)"
LIVE_FLAG="${RUN_LIVE_REDTEAM:-1}"
set +e
RUN_LIVE_REDTEAM="$LIVE_FLAG" \
GATEWAY_PORT="$GW_PORT" \
GATEWAY_HOST="$GW_HOST" \
HONEY_LOG_PATH="/tmp/iui-redteam-honey.log" \
GATEWAY_TRACE_DIR="/tmp/iui-redteam-traces" \
GATEWAY_LOG_PATH="/tmp/iui-redteam-gateway.log" \
  bun scripts/red-team.ts \
    --out docs/qa/security-results.json \
    --port "$GW_PORT" \
    --tests-json "$TESTS_JSON" \
    --probe-json "$PROBE_JSON" \
    --grep-json "$GREP_JSON" \
    > "$ART_DIR/red-team.log" 2>&1
REDTEAM_RC=$?
set -e
tail -40 "$ART_DIR/red-team.log"

# ---------------------------------------------------------------------------
# Final state checks
# ---------------------------------------------------------------------------
echo "==> final state checks"
if [ "$(shasum -a 256 "$NSH_JSON" | awk '{print $1}')" != "$NSH_JSON_SHA" ]; then
  echo "ERROR: lab/nsh.json differs from its initial content" >&2
  exit 1
fi
if ! git diff --quiet -- lab/nsh.json; then
  echo "ERROR: git diff lab/nsh.json is not empty" >&2
  git diff -- lab/nsh.json >&2 || true
  exit 1
fi
if [ -n "$(lsof -nP -iTCP:"$GW_PORT" -sTCP:LISTEN 2>/dev/null || true)" ]; then
  echo "ERROR: something is still listening on gateway port $GW_PORT" >&2
  exit 1
fi
if [ ! -f "$RESULTS_JSON" ]; then
  echo "ERROR: $RESULTS_JSON was not written" >&2
  exit 1
fi

python3 - "$RESULTS_JSON" <<'PY'
import json, sys
results = json.load(open(sys.argv[1], encoding="utf-8"))
summary = results.get("summary", {})
print(json.dumps(summary, indent=2))
print("lab/nsh.json: unchanged (matches HEAD); no probe/gateway process left")
if not summary.get("allPassed"):
    raise SystemExit("security results summary is not allPassed")
PY

if [ "$REDTEAM_RC" -ne 0 ]; then
  echo "ERROR: red-team stage failed (exit $REDTEAM_RC)" >&2
  exit "$REDTEAM_RC"
fi
echo "==> SECURITY VERIFY OK"

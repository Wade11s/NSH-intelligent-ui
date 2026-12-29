#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> audit-no-eval"
bash scripts/audit-no-eval.sh

echo "==> nsh check (lab)"
(cd lab && nsh check --format json .) | bun scripts/check-nsh-warnings.ts

echo "==> nsh build (lab)"
nsh build lab/App.tsx

echo "==> nsh test (lab, hardened headless)"
(cd lab && nsh test)

echo "==> nsh check (examples/host-demo)"
(cd examples/host-demo && nsh check --format json .) | bun scripts/check-nsh-warnings.ts

echo "==> nsh build (examples/host-demo)"
(cd examples/host-demo && nsh build App.tsx)

echo "==> nsh test (examples/host-demo)"
(cd examples/host-demo && nsh test)

echo "==> bun test (server)"
bun test server

echo "==> nsh check (website/player)"
(cd website/player && nsh check --format json .) | bun scripts/check-nsh-warnings.ts

echo "==> bun test (website)"
bun test website

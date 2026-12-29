#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

status=0
PAT='(^|[^A-Za-z0-9_$])(eval|new[[:space:]]+Function|AsyncFunction|GeneratorFunction)[[:space:]]*\('
TIMEOUT_PAT_1='setTimeout[[:space:]]*\([[:space:]]*"'
TIMEOUT_PAT_2="setTimeout[[:space:]]*\([[:space:]]*'"
TIMEOUT_PAT_3='setTimeout[[:space:]]*\([[:space:]]*`'

for dir in src server website; do
  [ -d "$dir" ] || continue
  if grep -RInE --exclude-dir=.nsh --exclude-dir=node_modules --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' "$PAT" "$dir"; then
    echo "audit-no-eval: forbidden dynamic code in $dir" >&2
    status=1
  fi
  for pat in "$TIMEOUT_PAT_1" "$TIMEOUT_PAT_2" "$TIMEOUT_PAT_3"; do
    if grep -RInE --exclude-dir=.nsh --exclude-dir=node_modules --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' "$pat" "$dir"; then
      echo "audit-no-eval: string setTimeout in $dir" >&2
      status=1
    fi
  done
done

if [ "$status" -ne 0 ]; then
  exit 1
fi
echo "audit-no-eval: ok"

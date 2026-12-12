#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
open -g -a 'Grok Bot' || echo 'Grok Bot could not open. Check Guardian status.'
base=http://localhost:3010
function open_family_line() {
  until curl -fsS "$base/health" >/dev/null 2>&1; do sleep 1; done
  open "$base/grandma"
  echo "Private dashboard: $base/"
  if curl -fsS "$base/call-url" | grep -q 'https://'; then return; fi
  exec node scripts/phone-link.js 3010
}
if curl -fsS "$base/health" >/dev/null 2>&1; then
  open_family_line
else
  open_family_line &
  helper=$!
  trap 'kill "$helper" 2>/dev/null || true' EXIT
  ./start-local.command
fi

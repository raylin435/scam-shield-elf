#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "Private experiment. Use a voice-required invitation. Profiles expire on exit."
[[ -d node_modules ]] || npm ci
exec npm run demo

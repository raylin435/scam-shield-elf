#!/bin/bash
# Asks for the three remaining values and saves each straight into the
# "scam-shield" 1Password Environment. What you type is hidden and is never
# printed, logged or written to disk.
#
#   bash scripts/fill-secrets.sh

set -uo pipefail
ENVIRONMENT="scam-shield"

save() {
  # $1 = entry name; the value arrives on stdin
  python3 -c 'import json,sys; print(json.dumps({"value": sys.stdin.read()}))' \
    | op environment secret edit "$1" - --environment "$ENVIRONMENT" >/dev/null 2>&1
}

echo
echo "Scam-Shield Elf setup: 3 values, saved to 1Password."
echo "Nothing you type will appear on screen. Press Return after each one."
echo

# 1. Twilio Auth Token
while true; do
  read -r -s -p "1/3  Paste the Twilio Auth Token: " token; echo
  token="$(printf '%s' "$token" | tr -d '[:space:]')"
  if [[ "$token" =~ ^[0-9a-fA-F]{32}$ ]]; then
    printf '%s' "$token" | save TWILIO_AUTH_TOKEN && echo "     Saved." && break
    echo "     Could not save to 1Password. Approve the 1Password prompt and try again."
  else
    echo "     That does not look like an Auth Token (32 letters and digits). Try again."
  fi
done
unset token

# 2. Family safe word
while true; do
  read -r -s -p "2/3  Type the family safe word (three plain words): " word; echo
  read -r -s -p "     Type it again to confirm: " again; echo
  if [[ "$word" != "$again" ]]; then echo "     Those did not match. Try again."; continue; fi
  if [[ $(printf '%s' "$word" | wc -w) -lt 2 ]]; then echo "     Use at least two words. Try again."; continue; fi
  printf '%s' "$word" | save FAMILY_SAFE_WORD && echo "     Saved." && break
  echo "     Could not save to 1Password. Approve the 1Password prompt and try again."
done
unset word again

# 3. Grandma's phone
while true; do
  read -r -s -p "3/3  Type Grandma's phone, like +14155551234: " phone; echo
  phone="$(printf '%s' "$phone" | tr -d ' ()-.')"
  if [[ "$phone" =~ ^[0-9]{10}$ ]]; then phone="+1$phone"; fi
  if [[ "$phone" =~ ^\+[0-9]{10,15}$ ]]; then
    printf '%s' "$phone" | save GRANDMA_PHONE && echo "     Saved (number ending ${phone: -2})." && break
    echo "     Could not save to 1Password. Approve the 1Password prompt and try again."
  else
    echo "     Use the form +14155551234. Try again."
  fi
done
unset phone

echo
echo "All three values are in 1Password. Go back to the chat and say: done"

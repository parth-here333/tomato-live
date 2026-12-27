#!/usr/bin/env bash
# Run only after confirming the local key's own project is unbilled in AI Studio.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${1:-} == --confirmed-free-tier ]] || { echo "Confirm the key's Free Tier project first."; exit 2; }
remote=(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -i "$HOME/Downloads/tomato-live-key.pem" ubuntu@13.202.220.157)
node --env-file=.env scripts/verify-support.js --confirmed-free-tier
# The key travels only on SSH stdin. Refuse to overwrite an existing provider key.
node --env-file=.env -e 'const k=process.env.GEMINI_API_KEY.trim();if(!/^[\w.=+\/-]{20,200}$/.test(k))process.exit(1);console.log(k)' |
  "${remote[@]}" 'set -eu
cd /home/ubuntu/tomato-live
umask 077
grep -qx AI_ENABLED=false .env.production
if grep -q "^GEMINI_API_KEY=." .env.production; then exit 1; fi
read -r key
test -n "$key"
backup=$(mktemp .env.before-ai.XXXXXXXX)
cp -p .env.production "$backup"
candidate=$(mktemp .env.ai.XXXXXXXX)
grep -vE "^(AI_ENABLED|GEMINI_API_KEY|GEMINI_MODEL)=" .env.production > "$candidate"
printf "\nAI_ENABLED=true\nGEMINI_MODEL=gemini-3.5-flash-lite\nGEMINI_API_KEY=%s\n" "$key" >> "$candidate"
unset key
mv "$candidate" .env.production
compose() { sudo docker compose --env-file .env.production -f compose.production.yaml up -d --no-build --no-deps --wait app; }
if ! compose; then cp -p "$backup" .env.production; compose; exit 1; fi'
node scripts/deployment-smoke.js https://13.202.220.157 --public-demo --gemini
"${remote[@]}" 'sudo docker logs --since 4m tomato-live-eval-app-1 2>&1 | grep -E "^\\{\"event\":\"support_tools\"" | tail -2'

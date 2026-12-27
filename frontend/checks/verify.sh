#!/bin/bash
set -eu
export NODE_ENV=development ENABLE_EVAL_ENDPOINTS=true ENABLE_LOCAL_DEMO=true AI_ENABLED=false PORT=3127
node --env-file=.env src/server.js &
api=$!
node --env-file=.env src/workers/dispatch.js &
worker=$!
trap 'kill "$api" "$worker" || true; wait' EXIT
sleep 2
kill -0 "$api"
node frontend/checks/live.ts "$@"

#!/bin/sh

export OMEGA_HOME=${OMEGA_HOME:-"$HOME/.omega"}
restarts=0
while :; do
  npm run crew
  code=$?
  if [ "$code" -eq 0 ]; then
    exit 0
  fi
  npx tsx src/log/supervisor.ts "$code"
  restarts=$((restarts + 1))
  if [ "$restarts" -ge 20 ]; then
    npm run crew -- --handover-only
    exit 1
  fi
  sleep 60
done

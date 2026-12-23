#!/bin/sh

trap 'trap "" INT TERM; kill 0; exit 130' INT TERM
trap '' HUP
export OMEGA_HOME=${OMEGA_HOME:-"$HOME/.omega"}
restarts=0
while :; do
  started=$(date +%s)
  node --import tsx src/main.ts &
  crew_pid=$!
  wait "$crew_pid"
  code=$?
  if [ "$code" -eq 0 ]; then
    exit 0
  fi
  if [ "$code" -eq 2 ] || [ "$code" -eq 3 ] || [ "$code" -eq 130 ] || [ "$code" -eq 143 ]; then
    exit "$code"
  fi
  npx tsx src/log/supervisor.ts "$code" &
  wait "$!"
  ended=$(date +%s)
  if [ $((ended - started)) -gt 600 ]; then restarts=0; fi
  restarts=$((restarts + 1))
  if [ "$restarts" -ge 20 ]; then
    node --import tsx src/main.ts --handover-only
    exit 1
  fi
  sleep 60 &
  wait "$!"
done

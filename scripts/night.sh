#!/bin/sh
# A night that survives crashes: starts `nightcrew run` again until it finishes. Takes the same arguments.
trap '' HUP
restarts=0
until .venv/bin/nightcrew run "$@"; do
  code=$?
  # 2: setup or model problem, 3: already running, 130 and 143: you stopped it.
  case $code in 2 | 3 | 130 | 143) exit "$code" ;; esac
  restarts=$((restarts + 1))
  [ "$restarts" -ge 20 ] && exit 1
  echo "crew exited $code; starting it again in a minute"
  sleep 60
done

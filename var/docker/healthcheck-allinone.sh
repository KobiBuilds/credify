#!/bin/sh
set -eu

curl -fsS --max-time 3 http://127.0.0.1:4000/api/health >/dev/null
curl -fsS --max-time 3 http://127.0.0.1:4100/health >/dev/null
curl -fsS --max-time 3 http://127.0.0.1:5000/api/health >/dev/null

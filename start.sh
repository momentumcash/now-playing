#!/bin/sh
# Linux / macOS: run ./start.sh to start Now Playing (opens in your browser).
cd "$(dirname "$0")" || exit 1
exec python3 server.py "$@"

#!/usr/bin/env bash
# Annoy Me updater wrapper (Linux / macOS).
# Run it after `git pull`: makes sure Node.js 26+ is available (scripts/ensure-node.sh — same
# nvm-aware check as install.sh), then hands over to scripts/update.mjs, which stops the
# service, installs dependencies when package-lock.json changed, rebuilds the app, hands runtime
# files back to the service user on sudo runs, starts the service again and health-checks it.
#
# Usage:
#   ./update.sh              (per-user systemd service / launchd LaunchAgent, or no service)
#   sudo ./update.sh         (system-wide systemd service / launchd LaunchDaemon)
#   ./update.sh --help

nvm use 26 # May need to be updated

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/ensure-node.sh
. scripts/ensure-node.sh

exec node scripts/update.mjs "$@"

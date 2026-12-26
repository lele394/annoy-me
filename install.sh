#!/usr/bin/env bash
# Annoy Me installer wrapper (Linux / macOS).
# Makes sure Node.js 26+ is available (scripts/ensure-node.sh — installs the latest LTS with nvm
# when the current node is missing or older and nvm is installed). Then hands over to
# scripts/install.mjs, which:
#   installs dependencies → creates .env (VAPID keys, ORIGIN, BODY_SIZE_LIMIT) → creates the
#   database → builds the app → registers and starts it as a service (systemd / launchd).
# To update an existing install after `git pull`, use ./update.sh (stops, rebuilds, restarts).
#
# Usage:
#   ./install.sh --origin https://annoy.example.com
#   ./install.sh --help
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/ensure-node.sh
. scripts/ensure-node.sh

exec node scripts/install.mjs "$@"

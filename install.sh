#!/usr/bin/env bash
# Annoy Me installer wrapper (Linux / macOS).
# Checks for Node.js 26+, then hands over to scripts/install.mjs, which:
#   installs dependencies → creates .env (VAPID keys, ORIGIN, BODY_SIZE_LIMIT) → creates the
#   database → builds the app → registers and starts it as a service (systemd / launchd).
#
# Usage:
#   ./install.sh --origin https://annoy.example.com
#   ./install.sh --help
set -euo pipefail

MIN_NODE_MAJOR=26

cd "$(dirname "${BASH_SOURCE[0]}")"

if ! command -v node >/dev/null 2>&1; then
	echo "Node.js ${MIN_NODE_MAJOR}+ is required, but 'node' was not found on PATH." >&2
	echo >&2
	echo "Install it first, for example:" >&2
	echo "  Debian / Ubuntu:  curl -fsSL https://deb.nodesource.com/setup_${MIN_NODE_MAJOR}.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
	echo "  macOS (Homebrew): brew install node@${MIN_NODE_MAJOR}" >&2
	echo "  or download it from https://nodejs.org/en/download" >&2
	exit 1
fi

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
if [ "${NODE_MAJOR}" -lt "${MIN_NODE_MAJOR}" ]; then
	echo "Node.js ${MIN_NODE_MAJOR}+ is required, but v${NODE_VERSION} is first on PATH ($(command -v node))." >&2
	echo "Upgrade Node.js (e.g. 'nvm install ${MIN_NODE_MAJOR} && nvm use ${MIN_NODE_MAJOR}'), then run ./install.sh again." >&2
	exit 1
fi

exec node scripts/install.mjs "$@"

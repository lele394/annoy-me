#!/usr/bin/env bash
# Annoy Me installer wrapper (Linux / macOS).
# Makes sure Node.js 26+ is available — if the current node is missing or older and nvm is
# installed, it installs the latest LTS with nvm, switches to it and makes it the nvm default
# (`nvm alias default 'lts/*'`). Then hands over to scripts/install.mjs, which:
#   installs dependencies → creates .env (VAPID keys, ORIGIN, BODY_SIZE_LIMIT) → creates the
#   database → builds the app → registers and starts it as a service (systemd / launchd).
#
# Usage:
#   ./install.sh --origin https://annoy.example.com
#   ./install.sh --help
set -euo pipefail

MIN_NODE_MAJOR=26
NVM_DEFAULT_ALIAS='lts/*'

cd "$(dirname "${BASH_SOURCE[0]}")"

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }

# ---------------------------------------------------------------------------------------------
# Node helpers
# ---------------------------------------------------------------------------------------------

node_version_of() {
	"$1" -p 'process.versions.node' 2>/dev/null || true
}

# True when the `node` currently on PATH exists and is at least MIN_NODE_MAJOR.
node_is_supported() {
	local bin version major
	bin="$(command -v node 2>/dev/null || true)"
	[ -n "${bin}" ] && [ -x "${bin}" ] || return 1
	version="$(node_version_of "${bin}")"
	major="${version%%.*}"
	[ -n "${major}" ] && [ "${major}" -ge "${MIN_NODE_MAJOR}" ] 2>/dev/null
}

# version_greater A B — true when dot-separated version A is numerically greater than B.
version_greater() {
	awk -v a="$1" -v b="$2" 'BEGIN {
		split(a, x, "."); split(b, y, ".");
		for (i = 1; i <= 4; i++) {
			if ((x[i] + 0) > (y[i] + 0)) exit 0;
			if ((x[i] + 0) < (y[i] + 0)) exit 1;
		}
		exit 1;
	}'
}

# Put a node binary's directory first on PATH (and forget bash's command lookup cache).
prepend_node() {
	local dir
	dir="$(dirname "$1")"
	export PATH="${dir}:${PATH}"
	hash -r 2>/dev/null || true
}

# Highest Node >= MIN_NODE_MAJOR already installed in an nvm directory, if any.
find_supported_node_in_nvm() {
	local nvm_dir="$1" bin version major best="" best_version=""
	for bin in "${nvm_dir}"/versions/node/v*/bin/node; do
		[ -x "${bin}" ] || continue
		version="$(node_version_of "${bin}")"
		[ -n "${version}" ] || continue
		major="${version%%.*}"
		[ "${major}" -ge "${MIN_NODE_MAJOR}" ] 2>/dev/null || continue
		if [ -z "${best_version}" ] || version_greater "${version}" "${best_version}"; then
			best="${bin}"
			best_version="${version}"
		fi
	done
	[ -n "${best}" ] && printf '%s' "${best}"
}

# ---------------------------------------------------------------------------------------------
# nvm
# ---------------------------------------------------------------------------------------------

# Load nvm-sh into this shell. Works when `nvm` is already a function/command, or when nvm is
# installed in the usual places (NVM_DIR, ~/.nvm, XDG config, system-wide/Homebrew prefixes).
load_nvm() {
	if command -v nvm >/dev/null 2>&1; then
		return 0
	fi
	local dir script rc
	for dir in \
		"${NVM_DIR:-}" \
		"${HOME:-}/.nvm" \
		"${XDG_CONFIG_HOME:-${HOME:-}/.config}/nvm" \
		/usr/local/share/nvm \
		/usr/local/opt/nvm \
		/opt/homebrew/opt/nvm \
		/home/linuxbrew/.linuxbrew/opt/nvm
	do
		[ -n "${dir}" ] || continue
		script="${dir}/nvm.sh"
		[ -s "${script}" ] || continue
		# nvm.sh is not nounset-safe on every version; source it with strict flags relaxed.
		set +u
		set +e
		# shellcheck disable=SC1090
		. "${script}"
		rc=$?
		set -e
		set -u
		if [ "${rc}" -eq 0 ] && command -v nvm >/dev/null 2>&1; then
			return 0
		fi
	done
	return 1
}

# Install the latest LTS with the loaded nvm, use it in this shell and make it the nvm default.
install_lts_with_nvm() {
	local current
	current="$(node -v 2>/dev/null || echo 'not installed')"
	say "Node.js ${MIN_NODE_MAJOR}+ is required, but the current node is ${current} — installing the latest LTS with nvm…"
	if ! nvm install --lts; then
		warn "nvm could not install the latest LTS (see the output above)."
		return 1
	fi
	# nvm install --lts already selects the new version in this shell; make it explicit and
	# make it the default for future shells too.
	nvm use --lts >/dev/null 2>&1 || true
	if nvm alias default "${NVM_DEFAULT_ALIAS}" >/dev/null 2>&1; then
		say "nvm default alias set to ${NVM_DEFAULT_ALIAS} (Node $(node -v 2>/dev/null || echo '?'))"
	else
		warn "Could not set the nvm default alias — run: nvm alias default \"${NVM_DEFAULT_ALIAS}\""
	fi
	hash -r 2>/dev/null || true
	if ! node_is_supported; then
		warn "nvm's latest LTS is Node $(node -v 2>/dev/null || echo '?'), which is still below Node ${MIN_NODE_MAJOR}."
		warn "Install a newer Node explicitly and make it the default, e.g.: nvm install ${MIN_NODE_MAJOR} && nvm alias default ${MIN_NODE_MAJOR}"
		return 1
	fi
	return 0
}

sudo_user_home() {
	local home=""
	if command -v getent >/dev/null 2>&1; then
		home="$(getent passwd "${SUDO_USER}" 2>/dev/null | cut -d: -f6 || true)"
	fi
	if [ -z "${home}" ]; then
		home="$(eval echo "~${SUDO_USER}" 2>/dev/null || true)"
	fi
	printf '%s' "${home}"
}

# Run a command as $SUDO_USER (we are root here, so no password is needed).
run_as_sudo_user() {
	if command -v sudo >/dev/null 2>&1; then
		sudo -u "${SUDO_USER}" -H -- "$@"
	elif command -v runuser >/dev/null 2>&1; then
		runuser -u "${SUDO_USER}" -- "$@"
	else
		return 1
	fi
}

# Make sure a supported Node is first on PATH. Uses nvm when the available node is missing or
# older than MIN_NODE_MAJOR (set -e is relaxed in callers via `if ! ensure_node`).
ensure_node() {
	# Under sudo the service runs as $SUDO_USER, so prefer that user's nvm Node: a Node under
	# /root/.nvm could not be executed by the service user.
	if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
		local current_bin root_home usable_current home nvm_dir bin
		current_bin="$(command -v node 2>/dev/null || true)"
		root_home="$(eval echo '~root' 2>/dev/null || echo /root)"
		usable_current=0
		if [ -n "${current_bin}" ] && node_is_supported; then
			case "${current_bin}" in
				"${root_home}"/*) ;; # only root can run it — the service user cannot
				*) usable_current=1 ;;
			esac
		fi
		if [ "${usable_current}" -eq 0 ]; then
			home="$(sudo_user_home)"
			nvm_dir="${home}/.nvm"
			if [ -n "${home}" ] && [ -s "${nvm_dir}/nvm.sh" ]; then
				bin="$(find_supported_node_in_nvm "${nvm_dir}" || true)"
				if [ -z "${bin}" ]; then
					say "Installing the latest LTS with nvm as ${SUDO_USER} (no usable Node ${MIN_NODE_MAJOR}+ found)…"
					if run_as_sudo_user env "NVM_DIR=${nvm_dir}" bash -c '. "$NVM_DIR/nvm.sh" && nvm install --lts && nvm alias default "lts/*"'; then
						bin="$(find_supported_node_in_nvm "${nvm_dir}" || true)"
					else
						warn "nvm could not install the latest LTS for ${SUDO_USER}."
					fi
				fi
				if [ -n "${bin}" ]; then
					prepend_node "${bin}"
					say "Using Node $(node_version_of "${bin}") from ${SUDO_USER}'s nvm (${bin})"
					if node_is_supported; then
						return 0
					fi
				fi
			fi
		fi
	fi

	if node_is_supported; then
		return 0
	fi

	if load_nvm && install_lts_with_nvm; then
		return 0
	fi
	return 1
}

# ---------------------------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------------------------

if ! ensure_node; then
	if command -v node >/dev/null 2>&1; then
		warn "Node.js ${MIN_NODE_MAJOR}+ is required, but $(node -v 2>/dev/null) is first on PATH ($(command -v node))."
	else
		warn "Node.js ${MIN_NODE_MAJOR}+ is required, but 'node' was not found on PATH."
	fi
	warn ""
	warn "Install it first, for example:"
	warn "  nvm (https://github.com/nvm-sh/nvm):  nvm install --lts && nvm alias default 'lts/*'"
	warn "  Debian / Ubuntu:  curl -fsSL https://deb.nodesource.com/setup_${MIN_NODE_MAJOR}.x | sudo -E bash - && sudo apt-get install -y nodejs"
	warn "  macOS (Homebrew): brew install node@${MIN_NODE_MAJOR}"
	warn "  or download it from https://nodejs.org/en/download"
	if ! command -v nvm >/dev/null 2>&1; then
		warn ""
		warn "nvm was not found on this machine — install it from https://github.com/nvm-sh/nvm and run ./install.sh again."
	fi
	exit 1
fi

exec node scripts/install.mjs "$@"

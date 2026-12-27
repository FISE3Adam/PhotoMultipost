#!/usr/bin/env bash
# Raccourci de "scripts/pf postiz …" : trouve Node puis lance scripts/pipeline.mjs.
#   scripts/postiz.sh [start|stop|restart|status|logs|backup|restore] [options]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"

# Un terminal non interactif (lancement depuis Windows) ne charge pas nvm.
node_bin="$(command -v node || true)"
if [[ -z "$node_bin" ]]; then
  node_bin="$(find "${NVM_DIR:-$HOME/.nvm}/versions/node" -maxdepth 3 -path '*/bin/node' 2>/dev/null | sort -V | tail -1)"
fi
if [[ -z "$node_bin" ]]; then
  echo "Erreur : Node.js est introuvable (version 20 ou plus récente)." >&2
  exit 10
fi

exec "$node_bin" "$SCRIPT_DIR/pipeline.mjs" "$@"

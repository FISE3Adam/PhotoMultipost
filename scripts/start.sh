#!/usr/bin/env bash
# Raccourci de "scripts/pf postiz start" : peut être exécuté ou sourcé
# (source scripts/start.sh) sans fermer ni modifier le terminal.
bash "$(dirname "${BASH_SOURCE[0]:-$0}")/postiz.sh" start "$@"

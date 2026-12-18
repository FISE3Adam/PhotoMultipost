#!/bin/bash
# Conservé pour compatibilité : délègue au lanceur unique.
# Démarre Docker Desktop si besoin, puis "docker compose up -d --wait"
# (sans "down" préalable -> redémarrage à chaud rapide) et affiche l'URL.
exec "$(dirname "$(readlink -f "$0")")/postiz.sh" start "$@"

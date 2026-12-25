#!/usr/bin/env bash
# Lancement/arrêt de la pile Postiz en une commande.
#   scripts/postiz.sh [start|stop|restart|status|logs]   (défaut : start)
#   COMPOSE_ARGS="--profile debug" scripts/postiz.sh     -> ajoute temporal-ui / admin-tools
# "start" ne fait PAS de "down" : les conteneurs déjà à jour restent en place
# (redémarrage à chaud) et l'URL s'affiche dès que tous les healthchecks sont OK.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$STACK_DIR"

LOCAL_URL="http://localhost:4007"

# Docker Desktop : installation pour tous les utilisateurs, ou pour un seul.
docker_desktop_exe() {
  local exe
  for exe in "${DOCKER_DESKTOP_EXE:-}" \
    "/mnt/c/Program Files/Docker/Docker/Docker Desktop.exe" \
    /mnt/c/Users/*/AppData/Local/Programs/DockerDesktop/"Docker Desktop.exe"; do
    if [[ -n "$exe" && -f "$exe" ]]; then
      wslpath -w "$exe"
      return
    fi
  done
  return 1
}

compose_args=()
if [[ -n "${COMPOSE_ARGS:-}" ]]; then
  read -r -a compose_args <<< "$COMPOSE_ARGS"
fi

dc() {
  docker compose ${compose_args[@]+"${compose_args[@]}"} "$@"
}

ensure_docker() {
  if docker info >/dev/null 2>&1; then
    return 0
  fi

  local exe
  if command -v cmd.exe >/dev/null 2>&1 && exe="$(docker_desktop_exe)"; then
    echo "Starting Docker Desktop…"
    (cd /mnt/c && cmd.exe /c start "" "$exe") >/dev/null 2>&1 || true
  fi

  local waited=0
  while ! docker info >/dev/null 2>&1; do
    if (( waited >= 120 )); then
      echo "Error: Docker daemon did not become ready within 120s." >&2
      return 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

resolve_url() {
  if [[ -n "${POSTIZ_URL:-}" ]]; then
    printf '%s\n' "$POSTIZ_URL"
    return
  fi

  local env_file="$STACK_DIR/.env"
  if [[ -r "$env_file" ]]; then
    local line
    line="$(grep -m1 -E '^[[:space:]]*FRONTEND_URL=' "$env_file" || true)"
    if [[ -n "$line" ]]; then
      line="${line#*=}"
      line="${line%$'\r'}"
      line="${line#\"}"
      line="${line%\"}"
      line="${line#\'}"
      line="${line%\'}"
      if [[ -n "$line" ]]; then
        printf '%s\n' "$line"
        return
      fi
    fi
  fi

  printf '%s\n' "$LOCAL_URL"
}

report_failure() {
  dc ps || true
  local unhealthy
  unhealthy="$(dc ps --format '{{.Service}} {{.Health}}' 2>/dev/null | awk '$2 == "unhealthy" {print $1}')" || true
  if [[ -n "$unhealthy" ]]; then
    local svc
    while IFS= read -r svc; do
      [[ -n "$svc" ]] && dc logs --tail=50 "$svc" || true
    done <<< "$unhealthy"
  fi
}

wait_stack() {
  local start_ts=$SECONDS
  if dc up -d --wait --wait-timeout 300 --remove-orphans; then
    local elapsed=$((SECONDS - start_ts))
    echo "Ready in ${elapsed}s -> $(resolve_url)"
    echo "On this computer: $LOCAL_URL"
  else
    report_failure
    return 1
  fi
}

cmd="${1:-start}"
if [[ $# -gt 0 ]]; then
  shift
fi

case "$cmd" in
  start)
    ensure_docker
    wait_stack
    ;;
  stop)
    dc stop
    ;;
  restart)
    dc restart
    wait_stack
    ;;
  status)
    dc ps
    ;;
  logs)
    dc logs -f --tail=100 "$@"
    ;;
  *)
    echo "Usage: $(basename "$0") {start|stop|restart|status|logs}" >&2
    exit 1
    ;;
esac

#!/usr/bin/env bash
# Deploys Skill Scope on the VPS as the deploy user (docs/dev/deploy.md). Bash 3.2 compatible.
# Its own messages are fixed `deploy: …` lines; Docker and Compose print image, container and network
# names and states, never environment values. It discards the edge proxy's output, which can name
# other sites. A caller's argument is never printed back.
set -euo pipefail
umask 077

SKILL_SCOPE_DIR="${SKILL_SCOPE_DIR:-/home/deploy/skill-scope}"
EDGE_SITES_DIR="${EDGE_SITES_DIR:-/home/deploy/edge/sites}"
DOCKER_DATA_DIR="${DOCKER_DATA_DIR:-$HOME/.local/share/docker}"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/$(id -u)/docker.sock}"

EDGE=edge-caddy-1
CADDY_ARGS=(--config /etc/caddy/Caddyfile --adapter caddyfile)
BASE_DOMAIN=94.72.126.118.sslip.io
IMAGE_REPO=skill-scope-web
MIN_FREE_KB=10485760 # 10 GB
SHA_RE='^[0-9a-f]{40}$'
PR_RE='^[1-9][0-9]{0,8}$'

fail() {
  echo "deploy: $2" >&2
  exit "$1"
}

usage() {
  fail 2 'usage: deploy.sh url|load|up <environment> [<commit SHA> [<PR number>]]'
}

check_env() {
  [ "$1" = production ] || [ "$1" = preview ] || fail 2 'unknown environment'
}

check_sha() {
  [[ $1 =~ $SHA_RE ]] || fail 2 'not a commit SHA'
}

check_pr() {
  [[ $1 =~ $PR_RE ]] || fail 2 'not a PR number'
}

project_of() {
  if [ "$1" = production ]; then echo skill-scope; else echo "skill-scope-$1"; fi
}

host_of() {
  if [ "$1" = production ]; then echo "skill-scope.$BASE_DOMAIN"; else echo "$1.skill-scope.$BASE_DOMAIN"; fi
}

web_alias_of() {
  echo "$(project_of "$1")-web"
}

site_file_of() {
  echo "$EDGE_SITES_DIR/$(project_of "$1").caddy"
}

site_text() {
  printf '# Skill Scope %s: written by deploy.sh (docs/dev/deploy.md)\n%s {\n\treverse_proxy %s:3000\n}\n' \
    "$1" "$(host_of "$1")" "$(web_alias_of "$1")"
}

# Takes the environment's lock, waiting up to 10 minutes; the EXIT trap releases it.
lock() {
  local dir="$SKILL_SCOPE_DIR/$1.lock" tries=0
  until mkdir "$dir" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 300 ] || fail 1 'another deploy holds the lock'
    sleep 2
  done
  LOCK_DIR="$dir"
  trap 'rmdir "$LOCK_DIR"' EXIT
}

# Runs caddy validate, then reload, in the edge; their output can name other sites, so it is discarded.
validate_edge() {
  docker exec "$EDGE" caddy validate "${CADDY_ARGS[@]}" >/dev/null 2>&1
}

reload_edge() {
  docker exec "$EDGE" caddy reload "${CADDY_ARGS[@]}" >/dev/null 2>&1
}

# Puts the previous site file back, or removes the new one when there was none.
restore_site() {
  if [ -f "$1.prev" ]; then mv "$1.prev" "$1"; else rm -f "$1"; fi
}

record_image() { # <env folder> <SHA>: appends the SHA unless it is already the last line
  local last=''
  [ -f "$1/images" ] && last="$(tail -n 1 "$1/images")"
  [ "$last" = "$2" ] || printf '%s\n' "$2" >>"$1/images"
}

remove_images() { # <images file> <SHA to keep or ''>
  local sha
  [ -f "$1" ] || return 0
  while IFS= read -r sha; do
    [ -n "$sha" ] && [ "$sha" != "$2" ] || continue
    docker image rm "$IMAGE_REPO:$sha" </dev/null >/dev/null 2>&1 || true
  done <"$1"
}

compose() { # <env> <docker compose arguments…>
  local env="$1" dir="$SKILL_SCOPE_DIR/$1"
  shift
  docker compose --project-name "$(project_of "$env")" --project-directory "$dir" \
    --file "$dir/compose.yaml" "$@"
}

cmd_load() {
  local env="$1" sha="$2" free
  lock "$env"
  free="$(df -Pk "$DOCKER_DATA_DIR" | awk 'NR == 2 { print $4 }')"
  [ "${free:-0}" -ge "$MIN_FREE_KB" ] || fail 1 'less than 10 GB free for Docker'
  docker load
  docker image inspect "$IMAGE_REPO:$sha" >/dev/null 2>&1 || fail 1 'image not loaded'
  mkdir -p "$SKILL_SCOPE_DIR/$env"
  record_image "$SKILL_SCOPE_DIR/$env" "$sha"
}

# Preview only: when the preview holds another PR (or its record is missing) and compose has run
# there, stops it and drops its database volume; then records <PR>. The record is never printed.
switch_pr() { # <SHA> <PR>
  local dir="$SKILL_SCOPE_DIR/preview" held=''
  [ -f "$dir/pr" ] && held="$(cat "$dir/pr")"
  if [ -f "$dir/app.env" ] && [ "$held" != "$2" ]; then
    WEB_ALIAS="$(web_alias_of preview)"
    export IMAGE_SHA="$1" WEB_ALIAS
    compose preview down --volumes --remove-orphans || fail 1 'the preview database was not emptied'
    echo 'deploy: the preview now holds another PR; its database was emptied'
  fi
  printf '%s\n' "$2" >"$dir/pr.new"
  mv "$dir/pr.new" "$dir/pr"
}

cmd_up() {
  local env="$1" sha="$2" pr="$3" dir="$SKILL_SCOPE_DIR/$1" site password
  lock "$env"
  docker image inspect "$IMAGE_REPO:$sha" >/dev/null 2>&1 || fail 1 'image not loaded'
  [ "$env" = production ] || switch_pr "$sha" "$pr"

  if [ ! -f "$dir/app.env" ]; then
    password="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
    {
      printf 'POSTGRES_PASSWORD=%s\n' "$password"
      printf 'AUTH_SECRET=%s\n' "$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
      printf 'DATABASE_URL=postgres://skill_scope:%s@skill-scope-db:5432/skill_scope\n' "$password"
    } >"$dir/app.env.new"
    chmod 600 "$dir/app.env.new"
    mv "$dir/app.env.new" "$dir/app.env"
  fi

  record_image "$dir" "$sha"

  WEB_ALIAS="$(web_alias_of "$env")"
  export IMAGE_SHA="$sha" WEB_ALIAS
  if ! compose "$env" up --detach --wait --wait-timeout 300 --remove-orphans; then
    compose "$env" ps || true
    fail 1 'the app did not become healthy'
  fi

  remove_images "$dir/images" "$sha"
  printf '%s\n' "$sha" >"$dir/images"

  site="$(site_file_of "$env")"
  if [ -f "$site" ] && [ "$(cat "$site"; echo x)" = "$(site_text "$env"; echo x)" ]; then
    return 0
  fi
  [ -f "$site" ] && cp "$site" "$site.prev"
  site_text "$env" >"$site.new"
  chmod 644 "$site.new"
  mv "$site.new" "$site"
  if ! validate_edge; then
    restore_site "$site"
    fail 1 'the edge config did not validate; nothing was reloaded'
  fi
  if ! reload_edge; then
    restore_site "$site"
    fail 1 'the edge did not reload'
  fi
  rm -f "$site.prev"
}

main() {
  local command="${1-}"
  local max
  case "$command" in
    url) max=2 ;;
    load) max=3 ;;
    up) max=3 ;;
    *) usage ;;
  esac
  check_env "${2-}"
  [ "$command $2" = 'up preview' ] && max=4
  [ "$#" -le "$max" ] || usage
  case "$command" in
    url) echo "https://$(host_of "$2")" ;;
    load)
      check_sha "${3-}"
      cmd_load "$2" "$3"
      ;;
    up)
      check_sha "${3-}"
      if [ "$2" = preview ]; then
        check_pr "${4-}"
        cmd_up "$2" "$3" "$4"
      else
        cmd_up "$2" "$3" ''
      fi
      ;;
  esac
}

main "$@"

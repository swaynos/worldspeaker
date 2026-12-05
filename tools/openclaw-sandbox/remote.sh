#!/usr/bin/env bash
set -euo pipefail

# Host identity stays in the caller's SSH configuration, never in this project.
action=${1:?Usage: bash remote.sh build|up|check|down SSH_HOST RUN_ID}
host=${2:?SSH host required}
run=${3:?Run ID required}
[[ "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$ ]] || exit 2
[[ "$run" =~ ^[a-z0-9][a-z0-9-]{0,47}$ ]] || exit 2
name="worldspeaker-sandbox-$run"
image="$name:local"
label="org.worldspeaker.sandbox"
root=$(cd "$(dirname "$0")" && pwd)
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "$@"; }

case "$action" in
  build)
    tar -C "$root" -cf - Dockerfile start.mjs |
      remote "docker build --label $label=$run -t $image -"
    ;;
  up)
    # Docker refuses an existing name; an uncertain previous run is never replaced.
    remote "docker run -d --name $name --label $label=$run --init --restart=no --cap-drop=ALL --security-opt=no-new-privileges --memory=2g --cpus=2 --pids-limit=256 --log-opt max-size=10m --log-opt max-file=2 $image"
    ;;
  check)
    remote "docker inspect --format 'State={{.State.Status}} Health={{.State.Health.Status}} PublishedPorts={{json .HostConfig.PortBindings}}' $name && docker exec $name openclaw --version && docker exec $name openclaw health --json"
    ;;
  down)
    # Check ownership before destructive actions. No prune, force-image removal,
    # host filesystem deletion, or operations on resources from other runs.
    remote "set -eu
if docker container inspect $name >/dev/null 2>&1; then
  test \"\$(docker inspect --format '{{index .Config.Labels \"$label\"}}' $name)\" = '$run'
  docker rm -f -v $name
fi
if docker image inspect $image >/dev/null 2>&1; then
  test \"\$(docker image inspect --format '{{index .Config.Labels \"$label\"}}' $image)\" = '$run'
  docker image rm $image
fi
test -z \"\$(docker ps -aq --filter label=$label=$run)\"
test -z \"\$(docker image ls -q --filter label=$label=$run)\"
echo SANDBOX_REMOVED"
    ;;
  *) echo "Unknown action: $action" >&2; exit 2 ;;
esac

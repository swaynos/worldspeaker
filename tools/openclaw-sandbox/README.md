# Disposable remote OpenClaw sandbox

Run from the repository root. Requires local Bash, tar, SSH, and access to a
remote Linux Docker engine. The remote host is an invocation parameter; this
project does not manage its inventory, SSH configuration, or other services.

```sh
HOST=<docker-ssh-host>
RUN=oc-test-$(date -u +%Y%m%d%H%M%S)
bash tools/openclaw-sandbox/remote.sh build "$HOST" "$RUN"
bash tools/openclaw-sandbox/remote.sh up "$HOST" "$RUN"
bash tools/openclaw-sandbox/remote.sh check "$HOST" "$RUN"
```

Allow startup to finish before checking. `check` performs an authenticated
OpenClaw gateway health RPC, prints the installed version and Docker health,
and returns nonzero if the gateway cannot be reached. Docker checks readiness
every 30 seconds, with a 90-second startup allowance. `up` returning a container
ID alone is not readiness. If startup fails, inspect the named container before
retrying; `up` never replaces an existing container.

The image installs OpenClaw 2026.10.8 on Node 24.22.1. Transitive npm and Debian
dependencies are resolved at build time: this is a development sandbox, not a
reproducible candidate-release environment.

## Isolation and access

- A fresh config, random gateway token, workspace and session store are created
  inside the container. No host directory, Docker socket, existing OpenClaw
  installation, or provider credential is mounted.
- Runs as the image's unprivileged `node` user, with dropped capabilities,
  no privilege escalation, 2 CPUs, 2 GiB memory, and bounded Docker logs.
- The gateway listens on container loopback. No ports are published; outbound
  network access is available. Use `docker exec` over SSH for administration:

  ```sh
  ssh "$HOST" "docker exec worldspeaker-sandbox-$RUN openclaw health --json"
  ssh -t "$HOST" "docker exec -it worldspeaker-sandbox-$RUN sh"
  ```

- No provider is authenticated and no model inference is performed by this
  recipe. Configure test-only credentials privately inside the container when
  authorized. Never put them in build arguments, image layers, repository files,
  or shell command arguments.
- This recipe does not install the Worldspeaker companion or start Minecraft.
  A later integration test can copy the companion package and its private
  configuration into the sandbox, install it with OpenClaw, and run a disposable
  Minecraft container using `--network container:worldspeaker-sandbox-$RUN`.
  That shares loopback without exposing the companion listener. Both peers
  still require matching startup-bundle bytes, canonical credential paths,
  bindings and grants; networking alone does not establish compatibility.
  Track and remove any additional test containers separately before teardown.

## Cleanup

Save the host alias and run ID outside the repository until cleanup completes.
The container's writable layer holds all runtime data, including credentials.
Stopping alone does not delete it. Remove it and the run-specific image:

```sh
bash tools/openclaw-sandbox/remote.sh down "$HOST" "$RUN"
```

The command verifies ownership labels before deleting resources, removes the
container (including its writable state and anonymous volumes), removes the
run-specific image tag, and checks that no labeled container/image remains.
Success ends with `SANDBOX_REMOVED`. Repeating it after success is harmless.
No custom network or named volume is created. Shared base layers and Docker
build cache may remain; the script deliberately does not prune shared caches.
Runtime secrets never enter build cache.

For a single uninterrupted test shell, arrange cleanup even if a check fails:

```sh
trap 'bash tools/openclaw-sandbox/remote.sh down "$HOST" "$RUN"' EXIT
```

A trap cannot survive a killed shell, lost machine, or unreachable remote host.
After interruption, inspect the named container and explicitly run `down`;
do not infer cleanup from an SSH disconnect.

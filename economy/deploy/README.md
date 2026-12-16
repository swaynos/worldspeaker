# Private administration service

Use the packaged economy directory as WS_APP and its deploy/compose.yaml as the Compose file. Set WS_IMAGE to the immutable local Linux image ID, WS_NODE to the extracted Linux Node 24.22.1 directory, and WS_UID and WS_GID to the non-root service IDs. Set WS_BIND to the private interface and WS_PORT to a dedicated TCP port. Restrict reachability to the companion host. Use a separate Compose project. No service starts with the mod.

WS_ROOT is the operator workspace with valid config and a server-exported snapshot. WS_IDENTITY contains ca.pem, server.pem, server.key and client.sha256 (uppercase colon-separated client certificate SHA-256). Both directories require service ownership and mode 0700; identity files require 0600. Keep the client key on the companion host. Stop before rollback; restore the exact prior policy only after checking for intervening changes. Compose down retains bind-mounted state.

For isolated Linux verification run bash economy/test/standalone/check.sh with WS_IMAGE, WS_NODE and WS_APP set. The test uses the public fixture, fresh credentials and loopback only. Its test code is distributed separately.

Use `refresh` to build a draft from the current snapshot and operator configuration. Record the active hash using `recalculate` before switching. `recalculate` replays saved inputs only. Use `activate HASH` with the complete draft hash. A saved draft alone never enables assessment. After a prohibition, both directions are blocked immediately; refresh and activate to record the new policy. To roll back, stop writers, restore the matching inputs after checking for intervening changes, then activate the previous hash. Activation never restores or overrides a policy file.

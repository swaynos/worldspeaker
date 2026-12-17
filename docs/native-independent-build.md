# Native candidate: independent builds

Use the repository root. Both builds use the shared compatibility manifests, Unicode data, generators and tools/package-lock.json. Use Node 24.22.1 with npm for Minecraft builds and the private-file helper. Run the companion with Node 24.22.1 and stock OpenClaw 2026.12.4. For the isolated check, keep 24.22.1 on PATH and export WORLDSPEAKER_GATEWAY_NODE as the absolute path to the 24.22.1 executable. Run `npm ci --prefix tools --ignore-scripts --no-audit --no-fund` before either build. A cold build needs network access to package registries. Do not reuse generated output from a developer checkout.

## Minecraft

The companion directory can be absent. Install Eclipse Temurin 25.0.5.1+2-LTS, Gradle 9.8.2 (the wrapper JAR is absent), and Python 3.9 or later. Set JAVA_HOME and put gradle, python3 and node on PATH. On native macOS ARM64 run:

    node tools/unicode/generate-public-body-unicode.mjs --minecraft
    gradle --no-daemon --no-build-cache assembleProductionJar

Use build/libs/worldspeaker-0.1.0-dev.1.jar in the server mods directory alongside Fabric API 0.169.0+26.3 with Fabric Loader 0.20.1 and Minecraft 26.3. The production JAR task does not qualify a release. Do not use the local development override. A network build also needs Minecraft, Maven and Fabric repositories. Loom generates different ZIP order and timestamps on cold machines. The normalizer verifies the complete sorted archive against a digest derived from the previously approved macOS input. Gradle dependency verification remains strict. Investigate changed content before updating either digest.

## OpenClaw

The root Java src directory can be absent. Run `sh companion/native/build.sh`. This builds the native package, not the historical custom-host companion. The public native builder always disables the local-development override, even if the caller's build environment omits or misstates the candidate flag. Inspect the archived generated deployment facts rather than assuming the source workspace's test settings describe the package. Install the resulting companion/native/*.tgz into a clean prefix with `npm install --prefix <prefix> --ignore-scripts --no-fund --no-audit openclaw@2026.12.4 <absolute-tgz>` and register the installed @worldspeaker/openclaw-channel directory in plugins.load.paths. Allow worldspeaker, configure its account, explicit agent binding and characterCard. See native/characters/README.md under companion. Do not load the historical plugin alongside it.

Keep identical startup JSON on each host. For WSS set credentialFile to peer.key, place the same random peer key beside each copy, and set tlsListenAddress on the companion only. Place server.pem and server.key beside the companion copy. Use private directories (0700) and files (0600). Set -Dworldspeaker.ca=/absolute/path/to/ca.pem on the Java host. Match certificate identity to the endpoint. Keep deployment configuration outside the checkout.

## Verification limits

For the full cross-component Java regression suite, install the companion's
locked dependencies, generate contracts/Unicode data and run
`npm --prefix companion run build` before Gradle tests. Those tests execute the
real compiled `companion/dist/` fixtures. Their absence produces failures and
skips even when the separately buildable Minecraft package is valid. Do not
borrow generated fixtures from an older checkout.

The isolated Java harness needs the Minecraft runtime classpath, including game classes, plus StartupConfigTestFiles compiled separately. Gson alone is insufficient. It loads the installed mod JAR and contacts a stock gateway with a scripted provider. This is not Fabric gameplay or live provider verification. Preserve the normal full-project generated-output checks when packaging both components.

## Isolated verification on macOS

Use fresh clones of the same revision. Remove the companion directory from the Java build inputs and the root src directory from the plugin build inputs. Keep a third full checkout for cross-component tests. In a new private install directory, install the plugin and host as above; copy the built mod into mods/ and copy tools/native-check/* into the install directory. Set INSTALL to its absolute path. From the Minecraft checkout run:

    gradle --no-daemon -I tools/native-check/runtime.gradle fixtureRuntime -PfixtureClasspath="$INSTALL/classpath"
    mkdir "$INSTALL/test-support"
    "$JAVA_HOME/bin/javac" -cp "$INSTALL/mods/*:$(cat "$INSTALL/classpath")" -d "$INSTALL/test-support" src/test/java/org/worldspeaker/compat/StartupConfigTestFiles.java
    (cd "$INSTALL" && python3 verify.py)

Requires OpenSSL, Python 3, Node on PATH, and JAVA_HOME. Use only generated test identities; the harness starts a local gateway and scripted provider. Run npm run test:economy and gradle -PlocalDevelopment=true test --tests 'org.worldspeaker.economy.*' --tests '*OfferingConversationTest' from the full checkout after installing tools and generating contracts. Set WORLDSPEAKER_TEST_VOICE_JAR to the reviewed Voice Chat distribution; check test XML for skips. The Discord test uses synthetic command contexts, and the exchange tests use isolated containers, not player worlds.

The reconnect/provider fixture provisions its own owner-only memory directory and one-day test retention. It explicitly admits only its generated authenticated fixture player. A blank conversation allowlist is intentionally default-deny; do not bypass it to repair a fixture. The installed-package check covers TLS rejection, wrong-key/replay rejection, automatic Java reauthentication after a TCP drop, cancellation without late publication, and an exact request-scoped dimension response. Its provider is scripted, so this does not establish genuine inference or gameplay.

Run `sh tools/native-check/discord.sh` from the repository root after building the plugin. This installs the packaged command and stock Discord and OpenClaw 2026.12.4 in a temporary prefix. It exercises open and restricted guild-channel policies using synthetic interactions, a loopback mutual-TLS operator and disposable state. The registry scope import is internal to that pinned host build; review it on host upgrades. No Discord token is required.

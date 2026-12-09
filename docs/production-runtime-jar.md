# Portable production runtime JAR

Use `./gradlew assembleProductionJar` to build only the server runtime JAR.
This is an explicit alternative to local-development compilation and to full
candidate/release distribution assembly. It does not confer qualification,
support, or permission to deploy.

The route supports native macOS or Linux on x86-64/aarch64 **only when a
reviewed dependency lock exists for that platform**. Currently the repository
provides Linux x86-64 (`gradle.lockfile`) and macOS aarch64
(`gradle-lockfiles/macos-aarch64.lockfile`). Lock selection follows the actual
host, never the development-mode property. No OS spoofing is needed.

Use the manifest-pinned Temurin JVM **and compiler**, Gradle, Node, and npm.
Toolchain auto-download remains disabled, dependency locking stays enabled,
and Gradle's strict dependency verification remains the default. Provisioning
additional toolchains or dependencies is a separate operator decision.

Omit `localDevelopment`, or explicitly pass `-PlocalDevelopment=false`.
Production assembly refuses every other value, including `true`. The generated
`DeploymentFacts.LOCAL_DEVELOPMENT_ALLOWED` is a **String** with value `"false"`.
Only an explicit `-PlocalDevelopment=true` enables the existing development
compile/test route; it cannot authorize this production task.

The production task validates the deployment contract and checks the actual JAR
with the bounded server-only validator. Its final action repeats the server-only
check even if `-x verifyServerOnly` excluded the named verifier task, then uses
the pinned JDK's `javap -constants` to verify the actual packaged development
flag. Stale development-mode archives fail this final boundary check.

For evidence or parallel verification, isolate Gradle's user home, project cache,
build directory (via an init script setting `project.layout.buildDirectory`),
temporary directory, and npm cache. Use a fresh destination; do not run `clean`
or candidate distribution tasks against retained outputs. Offline operation
requires an already populated dependency and Fabric Loom cache. Gradle's
`GRADLE_RO_DEP_CACHE` points to the **parent of `modules-2`**, not `modules-2`
itself; copy other required caches to fresh isolated locations rather than
mutating the originals.

After assembly, run `node --test tools/compat/production-jar-build.test.mjs`.
For a relocated output, set `WORLDSPEAKER_PRODUCTION_TEST_JAR` to the fresh JAR;
`WORLDSPEAKER_TEST_GRADLE` can select the pinned cached Gradle executable, and
`WORLDSPEAKER_PRODUCTION_TEST_EVIDENCE` selects an existing evidence directory.
The tests retain disposable fixtures and subprocess receipts there.

`assembleCandidate` still requires Ubuntu 24.04 Linux x86-64. Release assembly
still requires the exact approved qualification evidence; a missing
`docs/qualification/COMPAT-01/approved.json` remains a refusal. Building a
production-mode JAR is not general release qualification.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyJar } from './verify-server-only.mjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const manifest = JSON.parse(readFileSync(join(repository, 'compatibility/deployment.json'), 'utf8'));
const artifact = resolve(process.env.WORLDSPEAKER_PRODUCTION_TEST_JAR ??
  join(repository, `build/libs/${manifest.mod.id}-${manifest.mod.version}.jar`));
const evidence = mkdtempSync(join(process.env.WORLDSPEAKER_PRODUCTION_TEST_EVIDENCE ?? tmpdir(), 'production-jar-build-'));
const gradle = process.env.WORLDSPEAKER_TEST_GRADLE ?? join(repository, 'gradlew');
const javaBin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin') : '';
let invocation = 0;

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, env: process.env, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024,
  });
  const prefix = join(evidence, String(++invocation).padStart(3, '0'));
  writeFileSync(`${prefix}.command.json`, `${JSON.stringify({ command, args, cwd }, null, 2)}\n`);
  writeFileSync(`${prefix}.stdout.log`, result.stdout ?? '');
  writeFileSync(`${prefix}.stderr.log`, result.stderr ?? '');
  writeFileSync(`${prefix}.result.json`, `${JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message })}\n`);
  assert.ifError(result.error);
  return { ...result, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

function fixture(label, { deployment = manifest, platformLocks = true } = {}) {
  const root = mkdtempSync(join(evidence, `${label}-`));
  for (const path of ['build.gradle', 'settings.gradle', 'gradle.properties', 'buildscript-gradle.lockfile',
    'gradle.lockfile', 'gradle', 'compatibility', 'tools/compat/verify-server-only.mjs']) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(repository, path), target, { recursive: true });
  }
  if (platformLocks) cpSync(join(repository, 'gradle-lockfiles'), join(root, 'gradle-lockfiles'), { recursive: true });
  writeFileSync(join(root, 'compatibility/deployment.json'), `${JSON.stringify(deployment, null, 2)}\n`);
  // Preserve canonical bytes unless this fixture intentionally tests a changed contract.
  if (deployment === manifest) cpSync(join(repository, 'compatibility/deployment.json'), join(root, 'compatibility/deployment.json'));
  writeFileSync(join(root, 'report-lock.init.gradle'),
    "gradle.projectsEvaluated { println('WS-TEST-LOCKFILE: ' + rootProject.dependencyLocking.lockFile.get().asFile) }\n");
  return root;
}

function build(root, args) {
  return run(gradle, ['--offline', '--no-daemon', '--console=plain', '--max-workers=1',
    '--project-cache-dir', join(root, '.gradle'), '-p', root, '-I', join(root, 'report-lock.init.gradle'),
    ...(process.env.JAVA_HOME ? [`-Dorg.gradle.java.installations.paths=${process.env.JAVA_HOME}`] : []), ...args], root);
}

function expectFailure(result, marker) {
  assert.notEqual(result.status, 0, `unexpected success; evidence=${evidence}`);
  assert.match(result.output, marker);
}

function installArtifact(root) {
  const jar = join(root, `build/libs/${manifest.mod.id}-${manifest.mod.version}.jar`);
  mkdirSync(dirname(jar), { recursive: true });
  cpSync(artifact, jar);
  return jar;
}

const isolatedBoundary = ['assembleProductionJar', '-x', 'jar', '-x', 'verifyServerOnly', '-x', 'validateDeploymentContract'];

test('fresh production artifact has the string false and passes the real server-only gate', () => {
  assert.ok(verifyJar(artifact).classes > 0);
  const listing = run('jar', ['tf', artifact], repository);
  assert.equal(listing.status, 0);
  assert.doesNotMatch(listing.stdout, /org\/worldspeaker\/administration\//,
    'the separate default-off administration artifact must not enter the native companion JAR');
  const result = run(join(javaBin, 'javap'), ['-constants', '-classpath', artifact,
    'org.worldspeaker.generated.DeploymentFacts'], repository);
  assert.equal(result.status, 0);
  assert.match(result.output, /public static final java\.lang\.String LOCAL_DEVELOPMENT_ALLOWED = "false";/);
});

test('explicit production task supports the native macOS graph and platform lock, without distribution tasks', () => {
  const result = build(fixture('portable-graph'), ['assembleProductionJar', '--dry-run']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /WS-PRODUCTION-JAR-BUILD-ENVIRONMENT:/);
  if (process.platform === 'darwin') assert.match(result.output, /WS-TEST-LOCKFILE: .*gradle-lockfiles\/macos-aarch64\.lockfile/);
  for (const task of ['generateDeploymentMetadata', 'compileJava', 'jar', 'validateDeploymentContract', 'verifyServerOnly', 'assembleProductionJar']) {
    assert.ok(result.output.includes(`:${task} SKIPPED`), `${task} missing from production graph`);
  }
  assert.doesNotMatch(result.output, /:(?:assembleCandidate|assembleRelease|packageCompanion|packageGodPreset|test) SKIPPED/);
});

test('metadata defaults to production false and only exact explicit development opt-in generates true', () => {
  const root = fixture('metadata');
  for (const [args, expected] of [[[], 'false'], [['-PlocalDevelopment=false'], 'false'],
    [['-PlocalDevelopment=TRUE'], 'false'], [['-PlocalDevelopment=true'], 'true']]) {
    const result = build(root, ['generateDeploymentMetadata', '--rerun-tasks', ...args]);
    assert.equal(result.status, 0, result.output);
    const source = readFileSync(join(root, 'build/generated/compatibility-sources/org/worldspeaker/generated/DeploymentFacts.java'), 'utf8');
    assert.ok(source.includes(`public static final String LOCAL_DEVELOPMENT_ALLOWED = "${expected}";`));
  }
});

test('production explicit false is supported', () => {
  const result = build(fixture('explicit-false'), ['assembleProductionJar', '-PlocalDevelopment=false', '--dry-run']);
  assert.equal(result.status, 0, result.output);
});

for (const value of ['true', 'TRUE', 'yes']) {
  test(`production refuses development property ${value} before any task, including abbreviated task selection`, () => {
    const result = build(fixture(`forbid-${value}`), ['assembleProductionJ', `-PlocalDevelopment=${value}`, '--dry-run']);
    expectFailure(result, /WS-PRODUCTION-JAR-DEVELOPMENT-FORBIDDEN/);
    assert.doesNotMatch(result.output, /:compileJava SKIPPED|> Task :/);
  });
}

test('portable build remains opt-in: ordinary unlabeled jar compilation retains the candidate platform guard', {
  skip: process.platform !== 'darwin' ? 'native macOS-specific default refusal' : false,
}, () => {
  expectFailure(build(fixture('ordinary-jar'), ['jar', '--dry-run']), /WS-LOCAL-DEV-LABEL-REQUIRED/);
});

test('explicit local-development compilation remains separate and labeled', {
  skip: process.platform !== 'darwin' ? 'native macOS-specific development label' : false,
}, () => {
  const result = build(fixture('development-only'), ['jar', '-PlocalDevelopment=true', '--dry-run']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /WS-LOCAL-DEV-ONLY: .* compile\/test tasks only, not a pinned candidate build\./);
  assert.doesNotMatch(result.output, /WS-PRODUCTION-JAR-PASS/);
});

test('unsupported pinned JDK version fails closed for the portable production route', () => {
  const deployment = structuredClone(manifest);
  deployment.target.java.runtimeVersion = '25.0.0+0-LTS';
  const result = build(fixture('wrong-jdk', { deployment }), ['assembleProductionJar', '--dry-run']);
  expectFailure(result, /WS-CANDIDATE-JAVA-RUNTIME-MISMATCH/);
  assert.match(result.output, /WS-CANDIDATE-TOOLCHAIN-RUNTIME-MISMATCH/);
});

test('unpinned Node is refused before production compilation', () => {
  const deployment = structuredClone(manifest);
  deployment.buildDependencies.helperNode = '0.0.0';
  expectFailure(build(fixture('wrong-node', { deployment }), ['assembleProductionJar', '--dry-run']),
    /WS-PRODUCTION-JAR-TOOL-MISMATCH: expected node 0\.0\.0/);
});

test('unpinned npm is refused before production compilation', () => {
  const deployment = structuredClone(manifest);
  deployment.openclaw.npm = '0.0.0';
  expectFailure(build(fixture('wrong-npm', { deployment }), ['assembleProductionJar', '--dry-run']),
    /WS-PRODUCTION-JAR-TOOL-MISMATCH: expected npm 0\.0\.0/);
});

test('unpinned Gradle is refused before production compilation', () => {
  const deployment = structuredClone(manifest);
  deployment.buildDependencies.gradle = '0.0.0';
  expectFailure(build(fixture('wrong-gradle', { deployment }), ['assembleProductionJar', '--dry-run']),
    /WS-PRODUCTION-JAR-GRADLE-MISMATCH/);
});

test('macOS requires its reviewed platform lock even in production mode', {
  skip: process.platform !== 'darwin' ? 'native macOS-specific platform lock' : false,
}, () => {
  expectFailure(build(fixture('missing-lock', { platformLocks: false }), ['assembleProductionJar', '--dry-run']),
    /WS-GRADLE-LOCKFILE-MISSING/);
});

test('production action rechecks the real archive even when verifyServerOnly is excluded', () => {
  const root = fixture('boundary-pass');
  installArtifact(root);
  const result = build(root, isolatedBoundary);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /WS-SERVER-ONLY-PASS/);
  assert.match(result.output, /WS-PRODUCTION-JAR-PASS:.*LOCAL_DEVELOPMENT_ALLOWED=false/);
  assert.doesNotMatch(result.output, /> Task :verifyServerOnly(?:\s|$)/);
});

test('production action rejects forbidden JAR content with verifier task excluded', () => {
  const root = fixture('boundary-forbidden-content');
  const jar = installArtifact(root);
  const content = join(root, 'content');
  mkdirSync(join(content, 'assets'), { recursive: true });
  writeFileSync(join(content, 'assets/forbidden.txt'), 'test fixture only\n');
  assert.equal(run(join(javaBin, 'jar'), ['--update', '--file', jar, '-C', content, 'assets/forbidden.txt'], root).status, 0);
  expectFailure(build(root, isolatedBoundary), /WS-SERVER-ONLY-REJECTED: custom-content-entry: entry=assets\/forbidden\.txt/);
});

test('production action rejects a stale development-true archive even when jar and generation are excluded', () => {
  const root = fixture('boundary-stale-development');
  const jar = installArtifact(root);
  const source = join(root, 'probe/org/worldspeaker/generated/DeploymentFacts.java');
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, 'package org.worldspeaker.generated; public final class DeploymentFacts { public static final String LOCAL_DEVELOPMENT_ALLOWED = "true"; }\n');
  const classes = join(root, 'probe-classes');
  assert.equal(run(join(javaBin, 'javac'), ['--release', '25', '-d', classes, source], root).status, 0);
  assert.equal(run(join(javaBin, 'jar'), ['--update', '--file', jar, '-C', classes,
    'org/worldspeaker/generated/DeploymentFacts.class'], root).status, 0);
  const result = build(root, isolatedBoundary);
  assert.match(result.output, /WS-SERVER-ONLY-PASS/);
  expectFailure(result, /WS-PRODUCTION-JAR-DEVELOPMENT-FLAG/);
});

test('portable production does not authorize candidate distributions on macOS', {
  skip: process.platform !== 'darwin' ? 'native macOS-specific candidate refusal' : false,
}, () => {
  expectFailure(build(fixture('candidate-refusal'), ['assembleCandidate', '-PlocalDevelopment=true', '--dry-run']),
    /WS-CANDIDATE-PLATFORM-MISMATCH: expected Ubuntu 24\.04 Linux x86-64/);
});

test('missing approved release evidence still refuses at the release action boundary', () => {
  const root = fixture('release-refusal');
  const result = build(root, ['assembleRelease', '-x', 'verifyReleaseCompatibility', '-x', 'validateDeploymentContract', '-x', 'validateApprovedQualification']);
  expectFailure(result, /WS-RELEASE-UNQUALIFIED/);
});

test.after(() => process.stdout.write(`Production-JAR regression evidence retained at ${evidence}\n`));

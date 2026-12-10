import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  activateWorkspace,
  assessFixtureChapter,
  assessWorkspace,
  buildWorkspace,
  createDerivationPrompt,
  diffWorkspace,
  importDerivationFile,
  importDerivationResponse,
  inspectWorkspace,
  replaySavedInput,
  restoreWorkspace,
  saveOwnerRule,
} from '../src/operator.mjs';
import { createEconomyServer } from '../src/server.mjs';
import { scenarioInput, spawnerComponents } from '../fixtures/scenarios.mjs';
import { loadOperatorConfig, prepareRuntimeRoot } from '../src/config.mjs';

const repository = path.resolve(new URL('../..', import.meta.url).pathname);
const defaultConfig = path.join(repository, 'economy', 'config');
const operatorCli = path.join(repository, 'economy', 'src', 'operator.mjs');

const IDs = {
  diamond: 'minecraft:diamond',
  diamondBlock: 'minecraft:diamond_block',
  dirt: 'minecraft:dirt',
  coarseDirt: 'minecraft:coarse_dirt',
  stone: 'minecraft:stone',
  source: 'minecraft:source',
  sourceA: 'minecraft:source_a',
  sourceB: 'minecraft:source_b',
  spawner: 'minecraft:spawner',
  product: 'minecraft:product',
  proposal: 'demo:moon_crystal',
  minecart: 'minecraft:minecart',
  commandBlock: 'minecraft:command_block',
  removed: 'minecraft:removed',
};

async function writeJson(file, value, mode = 0o600) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { mode });
}

function snapshot({ recipeInputCount = '1', conflict = false, omit = [] } = {}) {
  const ids = [
    ...Object.values(IDs),
  ].filter((id) => !omit.includes(id));
  const items = ids.map((id) => ({
    id,
    tags: [],
    ...(id === IDs.proposal ? { acquisition: 'SNAPSHOT_ACQUISITION_CANARY' } : {}),
  }));
  const recipes = [
    { id: 'minecraft:diamond_block', inputs: [{ id: IDs.diamond, count: '9' }], outputs: [{ id: IDs.diamondBlock, count: '1' }] },
    { id: 'minecraft:diamonds', inputs: [{ id: IDs.diamondBlock, count: '1' }], outputs: [{ id: IDs.diamond, count: '9' }] },
  ];
  if (conflict) {
    recipes.push(
      { id: 'minecraft:path_a', inputs: [{ id: IDs.sourceA, count: '1' }], outputs: [{ id: IDs.sourceB, count: '2' }] },
      { id: 'minecraft:path_b', inputs: [{ id: IDs.sourceB, count: '1' }], outputs: [{ id: IDs.sourceA, count: '1' }] },
    );
  } else if (!omit.includes(IDs.source) && !omit.includes(IDs.product)) {
    recipes.push({
      id: 'minecraft:work',
      inputs: [{ id: IDs.source, count: recipeInputCount }],
      outputs: [{ id: IDs.product, count: '1' }],
    });
  }
  return { schemaVersion: 1, items, recipes, coverage: [] };
}

async function writeSnapshot(root, options = {}) {
  const content = snapshot(options);
  await writeJson(path.join(root, 'snapshot.json'), content, 0o600);
  return content;
}

async function makeRuntime(t) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'worldspeaker-economy-'));
  const root = path.join(sandbox, 'runtime');
  await mkdir(root, { mode: 0o700 });
  await cp(defaultConfig, path.join(root, 'config'), { recursive: true });
  await mkdir(path.join(root, 'state'), { mode: 0o700 });
  await writeJson(path.join(root, 'config', 'taxonomy', 'base.json'), {
    schemaVersion: 1,
    families: [{ id: 'soil', members: [IDs.dirt, IDs.coarseDirt] }],
    classifications: [
      { id: IDs.dirt, categories: ['natural'] },
    ],
    nodes: [
      { id: 'material:soil', facet: 'material', label: 'Soil' },
      { id: 'material:earth', facet: 'material', label: 'Earth material' },
      { id: 'function:building', facet: 'function', label: 'Building material' },
      { id: 'acquisition:mining', facet: 'acquisition', label: 'Mining' },
      { id: 'production:crafting', facet: 'production', label: 'Crafting' },
      { id: 'progression:early-game', facet: 'progression', label: 'Early game' },
      { id: 'state:renewable', facet: 'state', label: 'Renewable' },
      { id: 'divine:earth', facet: 'divine', label: 'Earth affinity' },
    ],
    relations: [
      { type: 'is_a', from: IDs.dirt, to: 'material:soil' },
      { type: 'is_a', from: IDs.coarseDirt, to: 'material:soil' },
      { type: 'used_for', from: IDs.dirt, to: 'function:building' },
    ],
  });
  await writeJson(path.join(root, 'config', 'taxonomy', 'owner-extensions.json'), {
    schemaVersion: 1,
    families: [],
    classifications: [],
    nodes: [{ id: 'state:owner-observed', facet: 'state', label: 'Owner observed state' }],
    relations: [{ type: 'state_of', from: IDs.dirt, to: 'state:owner-observed' }],
  });
  await writeJson(path.join(root, 'config', 'taxonomy', 'generation-policy.json'), {
    schemaVersion: 1,
    mappings: [],
  });
  await writeJson(path.join(root, 'config', 'valuation', 'baseline.json'), {
    schemaVersion: 1,
    values: [
      { id: IDs.diamond, value: '1', fixed: true },
      { id: IDs.diamondBlock, value: '9', fixed: true },
      { id: IDs.dirt, value: '1/4096' },
      { id: IDs.coarseDirt, value: '1/2048' },
      { id: IDs.stone, value: '1/8192' },
      { id: IDs.source, value: '2', fixed: true },
      { id: IDs.sourceA, value: '2' },
      { id: IDs.sourceB, value: '3' },
      { id: IDs.spawner, components: spawnerComponents('minecraft:zombie'), value: '16' },
      { id: IDs.spawner, components: spawnerComponents('minecraft:pig'), value: '8' },
    ],
  });
  await writeJson(path.join(root, 'config', 'valuation', 'owner-rules.json'), {
    schemaVersion: 1,
    values: [{
      id: IDs.spawner,
      components: spawnerComponents('minecraft:pig'),
      quantity: '1',
      value: '12',
      influence: 'none',
    }],
    preferences: [],
  });
  const derivationPolicyPath = path.join(root, 'config', 'valuation', 'derivation-policy.json');
  const derivationPolicy = JSON.parse(await readFile(derivationPolicyPath, 'utf8'));
  derivationPolicy.acquisitionObservations = [
    {
      id: IDs.proposal,
      evidence: [
        'fixture:crystal-acquisition: 4 iron at 1/32 each + gold at 1/4 + processing 1/8 = 1/2',
      ],
    },
    { id: IDs.removed, evidence: ['PRIVATE_UNSELECTED_CONFIG_CANARY'] },
  ];
  await writeJson(derivationPolicyPath, derivationPolicy);
  await writeSnapshot(root);
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  return { root, sandbox };
}

async function makeScenarioRuntime(t, { reverseSnapshotArrays = false } = {}) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'worldspeaker-scenario-economy-'));
  const root = path.join(sandbox, 'runtime');
  const input = scenarioInput();
  const snapshotForLive = structuredClone(input.snapshot);
  if (reverseSnapshotArrays) {
    snapshotForLive.items.reverse();
    snapshotForLive.recipes.reverse();
  }
  await mkdir(root, { mode: 0o700 });
  await cp(defaultConfig, path.join(root, 'config'), { recursive: true });
  await mkdir(path.join(root, 'state'), { mode: 0o700 });
  await writeJson(path.join(root, 'snapshot.json'), snapshotForLive);
  await writeJson(path.join(root, 'config', 'taxonomy', 'base.json'), input.taxonomy);
  await writeJson(path.join(root, 'config', 'taxonomy', 'owner-extensions.json'), {
    schemaVersion: 1,
    families: [],
    classifications: [],
  });
  await writeJson(path.join(root, 'config', 'taxonomy', 'generation-policy.json'), {
    schemaVersion: 1,
    mappings: [],
  });
  await writeJson(path.join(root, 'config', 'valuation', 'baseline.json'), input.baseline);
  await writeJson(path.join(root, 'config', 'valuation', 'calculation-policy.json'), input.calculation);
  await writeJson(path.join(root, 'config', 'valuation', 'owner-rules.json'), input.rules);
  await writeJson(path.join(root, 'config', 'exchange', 'policy.json'), input.policy);
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  return { root, scenario: input };
}

function proposalResponse(prompt, id = IDs.proposal, components = undefined, classifications = []) {
  const value = {
    id,
    value: '7/3',
    evidence: [`${id} appears in the selected registry`],
    confidence: 0.7,
  };
  if (components) value.components = components;
  return JSON.stringify({
    ok: true,
    capability: 'model.run',
    transport: 'local',
    provider: 'openclaw-local',
    model: 'test-model',
    attempts: [],
    outputs: [{
      text: JSON.stringify({
        values: [value],
        classifications,
      }),
      mediaUrl: null,
    }],
  });
}

function cookieFrom(response) {
  const value = response.headers.get('set-cookie');
  assert.ok(value, 'successful token exchange must issue a private session cookie');
  return value.split(';', 1)[0];
}

async function authenticatedCookie(origin, server) {
  await server.ready;
  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('set-cookie'), null, 'static shell must not mint an operator session');
  const token = await readFile(server.uiAccessTokenPath, 'utf8');
  const response = await fetch(`${origin}/session`, {
    method: 'POST',
    headers: {
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });
  assert.equal(response.status, 200);
  return cookieFrom(response);
}

function entry(view, id) {
  return view.entries.find((item) => item.id === id);
}

test('default typed taxonomy nodes and directed relations pass the config schema unchanged', async (t) => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'worldspeaker-taxonomy-'));
  const root = path.join(sandbox, 'runtime');
  await mkdir(root, { mode: 0o700 });
  await cp(defaultConfig, path.join(root, 'config'), { recursive: true });
  await mkdir(path.join(root, 'state'), { mode: 0o700 });
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const config = await loadOperatorConfig(await prepareRuntimeRoot(root));
  assert.ok(config.taxonomyBase.nodes.some((node) => node.id === 'material:soil' && node.facet === 'material'));
  assert.ok(config.taxonomyBase.relations.some((relation) =>
    relation.type === 'is_a' && relation.from === 'minecraft:dirt' && relation.to === 'material:soil'));
});

test('bundled defaults load through strict JSON schemas and live CLI builds with the integrated engine', async (t) => {
  const { root } = await makeRuntime(t);
  const exchangePolicy = JSON.parse(await readFile(path.join(root, 'config', 'exchange', 'policy.json'), 'utf8'));
  assert.deepEqual(exchangePolicy.prohibitions[0].targets.items, [
    'minecraft:command_block',
    'minecraft:chain_command_block',
    'minecraft:repeating_command_block',
    'minecraft:command_block_minecart',
  ]);
  assert.equal(exchangePolicy.prohibitions.some((rule) => rule.targets.items?.includes('minecraft:minecart')), false);
  const command = spawnSync(process.execPath, [operatorCli, 'build', '--root', root], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(command.status, 0, command.stderr);
  const result = JSON.parse(command.stdout);
  assert.equal(result.mode, 'live');
  assert.ok(result.hash);
  assert.ok(result.inputHash);
  assert.ok(result.engineSourceHash);
  assert.equal(result.inputBundle.path, `inputs/${result.inputHash}.json`);
  assert.equal(entry(result, IDs.diamond).value, '1');
  assert.equal(entry(result, IDs.product).value, '2');
  assert.equal(entry(result, IDs.diamondBlock).value, '9');
  assert.ok(result.taxonomy.nodes.some((node) => node.id === 'material:soil'));
  assert.ok(result.taxonomy.nodes.some((node) => node.id === 'state:owner-observed'));
  assert.ok(result.taxonomy.relations.some((relation) =>
    relation.type === 'is_a' && relation.from === IDs.dirt && relation.to === 'material:soil'));
  assert.ok(result.taxonomy.relations.some((relation) =>
    relation.type === 'state_of' && relation.from === IDs.dirt && relation.to === 'state:owner-observed'));
  assert.ok(result.checks.recipeCycles.length > 0, 'the valid diamond conversion cycle remains diagnostic, not a build blocker');
  assert.equal(result.checks.recipeConflicts.length, 0);
  assert.ok(result.entries.some((item) => item.status === 'unknown' && item.value === null),
    'unpriced registry entries remain explicit unknowns while the build succeeds');
  for (const field of ['baselineValue', 'materialValue', 'divineAdjustment', 'effectiveValue', 'recipeIds', 'appliedRules']) {
    assert.ok(Object.hasOwn(entry(result, IDs.product), field), `engine entry carries ${field}`);
  }
  const spawners = result.entries.filter((item) => item.id === IDs.spawner);
  assert.equal(spawners.length, 3);
  assert.equal(new Set(spawners.map((item) => item.key)).size, 3);
  assert.ok(spawners.some((item) => item.value === '16' && item.key.includes('#')));
  assert.ok(spawners.some((item) => item.value === '12' && item.source === 'owner-rule'));
  const state = await lstat(path.join(root, 'state', 'catalogues', `${result.hash}.json`));
  assert.equal(state.mode & 0o077, 0, 'catalogue must be owner-only');
  const inputState = await lstat(path.join(root, 'state', 'inputs', `${result.inputHash}.json`));
  assert.equal(inputState.mode & 0o077, 0, 'immutable engine input must be owner-only');
  const activePath = path.join(root, 'state', 'active.json');
  await assert.rejects(lstat(activePath), { code: 'ENOENT' }, 'build must not activate');
  await activateWorkspace(root, result.hash);
  const originalReplay = await replaySavedInput(root, { hash: result.hash });
  assert.equal(originalReplay.hash, result.hash);
  assert.equal(originalReplay.activationCompatible, true);

  const baselinePath = path.join(root, 'config', 'valuation', 'baseline.json');
  const changedBaseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  changedBaseline.values.find((value) => value.id === IDs.dirt).value = '1/2048';
  await writeJson(baselinePath, changedBaseline);
  const historicalReplay = await replaySavedInput(root, { inputHash: result.inputHash });
  assert.equal(historicalReplay.hash, result.hash);
  assert.equal(historicalReplay.historical, true);
  assert.equal(historicalReplay.activationCompatible, false);
  assert.match(historicalReplay.activationIncompatibility, /Configuration/u);
  const replayCommand = spawnSync(process.execPath, [
    operatorCli, 'replay', '--root', root, '--input', result.inputHash,
  ], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(replayCommand.status, 0, replayCommand.stderr);
  assert.equal(JSON.parse(replayCommand.stdout).hash, result.hash);
  await assert.rejects(activateWorkspace(root, result.hash), /current configuration/u);

  const cataloguePath = path.join(root, 'state', 'catalogues', `${result.hash}.json`);
  const savedEnvelope = JSON.parse(await readFile(cataloguePath, 'utf8'));
  savedEnvelope.engineSourceHash = '0'.repeat(64);
  await writeJson(cataloguePath, savedEnvelope);
  await assert.rejects(replaySavedInput(root, { hash: result.hash }), /current engine source/u);
});

test('proposal prompt is bounded registry-only evidence, native response is saved privately and replayed without a provider', async (t) => {
  const { root } = await makeRuntime(t);
  const promptCommand = spawnSync(process.execPath, [
    operatorCli, 'derive-prompt', '--root', root, '--items', IDs.proposal,
  ], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(promptCommand.status, 0, promptCommand.stderr);
  assert.match(promptCommand.stdout, /fixture:crystal-acquisition/u);

  const prompt = await createDerivationPrompt(root, { itemIds: [IDs.proposal] });
  assert.match(prompt.prompt, /registryItems/u);
  assert.match(prompt.prompt, /Do not use or request private actor history/u);
  assert.match(prompt.prompt, /fixture:crystal-acquisition/u);
  assert.match(prompt.prompt, /allowedTaxonomy/u);
  for (const facet of ['material', 'function', 'acquisition', 'production', 'progression', 'state', 'divine']) {
    assert.match(prompt.prompt, new RegExp(`"${facet}"`, 'u'));
  }
  assert.doesNotMatch(prompt.prompt, /SNAPSHOT_ACQUISITION_CANARY/u);
  assert.doesNotMatch(prompt.prompt, /PRIVATE_UNSELECTED_CONFIG_CANARY/u);
  assert.doesNotMatch(prompt.prompt, /minecraft:stone/u);
  assert.deepEqual(prompt.itemIds, [IDs.proposal]);
  assert.ok(prompt.itemCount <= 2000);
  assert.equal(prompt.sourceSnapshotHash.length, 64);
  assert.equal(prompt.acquisitionObservationCount, 1);

  const inbox = path.join(root, 'state', 'inbox');
  await mkdir(inbox, { mode: 0o700 });
  const responsePath = path.join(inbox, 'openclaw-response.json');
  await writeFile(responsePath, proposalResponse(prompt), { mode: 0o600 });
  const result = await importDerivationFile(root, 'state/inbox/openclaw-response.json', { promptId: prompt.id });
  assert.equal(result.id, prompt.id);
  assert.equal(result.valueCount, 1);
  const proposalStat = await lstat(path.join(root, 'state', 'proposals', `${prompt.id}.json`));
  const responseStat = await lstat(path.join(root, 'state', 'responses', `${prompt.id}.json`));
  assert.equal(proposalStat.mode & 0o077, 0);
  assert.equal(responseStat.mode & 0o077, 0);

  const oldUrl = process.env.WORLDSPEAKER_ECONOMY_PROVIDER_URL;
  const oldModel = process.env.WORLDSPEAKER_ECONOMY_PROVIDER_MODEL;
  process.env.WORLDSPEAKER_ECONOMY_PROVIDER_URL = 'https://example.invalid/must-not-be-called';
  process.env.WORLDSPEAKER_ECONOMY_PROVIDER_MODEL = 'must-not-be-called';
  try {
    const replay = await buildWorkspace(root, { proposalId: result.id });
    assert.equal(entry(replay, IDs.proposal).value, '7/3');
    assert.equal(entry(replay, IDs.proposal).status, 'proposed');
  } finally {
    if (oldUrl === undefined) delete process.env.WORLDSPEAKER_ECONOMY_PROVIDER_URL;
    else process.env.WORLDSPEAKER_ECONOMY_PROVIDER_URL = oldUrl;
    if (oldModel === undefined) delete process.env.WORLDSPEAKER_ECONOMY_PROVIDER_MODEL;
    else process.env.WORLDSPEAKER_ECONOMY_PROVIDER_MODEL = oldModel;
  }
});

test('saved agent response is rejected after a recipe edit under the same ID or a removed registry item', async (t) => {
  const { root } = await makeRuntime(t);
  const promptBeforeConfigEdit = await createDerivationPrompt(root, { itemIds: [IDs.proposal] });
  const baselinePath = path.join(root, 'config', 'valuation', 'baseline.json');
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  baseline.values.find((value) => value.id === IDs.dirt).value = '1/2048';
  await writeJson(baselinePath, baseline);
  await assert.rejects(
    importDerivationResponse(root, proposalResponse(promptBeforeConfigEdit), { promptId: promptBeforeConfigEdit.id }),
    /different snapshot or configuration/u,
  );

  const promptBeforeRecipeEdit = await createDerivationPrompt(root, { itemIds: [IDs.product] });
  assert.equal(promptBeforeRecipeEdit.recipeEvidenceCount, 1);
  assert.equal(promptBeforeRecipeEdit.anchorValueCount, 1);
  assert.match(promptBeforeRecipeEdit.prompt, /minecraft:work/u);
  await writeSnapshot(root, { recipeInputCount: '2' });
  await assert.rejects(
    importDerivationResponse(root, proposalResponse(promptBeforeRecipeEdit), { promptId: promptBeforeRecipeEdit.id }),
    /different snapshot or configuration/u,
  );

  const promptBeforeRemoval = await createDerivationPrompt(root, { itemIds: [IDs.proposal] });
  await writeSnapshot(root, { recipeInputCount: '2', omit: [IDs.removed] });
  await assert.rejects(
    importDerivationResponse(root, proposalResponse(promptBeforeRemoval), { promptId: promptBeforeRemoval.id }),
    /different snapshot or configuration/u,
  );
});

test('component-specific owner rules and proposal replay retain unique spawner keys', async (t) => {
  const { root } = await makeRuntime(t);
  const prompt = await createDerivationPrompt(root, { itemIds: [IDs.spawner, IDs.dirt] });
  const proposal = await importDerivationResponse(
    root,
    proposalResponse(prompt, IDs.spawner, spawnerComponents('minecraft:skeleton'), [{
      id: IDs.dirt,
      categories: ['material:earth'],
      evidence: ['The selected registry identifies the registered dirt item.'],
      confidence: 0.8,
    }]),
    { promptId: prompt.id },
  );
  const view = await buildWorkspace(root, { proposalId: proposal.id });
  const skeleton = view.entries.find((item) =>
    item.id === IDs.spawner &&
    item.components?.['minecraft:block_entity_data']?.SpawnData?.entity?.id === 'minecraft:skeleton');
  const pig = view.entries.find((item) =>
    item.id === IDs.spawner &&
    item.components?.['minecraft:block_entity_data']?.SpawnData?.entity?.id === 'minecraft:pig');
  assert.equal(skeleton.value, '7/3');
  assert.equal(skeleton.status, 'proposed');
  assert.equal(pig.value, '12');
  assert.ok(skeleton.key.includes('#'));
  assert.notEqual(skeleton.key, pig.key);
  assert.deepEqual(entry(view, IDs.dirt).categories, ['material:earth', 'material:soil', 'natural']);
  for (const field of ['baselineValue', 'materialValue', 'divineAdjustment', 'effectiveValue', 'recipeIds', 'appliedRules']) {
    assert.ok(Object.hasOwn(skeleton, field), `component-specific engine entry carries ${field}`);
  }
});

test('activation is atomic, conflicts cannot activate, and restore rejects changed snapshots', async (t) => {
  const { root } = await makeRuntime(t);
  const initial = await buildWorkspace(root);
  await activateWorkspace(root, initial.hash);

  await writeSnapshot(root, { recipeInputCount: '2' });
  const edited = await buildWorkspace(root);
  assert.notEqual(edited.hash, initial.hash);
  await activateWorkspace(root, edited.hash);

  await writeSnapshot(root, { recipeInputCount: '2', omit: [IDs.removed] });
  const removed = await buildWorkspace(root);
  await activateWorkspace(root, removed.hash);
  await assert.rejects(restoreWorkspace(root), /incompatible with the current snapshot/u);
  const active = JSON.parse(await readFile(path.join(root, 'state', 'active.json'), 'utf8'));
  assert.equal(active.hash, removed.hash);
  assert.equal((await lstat(path.join(root, 'state', 'active.json'))).mode & 0o077, 0);

  await writeSnapshot(root, { conflict: true });
  const conflicting = await buildWorkspace(root);
  assert.ok(conflicting.checks.recipeConflicts.length > 0, JSON.stringify(conflicting.checks));
  await assert.rejects(activateWorkspace(root, conflicting.hash), /recipe conflicts/u);

  const conflictEnvelope = JSON.parse(await readFile(
    path.join(root, 'state', 'catalogues', `${conflicting.hash}.json`),
    'utf8',
  ));
  const conflictActivationId = 'activation-9999999999999-00000000-0000-4000-8000-000000000001';
  await mkdir(path.join(root, 'state', 'activations'), { recursive: true, mode: 0o700 });
  await writeJson(path.join(root, 'state', 'activations', `${conflictActivationId}.json`), {
    schemaVersion: 1,
    hash: conflicting.hash,
    snapshotHash: conflicting.snapshotHash,
    engineSourceHash: conflictEnvelope.engineSourceHash,
    inputBundle: conflictEnvelope.inputBundle,
    catalogue: conflictEnvelope.catalogue,
  });
  await assert.rejects(restoreWorkspace(root, conflictActivationId), /recipe conflicts/u);
});

test('live assessment refuses stale snapshots, engine, taxonomy, and owner-rule context for active and explicit hashes', async (t) => {
  const { root } = await makeRuntime(t);
  const original = await buildWorkspace(root);
  await activateWorkspace(root, original.hash);
  const request = { offering: [{ id: IDs.diamond, count: '1' }], reward: [] };
  const assertRefusedForBothSelectors = async (pattern) => {
    await assert.rejects(assessWorkspace(root, request), pattern, 'implicit active assessment must fail closed');
    await assert.rejects(
      assessWorkspace(root, request, { hash: original.hash }),
      pattern,
      'explicit historical hash must fail closed for live assessment',
    );
  };

  await writeSnapshot(root, { recipeInputCount: '2' });
  await assertRefusedForBothSelectors(/stale for the current snapshot/u);
  await writeSnapshot(root);

  await writeSnapshot(root, { omit: [IDs.product] });
  await assertRefusedForBothSelectors(/stale for the current snapshot/u);
  await writeSnapshot(root);

  const taxonomyPath = path.join(root, 'config', 'taxonomy', 'base.json');
  const originalTaxonomy = await readFile(taxonomyPath);
  const changedTaxonomy = JSON.parse(originalTaxonomy);
  changedTaxonomy.nodes.find((node) => node.id === 'material:soil').label = 'Changed soil label';
  await writeJson(taxonomyPath, changedTaxonomy);
  await assertRefusedForBothSelectors(/valuation, taxonomy, or rules context/u);
  await writeFile(taxonomyPath, originalTaxonomy, { mode: 0o600 });

  const rulesPath = path.join(root, 'config', 'valuation', 'owner-rules.json');
  const changedRules = JSON.parse(await readFile(rulesPath, 'utf8'));
  changedRules.values.find((rule) => rule.id === IDs.spawner && rule.value === '12').value = '13';
  await writeJson(rulesPath, changedRules);
  await assertRefusedForBothSelectors(/valuation, taxonomy, or rules context/u);

  const envelopePath = path.join(root, 'state', 'catalogues', `${original.hash}.json`);
  const envelope = JSON.parse(await readFile(envelopePath, 'utf8'));
  envelope.engineSourceHash = '0'.repeat(64);
  await writeJson(envelopePath, envelope);
  await assertRefusedForBothSelectors(/current engine source/u);
});

test('policy-only updates remain live and apply new prohibitions to an older compatible catalogue', async (t) => {
  const { root } = await makeRuntime(t);
  const original = await buildWorkspace(root);
  await activateWorkspace(root, original.hash);

  const policyPath = path.join(root, 'config', 'exchange', 'policy.json');
  const policy = JSON.parse(await readFile(policyPath, 'utf8'));
  policy.prohibitions.push({
    id: 'test-current-diamond-prohibition',
    targets: { items: [IDs.diamond] },
    deny: ['accept_as_offering'],
    reason: 'Current policy-only changes apply during assessment.',
  });
  await writeJson(policyPath, policy);

  const request = { offering: [{ id: IDs.diamond, count: '1' }], reward: [] };
  const activeAssessment = await assessWorkspace(root, request);
  const explicitAssessment = await assessWorkspace(root, request, { hash: original.hash });
  assert.equal(activeAssessment.offering.outcome, 'prohibited');
  assert.equal(explicitAssessment.offering.outcome, 'prohibited');
});

test('immutable normalized input bundles are reused across reordered live and fixture builds and replay in both contexts', async (t) => {
  const { root, scenario } = await makeScenarioRuntime(t, { reverseSnapshotArrays: true });
  const liveBaseline = await buildWorkspace(root);
  const savedBundlePath = path.join(root, 'state', liveBaseline.inputBundle.path);
  const originalBundleBytes = await readFile(savedBundlePath);
  const savedBundle = JSON.parse(originalBundleBytes);
  assert.deepEqual(
    savedBundle.input.snapshot.items.map((item) => item.id),
    scenario.snapshot.items.map((item) => item.id).reverse(),
  );
  await activateWorkspace(root, liveBaseline.hash);

  await saveOwnerRule(root, {
    id: IDs.dirt,
    quantity: '64',
    value: '1/16',
    influence: 'both',
  });
  const liveWithRule = await buildWorkspace(root);
  await activateWorkspace(root, liveWithRule.hash);

  const factory = await assessFixtureChapter(root, 'factory-change');
  assert.equal(factory.fixture, true);
  assert.deepEqual(factory.checks.recipeConflicts, []);

  const fixtureLatest = JSON.parse(await readFile(path.join(root, 'state', 'fixtures', 'latest.json'), 'utf8'));
  const fixtureBaselineReplay = await replaySavedInput(root, {
    hash: fixtureLatest.hash,
    mode: 'fixture',
  });
  const liveBaselineReplay = await replaySavedInput(root, {
    hash: liveBaseline.hash,
    mode: 'live',
  });
  const factoryReplay = await replaySavedInput(root, {
    hash: factory.hash,
    mode: 'fixture',
  });
  const fixtureReplayCommand = spawnSync(process.execPath, [
    operatorCli, 'replay', '--root', root, '--hash', fixtureLatest.hash, '--mode', 'fixture',
  ], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(fixtureReplayCommand.status, 0, fixtureReplayCommand.stderr);
  assert.equal(JSON.parse(fixtureReplayCommand.stdout).hash, liveBaseline.hash);
  assert.equal(JSON.parse(fixtureReplayCommand.stdout).fixture, true);
  assert.equal(fixtureBaselineReplay.hash, liveBaseline.hash);
  assert.equal(fixtureBaselineReplay.inputBundle.inputDigest, liveBaseline.inputBundle.inputDigest);
  assert.equal(fixtureBaselineReplay.historical, true);
  assert.equal(fixtureBaselineReplay.fixture, true);
  assert.equal(liveBaselineReplay.hash, liveBaseline.hash);
  assert.equal(liveBaselineReplay.historical, true);
  assert.equal(factoryReplay.hash, factory.hash);
  assert.equal(factoryReplay.historical, true);
  assert.equal(factoryReplay.fixture, true);
  assert.deepEqual(await readFile(savedBundlePath), originalBundleBytes,
    'a semantically equivalent fixture input must reuse, never rewrite, the immutable saved bundle');
});

test('corrupt existing immutable input bundle is rejected and never replaced', async (t) => {
  const { root } = await makeRuntime(t);
  const built = await buildWorkspace(root);
  const bundlePath = path.join(root, 'state', built.inputBundle.path);
  const corrupt = JSON.parse(await readFile(bundlePath, 'utf8'));
  corrupt.inputDigest = '0'.repeat(64);
  await writeJson(bundlePath, corrupt);
  const corruptBytes = await readFile(bundlePath);

  await assert.rejects(buildWorkspace(root), /Immutable engine input bundle failed integrity checks/u);
  assert.deepEqual(await readFile(bundlePath), corruptBytes, 'corrupt immutable bytes must not be overwritten');
});

test('realpath containment rejects escaping config, snapshot, and response symlinks', async (t) => {
  const { root, sandbox } = await makeRuntime(t);
  const outsideConfig = path.join(sandbox, 'outside-taxonomy.json');
  await writeJson(outsideConfig, {
    schemaVersion: 1,
    families: [],
    classifications: [],
    canary: 'PRIVATE-OUTSIDE-CANARY',
  });
  const basePath = path.join(root, 'config', 'taxonomy', 'base.json');
  await unlink(basePath);
  await symlink(outsideConfig, basePath);
  const badSnapshot = path.join(sandbox, 'outside-snapshot.json');
  await writeJson(badSnapshot, snapshot());
  await unlink(path.join(root, 'snapshot.json'));
  await symlink(badSnapshot, path.join(root, 'snapshot.json'));
  await assert.rejects(buildWorkspace(root), /outside its permitted root/u);

  const inbox = path.join(root, 'state', 'inbox');
  await mkdir(inbox, { mode: 0o700 });
  const outsideResponse = path.join(sandbox, 'outside-response.json');
  await writeFile(outsideResponse, '{"secret":"PRIVATE-OUTSIDE-CANARY"}\n', { mode: 0o600 });
  await symlink(outsideResponse, path.join(inbox, 'response.json'));
  await assert.rejects(
    importDerivationFile(root, 'state/inbox/response.json'),
    /outside its permitted root/u,
  );
});

test('loopback UI denies unauthenticated API and cross-origin writes; unsupported snapshot canary never leaks', async (t) => {
  const { root } = await makeRuntime(t);
  const server = createEconomyServer({ root, port: 0 });
  await server.ready;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const tokenPath = server.uiAccessTokenPath;
  assert.equal(path.basename(tokenPath), 'ui-access-token');
  assert.equal(path.basename(path.dirname(tokenPath)), 'state');
  assert.equal((await lstat(tokenPath)).mode & 0o077, 0);
  assert.equal((await lstat(path.dirname(tokenPath))).mode & 0o077, 0);
  const unauthenticated = await fetch(`${origin}/api/status`);
  assert.equal(unauthenticated.status, 401);

  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('set-cookie'), null);
  const html = await page.text();
  const accessToken = await readFile(tokenPath, 'utf8');
  assert.equal(html.includes(accessToken), false, 'access token is never embedded in the page');
  const csrfSession = await fetch(`${origin}/session`, {
    method: 'POST',
    headers: {
      origin: 'http://attacker.invalid',
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token: accessToken }),
  });
  assert.equal(csrfSession.status, 403);
  assert.equal(csrfSession.headers.get('set-cookie'), null);
  const denied = await fetch(`${origin}/session`, {
    method: 'POST',
    headers: {
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token: `${accessToken}wrong` }),
  });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('set-cookie'), null);

  const granted = await fetch(`${origin}/session`, {
    method: 'POST',
    headers: {
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token: accessToken }),
  });
  assert.equal(granted.status, 200);
  const cookie = cookieFrom(granted);
  assert.match(granted.headers.get('set-cookie'), /HttpOnly/u);
  assert.match(granted.headers.get('set-cookie'), /SameSite=Strict/u);
  const reloadedPage = await fetch(`${origin}/`, { headers: { cookie } });
  assert.equal(reloadedPage.status, 200);
  assert.equal(reloadedPage.headers.get('set-cookie'), null);
  const reloadedStatus = await fetch(`${origin}/api/status`, { headers: { cookie } });
  assert.equal(reloadedStatus.status, 200, 'an existing session cookie resumes the private workspace after reload');

  const crossOrigin = await fetch(`${origin}/api/derive-prompt`, {
    method: 'POST',
    headers: { cookie, origin: 'http://attacker.invalid', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(crossOrigin.status, 403);

  await buildWorkspace(root);
  const changed = snapshot();
  changed.privateActorHistory = 'PRIVATE-ACTOR-CANARY-92db';
  await writeJson(path.join(root, 'snapshot.json'), changed, 0o600);
  const safeHeaders = {
    cookie,
    origin,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
  };
  const promptResponse = await fetch(`${origin}/api/derive-prompt`, {
    method: 'POST',
    headers: safeHeaders,
    body: '{}',
  });
  assert.equal(promptResponse.status, 400);
  const promptText = await promptResponse.text();
  assert.doesNotMatch(promptText, /PRIVATE-ACTOR-CANARY-92db/u);
  assert.doesNotMatch(promptText, /privateActorHistory/u);

  const statusResponse = await fetch(`${origin}/api/status`, { headers: { cookie } });
  assert.equal(statusResponse.status, 400);
  const statusText = await statusResponse.text();
  assert.doesNotMatch(statusText, /PRIVATE-ACTOR-CANARY-92db/u);
  assert.doesNotMatch(statusText, /privateActorHistory/u);

  const fractionalPhysicalCount = await fetch(`${origin}/api/assess`, {
    method: 'POST',
    headers: safeHeaders,
    body: JSON.stringify({
      request: {
        offering: [{ id: IDs.diamond, count: '1/2' }],
        reward: [],
      },
    }),
  });
  assert.equal(fractionalPhysicalCount.status, 400, 'physical stack counts reject fractional quantities');
  assert.match(await fractionalPhysicalCount.text(), /snapshot|engine rejected|schema/u);
});

test('same-origin session can run a labeled fixture chapter without touching live snapshot', async (t) => {
  const { root } = await makeRuntime(t);
  const server = createEconomyServer({ root, port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const cookie = await authenticatedCookie(origin, server);
  const liveBytesBefore = await readFile(path.join(root, 'snapshot.json'));
  const response = await fetch(`${origin}/api/fixture/chapter`, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ chapter: 'spawner-components' }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.match(result.label, /Synthetic mod-content fixture/u);
  const spawnerEntries = result.entries.filter((item) => item.id === 'minecraft:spawner');
  assert.equal(spawnerEntries.length, 3);
  assert.equal(new Set(spawnerEntries.map((item) => item.key)).size, 3);
  assert.equal(result.assessment.offering.total, '16');
  assert.deepEqual(await readFile(path.join(root, 'snapshot.json')), liveBytesBefore);
  assert.ok(await lstat(path.join(root, 'state', 'fixtures', `${result.hash}.json`)));
  const fixtureReplay = await fetch(`${origin}/api/replay-input`, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ hash: result.hash, mode: 'fixture' }),
  });
  assert.equal(fixtureReplay.status, 200);
  assert.equal((await fixtureReplay.json()).fixture, true);

  const before = await buildWorkspace(root);
  const ownerRulesPath = path.join(root, 'config', 'valuation', 'owner-rules.json');
  const originalOwnerRules = await readFile(ownerRulesPath);
  const invalidRule = await fetch(`${origin}/api/owner-rule`, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ id: IDs.dirt, quantity: '0', value: '1/16', influence: 'both' }),
  });
  assert.equal(invalidRule.status, 400);
  assert.deepEqual(await readFile(ownerRulesPath), originalOwnerRules,
    'invalid candidate is rejected before the owner rules file is replaced');

  const ownerRuleResponse = await fetch(`${origin}/api/owner-rule`, {
    method: 'POST',
    headers: {
      cookie,
      origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      id: IDs.dirt,
      quantity: '64',
      value: '1/16',
      influence: 'both',
    }),
  });
  assert.equal(ownerRuleResponse.status, 200);
  const savedRule = await ownerRuleResponse.json();
  assert.deepEqual(savedRule.rule, { id: IDs.dirt, quantity: '64', value: '1/16', influence: 'both' });
  assert.equal((await lstat(path.join(root, savedRule.sourceFile))).mode & 0o077, 0);

  const after = await buildWorkspace(root);
  const localDiff = await diffWorkspace(root, before.hash, after.hash);
  assert.ok(localDiff.changes.some((change) => change.key === IDs.dirt));
  assert.equal(entry(after, IDs.dirt).value, '1/1024');
  await assert.rejects(lstat(path.join(root, 'state', 'active.json')), { code: 'ENOENT' },
    'saving and building an owner rule must not activate it');
});

test('fixture dirt, blacklist, and factory chapters run through real engine operations', async (t) => {
  const { root } = await makeRuntime(t);
  const dirt = await assessFixtureChapter(root, 'dirt-bias');
  assert.equal(dirt.fixture, true);
  assert.ok(dirt.diffFromBaseline.changes.length > 0);
  assert.equal(entry(dirt, 'minecraft:diamond').value, '1');

  const renamed = await assessFixtureChapter(root, 'renamed-blacklist');
  assert.equal(renamed.assessment.offering.outcome, 'prohibited');
  const nested = await assessFixtureChapter(root, 'nested-blacklist');
  assert.equal(nested.assessment.reward.outcome, 'prohibited');

  const factory = await assessFixtureChapter(root, 'factory-change');
  assert.equal(factory.fixture, true);
  assert.deepEqual(factory.checks.recipeConflicts, []);
  assert.equal(entry(factory, 'minecraft:iron_ingot').value, '1/64');
  assert.equal(entry(factory, 'demo:iron_gear').value, '1/16');
  assert.ok(factory.checks.recipeCycles.length > 0, 'valid raw cycles remain diagnostic only');
});

test('positive decimal rationals under 1 and trailing zeroes pass schema validation while zero is rejected', async (t) => {
  const { root } = await makeRuntime(t);
  const customSnapshot = snapshot();
  customSnapshot.recipes[0].inputs[0].count = '0.5';
  customSnapshot.recipes[0].outputs[0].count = '1.0';
  await writeJson(path.join(root, 'snapshot.json'), customSnapshot, 0o600);
  await writeJson(path.join(root, 'config', 'valuation', 'owner-rules.json'), {
    schemaVersion: 1,
    values: [{ id: IDs.dirt, quantity: '0.5', value: '1/2048', influence: 'both' }],
    preferences: [{ family: 'soil', multiplier: '0.5' }],
  }, 0o600);

  const built = await buildWorkspace(root);
  assert.equal(entry(built, IDs.dirt).value, '1/1024');

  await writeJson(path.join(root, 'config', 'valuation', 'owner-rules.json'), {
    schemaVersion: 1,
    values: [{ id: IDs.dirt, quantity: '0.0', value: '1/2048', influence: 'both' }],
    preferences: [],
  }, 0o600);
  await assert.rejects(buildWorkspace(root), /JSON schema|positive/u);
});

test('corrupt latest catalogue surfaces an integrity error instead of 404', async (t) => {
  const { root } = await makeRuntime(t);
  const built = await buildWorkspace(root);
  const cataloguePath = path.join(root, 'state', 'catalogues', `${built.hash}.json`);
  const tampered = JSON.parse(await readFile(cataloguePath, 'utf8'));
  tampered.catalogue.entries[0].value = '999';
  await writeJson(cataloguePath, tampered, 0o600);

  await assert.rejects(
    inspectWorkspace(root),
    (error) => error.status === 400 && /integrity/u.test(error.message),
  );
});

// Production player assessment boundary: live active identity, not fixture pricing.
const { assessPlayer: assessPlayerWith, validatePlayerRequest, runPlayerAssessment: runPlayerAssessmentWith } = await import('../src/player-assessment.mjs');
const { assessRepository, runRepositoryAssessment } = await import('../src/repository-assessment.mjs');
const repositoryRequest = request => { const { schemaVersion, stack, ...rest } = request; return { ...rest, schemaVersion: 2,
  selectionId: '00000000-0000-4000-8000-000000000099', revision: '1', stacks: [stack] }; };
const assessPlayer = async (root, request) => request.side === 'offering'
  ? (await assessRepository(root, repositoryRequest(request), assessWorkspace)).status
  : assessPlayerWith(root, request, assessWorkspace);
const runPlayerAssessment = (root, input, output) => runPlayerAssessmentWith(root, input, output, assessWorkspace);
const playerRequest = (side = 'offering', stack = { id: IDs.dirt, count: '64' }) => ({
  schemaVersion: 1, playerId: '00000000-0000-4000-8000-000000000001', side, stack,
});
async function activatePlayerRuntime(t) {
  const runtime = await makeRuntime(t);
  const built = await buildWorkspace(runtime.root);
  await activateWorkspace(runtime.root, built.hash);
  return runtime;
}
for (const side of ['offering', 'reward']) {
  for (const id of ['command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart']) {
    for (const nested of [false, true]) {
      test(`player assessment refuses ${side} ${id} ${nested ? 'nested' : 'renamed'}`, async t => {
        const { root } = await activatePlayerRuntime(t);
        const forbidden = { id: `minecraft:${id}`, count: '1', components: { unsupported: true } };
        const stack = nested ? { id: 'minecraft:shulker_box', count: '1', components: { unsupported: true }, contents: [forbidden] } : forbidden;
        assert.equal(await assessPlayer(root, playerRequest(side, stack)), 'PROHIBITED');
      });
    }
  }
}
test('player ordinary allowed controls on both sides and read-only snapshots', async t => {
  const { root } = await activatePlayerRuntime(t);
  for (const side of ['offering', 'reward']) {
    const request = playerRequest(side); const before = structuredClone(request);
    assert.equal(await assessPlayer(root, request), 'VALUED'); assert.deepEqual(request, before);
  }
});
test('player owner-authored preference marker changes only after rebuild and activation', async t => {
  const { root } = await activatePlayerRuntime(t);
  assert.equal(await assessPlayer(root, playerRequest()), 'VALUED');
  await saveOwnerRule(root, { id: IDs.dirt, quantity: '64', value: '1/16', influence: 'none' });
  await assert.rejects(assessPlayer(root, playerRequest()));
  const built = await buildWorkspace(root); await activateWorkspace(root, built.hash);
  assert.equal(await assessPlayer(root, playerRequest()), 'OWNER_RULE');
});
test('player unknown and unsupported variants have no approval', async t => {
  const { root } = await activatePlayerRuntime(t);
  for (const stack of [{ id: 'demo:unknown', count: '1' }, { id: IDs.dirt, count: '64', components: { unsupported: true } },
    { id: IDs.spawner, count: '1', components: { unsupported: true } }]) {
    assert.equal(await assessPlayer(root, playerRequest('reward', stack)), 'UNRESOLVED');
  }
});
test('player stale snapshot is rejected instead of assessed', async t => {
  const { root } = await activatePlayerRuntime(t);
  await writeSnapshot(root, { omit: [IDs.removed] });
  await assert.rejects(assessPlayer(root, playerRequest()));
});
test('player corrupted catalogue identity is rejected', async t => {
  const { root } = await activatePlayerRuntime(t);
  const file=path.join(root,'state','active.json');const active=JSON.parse(await readFile(file,'utf8'));
  active.catalogue.entries[0].value='999'; await writeJson(file,active);
  await assert.rejects(assessPlayer(root,playerRequest()));
});
test('player uses current policy for newly prohibited ordinary items', async t => {
  const { root } = await activatePlayerRuntime(t);
  const file=path.join(root,'config','exchange','policy.json');const policy=JSON.parse(await readFile(file,'utf8'));
  policy.prohibitions.push({id:'new-owner-prohibition',targets:{items:[IDs.dirt]},deny:['accept_as_offering','grant_as_reward'],reason:'PRIVATE_POLICY_CANARY'});
  await writeJson(file,policy);
  assert.equal(await assessPlayer(root,playerRequest()),'PROHIBITED');
  assert.equal(await assessPlayer(root,playerRequest('reward')),'PROHIBITED');
});
test('player schema refuses paths modes overrides extra fields and malformed counts', () => {
  for (const changed of [ { root: '/private' }, { hash: 'a'.repeat(64) }, { mode: 'fixture' }, { playerId: 'player' }, { side:'grant' }, {schemaVersion:2} ])
    assert.throws(()=>validatePlayerRequest({...playerRequest(),...changed}));
  for (const count of ['0','-1','1/2','1000000',1])
    assert.throws(()=>validatePlayerRequest(playerRequest('offering',{id:IDs.dirt,count})));
  assert.throws(()=>validatePlayerRequest(playerRequest('offering',{id:IDs.dirt,count:'1',contents:Array(129).fill({id:IDs.dirt,count:'1'})})));
  assert.throws(()=>validatePlayerRequest(playerRequest('offering',{id:IDs.dirt,count:'1',components:{name:'PRIVATE_CANARY'}})));
});
test('player stream errors and oversized input yield only bounded unavailable token', async () => {
  const { Readable } = await import('node:stream');
  for(const text of ['not JSON', 'x'.repeat(32769), JSON.stringify({...playerRequest(),root:'/private'})]) {
    let out='';await runPlayerAssessment('/private/DO_NOT_DISCLOSE',Readable.from([text]),{write:value=>{out+=value;}});
    assert.equal(out,'UNAVAILABLE\n');
  }
});
test('player operator CLI refuses client path or hash switches', async () => {
  const result=spawnSync(process.execPath,[operatorCli,'player-assess','--root','/private/DO_NOT_DISCLOSE','--hash','a'.repeat(64)],{input:'{}',encoding:'utf8',timeout:3000});
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.ok(!result.stderr.includes('/private'));
});

function runRealPlayerCli(root, request) {
  return spawnSync(process.execPath, [operatorCli, request.side === 'offering' ? 'repository-assess' : 'player-assess', '--root', root], {
    input: typeof request === 'string' ? request : JSON.stringify(request.side === 'offering' ? repositoryRequest(request) : request),
    encoding: 'utf8', timeout: 8000, maxBuffer: 65536,
  });
}
function assertRealPlayerCli(result, token) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, `real CLI exited ${result.status}: ${result.stderr}`);
  assert.equal(result.signal, null);
  if (result.stdout.startsWith('{')) {
    const receipt = JSON.parse(result.stdout); assert.deepEqual(Object.keys(receipt).sort(), ['context','status']);
    assert.equal(receipt.status, token); assert.match(receipt.context, /^[a-f0-9]{64}$|^$/u);
  } else assert.equal(result.stdout, token + '\n');
  assert.equal(result.stderr, '', 'valid real CLI must not warn about unsettled top-level await or expose internals');
}
test('REAL player CLI entrypoint exits zero after closed piped stdin for both ordinary sides', async t => {
  const { root } = await activatePlayerRuntime(t);
  for (const side of ['offering', 'reward'])
    assertRealPlayerCli(runRealPlayerCli(root, playerRequest(side, {id:IDs.diamond,count:'1'})), 'VALUED');
});
test('REAL player CLI refuses all administrative identities renamed and typed-nested on both sides', async t => {
  const { root } = await activatePlayerRuntime(t);
  for (const side of ['offering','reward']) for (const id of ['command_block','chain_command_block','repeating_command_block','command_block_minecart']) {
    const forbidden={id:'minecraft:'+id,count:'1',components:{unsupported:true}};
    for(const stack of [forbidden,{id:'minecraft:shulker_box',count:'1',components:{unsupported:true},contents:[forbidden]}])
      assertRealPlayerCli(runRealPlayerCli(root,playerRequest(side,stack)),'PROHIBITED');
  }
});
test('REAL player CLI closed-stdin errors and stale identity remain bounded unavailable without disclosure', async t => {
  const { root } = await activatePlayerRuntime(t);
  assertRealPlayerCli(runRealPlayerCli(root, '{'), 'UNAVAILABLE');
  assertRealPlayerCli(runRealPlayerCli(root, 'x'.repeat(32769)), 'UNAVAILABLE');
  assertRealPlayerCli(runRealPlayerCli(root, playerRequest('reward',{id:IDs.spawner,count:'1',components:{unsupported:true}})), 'UNRESOLVED');
  await writeSnapshot(root,{omit:[IDs.removed]});
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('offering',{id:IDs.diamond,count:'1'})), 'UNAVAILABLE');
});

test('REAL player CLI built-but-never-activated refuses latest while private operator draft fallback remains available', async t => {
  const {root}=await makeRuntime(t);await buildWorkspace(root);
  const hypothetical={offering:[{id:IDs.diamond,count:'1'}],reward:[]};
  assert.equal((await assessWorkspace(root,hypothetical)).offering.outcome,'valued');
  for(const side of ['offering','reward'])
    assertRealPlayerCli(runRealPlayerCli(root,playerRequest(side,{id:IDs.diamond,count:'1'})),'UNAVAILABLE');
  assertRealPlayerCli(runRealPlayerCli(root,{...playerRequest(),requireActive:false}),'UNAVAILABLE');
});
test('REAL player CLI removal of active record cannot silently authorize compatible latest', async t => {
  const {root}=await activatePlayerRuntime(t);
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('offering',{id:IDs.diamond,count:'1'})),'VALUED');
  await unlink(path.join(root,'state','active.json'));
  await assert.rejects(assessWorkspace(root,{offering:[{id:IDs.diamond,count:'1'}],reward:[]},{requireActive:true}));
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('offering',{id:IDs.diamond,count:'1'})),'UNAVAILABLE');
});
test('REAL player CLI valid explicit active catalogue ignores unusable unactivated latest pointer', async t => {
  const {root}=await activatePlayerRuntime(t);
  await writeJson(path.join(root,'state','latest.json'),{schemaVersion:1,hash:'0'.repeat(64)});
  for(const side of ['offering','reward'])
    assertRealPlayerCli(runRealPlayerCli(root,playerRequest(side,{id:IDs.diamond,count:'1'})),'VALUED');
});
test('REAL player CLI stale active never adopts a newly built compatible unactivated latest', async t => {
  const {root}=await activatePlayerRuntime(t);
  await writeSnapshot(root,{omit:[IDs.removed]});await buildWorkspace(root);
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('offering',{id:IDs.diamond,count:'1'})),'UNAVAILABLE');
});
test('REAL player CLI active metadata and live engine source cannot bypass one another', async t => {
  const {root}=await activatePlayerRuntime(t);
  const activeFile=path.join(root,'state','active.json');
  const active=JSON.parse(await readFile(activeFile,'utf8'));active.engineSourceHash='0'.repeat(64);await writeJson(activeFile,active);
  // Envelope is current but explicit activation claims a different engine: must reject.
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('offering',{id:IDs.diamond,count:'1'})),'UNAVAILABLE');
  const envelopeFile=path.join(root,'state','catalogues',active.hash+'.json');
  const envelope=JSON.parse(await readFile(envelopeFile,'utf8'));envelope.engineSourceHash='0'.repeat(64);await writeJson(envelopeFile,envelope);
  // Matching stale metadata is still not the current engine source.
  assertRealPlayerCli(runRealPlayerCli(root,playerRequest('reward',{id:IDs.diamond,count:'1'})),'UNAVAILABLE');
  await assert.rejects(assessWorkspace(root,{offering:[],reward:[]},{requireActive:true,mode:'fixture'}));
  await assert.rejects(assessWorkspace(root,{offering:[],reward:[]},{requireActive:true,hash:active.hash}));
});

import {
  chmod, link, lstat, mkdir, open, readFile, realpath, rename, unlink,
} from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {withConfigurationWriter} from './config-writer.mjs';

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const ITEM_ID = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/u;
const FAMILY_ID = /^[a-z][a-z0-9_-]{0,63}$/u;
const RATIONAL = /^(?:0|[1-9]\d*)(?:\/[1-9]\d*|\.\d+)?$/u;
const SCHEMA_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../schemas');
const schemaCache = new Map();

export class EconomyConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EconomyConfigError';
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function resolveSchemaPointer(schema, pointer) {
  if (!pointer.startsWith('#/')) throw new EconomyConfigError('Schema contains an unsupported reference');
  return pointer.slice(2).split('/').map((part) => part.replace(/~1/gu, '/').replace(/~0/gu, '~'))
    .reduce((current, part) => current?.[part], schema);
}

function schemaTypeMatches(value, type) {
  switch (type) {
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return true;
  }
}

function validateAgainstSchema(value, schema, rootSchema, label, depth = 0) {
  if (depth > 64) throw new EconomyConfigError(`${label} exceeds schema nesting limits`);
  if (schema.$ref) {
    const referenced = resolveSchemaPointer(rootSchema, schema.$ref);
    if (!referenced) throw new EconomyConfigError('Schema contains an unresolved reference');
    validateAgainstSchema(value, referenced, rootSchema, label, depth + 1);
  }
  if (schema.const !== undefined && stableJson(value) !== stableJson(schema.const)) {
    throw new EconomyConfigError(`${label} does not match its JSON schema`);
  }
  if (schema.enum && !schema.enum.some((candidate) => stableJson(value) === stableJson(candidate))) {
    throw new EconomyConfigError(`${label} does not match its JSON schema`);
  }
  if (schema.type && !schemaTypeMatches(value, schema.type)) {
    throw new EconomyConfigError(`${label} has the wrong JSON type`);
  }
  if (typeof value === 'string' &&
      ((schema.minLength !== undefined && value.length < schema.minLength) ||
       (schema.maxLength !== undefined && value.length > schema.maxLength) ||
       (schema.pattern && !(new RegExp(schema.pattern, 'u')).test(value)))) {
    throw new EconomyConfigError(`${label} does not match its JSON schema`);
  }
  if (typeof value === 'number' &&
      ((schema.minimum !== undefined && value < schema.minimum) ||
       (schema.maximum !== undefined && value > schema.maximum))) {
    throw new EconomyConfigError(`${label} does not match its JSON schema`);
  }
  if (Array.isArray(value)) {
    if ((schema.minItems !== undefined && value.length < schema.minItems) ||
        (schema.maxItems !== undefined && value.length > schema.maxItems)) {
      throw new EconomyConfigError(`${label} does not match its JSON schema`);
    }
    if (schema.uniqueItems) {
      const serialized = value.map(stableJson);
      if (new Set(serialized).size !== serialized.length) {
        throw new EconomyConfigError(`${label} must not contain duplicate entries`);
      }
    }
    if (schema.items) value.forEach((item) => validateAgainstSchema(item, schema.items, rootSchema, label, depth + 1));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const required of schema.required ?? []) {
      if (!Object.hasOwn(value, required)) throw new EconomyConfigError(`${label} is missing a required field`);
    }
    for (const [key, child] of Object.entries(value)) {
      const childSchema = schema.properties?.[key];
      if (childSchema) {
        validateAgainstSchema(child, childSchema, rootSchema, label, depth + 1);
      } else if (schema.additionalProperties === false) {
        throw new EconomyConfigError(`${label} has unsupported field(s)`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateAgainstSchema(child, schema.additionalProperties, rootSchema, label, depth + 1);
      }
    }
  }
}

export async function validateEconomyDocument(value, schemaFile, label = schemaFile) {
  if (!/^[a-z0-9-]+\.schema\.json$/u.test(schemaFile)) {
    throw new EconomyConfigError('Schema file name is invalid');
  }
  let schemaPromise = schemaCache.get(schemaFile);
  if (!schemaPromise) {
    schemaPromise = readFile(path.join(SCHEMA_DIRECTORY, schemaFile), 'utf8').then((text) => JSON.parse(text));
    schemaCache.set(schemaFile, schemaPromise);
  }
  let schema;
  try {
    schema = await schemaPromise;
  } catch {
    throw new EconomyConfigError('Required economy JSON schema is unavailable');
  }
  validateAgainstSchema(value, schema, schema, label);
}

function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new EconomyConfigError(`${label} must be an object`);
  }
  return value;
}

function exactKeys(value, allowed, label) {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) {
    throw new EconomyConfigError(`${label} has unsupported field(s)`);
  }
}

function safeJsonTree(value, label, { maxDepth = 32, maxNodes = 20_000 } = {}) {
  let nodes = 0;
  function visit(node, depth, where) {
    nodes += 1;
    if (nodes > maxNodes || depth > maxDepth) {
      throw new EconomyConfigError(`${where} exceeds the supported JSON complexity`);
    }
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return;
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) throw new EconomyConfigError(`${where} contains a non-finite number`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, depth + 1, `${where}[${index}]`));
      return;
    }
    if (typeof node !== 'object') throw new EconomyConfigError(`${where} is not JSON data`);
    for (const [key, child] of Object.entries(node)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new EconomyConfigError(`${where} contains an unsupported object key`);
      }
      visit(child, depth + 1, `${where}.${key}`);
    }
  }
  visit(value, 0, label);
}

function versioned(value, label, allowed) {
  object(value, label);
  exactKeys(value, ['schemaVersion', ...allowed], label);
  if (value.schemaVersion !== 1) throw new EconomyConfigError(`${label}.schemaVersion must be 1`);
}

function array(value, label, maximum = 100_000) {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new EconomyConfigError(`${label} must be an array of at most ${maximum} entries`);
  }
}

function string(value, label, maximum = 512) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum || value.trim() !== value) {
    throw new EconomyConfigError(`${label} must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

function validateItemId(value, label) {
  string(value, label, 256);
  if (!ITEM_ID.test(value)) throw new EconomyConfigError(`${label} is not a namespaced item id`);
}

function validateFamilyId(value, label) {
  string(value, label, 64);
  if (!FAMILY_ID.test(value)) throw new EconomyConfigError(`${label} is not a valid family id`);
}

function validateRational(value, label, { positive = false } = {}) {
  string(value, label, 128);
  if (!RATIONAL.test(value)) throw new EconomyConfigError(`${label} must be an exact non-negative rational string`);
  const numerator = value.includes('/') ? value.split('/')[0] :
    value.includes('.') ? value.split('.')[0] + value.split('.')[1] : value;
  if (positive && BigInt(numerator) === 0n) {
    throw new EconomyConfigError(`${label} must be positive`);
  }
}

function validateReference(value, label) {
  string(value, label, 512);
  if (path.isAbsolute(value) || value.includes('\0') || /^[a-z][a-z0-9+.-]*:/iu.test(value)) {
    throw new EconomyConfigError(`${label} must be a relative file reference`);
  }
}

function contained(realPath, root) {
  const relative = path.relative(root, realPath);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function resolveContainedFile(candidate, root, label) {
  let resolved;
  try {
    resolved = await realpath(candidate);
  } catch {
    throw new EconomyConfigError(`${label} does not exist or cannot be read`);
  }
  if (!contained(resolved, root)) throw new EconomyConfigError(`${label} resolves outside its permitted root`);
  const stat = await lstat(resolved);
  if (!stat.isFile()) throw new EconomyConfigError(`${label} must resolve to a regular file`);
  return resolved;
}

async function readJson(file, label, maximum = MAX_CONFIG_BYTES) {
  let bytes;
  try {
    bytes = await readFile(file);
  } catch {
    throw new EconomyConfigError(`${label} cannot be read`);
  }
  if (bytes.length > maximum) throw new EconomyConfigError(`${label} exceeds the ${maximum}-byte limit`);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new EconomyConfigError(`${label} is not valid JSON`);
  }
}

async function readConfigReference(reference, containingFile, configRoot, label) {
  validateReference(reference, label);
  const candidate = path.resolve(path.dirname(containingFile), reference);
  const file = await resolveContainedFile(candidate, configRoot, label);
  return { value: await readJson(file, label), file };
}

function validateFamily(family, label) {
  object(family, label);
  exactKeys(family, ['id', 'members'], label);
  validateFamilyId(family.id, `${label}.id`);
  array(family.members, `${label}.members`, 100_000);
  family.members.forEach((id, index) => validateItemId(id, `${label}.members[${index}]`));
}

function validateClassification(classification, label) {
  object(classification, label);
  exactKeys(classification, ['id', 'category', 'categories'], label);
  validateItemId(classification.id, `${label}.id`);
  if (classification.category !== undefined && classification.categories !== undefined) {
    throw new EconomyConfigError(`${label} must use category or categories, not both`);
  }
  if (classification.category !== undefined) {
    string(classification.category, `${label}.category`, 256);
  } else {
    array(classification.categories, `${label}.categories`, 2_000);
    if (!classification.categories.length) throw new EconomyConfigError(`${label}.categories must not be empty`);
    classification.categories.forEach((category, index) => string(category, `${label}.categories[${index}]`, 256));
  }
}

const TAXONOMY_FACETS = new Set([
  'material', 'function', 'acquisition', 'production', 'progression', 'state', 'divine',
]);
const TAXONOMY_RELATIONS = new Set([
  'is_a', 'used_for', 'obtained_by', 'produced_by', 'requires', 'state_of', 'divine_affinity',
]);

function validateTaxonomyNode(node, label) {
  object(node, label);
  exactKeys(node, ['id', 'facet', 'label'], label);
  validateItemId(node.id, `${label}.id`);
  if (!TAXONOMY_FACETS.has(node.facet)) {
    throw new EconomyConfigError(`${label}.facet is invalid`);
  }
  if (node.label !== undefined) string(node.label, `${label}.label`, 256);
}

function validateTaxonomyRelation(relation, label) {
  object(relation, label);
  exactKeys(relation, ['type', 'from', 'to'], label);
  if (!TAXONOMY_RELATIONS.has(relation.type)) {
    throw new EconomyConfigError(`${label}.type is invalid`);
  }
  validateItemId(relation.from, `${label}.from`);
  validateItemId(relation.to, `${label}.to`);
}

function validateTaxonomy(document, label) {
  versioned(document, label, ['families', 'classifications', 'nodes', 'relations']);
  array(document.families, `${label}.families`, 10_000);
  array(document.classifications, `${label}.classifications`, 100_000);
  document.families.forEach((value, index) => validateFamily(value, `${label}.families[${index}]`));
  document.classifications.forEach((value, index) => validateClassification(value, `${label}.classifications[${index}]`));
  if (document.nodes !== undefined) {
    array(document.nodes, `${label}.nodes`, 100_000);
    document.nodes.forEach((value, index) => validateTaxonomyNode(value, `${label}.nodes[${index}]`));
  }
  if (document.relations !== undefined) {
    array(document.relations, `${label}.relations`, 200_000);
    document.relations.forEach((value, index) => validateTaxonomyRelation(value, `${label}.relations[${index}]`));
  }
}

function validateGenerationPolicy(document) {
  versioned(document, 'taxonomy.generationPolicy', ['mappings']);
  array(document.mappings, 'taxonomy.generationPolicy.mappings', 10_000);
  for (const [index, mapping] of document.mappings.entries()) {
    object(mapping, `taxonomy.generationPolicy.mappings[${index}]`);
    exactKeys(mapping, ['tag', 'family'], `taxonomy.generationPolicy.mappings[${index}]`);
    string(mapping.tag, `taxonomy.generationPolicy.mappings[${index}].tag`, 256);
    validateFamilyId(mapping.family, `taxonomy.generationPolicy.mappings[${index}].family`);
  }
}

function validateBaseline(document) {
  versioned(document, 'valuation.baseline', ['values']);
  array(document.values, 'valuation.baseline.values', 100_000);
  for (const [index, value] of document.values.entries()) {
    object(value, `valuation.baseline.values[${index}]`);
    exactKeys(value, ['id', 'components', 'value', 'fixed'], `valuation.baseline.values[${index}]`);
    validateItemId(value.id, `valuation.baseline.values[${index}].id`);
    if (value.components !== undefined) {
      object(value.components, `valuation.baseline.values[${index}].components`);
      safeJsonTree(value.components, `valuation.baseline.values[${index}].components`);
    }
    validateRational(value.value, `valuation.baseline.values[${index}].value`);
    if (value.fixed !== undefined && typeof value.fixed !== 'boolean') {
      throw new EconomyConfigError(`valuation.baseline.values[${index}].fixed must be boolean`);
    }
  }
}

function validateCalculationPolicy(document) {
  versioned(document, 'valuation.calculationPolicy', ['familyWeight', 'maxFamilyMovement']);
  validateRational(document.familyWeight, 'valuation.calculationPolicy.familyWeight');
  validateRational(document.maxFamilyMovement, 'valuation.calculationPolicy.maxFamilyMovement');
}

function validateDerivationPolicy(document) {
  versioned(document, 'valuation.derivationPolicy', [
    'maxItems', 'maxPromptBytes', 'maxProposalValues', 'maxClassifications', 'maxResponseBytes', 'timeoutMs',
    'maxRecipeEvidence', 'maxAnchorValues', 'acquisitionObservations',
  ]);
  const bounds = {
    maxItems: [1, 20_000],
    maxPromptBytes: [1024, 1024 * 1024],
    maxProposalValues: [1, 20_000],
    maxClassifications: [0, 20_000],
    maxResponseBytes: [1024, 2 * 1024 * 1024],
    timeoutMs: [1000, 30_000],
    maxRecipeEvidence: [0, 256],
    maxAnchorValues: [0, 512],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    if (document[key] === undefined && ['maxRecipeEvidence', 'maxAnchorValues'].includes(key)) continue;
    if (!Number.isInteger(document[key]) || document[key] < min || document[key] > max) {
      throw new EconomyConfigError(`valuation.derivationPolicy.${key} must be an integer between ${min} and ${max}`);
    }
  }
  const observations = document.acquisitionObservations ?? [];
  array(observations, 'valuation.derivationPolicy.acquisitionObservations', 20_000);
  const seenObservationIds = new Set();
  observations.forEach((observation, index) => {
    const label = `valuation.derivationPolicy.acquisitionObservations[${index}]`;
    object(observation, label);
    exactKeys(observation, ['id', 'evidence'], label);
    validateItemId(observation.id, `${label}.id`);
    if (seenObservationIds.has(observation.id)) throw new EconomyConfigError(`${label}.id is duplicated`);
    seenObservationIds.add(observation.id);
    array(observation.evidence, `${label}.evidence`, 16);
    if (!observation.evidence.length) throw new EconomyConfigError(`${label}.evidence must not be empty`);
    observation.evidence.forEach((item, evidenceIndex) => string(item, `${label}.evidence[${evidenceIndex}]`, 512));
  });
}

function validateRules(document) {
  versioned(document, 'valuation.ownerRules', ['values', 'preferences']);
  array(document.values, 'valuation.ownerRules.values', 100_000);
  for (const [index, rule] of document.values.entries()) {
    object(rule, `valuation.ownerRules.values[${index}]`);
    exactKeys(rule, ['id', 'components', 'quantity', 'value', 'influence'], `valuation.ownerRules.values[${index}]`);
    validateItemId(rule.id, `valuation.ownerRules.values[${index}].id`);
    if (rule.components !== undefined) {
      object(rule.components, `valuation.ownerRules.values[${index}].components`);
      safeJsonTree(rule.components, `valuation.ownerRules.values[${index}].components`);
    }
    validateRational(rule.quantity, `valuation.ownerRules.values[${index}].quantity`, { positive: true });
    validateRational(rule.value, `valuation.ownerRules.values[${index}].value`);
    if (!['both', 'recipes', 'family', 'none'].includes(rule.influence)) {
      throw new EconomyConfigError(`valuation.ownerRules.values[${index}].influence is invalid`);
    }
  }
  const preferences = document.preferences ?? [];
  array(preferences, 'valuation.ownerRules.preferences', 10_000);
  for (const [index, preference] of preferences.entries()) {
    object(preference, `valuation.ownerRules.preferences[${index}]`);
    exactKeys(preference, ['family', 'multiplier'], `valuation.ownerRules.preferences[${index}]`);
    validateFamilyId(preference.family, `valuation.ownerRules.preferences[${index}].family`);
    validateRational(preference.multiplier, `valuation.ownerRules.preferences[${index}].multiplier`, { positive: true });
  }
}

function validateExchangePolicy(document) {
  versioned(document, 'exchangePolicy', ['prohibitions']);
  array(document.prohibitions, 'exchangePolicy.prohibitions', 10_000);
  for (const [index, prohibition] of document.prohibitions.entries()) {
    const label = `exchangePolicy.prohibitions[${index}]`;
    object(prohibition, label);
    exactKeys(prohibition, ['id', 'targets', 'deny', 'reason'], label);
    string(prohibition.id, `${label}.id`, 128);
    object(prohibition.targets, `${label}.targets`);
    exactKeys(prohibition.targets, ['items', 'tags', 'categories'], `${label}.targets`);
    for (const key of ['items', 'tags', 'categories']) {
      if (prohibition.targets[key] !== undefined) {
        array(prohibition.targets[key], `${label}.targets.${key}`, 10_000);
        prohibition.targets[key].forEach((target, itemIndex) => string(target, `${label}.targets.${key}[${itemIndex}]`, 256));
      }
    }
    array(prohibition.deny, `${label}.deny`, 2);
    if (!prohibition.deny.length || prohibition.deny.some((value) =>
      !['accept_as_offering', 'grant_as_reward'].includes(value))) {
      throw new EconomyConfigError(`${label}.deny must contain valid exchange actions`);
    }
    string(prohibition.reason, `${label}.reason`, 512);
  }
}

function validateWorldConfig(document) {
  versioned(document, 'config/worldspeaker.json', ['profile']);
  validateReference(document.profile, 'config/worldspeaker.json.profile');
}

function validateProfile(document) {
  versioned(document, 'profile', ['taxonomy', 'valuation', 'exchangePolicy']);
  object(document.taxonomy, 'profile.taxonomy');
  exactKeys(document.taxonomy, ['base', 'ownerExtensions', 'generationPolicy'], 'profile.taxonomy');
  for (const key of ['base', 'ownerExtensions', 'generationPolicy']) {
    validateReference(document.taxonomy[key], `profile.taxonomy.${key}`);
  }
  object(document.valuation, 'profile.valuation');
  exactKeys(document.valuation, [
    'baseline', 'calculationPolicy', 'derivationPolicy', 'ownerRules',
  ], 'profile.valuation');
  for (const key of ['baseline', 'calculationPolicy', 'derivationPolicy', 'ownerRules']) {
    validateReference(document.valuation[key], `profile.valuation.${key}`);
  }
  validateReference(document.exchangePolicy, 'profile.exchangePolicy');
}

function verifyDirectory(candidate, root, label) {
  return realpath(candidate).then(async (resolved) => {
    if (!contained(resolved, root)) throw new EconomyConfigError(`${label} resolves outside the runtime root`);
    const stat = await lstat(resolved);
    if (!stat.isDirectory()) throw new EconomyConfigError(`${label} must be a directory`);
    return resolved;
  }).catch((error) => {
    if (error instanceof EconomyConfigError) throw error;
    throw new EconomyConfigError(`${label} does not exist or cannot be accessed`);
  });
}

export async function prepareRuntimeRoot(inputRoot) {
  if (typeof inputRoot !== 'string' || !inputRoot) throw new EconomyConfigError('A runtime root is required');
  let root;
  try {
    root = await realpath(path.resolve(inputRoot));
  } catch {
    throw new EconomyConfigError('Runtime root does not exist');
  }
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory()) throw new EconomyConfigError('Runtime root must be a directory');
  const config = await verifyDirectory(path.join(root, 'config'), root, 'config/');
  const stateCandidate = path.join(root, 'state');
  try {
    const stateInfo = await lstat(stateCandidate);
    if (!stateInfo.isDirectory() || stateInfo.isSymbolicLink()) {
      throw new EconomyConfigError('state/ must be a real directory inside the runtime root');
    }
  } catch (error) {
    if (error instanceof EconomyConfigError) throw error;
    if (error?.code !== 'ENOENT') throw new EconomyConfigError('state/ cannot be accessed');
    await mkdir(stateCandidate, { mode: 0o700 });
  }
  const state = await verifyDirectory(stateCandidate, root, 'state/');
  await chmod(state, 0o700);
  return Object.freeze({ root, config, state, snapshot: path.join(root, 'snapshot.json') });
}

export async function readPrivateFile(roots, input, {
  label = 'input file', maxBytes = MAX_CONFIG_BYTES, privateOnly = false,
} = {}) {
  const candidate = path.isAbsolute(input) ? path.resolve(input) : path.resolve(roots.root, input);
  const file = await resolveContainedFile(candidate, roots.root, label);
  const stat = await lstat(file);
  if (privateOnly && (stat.mode & 0o077) !== 0) {
    throw new EconomyConfigError(`${label} must be owner-readable only`);
  }
  const bytes = await readFile(file);
  if (bytes.length > maxBytes) throw new EconomyConfigError(`${label} exceeds the ${maxBytes}-byte limit`);
  return { file, bytes };
}

export async function readSnapshot(roots) {
  const { bytes } = await readPrivateFile(roots, roots.snapshot, {
    label: 'snapshot.json',
    maxBytes: MAX_SNAPSHOT_BYTES,
  });
  let snapshot;
  try {
    snapshot = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new EconomyConfigError('snapshot.json is not valid JSON');
  }
  await validateEconomyDocument(snapshot, 'snapshot-v1.schema.json', 'snapshot.json');
  versioned(snapshot, 'snapshot.json', ['items', 'recipes', 'coverage', 'rawRecipes']);
  if (!Array.isArray(snapshot.items) || snapshot.items.length > 100_000) {
    throw new EconomyConfigError('snapshot.json.items must be an array of at most 100000 items');
  }
  if (snapshot.items.some((item, index) => {
    try {
      object(item, `snapshot.json.items[${index}]`);
      if (Object.keys(item).some((key) => !['id', 'tags', 'components', 'acquisition'].includes(key))) return true;
      validateItemId(item.id, `snapshot.json.items[${index}].id`);
      array(item.tags, `snapshot.json.items[${index}].tags`, 2_000);
      item.tags.forEach((tag, tagIndex) => validateItemId(tag, `snapshot.json.items[${index}].tags[${tagIndex}]`));
      if (item.components !== undefined) {
        object(item.components, `snapshot.json.items[${index}].components`);
        safeJsonTree(item.components, `snapshot.json.items[${index}].components`);
      }
      if (item.acquisition !== undefined) string(item.acquisition, `snapshot.json.items[${index}].acquisition`, 1024);
      return false;
    } catch {
      return true;
    }
  })) {
    throw new EconomyConfigError('snapshot.json contains an invalid item record');
  }
  if (snapshot.recipes !== undefined) {
    array(snapshot.recipes, 'snapshot.json.recipes', 100_000);
    for (const [index, recipe] of snapshot.recipes.entries()) {
      object(recipe, `snapshot.json.recipes[${index}]`);
      if (Object.keys(recipe).some((key) => !['id', 'inputs', 'outputs', 'returned', 'processingDE'].includes(key))) {
        throw new EconomyConfigError(`snapshot.json.recipes[${index}] has unsupported fields`);
      }
      validateItemId(recipe.id, `snapshot.json.recipes[${index}].id`);
      for (const collection of ['inputs', 'outputs', 'returned']) {
        if (recipe[collection] === undefined && collection === 'returned') continue;
        array(recipe[collection], `snapshot.json.recipes[${index}].${collection}`, 10_000);
        for (const [stackIndex, stack] of recipe[collection].entries()) {
          object(stack, `snapshot.json.recipes[${index}].${collection}[${stackIndex}]`);
          exactKeys(stack, ['id', 'count'], `snapshot.json.recipes[${index}].${collection}[${stackIndex}]`);
          validateItemId(stack.id, `snapshot.json.recipes[${index}].${collection}[${stackIndex}].id`);
          validateRational(stack.count, `snapshot.json.recipes[${index}].${collection}[${stackIndex}].count`, { positive: true });
        }
      }
      if (recipe.processingDE !== undefined) {
        validateRational(recipe.processingDE, `snapshot.json.recipes[${index}].processingDE`);
      }
    }
  } else {
    throw new EconomyConfigError('snapshot.json must include normalized recipes; rawRecipes alone is not engine-ready');
  }
  if (snapshot.coverage !== undefined) array(snapshot.coverage, 'snapshot.json.coverage', 100_000);
  if (snapshot.rawRecipes !== undefined) array(snapshot.rawRecipes, 'snapshot.json.rawRecipes', 100_000);
  return snapshot;
}

export async function loadOperatorConfig(roots) {
  const worldFile = await resolveContainedFile(path.join(roots.config, 'worldspeaker.json'), roots.config, 'config/worldspeaker.json');
  const world = await readJson(worldFile, 'config/worldspeaker.json');
  await validateEconomyDocument(world, 'worldspeaker-config-v1.schema.json', 'config/worldspeaker.json');
  validateWorldConfig(world);

  const profileRef = await readConfigReference(world.profile, worldFile, roots.config, 'profile');
  await validateEconomyDocument(profileRef.value, 'profile-v1.schema.json', 'profile');
  validateProfile(profileRef.value);
  const profile = profileRef.value;
  const refs = [
    ['taxonomy.base', profile.taxonomy.base],
    ['taxonomy.ownerExtensions', profile.taxonomy.ownerExtensions],
    ['taxonomy.generationPolicy', profile.taxonomy.generationPolicy],
    ['valuation.baseline', profile.valuation.baseline],
    ['valuation.calculationPolicy', profile.valuation.calculationPolicy],
    ['valuation.derivationPolicy', profile.valuation.derivationPolicy],
    ['valuation.ownerRules', profile.valuation.ownerRules],
    ['exchangePolicy', profile.exchangePolicy],
  ];
  const schemaFor = {
    'taxonomy.base': 'taxonomy-v1.schema.json',
    'taxonomy.ownerExtensions': 'taxonomy-v1.schema.json',
    'taxonomy.generationPolicy': 'generation-policy-v1.schema.json',
    'valuation.baseline': 'baseline-v1.schema.json',
    'valuation.calculationPolicy': 'calculation-policy-v1.schema.json',
    'valuation.derivationPolicy': 'derivation-policy-v1.schema.json',
    'valuation.ownerRules': 'owner-rules-v1.schema.json',
    exchangePolicy: 'exchange-policy-v1.schema.json',
  };
  const loaded = {};
  const files = [path.relative(roots.root, worldFile), path.relative(roots.root, profileRef.file)];
  const filesByKey = {};
  for (const [key, reference] of refs) {
    const result = await readConfigReference(reference, profileRef.file, roots.config, key);
    await validateEconomyDocument(result.value, schemaFor[key], key);
    loaded[key] = result.value;
    filesByKey[key] = result.file;
    files.push(path.relative(roots.root, result.file));
  }
  validateTaxonomy(loaded['taxonomy.base'], 'taxonomy.base');
  validateTaxonomy(loaded['taxonomy.ownerExtensions'], 'taxonomy.ownerExtensions');
  validateGenerationPolicy(loaded['taxonomy.generationPolicy']);
  validateBaseline(loaded['valuation.baseline']);
  validateCalculationPolicy(loaded['valuation.calculationPolicy']);
  validateDerivationPolicy(loaded['valuation.derivationPolicy']);
  validateRules(loaded['valuation.ownerRules']);
  validateExchangePolicy(loaded.exchangePolicy);

  return Object.freeze({
    taxonomyBase: loaded['taxonomy.base'],
    taxonomyOwnerExtensions: loaded['taxonomy.ownerExtensions'],
    generationPolicy: loaded['taxonomy.generationPolicy'],
    baseline: loaded['valuation.baseline'],
    calculationPolicy: loaded['valuation.calculationPolicy'],
    derivationPolicy: loaded['valuation.derivationPolicy'],
    ownerRules: loaded['valuation.ownerRules'],
    ownerRulesFile: filesByKey['valuation.ownerRules'],
    exchangePolicy: loaded.exchangePolicy,
    exchangePolicyFile: filesByKey.exchangePolicy,
    sourceFiles: files.sort(),
  });
}

export async function replaceOwnerRulesFile(roots, ownerRulesFile, ownerRules) {
  await validateEconomyDocument(ownerRules, 'owner-rules-v1.schema.json', 'valuation.ownerRules');
  validateRules(ownerRules);
  return replaceConfig(roots, ownerRulesFile, ownerRules, 'valuation.ownerRules');
}

export async function replaceExchangePolicy(roots, file, policy, {expectedPolicy}={}) {
  await validateEconomyDocument(policy, 'exchange-policy-v1.schema.json', 'exchangePolicy');
  validateExchangePolicy(policy);
  return replaceConfig(roots, file, policy, 'exchangePolicy', expectedPolicy);
}

async function replaceConfig(roots, file, document, label, expectedDocument) {
  return withConfigurationWriter(roots, () => replaceConfigLocked(roots, file, document, label, expectedDocument));
}

async function replaceConfigLocked(roots, file, document, label, expectedDocument) {
  const target = await resolveContainedFile(
    file,
    roots.config,
    label,
  );
  const directory = path.dirname(target);
  if(expectedDocument!==undefined&&stableJson(await readJson(target,label))!==stableJson(expectedDocument))
    throw new EconomyConfigError('Configuration changed before owner replacement');
  const realDirectory = await realpath(directory);
  if (!contained(realDirectory, roots.config)) {
    throw new EconomyConfigError('Configuration directory escapes config/');
  }
  const temporary = path.join(directory, `.${path.basename(target)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`);
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, target);
    await chmod(target, 0o600);
    const dirHandle = await open(realDirectory, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
  return target;
}

export async function atomicWritePrivateJson(roots, relativePath, value) {
  const target = path.resolve(roots.state, relativePath);
  if (!contained(target, roots.state)) throw new EconomyConfigError('Private output path escapes state/');
  const relativeParent = path.relative(roots.state, path.dirname(target));
  let directory = roots.state;
  if (relativeParent) {
    for (const part of relativeParent.split(path.sep)) {
      directory = path.join(directory, part);
      try {
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new EconomyConfigError('Private output directory is not a real directory');
        }
      } catch (error) {
        if (error instanceof EconomyConfigError) throw error;
        if (error?.code !== 'ENOENT') throw new EconomyConfigError('Private output directory cannot be accessed');
        await mkdir(directory, { mode: 0o700 });
      }
    }
  }
  const realDirectory = await verifyDirectory(directory, roots.state, 'private output directory');
  await chmod(realDirectory, 0o700);
  const temporary = path.join(realDirectory, `.${path.basename(target)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`);
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, target);
    await chmod(target, 0o600);
    const dirHandle = await open(realDirectory, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    if (error instanceof EconomyConfigError) throw error;
    throw new EconomyConfigError('Could not atomically write private state');
  }
}

export async function atomicCreatePrivateJson(roots, relativePath, value) {
  const target = path.resolve(roots.state, relativePath);
  if (!contained(target, roots.state)) throw new EconomyConfigError('Private output path escapes state/');
  const relativeParent = path.relative(roots.state, path.dirname(target));
  let directory = roots.state;
  if (relativeParent) {
    for (const part of relativeParent.split(path.sep)) {
      directory = path.join(directory, part);
      try {
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new EconomyConfigError('Private output directory is not a real directory');
        }
      } catch (error) {
        if (error instanceof EconomyConfigError) throw error;
        if (error?.code !== 'ENOENT') throw new EconomyConfigError('Private output directory cannot be accessed');
        try {
          await mkdir(directory, { mode: 0o700 });
        } catch (mkdirError) {
          if (mkdirError?.code !== 'EEXIST') throw new EconomyConfigError('Private output directory cannot be created');
        }
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new EconomyConfigError('Private output directory is not a real directory');
        }
      }
    }
  }
  const realDirectory = await verifyDirectory(directory, roots.state, 'private output directory');
  await chmod(realDirectory, 0o700);
  const temporary = path.join(realDirectory, `.${path.basename(target)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`);
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
  } catch {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    throw new EconomyConfigError('Could not prepare immutable private state');
  }
  try {
    await link(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    if (error?.code === 'EEXIST') return false;
    throw new EconomyConfigError('Could not atomically create immutable private state');
  }
  await unlink(temporary).catch(() => {});
  await chmod(target, 0o600);
  const dirHandle = await open(realDirectory, 'r');
  try {
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
  return true;
}

import { createHash } from "node:crypto";
import {
  ZERO,
  ONE,
  add,
  clamp,
  compare,
  divide,
  equals,
  formatRational,
  isZero,
  multiply,
  parseRational,
  rational,
  subtract,
} from "./rational.mjs";

const ID_PATTERN = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const MAX_ITEMS = 100_000;
const MAX_RECIPES = 100_000;
const MAX_RULES = 100_000;
const MAX_PROPOSALS = 100;
const MAX_PROPOSAL_VALUES = 10_000;
const MAX_TOTAL_PROPOSAL_VALUES = 100_000;
const MAX_CATALOGUE_ENTRIES = 400_000;
const MAX_EVIDENCE = 32;
const MAX_TEXT = 2_048;
const MAX_STACKS = 20_000;
const MAX_CONTENT_DEPTH = 16;
const MAX_COVERAGE = 20_000;
const MAX_SAFE_JSON_DEPTH = 32;

export const TAXONOMY_FACETS = Object.freeze([
  "material",
  "function",
  "acquisition",
  "production",
  "progression",
  "state",
  "divine",
]);

export const TAXONOMY_RELATION_TYPES = Object.freeze([
  "is_a",
  "used_for",
  "obtained_by",
  "produced_by",
  "requires",
  "state_of",
  "divine_affinity",
]);

// Taxonomy relations are directed from subject (`from`) to object (`to`).
// For `is_a`, `from` is the child and `to` its parent. Snapshot items may be
// endpoints without a node row and default to the material facet for this
// check. Only `is_a` contributes inherited policy categories; other relations
// are metadata.

export class EconomyError extends TypeError {
  constructor(code, message, path = "") {
    super(path ? `${message} (${path})` : message);
    this.name = "EconomyError";
    this.code = code;
    this.path = path;
  }
}

function fail(code, message, path) {
  throw new EconomyError(code, message, path);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function object(value, path) {
  if (!isRecord(value)) fail("INVALID_SCHEMA", "must be an object", path);
  return value;
}

function exactKeys(value, allowed, required, path) {
  object(value, path);
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) fail("UNSAFE_SCHEMA_EXTRA", `unsupported field ${JSON.stringify(key)}`, `${path}.${key}`);
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      fail("UNSAFE_SCHEMA_EXTRA", `unsafe field ${JSON.stringify(key)}`, `${path}.${key}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail("INVALID_SCHEMA", `missing required field ${JSON.stringify(key)}`, path);
  }
}

function array(value, path, max = MAX_ITEMS) {
  if (!Array.isArray(value)) fail("INVALID_SCHEMA", "must be an array", path);
  if (value.length > max) fail("SCHEMA_LIMIT", `must contain at most ${max} entries`, path);
  return value;
}

function text(value, path, { max = MAX_TEXT, nonEmpty = true } = {}) {
  if (typeof value !== "string" || value.length > max || (nonEmpty && value.trim().length === 0)) {
    fail("INVALID_SCHEMA", `must be a ${nonEmpty ? "non-empty " : ""}string of at most ${max} characters`, path);
  }
  return value;
}

function itemId(value, path) {
  text(value, path, { max: 256 });
  if (!ID_PATTERN.test(value)) fail("INVALID_ID", "must be a lowercase namespaced identifier", path);
  return value;
}

function checkSchemaVersion(value, path) {
  if (value !== 1) fail("UNSUPPORTED_SCHEMA", "schemaVersion must be 1", path);
}

function safeJson(value, path, depth = 0) {
  if (depth > MAX_SAFE_JSON_DEPTH) fail("SCHEMA_LIMIT", "JSON nesting exceeds the supported depth", path);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("INVALID_SCHEMA", "numbers must be finite", path);
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) fail("SCHEMA_LIMIT", `must contain at most ${MAX_ITEMS} entries`, path);
    return value.map((entry, index) => safeJson(entry, `${path}[${index}]`, depth + 1));
  }
  if (!isRecord(value)) fail("INVALID_SCHEMA", "must contain only plain JSON data", path);
  const result = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      fail("UNSAFE_SCHEMA_EXTRA", `unsafe key ${JSON.stringify(key)}`, `${path}.${key}`);
    }
    result[key] = safeJson(value[key], `${path}.${key}`, depth + 1);
  }
  return result;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortByCanonical(values) {
  return [...values].sort((left, right) => compareText(canonical(left), canonical(right)));
}

function uniqueByCanonical(values) {
  const unique = new Map();
  for (const value of values) unique.set(canonical(value), value);
  return sortByCanonical([...unique.values()]);
}

function normalizeStringArray(values, path, { ids = false, max = MAX_ITEMS } = {}) {
  const result = array(values, path, max).map((value, index) => {
    const entryPath = `${path}[${index}]`;
    return ids ? itemId(value, entryPath) : text(value, entryPath, { max: 256 });
  });
  if (new Set(result).size !== result.length) fail("INVALID_SCHEMA", "must not contain duplicate entries", path);
  return result.sort(compareText);
}

function normalizeCategoryArray(values, path) {
  const result = array(values, path, 2_000).map((value, index) =>
    text(value, `${path}[${index}]`, { max: 256 }));
  if (new Set(result).size !== result.length) fail("INVALID_SCHEMA", "must not contain duplicate categories", path);
  return result.sort(compareText);
}

function normalizeSpawnerComponents(value, path, { strict = true } = {}) {
  if (!isRecord(value)) {
    if (strict) fail("UNSUPPORTED_COMPONENT", "spawner variants require a plain components object", path);
    return { supported: false, reason: "components_not_object" };
  }
  const expectedRoot = ["minecraft:block_entity_data"];
  if (Object.keys(value).length !== 1 || !Object.hasOwn(value, expectedRoot[0])) {
    if (strict) fail("UNSUPPORTED_COMPONENT", "only minecraft:block_entity_data is supported for spawner variants", path);
    return { supported: false, reason: "unsupported_spawner_component" };
  }
  const blockData = value["minecraft:block_entity_data"];
  if (!isRecord(blockData)) {
    if (strict) fail("UNSUPPORTED_COMPONENT", "block entity data must be an object", `${path}.minecraft:block_entity_data`);
    return { supported: false, reason: "invalid_spawner_block_entity_data" };
  }
  if (Object.keys(blockData).sort().join(",") !== "SpawnData,id") {
    if (strict) {
      fail(
        "UNSUPPORTED_COMPONENT",
        "spawner block entity data must contain exactly id and SpawnData; extra spawn properties are not supported",
        `${path}.minecraft:block_entity_data`,
      );
    }
    return { supported: false, reason: "unsupported_spawner_spawn_properties" };
  }
  if (blockData.id !== "minecraft:mob_spawner") {
    if (strict) fail("UNSUPPORTED_COMPONENT", "block entity id must be minecraft:mob_spawner", `${path}.minecraft:block_entity_data.id`);
    return { supported: false, reason: "unsupported_spawner_block_entity" };
  }
  const spawnData = blockData.SpawnData;
  if (!isRecord(spawnData) || Object.keys(spawnData).length !== 1 || !Object.hasOwn(spawnData, "entity")) {
    if (strict) fail("UNSUPPORTED_COMPONENT", "SpawnData must contain exactly one entity object", `${path}.minecraft:block_entity_data.SpawnData`);
    return { supported: false, reason: "unsupported_spawner_spawn_data" };
  }
  const entity = spawnData.entity;
  if (!isRecord(entity) || Object.keys(entity).length !== 1 || !Object.hasOwn(entity, "id")) {
    if (strict) fail("UNSUPPORTED_COMPONENT", "SpawnData.entity must contain exactly an id", `${path}.minecraft:block_entity_data.SpawnData.entity`);
    return { supported: false, reason: "unsupported_spawner_entity_data" };
  }
  const entityId = itemId(entity.id, `${path}.minecraft:block_entity_data.SpawnData.entity.id`);
  const normalized = {
    "minecraft:block_entity_data": {
      id: "minecraft:mob_spawner",
      SpawnData: { entity: { id: entityId } },
    },
  };
  return { supported: true, components: normalized, entityId };
}

function entryKey(id, components) {
  return components === undefined ? id : `${id}#${digest(components)}`;
}

function normalizeVariant(id, components, path) {
  if (components === undefined) return { id, key: id, components: undefined };
  if (id !== "minecraft:spawner") {
    fail("UNSUPPORTED_COMPONENT", `component-specific valuation is only supported for minecraft:spawner, not ${id}`, path);
  }
  const normalized = normalizeSpawnerComponents(components, path);
  return { id, key: entryKey(id, normalized.components), components: normalized.components };
}

function rationalInput(value, path, options = {}) {
  try {
    return parseRational(value, { label: path, ...options });
  } catch (error) {
    fail("INVALID_RATIONAL", error.message, path);
  }
}

function normalizeStackCount(value, path) {
  return rationalInput(value, path, { positive: true });
}

function normalizeSnapshot(snapshot) {
  exactKeys(snapshot, ["schemaVersion", "items", "recipes", "coverage"], ["schemaVersion", "items", "recipes"], "snapshot");
  checkSchemaVersion(snapshot.schemaVersion, "snapshot.schemaVersion");

  const rawItems = array(snapshot.items, "snapshot.items", MAX_ITEMS);
  const items = rawItems.map((item, index) => {
    const path = `snapshot.items[${index}]`;
    exactKeys(item, ["id", "tags", "components", "acquisition"], ["id", "tags"], path);
    const id = itemId(item.id, `${path}.id`);
    const tags = normalizeStringArray(item.tags, `${path}.tags`, { ids: true, max: 2_000 });
    const normalized = { id, tags };
    if (Object.hasOwn(item, "components")) {
      normalized.components = safeJson(object(item.components, `${path}.components`), `${path}.components`);
    }
    if (Object.hasOwn(item, "acquisition")) {
      normalized.acquisition = text(item.acquisition, `${path}.acquisition`);
    }
    return normalized;
  }).sort((left, right) => compareText(left.id, right.id));

  const itemById = new Map();
  for (const item of items) {
    if (itemById.has(item.id)) fail("DUPLICATE_ITEM", `duplicate registered item ${item.id}`, "snapshot.items");
    itemById.set(item.id, item);
  }

  const rawRecipes = array(snapshot.recipes, "snapshot.recipes", MAX_RECIPES);
  const recipes = rawRecipes.map((recipe, index) => {
    const path = `snapshot.recipes[${index}]`;
    exactKeys(recipe, ["id", "inputs", "outputs", "returned", "processingDE"], ["id", "inputs", "outputs"], path);
    const id = itemId(recipe.id, `${path}.id`);
    const normalizeTerms = (terms, termsPath, { required }) => {
      if (terms === undefined && !required) return [];
      return array(terms, termsPath, MAX_ITEMS).map((term, termIndex) => {
        const termPath = `${termsPath}[${termIndex}]`;
        exactKeys(term, ["id", "count"], ["id", "count"], termPath);
        const termId = itemId(term.id, `${termPath}.id`);
        if (!itemById.has(termId)) fail("UNKNOWN_ITEM_REFERENCE", `recipe references unregistered item ${termId}`, `${termPath}.id`);
        const count = normalizeStackCount(term.count, `${termPath}.count`);
        return { id: termId, count: formatRational(count) };
      }).sort((left, right) => compareText(left.id, right.id) || compareText(left.count, right.count));
    };
    const inputs = normalizeTerms(recipe.inputs, `${path}.inputs`, { required: true });
    const outputs = normalizeTerms(recipe.outputs, `${path}.outputs`, { required: true });
    const returned = normalizeTerms(recipe.returned, `${path}.returned`, { required: false });
    if (inputs.length === 0 || outputs.length === 0) fail("INVALID_RECIPE", "recipes require at least one input and output", path);

    const inputTotals = aggregateTerms(inputs);
    const returnedTotals = aggregateTerms(returned);
    for (const [returnedId, returnedCount] of returnedTotals) {
      const inputCount = inputTotals.get(returnedId) ?? ZERO;
      if (compare(returnedCount, inputCount) > 0) {
        fail("INVALID_RECIPE", `returned quantity for ${returnedId} exceeds its consumed quantity`, `${path}.returned`);
      }
    }
    const processingDE = Object.hasOwn(recipe, "processingDE")
      ? rationalInput(recipe.processingDE, `${path}.processingDE`, { nonNegative: true })
      : ZERO;
    return {
      id,
      inputs,
      outputs,
      ...(returned.length > 0 ? { returned } : {}),
      ...(Object.hasOwn(recipe, "processingDE") ? { processingDE: formatRational(processingDE) } : {}),
    };
  }).sort((left, right) => compareText(left.id, right.id) || compareText(canonical(left), canonical(right)));
  const recipeIds = recipes.map(recipe => recipe.id);
  if (new Set(recipeIds).size !== recipeIds.length) fail("DUPLICATE_RECIPE", "recipe ids must be unique", "snapshot.recipes");

  const coverage = Object.hasOwn(snapshot, "coverage")
    ? sortByCanonical(array(snapshot.coverage, "snapshot.coverage", MAX_COVERAGE).map((entry, index) =>
      safeJson(entry, `snapshot.coverage[${index}]`)))
    : [];

  const fixtureLabeled = coverage.some(entry =>
    typeof entry === "string" && /fixture/i.test(entry));
  for (const item of items) {
    const namespace = item.id.slice(0, item.id.indexOf(":"));
    if (namespace !== "minecraft" && !item.acquisition && !fixtureLabeled) {
      fail(
        "UNLABELED_NON_VANILLA_ITEM",
        `non-minecraft item ${item.id} must have acquisition metadata or a fixture label in snapshot.coverage`,
        "snapshot.items",
      );
    }
  }

  return { schemaVersion: 1, items, recipes, ...(Object.hasOwn(snapshot, "coverage") ? { coverage } : []) };
}

function aggregateTerms(terms) {
  const result = new Map();
  for (const term of terms) {
    const value = parseRational(term.count, { label: "count", positive: true });
    result.set(term.id, add(result.get(term.id) ?? ZERO, value));
  }
  return result;
}

function normalizeTaxonomy(taxonomy, itemById) {
  exactKeys(taxonomy,
    ["schemaVersion", "families", "classifications", "nodes", "relations"],
    ["schemaVersion", "families", "classifications"],
    "taxonomy");
  checkSchemaVersion(taxonomy.schemaVersion, "taxonomy.schemaVersion");
  const families = array(taxonomy.families, "taxonomy.families", MAX_ITEMS).map((family, index) => {
    const path = `taxonomy.families[${index}]`;
    exactKeys(family, ["id", "members"], ["id", "members"], path);
    const id = text(family.id, `${path}.id`, { max: 256 });
    const members = normalizeStringArray(family.members, `${path}.members`, { ids: true, max: MAX_ITEMS });
    for (const member of members) {
      if (!itemById.has(member)) fail("UNKNOWN_ITEM_REFERENCE", `family references unregistered item ${member}`, `${path}.members`);
    }
    if (members.length === 0) fail("INVALID_TAXONOMY", "families must contain at least one member", path);
    return { id, members };
  }).sort((left, right) => compareText(left.id, right.id));
  const familyIds = families.map(family => family.id);
  if (new Set(familyIds).size !== familyIds.length) fail("DUPLICATE_FAMILY", "family ids must be unique", "taxonomy.families");

  const hasNodes = Object.hasOwn(taxonomy, "nodes");
  const nodes = hasNodes ? normalizeTaxonomyNodes(taxonomy.nodes) : undefined;
  const nodeById = hasNodes ? new Map(nodes.map(node => [node.id, node])) : null;
  const relations = Object.hasOwn(taxonomy, "relations")
    ? normalizeTaxonomyRelations(taxonomy.relations, nodeById, itemById)
    : undefined;
  if (relations?.length > 0 && !nodeById) {
    fail("INVALID_TAXONOMY", "relations require a taxonomy.nodes registry", "taxonomy.relations");
  }
  if (nodeById && relations) validateIsACycles(nodes, relations);

  const classifications = normalizeClassifications(
    taxonomy.classifications,
    itemById,
    "taxonomy.classifications",
    false,
    nodeById,
  );
  return {
    schemaVersion: 1,
    families,
    classifications,
    ...(nodes ? { nodes } : {}),
    ...(relations ? { relations } : {}),
  };
}

function normalizeTaxonomyNodes(values) {
  const nodes = array(values, "taxonomy.nodes", MAX_ITEMS).map((node, index) => {
    const path = `taxonomy.nodes[${index}]`;
    exactKeys(node, ["id", "facet", "label"], ["id", "facet"], path);
    const id = itemId(node.id, `${path}.id`);
    if (!TAXONOMY_FACETS.includes(node.facet)) {
      fail("INVALID_TAXONOMY_FACET", `facet must be one of ${TAXONOMY_FACETS.join(", ")}`, `${path}.facet`);
    }
    return {
      id,
      facet: node.facet,
      ...(Object.hasOwn(node, "label") ? { label: text(node.label, `${path}.label`, { max: 256 }) } : {}),
    };
  }).sort((left, right) => compareText(left.id, right.id));
  const ids = nodes.map(node => node.id);
  if (new Set(ids).size !== ids.length) fail("DUPLICATE_TAXONOMY_NODE", "taxonomy node ids must be unique", "taxonomy.nodes");
  return nodes;
}

function normalizeTaxonomyRelations(values, nodeById, itemById) {
  const relations = array(values, "taxonomy.relations", MAX_ITEMS).map((relation, index) => {
    const path = `taxonomy.relations[${index}]`;
    exactKeys(relation, ["type", "from", "to"], ["type", "from", "to"], path);
    if (!TAXONOMY_RELATION_TYPES.includes(relation.type)) {
      fail(
        "INVALID_TAXONOMY_RELATION",
        `type must be one of ${TAXONOMY_RELATION_TYPES.join(", ")}`,
        `${path}.type`,
      );
    }
    const from = itemId(relation.from, `${path}.from`);
    const to = itemId(relation.to, `${path}.to`);
    if (!nodeById) {
      fail("INVALID_TAXONOMY", "relations require a taxonomy.nodes registry", path);
    }
    if (!nodeById.has(from) && !itemById.has(from)) {
      fail("UNKNOWN_TAXONOMY_NODE", `relation source ${from} is not registered`, `${path}.from`);
    }
    if (!nodeById.has(to) && !itemById.has(to)) {
      fail("UNKNOWN_TAXONOMY_NODE", `relation target ${to} is not registered`, `${path}.to`);
    }
    const fromFacet = nodeById.get(from)?.facet ?? (itemById.has(from) ? "material" : undefined);
    const toFacet = nodeById.get(to)?.facet ?? (itemById.has(to) ? "material" : undefined);
    if (relation.type === "is_a" && fromFacet !== toFacet) {
      fail("CROSS_FACET_IS_A", "is_a relations must connect nodes in the same facet", path);
    }
    return { type: relation.type, from, to };
  }).sort((left, right) =>
    compareText(left.type, right.type) || compareText(left.from, right.from) || compareText(left.to, right.to));
  const identities = relations.map(relation => `${relation.type}\u0000${relation.from}\u0000${relation.to}`);
  if (new Set(identities).size !== identities.length) {
    fail("DUPLICATE_TAXONOMY_RELATION", "taxonomy relations must be unique", "taxonomy.relations");
  }
  return relations;
}

function validateIsACycles(nodes, relations) {
  const vertices = new Set(nodes.map(node => node.id));
  for (const relation of relations) {
    if (relation.type !== "is_a") continue;
    vertices.add(relation.from);
    vertices.add(relation.to);
  }
  const indegree = new Map([...vertices].map(id => [id, 0]));
  const outgoing = new Map();
  for (const relation of relations) {
    if (relation.type !== "is_a") continue;
    const children = outgoing.get(relation.from) ?? [];
    children.push(relation.to);
    outgoing.set(relation.from, children);
    indegree.set(relation.to, indegree.get(relation.to) + 1);
  }
  const queue = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id).sort(compareText);
  let visited = 0;
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    visited += 1;
    for (const parent of (outgoing.get(id) ?? []).sort(compareText)) {
      indegree.set(parent, indegree.get(parent) - 1);
      if (indegree.get(parent) === 0) queue.push(parent);
    }
  }
  if (visited !== vertices.size) {
    const cyclic = [...indegree].filter(([, degree]) => degree > 0).map(([id]) => id).sort(compareText);
    fail(
      "TAXONOMY_IS_A_CYCLE",
      `is_a relationships must be acyclic; cycle involves ${cyclic.join(", ")}`,
      "taxonomy.relations",
    );
  }
}

function normalizeClassifications(values, itemById, path, proposal, nodeById = null) {
  return array(values, path, MAX_ITEMS).map((classification, index) => {
    const currentPath = `${path}[${index}]`;
    const allowed = proposal
      ? ["id", "category", "categories", "evidence", "confidence"]
      : ["id", "category", "categories"];
    exactKeys(classification, allowed, ["id"], currentPath);
    const id = itemId(classification.id, `${currentPath}.id`);
    if (!itemById.has(id)) fail("UNKNOWN_ITEM_REFERENCE", `classification references unregistered item ${id}`, `${currentPath}.id`);
    if (Object.hasOwn(classification, "category") && Object.hasOwn(classification, "categories")) {
      fail("INVALID_SCHEMA", "use either category or categories, not both", currentPath);
    }
    const categories = Object.hasOwn(classification, "category")
      ? [text(classification.category, `${currentPath}.category`, { max: 256 })]
      : normalizeCategoryArray(
        classification.categories === undefined ? [] : classification.categories,
        `${currentPath}.categories`,
      );
    if (categories.length === 0) fail("INVALID_TAXONOMY", "classification must name at least one category", currentPath);
    if (nodeById) {
      for (const category of categories) {
        if (ID_PATTERN.test(category) && !nodeById.has(category)) {
          fail(
            "UNKNOWN_TAXONOMY_NODE",
            `classification category ${category} is not registered`,
            `${currentPath}.categories`,
          );
        }
      }
    }
    const normalized = { id, categories };
    if (proposal) {
      normalized.evidence = normalizeEvidence(
        classification.evidence === undefined ? [] : classification.evidence,
        `${currentPath}.evidence`,
      );
      normalized.confidence = normalizeConfidence(classification.confidence, `${currentPath}.confidence`);
    }
    return normalized;
  }).sort((left, right) => compareText(left.id, right.id) || compareText(canonical(left), canonical(right)));
}

function normalizeBaseline(baseline, itemById) {
  exactKeys(baseline, ["schemaVersion", "values"], ["schemaVersion", "values"], "baseline");
  checkSchemaVersion(baseline.schemaVersion, "baseline.schemaVersion");
  const values = array(baseline.values, "baseline.values", MAX_ITEMS).map((entry, index) => {
    const path = `baseline.values[${index}]`;
    exactKeys(entry, ["id", "value", "fixed", "components"], ["id", "value"], path);
    const id = itemId(entry.id, `${path}.id`);
    if (!itemById.has(id)) fail("UNKNOWN_ITEM_REFERENCE", `baseline references unregistered item ${id}`, `${path}.id`);
    const variant = normalizeVariant(id, entry.components, `${path}.components`);
    const value = rationalInput(entry.value, `${path}.value`, { nonNegative: true });
    if (Object.hasOwn(entry, "fixed") && typeof entry.fixed !== "boolean") fail("INVALID_SCHEMA", "fixed must be a boolean", `${path}.fixed`);
    return {
      id,
      key: variant.key,
      value: formatRational(value),
      ...(Object.hasOwn(entry, "fixed") ? { fixed: entry.fixed } : {}),
      ...(variant.components ? { components: variant.components } : {}),
    };
  }).sort((left, right) => compareText(left.key, right.key));
  ensureUniqueKeys(values, "baseline.values");
  return { schemaVersion: 1, values };
}

function normalizeRules(rules, itemById) {
  exactKeys(rules, ["schemaVersion", "values", "preferences"], ["schemaVersion", "values"], "rules");
  checkSchemaVersion(rules.schemaVersion, "rules.schemaVersion");
  const values = array(rules.values, "rules.values", MAX_RULES).map((entry, index) => {
    const path = `rules.values[${index}]`;
    exactKeys(entry, ["id", "quantity", "value", "influence", "components"], ["id", "quantity", "value", "influence"], path);
    const id = itemId(entry.id, `${path}.id`);
    if (!itemById.has(id)) fail("UNKNOWN_ITEM_REFERENCE", `owner rule references unregistered item ${id}`, `${path}.id`);
    const variant = normalizeVariant(id, entry.components, `${path}.components`);
    const quantity = rationalInput(entry.quantity, `${path}.quantity`, { positive: true });
    const value = rationalInput(entry.value, `${path}.value`, { nonNegative: true });
    if (!["both", "recipes", "family", "none"].includes(entry.influence)) {
      fail("INVALID_SCHEMA", 'influence must be "both", "recipes", "family", or "none"', `${path}.influence`);
    }
    return {
      id,
      key: variant.key,
      quantity: formatRational(quantity),
      value: formatRational(value),
      unitValue: formatRational(divide(value, quantity)),
      influence: entry.influence,
      ...(variant.components ? { components: variant.components } : {}),
    };
  }).sort((left, right) => compareText(left.key, right.key));
  ensureUniqueKeys(values, "rules.values");

  const preferences = array(
    rules.preferences === undefined ? [] : rules.preferences,
    "rules.preferences",
    MAX_ITEMS,
  ).map((preference, index) => {
    const path = `rules.preferences[${index}]`;
    exactKeys(preference, ["family", "multiplier"], ["family", "multiplier"], path);
    const family = text(preference.family, `${path}.family`, { max: 256 });
    const multiplier = rationalInput(preference.multiplier, `${path}.multiplier`, { positive: true });
    if (compare(multiplier, rational(100n)) > 0) fail("SCHEMA_LIMIT", "family preference multiplier must not exceed 100", `${path}.multiplier`);
    return { family, multiplier: formatRational(multiplier) };
  }).sort((left, right) => compareText(left.family, right.family));
  const preferenceIds = preferences.map(preference => preference.family);
  if (new Set(preferenceIds).size !== preferenceIds.length) fail("DUPLICATE_PREFERENCE", "family preferences must be unique", "rules.preferences");
  return { schemaVersion: 1, values, preferences };
}

function normalizeCalculation(calculation) {
  exactKeys(calculation, ["schemaVersion", "familyWeight", "maxFamilyMovement"], ["schemaVersion", "familyWeight", "maxFamilyMovement"], "calculation");
  checkSchemaVersion(calculation.schemaVersion, "calculation.schemaVersion");
  const familyWeight = rationalInput(calculation.familyWeight, "calculation.familyWeight", { nonNegative: true });
  const maxFamilyMovement = rationalInput(calculation.maxFamilyMovement, "calculation.maxFamilyMovement", { nonNegative: true });
  if (compare(familyWeight, ONE) > 0) fail("INVALID_CALCULATION", "familyWeight must be between 0 and 1", "calculation.familyWeight");
  if (compare(maxFamilyMovement, ONE) > 0) fail("INVALID_CALCULATION", "maxFamilyMovement must be between 0 and 1", "calculation.maxFamilyMovement");
  return { schemaVersion: 1, familyWeight: formatRational(familyWeight), maxFamilyMovement: formatRational(maxFamilyMovement) };
}

function normalizePolicy(policy = DEFAULT_POLICY) {
  exactKeys(policy, ["schemaVersion", "prohibitions"], ["schemaVersion", "prohibitions"], "policy");
  checkSchemaVersion(policy.schemaVersion, "policy.schemaVersion");
  const prohibitions = array(policy.prohibitions, "policy.prohibitions", MAX_ITEMS).map((prohibition, index) => {
    const path = `policy.prohibitions[${index}]`;
    exactKeys(prohibition, ["id", "targets", "deny", "reason"], ["id", "targets", "deny", "reason"], path);
    const id = text(prohibition.id, `${path}.id`, { max: 256 });
    exactKeys(prohibition.targets, ["items", "tags", "categories"], [], `${path}.targets`);
    const targets = {};
    for (const key of ["items", "tags", "categories"]) {
      if (Object.hasOwn(prohibition.targets, key)) {
        targets[key] = key === "categories"
          ? normalizeCategoryArray(prohibition.targets[key], `${path}.targets.${key}`)
          : normalizeStringArray(prohibition.targets[key], `${path}.targets.${key}`, { ids: true, max: MAX_ITEMS });
      }
    }
    if (Object.keys(targets).length === 0 || Object.values(targets).every(values => values.length === 0)) {
      fail("INVALID_POLICY", "prohibition must specify at least one target", `${path}.targets`);
    }
    const deny = normalizeStringArray(prohibition.deny, `${path}.deny`, { max: 8 });
    if (deny.some(action => !["accept_as_offering", "grant_as_reward"].includes(action))) {
      fail("INVALID_POLICY", "deny actions must be accept_as_offering or grant_as_reward", `${path}.deny`);
    }
    if (deny.length === 0) fail("INVALID_POLICY", "prohibition must deny at least one action", `${path}.deny`);
    return { id, targets, deny, reason: text(prohibition.reason, `${path}.reason`) };
  }).sort((left, right) => compareText(left.id, right.id));
  const ids = prohibitions.map(prohibition => prohibition.id);
  if (new Set(ids).size !== ids.length) fail("DUPLICATE_PROHIBITION", "prohibition ids must be unique", "policy.prohibitions");
  return { schemaVersion: 1, prohibitions };
}

function normalizeEvidence(evidence, path) {
  const result = array(evidence, path, MAX_EVIDENCE).map((entry, index) =>
    text(entry, `${path}[${index}]`, { max: 1_024 }));
  if (new Set(result).size !== result.length) fail("INVALID_SCHEMA", "evidence entries must be unique", path);
  return result.sort(compareText);
}

function normalizeConfidence(value, path) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    fail("INVALID_SCHEMA", "confidence must be a finite number from 0 through 1", path);
  }
  return Object.is(value, -0) ? 0 : value;
}

function normalizeProposals(proposals, itemById, taxonomyNodeById = null) {
  const normalizedProposals = array(proposals, "proposals", MAX_PROPOSALS).map((proposal, index) => {
    const path = `proposals[${index}]`;
    exactKeys(proposal, ["schemaVersion", "id", "snapshotHash", "values", "classifications"],
      ["schemaVersion", "id", "snapshotHash", "values"], path);
    checkSchemaVersion(proposal.schemaVersion, `${path}.schemaVersion`);
    const id = text(proposal.id, `${path}.id`, { max: 256 });
    const snapshotHash = text(proposal.snapshotHash, `${path}.snapshotHash`, { max: 64 });
    if (!HASH_PATTERN.test(snapshotHash)) fail("INVALID_HASH", "snapshotHash must be a lowercase SHA-256 digest", `${path}.snapshotHash`);
    const values = array(proposal.values, `${path}.values`, MAX_PROPOSAL_VALUES).map((entry, valueIndex) => {
      const valuePath = `${path}.values[${valueIndex}]`;
      exactKeys(entry, ["id", "value", "evidence", "confidence", "components"],
        ["id", "value", "evidence", "confidence"], valuePath);
      const item = itemId(entry.id, `${valuePath}.id`);
      if (!itemById.has(item)) fail("UNKNOWN_ITEM_REFERENCE", `proposal references unregistered item ${item}`, `${valuePath}.id`);
      const variant = normalizeVariant(item, entry.components, `${valuePath}.components`);
      const value = rationalInput(entry.value, `${valuePath}.value`, { nonNegative: true });
      return {
        id: item,
        key: variant.key,
        value: formatRational(value),
        evidence: normalizeEvidence(entry.evidence, `${valuePath}.evidence`),
        confidence: normalizeConfidence(entry.confidence, `${valuePath}.confidence`),
        ...(variant.components ? { components: variant.components } : {}),
      };
    }).sort((left, right) => compareText(left.key, right.key));
    ensureUniqueKeys(values, `${path}.values`);
    const classifications = normalizeClassifications(
      proposal.classifications === undefined ? [] : proposal.classifications,
      itemById,
      `${path}.classifications`,
      true,
      taxonomyNodeById,
    );
    return { schemaVersion: 1, id, snapshotHash, values, classifications };
  }).sort((left, right) => compareText(left.id, right.id));
  const totalValues = normalizedProposals.reduce((total, proposal) => total + proposal.values.length, 0);
  if (totalValues > MAX_TOTAL_PROPOSAL_VALUES) {
    fail("SCHEMA_LIMIT", `proposals may contain at most ${MAX_TOTAL_PROPOSAL_VALUES} values in total`, "proposals");
  }
  return normalizedProposals;
}

function ensureUniqueKeys(values, path) {
  const keys = values.map(value => value.key);
  if (new Set(keys).size !== keys.length) fail("DUPLICATE_VALUE", "duplicate value identity", path);
}

function normalizeInput(input) {
  exactKeys(input,
    ["schemaVersion", "snapshot", "taxonomy", "baseline", "rules", "proposals", "calculation", "policy"],
    ["schemaVersion", "snapshot", "taxonomy", "baseline", "rules", "calculation"],
    "input");
  checkSchemaVersion(input.schemaVersion, "schemaVersion");
  const snapshot = normalizeSnapshot(input.snapshot);
  const itemById = new Map(snapshot.items.map(item => [item.id, item]));
  const taxonomy = normalizeTaxonomy(input.taxonomy, itemById);
  const taxonomyNodeById = taxonomy.nodes
    ? new Map(taxonomy.nodes.map(node => [node.id, node]))
    : null;
  const baseline = normalizeBaseline(input.baseline, itemById);
  const rules = normalizeRules(input.rules, itemById);
  const familyIds = new Set(taxonomy.families.map(family => family.id));
  for (const preference of rules.preferences) {
    if (!familyIds.has(preference.family)) {
      fail("UNKNOWN_FAMILY", `preference references unknown family ${preference.family}`, "rules.preferences");
    }
  }
  const calculation = normalizeCalculation(input.calculation);
  const policy = normalizePolicy(Object.hasOwn(input, "policy") ? input.policy : DEFAULT_POLICY);
  const proposals = normalizeProposals(input.proposals === undefined ? [] : input.proposals, itemById, taxonomyNodeById);
  return { schemaVersion: 1, snapshot, taxonomy, baseline, rules, proposals, calculation, policy };
}

function sourceIdentity(normalizedInput) {
  const { proposals: _proposals, ...source } = normalizedInput;
  return digest(source);
}

export function proposalContextHash(input) {
  const normalized = normalizeInput({ ...input, proposals: [] });
  return sourceIdentity(normalized);
}

export function canonical(value) {
  const seen = new Set();
  function serialize(current, path) {
    if (current === null) return "null";
    if (typeof current === "string" || typeof current === "boolean") return JSON.stringify(current);
    if (typeof current === "number") {
      if (!Number.isFinite(current)) fail("INVALID_CANONICAL_VALUE", "canonical JSON cannot contain a non-finite number", path);
      return JSON.stringify(Object.is(current, -0) ? 0 : current);
    }
    if (typeof current !== "object") fail("INVALID_CANONICAL_VALUE", "canonical JSON supports only JSON values", path);
    if (seen.has(current)) fail("INVALID_CANONICAL_VALUE", "canonical JSON cannot contain cycles", path);
    seen.add(current);
    let result;
    if (Array.isArray(current)) {
      const values = [];
      for (let index = 0; index < current.length; index += 1) {
        if (!Object.hasOwn(current, index)) fail("INVALID_CANONICAL_VALUE", "canonical JSON cannot contain sparse arrays", `${path}[${index}]`);
        values.push(serialize(current[index], `${path}[${index}]`));
      }
      result = `[${values.join(",")}]`;
    } else {
      if (!isRecord(current)) fail("INVALID_CANONICAL_VALUE", "canonical JSON supports only plain objects", path);
      const keys = Object.keys(current).sort(compareText);
      const pairs = [];
      for (const key of keys) {
        if (current[key] === undefined) fail("INVALID_CANONICAL_VALUE", "canonical JSON cannot contain undefined", `${path}.${key}`);
        if (key === "__proto__" || key === "prototype" || key === "constructor") {
          fail("INVALID_CANONICAL_VALUE", `canonical JSON cannot contain unsafe key ${key}`, `${path}.${key}`);
        }
        pairs.push(`${JSON.stringify(key)}:${serialize(current[key], `${path}.${key}`)}`);
      }
      result = `{${pairs.join(",")}}`;
    }
    seen.delete(current);
    return result;
  }
  return serialize(value, "$");
}

export function digest(value) {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

export const DEFAULT_POLICY = Object.freeze({
  schemaVersion: 1,
  prohibitions: [{
    id: "worldspeaker:command-execution",
    targets: {
      items: [
        "minecraft:command_block",
        "minecraft:chain_command_block",
        "minecraft:repeating_command_block",
        "minecraft:command_block_minecart",
      ],
      tags: ["worldspeaker:command_block"],
      categories: ["worldspeaker:command_block"],
    },
    deny: ["accept_as_offering", "grant_as_reward"],
    reason: "Command execution blocks are outside the private economy.",
  }],
});

function normalizeDefaultInput(input) {
  return normalizeInput(input);
}

function isAnchor(id) {
  return id === "minecraft:diamond" || id === "minecraft:diamond_block";
}

function anchorValue(id) {
  return id === "minecraft:diamond" ? ONE : rational(9n);
}

function percentRatio(value, reference) {
  if (isZero(reference)) return undefined;
  return subtract(divide(value, reference), ONE);
}

function familyValues(normalized, entries, coverage) {
  const baseByKey = new Map(normalized.baseline.values.map(value => [value.key, value]));
  const ruleByKey = new Map(normalized.rules.values.map(value => [value.key, value]));
  const preferenceByFamily = new Map(normalized.rules.preferences.map(preference => [
    preference.family,
    parseRational(preference.multiplier),
  ]));
  const familyWeight = parseRational(normalized.calculation.familyWeight);
  const maxMovement = parseRational(normalized.calculation.maxFamilyMovement);
  const signals = new Map();

  for (const rule of normalized.rules.values) {
    if (!["both", "family"].includes(rule.influence)) continue;
    if (rule.components) continue;
    const baseline = baseByKey.get(rule.id);
    if (!baseline) {
      coverage.push({
        kind: "family_influence_unavailable",
        id: rule.id,
        reason: "owner family influence requires a baseline reference value",
      });
      continue;
    }
    const ratioDelta = percentRatio(parseRational(rule.unitValue), parseRational(baseline.value));
    if (ratioDelta === undefined) {
      coverage.push({
        kind: "family_influence_unavailable",
        id: rule.id,
        reason: "zero baseline reference cannot define proportional family movement",
      });
      continue;
    }
    for (const family of normalized.taxonomy.families) {
      if (!family.members.includes(rule.id)) continue;
      const preference = preferenceByFamily.get(family.id) ?? ONE;
      const delta = multiply(multiply(ratioDelta, familyWeight), preference);
      for (const targetId of family.members) {
        if (targetId === rule.id || ruleByKey.has(targetId) || isAnchor(targetId)) continue;
        const targetBaseline = baseByKey.get(targetId);
        if (!targetBaseline || targetBaseline.fixed === true) continue;
        const list = signals.get(targetId) ?? [];
        list.push({ delta, familyId: family.id, ruleId: rule.id });
        signals.set(targetId, list);
      }
    }
  }

  for (const [targetId, contributions] of signals) {
    const target = entries.get(targetId);
    const baseline = baseByKey.get(targetId);
    if (!target || !baseline || target.components) continue;
    let total = ZERO;
    for (const contribution of contributions) total = add(total, contribution.delta);
    const movement = clamp(divide(total, rational(BigInt(contributions.length))), rational(-maxMovement.n, maxMovement.d), maxMovement);
    const factor = add(ONE, movement);
    const materialValue = parseRational(baseline.value);
    const value = multiply(materialValue, factor);
    target.materialValue = formatRational(materialValue);
    target.value = formatRational(value);
    target.effectiveValue = target.value;
    target.familyMultiplier = formatRational(factor);
    target.divineAdjustment = formatRational(subtract(value, materialValue));
    target.status = "known";
    target.source = "family-influence";
    target.familyMovement = formatRational(movement);
    target.appliedRules = contributions.map(contribution => ({
      kind: "family-influence",
      ruleId: contribution.ruleId,
      familyId: contribution.familyId,
      movement: formatRational(contribution.delta),
    })).sort((left, right) =>
      compareText(left.familyId, right.familyId) || compareText(left.ruleId, right.ruleId));
  }
}

function policyMatchesItem(policy, itemId, tags, categories, action) {
  const matches = [];
  const tagSet = new Set(tags ?? []);
  const categorySet = new Set(categories ?? []);
  for (const prohibition of policy.prohibitions) {
    if (!prohibition.deny.includes(action)) continue;
    const targets = prohibition.targets;
    if (
      (targets.items ?? []).includes(itemId) ||
      (targets.tags ?? []).some(tag => tagSet.has(tag)) ||
      (targets.categories ?? []).some(category => categorySet.has(category))
    ) {
      matches.push({ id: prohibition.id, reason: prohibition.reason });
    }
  }
  return matches;
}

function categoryLookup(taxonomy) {
  const result = new Map();
  const classifications = taxonomy.effectiveClassifications ?? taxonomy.classifications;
  for (const classification of classifications) {
    const categories = result.get(classification.id) ?? [];
    categories.push(...classification.categories);
    result.set(classification.id, [...new Set(categories)].sort(compareText));
  }
  return result;
}

function variantIsProhibited(input, id) {
  const item = input.snapshot.items.find(entry => entry.id === id);
  const proposed = input.proposals.flatMap(proposal => proposal.classifications);
  const categories = effectiveClassifications(
    input.taxonomy.classifications,
    proposed,
    input.taxonomy,
    input.snapshot.items.map(snapshotItem => snapshotItem.id),
  );
  const itemCategories = categoryLookup({ classifications: categories }).get(id) ?? [];
  return policyMatchesItem(input.policy, id, item?.tags ?? [], itemCategories, "accept_as_offering").length > 0 ||
    policyMatchesItem(input.policy, id, item?.tags ?? [], itemCategories, "grant_as_reward").length > 0;
}

function effectiveClassifications(ownerClassifications, proposedClassifications, taxonomy = {}, itemIds = []) {
  const categoriesById = new Map();
  const isAParents = new Map();
  for (const relation of taxonomy.relations ?? []) {
    if (relation.type !== "is_a") continue;
    const parents = isAParents.get(relation.from) ?? [];
    parents.push(relation.to);
    isAParents.set(relation.from, parents);
  }
  function addNodeAncestry(nodeId, categories) {
    const queue = [nodeId];
    const visited = new Set();
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index];
      if (visited.has(current)) continue;
      visited.add(current);
      categories.add(current);
      queue.push(...(isAParents.get(current) ?? []));
    }
  }
  for (const classification of [...ownerClassifications, ...proposedClassifications]) {
    const categories = categoriesById.get(classification.id) ?? new Set();
    for (const category of classification.categories) addNodeAncestry(category, categories);
    categoriesById.set(classification.id, categories);
  }
  for (const id of itemIds) {
    const parents = isAParents.get(id) ?? [];
    if (parents.length === 0) continue;
    const categories = categoriesById.get(id) ?? new Set();
    for (const parent of parents) addNodeAncestry(parent, categories);
    categoriesById.set(id, categories);
  }
  return [...categoriesById].map(([id, categories]) => ({
    id,
    categories: [...categories].sort(compareText),
  })).sort((left, right) => compareText(left.id, right.id));
}

function isProtectedValue(entry) {
  return Boolean(entry && (
    entry.fixed === true ||
    entry.exact === true ||
    entry.source === "anchor" ||
    entry.source === "fixed-baseline" ||
    entry.source === "owner-rule"
  ));
}

function isPricedEntry(entry) {
  return Boolean(entry && entry.value != null && entry.status !== "conflict");
}

function isDirectOutputValue(entry) {
  return isPricedEntry(entry) && !["recipes", "recipes-from-proposal"].includes(entry.source);
}

function mergeSorted(values) {
  return [...new Set(values)].sort(compareText);
}

function addRecipeEvidence(entry, recipeIds) {
  entry.recipeIds = mergeSorted([...(entry.recipeIds ?? []), ...recipeIds]);
}

function setEffective(entry, value) {
  entry.value = formatRational(value);
  entry.effectiveValue = entry.value;
}

function markAmplifyingCycle(entries, conflict) {
  for (const id of conflict.items) {
    const entry = entries.get(id);
    if (!entry || isProtectedValue(entry)) continue;
    entry.value = null;
    entry.effectiveValue = null;
    entry.materialValue = null;
    entry.divineAdjustment = null;
    entry.status = "conflict";
    entry.reason = "amplifying recipe cycle has no finite cheapest supported value";
    entry.source = null;
    entry.recipeIds = mergeSorted([...(entry.recipeIds ?? []), ...conflict.recipes]);
    delete entry.confidence;
    delete entry.evidence;
    delete entry.proposalIds;
  }
}

function markAmplifyingConsequences(entries, recipes, conflicts) {
  const affected = new Set();
  for (const conflict of conflicts) {
    for (const id of conflict.items) {
      const entry = entries.get(id);
      if (!entry || isProtectedValue(entry)) continue;
      markAmplifyingCycle(entries, { ...conflict, items: [id] });
      affected.add(id);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const recipe of recipes) {
      if (![...recipe.requiredInputs.keys()].some(id => affected.has(id))) continue;
      for (const id of recipe.outputsById.keys()) {
        const entry = entries.get(id);
        if (!entry || isProtectedValue(entry) || affected.has(id)) continue;
        entry.value = null;
        entry.effectiveValue = null;
        entry.materialValue = null;
        entry.divineAdjustment = null;
        entry.status = "conflict";
        entry.reason = "value depends on an amplifying recipe cycle";
        entry.source = null;
        entry.recipeIds = mergeSorted([...(entry.recipeIds ?? []), recipe.id]);
        delete entry.confidence;
        delete entry.evidence;
        delete entry.proposalIds;
        affected.add(id);
        changed = true;
      }
    }
  }
}

// Entry explanation semantics:
// - baselineValue is the authored direct baseline, or null if none existed.
// - materialValue is the cheapest supported forward acquisition before any
//   family multiplier. Exact owner values remain effective overrides.
// - divineAdjustment is the additive difference created only by family
//   influence; it is null where no comparable material basis exists.
// - effectiveValue is always an alias of value.
// - appliedRules and recipeIds identify the authored/family and recipe evidence.
function recipeInputs(recipe) {
  const inputs = aggregateTerms(recipe.inputs);
  for (const [id, count] of aggregateTerms(recipe.returned ?? [])) {
    inputs.set(id, subtract(inputs.get(id) ?? ZERO, count));
  }
  return new Map([...inputs].filter(([, count]) => compare(count, ZERO) > 0));
}

function relaxRecipeCosts(normalized, entries, coverage, checks) {
  // ID-only recipes can see only ID-only owner rules. Component variants are
  // separate value identities and must not block or seed a generic recipe.
  const ownerRulesById = new Map(
    normalized.rules.values.filter(rule => !rule.components).map(rule => [rule.id, rule]),
  );
  const recipes = normalized.snapshot.recipes.map(recipe => ({
    ...recipe,
    requiredInputs: aggregateTerms(recipe.inputs),
    netInputs: recipeInputs(recipe),
    outputsById: aggregateTerms(recipe.outputs),
  }));
  checks.recipeCycles = detectRecipeCycles(recipes);
  const amplifyingCycles = amplifyingRecipeCycles(recipes);
  const blockedRecipeIds = new Set();
  for (const conflict of amplifyingCycles) {
    checks.recipeConflicts.push(conflict);
    for (const recipeId of conflict.recipes) blockedRecipeIds.add(recipeId);
  }
  markAmplifyingConsequences(entries, recipes, amplifyingCycles);

  const underpricedFixed = new Map();
  const multiOutputCoverage = new Set();
  const influenceCoverage = new Set();
  const missingInputCoverage = new Set();
  const negativeResidualCoverage = new Map();
  const maxEvaluations = 10_000_000;
  const maxPasses = Math.min(Math.max(normalized.snapshot.items.length + 1, 2), 10_000);
  let evaluations = 0;
  let stable = false;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const candidates = new Map();
    for (const recipe of recipes) {
      evaluations += 1;
      if (evaluations > maxEvaluations) break;
      const blockedByAmplification = blockedRecipeIds.has(recipe.id);
      const references = new Set([...recipe.requiredInputs.keys(), ...recipe.outputsById.keys()]);
      const blockedByInfluence = [...references].some(id => {
        const rule = ownerRulesById.get(id);
        return rule && !["both", "recipes"].includes(rule.influence);
      });
      if (blockedByInfluence) {
        influenceCoverage.add(recipe.id);
        continue;
      }

      let inputCost = parseRational(recipe.processingDE ?? "0");
      const dependencies = [];
      let inputsAvailable = true;
      for (const id of recipe.requiredInputs.keys()) {
        const entry = entries.get(id);
        if (!isPricedEntry(entry)) {
          inputsAvailable = false;
          missingInputCoverage.add(recipe.id);
          break;
        }
        dependencies.push(entry);
      }
      if (!inputsAvailable) continue;
      for (const [id, quantity] of recipe.netInputs) {
        inputCost = add(inputCost, multiply(quantity, parseRational(entries.get(id).value)));
      }

      const outputIds = [...recipe.outputsById.keys()].sort(compareText);
      let targets;
      if (outputIds.length === 1) {
        targets = outputIds.filter(id => !blockedByAmplification || isProtectedValue(entries.get(id)));
      } else {
        targets = outputIds.filter(targetId => {
          const target = entries.get(targetId);
          if (!target || target.status === "conflict") return false;
          if (blockedByAmplification && !isProtectedValue(target)) return false;
          const mayReprice = target.value == null ||
            target.source === "saved-proposal" ||
            target.source === "recipes" ||
            target.source === "recipes-from-proposal" ||
            isProtectedValue(target);
          if (!mayReprice) return false;
          return outputIds
            .filter(otherId => otherId !== targetId)
            .every(otherId => isDirectOutputValue(entries.get(otherId)));
        });
        if (targets.length === 0) multiOutputCoverage.add(recipe.id);
      }

      for (const targetId of targets) {
        const target = entries.get(targetId);
        if (!target || target.status === "conflict") continue;
        const targetQuantity = recipe.outputsById.get(targetId);
        let residual = inputCost;
        const outputDependencies = [];
        let byproductsAvailable = true;
        for (const [otherId, quantity] of recipe.outputsById) {
          if (otherId === targetId) continue;
          const other = entries.get(otherId);
          if (!isDirectOutputValue(other)) {
            byproductsAvailable = false;
            break;
          }
          residual = subtract(residual, multiply(quantity, parseRational(other.value)));
          outputDependencies.push(other);
        }
        if (!byproductsAvailable) continue;
        const candidateValue = divide(residual, targetQuantity);
        if (candidateValue.n < 0n) {
          negativeResidualCoverage.set(`${recipe.id}\u0000${targetId}`, {
            id: recipe.id,
            item: targetId,
            residual: formatRational(candidateValue),
          });
          continue;
        }
        const usedEntries = [...dependencies, ...outputDependencies];
        const proposalEntries = usedEntries.filter(entry => entry.status === "proposed" || (entry.proposalIds?.length ?? 0) > 0);
        const candidate = {
          value: candidateValue,
          recipeId: recipe.id,
          proposed: proposalEntries.length > 0,
          confidence: proposalEntries.length > 0
            ? Math.min(...proposalEntries.map(entry => entry.confidence ?? 0))
            : undefined,
          evidence: mergeSorted(proposalEntries.flatMap(entry => entry.evidence ?? [])),
          proposalIds: mergeSorted(proposalEntries.flatMap(entry => entry.proposalIds ?? [])),
        };
        const list = candidates.get(targetId) ?? [];
        list.push(candidate);
        candidates.set(targetId, list);
      }
    }

    if (evaluations > maxEvaluations) break;
    let changed = false;
    for (const [id, itemCandidates] of [...candidates].sort(([left], [right]) => compareText(left, right))) {
      const entry = entries.get(id);
      if (!entry || entry.status === "conflict") continue;
      itemCandidates.sort((left, right) =>
        compare(left.value, right.value) ||
        Number(left.proposed) - Number(right.proposed) ||
        compareText(left.recipeId, right.recipeId));
      const cheapestValue = itemCandidates[0].value;
      const cheapest = itemCandidates.filter(candidate => equals(candidate.value, cheapestValue));
      const recipeIds = mergeSorted(cheapest.map(candidate => candidate.recipeId));
      const hasExactRoute = cheapest.some(candidate => !candidate.proposed);
      const selectedProposed = !hasExactRoute && cheapest.some(candidate => candidate.proposed);
      const selectedProposal = cheapest
        .filter(candidate => candidate.proposed)
        .sort((left, right) => (right.confidence ?? 0) - (left.confidence ?? 0))[0];
      if (isProtectedValue(entry)) {
        const protectedValue = parseRational(entry.value);
        if (compare(cheapestValue, protectedValue) < 0) {
          const current = underpricedFixed.get(id);
          if (!current || compare(cheapestValue, current.value) < 0) {
            underpricedFixed.set(id, { id, recipeIds, value: cheapestValue, fixedValue: protectedValue });
          } else if (equals(cheapestValue, current.value)) {
            current.recipeIds = mergeSorted([...current.recipeIds, ...recipeIds]);
          }
          if (entry.materialValue == null || compare(cheapestValue, parseRational(entry.materialValue)) < 0) {
            entry.materialValue = formatRational(cheapestValue);
            entry.recipeIds = recipeIds;
          }
        } else if (equals(cheapestValue, protectedValue)) {
          entry.materialValue ??= formatRational(cheapestValue);
          addRecipeEvidence(entry, recipeIds);
        }
        continue;
      }

      const currentMaterial = entry.materialValue != null
        ? parseRational(entry.materialValue)
        : entry.value != null
          ? parseRational(entry.value)
          : undefined;
      const shouldUpdate = currentMaterial === undefined || compare(cheapestValue, currentMaterial) < 0;
      if (shouldUpdate) {
        entry.materialValue = formatRational(cheapestValue);
        const multiplier = entry.familyMultiplier ? parseRational(entry.familyMultiplier) : ONE;
        const effectiveValue = multiply(cheapestValue, multiplier);
        setEffective(entry, effectiveValue);
        entry.status = selectedProposed ? "proposed" : "known";
        entry.source = selectedProposed ? "recipes-from-proposal" : "recipes";
        entry.recipeIds = recipeIds;
        if (selectedProposed) {
          entry.confidence = selectedProposal.confidence;
          entry.evidence = selectedProposal.evidence;
          entry.proposalIds = selectedProposal.proposalIds;
        } else {
          delete entry.confidence;
          delete entry.evidence;
          delete entry.proposalIds;
        }
        if (entry.familyMultiplier) {
          entry.divineAdjustment = formatRational(subtract(effectiveValue, cheapestValue));
        }
        changed = true;
      } else if (equals(cheapestValue, currentMaterial)) {
        addRecipeEvidence(entry, recipeIds);
      }
    }
    if (!changed) {
      stable = true;
      break;
    }
  }

  for (const conflict of underpricedFixed.values()) {
    checks.recipeConflicts.push({
      items: [conflict.id],
      recipes: conflict.recipeIds,
      reason: "supported production is cheaper than a fixed exact value",
      supportedValue: formatRational(conflict.value),
      fixedValue: formatRational(conflict.fixedValue),
    });
  }
  for (const recipeId of influenceCoverage) {
    coverage.push({
      kind: "recipe_influence_blocked",
      id: recipeId,
      reason: "an owner value in this recipe is not configured to influence recipe derivation",
    });
  }
  for (const recipeId of missingInputCoverage) {
    const recipe = recipes.find(value => value.id === recipeId);
    const missing = [...recipe.requiredInputs.keys()].filter(id => !isPricedEntry(entries.get(id))).sort(compareText);
    if (missing.length === 0) continue;
    coverage.push({
      kind: "recipe_unpriced_input",
      id: recipeId,
      items: missing,
      reason: "forward recipe costing requires valued consumed inputs; unknown inputs are not treated as zero",
    });
  }
  for (const recipeId of multiOutputCoverage) {
    const recipe = recipes.find(value => value.id === recipeId);
    if (recipe.outputsById.size === 0 || [...recipe.outputsById.keys()].every(id => isPricedEntry(entries.get(id)))) continue;
    coverage.push({
      kind: "recipe_multi_output_unallocated",
      id: recipeId,
      reason: "multiple outputs lack one uniquely unpriced target with independently valued byproducts",
    });
  }
  for (const residual of negativeResidualCoverage.values()) {
    coverage.push({
      kind: "recipe_output_cost_unresolved",
      id: residual.id,
      item: residual.item,
      residual: residual.residual,
      reason: "known byproduct value exceeds input and processing cost; negative item values are unsupported",
    });
  }
  for (const cycle of checks.recipeCycles) {
    if (cycle.items.some(id => amplifyingCycles.some(conflict => conflict.items.includes(id)))) continue;
    if (cycle.items.every(id => !isPricedEntry(entries.get(id)))) {
      coverage.push({
        kind: "unresolved_recipe_cycle",
        id: cycle.items[0],
        items: cycle.items,
        reason: "unanchored directed recipe cycle has no valued input path",
      });
    }
  }
  if (!stable) {
    coverage.push({
      kind: "recipe_relaxation_limit",
      id: "worldspeaker:recipes",
      reason: evaluations > maxEvaluations
        ? "deterministic recipe evaluation budget exhausted"
        : "recipe costs did not reach a fixed point within the pass bound",
      evaluations,
    });
    const recipeTouched = new Set(recipes.flatMap(recipe => [...recipe.requiredInputs.keys(), ...recipe.outputsById.keys()]));
    for (const id of recipeTouched) {
      const entry = entries.get(id);
      if (entry && !isProtectedValue(entry)) {
        entry.status = "unknown";
        entry.value = null;
        entry.effectiveValue = null;
        entry.source = null;
        entry.reason = "recipe relaxation bound prevented a proven cheapest value";
      }
    }
  }
}

function detectRecipeCycles(recipes) {
  const adjacency = new Map();
  const vertices = new Set();
  for (const recipe of recipes) {
    const requiredInputs = recipe.requiredInputs ?? aggregateTerms(recipe.inputs);
    const outputs = aggregateTerms(recipe.outputs);
    for (const inputId of requiredInputs.keys()) {
      vertices.add(inputId);
      const edges = adjacency.get(inputId) ?? [];
      for (const outputId of outputs.keys()) {
        vertices.add(outputId);
        edges.push(outputId);
      }
      adjacency.set(inputId, edges);
    }
  }
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const lowLinks = new Map();
  const cycles = [];
  function visit(vertex) {
    indices.set(vertex, index);
    lowLinks.set(vertex, index);
    index += 1;
    stack.push(vertex);
    onStack.add(vertex);
    for (const next of (adjacency.get(vertex) ?? []).sort(compareText)) {
      if (!indices.has(next)) {
        visit(next);
        lowLinks.set(vertex, Math.min(lowLinks.get(vertex), lowLinks.get(next)));
      } else if (onStack.has(next)) {
        lowLinks.set(vertex, Math.min(lowLinks.get(vertex), indices.get(next)));
      }
    }
    if (lowLinks.get(vertex) === indices.get(vertex)) {
      const component = [];
      let current;
      do {
        current = stack.pop();
        onStack.delete(current);
        component.push(current);
      } while (current !== vertex);
      const selfLoop = component.length === 1 && (adjacency.get(component[0]) ?? []).includes(component[0]);
      if (component.length > 1 || selfLoop) cycles.push({ items: component.sort(compareText) });
    }
  }
  for (const vertex of [...vertices].sort(compareText)) if (!indices.has(vertex)) visit(vertex);
  return cycles.sort((left, right) => compareText(left.items.join(","), right.items.join(",")));
}

function stronglyConnectedComponents(adjacency, vertices) {
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const lowLinks = new Map();
  const components = [];
  function visit(vertex) {
    indices.set(vertex, index);
    lowLinks.set(vertex, index);
    index += 1;
    stack.push(vertex);
    onStack.add(vertex);
    for (const next of (adjacency.get(vertex) ?? []).sort(compareText)) {
      if (!indices.has(next)) {
        visit(next);
        lowLinks.set(vertex, Math.min(lowLinks.get(vertex), lowLinks.get(next)));
      } else if (onStack.has(next)) {
        lowLinks.set(vertex, Math.min(lowLinks.get(vertex), indices.get(next)));
      }
    }
    if (lowLinks.get(vertex) === indices.get(vertex)) {
      const component = [];
      let current;
      do {
        current = stack.pop();
        onStack.delete(current);
        component.push(current);
      } while (current !== vertex);
      components.push(component.sort(compareText));
    }
  }
  for (const vertex of [...vertices].sort(compareText)) {
    if (!indices.has(vertex)) visit(vertex);
  }
  return components;
}

function amplifyingRecipeCycles(recipes) {
  const edges = [];
  const adjacency = new Map();
  const vertices = new Set();
  for (const recipe of recipes) {
    // Cost cycles use net consumption: returned catalysts must not inflate the
    // gain ratio. Their gross acquisition is still required by the costing
    // pass, which refuses to price recipes with unknown catalysts.
    const requiredInputs = recipe.requiredInputs ?? aggregateTerms(recipe.inputs);
    const netInputs = recipe.netInputs ?? recipeInputs(recipe);
    const outputs = recipe.outputsById ?? aggregateTerms(recipe.outputs);
    const processingDE = parseRational(recipe.processingDE ?? "0");
    if (!isZero(processingDE) || outputs.size !== 1) continue;
    const [[outputId, outputCount]] = outputs;
    let gainInput;
    if (netInputs.size === 1) {
      gainInput = [...netInputs][0];
    } else if (
      netInputs.size === 0 &&
      requiredInputs.size === 1 &&
      [...requiredInputs.keys()][0] === outputId
    ) {
      // Preserve explicit returned-item self-amplification (for example,
      // one returned catalyst plus two additional copies of itself).
      gainInput = [...requiredInputs][0];
    } else {
      continue;
    }
    const [inputId, inputCount] = gainInput;
    const edge = { inputId, outputId, factor: divide(inputCount, outputCount), recipeId: recipe.id };
    edges.push(edge);
    vertices.add(inputId);
    vertices.add(outputId);
    const outgoing = adjacency.get(inputId) ?? [];
    outgoing.push(outputId);
    adjacency.set(inputId, outgoing);
  }

  const components = stronglyConnectedComponents(adjacency, vertices);
  const componentByItem = new Map();
  components.forEach((component, componentIndex) => {
    for (const id of component) componentByItem.set(id, componentIndex);
  });
  const edgesByComponent = new Map();
  for (const edge of edges) {
    const componentIndex = componentByItem.get(edge.inputId);
    if (componentIndex === undefined || componentIndex !== componentByItem.get(edge.outputId)) continue;
    const group = edgesByComponent.get(componentIndex) ?? [];
    group.push(edge);
    edgesByComponent.set(componentIndex, group);
  }

  const result = [];
  for (const [componentIndex, component] of components.entries()) {
    const componentEdges = edgesByComponent.get(componentIndex) ?? [];
    const selfLoop = component.length === 1 && componentEdges.some(edge => edge.inputId === edge.outputId);
    if (component.length === 1 && !selfLoop) continue;

    // Exact multiplicative Bellman-Ford: a decrease still present on the
    // |V|th pass proves a directed cycle whose unit acquisition factor is < 1.
    const prices = new Map(component.map(id => [id, ONE]));
    let decreasedOnLastPass = false;
    for (let pass = 0; pass < component.length; pass += 1) {
      let decreased = false;
      for (const edge of componentEdges) {
        const candidate = multiply(prices.get(edge.inputId), edge.factor);
        if (compare(candidate, prices.get(edge.outputId)) < 0) {
          prices.set(edge.outputId, candidate);
          decreased = true;
        }
      }
      if (!decreased) {
        decreasedOnLastPass = false;
        break;
      }
      decreasedOnLastPass = pass === component.length - 1;
    }
    if (decreasedOnLastPass) {
      result.push({
        items: component,
        recipes: mergeSorted(componentEdges.map(edge => edge.recipeId)),
        reason: "amplifying zero-cost recipe cycle has no finite cheapest acquisition value",
      });
    }
  }
  return result.sort((left, right) => compareText(left.items.join(","), right.items.join(",")));
}

function checkAnchors(normalized) {
  const baselineByKey = new Map(normalized.baseline.values.map(value => [value.key, value]));
  const ruleByKey = new Map(normalized.rules.values.map(value => [value.key, value]));
  for (const id of ["minecraft:diamond", "minecraft:diamond_block"]) {
    if (!normalized.snapshot.items.some(item => item.id === id)) continue;
    const expected = anchorValue(id);
    const baseline = baselineByKey.get(id);
    if (baseline && !equals(parseRational(baseline.value), expected)) {
      fail("ANCHOR_CONFLICT", `${id} is fixed at ${formatRational(expected)}`, `baseline.values(${id})`);
    }
    const rule = ruleByKey.get(id);
    if (rule && !equals(parseRational(rule.unitValue), expected)) {
      fail("ANCHOR_CONFLICT", `${id} is fixed at ${formatRational(expected)}`, `rules.values(${id})`);
    }
    if (baseline?.fixed === true && rule && !equals(parseRational(baseline.value), parseRational(rule.unitValue))) {
      fail("FIXED_BASELINE_CONFLICT", `owner rule conflicts with fixed baseline for ${id}`, `rules.values(${id})`);
    }
  }
}

function validateFixedBaselineRules(normalized) {
  const baselineByKey = new Map(normalized.baseline.values.map(value => [value.key, value]));
  for (const rule of normalized.rules.values) {
    const baseline = baselineByKey.get(rule.key);
    if (baseline?.fixed === true && !equals(parseRational(baseline.value), parseRational(rule.unitValue))) {
      fail("FIXED_BASELINE_CONFLICT", `owner rule conflicts with fixed baseline for ${rule.key}`, "rules.values");
    }
  }
}

function createEntries(normalized, coverage, checks) {
  const itemById = new Map(normalized.snapshot.items.map(item => [item.id, item]));
  const entries = new Map();
  for (const item of normalized.snapshot.items) {
    entries.set(item.id, {
      id: item.id,
      key: item.id,
      tags: item.tags,
      value: null,
      effectiveValue: null,
      baselineValue: null,
      materialValue: null,
      divineAdjustment: null,
      appliedRules: [],
      recipeIds: [],
      status: "unknown",
      source: null,
    });
  }
  for (const baseline of normalized.baseline.values) {
    const item = itemById.get(baseline.id);
    const existing = entries.get(baseline.key);
    const entry = existing ?? {
      id: baseline.id,
      key: baseline.key,
      tags: item.tags,
      ...(baseline.components ? { components: baseline.components } : {}),
      value: null,
      effectiveValue: null,
      baselineValue: null,
      materialValue: null,
      divineAdjustment: null,
      appliedRules: [],
      recipeIds: [],
      status: "unknown",
      source: null,
    };
    entry.value = baseline.value;
    entry.effectiveValue = baseline.value;
    entry.baselineValue = baseline.value;
    entry.materialValue = baseline.value;
    entry.divineAdjustment = "0";
    entry.status = "known";
    entry.source = baseline.fixed === true ? "fixed-baseline" : "baseline";
    if (baseline.fixed === true) entry.fixed = true;
    if (baseline.components) entry.components = baseline.components;
    entries.set(baseline.key, entry);
  }
  for (const id of itemById.keys()) {
    if (!isAnchor(id)) continue;
    const entry = entries.get(id);
    const value = formatRational(anchorValue(id));
    entry.value = value;
    entry.effectiveValue = value;
    entry.materialValue ??= value;
    entry.divineAdjustment = "0";
    entry.status = "known";
    entry.source = "anchor";
    entry.fixed = true;
  }
  for (const rule of normalized.rules.values) {
    const item = itemById.get(rule.id);
    const entry = entries.get(rule.key) ?? {
      id: rule.id,
      key: rule.key,
      tags: item.tags,
      ...(rule.components ? { components: rule.components } : {}),
      value: null,
      effectiveValue: null,
      baselineValue: null,
      materialValue: null,
      divineAdjustment: null,
      appliedRules: [],
      recipeIds: [],
      status: "unknown",
      source: null,
    };
    entry.value = rule.unitValue;
    entry.effectiveValue = rule.unitValue;
    entry.divineAdjustment = null;
    entry.status = "known";
    entry.source = "owner-rule";
    entry.exact = true;
    entry.appliedRules = [{
      kind: "owner-exact",
      id: rule.id,
      quantity: rule.quantity,
      totalValue: rule.value,
      unitValue: rule.unitValue,
      influence: rule.influence,
    }];
    if (rule.components) entry.components = rule.components;
    entries.set(rule.key, entry);
  }
  for (const proposal of normalized.proposals) {
    for (const proposalValue of proposal.values) {
      if (entries.has(proposalValue.key)) continue;
      const item = itemById.get(proposalValue.id);
      entries.set(proposalValue.key, {
        id: proposalValue.id,
        key: proposalValue.key,
        tags: item.tags,
        ...(proposalValue.components ? { components: proposalValue.components } : {}),
        value: null,
        effectiveValue: null,
        baselineValue: null,
        materialValue: null,
        divineAdjustment: null,
        appliedRules: [],
        recipeIds: [],
        status: "unknown",
        source: null,
      });
    }
  }
  familyValues(normalized, entries, coverage);
  return entries;
}

function applyProposals(normalized, entries, checks, coverage) {
  const proposalContext = sourceIdentity(normalized);
  const candidates = new Map();
  const proposalClassifications = [];
  for (const proposal of normalized.proposals) {
    if (proposal.snapshotHash !== proposalContext) {
      fail(
        "STALE_PROPOSAL",
        `proposal ${proposal.id} was authored for ${proposal.snapshotHash}, but current input context is ${proposalContext}`,
        `proposals(${proposal.id}).snapshotHash`,
      );
    }
    proposalClassifications.push(...proposal.classifications.map(classification => ({
      proposalId: proposal.id,
      ...classification,
    })));
    for (const value of proposal.values) {
      const entry = entries.get(value.key);
      if (!entry || entry.value != null || entry.status === "conflict") continue;
      if (variantIsProhibited(normalized, value.id)) {
        checks.ignoredProposals.push({
          proposalId: proposal.id,
          key: value.key,
          reason: "proposals cannot value prohibited items",
        });
        continue;
      }
      const list = candidates.get(value.key) ?? [];
      list.push({ proposalId: proposal.id, ...value });
      candidates.set(value.key, list);
    }
  }
  for (const [key, values] of candidates) {
    const distinct = [...new Set(values.map(value => value.value))].sort(compareText);
    const entry = entries.get(key);
    if (distinct.length > 1) {
      entry.status = "conflict";
      entry.reason = "saved agent proposals disagree";
      checks.proposalConflicts.push({
        key,
        proposalIds: values.map(value => value.proposalId).sort(compareText),
        values: distinct,
        reason: "saved agent proposals disagree",
      });
      continue;
    }
    const confidence = Math.max(...values.map(value => value.confidence));
    entry.value = distinct[0];
    entry.effectiveValue = entry.value;
    entry.status = "proposed";
    entry.source = "saved-proposal";
    entry.confidence = confidence;
    entry.evidence = [...new Set(values.flatMap(value => value.evidence))].sort(compareText);
    entry.proposalIds = values.map(value => value.proposalId).sort(compareText);
  }
  return proposalClassifications.sort((left, right) => compareText(left.id, right.id) || compareText(left.proposalId, right.proposalId));
}

function prepareCoverage(snapshotCoverage, coverage) {
  const seen = new Set();
  return sortByCanonical([...snapshotCoverage, ...coverage]).filter(entry => {
    const key = canonical(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildEconomy(input) {
  const normalized = normalizeDefaultInput(input);
  checkAnchors(normalized);
  validateFixedBaselineRules(normalized);
  const coverage = [];
  const checks = {
    recipeConflicts: [],
    recipeCycles: [],
    proposalConflicts: [],
    ignoredProposals: [],
  };
  const entries = createEntries(normalized, coverage, checks);
  const proposedClassifications = applyProposals(normalized, entries, checks, coverage);
  const effectiveClassificationRows = effectiveClassifications(
    normalized.taxonomy.classifications,
    proposedClassifications,
    normalized.taxonomy,
    normalized.snapshot.items.map(item => item.id),
  );
  const effectiveTaxonomy = {
    ...normalized.taxonomy,
    effectiveClassifications: effectiveClassificationRows,
  };
  relaxRecipeCosts(normalized, entries, coverage, checks);

  for (const entry of entries.values()) {
    if (entry.status === "conflict") {
      entry.reason ??= "conflicting supported sources prevent a safe value";
      coverage.push({ kind: "valuation_conflict", id: entry.id, key: entry.key, reason: entry.reason });
    }
    if (entry.value == null) {
      entry.reason ??= entry.status === "conflict"
        ? "conflicting exact derivation sources prevent a safe value"
        : "no exact baseline, owner rule, saved proposal, or uniquely supported recipe value";
      coverage.push({ kind: "unknown_value", id: entry.id, key: entry.key, reason: entry.reason });
    }
  }
  checks.recipeConflicts = uniqueByCanonical(checks.recipeConflicts);
  checks.recipeCycles = sortByCanonical(checks.recipeCycles);
  checks.proposalConflicts = sortByCanonical(checks.proposalConflicts);
  checks.ignoredProposals = sortByCanonical(checks.ignoredProposals);

  const classificationCategories = categoryLookup(effectiveTaxonomy);
  const outputEntries = [...entries.values()].map(entry => ({
    ...entry,
    categories: classificationCategories.get(entry.id) ?? [],
  })).sort((left, right) => compareText(left.id, right.id) || compareText(left.key, right.key));
  if (outputEntries.length > MAX_CATALOGUE_ENTRIES) {
    fail("SCHEMA_LIMIT", `catalogue may contain at most ${MAX_CATALOGUE_ENTRIES} entries`, "entries");
  }
  const taxonomy = {
    schemaVersion: 1,
    families: normalized.taxonomy.families,
    classifications: normalized.taxonomy.classifications,
    ...(normalized.taxonomy.nodes ? { nodes: normalized.taxonomy.nodes } : {}),
    ...(normalized.taxonomy.relations ? { relations: normalized.taxonomy.relations } : {}),
    proposedClassifications,
    effectiveClassifications: effectiveClassificationRows,
  };
  const catalogue = {
    schemaVersion: 1,
    inputHash: digest(normalized),
    proposalContextHash: sourceIdentity(normalized),
    entries: outputEntries,
    taxonomy,
    coverage: prepareCoverage(normalized.snapshot.coverage ?? [], coverage),
    policy: normalized.policy,
    checks,
  };
  catalogue.hash = digest(catalogue);
  return catalogue;
}

function normalizeAssessmentRequest(request) {
  exactKeys(request, ["offering", "reward"], [], "request");
  const itemCount = { value: 0 };
  function normalizeStacks(stacks, path, depth = 0) {
    if (depth > MAX_CONTENT_DEPTH) fail("SCHEMA_LIMIT", `nested contents exceed depth ${MAX_CONTENT_DEPTH}`, path);
    return array(stacks === undefined ? [] : stacks, path, MAX_STACKS).map((stack, index) => {
      itemCount.value += 1;
      if (itemCount.value > MAX_STACKS) fail("SCHEMA_LIMIT", `assessment may contain at most ${MAX_STACKS} stacks`, path);
      const currentPath = `${path}[${index}]`;
      exactKeys(stack, ["id", "count", "components", "contents"], ["id", "count"], currentPath);
      const id = itemId(stack.id, `${currentPath}.id`);
      const count = normalizePhysicalStackCount(stack.count, `${currentPath}.count`);
      let components;
      if (Object.hasOwn(stack, "components")) {
        components = safeJson(object(stack.components, `${currentPath}.components`), `${currentPath}.components`);
      }
      const contents = Object.hasOwn(stack, "contents")
        ? normalizeStacks(stack.contents, `${currentPath}.contents`, depth + 1)
        : undefined;
      if (contents?.length > 0 && compare(count, ONE) !== 0) {
        fail(
          "AMBIGUOUS_CONTENT_STACK",
          "a stack with explicit contents must have count 1; per-container contents are not multiplied implicitly",
          currentPath,
        );
      }
      return {
        id,
        count: formatRational(count),
        ...(components !== undefined ? { components } : {}),
        ...(contents !== undefined ? { contents } : {}),
      };
    }).sort((left, right) =>
      compareText(left.id, right.id) ||
      compareText(left.count, right.count) ||
      compareText(canonical(left.components ?? null), canonical(right.components ?? null)) ||
      compareText(canonical(left.contents ?? []), canonical(right.contents ?? [])));
  }
  return {
    offering: normalizeStacks(request.offering, "request.offering"),
    reward: normalizeStacks(request.reward, "request.reward"),
  };
}

function normalizePhysicalStackCount(value, path) {
  const count = normalizeStackCount(value, path);
  if (count.d !== 1n) fail("INVALID_STACK_COUNT", "physical item stack counts must be positive integers", path);
  return count;
}

function catalogueMaps(catalogue) {
  exactKeys(catalogue,
    ["schemaVersion", "inputHash", "proposalContextHash", "hash", "entries", "taxonomy", "coverage", "policy", "checks"],
    ["schemaVersion", "inputHash", "hash", "entries", "taxonomy", "coverage", "policy", "checks"],
    "catalogue");
  checkSchemaVersion(catalogue.schemaVersion, "catalogue.schemaVersion");
  const byKey = new Map();
  const itemById = new Map();
  for (const entry of array(catalogue.entries, "catalogue.entries", MAX_CATALOGUE_ENTRIES)) {
    exactKeys(entry,
      ["id", "key", "tags", "value", "status", "source", "fixed", "exact", "components", "familyMovement",
        "familyMultiplier", "baselineValue", "materialValue", "divineAdjustment", "effectiveValue",
        "appliedRules", "recipeIds", "reason", "confidence", "evidence", "proposalIds", "categories"],
      ["id", "key", "tags", "value", "effectiveValue", "baselineValue", "materialValue", "divineAdjustment",
        "appliedRules", "recipeIds", "status", "source", "categories"],
      "catalogue.entries[]");
    const id = itemId(entry.id, "catalogue.entries[].id");
    text(entry.key, "catalogue.entries[].key", { max: 512 });
    if (!["known", "unknown", "conflict", "proposed"].includes(entry.status)) {
      fail("INVALID_CATALOGUE", "entry status is not supported", `catalogue.entries(${entry.key}).status`);
    }
    if (entry.value !== null) rationalInput(entry.value, `catalogue.entries(${entry.key}).value`, { nonNegative: true });
    if (entry.effectiveValue !== entry.value) {
      fail("INVALID_CATALOGUE", "effectiveValue must remain an alias of value", `catalogue.entries(${entry.key}).effectiveValue`);
    }
    for (const field of ["baselineValue", "materialValue"]) {
      if (entry[field] !== null) rationalInput(entry[field], `catalogue.entries(${entry.key}).${field}`, { nonNegative: true });
    }
    if (entry.divineAdjustment !== null) {
      try {
        parseRational(entry.divineAdjustment, {
          label: `catalogue.entries(${entry.key}).divineAdjustment`,
          allowNegative: true,
        });
      } catch (error) {
        fail("INVALID_CATALOGUE", error.message, `catalogue.entries(${entry.key}).divineAdjustment`);
      }
    }
    byKey.set(entry.key, entry);
    if (entry.key === id) itemById.set(id, entry);
  }
  return { byKey, itemById };
}

export function assess(catalogue, request, policy = catalogue?.policy) {
  const maps = catalogueMaps(catalogue);
  const checks = catalogue.checks ?? {};
  const hasEntryConflicts = catalogue.entries.some(entry => entry.status === "conflict");
  const hasRecordedConflicts = [checks.recipeConflicts, checks.proposalConflicts]
    .some(conflicts => Array.isArray(conflicts) && conflicts.length > 0);
  if (hasEntryConflicts || hasRecordedConflicts) {
    fail(
      "CONFLICTED_CATALOGUE",
      "assessment is refused because the catalogue contains valuation conflicts",
      "catalogue.checks",
    );
  }
  const normalizedPolicy = normalizePolicy(policy);
  const normalizedRequest = normalizeAssessmentRequest(request);
  const tagsById = new Map();
  for (const entry of catalogue.entries) {
    if (entry.key === entry.id) tagsById.set(entry.id, entry.tags ?? []);
  }
  const categories = categoryLookup(catalogue.taxonomy);
  const processSide = (stacks, action) => {
    const violations = [];
    const reasons = [];
    const pricedStacks = [];
    let total = ZERO;
    let knownSubtotal = ZERO;
    let estimatedSubtotal = ZERO;
    let unresolved = false;
    let estimated = false;
    function processStack(stack, path) {
      const itemTags = tagsById.get(stack.id) ?? [];
      const itemCategories = categories.get(stack.id) ?? [];
      const matches = policyMatchesItem(normalizedPolicy, stack.id, itemTags, itemCategories, action);
      for (const match of matches) violations.push({ ...match, id: stack.id, path, action });

      let selectedEntry;
      let unsupportedReason;
      const hasNonEmptyComponents = stack.components && Object.keys(stack.components).length > 0;
      if (hasNonEmptyComponents) {
        if (stack.id === "minecraft:spawner") {
          const parsed = normalizeSpawnerComponents(stack.components, `${path}.components`, { strict: false });
          if (parsed.supported) {
            const key = entryKey(stack.id, parsed.components);
            selectedEntry = maps.byKey.get(key);
            if (!selectedEntry) unsupportedReason = "unconfigured_spawner_variant";
          } else {
            unsupportedReason = parsed.reason;
          }
        } else {
          unsupportedReason = "unsupported_item_components";
        }
      } else {
        selectedEntry = maps.byKey.get(stack.id);
      }

      let stackAmount = ZERO;
      let hasValue = Boolean(selectedEntry && selectedEntry.value !== null && selectedEntry.status !== "conflict");
      if (unsupportedReason) {
        unresolved = true;
        reasons.push({ id: stack.id, path, reason: unsupportedReason });
      } else if (!selectedEntry) {
        unresolved = true;
        reasons.push({ id: stack.id, path, reason: "unknown_item_or_unconfigured_variant" });
      } else if (!hasValue) {
        unresolved = true;
        reasons.push({ id: stack.id, path, reason: selectedEntry.reason ?? selectedEntry.status });
      } else {
        stackAmount = multiply(parseRational(selectedEntry.value), parseRational(stack.count));
        if (selectedEntry.status === "proposed") {
          estimatedSubtotal = add(estimatedSubtotal, stackAmount);
          estimated = true;
        } else {
          knownSubtotal = add(knownSubtotal, stackAmount);
        }
      }

      let contentsTotal = ZERO;
      let contentsKnown = true;
      const contentRows = [];
      for (let index = 0; index < (stack.contents ?? []).length; index += 1) {
        const child = processStack(stack.contents[index], `${path}.contents[${index}]`);
        contentRows.push(child.row);
        contentsTotal = add(contentsTotal, child.amount);
        if (!child.complete) contentsKnown = false;
      }
      if ((stack.contents?.length ?? 0) > 0 && compare(parseRational(stack.count), ONE) !== 0) {
        unresolved = true;
        contentsKnown = false;
        reasons.push({
          id: stack.id,
          path,
          reason: "ambiguous_stacked_contents",
        });
      }
      if (hasValue && contentsKnown && compare(parseRational(stack.count), ONE) === 0) {
        stackAmount = add(stackAmount, contentsTotal);
      } else if (hasValue && (stack.contents?.length ?? 0) > 0) {
        hasValue = false;
      }
      return {
        amount: hasValue ? stackAmount : contentsTotal,
        complete: hasValue && contentsKnown && !unsupportedReason,
        row: {
          id: stack.id,
          count: stack.count,
          key: selectedEntry?.key ?? (unsupportedReason && stack.id === "minecraft:spawner" ? "unresolved-spawner-variant" : stack.id),
          value: hasValue ? formatRational(stackAmount) : null,
          ...(selectedEntry ? {
            valuation: {
              baselineValue: selectedEntry.baselineValue,
              materialValue: selectedEntry.materialValue,
              divineAdjustment: selectedEntry.divineAdjustment,
              effectiveValue: selectedEntry.effectiveValue,
              appliedRules: selectedEntry.appliedRules,
              recipeIds: selectedEntry.recipeIds,
            },
          } : {}),
          status: matches.length > 0 ? "prohibited" : (hasValue ? selectedEntry.status : "unresolved"),
          ...(unsupportedReason ? { reason: unsupportedReason } : {}),
          ...(matches.length > 0 ? { prohibitions: matches.map(match => match.id).sort(compareText) } : {}),
          ...(contentRows.length > 0 ? { contents: contentRows } : {}),
        },
      };
    }
    for (let index = 0; index < stacks.length; index += 1) {
      const result = processStack(stacks[index], `${action}[${index}]`);
      pricedStacks.push(result.row);
      if (result.complete) total = add(total, result.amount);
    }
    const prohibited = violations.length > 0;
    const outcome = prohibited ? "prohibited" : unresolved ? "unresolved" : estimated ? "estimated" : "valued";
    return {
      outcome,
      exact: outcome === "valued",
      total: unresolved ? null : formatRational(total),
      knownSubtotal: formatRational(knownSubtotal),
      estimatedSubtotal: formatRational(estimatedSubtotal),
      stacks: pricedStacks,
      violations: sortByCanonical(violations),
      reasons: sortByCanonical(reasons),
    };
  };

  const offering = processSide(normalizedRequest.offering, "accept_as_offering");
  const reward = processSide(normalizedRequest.reward, "grant_as_reward");
  return {
    schemaVersion: 1,
    catalogueHash: catalogue.hash,
    policyHash: digest(normalizedPolicy),
    offering,
    reward,
  };
}

function deepEqual(left, right) {
  return canonical(left) === canonical(right);
}

export function diffCatalogues(before, after) {
  catalogueMaps(before);
  catalogueMaps(after);
  const beforeEntries = new Map(before.entries.map(entry => [entry.key, entry]));
  const afterEntries = new Map(after.entries.map(entry => [entry.key, entry]));
  const changes = [];
  for (const key of new Set([...beforeEntries.keys(), ...afterEntries.keys()])) {
    const previous = beforeEntries.get(key);
    const current = afterEntries.get(key);
    if (previous && current && deepEqual(previous, current)) continue;
    changes.push({
      id: current?.id ?? previous.id,
      key,
      kind: previous ? current ? "changed" : "removed" : "added",
      ...(previous ? { before: previous } : {}),
      ...(current ? { after: current } : {}),
    });
  }
  const beforeTaxonomy = before.taxonomy;
  const afterTaxonomy = after.taxonomy;
  if (!deepEqual(beforeTaxonomy, afterTaxonomy)) {
    changes.push({
      id: "worldspeaker:taxonomy",
      key: "worldspeaker:taxonomy",
      kind: "changed",
      before: beforeTaxonomy,
      after: afterTaxonomy,
    });
  }
  if (!deepEqual(before.policy, after.policy)) {
    changes.push({
      id: "worldspeaker:policy",
      key: "worldspeaker:policy",
      kind: "changed",
      before: before.policy,
      after: after.policy,
    });
  }
  if (!deepEqual(before.coverage, after.coverage)) {
    changes.push({
      id: "worldspeaker:coverage",
      key: "worldspeaker:coverage",
      kind: "changed",
      before: before.coverage,
      after: after.coverage,
    });
  }
  if (!deepEqual(before.checks, after.checks)) {
    changes.push({
      id: "worldspeaker:checks",
      key: "worldspeaker:checks",
      kind: "changed",
      before: before.checks,
      after: after.checks,
    });
  }
  if (before.inputHash !== after.inputHash && changes.length === 0) {
    changes.push({
      id: "worldspeaker:catalogue-identity",
      key: "worldspeaker:catalogue-identity",
      kind: "changed",
      before: before.inputHash,
      after: after.inputHash,
    });
  }
  return {
    schemaVersion: 1,
    beforeHash: before.hash,
    afterHash: after.hash,
    changes: changes.sort((left, right) => compareText(left.key, right.key) || compareText(left.kind, right.kind)),
  };
}

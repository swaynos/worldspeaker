import test from "node:test";
import assert from "node:assert/strict";

import {
  EconomyError,
  DEFAULT_POLICY,
  assess,
  buildEconomy,
  canonical,
  diffCatalogues,
  digest,
  proposalContextHash,
} from "../src/core.mjs";
import {
  add,
  divide,
  formatRational,
  multiply,
  parseRational,
  subtract,
} from "../src/rational.mjs";
import {
  dirtPreference,
  factoryChange,
  fixtureLabel,
  scenarioInput,
  spawnerComponents,
} from "../fixtures/scenarios.mjs";

function simpleInput({
  ids = ["minecraft:source", "minecraft:product"],
  items = [],
  recipes = [],
  baseline = [],
  rules = [],
  families = [],
  classifications = [],
  nodes,
  relations,
  policy,
  proposals = [],
} = {}) {
  const itemMap = new Map();
  for (const id of ids) itemMap.set(id, { id, tags: [] });
  for (const item of items) itemMap.set(item.id, item);
  const input = {
    schemaVersion: 1,
    snapshot: {
      schemaVersion: 1,
      items: [...itemMap.values()],
      recipes,
      coverage: [...itemMap.keys()].some(id => !id.startsWith("minecraft:"))
        ? [fixtureLabel]
        : [],
    },
    taxonomy: {
      schemaVersion: 1,
      families,
      classifications,
      ...(nodes !== undefined ? { nodes } : {}),
      ...(relations !== undefined ? { relations } : {}),
    },
    baseline: { schemaVersion: 1, values: baseline },
    rules: { schemaVersion: 1, values: rules },
    proposals,
    calculation: { schemaVersion: 1, familyWeight: "1/4", maxFamilyMovement: "1/2" },
  };
  if (policy !== undefined) input.policy = policy;
  return input;
}

function entry(catalogue, id, key = id) {
  return catalogue.entries.find(value => value.id === id && value.key === key);
}

function expectEconomyCode(code, action) {
  assert.throws(action, error => error instanceof EconomyError && error.code === code);
}

test("different-item crafting containers are co-outputs, never free consumed catalysts", () => {
  const input = simpleInput({
    ids: ["minecraft:milk_bucket", "minecraft:bucket", "minecraft:wheat", "minecraft:cake"],
    recipes: [{
      id: "minecraft:cake",
      inputs: [{ id: "minecraft:milk_bucket", count: "3" }, { id: "minecraft:wheat", count: "3" }],
      outputs: [{ id: "minecraft:cake", count: "1" }, { id: "minecraft:bucket", count: "3" }],
      returned: [],
    }],
    baseline: [
      { id: "minecraft:milk_bucket", value: "2", fixed: true },
      { id: "minecraft:wheat", value: "1", fixed: true },
      { id: "minecraft:bucket", value: "1", fixed: true },
    ],
  });
  assert.equal(entry(buildEconomy(input), "minecraft:cake").value, "6");
  input.baseline.values = input.baseline.values.filter(value => value.id !== "minecraft:bucket");
  assert.equal(entry(buildEconomy(input), "minecraft:cake").value, null);
  input.snapshot.recipes[0].outputs = [{ id: "minecraft:cake", count: "1" }];
  input.snapshot.recipes[0].returned = [{ id: "minecraft:bucket", count: "3" }];
  assert.throws(() => buildEconomy(input), /exceeds its consumed quantity/);
});

test("rational arithmetic stays exact and rejects malformed or negative inputs", () => {
  const oneSixteenth = parseRational("1/16");
  const sixtyFourth = parseRational("1/64");
  assert.equal(formatRational(add(oneSixteenth, sixtyFourth)), "5/64");
  assert.equal(formatRational(subtract(oneSixteenth, sixtyFourth)), "3/64");
  assert.equal(formatRational(multiply(parseRational("3/2"), parseRational("4/9"))), "2/3");
  assert.equal(formatRational(divide(parseRational("7/8"), parseRational("14"))), "1/16");
  assert.equal(formatRational(parseRational("0.125")), "1/8");
  for (const value of ["", "-1", "1/-2", "1/0", "NaN", "Infinity", "1e3", " 1"]) {
    assert.throws(() => parseRational(value));
  }
});

test("canonical JSON sorts object keys, preserves array order, and hashes deterministically", () => {
  assert.equal(canonical({ z: 1, a: { y: 2, x: 1 } }), '{"a":{"x":1,"y":2},"z":1}');
  assert.notEqual(digest({ values: [1, 2] }), digest({ values: [2, 1] }));
  assert.throws(() => canonical({ value: Number.NaN }), /non-finite/);
  assert.throws(() => canonical({ value: undefined }), /undefined/);
});

test("fixture preserves exact anchors, dirt preference, bounded family influence, and recipe values", () => {
  const input = dirtPreference(scenarioInput());
  const catalogue = buildEconomy(input);

  assert.equal(entry(catalogue, "minecraft:diamond").value, "1");
  assert.equal(entry(catalogue, "minecraft:diamond_block").value, "9");
  assert.equal(entry(catalogue, "minecraft:dirt").value, "1/1024");
  assert.equal(entry(catalogue, "minecraft:dirt").source, "owner-rule");
  assert.equal(entry(catalogue, "minecraft:dirt").effectiveValue, "1/1024");
  assert.equal(entry(catalogue, "minecraft:dirt").baselineValue, "1/4096");
  assert.equal(entry(catalogue, "minecraft:dirt").materialValue, "1/4096");
  assert.equal(entry(catalogue, "minecraft:dirt").divineAdjustment, null);
  assert.equal(entry(catalogue, "minecraft:dirt").appliedRules[0].kind, "owner-exact");
  assert.equal(entry(catalogue, "minecraft:coarse_dirt").value, "3/4096");
  assert.equal(entry(catalogue, "minecraft:coarse_dirt").familyMovement, "1/2");
  assert.equal(entry(catalogue, "minecraft:coarse_dirt").divineAdjustment, "1/4096");
  assert.ok(entry(catalogue, "minecraft:coarse_dirt").appliedRules.length > 0);
  assert.equal(entry(catalogue, "minecraft:stone").value, "1/8192");
  assert.equal(entry(catalogue, "minecraft:iron_ingot").value, "1/32");
  assert.equal(entry(catalogue, "demo:iron_gear").value, "1/8");
  assert.equal(entry(catalogue, "demo:soil_pot").value, "1/256");
  assert.equal(entry(catalogue, "minecraft:spawner").status, "unknown");
  assert.equal(assess(catalogue, {
    offering: [{ id: "minecraft:dirt", count: "64" }],
    reward: [],
  }).offering.total, "1/16");
});

test("explanation fields represent negative family adjustments without changing material support", () => {
  const input = simpleInput({
    ids: ["minecraft:donor", "minecraft:relative"],
    baseline: [
      { id: "minecraft:donor", value: "1" },
      { id: "minecraft:relative", value: "10" },
    ],
    rules: [{
      id: "minecraft:donor",
      quantity: "1",
      value: "1/2",
      influence: "family",
    }],
    families: [{ id: "related", members: ["minecraft:donor", "minecraft:relative"] }],
  });
  const catalogue = buildEconomy(input);
  const relative = entry(catalogue, "minecraft:relative");
  assert.equal(relative.baselineValue, "10");
  assert.equal(relative.materialValue, "10");
  assert.equal(relative.divineAdjustment, "-5/4");
  assert.equal(relative.effectiveValue, "35/4");
  assert.equal(assess(catalogue, {
    offering: [{ id: "minecraft:relative", count: "1" }],
    reward: [],
  }).offering.total, "35/4");
});

test("directed recipe costing handles quantities, returns, processing cost, and explicit byproduct offset", () => {
  const input = simpleInput({
    ids: ["minecraft:ore", "minecraft:tool", "minecraft:byproduct", "minecraft:product"],
    baseline: [
      { id: "minecraft:ore", value: "10" },
      { id: "minecraft:tool", value: "4" },
      { id: "minecraft:byproduct", value: "5" },
    ],
    recipes: [{
      id: "minecraft:multi_output",
      inputs: [
        { id: "minecraft:ore", count: "3" },
        { id: "minecraft:tool", count: "2" },
      ],
      returned: [{ id: "minecraft:tool", count: "1" }],
      processingDE: "1",
      outputs: [
        { id: "minecraft:product", count: "2" },
        { id: "minecraft:byproduct", count: "1" },
      ],
    }],
  });
  assert.equal(entry(buildEconomy(input), "minecraft:product").value, "15");
});

test("unknown ingredients are never treated as free and underdetermined multi-output recipes stay unknown", () => {
  const input = simpleInput({
    ids: ["minecraft:unpriced_input", "minecraft:product", "minecraft:byproduct"],
    recipes: [{
      id: "minecraft:unknown_conversion",
      inputs: [{ id: "minecraft:unpriced_input", count: "1" }],
      outputs: [
        { id: "minecraft:product", count: "1" },
        { id: "minecraft:byproduct", count: "1" },
      ],
    }],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:product").value, null);
  assert.equal(entry(catalogue, "minecraft:unpriced_input").value, null);
  assert.ok(catalogue.coverage.some(value => value.kind === "unknown_value" && value.id === "minecraft:product"));
});

test("returned catalysts require priced acquisition evidence and self-amplifying returns are blocked", () => {
  const amplifying = simpleInput({
    ids: ["minecraft:catalyst"],
    recipes: [{
      id: "minecraft:catalyst_doubling",
      inputs: [{ id: "minecraft:catalyst", count: "1" }],
      returned: [{ id: "minecraft:catalyst", count: "1" }],
      outputs: [{ id: "minecraft:catalyst", count: "2" }],
    }],
  });
  const unresolved = buildEconomy(amplifying);
  assert.equal(entry(unresolved, "minecraft:catalyst").value, null);
  assert.equal(entry(unresolved, "minecraft:catalyst").status, "conflict");
  assert.equal(unresolved.checks.recipeCycles.length, 1);
  assert.ok(unresolved.checks.recipeConflicts.some(value => /amplifying/.test(value.reason)));

  const supportedCatalyst = simpleInput({
    ids: ["minecraft:catalyst", "minecraft:product"],
    baseline: [{ id: "minecraft:catalyst", value: "2" }],
    recipes: [{
      id: "minecraft:use_reusable_catalyst",
      inputs: [{ id: "minecraft:catalyst", count: "1" }],
      returned: [{ id: "minecraft:catalyst", count: "1" }],
      outputs: [{ id: "minecraft:product", count: "1" }],
    }],
  });
  const supported = buildEconomy(supportedCatalyst);
  assert.equal(entry(supported, "minecraft:product").value, "0");
  assert.equal(entry(supported, "minecraft:product").status, "known");
  assert.equal(supported.checks.recipeConflicts.length, 0);
});

test("alternate recipe paths select the cheapest supported forward acquisition", () => {
  const input = simpleInput({
    ids: ["minecraft:source_a", "minecraft:source_b", "minecraft:product"],
    baseline: [
      { id: "minecraft:source_a", value: "2" },
      { id: "minecraft:source_b", value: "3" },
    ],
    recipes: [
      { id: "minecraft:path_a", inputs: [{ id: "minecraft:source_a", count: "1" }], outputs: [{ id: "minecraft:product", count: "1" }] },
      { id: "minecraft:path_b", inputs: [{ id: "minecraft:source_b", count: "1" }], outputs: [{ id: "minecraft:product", count: "1" }] },
    ],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:product").value, "2");
  assert.equal(entry(catalogue, "minecraft:product").status, "known");
  assert.deepEqual(entry(catalogue, "minecraft:product").recipeIds, ["minecraft:path_a"]);
  assert.equal(catalogue.checks.recipeConflicts.length, 0);
});

test("unanchored reversible cycle terminates unresolved; anchored reversible diamond cycle stays exact", () => {
  const unanchored = simpleInput({
    ids: ["minecraft:cycle_a", "minecraft:cycle_b"],
    recipes: [
      { id: "minecraft:a_to_b", inputs: [{ id: "minecraft:cycle_a", count: "1" }], outputs: [{ id: "minecraft:cycle_b", count: "1" }] },
      { id: "minecraft:b_to_a", inputs: [{ id: "minecraft:cycle_b", count: "1" }], outputs: [{ id: "minecraft:cycle_a", count: "1" }] },
    ],
  });
  const unresolved = buildEconomy(unanchored);
  assert.equal(entry(unresolved, "minecraft:cycle_a").value, null);
  assert.equal(entry(unresolved, "minecraft:cycle_b").value, null);
  assert.equal(unresolved.checks.recipeCycles.length, 1);
  assert.equal(unresolved.checks.recipeConflicts.length, 0);
  assert.ok(unresolved.coverage.some(value => value.kind === "unresolved_recipe_cycle"));

  const anchored = scenarioInput();
  const catalogue = buildEconomy(anchored);
  assert.equal(entry(catalogue, "minecraft:diamond").value, "1");
  assert.equal(entry(catalogue, "minecraft:diamond_block").value, "9");
  assert.equal(catalogue.checks.recipeCycles.length, 1);
  assert.equal(catalogue.checks.recipeConflicts.length, 0);
});

test("amplifying recipe cycle is flagged and does not create a free zero value", () => {
  const input = simpleInput({
    ids: ["minecraft:cycle_a", "minecraft:cycle_b"],
    recipes: [
      { id: "minecraft:amplify_a", inputs: [{ id: "minecraft:cycle_a", count: "1" }], outputs: [{ id: "minecraft:cycle_b", count: "2" }] },
      { id: "minecraft:lossy_b", inputs: [{ id: "minecraft:cycle_b", count: "1" }], outputs: [{ id: "minecraft:cycle_a", count: "1" }] },
    ],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:cycle_a").value, null);
  assert.equal(entry(catalogue, "minecraft:cycle_b").value, null);
  assert.equal(entry(catalogue, "minecraft:cycle_a").status, "conflict");
  assert.ok(catalogue.checks.recipeConflicts.some(value => /amplifying/.test(value.reason)));
});

test("amplification with returned catalysts invalidates its SCC and downstream values; assessment fails closed", () => {
  const input = simpleInput({
    ids: [
      "minecraft:diamond",
      "minecraft:catalyst",
      "minecraft:product",
      "minecraft:downstream_product",
      "minecraft:unrelated",
    ],
    baseline: [
      { id: "minecraft:catalyst", value: "0" },
      { id: "minecraft:unrelated", value: "7" },
    ],
    recipes: [
      {
        id: "minecraft:catalyst_supported_amplifier",
        inputs: [
          { id: "minecraft:diamond", count: "1" },
          { id: "minecraft:catalyst", count: "1" },
        ],
        returned: [{ id: "minecraft:catalyst", count: "1" }],
        outputs: [{ id: "minecraft:product", count: "2" }],
      },
      {
        id: "minecraft:product_to_diamond",
        inputs: [{ id: "minecraft:product", count: "1" }],
        outputs: [{ id: "minecraft:diamond", count: "1" }],
      },
      {
        id: "minecraft:downstream_conversion",
        inputs: [{ id: "minecraft:product", count: "1" }],
        outputs: [{ id: "minecraft:downstream_product", count: "1" }],
      },
    ],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:catalyst").value, "0");
  assert.equal(entry(catalogue, "minecraft:diamond").value, "1");
  assert.equal(entry(catalogue, "minecraft:diamond").source, "anchor");
  for (const id of ["minecraft:product", "minecraft:downstream_product"]) {
    assert.equal(entry(catalogue, id).value, null, id);
    assert.equal(entry(catalogue, id).status, "conflict", id);
  }
  assert.equal(entry(catalogue, "minecraft:unrelated").value, "7");
  assert.ok(catalogue.checks.recipeConflicts.some(value =>
    value.items.includes("minecraft:diamond") &&
    value.items.includes("minecraft:product") &&
    /amplifying/.test(value.reason)));
  expectEconomyCode("CONFLICTED_CATALOGUE", () => assess(catalogue, {
    offering: [{ id: "minecraft:product", count: "1" }],
    reward: [],
  }));
});

test("lossy A2-to-B and B-to-A cycle is valid and does not conflict", () => {
  const input = simpleInput({
    ids: ["minecraft:cycle_a", "minecraft:cycle_b"],
    baseline: [{ id: "minecraft:cycle_a", value: "1" }],
    recipes: [
      { id: "minecraft:two_a_to_b", inputs: [{ id: "minecraft:cycle_a", count: "2" }], outputs: [{ id: "minecraft:cycle_b", count: "1" }] },
      { id: "minecraft:b_to_a", inputs: [{ id: "minecraft:cycle_b", count: "1" }], outputs: [{ id: "minecraft:cycle_a", count: "1" }] },
    ],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:cycle_a").value, "1");
  assert.equal(entry(catalogue, "minecraft:cycle_b").value, "2");
  assert.equal(catalogue.checks.recipeConflicts.length, 0);
});

test("factory recipe option lowers baseline iron and downstream gear without a conflict", () => {
  const fixtureCatalogue = buildEconomy(factoryChange(scenarioInput()));
  assert.equal(entry(fixtureCatalogue, "minecraft:iron_ingot").value, "1/64");
  assert.equal(entry(fixtureCatalogue, "demo:iron_gear").value, "1/16");
  assert.equal(fixtureCatalogue.checks.recipeConflicts.length, 0);

  const input = factoryChange(scenarioInput());
  input.baseline.values.push(
    { id: "minecraft:iron_ingot", value: "1/32" },
    { id: "demo:iron_gear", value: "1/8" },
  );
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:iron_ingot").value, "1/64");
  assert.equal(entry(catalogue, "demo:iron_gear").value, "1/16");
  assert.deepEqual(entry(catalogue, "minecraft:iron_ingot").recipeIds, ["demo:ore_processing"]);
  assert.deepEqual(entry(catalogue, "demo:iron_gear").recipeIds, ["demo:iron_gear"]);
  assert.equal(catalogue.checks.recipeConflicts.length, 0);
});

test("fixed anchor is preserved and cheaper supported production is diagnosed", () => {
  const input = scenarioInput();
  input.snapshot.recipes.push({
    id: "demo:discount_diamond_block",
    inputs: [{ id: "minecraft:diamond", count: "8" }],
    outputs: [{ id: "minecraft:diamond_block", count: "1" }],
  });
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "minecraft:diamond_block").value, "9");
  assert.equal(entry(catalogue, "minecraft:diamond_block").effectiveValue, "9");
  assert.equal(entry(catalogue, "minecraft:diamond_block").materialValue, "8");
  assert.ok(catalogue.checks.recipeConflicts.some(value =>
    value.items.includes("minecraft:diamond_block") &&
    value.reason === "supported production is cheaper than a fixed exact value"));
  expectEconomyCode("CONFLICTED_CATALOGUE", () => assess(catalogue, {
    offering: [{ id: "minecraft:diamond_block", count: "1" }],
    reward: [],
  }));
});

test("semantically unordered source arrays have identical hashes", () => {
  const first = dirtPreference(scenarioInput());
  const reordered = structuredClone(first);
  reordered.snapshot.items.reverse();
  reordered.snapshot.recipes.reverse();
  reordered.snapshot.recipes.forEach(recipe => {
    recipe.inputs.reverse();
    recipe.outputs.reverse();
    recipe.returned?.reverse();
  });
  reordered.snapshot.items.forEach(item => item.tags.reverse());
  reordered.snapshot.coverage.reverse();
  reordered.taxonomy.families.reverse();
  reordered.taxonomy.families.forEach(family => family.members.reverse());
  reordered.baseline.values.reverse();
  reordered.rules.values.reverse();
  reordered.rules.preferences.reverse();
  reordered.policy.prohibitions.reverse();
  reordered.policy.prohibitions.forEach(prohibition => {
    prohibition.deny.reverse();
    for (const values of Object.values(prohibition.targets)) values.reverse();
  });
  const left = buildEconomy(first);
  const right = buildEconomy(reordered);
  assert.equal(left.inputHash, right.inputHash);
  assert.equal(left.hash, right.hash);
});

test("recipe edits under the same ID and taxonomy relationship edits change identity", () => {
  const input = scenarioInput();
  const original = buildEconomy(input);

  const recipeChanged = structuredClone(input);
  recipeChanged.snapshot.recipes.find(recipe => recipe.id === "demo:iron_gear").inputs[0].count = "5";
  const recipeCatalogue = buildEconomy(recipeChanged);
  assert.notEqual(recipeCatalogue.inputHash, original.inputHash);
  assert.ok(diffCatalogues(original, recipeCatalogue).changes.length > 0);

  const familyChanged = structuredClone(input);
  familyChanged.taxonomy.families[0].members = ["minecraft:dirt"];
  const familyCatalogue = buildEconomy(familyChanged);
  assert.notEqual(familyCatalogue.inputHash, original.inputHash);
  assert.ok(diffCatalogues(original, familyCatalogue).changes.some(change => change.key === "worldspeaker:taxonomy"));
});

test("typed taxonomy is canonical, separates relation facets from family pricing, and inherits policy via is_a", () => {
  const input = simpleInput({
    ids: [
      "demo:mod_ore",
      "demo:mod_ingot",
      "demo:family_relative",
      "demo:mod_mining",
      "demo:mod_smelting",
      "demo:mod_metal",
      "demo:mod_tool",
      "demo:mod_worn_tool",
      "demo:mod_moon",
      "minecraft:stone",
    ],
    baseline: [
      { id: "demo:mod_ore", value: "1" },
      { id: "demo:mod_ingot", value: "10" },
      { id: "demo:family_relative", value: "10" },
      { id: "minecraft:stone", value: "3" },
    ],
    rules: [{
      id: "demo:mod_ore",
      quantity: "1",
      value: "1/2",
      influence: "family",
    }],
    families: [{
      id: "demo:mod_ore_family",
      members: ["demo:mod_ore", "demo:family_relative"],
    }],
    classifications: [{ id: "demo:mod_ingot", category: "demo:mod_ingot" }],
    nodes: [
      { id: "demo:mod_ore", facet: "material" },
      { id: "demo:mod_ingot", facet: "material" },
      { id: "demo:mod_metal", facet: "material" },
      { id: "demo:mod_mining", facet: "acquisition" },
      { id: "demo:mod_smelting", facet: "production" },
      { id: "demo:mod_tool", facet: "function" },
      { id: "demo:mod_worn_tool", facet: "state" },
      { id: "demo:mod_moon", facet: "divine" },
      { id: "demo:mod_rock", facet: "material" },
    ],
    relations: [
      { type: "obtained_by", from: "demo:mod_ore", to: "demo:mod_mining" },
      { type: "produced_by", from: "demo:mod_ingot", to: "demo:mod_smelting" },
      { type: "is_a", from: "demo:mod_ingot", to: "demo:mod_metal" },
      { type: "used_for", from: "demo:mod_ingot", to: "demo:mod_tool" },
      { type: "requires", from: "demo:mod_tool", to: "demo:mod_ingot" },
      { type: "state_of", from: "demo:mod_worn_tool", to: "demo:mod_tool" },
      { type: "divine_affinity", from: "demo:mod_ingot", to: "demo:mod_moon" },
      { type: "is_a", from: "minecraft:stone", to: "demo:mod_rock" },
    ],
    policy: {
      schemaVersion: 1,
      prohibitions: [{
        id: "metal-category",
        targets: { categories: ["demo:mod_metal", "demo:mod_rock"] },
        deny: ["accept_as_offering"],
        reason: "this material category is not accepted",
      }],
    },
  });
  const catalogue = buildEconomy(input);
  const ingot = entry(catalogue, "demo:mod_ingot");
  assert.equal(ingot.value, "10");
  assert.deepEqual(ingot.categories, ["demo:mod_ingot", "demo:mod_metal"]);
  assert.ok(!ingot.categories.includes("demo:mod_smelting"));
  assert.ok(!ingot.categories.includes("demo:mod_tool"));
  assert.ok(!ingot.categories.includes("demo:mod_moon"));
  assert.deepEqual(entry(catalogue, "minecraft:stone").categories, ["demo:mod_rock"]);
  assert.equal(entry(catalogue, "demo:family_relative").value, "35/4");
  assert.equal(assess(catalogue, {
    offering: [{ id: "demo:mod_ingot", count: "1" }],
    reward: [],
  }).offering.outcome, "prohibited");
  assert.equal(assess(catalogue, {
    offering: [{ id: "minecraft:stone", count: "1" }],
    reward: [],
  }).offering.outcome, "prohibited");

  assert.deepEqual(catalogue.taxonomy.nodes.map(node => node.id), [...catalogue.taxonomy.nodes.map(node => node.id)].sort());
  assert.deepEqual(
    catalogue.taxonomy.relations,
    [...catalogue.taxonomy.relations].sort((left, right) => {
      const leftKey = `${left.type}\u0000${left.from}\u0000${left.to}`;
      const rightKey = `${right.type}\u0000${right.from}\u0000${right.to}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    }),
  );
  const reordered = structuredClone(input);
  reordered.taxonomy.nodes.reverse();
  reordered.taxonomy.relations.reverse();
  const reorderedCatalogue = buildEconomy(reordered);
  assert.equal(reorderedCatalogue.inputHash, catalogue.inputHash);
  assert.equal(reorderedCatalogue.hash, catalogue.hash);

  const changedRelation = structuredClone(input);
  changedRelation.taxonomy.relations[0].to = "demo:mod_tool";
  assert.notEqual(proposalContextHash(changedRelation), proposalContextHash(input));
});

test("typed taxonomy rejects unknown references, cross-facet is_a, and is_a cycles", () => {
  const input = simpleInput({
    ids: ["demo:mod_ingot", "demo:mod_metal", "demo:mod_smelting"],
    classifications: [{ id: "demo:mod_ingot", category: "demo:mod_ingot" }],
    nodes: [
      { id: "demo:mod_ingot", facet: "material" },
      { id: "demo:mod_metal", facet: "material" },
      { id: "demo:mod_smelting", facet: "production" },
    ],
    relations: [{ type: "is_a", from: "demo:mod_ingot", to: "demo:mod_metal" }],
  });

  const unknownRelationReference = structuredClone(input);
  unknownRelationReference.taxonomy.relations[0].to = "demo:missing_node";
  expectEconomyCode("UNKNOWN_TAXONOMY_NODE", () => buildEconomy(unknownRelationReference));

  const unknownCategoryReference = structuredClone(input);
  unknownCategoryReference.taxonomy.classifications[0].category = "demo:missing_node";
  expectEconomyCode("UNKNOWN_TAXONOMY_NODE", () => buildEconomy(unknownCategoryReference));

  const crossFacet = structuredClone(input);
  crossFacet.taxonomy.relations.push({ type: "is_a", from: "demo:mod_ingot", to: "demo:mod_smelting" });
  expectEconomyCode("CROSS_FACET_IS_A", () => buildEconomy(crossFacet));

  const cycle = structuredClone(input);
  cycle.taxonomy.relations.push({ type: "is_a", from: "demo:mod_metal", to: "demo:mod_ingot" });
  expectEconomyCode("TAXONOMY_IS_A_CYCLE", () => buildEconomy(cycle));
});

test("saved proposals are bound to full source context, fill only unknowns, and cannot override exact/prohibited values", () => {
  const input = dirtPreference(scenarioInput());
  const context = proposalContextHash(input);
  input.proposals = [{
    schemaVersion: 1,
    id: "estimate-2026-01",
    snapshotHash: context,
    values: [
      { id: "demo:moon_crystal", value: "2", evidence: ["operator-reviewed note"], confidence: 0.8 },
      { id: "minecraft:dirt", value: "100", evidence: ["agent estimate"], confidence: 1 },
      { id: "minecraft:diamond", value: "100", evidence: ["agent estimate"], confidence: 1 },
      { id: "minecraft:command_block", value: "100", evidence: ["agent estimate"], confidence: 1 },
    ],
  }];
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "demo:moon_crystal").value, "2");
  assert.equal(entry(catalogue, "demo:moon_crystal").status, "proposed");
  assert.equal(entry(catalogue, "minecraft:dirt").value, "1/1024");
  assert.equal(entry(catalogue, "minecraft:diamond").value, "1");
  assert.equal(entry(catalogue, "minecraft:command_block").value, null);
  assert.ok(catalogue.checks.ignoredProposals.some(value => value.key === "minecraft:command_block"));

  const staleByRecipe = structuredClone(input);
  staleByRecipe.snapshot.recipes.find(recipe => recipe.id === "demo:iron_gear").outputs[0].count = "2";
  expectEconomyCode("STALE_PROPOSAL", () => buildEconomy(staleByRecipe));
  const staleByFamily = structuredClone(input);
  staleByFamily.taxonomy.families[0].members = ["minecraft:dirt"];
  expectEconomyCode("STALE_PROPOSAL", () => buildEconomy(staleByFamily));
});

test("saved proposal values seed downstream recipe costing and proposed taxonomy applies additively", () => {
  const input = scenarioInput();
  input.snapshot.items.push({ id: "demo:moon_blade", tags: [] });
  input.snapshot.recipes.push({
    id: "demo:moon_blade_recipe",
    inputs: [{ id: "demo:moon_crystal", count: "2" }],
    outputs: [{ id: "demo:moon_blade", count: "1" }],
  });
  input.taxonomy.classifications.push({ id: "demo:moon_blade", category: "tool" });
  input.policy.prohibitions.push({
    id: "rare-category",
    targets: { categories: ["rare"] },
    deny: ["accept_as_offering", "grant_as_reward"],
    reason: "rare items are outside this assessment policy",
  });
  const context = proposalContextHash(input);
  input.proposals = [{
    schemaVersion: 1,
    id: "moon-proposal",
    snapshotHash: context,
    values: [{
      id: "demo:moon_crystal",
      value: "2",
      evidence: ["synthetic proposal fixture"],
      confidence: 0.8,
    }],
    classifications: [{
      id: "demo:moon_blade",
      category: "rare",
      evidence: ["synthetic taxonomy fixture"],
      confidence: 0.7,
    }],
  }];
  const catalogue = buildEconomy(input);
  const blade = entry(catalogue, "demo:moon_blade");
  assert.equal(entry(catalogue, "demo:moon_crystal").status, "proposed");
  assert.equal(blade.value, "4");
  assert.equal(blade.status, "proposed");
  assert.equal(blade.source, "recipes-from-proposal");
  assert.ok(blade.recipeIds.includes("demo:moon_blade_recipe"));
  assert.deepEqual(blade.categories, ["rare", "tool"]);
  assert.deepEqual(
    catalogue.taxonomy.effectiveClassifications.find(value => value.id === "demo:moon_blade").categories,
    ["rare", "tool"],
  );
  assert.equal(assess(catalogue, {
    offering: [{ id: "demo:moon_blade", count: "1" }],
    reward: [],
  }).offering.outcome, "prohibited");
});

test("proposal disagreements and unsafe schema extras are not silently accepted", () => {
  const input = scenarioInput();
  const context = proposalContextHash(input);
  input.proposals = [
    { schemaVersion: 1, id: "proposal-a", snapshotHash: context, values: [
      { id: "demo:moon_crystal", value: "2", evidence: ["a"], confidence: 0.8 },
    ] },
    { schemaVersion: 1, id: "proposal-b", snapshotHash: context, values: [
      { id: "demo:moon_crystal", value: "3", evidence: ["b"], confidence: 0.9 },
    ] },
  ];
  const catalogue = buildEconomy(input);
  assert.equal(entry(catalogue, "demo:moon_crystal").status, "conflict");
  assert.equal(entry(catalogue, "demo:moon_crystal").value, null);

  const unsafe = structuredClone(input);
  unsafe.proposals = [{
    schemaVersion: 1,
    id: "unsafe",
    snapshotHash: context,
    values: [{ id: "demo:moon_crystal", value: "2", evidence: ["a"], confidence: 0.8, execute: true }],
  }];
  expectEconomyCode("UNSAFE_SCHEMA_EXTRA", () => buildEconomy(unsafe));
});

test("policy catches four command-block IDs, renamed tags, and deeply nested contents; unknown contents remain unresolved", () => {
  const input = scenarioInput();
  input.policy = DEFAULT_POLICY;
  input.snapshot.items.push({ id: "minecraft:minecart", tags: [] });
  input.baseline.values.push({ id: "minecraft:minecart", value: "2" });
  input.snapshot.items.push(
    { id: "demo:renamed_admin_block", tags: ["worldspeaker:command_block"] },
    { id: "demo:command_block_lookalike", tags: [] },
  );
  input.baseline.values.push({ id: "demo:command_block_lookalike", value: "2" });
  const catalogue = buildEconomy(input);
  const ids = [
    "minecraft:command_block",
    "minecraft:chain_command_block",
    "minecraft:repeating_command_block",
    "minecraft:command_block_minecart",
  ];
  for (const id of ids) {
    const assessment = assess(catalogue, {
      offering: [{ id, count: "1" }],
      reward: [],
    });
    assert.equal(assessment.offering.outcome, "prohibited", id);
  }
  const ordinaryMinecart = assess(catalogue, {
    offering: [],
    reward: [{ id: "minecraft:minecart", count: "1" }],
  });
  assert.equal(ordinaryMinecart.reward.outcome, "valued");
  assert.equal(ordinaryMinecart.reward.total, "2");

  const nested = assess(catalogue, {
    offering: [],
    reward: [{
      id: "minecraft:chest",
      count: "1",
      contents: [{
        id: "minecraft:stone",
        count: "1",
        contents: [
          { id: "minecraft:diamond", count: "1" },
          { id: "minecraft:command_block", count: "1" },
          { id: "minecraft:unknown_nested_item", count: "1" },
        ],
      }],
    }],
  });
  assert.equal(nested.reward.outcome, "prohibited");
  assert.equal(nested.reward.total, null);
  assert.ok(nested.reward.violations.some(value => value.id === "minecraft:command_block"));
  assert.ok(nested.reward.reasons.some(value => value.id === "minecraft:unknown_nested_item"));

  const renamedByTag = assess(catalogue, {
    offering: [{ id: "demo:renamed_admin_block", count: "1" }],
    reward: [],
  });
  assert.equal(renamedByTag.offering.outcome, "prohibited");
  assert.equal(assess(catalogue, {
    offering: [{ id: "demo:command_block_lookalike", count: "1" }],
    reward: [],
  }).offering.outcome, "valued");
});

test("a current stricter policy applies to an older catalogue at assessment time", () => {
  const input = scenarioInput();
  input.policy = { schemaVersion: 1, prohibitions: [] };
  const catalogue = buildEconomy(input);
  const assessment = assess(catalogue, {
    offering: [{ id: "minecraft:command_block", count: "1" }],
    reward: [],
  }, DEFAULT_POLICY);
  assert.equal(assessment.offering.outcome, "prohibited");
});

test("owner exact values without baseline do not fabricate material support", () => {
  const catalogue = buildEconomy(simpleInput({
    ids: ["minecraft:owner_exact"],
    rules: [{
      id: "minecraft:owner_exact",
      quantity: "1",
      value: "1/4",
      influence: "none",
    }],
  }));
  const exact = entry(catalogue, "minecraft:owner_exact");
  assert.equal(exact.value, "1/4");
  assert.equal(exact.effectiveValue, "1/4");
  assert.equal(exact.baselineValue, null);
  assert.equal(exact.materialValue, null);
  assert.equal(exact.divineAdjustment, null);
});

test("policy category targets use authored classifications rather than item-name matching", () => {
  const input = simpleInput({
    ids: ["demo:renamed_control", "demo:command_block_lookalike"],
    items: [
      { id: "demo:renamed_control", tags: [] },
      { id: "demo:command_block_lookalike", tags: [] },
    ],
    baseline: [
      { id: "demo:renamed_control", value: "1" },
      { id: "demo:command_block_lookalike", value: "1" },
    ],
    classifications: [{ id: "demo:renamed_control", category: "admin-block" }],
    policy: {
      schemaVersion: 1,
      prohibitions: [{
        id: "admin-category",
        targets: { categories: ["admin-block"] },
        deny: ["accept_as_offering"],
        reason: "administrative category",
      }],
    },
  });
  const catalogue = buildEconomy(input);
  assert.equal(assess(catalogue, {
    offering: [{ id: "demo:renamed_control", count: "1" }],
    reward: [],
  }).offering.outcome, "prohibited");
  assert.equal(assess(catalogue, {
    offering: [{ id: "demo:command_block_lookalike", count: "1" }],
    reward: [],
  }).offering.outcome, "valued");
});

test("spawner valuation requires exact configured entity variants and preserves variant identity", () => {
  const input = scenarioInput();
  const catalogue = buildEconomy(input);
  const spawners = catalogue.entries.filter(value => value.id === "minecraft:spawner");
  assert.equal(spawners.length, 3);
  assert.equal(new Set(spawners.map(value => value.key)).size, 3);

  const zombie = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: spawnerComponents("minecraft:zombie") }],
    reward: [],
  });
  assert.equal(zombie.offering.outcome, "valued");
  assert.equal(zombie.offering.total, "16");

  const pig = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: spawnerComponents("minecraft:pig") }],
    reward: [],
  });
  assert.equal(pig.offering.total, "8");

  const unconfigured = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: spawnerComponents("minecraft:skeleton") }],
    reward: [],
  });
  assert.equal(unconfigured.offering.outcome, "unresolved");
  assert.equal(unconfigured.offering.total, null);

  const idOnly = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1" }],
    reward: [],
  });
  assert.equal(idOnly.offering.outcome, "unresolved");
});

test("spawner variants can be explicitly valued by owner rule or proposal; extra spawn data is refused", () => {
  const input = scenarioInput();
  input.rules.values.push({
    id: "minecraft:spawner",
    components: spawnerComponents("minecraft:pig"),
    quantity: "1",
    value: "12",
    influence: "none",
  });
  const context = proposalContextHash(input);
  input.proposals = [{
    schemaVersion: 1,
    id: "spawner-estimate",
    snapshotHash: context,
    values: [{
      id: "minecraft:spawner",
      components: spawnerComponents("minecraft:skeleton"),
      value: "20",
      evidence: ["explicit synthetic variant estimate"],
      confidence: 0.7,
    }],
  }];
  const catalogue = buildEconomy(input);
  assert.equal(assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: spawnerComponents("minecraft:pig") }],
    reward: [],
  }).offering.total, "12");
  const estimatedSkeleton = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: spawnerComponents("minecraft:skeleton") }],
    reward: [],
  });
  assert.equal(estimatedSkeleton.offering.outcome, "estimated");
  assert.equal(estimatedSkeleton.offering.total, "20");
  assert.equal(estimatedSkeleton.offering.knownSubtotal, "0");
  assert.equal(estimatedSkeleton.offering.estimatedSubtotal, "20");

  const extra = spawnerComponents("minecraft:zombie");
  extra["minecraft:block_entity_data"].SpawnData.CustomSpawnRules = { min: 0, max: 1 };
  const assessment = assess(catalogue, {
    offering: [{ id: "minecraft:spawner", count: "1", components: extra }],
    reward: [],
  });
  assert.equal(assessment.offering.outcome, "unresolved");
  assert.equal(assessment.offering.total, null);
  assert.match(assessment.offering.reasons[0].reason, /unsupported/);

  const invalidConfigured = scenarioInput();
  const configured = spawnerComponents("minecraft:zombie");
  configured["minecraft:block_entity_data"].SpawnPotentials = [];
  invalidConfigured.baseline.values.push({
    id: "minecraft:spawner",
    components: configured,
    value: "30",
  });
  expectEconomyCode("UNSUPPORTED_COMPONENT", () => buildEconomy(invalidConfigured));
});

test("generic recipes use only generic owner influence, never a spawner-variant rule", () => {
  const recipes = [{
    id: "minecraft:generic_spawner_recipe",
    inputs: [{ id: "minecraft:spawner", count: "1" }],
    outputs: [{ id: "minecraft:product", count: "1" }],
  }];
  const genericBlocked = buildEconomy(simpleInput({
    ids: ["minecraft:spawner", "minecraft:product"],
    recipes,
    rules: [
      { id: "minecraft:spawner", quantity: "1", value: "4", influence: "none" },
      {
        id: "minecraft:spawner",
        components: spawnerComponents("minecraft:pig"),
        quantity: "1",
        value: "8",
        influence: "recipes",
      },
    ],
  }));
  assert.equal(entry(genericBlocked, "minecraft:product").value, null);
  assert.ok(genericBlocked.coverage.some(value =>
    value.kind === "recipe_influence_blocked" && value.id === "minecraft:generic_spawner_recipe"));

  const variantIgnored = buildEconomy(simpleInput({
    ids: ["minecraft:spawner", "minecraft:product"],
    recipes,
    rules: [
      { id: "minecraft:spawner", quantity: "1", value: "4", influence: "recipes" },
      {
        id: "minecraft:spawner",
        components: spawnerComponents("minecraft:pig"),
        quantity: "1",
        value: "8",
        influence: "none",
      },
    ],
  }));
  assert.equal(entry(variantIgnored, "minecraft:product").value, "4");
});

test("policy still detects prohibited spawner variants even if component valuation is unsupported", () => {
  const input = scenarioInput();
  input.policy = DEFAULT_POLICY;
  const catalogue = buildEconomy(input);
  const components = spawnerComponents("minecraft:zombie");
  components["minecraft:block_entity_data"].SpawnData.Custom = "unrecognized";
  const assessment = assess(catalogue, {
    offering: [{ id: "minecraft:command_block", count: "1", components }],
    reward: [],
  });
  assert.equal(assessment.offering.outcome, "prohibited");
});

test("assessment requires whole physical stack counts and refuses ambiguous repeated container contents", () => {
  const catalogue = buildEconomy(scenarioInput());
  expectEconomyCode("INVALID_STACK_COUNT", () => assess(catalogue, {
    offering: [{ id: "minecraft:diamond", count: "1/2" }],
    reward: [],
  }));
  expectEconomyCode("AMBIGUOUS_CONTENT_STACK", () => assess(catalogue, {
    offering: [],
    reward: [{
      id: "minecraft:chest",
      count: "2",
      contents: [{ id: "minecraft:diamond", count: "1" }],
    }],
  }));
});

test("diff output is stable and includes exact variant identity changes", () => {
  const before = buildEconomy(scenarioInput());
  const changed = scenarioInput();
  const zombieSpawner = changed.baseline.values.find(value =>
    value.id === "minecraft:spawner" && value.components["minecraft:block_entity_data"].SpawnData.entity.id === "minecraft:zombie");
  zombieSpawner.value = "17";
  const after = buildEconomy(changed);
  const diff = diffCatalogues(before, after);
  assert.ok(diff.changes.some(change => change.id === "minecraft:spawner" && change.key.includes("#")));
  assert.deepEqual(diff.changes, [...diff.changes].sort((a, b) => a.key.localeCompare(b.key) || a.kind.localeCompare(b.kind)));
});

test("input validation rejects nonpositive quantities, excessive returns, unknown family preference, and unlabeled fixtures", () => {
  const nonpositive = simpleInput({
    ids: ["minecraft:a", "minecraft:b"],
    recipes: [{ id: "minecraft:r", inputs: [{ id: "minecraft:a", count: "0" }], outputs: [{ id: "minecraft:b", count: "1" }] }],
  });
  expectEconomyCode("INVALID_RATIONAL", () => buildEconomy(nonpositive));

  const excessiveReturn = simpleInput({
    ids: ["minecraft:a", "minecraft:b"],
    recipes: [{
      id: "minecraft:r",
      inputs: [{ id: "minecraft:a", count: "1" }],
      returned: [{ id: "minecraft:a", count: "2" }],
      outputs: [{ id: "minecraft:b", count: "1" }],
    }],
  });
  expectEconomyCode("INVALID_RECIPE", () => buildEconomy(excessiveReturn));

  const badPreference = simpleInput({
    ids: ["minecraft:a"],
    families: [{ id: "soil", members: ["minecraft:a"] }],
  });
  badPreference.rules.preferences = [{ family: "missing", multiplier: "2" }];
  expectEconomyCode("UNKNOWN_FAMILY", () => buildEconomy(badPreference));

  const unlabeledFixture = simpleInput({
    ids: ["minecraft:a", "demo:unlabeled"],
  });
  unlabeledFixture.snapshot.coverage = [];
  expectEconomyCode("UNLABELED_NON_VANILLA_ITEM", () => buildEconomy(unlabeledFixture));
});

test("registry-scale unknown and recipe diagnostics remain bounded and actionable", () => {
  const count = 1_100;
  const ids = [];
  const baseline = [];
  const recipes = [];
  for (let index = 0; index < count; index += 1) {
    const source = `minecraft:input_${index}`;
    const product = `minecraft:product_${index}`;
    ids.push(source, product);
    baseline.push({ id: source, value: String(index + 1) });
    recipes.push({
      id: `minecraft:recipe_${index}`,
      inputs: [{ id: source, count: "1" }],
      outputs: [{ id: product, count: "1" }],
    });
  }
  const catalogue = buildEconomy(simpleInput({ ids, baseline, recipes }));
  assert.equal(catalogue.entries.length, count * 2);
  assert.equal(entry(catalogue, "minecraft:product_1099").value, "1100");
  assert.equal(entry(catalogue, "minecraft:product_1099").source, "recipes");
});

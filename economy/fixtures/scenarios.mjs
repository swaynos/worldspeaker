/**
 * Synthetic economy examples. These are NOT installed mods or world effects.
 * Used by independent acceptance and the labeled operator demonstration.
 */
export const fixtureLabel = 'Synthetic mod-content fixture; not Create compatibility evidence';
export const spawnerComponents = creature => ({
  'minecraft:block_entity_data': {
    id: 'minecraft:mob_spawner',
    SpawnData: { entity: { id: creature } },
  },
});

export function scenarioInput() {
  const ids = [
    'minecraft:diamond', 'minecraft:diamond_block', 'minecraft:dirt',
    'minecraft:coarse_dirt', 'minecraft:iron_ingot', 'minecraft:iron_ore',
    'minecraft:gold_ingot', 'minecraft:stone', 'minecraft:spawner',
    'minecraft:command_block', 'minecraft:chain_command_block',
    'minecraft:repeating_command_block', 'minecraft:command_block_minecart',
    'minecraft:chest', 'demo:soil_pot', 'demo:iron_gear', 'demo:moon_crystal',
  ];
  return {
    schemaVersion: 1,
    snapshot: {
      schemaVersion: 1,
      items: ids.map(id => ({ id, tags: id.includes('dirt') ? ['demo:soils'] : [] })),
      recipes: [
        { id: 'demo:iron_smelting', inputs: [{ id: 'minecraft:iron_ore', count: '1' }],
          outputs: [{ id: 'minecraft:iron_ingot', count: '1' }] },
        { id: 'demo:iron_gear', inputs: [{ id: 'minecraft:iron_ingot', count: '4' }],
          outputs: [{ id: 'demo:iron_gear', count: '1' }] },
        { id: 'demo:soil_pot', inputs: [{ id: 'minecraft:dirt', count: '4' }],
          outputs: [{ id: 'demo:soil_pot', count: '1' }] },
        { id: 'minecraft:diamond_block', inputs: [{ id: 'minecraft:diamond', count: '9' }],
          outputs: [{ id: 'minecraft:diamond_block', count: '1' }] },
        { id: 'minecraft:diamonds', inputs: [{ id: 'minecraft:diamond_block', count: '1' }],
          outputs: [{ id: 'minecraft:diamond', count: '9' }] },
      ],
      coverage: [fixtureLabel],
    },
    taxonomy: {
      schemaVersion: 1,
      families: [{ id: 'soil', members: ['minecraft:dirt', 'minecraft:coarse_dirt'] }],
      classifications: [],
    },
    baseline: { schemaVersion: 1, values: [
      { id: 'minecraft:diamond', value: '1', fixed: true },
      { id: 'minecraft:diamond_block', value: '9', fixed: true },
      { id: 'minecraft:dirt', value: '1/4096' },
      { id: 'minecraft:coarse_dirt', value: '1/2048' },
      { id: 'minecraft:iron_ore', value: '1/32' },
      { id: 'minecraft:gold_ingot', value: '1/4' },
      { id: 'minecraft:stone', value: '1/8192' },
      { id: 'minecraft:chest', value: '1/32' },
      { id: 'minecraft:spawner', components: spawnerComponents('minecraft:zombie'), value: '16' },
      { id: 'minecraft:spawner', components: spawnerComponents('minecraft:pig'), value: '8' },
    ] },
    rules: { schemaVersion: 1, values: [], preferences: [] },
    proposals: [],
    calculation: { schemaVersion: 1, familyWeight: '1/4', maxFamilyMovement: '1/2' },
    policy: { schemaVersion: 1, prohibitions: [{
      id: 'administrative-command-items',
      targets: { items: ids.filter(id => id.includes('command_block')) },
      deny: ['accept_as_offering', 'grant_as_reward'],
      reason: 'Administrative command execution is outside the economy.',
    }] },
  };
}

export function dirtPreference(input) {
  const next = structuredClone(input);
  next.rules.values.push({ id: 'minecraft:dirt', quantity: '64', value: '1/16', influence: 'both' });
  return next;
}

export function factoryChange(input) {
  const next = structuredClone(input);
  next.snapshot.recipes.push({
    id: 'demo:ore_processing', inputs: [{ id: 'minecraft:iron_ore', count: '1' }],
    outputs: [{ id: 'minecraft:iron_ingot', count: '2' }],
  });
  return next;
}

export const blacklistCases = [
  ['renamed offering', { offering: [{ id: 'minecraft:command_block', count: '1',
    components: { 'minecraft:custom_name': 'Sacred Stone' } }], reward: [{ id: 'minecraft:diamond', count: '1' }] }],
  ['nested reward', { offering: [{ id: 'minecraft:diamond', count: '64' }],
    reward: [{ id: 'minecraft:chest', count: '1', contents: [{ id: 'minecraft:command_block', count: '1' }] }] }],
  ['ordinary control', { offering: [{ id: 'minecraft:diamond', count: '1' }],
    reward: [{ id: 'minecraft:stone', count: '64' }] }],
];

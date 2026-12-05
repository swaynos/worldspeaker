import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { validateAbilityResultBytes } from '../../companion/dist/ability-validation.js';

// Offline bridge: exact Java-emitted frames, never a host or publication adapter.
const path = process.argv[2];
assert.ok(path && statSync(path).size <= 1024 * 1024);
const pairs = JSON.parse(readFileSync(path, 'utf8'));
assert.ok(Array.isArray(pairs) && pairs.length > 0 && pairs.length <= 1024);
function normalized(value, key = '') {
  if (['health', 'maxHealth', 'healthRemoved', 'absorptionRemoved'].includes(key) && typeof value === 'number')
    return Math.fround(value);
  if (Array.isArray(value)) return value.map(item => normalized(item));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normalized(item, name)]));
  return value;
}
for (const pair of pairs) {
  const source = Buffer.from(pair.source, 'base64');
  const emitted = Buffer.from(pair.emitted, 'base64');
  assert.ok(source.length <= 4096 && emitted.length <= 4096);
  const expected = validateAbilityResultBytes(source);
  const actual = validateAbilityResultBytes(emitted);
  assert.ok(expected);
  assert.ok(actual);
  assert.deepStrictEqual(normalized(actual), normalized(expected));
  // The JSON comparison also checks required explicit nulls and field presence.
  assert.deepStrictEqual(normalized(JSON.parse(emitted.toString('utf8'))),
    normalized(JSON.parse(source.toString('utf8'))));
}
console.log(`JAVA_TS_EMISSION_PARITY_PASS ${pairs.length}`);

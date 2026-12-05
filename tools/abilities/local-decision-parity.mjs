import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { validateLocalAbilityDecisionBytes } from '../../companion/dist/ability-validation.js';

const path = process.argv[2];
assert.ok(path && statSync(path).size <= 1024 * 1024);
const cases = JSON.parse(readFileSync(path, 'utf8'));
assert.ok(Array.isArray(cases) && cases.length > 0 && cases.length <= 1024);
for (const item of cases) {
  const bytes = Buffer.from(item.bytes, 'base64');
  const value = validateLocalAbilityDecisionBytes(bytes);
  assert.equal(value !== null, item.accepted, item.name);
  if (value) {
    assert.deepStrictEqual(value, JSON.parse(bytes.toString('utf8')), item.name);
    assert.ok(Object.isFrozen(value));
    assert.deepStrictEqual(Object.keys(value).sort(), ['kind', 'reasonCode', 'retryAfterMs', 'status']);
  }
}
console.log(`JAVA_TS_LOCAL_DECISION_PARITY_PASS ${cases.length}`);

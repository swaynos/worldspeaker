import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
const playerGuide = readFileSync(resolve(root, 'docs/player-compatibility.md'), 'utf8');
const guidePrivacyHeading = '## Conversation context and privacy';
const guidePrivacyStart = playerGuide.indexOf(guidePrivacyHeading);
const guideNextSection = playerGuide.indexOf('\n## ', guidePrivacyStart + guidePrivacyHeading.length);
const guidePrivacySection = guidePrivacyStart < 0
  ? ''
  : playerGuide.slice(guidePrivacyStart, guideNextSection < 0 ? undefined : guideNextSection);

test('README distinguishes native player scopes from legacy shared context without promising confidentiality', () => {
  assert.match(readme, /`\/worldspeaker ask <text>` keeps its input out of public\s+chat/);
  assert.match(readme, /natural-address input is ordinary public Minecraft\s+chat/);
  assert.match(readme, /does not make\s+the external model or administrators unable to access the conversation/);
  assert.match(readme, /native companion implements player-scoped session epochs and memory expiry/);
  assert.match(readme, /genuine multiplayer isolation.*wider host's bootstrap, workspace,\s+retention and administrative boundaries are not fully qualified/s);
  assert.match(readme, /Do not promise confidential conversations or deploy\s+on the strength of targeted replies or unit tests alone/);
  assert.match(readme, /\[Client and command guide\]\(docs\/player-compatibility\.md\)/);
  assert.match(playerGuide, /shared-session discussion\s+below describes the legacy companion/);
  assert.doesNotMatch(readme, /docs\/r01\/(?:qa|build)\/CONV-04\.md/);

  assert.ok(guidePrivacySection, 'the linked guide privacy heading must exist');
  assert.match(guidePrivacySection, /command input, local acknowledgements, and requester-targeted answers/);
  assert.match(guidePrivacySection, /not confidential between players/);
  assert.match(guidePrivacySection, /original public\s+Minecraft chat line/);
  assert.match(guidePrivacySection, /requesting player's current connection does not make the conversation\s+private/);
  assert.match(guidePrivacySection, /not intentionally copied into gameplay/);
  assert.match(guidePrivacySection, /workspace, bootstrap, and memory from private\s+administration is unverified/);
  assert.match(guidePrivacySection, /Stop before\s+deployment until actual-host evidence verifies\s+that isolation/);
});

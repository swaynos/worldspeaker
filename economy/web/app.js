const $ = (selector) => document.querySelector(selector);
const state = {
  liveView: null,
  liveEntries: [],
  prompt: null,
  currentFixture: null,
  builds: [],
  proposals: [],
};

const chapters = [
  { id: 'baseline', title: '01 · Calibrated baseline', summary: 'Fixed diamond anchors and a labeled synthetic registry.' },
  { id: 'dirt-bias', title: '02 · Local dirt bias', summary: 'Compare dirt preference with unaffected value controls.' },
  { id: 'factory-change', title: '03 · Factory recipe change', summary: 'A new processing path changes exact derived values.' },
  { id: 'renamed-blacklist', title: '04 · Renamed command item', summary: 'A custom name does not bypass the command-item block.' },
  { id: 'nested-blacklist', title: '05 · Nested container', summary: 'A prohibited item inside a reward remains prohibited.' },
  { id: 'spawner-components', title: '06 · Component variants', summary: 'The same spawner ID keeps unique, component-specific keys.' },
];

async function api(url, body) {
  const options = { credentials: 'same-origin', headers: { accept: 'application/json' } };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Operator returned an unreadable response.');
  }
  if (!response.ok) throw new Error(result.error || `Operator request failed (${response.status}).`);
  return result;
}

function notify(message, isError = false) {
  const notice = $('#notice');
  notice.textContent = message;
  notice.classList.toggle('failure', isError);
  notice.classList.add('visible');
  window.setTimeout(() => notice.classList.remove('visible'), 3000);
}

function setBox(selector, message, kind = '') {
  const box = $(selector);
  box.textContent = message;
  box.classList.remove('success', 'failure');
  if (kind) box.classList.add(kind);
}

function stringify(value) {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function shortHash(value) {
  if (!value) return '—';
  return `${value.slice(0, 12)}…${value.slice(-6)}`;
}

function addCell(row, value, className = '') {
  const cell = document.createElement('td');
  cell.textContent = stringify(value);
  if (className) cell.className = className;
  row.append(cell);
}

function renderEntryRows(view, tableSelector, { limit = 200, spawnerOnly = false } = {}) {
  const table = $(tableSelector);
  table.replaceChildren();
  const entries = (view?.entries ?? []).filter((entry) => !spawnerOnly || entry.id === 'minecraft:spawner');
  const query = tableSelector === '#live-table' ? ($('#live-search').value ?? '').trim().toLowerCase() : '';
  const evidence = entry => entry.key === entry.id ? view?.acquisition?.byItem?.[entry.id] : undefined;
  const filtered = entries.filter((entry) => !query || [
    entry.id,
    entry.key,
    ...(entry.categories ?? []),
    entry.source,
    entry.reason,
    evidence(entry)?.note,
    ...(evidence(entry)?.tables ?? []),
  ].some((value) => String(value ?? '').toLowerCase().includes(query)));
  for (const entry of filtered.slice(0, limit)) {
    const row = document.createElement('tr');
    addCell(row, entry.id, 'item-cell');
    const spawnEntity = entry.components?.['minecraft:block_entity_data']?.SpawnData?.entity?.id;
    addCell(row, spawnEntity ? `Spawn: ${spawnEntity}\n${entry.key}` : entry.key ?? entry.id, 'key-cell');
    addCell(row, entry.value === null ? `— · ${entry.status}` : entry.value, 'value-cell');
    if (tableSelector === '#live-table') {
      addCell(row, [entry.categories?.join(', '), entry.source, entry.reason, evidence(entry)?.note].filter(Boolean).join(' · '));
    }
    table.append(row);
  }
  if (tableSelector === '#live-table') {
    $('#live-count').textContent = filtered.length > limit
      ? `${limit} shown of ${filtered.length} matches (${entries.length} total)`
      : `${filtered.length} shown of ${entries.length} total`;
  }
}

function rememberBuild(view) {
  if (!view?.hash || view.mode === 'fixture') return;
  state.builds = [view, ...state.builds.filter((item) => item.hash !== view.hash)].slice(0, 20);
  updateBuildSelectors();
}

function updateBuildSelectors() {
  for (const selector of ['#diff-before', '#diff-after']) {
    const element = $(selector);
    const chosen = element.value;
    element.replaceChildren(new Option('Choose build…', ''));
    for (const view of state.builds) {
      element.add(new Option(`${shortHash(view.hash)} · ${view.entryCount} entries`, view.hash));
    }
    if ([...element.options].some((option) => option.value === chosen)) element.value = chosen;
  }
  $('#diff-button').disabled = !$('#diff-before').value || !$('#diff-after').value;
  if (state.builds.length > 1) {
    $('#diff-before').value ||= state.builds[1].hash;
    $('#diff-after').value ||= state.builds[0].hash;
    $('#diff-button').disabled = false;
  }
}

function renderCoverage(coverage) {
  const list = $('#coverage-list');
  list.replaceChildren();
  const items = Array.isArray(coverage) ? coverage : Object.entries(coverage ?? {}).map(([key, value]) => `${key}: ${stringify(value)}`);
  if (!items.length) {
    const empty = document.createElement('span');
    empty.className = 'muted';
    empty.textContent = 'No coverage gaps reported.';
    list.append(empty);
    return;
  }
  for (const item of items.slice(0, 18)) {
    const pill = document.createElement('span');
    pill.className = 'coverage-pill';
    pill.textContent = typeof item === 'string' ? item : [item.kind, item.id, item.reason].filter(Boolean).join(' · ') || stringify(item);
    list.append(pill);
  }
  if (items.length > 18) {
    const more = document.createElement('span');
    more.className = 'coverage-pill';
    more.textContent = `+${items.length - 18} more`;
    list.append(more);
  }
}

function renderPolicy(policy) {
  const rules = policy?.prohibitions ?? [];
  $('#prohibition-count').textContent = `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'}`;
  const list = $('#policy-list');
  list.replaceChildren();
  for (const rule of rules) {
    const pill = document.createElement('span');
    pill.className = 'policy-pill';
    const targets = Object.values(rule.targets ?? {}).flat();
    pill.textContent = `${rule.id}: ${targets.join(', ')}`;
    pill.title = rule.reason ?? '';
    list.append(pill);
  }
  if (!rules.length) {
    const empty = document.createElement('span');
    empty.className = 'muted';
    empty.textContent = 'No prohibitions configured.';
    list.append(empty);
  }
}

function renderRegistry(status) {
  $('#registry-meta').textContent = `${status.registry?.length ?? 0}${status.registryTruncated ? '+' : ''} of ${status.itemCount} registered`;
  const body = $('#registry-table');
  body.replaceChildren();
  for (const item of status.registry ?? []) {
    const row = document.createElement('tr');
    addCell(row, item.id, 'item-cell');
    addCell(row, (item.tags ?? []).join(', ') || '—');
    body.append(row);
  }
}

function activationBlocker(view) {
  const checks = view?.checks ?? {};
  if ((checks.recipeConflicts?.length ?? 0) > 0) return 'Blocked · recipe conflicts';
  if ((checks.proposalConflicts?.length ?? 0) > 0) return 'Blocked · proposal conflicts';
  return null;
}

function renderLive(view) {
  state.liveView = view;
  state.liveEntries = view?.entries ?? [];
  $('#catalogue-message').classList.toggle('hidden', Boolean(view));
  $('#live-table-wrap').classList.toggle('hidden', !view);
  if (!view) {
    $('#catalogue-meta').textContent = 'No build selected';
    $('#activate-button').disabled = true;
    return;
  }
  renderEntryRows(view, '#live-table');
  const conflicts = (view.checks?.recipeConflicts?.length ?? 0) + (view.checks?.proposalConflicts?.length ?? 0);
  $('#catalogue-meta').textContent = `Hash ${shortHash(view.hash)} · ${view.entryCount} entries${view.stale ? ' · stale snapshot' : ''}${conflicts ? ` · ${conflicts} conflict${conflicts === 1 ? '' : 's'}; activation blocked` : ''}`;
  const blocker = activationBlocker(view);
  $('#activate-button').disabled = Boolean(blocker || view.stale);
  $('#activate-button').textContent = blocker ? blocker : 'Activate current';
  rememberBuild(view);
}

$('#session-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#session-button');
  const errorBox = $('#session-error');
  button.disabled = true;
  errorBox.hidden = true;
  const tokenInput = $('#access-token');
  const token = tokenInput.value;
  tokenInput.value = '';
  try {
    const response = await fetch('/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw new Error('Authorization failed.');
    $('#session-gate').hidden = true;
    $('#operator-app').hidden = false;
    $('#connection-label').textContent = 'Session secured';
    await refreshStatus();
  } catch {
    errorBox.hidden = false;
    tokenInput.focus();
  } finally {
    button.disabled = false;
  }
});

$('#live-search').addEventListener('input', () => {
  if (state.liveView) renderEntryRows(state.liveView, '#live-table');
});

async function refreshStatus(prefetchedStatus = undefined) {
  $('#connection-label').textContent = 'Checking private workspace…';
  try {
    const status = prefetchedStatus ?? await api('/api/status');
    $('#connection-label').textContent = 'Session secured';
    $('#item-count').textContent = status.itemCount.toLocaleString();
    $('#recipe-count').textContent = status.recipeCount.toLocaleString();
    $('#snapshot-short').textContent = `Snapshot ${shortHash(status.snapshotHash)}`;
    const acquisition = status.catalogue?.acquisition;
    const detail = acquisition?.state === 'verified'
      ? `${acquisition.items} items with acquisition evidence · ${acquisition.containerRecipes} container-return recipes`
      : `Acquisition evidence: ${acquisition?.state ?? 'unavailable'}`;
    $('#coverage-count').textContent = `${(status.coverage ?? []).length} coverage notes · ${detail}`;
    $('#active-state').textContent = status.catalogue?.active
      ? status.catalogue.stale ? 'Stale' : 'Active'
      : status.catalogue ? 'Built · inactive' : 'Not activated';
    $('#active-hash').textContent = status.catalogue?.hash ? shortHash(status.catalogue.hash) : 'Build to inspect values';
    $('#proposal-count').textContent = String(status.proposals?.length ?? 0);
    $('#config-state').textContent = `${status.sourceFiles?.length ?? 0} validated local config files`;
    renderCoverage(status.coverage);
    renderPolicy(status.exchangePolicy);
    renderRegistry(status);
    await refreshProposals(status.proposals ?? []);
    if (status.catalogue) {
      try {
        renderLive(await api('/api/inspect'));
      } catch {
        renderLive(null);
      }
    } else {
      renderLive(null);
    }
  } catch (error) {
    $('#connection-label').textContent = 'Workspace unavailable';
    $('#config-state').textContent = 'Snapshot/config could not be loaded';
    notify(error.message, true);
  }
}

async function resumeSession() {
  try {
    const response = await fetch('/api/status', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    if (response.status === 401) {
      $('#connection-label').textContent = 'Authorization required';
      return;
    }
    if (!response.ok) throw new Error('Workspace status is unavailable.');
    const status = await response.json();
    $('#session-gate').hidden = true;
    $('#operator-app').hidden = false;
    await refreshStatus(status);
  } catch {
    $('#connection-label').textContent = 'Workspace unavailable';
  }
}

async function refreshProposals(proposals = undefined) {
  state.proposals = proposals ?? await api('/api/proposals');
  const select = $('#proposal-select');
  const selected = select.value;
  select.replaceChildren(new Option('Baseline only', ''));
  for (const proposal of state.proposals) {
    select.add(new Option(`${proposal.id} · ${proposal.valueCount} values`, proposal.id));
  }
  if ([...select.options].some((option) => option.value === selected)) select.value = selected;
  $('#replay-button').disabled = !select.value;
}

function renderAssessment(assessment, selector) {
  const sides = ['offering', 'reward'].map((side) => {
    const result = assessment?.[side];
    if (!result) return `${side}: no result`;
    const violations = (result.violations ?? []).map((item) => item.reason).filter(Boolean);
    const reasons = (result.reasons ?? []).map((item) => item.reason).filter(Boolean);
    return `${side.toUpperCase()} · ${result.outcome}${result.total == null ? '' : ` · ${result.total} value`}` +
      `${violations.length ? ` · prohibited: ${violations.join('; ')}` : ''}` +
      `${reasons.length ? ` · notes: ${reasons.join('; ')}` : ''}`;
  });
  setBox(selector, sides.join('\n'), assessment?.offering?.outcome === 'prohibited' || assessment?.reward?.outcome === 'prohibited'
    ? 'failure' : 'success');
}

function renderDiff(diff, selector) {
  const changes = diff?.changes ?? [];
  const lines = changes.slice(0, 20).map((change) =>
    `${change.kind}: ${change.key ?? change.id} · ${stringify(change.before?.value ?? change.before)} → ${stringify(change.after?.value ?? change.after)}`);
  setBox(selector, changes.length
    ? `${changes.length} sorted changes\n${lines.join('\n')}${changes.length > lines.length ? `\n+${changes.length - lines.length} more` : ''}`
    : 'No content changes.', changes.length ? 'success' : '');
}

function renderFixtureDiff(changes) {
  const container = $('#fixture-diff');
  container.replaceChildren();
  for (const change of (changes?.changes ?? []).slice(0, 10)) {
    const row = document.createElement('div');
    row.className = 'diff-item';
    const key = document.createElement('strong');
    key.textContent = `${change.kind} · ${change.key ?? change.id}`;
    const value = document.createElement('span');
    value.textContent = `${stringify(change.before?.value ?? change.before)} → ${stringify(change.after?.value ?? change.after)}`;
    row.append(key, value);
    container.append(row);
  }
  if (!changes?.changes?.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No catalogue changes from baseline.';
    container.append(empty);
  }
}

function renderFixtureResult(result) {
  state.currentFixture = result;
  const chapter = result.chapter ?? chapters.find((item) => item.id === result.id);
  $('#chapter-title').textContent = chapter?.title ?? 'Fixture result';
  $('#chapter-summary').textContent = result.label
    ? `${result.label} · ${chapter?.summary ?? ''}`
    : chapter?.summary ?? 'Synthetic result.';
  $('#chapter-hash').textContent = shortHash(result.hash);
  renderEntryRows(result, '#fixture-table', { limit: 120, spawnerOnly: chapter?.id === 'spawner-components' });
  renderAssessment(result.assessment, '#fixture-assessment');
  renderFixtureDiff(result.diffFromBaseline);
}

function buildChapterCards() {
  const grid = $('#chapter-grid');
  for (const chapter of chapters) {
    const button = document.createElement('button');
    button.className = 'chapter-card';
    button.type = 'button';
    button.dataset.chapter = chapter.id;
    const title = document.createElement('strong');
    title.textContent = chapter.title;
    const summary = document.createElement('span');
    summary.textContent = chapter.summary;
    button.append(title, summary);
    button.addEventListener('click', async () => {
      for (const card of grid.querySelectorAll('.chapter-card')) card.classList.toggle('selected', card === button);
      try {
        const result = await api('/api/fixture/chapter', { chapter: chapter.id });
        renderFixtureResult(result);
      } catch (error) {
        setBox('#fixture-assessment', error.message, 'failure');
        notify(error.message, true);
      }
    });
    grid.append(button);
  }
}

$('#live-mode').addEventListener('click', () => {
  $('#live-mode').classList.add('selected');
  $('#live-mode').setAttribute('aria-selected', 'true');
  $('#demo-mode').classList.remove('selected');
  $('#demo-mode').setAttribute('aria-selected', 'false');
  $('#live-panel').hidden = false;
  $('#demo-panel').hidden = true;
});

$('#demo-mode').addEventListener('click', () => {
  $('#demo-mode').classList.add('selected');
  $('#demo-mode').setAttribute('aria-selected', 'true');
  $('#live-mode').classList.remove('selected');
  $('#live-mode').setAttribute('aria-selected', 'false');
  $('#demo-panel').hidden = false;
  $('#live-panel').hidden = true;
});

$('#build-button').addEventListener('click', async () => {
  try {
    const result = await api('/api/build', { proposalId: $('#proposal-select').value || undefined });
    renderLive(result);
    $('#active-state').textContent = 'Built · inactive';
    $('#active-hash').textContent = shortHash(result.hash);
    notify('Live catalogue built. It has not been activated.');
  } catch (error) {
    notify(error.message, true);
  }
});

$('#proposal-select').addEventListener('change', () => {
  $('#replay-button').disabled = !$('#proposal-select').value;
});

$('#replay-button').addEventListener('click', async () => {
  try {
    const result = await api('/api/replay', { proposalId: $('#proposal-select').value });
    renderLive(result);
    notify('Saved proposal replayed against the current source context.');
  } catch (error) {
    notify(error.message, true);
  }
});

$('#activate-button').addEventListener('click', async () => {
  if (!state.liveView?.hash || activationBlocker(state.liveView) || state.liveView.stale) return;
  try {
    const result = await api('/api/activate', { hash: state.liveView.hash });
    $('#active-state').textContent = 'Active';
    $('#active-hash').textContent = shortHash(result.hash);
    state.liveView.active = true;
    notify('Catalogue activated atomically.');
  } catch (error) {
    notify(error.message, true);
  }
});

$('#restore-button').addEventListener('click', async () => {
  try {
    const result = await api('/api/restore', {});
    notify(`Restored ${shortHash(result.hash)}.`);
    await refreshStatus();
  } catch (error) {
    notify(error.message, true);
  }
});

$('#assess-button').addEventListener('click', async () => {
  try {
    const request = JSON.parse($('#assessment-json').value);
    const result = await api('/api/assess', { request });
    renderAssessment(result, '#assessment-result');
  } catch (error) {
    setBox('#assessment-result', error.message, 'failure');
  }
});

$('#prompt-button').addEventListener('click', async () => {
  try {
    const itemIds = [...new Set($('#target-items').value.split(',').map((item) => item.trim()).filter(Boolean))];
    if (!itemIds.length) throw new Error('Enter one or more registered target item IDs.');
    const result = await api('/api/derive-prompt', { itemIds });
    state.prompt = result;
    $('#prompt-preview').textContent = result.prompt;
    $('#copy-prompt-button').disabled = false;
    $('#import-response-button').disabled = !$('#response-file').files?.length;
    setBox('#derive-result',
      `${result.itemIds.join(', ')} · ${result.recipeEvidenceCount} recipes · ${result.anchorValueCount} anchors · ${result.acquisitionObservationCount} authored acquisition observations · ${result.taxonomyNodeCount} taxonomy nodes · context ${shortHash(result.snapshotHash)}`,
      'success');
  } catch (error) {
    setBox('#derive-result', error.message, 'failure');
  }
});

$('#save-rule-button').addEventListener('click', async () => {
  const beforeHash = state.liveView?.hash;
  try {
    let baselineHash = beforeHash;
    if (!baselineHash) {
      const baseline = await api('/api/build', {});
      baselineHash = baseline.hash;
      rememberBuild(baseline);
    }
    const saved = await api('/api/owner-rule', {
      id: $('#rule-item-id').value.trim(),
      quantity: $('#rule-quantity').value.trim(),
      value: $('#rule-value').value.trim(),
      influence: $('#rule-influence').value,
    });
    const after = await api('/api/build', {});
    renderLive(after);
    $('#active-state').textContent = 'Built · inactive';
    $('#active-hash').textContent = shortHash(after.hash);
    const diff = await api('/api/diff', { beforeHash: baselineHash, afterHash: after.hash });
    renderDiff(diff, '#diff-result');
    setBox('#rule-result',
      `Saved ${saved.rule.quantity} × ${saved.rule.id} → ${saved.rule.value} DE (${saved.rule.influence}). ${diff.changes.length} local changes. Not activated.`,
      'success');
  } catch (error) {
    setBox('#rule-result', error.message, 'failure');
  }
});

$('#copy-prompt-button').addEventListener('click', async () => {
  if (!state.prompt) return;
  try {
    await navigator.clipboard.writeText(state.prompt.prompt);
    notify('Bounded prompt copied.');
  } catch {
    notify('Clipboard access was unavailable; select the prompt text to copy.', true);
  }
});

$('#response-file').addEventListener('change', () => {
  $('#import-response-button').disabled = !state.prompt || !$('#response-file').files?.length;
});

$('#import-response-button').addEventListener('click', async () => {
  const file = $('#response-file').files?.[0];
  if (!file || !state.prompt) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('Response file exceeds 2 MiB.');
    const responseText = await file.text();
    const result = await api('/api/derive', { promptId: state.prompt.promptId, responseText });
    setBox('#derive-result',
      `Saved proposal ${result.id} · ${result.valueCount} values · ${result.classificationCount} classifications.\nReplay: ${result.replayCommand}`,
      'success');
    $('#response-file').value = '';
    $('#import-response-button').disabled = true;
    await refreshProposals();
    notify('Genuine response validated and saved privately.');
  } catch (error) {
    setBox('#derive-result', error.message, 'failure');
  }
});

$('#replay-input-button').addEventListener('click', async () => {
  try {
    if (!state.liveView?.hash) throw new Error('Build or inspect a catalogue first.');
    const result = await api('/api/replay-input', { hash: state.liveView.hash });
    setBox('#input-replay-result',
      `Saved input replay matched.\nCatalogue: ${result.hash}\nInput: ${result.inputHash}\n` +
      `Current activation compatible: ${result.activationCompatible ? 'yes' : 'no'}\n` +
      `${result.activationIncompatibility ?? 'No model call was made.'}`, 'success');
  } catch (error) {
    setBox('#input-replay-result', error.message, 'failure');
  }
});

$('#diff-before').addEventListener('change', updateBuildSelectors);
$('#diff-after').addEventListener('change', updateBuildSelectors);
$('#diff-button').addEventListener('click', async () => {
  try {
    const result = await api('/api/diff', {
      beforeHash: $('#diff-before').value,
      afterHash: $('#diff-after').value,
    });
    renderDiff(result, '#diff-result');
  } catch (error) {
    setBox('#diff-result', error.message, 'failure');
  }
});

buildChapterCards();
resumeSession();

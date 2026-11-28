// Shared engine for the HS event calculators (Crystal Hunt, Lightning Lane).
//
// A page provides its own markup/palette and includes the module with the event keys in the URL:
//   <script type="module" src="js/hs-calculators.js?pages=20,25"></script>
// Without ?pages the module only exports (init, DATA, ...) and does not start.
// The module binds to elements by data-* attributes (see hs-calculators.md):
//   [data-type-select="KEY"]   buttons selecting an event type (key of DATA)
//   [data-control="..."]       days controls: input | apply | 0 | 1 | 2 | 3 | 6 | clear
//   [data-field="..."]         endTime | vip | stage | stageEnergy | crystals | range | rangeValue | thead | rows
//   [data-stat="..."]          remaining | rewards | timer | timerSub | farm | levels
//   [data-bind="..."]          avgEnergy | timerRate  (text constants)
//
// Model: one cumulative axis (crystals = energy spent). An event is a list of
// thresholds on that axis; reaching a threshold closes a stage and gives its reward.

const AVG_ENERGY = 9;          // average energy per game level
const MINUTES_PER_ENERGY = 3;  // timer bonus: 1 energy per 3 minutes
const END_HOUR = 11;           // events always end at 11:00 local time of the device

// crystals — cumulative thresholds; rewards — reward per stage; vip — optional second reward track.
// view: 'levels' — the 💎 column shows stage width, inputs are stage + energy in stage;
//       'total'  — the 💎 column shows the cumulative threshold, input is total crystals.
// controls: which days controls are visible for the event.
const DATA = {
  '20': {
    storageKey: 'hs_calc_Crystal',
    view: 'levels',
    controls: ['0', '1', '2', 'clear'],
    crystals: [60, 135, 225, 345, 480, 600, 765, 960, 1185, 1455, 1590, 1755, 1935, 2145, 2445, 2640, 2865, 3105, 3435, 3795],
    rewards: [30, 35, 40, 50, 'Green', 30, 40, 50, 60, 'Green', 30, 40, 50, 60, 'Blue', 30, 40, 50, 60, 'Ruby'],
  },
  '25': {
    storageKey: 'hs_calc_Crystal',
    view: 'levels',
    controls: ['0', '1', '2', '3', 'clear'],
    crystals: [60, 135, 225, 345, 480, 600, 765, 960, 1185, 1455, 1590, 1755, 1935, 2145, 2445, 2640, 2865, 3105, 3375, 3705, 3915, 4155, 4425, 4755, 5115],
    rewards: [30, 35, 40, 50, 'Green', 30, 40, 50, 60, 'Green', 30, 40, 50, 60, 'Blue', 30, 40, 50, 60, 'Blue', 40, 50, 60, 70, 'Ruby'],
  },
  'LL': {
    storageKey: 'hs_calc_Lightning',
    view: 'total',
    controls: ['input', 'apply', '0', '6', 'clear'],
    crystals: [20, 50, 90, 150, 230, 340, 480, 700, 1000, 1400, 1900, 2600, 3500, 4650, 6100, 8100],
    rewards: [10, 20, 30, 40, 50, 60, 'Orange', 80, 90, 110, 130, 'Green', 150, 160, 180, 'Blue'],
    vip: [100, 'Orange', 'Booster', 'Gold', 'Green', 'Booster', 120, 'Blue', 'Booster', 'Gold', 150, 'Blue', 170, 'Gold', 'Ruby', 'Chest'],
  },
};

const REWARD_DISPLAY = {
  Green:   { emoji: '🟢', cls: 'reward-green' },
  Blue:    { emoji: '🔵', cls: 'reward-blue' },
  Ruby:    { emoji: '🔴', cls: 'reward-ruby' },
  Orange:  { emoji: '🟠', cls: 'reward-orange' },
  Gold:    { emoji: '🪙', cls: 'reward-gold' },
  Booster: { emoji: '🚀', cls: '' },
  Chest:   { emoji: '🎁', cls: '' },
};

// ─── Pure calculations ───────────────────────────────────

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const maxCrystals = (ev) => ev.crystals[ev.crystals.length - 1];
const doneCount = (ev, crystals) => ev.crystals.filter((t) => crystals >= t).length;
const prevThreshold = (ev, idx) => (idx > 0 ? ev.crystals[idx - 1] : 0);
const stageWidth = (ev, idx) => ev.crystals[idx] - prevThreshold(ev, idx);
const numericSum = (arr) => arr.reduce((s, r) => s + (typeof r === 'number' ? r : 0), 0);

// Highest numeric days control of the event (0 if there are none).
function maxDays(ev) {
  const nums = ev.controls.filter((c) => /^\d+$/.test(c)).map(Number);
  return nums.length ? Math.max(...nums) : 0;
}

// Current stage (1-based) and progress inside it. A finished event stays on its last stage, full.
function stageInfo(ev, crystals) {
  const idx = Math.min(doneCount(ev, crystals), ev.crystals.length - 1);
  return { stage: idx + 1, inStage: crystals - prevThreshold(ev, idx), width: stageWidth(ev, idx) };
}

// Total crystals for a (stage, energy in stage) pair; energy is kept inside the stage.
function crystalsFromStage(ev, stage, inStage) {
  const idx = clamp(stage, 1, ev.crystals.length) - 1;
  return prevThreshold(ev, idx) + clamp(inStage, 0, stageWidth(ev, idx) - 1);
}

// endTimestamp === null → timer-dependent values are null.
export function calcStats(ev, crystals, vipOn, endTimestamp, now = Date.now()) {
  const done = doneCount(ev, crystals);
  const remaining = maxCrystals(ev) - crystals;
  let rewards = numericSum(ev.rewards.slice(done));
  if (vipOn && ev.vip) rewards += numericSum(ev.vip.slice(done));

  if (endTimestamp === null) return { remaining, rewards, timer: null, farm: null, levels: null };

  const minutesLeft = Math.max(0, endTimestamp - now) / 60000;
  const timer = Math.floor(minutesLeft / MINUTES_PER_ENERGY);
  const farm = Math.max(0, remaining - rewards - timer);
  return { remaining, rewards, timer, farm, levels: Math.ceil(farm / AVG_ENERGY) };
}

// Nearest 11:00 local time + extraDays. Days are local calendar days, so the browser
// handles DST of the device's region (and regions without DST) by itself.
export function computeEndTimestamp(extraDays, now = new Date()) {
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), END_HOUR, 0, 0, 0);
  if (candidate.getTime() <= now.getTime()) candidate.setDate(candidate.getDate() + 1);
  candidate.setDate(candidate.getDate() + extraDays);
  return candidate.getTime();
}

function formatCountdown(ms) {
  if (ms <= 0) return 'event ended';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  let out = '';
  if (d > 0) out += `${d}d `;
  if (h > 0 || d > 0) out += `${h}h `;
  return `${out}${m}m`;
}

function formatDateTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function rewardHTML(r) {
  if (r === undefined) return '—';
  if (typeof r === 'number') return `<span class="reward-energy">⚡ ${r}</span>`;
  const info = REWARD_DISPLAY[r];
  return info ? `<span class="reward-color ${info.cls}">${info.emoji} ${r}</span>` : `<span>${r}</span>`;
}

// ─── Page binding ────────────────────────────────────────

const DEFAULT_STATE = { type: null, crystals: 0, endTimestamp: null, endDays: null, vip: false };

let types = [];  // event keys available on this page
let state = {};  // persisted: { type, crystals, endTimestamp, endDays, vip }
let el = {};     // page elements; any of them may be missing on a page
let countdownTimer = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const field = (name) => $(`[data-field="${name}"]`);
const setText = (sel, text) => { const n = $(sel); if (n) n.textContent = text; };
const toInt = (v) => Number.parseInt(v, 10);
const currentEvent = () => DATA[state.type];

// ── storage ──

function loadState() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(DATA[types[0]].storageKey)) || {}; } catch { /* no storage or bad JSON */ }
  const loaded = { ...DEFAULT_STATE, ...saved };
  if (!types.includes(loaded.type)) loaded.type = types[0];
  loaded.crystals = clamp(loaded.crystals, 0, maxCrystals(DATA[loaded.type]));
  return loaded;
}

function saveState() {
  try { localStorage.setItem(DATA[types[0]].storageKey, JSON.stringify(state)); } catch { /* storage unavailable */ }
}

// ── rendering (reads state, never changes it) ──

// `source` = the control being edited right now; it is not overwritten while the user types.
function renderProgress(source) {
  const e = currentEvent();
  const { stage, inStage, width } = stageInfo(e, state.crystals);
  if (el.range) { el.range.max = String(maxCrystals(e)); if (source !== 'range') el.range.value = String(state.crystals); }
  if (el.rangeValue) el.rangeValue.textContent = String(state.crystals);
  if (el.crystals) { el.crystals.max = String(maxCrystals(e)); if (source !== 'crystals') el.crystals.value = String(state.crystals); }
  if (el.stage) { el.stage.max = String(e.crystals.length); if (source !== 'stage') el.stage.value = String(stage); }
  if (el.stageEnergy) { el.stageEnergy.max = String(width - 1); if (source !== 'stage') el.stageEnergy.value = String(inStage); }
}

function renderStats() {
  const s = calcStats(currentEvent(), state.crystals, state.vip, state.endTimestamp);
  const timed = s.timer !== null;
  setText('[data-stat="remaining"]', String(s.remaining));
  setText('[data-stat="rewards"]', String(s.rewards));
  setText('[data-stat="timer"]', timed ? String(s.timer) : '—');
  setText('[data-stat="timerSub"]', timed ? `1 per ${MINUTES_PER_ENERGY} min.` : 'Set end time first');
  setText('[data-stat="farm"]', timed ? String(s.farm) : '—');
  setText('[data-stat="levels"]', timed ? `~${s.levels}` : '—');
}

function renderEndTime() {
  if (!el.endTime) return;
  if (state.endTimestamp === null) { el.endTime.textContent = ''; return; }
  const left = state.endTimestamp - Date.now();
  el.endTime.innerHTML = `<strong>${formatDateTime(state.endTimestamp)}</strong> <span class="countdown">(${formatCountdown(left)})</span>`;
}

function renderControls() {
  const e = currentEvent();
  $$('[data-control]').forEach((c) => {
    c.hidden = !e.controls.includes(c.dataset.control);
    c.classList.toggle('active', state.endDays !== null && c.dataset.control === String(state.endDays));
  });
  if (el.daysInput) {
    el.daysInput.max = String(maxDays(e));
    if (state.endDays !== null) el.daysInput.value = String(state.endDays);
  }
}

function renderTable() {
  if (!el.rows) return;
  const e = currentEvent();
  const done = doneCount(e, state.crystals);
  const hasVip = Boolean(e.vip);

  if (el.thead) {
    el.thead.innerHTML = `<tr><th>#</th><th>💎</th><th>Rewards</th>${hasVip ? '<th class="vip-col">⭐ VIP</th>' : ''}</tr>`;
  }

  let html = '';
  for (let i = 0; i < e.crystals.length; i++) {
    const cls = i < done ? 'done' : i === done ? 'current-main' : i === done + 1 ? 'after-current' : '';
    const crystalsCell = e.view === 'levels' ? stageWidth(e, i) : e.crystals[i];
    html += `<tr class="${cls}">`
      + `<td><strong>${i + 1}</strong></td>`
      + `<td class="crystals-col">${crystalsCell}</td>`
      + `<td>${rewardHTML(e.rewards[i])}</td>`
      + (hasVip ? `<td>${rewardHTML(e.vip[i])}</td>` : '')
      + '</tr>';

    if (i === done) {
      const { inStage, width } = stageInfo(e, state.crystals);
      const pct = Math.round((inStage / width) * 100);
      html += `<tr class="current-bar"><td colspan="${hasVip ? 4 : 3}">`
        + `<div class="bar-label">${inStage} / ${width}</div>`
        + `<div class="mini-bar"><div class="mini-bar-fill" style="width:${pct}%"></div></div>`
        + '</td></tr>';
    }
  }
  el.rows.innerHTML = html;
}

function renderConstants() {
  $$('[data-bind="avgEnergy"]').forEach((n) => { n.textContent = String(AVG_ENERGY); });
  $$('[data-bind="timerRate"]').forEach((n) => { n.textContent = String(MINUTES_PER_ENERGY); });
}

function renderAll() {
  $$('[data-type-select]').forEach((b) => b.classList.toggle('active', b.dataset.typeSelect === state.type));
  if (el.vip) el.vip.checked = state.vip;
  renderControls();
  renderProgress();
  renderStats();
  renderTable();
  renderEndTime();
}

// ── actions (change state, save, re-render) ──

function setType(key) {
  if (!types.includes(key) || key === state.type) return;
  state.type = key;
  state.crystals = clamp(state.crystals, 0, maxCrystals(currentEvent()));
  saveState();
  renderAll();
}

function setCrystals(crystals, source) {
  state.crystals = crystals;
  saveState();
  renderProgress(source);
  renderStats();
  renderTable();
}

function setVip(on) {
  state.vip = on;
  saveState();
  renderStats();
}

function startCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = null;
  if (state.endTimestamp === null) return;
  countdownTimer = setInterval(() => { renderEndTime(); renderStats(); }, 60000);
}

function setEndTime(days) {
  state.endDays = days === null ? null : clamp(days, 0, maxDays(currentEvent()));
  state.endTimestamp = days === null ? null : computeEndTimestamp(state.endDays);
  saveState();
  startCountdown();
  renderControls();
  renderEndTime();
  renderStats();
}

// ── events ──

function bindEvents() {
  document.addEventListener('click', (e) => {
    const typeBtn = e.target.closest('[data-type-select]');
    if (typeBtn) { setType(typeBtn.dataset.typeSelect); return; }

    const ctrl = e.target.closest('button[data-control]');
    if (!ctrl) return;
    const name = ctrl.dataset.control;
    if (name === 'clear') setEndTime(null);
    else if (name === 'apply') setEndTime(toInt(el.daysInput?.value) || 0);
    else if (/^\d+$/.test(name)) setEndTime(Number(name));
  });

  el.vip?.addEventListener('change', () => setVip(el.vip.checked));

  el.crystals?.addEventListener('input', () => {
    setCrystals(clamp(toInt(el.crystals.value) || 0, 0, maxCrystals(currentEvent())), 'crystals');
  });
  el.range?.addEventListener('input', () => setCrystals(Number(el.range.value), 'range'));

  const onStageFields = () => {
    setCrystals(crystalsFromStage(currentEvent(), toInt(el.stage.value) || 1, toInt(el.stageEnergy.value) || 0), 'stage');
  };
  el.stage?.addEventListener('input', onStageFields);
  el.stageEnergy?.addEventListener('input', onStageFields);

  // when editing is finished, show the normalized values
  [el.crystals, el.stage, el.stageEnergy].forEach((n) => n?.addEventListener('change', () => renderProgress()));
}

// ── start ──

export function init(pageTypes) {
  types = pageTypes;
  el = {
    stage: field('stage'), stageEnergy: field('stageEnergy'), crystals: field('crystals'),
    range: field('range'), rangeValue: field('rangeValue'),
    vip: field('vip'), endTime: field('endTime'), thead: field('thead'), rows: field('rows'),
    daysInput: $('[data-control="input"]'),
  };
  state = loadState();
  bindEvents();
  renderConstants();
  renderAll();
  startCountdown();
}

export { DATA };

// Module scripts run after the document is parsed, so the page markup is ready here.
const pages = new URL(import.meta.url).searchParams.get('pages');
if (pages) init(pages.split(',').map((s) => s.trim()).filter(Boolean));

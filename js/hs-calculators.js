// Shared engine for the HS event calculators (Crystal Hunt, Lightning Lane).
//
// A page lists the keys of its events in the body attribute and includes the module:
//   <body data-pages="20,25"> ... <script type="module" src="js/hs-calculators.js"></script>
// and provides markup with the element ids used below.
//
// Model: one cumulative axis (crystals = energy spent). An event is a list of
// thresholds on that axis; reaching a threshold closes a stage and gives its reward.

const AVG_ENERGY = 9;          // average energy per game level
const MINUTES_PER_ENERGY = 3;  // timer bonus: 1 energy per 3 minutes
const END_HOUR_UTC = 8;        // events always end at 08:00 UTC (the same moment for every player)
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// crystals — cumulative thresholds; rewards — reward per stage for each variant of the event ({ Regular: [...], Bloom: [...] },
// a variant without data is simply absent); vip — optional second reward track.
// view: 'stages' — the 💎 column shows stage width, inputs are stage + energy in stage;
//       'total'  — the 💎 column shows the cumulative threshold, input is total crystals.
// days: day buttons shown for the event; hasDaysInput: the page also has a field for the number of days.
// Events on one page share view, vip and hasDaysInput.
const DATA = {
  '20': {
    storageKey: 'hs_calc_Crystal',
    view: 'stages',
    days: [0, 1, 2],
    crystals: [60, 135, 225, 345, 480, 600, 765, 960, 1185, 1455, 1590, 1755, 1935, 2145, 2445, 2640, 2865, 3105, 3435, 3795],
    rewards: {
      Regular: [30, 35, 40, 50, 'Green', 30, 40, 50, 60, 'Green', 30, 40, 50, 60, 'Blue', 30, 40, 50, 60, 'Ruby'],
      Bloom: [40, 45, 50, 'Drops 10', 'Green', 40, 60, 'Drops 15', 70, 'Green', 40, 60, 'Drops 25', 70, 'Blue', 40, 50, 60, 70, 'Ruby'],
    },
  },
  '25': {
    storageKey: 'hs_calc_Crystal',
    view: 'stages',
    days: [0, 1, 2, 3],
    crystals: [60, 135, 225, 345, 480, 600, 765, 960, 1185, 1455, 1590, 1755, 1935, 2145, 2445, 2640, 2865, 3105, 3375, 3705, 3915, 4155, 4425, 4755, 5115],
    rewards: {
      Regular: [30, 35, 40, 50, 'Green', 30, 40, 50, 60, 'Green', 30, 40, 50, 60, 'Blue', 30, 40, 50, 60, 'Blue', 40, 50, 60, 70, 'Ruby'],
      Bloom: [35, 40, 50, 'Drops 10', 'Green', 40, 50, 60, 'Drops 15', 'Green', 40, 50, 60, 70, 'Blue', 'Drops 25', 50, 60, 70, 'Blue', 40, 50, 70, 80, 'Ruby'],
    },
  },
  'LL': {
    storageKey: 'hs_calc_Lightning',
    view: 'total',
    days: [0, 6],
    hasDaysInput: true,
    crystals: [20, 50, 90, 150, 230, 340, 480, 700, 1000, 1400, 1900, 2600, 3500, 4650, 6100, 8100],
    rewards: { Regular: [10, 20, 30, 40, 50, 60, 'Orange', 80, 90, 110, 130, 'Green', 150, 160, 180, 'Blue'] },
    vip: [100, 'Orange', 'Booster', 'Gold', 'Green', 'Booster', 120, 'Blue', 'Booster', 'Gold', 150, 'Blue', 170, 'Gold', 'Ruby', 'Chest'],
  },
};

// A reward is energy (a number) or a named one: 'Green', or with an amount: 'Drops 10'.
// The CSS class of a named reward is 'reward-' + lowercase name (see css/hs-calculators.css).
const REWARD_EMOJI = {
  Green: '🟢', Blue: '🔵', Ruby: '🔴', Orange: '🟠', Gold: '🪙', Booster: '🚀', Chest: '🎁', Drops: '💧',
};

// ─── Utilities ───────────────────────────────────────────

const byId = (id) => document.getElementById(id);
const setText = (id, text) => { byId(id).textContent = String(text); };
const toInt = (v) => Number.parseInt(v, 10);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const numericSum = (arr) => arr.reduce((s, r) => s + (typeof r === 'number' ? r : 0), 0);

// ─── Page ────────────────────────────────────────────────

const types = document.body.dataset.pages.split(',');
const storageKey = DATA[types[0]].storageKey;
const allDays = [...new Set(types.flatMap((t) => DATA[t].days))];
const variants = [...new Set(types.flatMap((t) => Object.keys(DATA[t].rewards)))];

// Page elements. A page has only the ones its events need: stage/stageEnergy for view 'stages',
// crystals for 'total', vip for events with vip, daysInput for events with hasDaysInput.
const rangeInput = byId('range');
const stageInput = byId('stage');
const stageEnergyInput = byId('stageEnergy');
const crystalsInput = byId('crystals');
const vipCheckbox = byId('vip');
const daysInput = byId('daysInput');
const tableRows = byId('tableRows');

// ─── State ───────────────────────────────────────────────

function loadSavedState() {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; } catch { return {}; /* no storage or bad JSON */ }
}

function saveState() {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage unavailable */ }
}

// `type` has no default: it comes from storage and init checks it
const state = { crystals: 0, endTimestamp: null, vip: false, variant: 'Regular', ...loadSavedState() };

// ─── Calculations (on the current event and state) ───────

const currentEvent = () => DATA[state.type];
const currentRewards = () => currentEvent().rewards[state.variant];
// A variant the event has no data for falls back to the regular one.
const fitVariant = () => { if (!Object.hasOwn(currentEvent().rewards, state.variant)) state.variant = 'Regular'; };
const maxCrystals = () => currentEvent().crystals.at(-1);
const maxDays = () => Math.max(...currentEvent().days);
const limitCrystals = (v) => clamp(v, 0, maxCrystals());
const doneCount = () => currentEvent().crystals.filter((t) => state.crystals >= t).length;
const prevThreshold = (idx) => (idx > 0 ? currentEvent().crystals[idx - 1] : 0);
const stageWidth = (idx) => currentEvent().crystals[idx] - prevThreshold(idx);

// Current stage (1-based) and progress inside it. A finished event stays on its last stage, full.
function stageInfo() {
  const idx = Math.min(doneCount(), currentEvent().crystals.length - 1);
  return { stage: idx + 1, inStage: state.crystals - prevThreshold(idx), width: stageWidth(idx) };
}

// Total crystals for a (stage, energy in stage) pair; energy is kept inside the stage.
function crystalsFromStage(stage, inStage) {
  const idx = clamp(stage, 1, currentEvent().crystals.length) - 1;
  return prevThreshold(idx) + clamp(inStage, 0, stageWidth(idx) - 1);
}

// Without an end time the timer-dependent values are null.
function calcStats() {
  const e = currentEvent();
  const done = doneCount();
  const remaining = maxCrystals() - state.crystals;
  let rewards = numericSum(currentRewards().slice(done));
  if (state.vip && e.vip) rewards += numericSum(e.vip.slice(done));

  if (state.endTimestamp === null) return { remaining, rewards, timer: null, farm: null, levels: null };

  const minutesLeft = Math.max(0, state.endTimestamp - Date.now()) / 60000;
  const timer = Math.floor(minutesLeft / MINUTES_PER_ENERGY);
  const farm = Math.max(0, remaining - rewards - timer);
  return { remaining, rewards, timer, farm, levels: Math.ceil(farm / AVG_ENERGY) };
}

// Nearest 08:00 UTC + extraDays. UTC has no DST, so a day is always 24 hours;
// the device's time zone only affects how the moment is displayed.
function computeEndTimestamp(extraDays) {
  const now = new Date();
  let end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), END_HOUR_UTC);
  if (end <= now.getTime()) end += MS_PER_DAY;
  return end + extraDays * MS_PER_DAY;
}

// The inverse of computeEndTimestamp: the number of days a user would pick now to get the stored end moment.
// 0 when the end is the nearest one (or has passed already), null without an end time.
const daysLeft = () => state.endTimestamp === null ? null : Math.max(0, Math.ceil((state.endTimestamp - Date.now()) / MS_PER_DAY) - 1);

// ─── Formatting ──────────────────────────────────────────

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
  if (typeof r === 'number') return `<span class="reward-energy">⚡ ${r}</span>`;
  const [name, amount] = r.split(' ');  // 'Green' → 🟢 Green; 'Drops 10' → 💧 10
  return `<span class="reward-color reward-${name.toLowerCase()}">${REWARD_EMOJI[name] ?? ''} ${amount ?? name}</span>`;
}

// ─── Rendering (reads state, never changes it) ───────────

// Does not overwrite an input the user is typing in right now.
function setValue(input, value) {
  if (document.activeElement !== input) input.value = String(value);
}

function renderTypes() {
  if (types.length < 2) return;
  for (const key of types) byId('type' + key).classList.toggle('active', key === state.type);
}

function renderVariants() {
  if (variants.length < 2) return;
  for (const key of variants) {
    const button = byId('variant' + key);
    button.classList.toggle('active', key === state.variant);
    button.disabled = !Object.hasOwn(currentEvent().rewards, key);
    button.title = button.disabled ? 'No data yet' : '';
  }
}

function renderDays() {
  const e = currentEvent();
  for (const n of allDays) byId('days' + n).hidden = !e.days.includes(n);
  if (e.hasDaysInput) daysInput.max = String(maxDays());
}

function renderProgress() {
  rangeInput.max = String(maxCrystals());
  setValue(rangeInput, state.crystals);
  setText('rangeValue', state.crystals);

  if (currentEvent().view === 'total') {
    crystalsInput.max = String(maxCrystals());
    setValue(crystalsInput, state.crystals);
  } else {
    const { stage, inStage, width } = stageInfo();
    stageInput.max = String(currentEvent().crystals.length);
    setValue(stageInput, stage);
    stageEnergyInput.max = String(width - 1);
    setValue(stageEnergyInput, inStage);
  }
}

// Everything that changes with the passage of time: the end time label, the days left and the stats.
function renderTimeDependent() {
  const endTime = byId('endTime');
  if (state.endTimestamp === null) {
    endTime.textContent = '';
  } else {
    const left = state.endTimestamp - Date.now();
    endTime.innerHTML = `<strong>${formatDateTime(state.endTimestamp)}</strong> <span class="countdown">(${formatCountdown(left)})</span>`;
  }

  const days = daysLeft();
  for (const n of allDays) byId('days' + n).classList.toggle('active', n === days);
  if (days !== null && currentEvent().hasDaysInput) setValue(daysInput, days);

  const s = calcStats();
  const timed = s.timer !== null;
  setText('statRemaining', s.remaining);
  setText('statRewards', s.rewards);
  setText('statTimer', timed ? s.timer : '—');
  setText('statTimerSub', timed ? `1 per ${MINUTES_PER_ENERGY} min.` : 'Set end time first');
  setText('statFarm', timed ? s.farm : '—');
  setText('statLevels', timed ? `~${s.levels}` : '—');
}

function renderTable() {
  const e = currentEvent();
  const rewards = currentRewards();
  const done = doneCount();

  let html = '';
  for (let i = 0; i < e.crystals.length; i++) {
    const cls = i < done ? 'done' : i === done ? 'current-main' : i === done + 1 ? 'after-current' : '';
    const crystalsCell = e.view === 'stages' ? stageWidth(i) : e.crystals[i];
    html += `<tr class="${cls}">`
      + `<td><strong>${i + 1}</strong></td>`
      + `<td class="crystals-col">${crystalsCell}</td>`
      + `<td>${rewardHTML(rewards[i])}</td>`
      + (e.vip ? `<td>${rewardHTML(e.vip[i])}</td>` : '')
      + '</tr>';

    if (i === done) {
      const { inStage, width } = stageInfo();
      const pct = Math.round((inStage / width) * 100);
      html += `<tr class="current-bar"><td colspan="${e.vip ? 4 : 3}">`
        + `<div class="bar-label">${inStage} / ${width}</div>`
        + `<div class="mini-bar"><div class="mini-bar-fill" style="width:${pct}%"></div></div>`
        + '</td></tr>';
    }
  }
  tableRows.innerHTML = html;
}

function render() {
  renderTypes();
  renderVariants();
  renderDays();
  renderProgress();
  renderTimeDependent();
  renderTable();
  if (currentEvent().vip) vipCheckbox.checked = state.vip;
}

// ─── Actions ─────────────────────────────────────────────

function setType(key) {
  state.type = key;
  fitVariant();
  state.crystals = limitCrystals(state.crystals);
  saveState();
  render();
}

function setVariant(key) {
  state.variant = key;
  saveState();
  render();
}

function setCrystals(crystals) {
  state.crystals = limitCrystals(crystals);
  saveState();
  render();
}

function setVip(on) {
  state.vip = on;
  saveState();
  render();
}

function setEndTime(days) {
  state.endTimestamp = computeEndTimestamp(clamp(days, 0, maxDays()));
  saveState();
  render();
}

function clearEndTime() {
  state.endTimestamp = null;
  saveState();
  render();
}

// ─── Events ──────────────────────────────────────────────

// Enter leaves the field (closes the on-screen keyboard); 'blur' then normalizes the value
const blurOnEnter = (input) => input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); });

function bindEvents() {
  const e = currentEvent();

  if (types.length > 1) types.forEach((key) => byId('type' + key).addEventListener('click', () => setType(key)));
  if (variants.length > 1) variants.forEach((key) => byId('variant' + key).addEventListener('click', () => setVariant(key)));

  allDays.forEach((n) => byId('days' + n).addEventListener('click', () => setEndTime(n)));
  byId('daysClear').addEventListener('click', clearEndTime);
  if (e.hasDaysInput) {
    const applyDays = () => setEndTime(toInt(daysInput.value) || 0);
    byId('daysApply').addEventListener('click', applyDays);
    daysInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { applyDays(); daysInput.blur(); } });
  }

  if (e.vip) vipCheckbox.addEventListener('change', () => setVip(vipCheckbox.checked));

  rangeInput.addEventListener('input', () => setCrystals(Number(rangeInput.value)));

  // 'blur' re-renders, so a field that has been left shows its normalized value
  if (e.view === 'total') {
    crystalsInput.addEventListener('input', () => setCrystals(toInt(crystalsInput.value) || 0));
    crystalsInput.addEventListener('blur', render);
    blurOnEnter(crystalsInput);
  } else {
    const fromStageFields = () => setCrystals(crystalsFromStage(toInt(stageInput.value) || 1, toInt(stageEnergyInput.value) || 0));
    stageInput.addEventListener('input', fromStageFields);
    stageInput.addEventListener('blur', render);
    stageEnergyInput.addEventListener('input', fromStageFields);
    stageEnergyInput.addEventListener('blur', render);
    blurOnEnter(stageInput);
    blurOnEnter(stageEnergyInput);
  }
}

// ─── Start ───────────────────────────────────────────────

function init() {
  // saved values may not fit the current data
  if (!types.includes(state.type)) state.type = types[0];
  fitVariant();
  state.crystals = limitCrystals(state.crystals);
  setText('avgEnergy', AVG_ENERGY);
  bindEvents();
  render();
  setInterval(renderTimeDependent, 5000);  // keeps the countdown and the timer energy up to date
}

init();

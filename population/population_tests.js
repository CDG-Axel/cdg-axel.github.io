import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

/*
 * Тесты модели населения. Запуск из каталога проекта:  node population_tests.js  (ключ --no-page: без проверки страницы)
 *   1. Модель: код берётся из <script> в population_model.html и выполняется в Node (страница не нужна).
 *      Блоки: данные (countries_data.json), баланс, смертность, рождаемость, профили миграции, расчёт вручную на синтетической
 *      стране, траектории, Китай против ООН, REFERENCE.
 *   2. Сборка данных: функции и запуск tools/build_data.js на малой выгрузке.
 *   3. Страница: открывается в Chromium через Playwright, без своего сервера (запросы перехватываются).
 *      Playwright ищется в проекте и в глобальном npm; не найден — это ошибка (пропуск только с ключом --no-page).
 * Ожидаемые значения берутся независимо от кода (ручной расчёт, данные ООН, ряды с известным ответом). REFERENCE — только снимки
 * итогов: при намеренном изменении расчёта обновляйте их после проверки остальных блоков.
 */

/* ===== Настройки ===== */
const PROJECT_DIR = ".";                        // каталог проекта
const HTML_FILE = "population_model.html";
const JSON_DIR = "json";
const JSON_FILE = "countries_data.json";        // если файла нет, проверки по нему пропускаются
const SITE = "http://localhost";                // страница «открывается по HTTP» с защищённого адреса (нужно для буфера обмена); запросы перехватываются
const JSON_PATH = "/json/countries_data.json";  // откуда страница берёт страны
const VIEWPORTS = [[1100, 800], [1000, 800], [844, 390], [820, 800], [600, 800], [390, 844], [360, 740]];
const TOLERANCE_MLN = 0.05;                     // допуск сверки с эталонными числами, млн человек
const require = createRequire(import.meta.url);

// Эталонные результаты (млн человек, 2050 и 2100), снятые на данных версии 0.17: сработают, если расчёт изменится случайно
const ALL_TRAJ = { tfr_on: true, e0m_on: true, e0f_on: true };
const REFERENCE = [
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), базовый", over: {}, y2050: 1178.85, y2100: 414.94 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), TFR 1,3", over: { tfr: 1.3 }, y2050: 1231.42, y2100: 559.25 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), e0 80,2 / 85,9", over: { e0m: 80.2, e0f: 85.9 }, y2050: 1260.55, y2100: 472.72 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории", over: ALL_TRAJ, y2050: 1254.77, y2100: 622.23 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), NMR −1", over: { nmr: -1 }, y2050: 1152.39, y2100: 369.33 },
  { iso: "RUS", name: "Россия, траектории, NMR 2,3, типовой профиль", over: { ...ALL_TRAJ, nmr: 2.3 }, y2050: 134.30, y2100: 110.75 },
  { iso: "RUS", name: "Россия, траектории, NMR 2,3, без профиля", over: { ...ALL_TRAJ, nmr: 2.3, mprofile: "none" }, y2050: 133.68, y2100: 103.55 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории, без ограничения k (k_full_age 100)", over: ALL_TRAJ, options: { k_full_age: 100 }, y2050: 1254.96, y2100: 633.81 },
  { iso: "RUS", name: "Россия, траектории и MAC, NMR 2,3", over: { ...ALL_TRAJ, mac_on: true, nmr: 2.3 }, y2050: 134.48, y2100: 112.47 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории и MAC", over: { ...ALL_TRAJ, mac_on: true }, y2050: 1258.63, y2100: 640.44 }
];

/* ===== Общие помощники ===== */
function newReport() {
  const r = { ok: 0, fail: 0, skipped: 0 };
  r.check = (name, cond, detail = "") => {
    if (cond) r.ok++;
    else { r.fail++; console.log("  НЕТ  " + name + (detail ? " — " + detail : "")); }
  };
  r.skip = text => { r.skipped++; console.log("  пропуск: " + text); };
  return r;
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-12);
const sum = a => a.reduce((s, x) => s + x, 0);

// Берёт код модели из <script> и выполняет его в изолированном контексте; document там нет, значит интерфейс не запускается
function loadModel() {
  const html = fs.readFileSync(path.join(PROJECT_DIR, HTML_FILE), "utf8");
  const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const ctx = vm.createContext({ console });
  return vm.runInContext(code + `
;({ runModel, setCountry, DEFAULTS, COUNTRIES, MIGRATION_PROFILES, migrationWeights, lifeTable, mortalityFor,
  isComplete, pathShare, asfrWeights, ageK, options, OPTION_DEFAULTS, DEFAULT_SD })`, ctx);
}

function readCountriesFile() {
  const file = path.join(PROJECT_DIR, JSON_DIR, JSON_FILE);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

// Один прогон при постоянных параметрах: страна, значения по умолчанию без траекторий плюс переопределения (траектории включаются в over)
const CONSTANT = { tfr_on: false, e0m_on: false, e0f_on: false, mac_on: false };
function simulate(api, iso, over = {}, overrides) {
  api.setCountry(iso);
  return api.runModel(Object.assign({}, api.DEFAULTS, CONSTANT, over), overrides);
}
// Один прогон со значениями по умолчанию страницы (траектории включены) плюс переопределения
function simulateDefaults(api, iso, over = {}) {
  api.setCountry(iso);
  return api.runModel(Object.assign({}, api.DEFAULTS, over));
}
// Выполняет fn с временно подменёнными options (после выхода значения возвращаются)
function withOptions(api, over, fn) {
  const saved = { ...api.options };
  Object.assign(api.options, over);
  try { return fn(); } finally { Object.assign(api.options, saved); }
}
const popAt = (res, year) => res.periods.find(p => p.year_end === year).population_end.total;

/* ===== Часть 1. Модель ===== */

// e0 при рождении, 2025, по данным ООН (WPP 2024, показатель 61, медиана): мужчины, женщины. Сверяем таблицы смертности в данных
const UN_E0_2025 = {
  FRA: [80.7257, 86.3137], DEU: [79.4179, 84.0077], IND: [70.954, 74.1337], JPN: [81.9892, 88.0249],
  RUS: [67.6918, 79.3216], CHN: [75.6515, 81.2464], GBR: [79.718, 83.448], USA: [77.2225, 82.1065]
};
let incompleteInFile = [];   // страны файла, пропущенные как неполные (заполняет main)

function testData(api, t) {
  console.log("Данные");
  t.check("в файле стран нет неполных стран", incompleteInFile.length === 0, incompleteInFile.join(", "));
  for (const [iso, c] of Object.entries(api.COUNTRIES)) {
    const mm = c.mortality.male, mf = c.mortality.female, code = iso.slice(0, 3);
    t.check(iso + ": страна полна (пирамиды 21, таблицы смертности 22, население 76 лет)", api.isComplete(c));
    const pyr = sum(c.pyramid.male) + sum(c.pyramid.female);
    t.check(iso + ": пирамида 2025 совпадает с населением ООН 2025", rel(pyr, c.population[0]) < 1e-4, `${pyr} против ${c.population[0]}`);
    // q = 1 − exp(−5m) для 5-летних групп (в WPP различие до 4 %): ловит единицы, сдвиг групп, перепутанные таблицы
    const ratio = [mm, mf].flatMap(s => Array.from({ length: 19 }, (_, k) => s.q[k + 2] / (1 - Math.exp(-5 * s.m[k + 2]))));
    t.check(iso + ": q согласовано с m", ratio.every(r => r > 0.97 && r < 1.06) && mm.q[21] === 1 && mf.q[21] === 1,
      `от ${Math.min(...ratio).toFixed(3)} до ${Math.max(...ratio).toFixed(3)}`);
    const boys = [0, 1, 2].map(i => c.pyramid.male[i] / c.pyramid.female[i]);
    t.check(iso + ": мальчиков на девочку в возрасте 0–14 лет от 1,02 до 1,20 (пирамида не сдвинута, полы не перепутаны)", boys.every(r => r > 1.02 && r < 1.20), boys.map(r => r.toFixed(3)).join(" "));
    t.check(iso + ": смертность мужчин выше женской в возрастах 15–79 (таблицы не перепутаны)",
      Array.from({ length: 14 }, (_, k) => k + 4).every(i => mm.m[i] >= mf.m[i]));
    if (UN_E0_2025[code]) {
      const [em, ef] = UN_E0_2025[code];
      t.check(iso + ": e0 по таблицам смертности = e0 ООН (М / Ж)", near(api.lifeTable(mm, 1).e0, em, 0.01) && near(api.lifeTable(mf, 1).e0, ef, 0.01),
        `${api.lifeTable(mm, 1).e0} / ${api.lifeTable(mf, 1).e0} против ${em} / ${ef}`);
    } else t.skip(iso + ": e0 ООН в тестах не задан");
    t.check(iso + ": значения в разумных пределах (SRB, NMR, MAC, SD, TFR)", c.srb >= 100 && c.srb <= 115 && Math.abs(c.nmr) <= 20 &&
      c.mac >= 20 && c.mac <= 40 && (c.sd ?? 5) >= 3 && (c.sd ?? 5) <= 8 && c.tfr_2025 >= 0.5 && c.tfr_2025 <= 8);
    const reach = [["male", "e0m_2100"], ["female", "e0f_2100"]].filter(([, key]) => Number.isFinite(c[key]))
      .every(([sex, key]) => near(api.mortalityFor(c.mortality[sex], c[key]).e0, c[key], 1e-6));
    t.check(iso + ": e0 2100 достижима подбором k", reach);
  }
}

function testBalance(api, t) {
  console.log("Баланс и устойчивость");
  for (const iso of Object.keys(api.COUNTRIES)) {
    for (const over of [{}, { nmr: 3 }, { nmr: -5, mprofile: "none" }, { nmr: -20 }, { ...ALL_TRAJ, tfr_end: 2.5, e0m_end: 95 }]) {
      const res = simulate(api, iso, over), tag = `${iso} ${JSON.stringify(over)}`;
      let worst = 0, negative = false;
      for (const p of res.periods) {
        const bal = p.population_start + p.births.total - p.deaths.total + p.net_migration - p.population_end.total;
        worst = Math.max(worst, Math.abs(bal) / p.population_start);
        negative = negative || p.pyramid_end.m.concat(p.pyramid_end.f).some(v => v < -1e-6);
      }
      t.check("баланс населения: " + tag, worst < 1e-6, "ошибка " + worst);
      t.check("нет отрицательных групп, 15 периодов: " + tag, !negative && res.periods.length === 15);
    }
  }
}

function testMortality(api, t) {
  console.log("Смертность");
  const mort = api.COUNTRIES.CHN.mortality, e0m = api.lifeTable(mort.male, 1).e0;
  t.check("e0 по умолчанию даёт k = 1; отличие на 0,02 года уже подбирается", api.mortalityFor(mort.male, e0m).k === 1 && api.mortalityFor(mort.male, e0m + 0.02).k !== 1 && near(api.mortalityFor(mort.male, e0m + 0.02).e0, e0m + 0.02, 1e-6));
  for (const target of [60, 70, 80.2, 85, 95]) {
    const m = api.mortalityFor(mort.male, target);
    t.check("калибровка: e0 = " + target + ", k " + (target > e0m ? "< 1" : "> 1"), near(m.e0, target, 1e-6) && (target > e0m ? m.k < 1 : m.k > 1), "" + m.e0);
  }

  // ограничение k: до 80 лет полностью, затем убывает до 0 к 100+ (степень w: 1 → 0)
  const o = api.OPTION_DEFAULTS;
  t.check("k до 80 лет действует полностью, в группе 100+ не действует", [0, 1, 10, 17].every(i => api.ageK(i, 0.3, o) === 0.3) && api.ageK(21, 0.3, o) === 1 && api.ageK(21, 3, o) === 1);
  t.check("k в 85, 90, 95 лет: 0,75; 0,5; 0,25 степени", [[18, 0.75], [19, 0.5], [20, 0.25]].every(([i, w]) => near(api.ageK(i, 0.3, o), Math.pow(0.3, w), 1e-12)));
  const open = api.lifeTable(mort.male, 0.3);
  t.check("100+: дожитие как в WPP при k ≠ 1", near(open.S[20], Math.exp(-5 * mort.male.m[21]), 1e-12));
  // переход 95–99 → 100+ при k ≠ 1 (постоянный риск h): S = (e^(−5h') / h) / ((1 − e^(−5h')) / h'), где h' = h·k^w, w = 0,25 в 95 лет, в 100+ k не действует
  const flat = syntheticCountry([], []).mortality.male, k = 0.5, hk = HM * Math.pow(k, 0.25);
  t.check("100+: дожитие группы 95–99 в открытую группу при k ≠ 1", near(api.lifeTable(flat, k).S[19], (Math.exp(-5 * hk) / HM) / ((1 - Math.exp(-5 * hk)) / hk), 1e-9));
  const noLimit = withOptions(api, { k_full_age: 100 }, () => api.lifeTable(mort.male, 0.3));
  t.check("k_full_age 100 снимает ограничение (k на все возрасты)", noLimit.S[20] > open.S[20]);
}

function testFertility(api, t) {
  console.log("Рождаемость");
  api.setCountry("CHN");
  const mid = k => 17.5 + 5 * k;
  const asfr = api.asfrWeights({ tfr: 1.7, mac: 29.15, sd: 5 });
  t.check("ASFR: 7 групп, сумма × 5 = TFR, пик в группе 25–29 или 30–34", asfr.length === 7 && near(sum(asfr) * 5, 1.7, 1e-9) && [2, 3].includes(asfr.indexOf(Math.max(...asfr))));
  for (const [mac, s] of [[22, 3], [27, 5], [29.15, 5.7], [33, 9], [38, 5]]) {
    const w = api.asfrWeights({ tfr: 2, mac, sd: s });
    t.check(`ASFR: средний возраст по серединам групп = MAC (MAC ${mac}, SD ${s})`, near(sum(w.map((x, k) => x * mid(k))) / sum(w), mac, 1e-6));
  }
  const wide = api.asfrWeights({ tfr: 1.7, mac: 29.15, sd: 5.7 });
  t.check("ASFR: большая SD сильнее заполняет края, но TFR прежний", near(sum(wide) * 5, 1.7, 1e-9) && wide[0] > asfr[0] && wide[6] > asfr[6]);

  // значения по умолчанию для страны без mac_2100, mac_c и sd
  api.COUNTRIES.NOEXTRA = { ...JSON.parse(JSON.stringify(api.COUNTRIES.CHN)) };
  for (const k of ["mac_2100", "mac_c", "sd"]) delete api.COUNTRIES.NOEXTRA[k];
  api.setCountry("NOEXTRA");
  const d = api.DEFAULTS;
  t.check("страна без mac_2100, mac_c, sd: конец траектории MAC = MAC, c = 0 (MAC постоянна), SD = DEFAULT_SD",
    d.mac_end === d.mac && d.mac_c === 0 && d.sd === api.DEFAULT_SD);
  delete api.COUNTRIES.NOEXTRA;

  // options действуют только на один расчёт; видно при e0 ≠ по умолчанию (иначе k = 1 и k_full_age ни на что не влияет)
  const hi = { e0m: 85, e0f: 90 };
  const base = simulate(api, "CHN", hi), narrow = simulate(api, "CHN", hi, { k_full_age: 60 }), again = simulate(api, "CHN", hi);
  t.check("runModel: overrides меняют расчёт и попадают в результат", popAt(narrow, 2100) !== popAt(base, 2100) && narrow.options.k_full_age === 60 && base.options.k_full_age === 80);
  t.check("runModel: следующий расчёт снова со значениями по умолчанию", popAt(again, 2100) === popAt(base, 2100) && again.options.k_full_age === 80);
  const sdRun = simulate(api, "CHN", { sd: 8 });
  t.check("runModel: sd из параметров доходит до рождений", sdRun.periods[0].births.total !== simulate(api, "CHN", {}).periods[0].births.total);
}

/* Синтетический мир: постоянный риск смерти h в год на всех возрастах (мужчины 0,02, женщины 0,01), такая таблица даёт
   S = e^(−5h) для групп 0–4 … 90–94 и дожитие новорождённых (1 − e^(−5h)) / (5h); все ожидаемые числа считаются вручную */
const HM = 0.02, HF = 0.01;
function syntheticCountry(male, female) {
  const years = [1, 4, ...Array(19).fill(5)];
  const table = h => ({ m: Array(22).fill(h), q: [...years.map(n => 1 - Math.exp(-n * h)), 1] });
  const pyr = a => Array.from({ length: 21 }, (_, i) => a[i] ?? 0);
  return {
    name: "Synthetic", tfr_2025: 2, mac: 28, sd: 5, srb: 105, nmr: 0, migration_profile: "none",
    pyramid: { male: pyr(male), female: pyr(female) }, mortality: { male: table(HM), female: table(HF) },
    population: Array(76).fill(1e6)
  };
}
const synth = (api, male, female, over = {}) => {
  api.COUNTRIES.SYN = syntheticCountry(male, female);
  const res = simulate(api, "SYN", over);
  delete api.COUNTRIES.SYN;
  return res;
};

function testHandCalc(api, t) {
  console.log("Расчёт вручную (синтетический мир)");
  const SM = Math.exp(-5 * HM), SF = Math.exp(-5 * HF), N = 1e6;
  const first = res => res.periods[0];

  // сдвиг и дожитие: мужчины и женщины 60–64 → 65–69
  let p = first(synth(api, { 12: N }, { 12: N }));
  t.check("выжившие переходят в следующую группу со своей смертностью (М и Ж)", near(p.pyramid_end.m[13], N * SM, 1) && near(p.pyramid_end.f[13], N * SF, 1) && p.pyramid_end.m[12] === 0 && p.pyramid_end.f[12] === 0);
  t.check("умершие = (1 − S) × группа", near(p.deaths.m, N * (1 - SM), 1) && near(p.deaths.f, N * (1 - SF), 1));
  t.check("доли возрастов: все в группе 65–69", near(p.shares_end.age_65_plus, 1, 1e-12) && p.shares_end.age_15_64 === 0 && p.shares_end.age_0_14 === 0);

  // открытая группа 100+ остаётся в группе 100+ и умирает с m группы
  p = first(synth(api, { 20: N }, { 20: N }));
  t.check("группа 100+: выжившие остаются в группе, умершие по m", near(p.pyramid_end.m[20], N * SM, 1) && near(p.deaths.m, N * (1 - SM), 1) && near(p.deaths.f, N * (1 - SF), 1));

  // рождения: женщины только в одной группе; рождений 5 × ASFR × (женщин в начале + в конце) / 2 в каждой группе
  const w = api.asfrWeights({ tfr: 2, mac: 28, sd: 5 });
  for (const g of [3, 5, 9]) {
    p = first(synth(api, {}, { [g]: N }));
    const want = 5 * N / 2 * (w[g - 3] + (g < 9 ? w[g - 2] * SF : 0));   // и в своей группе, и повзрослев в следующей (кроме 45–49)
    t.check(`рождения: женщины только в группе ${15 + 5 * (g - 3)}–${19 + 5 * (g - 3)}`, rel(p.births.total, want) < 1e-9, `${p.births.total} против ${want}`);
    t.check(`женщины 15–49 в начале периода: группа ${g}`, p.women_15_49_start === N);
  }
  // пол и выживание новорождённых
  p = first(synth(api, {}, { 5: N }));
  const sbM = (1 - SM) / (5 * HM), sbF = (1 - SF) / (5 * HF);
  t.check("SRB: мальчиков на 100 девочек", near(p.births.m / p.births.f * 100, 105, 1e-9) && near(p.births.m + p.births.f, p.births.total, 1e-6));
  t.check("новорождённые доживают до конца периода: (1 − e^(−5h)) / (5h)", near(p.pyramid_end.m[0], p.births.m * sbM, 1e-3) && near(p.pyramid_end.f[0], p.births.f * sbF, 1e-3));

  // миграция: приток (1 + NMR)^5 − 1 от выживших, без профиля пропорционально группам; с профилем сумма та же
  const survivors = N * (SM + SF), flow = (Math.pow(1.002, 5) - 1) * survivors;
  for (const profile of ["none", "typical_2015"]) {
    p = first(synth(api, { 12: N }, { 12: N }, { nmr: 2, mprofile: profile }));
    t.check(`миграция NMR 2, профиль ${profile}: приток = ((1+NMR)^5 − 1) × выжившие`, rel(p.net_migration, flow) < 1e-9, `${p.net_migration} против ${flow}`);
  }
  p = first(synth(api, { 12: N }, { 12: N }, { nmr: 2, mprofile: "none" }));
  t.check("миграция без профиля: группа растёт в той же пропорции", near(p.pyramid_end.m[13], N * SM * Math.pow(1.002, 5), 1) && near(p.shares_end.age_65_plus, 1, 1e-12));
  p = first(synth(api, {}, { 5: N }, { nmr: 2, mprofile: "none" }));
  t.check("миграция без профиля: новорождённые растут в той же пропорции", near(p.pyramid_end.m[0], p.births.m * sbM * Math.pow(1.002, 5), 1e-3));
  p = first(synth(api, { 12: N }, { 12: N }, { nmr: -300, mprofile: "typical_2015" }));
  t.check("отток не забирает больше, чем есть в группе", p.pyramid_end.m.concat(p.pyramid_end.f).every(v => v >= 0) && p.net_migration < 0);
}

function testMigration(api, t) {
  console.log("Профили миграции");
  const typical = api.migrationWeights("typical_2015"), block = (w, a, b) => sum(w.slice(a, b + 1));
  t.check("типовой профиль: 21 группа, сумма 1; 0–14 — 20,3 %, 15–24 — 22,4 %, 25–54 — 47,4 %, 55–99 — 9,9 %",
    typical.length === 21 && near(sum(typical), 1, 1e-9) && near(block(typical, 0, 2), 0.203, 1e-9) && near(block(typical, 3, 4), 0.224, 1e-9)
    && near(block(typical, 5, 10), 0.474, 1e-9) && near(block(typical, 11, 20), 0.099, 1e-9));
  t.check("«без профиля» — null, неизвестное имя — профиль по умолчанию", api.migrationWeights("none") === null && api.migrationWeights("нет такого").join() === typical.join());

  // словарь в долях и в процентах с другими границами; группа 100+ получает возрасты 100–104
  api.MIGRATION_PROFILES.test = { label: "t", ages: { 17: 13.6, 34: 63.8, 64: 20.6, 104: 1.9 } };
  const w = api.migrationWeights("test");
  t.check("словарь в процентах: сумма 1, 0–14 получает 15 из 18 лет первого диапазона, 100+ — 5 из 40 лет диапазона 65–104",
    near(sum(w), 1, 1e-9) && near(sum(w.slice(0, 3)), 13.6 / 99.9 * 15 / 18, 1e-9) && near(w[20], 1.9 / 99.9 * 5 / 40, 1e-9));
  delete api.MIGRATION_PROFILES.test;
}

function testTrajectories(api, t) {
  console.log("Траектории");
  t.check("pathShare: 0 → 0 и 1 → 1 при любом c, при c → 0 прямая",
    [-3, -0.5, 0, 1.45, 8.2].every(c => near(api.pathShare(0, c), 0, 1e-12) && near(api.pathShare(1, c), 1, 1e-12)) && near(api.pathShare(0.4, 1e-7), 0.4, 1e-6));
  const keys = [["tfr", { tfr: 1.0, tfr_end: 2.0 }, "tfr"], ["e0m", { e0m: 70, e0m_end: 90 }, "e0_m"], ["e0f", { e0f: 75, e0f_end: 95 }, "e0_f"], ["mac", { mac: 28, mac_end: 32 }, "mac"]];
  for (const [key, base, driver] of keys) {
    const v0 = base[key], v1 = base[key + "_end"], at = (c, on = true) => simulate(api, "CHN", { ...base, [key + "_on"]: on, [key + "_c"]: c }).periods.map(p => p.drivers[driver]);
    t.check(`${key}: c = 0 — прямая от v0 к v1 по серединам периодов`, at(0).every((v, i) => near(v, v0 + (v1 - v0) * (5 * i + 2.5) / 75, 1e-9)));
    const up = at(1.5), down = at(-1.5), lin = at(0);
    t.check(`${key}: c > 0 — быстрее прямой, c < 0 — медленнее, всё монотонно между v0 и v1`,
      up.every((v, i) => v > lin[i] && v <= v1 && (i === 0 || v > up[i - 1])) && down.every((v, i) => v < lin[i] && v >= v0 && (i === 0 || v > down[i - 1])));
    t.check(`${key}: флажок выключен — значение постоянно`, at(1.5, false).every(v => v === v0));
  }
  api.setCountry("CHN");
  t.check("умолчания: все четыре траектории включены, расчёт по умолчанию = расчёт со всеми траекториями",
    ["tfr_on", "e0m_on", "e0f_on", "mac_on"].every(k => api.DEFAULTS[k] === true)
    && popAt(simulateDefaults(api, "CHN"), 2100) === popAt(simulate(api, "CHN", { ...ALL_TRAJ, mac_on: true }), 2100));
}

// Китай: траектории TFR, e0, MAC из данных ООН и наше собственное расхождение с ООН (миграция, формулы траекторий): допуски грубые
function testAgainstUN(api, t) {
  console.log("Китай против ООН");
  const res = simulate(api, "CHN_EMBEDDED", { ...ALL_TRAJ, mac_on: true }), un = api.COUNTRIES.CHN_EMBEDDED.population;
  for (const [year, tol] of [[2030, 0.005], [2050, 0.02], [2100, 0.02]]) {
    const dev = popAt(res, year) / un[year - 2025] - 1;
    t.check(`Китай, все траектории: население ${year} в пределах ${tol * 100} % от ООН`, Math.abs(dev) < tol, (dev * 100).toFixed(2) + " %");
  }
}

function testReference(api, t) {
  console.log("Эталонные результаты");
  for (const r of REFERENCE) {
    if (!api.COUNTRIES[r.iso]) { t.skip(r.name + " (страны нет в данных)"); continue; }
    const res = simulate(api, r.iso, r.over, r.options);
    const a = popAt(res, 2050) / 1e6, b = popAt(res, 2100) / 1e6;
    t.check(r.name, near(a, r.y2050, TOLERANCE_MLN) && near(b, r.y2100, TOLERANCE_MLN),
      `${a.toFixed(2)} / ${b.toFixed(2)} вместо ${r.y2050} / ${r.y2100}`);
  }
}

function runModelTests(api, t) {
  testData(api, t);
  testBalance(api, t);
  testMortality(api, t);
  testFertility(api, t);
  testMigration(api, t);
  testHandCalc(api, t);
  testTrajectories(api, t);
  testAgainstUN(api, t);
  testReference(api, t);
}

/* ===== Часть 2. Страница ===== */
function loadPlaywright() {
  try { return require("playwright"); } catch (e) { /* не в проекте: ищем в глобальном npm */ }
  try {
    const root = spawnSync("npm", ["root", "-g"], { encoding: "utf8" }).stdout.trim();
    return createRequire(path.join(root, "x.js"))("playwright");
  } catch (e) { return null; }
}

// Открывает страницу в чистом контексте. json: текст файла стран или null (файла нет: ответ 404).
// base: подкаталог, из которого «сервер» отдаёт проект (как в среде разработки: localhost:63342/проект/...)
async function openPage(browser, html, json, viewport = { width: 1100, height: 800 }, base = "") {
  const context = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
  await context.route(SITE + "/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === base + "/" + HTML_FILE) return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    if (pathname === base + JSON_PATH && json !== null) return route.fulfill({ status: 200, contentType: "application/json", body: json });
    return route.fulfill({ status: 404, body: "not found" });
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && !m.text().includes("Failed to load resource")) errors.push(m.text()); });
  await page.goto(SITE + base + "/" + HTML_FILE);
  await page.waitForSelector("#cards .card");
  return { context, page, errors };
}

const toNumber = text => parseFloat(text.replace(/[^\d,.-]/g, "").replace(",", "."));
const optionTexts = page => page.$$eval("#country option", o => o.map(x => x.textContent));
const cardMln = async (page, i) => toNumber(await page.locator("#cards .card .v").nth(i).textContent());

async function testLoading(browser, html, fileText, api, t) {
  console.log("Страница: загрузка стран");
  const toast = page => page.locator("#toast").textContent();

  // 1. файла нет
  let s = await openPage(browser, html, null);
  t.check("нет файла: только Китай", (await optionTexts(s.page)).join() === "China");
  t.check("нет файла: сообщение об ошибке", (await toast(s.page)).includes("Не удалось загрузить"));
  t.check("нет файла: нет ошибок в консоли", s.errors.length === 0, s.errors.join("; "));
  t.check("нет файла: таблица 16 строк (старт и 15 периодов)", (await s.page.locator("#table tbody tr").count()) === 16);
  await s.context.close();

  if (fileText === null) { t.skip("файла " + JSON_FILE + " нет, проверки с файлом пропущены"); return; }
  // страница в подкаталоге: путь к json считается от каталога страницы, а не от корня сайта
  s = await openPage(browser, html, fileText, undefined, "/project");
  t.check("страница в подкаталоге: страны из json загружены", (await optionTexts(s.page)).length === Object.keys(JSON.parse(fileText).countries).length);
  await s.context.close();
  const file = JSON.parse(fileText), isos = Object.keys(file.countries), broken = { name: "Broken", tfr_2025: 1 };
  const withBroken = JSON.stringify({ countries: { ...file.countries, XXX: broken } });

  // 2. файл без Китая (или с Китаем, если он есть) и одна неполная страна
  s = await openPage(browser, html, withBroken);
  const names = await optionTexts(s.page);
  const expectCount = new Set(["CHN", ...isos]).size;
  t.check("файл: все полные страны и Китай в списке", names.length === expectCount, names.join(", "));
  t.check("файл: неполная страна пропущена", !names.includes("Broken"));
  t.check("файл: сообщение о числе стран", (await toast(s.page)).includes("Загружено стран: " + expectCount));
  t.check("файл: нет ошибок в консоли", s.errors.length === 0, s.errors.join("; "));
  await s.context.close();

  // 3. файл с Китаем: встроенный заменяется
  const chn = JSON.parse(JSON.stringify(api.COUNTRIES.CHN));
  chn.name = "China (file)"; chn.tfr_2025 = 1.11;
  s = await openPage(browser, html, JSON.stringify({ countries: { CHN: chn } }));
  t.check("Китай из файла заменил встроенного", (await optionTexts(s.page)).join() === "China (file)");
  t.check("значения Китая из файла", (await s.page.inputValue("#tfr")) === "1.11");
  await s.context.close();
}

async function testInteraction(browser, html, fileText, api, t) {
  console.log("Страница: поля, страны, хранение");
  const s = await openPage(browser, html, fileText), page = s.page;
  await page.evaluate(() => { document.querySelector("details").open = true; });   // «Дополнительные параметры» закрыты
  await page.selectOption("#country", "CHN");
  const mdl = simulateDefaults(api, "CHN");
  t.check("начальные карточки Китая = модель с умолчаниями", near(await cardMln(page, 1), popAt(mdl, 2100) / 1e6, 0.01));
  t.check("по умолчанию все четыре флажка траекторий включены",
    (await Promise.all(["tfr", "e0m", "e0f", "mac"].map(k => page.isChecked("#" + k + "_on")))).every(Boolean));
  for (const key of ["tfr", "e0m", "e0f", "mac"]) await page.uncheck("#" + key + "_on");   // дальше проверки при постоянных параметрах

  await page.fill("#tfr", "1.3");
  t.check("TFR 1,3 пересчитывает карточку", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3 }), 2100) / 1e6, 0.01));

  for (const key of ["tfr", "e0m", "e0f", "mac"]) {
    await page.check("#" + key + "_on");
    t.check("флажок траектории " + key + " снимает затемнение, снятие возвращает", !(await page.locator("#tr_" + key).getAttribute("class")).includes("off"));
    await page.uncheck("#" + key + "_on");
    t.check("траектория " + key + " выключена — затемнена", (await page.locator("#tr_" + key).getAttribute("class")).includes("off"));
  }

  await page.fill("#mac_end", "32");
  await page.fill("#mac_c", "5");
  await page.check("#mac_on");
  t.check("траектория MAC пересчитывает карточку", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3, mac_on: true, mac_end: 32, mac_c: 5 }), 2100) / 1e6, 0.01));
  await page.uncheck("#mac_on");
  await page.fill("#mac_end", String(api.DEFAULTS.mac_end));
  await page.fill("#mac_c", String(api.DEFAULTS.mac_c));

  await page.selectOption("#mprofile", "none");
  t.check("профиль «без профиля» меняет результат", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3, mprofile: "none" }), 2100) / 1e6, 0.01));

  // единицы таблицы
  const popCell = () => page.locator("#table tbody tr.start td").nth(4).textContent();
  t.check("по умолчанию таблица в млн", (await popCell()).includes(","));
  await page.uncheck("#mln");
  t.check("полные числа без десятичной запятой", !(await popCell()).includes(","));
  await page.check("#mln");

  // справка по терминам: открывается кнопкой «i» и закрывается Esc
  const helpOpen = () => page.isVisible("#help");
  t.check("справка по умолчанию скрыта, кнопка «i» открывает её", !(await helpOpen()) && (await page.click("#helpBtn"), await helpOpen()));
  await page.keyboard.press("Escape");
  t.check("Esc закрывает справку", !(await helpOpen()));

  // хранение настроек: после перезагрузки поля остаются, у другой страны свои значения
  await page.reload(); await page.waitForSelector("#cards .card");
  t.check("настройки сохранены после перезагрузки", (await page.inputValue("#tfr")) === "1.3" && (await page.inputValue("#mprofile")) === "none");
  const stored = () => page.evaluate(() => ({ keys: Object.keys(localStorage), value: JSON.parse(localStorage.getItem("popModel") || "null") }));
  const st = await stored();
  t.check("хранилище: один ключ popModel; в нём страна, единицы и отличия Китая от умолчаний (TFR, профиль, выключенные флажки)",
    st.keys.length === 1 && st.keys[0] === "popModel" && st.value.country === "CHN" && st.value.mln === true
    && st.value.params.CHN.tfr === 1.3 && st.value.params.CHN.mprofile === "none" && st.value.params.CHN.tfr_on === false && st.value.params.CHN.srb === undefined, JSON.stringify(st));
  const others = (await page.$$eval("#country option", o => o.map(x => x.value))).filter(x => x !== "CHN");
  if (others.length) {
    const other = others[0];
    await page.selectOption("#country", other);
    t.check(other + ": настройки Китая не перенеслись", (await page.inputValue("#tfr")) !== "1.3");
    t.check(other + ": по умолчанию профиль " + (api.COUNTRIES[other]?.migration_profile ?? "типовой"), (await page.inputValue("#mprofile")) !== "none");
    const c = JSON.parse(fileText).countries[other];
    t.check(other + ": TFR по умолчанию из файла", near(parseFloat(await page.inputValue("#tfr")), c.tfr_2025, 1e-9));
    t.check(other + ": затухания c из файла", near(parseFloat(await page.inputValue("#tfr_c")), c.tfr_c ?? 0, 1e-9)
      && near(parseFloat(await page.inputValue("#e0m_c")), c.e0m_c ?? 0, 1e-9) && near(parseFloat(await page.inputValue("#e0f_c")), c.e0f_c ?? 0, 1e-9));
    t.check(other + ": заголовок со страной", (await page.locator("#title").textContent()).includes(c.name));
    await page.reload(); await page.waitForSelector("#cards .card");
    t.check(other + ": выбранная страна запоминается после перезагрузки", (await page.inputValue("#country")) === other);
    await page.selectOption("#country", "CHN");
    t.check("Китай: прежние настройки вернулись", (await page.inputValue("#tfr")) === "1.3");
  }
  const st2 = await stored();
  t.check("хранилище: у другой страны без изменений своей записи нет, запись Китая цела, выбранная страна запомнена",
    others.length === 0 || (st2.value.params.CHN.tfr === 1.3 && st2.value.params[others[0]] === undefined && st2.value.country === "CHN"), JSON.stringify(st2));
  await page.click("#reset");
  t.check("хранилище: после «Сбросить» записи страны нет, ключ остался один", await page.evaluate(() => Object.keys(localStorage).length === 1 && JSON.parse(localStorage.popModel).params.CHN === undefined));
  t.check("«Сбросить» возвращает умолчания", near(parseFloat(await page.inputValue("#tfr")), api.COUNTRIES.CHN.tfr_2025, 0.001) && (await page.inputValue("#mprofile")) === "typical_2015");

  // копирование JSON
  await page.fill("#tfr", "1.2");
  await page.click("#copy");
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  t.check("JSON: страна и параметры", copied.country.iso3 === "CHN" && copied.params.tfr === 1.2);
  const docVersion = fs.readFileSync(path.join(PROJECT_DIR, "population_model.md"), "utf8").match(/Версия (\d+\.\d+)/)?.[1];
  t.check("JSON: версия модели совпадает с документацией", copied.model === "Population model v" + docVersion);
  t.check("JSON: итог модели в выгрузке совпадает с расчётом", near(copied.periods[14].population_end.total, popAt(simulateDefaults(api, "CHN", { tfr: 1.2 }), 2100), 1));
  t.check("кнопка копирования показывает отметку", (await page.locator("#copy").getAttribute("class")).includes("done"));
  t.check("страница без ошибок в консоли", s.errors.length === 0, s.errors.join("; "));
  await s.context.close();
}

async function testLayout(browser, html, fileText, t) {
  console.log("Страница: вёрстка на разной ширине");
  const s = await openPage(browser, html, fileText), page = s.page;
  for (const [width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    for (const mln of [true, false]) {
      await page.locator("#mln").setChecked(mln);
      const m = await page.evaluate(() => ({
        over: document.documentElement.scrollWidth - window.innerWidth,
        wrap: document.querySelector(".tablewrap").scrollWidth - document.querySelector(".tablewrap").clientWidth,
        cols: [...document.querySelectorAll("#table thead th")].filter(th => th.offsetParent !== null).length
      }));
      const tag = `${width}×${height}, ${mln ? "млн" : "полные числа"}`;
      t.check("нет горизонтальной прокрутки страницы: " + tag, m.over <= 0, "" + m.over);
      // помещается ли таблица с полными числами Китая (10 знаков, 13 столбцов) на широких экранах, зависит от шрифтов окружения: не проверяем
      if (mln || width <= 600) t.check("таблица помещается: " + tag, m.wrap <= 1, "" + m.wrap);
      if (width <= 600) t.check("узкий экран: столбцов " + (mln ? 5 : 3) + ": " + tag, m.cols === (mln ? 5 : 3), "" + m.cols);
      else if (width <= 820) t.check("820 px: столбцов 10: " + tag, m.cols === 10, "" + m.cols);
      else t.check("ширина > 820: все 13 столбцов: " + tag, m.cols === 13, "" + m.cols);
    }
  }
  await s.context.close();
}

async function runPageTests(api, t) {
  if (process.argv.includes("--no-page")) { t.skip("проверка страницы отключена ключом --no-page"); return; }
  const playwright = loadPlaywright();
  if (!playwright) { t.check("Playwright найден (npm install playwright), иначе страница не проверяется", false); return; }
  const html = fs.readFileSync(path.join(PROJECT_DIR, HTML_FILE), "utf8"), fileText = readCountriesFile();
  const browser = await playwright.chromium.launch();
  try {
    await testLoading(browser, html, fileText, api, t);
    if (fileText === null) t.skip("файла " + JSON_FILE + " нет: проверки взаимодействия и вёрстки по нему пропущены");
    else {
      await testInteraction(browser, html, fileText, api, t);
      await testLayout(browser, html, fileText, t);
    }
  } finally {
    await browser.close();
  }
}

/* ===== Часть 3. Скрипт сборки данных (tools/build_data.js) ===== */
const BUILD_SCRIPT = path.join("tools", "build_data.js");

// Функции скрипта берутся из его текста (без запуска main), как код модели из страницы
function loadBuildTools() {
  const src = fs.readFileSync(path.join(PROJECT_DIR, BUILD_SCRIPT), "utf8").replace(/^import .*$/gm, "").replace(/\nmain\(\);\s*$/, "\n");
  return vm.runInContext(src + "\n;({ fitC, truncShares, solveMu, fitSigma, pathShare, apply, newCountry, fillFromSeries, dropDuplicates, describeDuplicates })", vm.createContext({ console, fs: {}, path: {} }));
}

// Проверки на данных с известным ответом: ряд строится из заданных параметров, скрипт должен их восстановить
function testBuildMath(api, t) {
  console.log("Сборка данных: подбор c и σ");
  const b = loadBuildTools();
  t.check("скрипт и страница одинаково считают долю пути", [[0.1, 1.45], [0.5, -2], [0.9, 8.2], [0.3, 0]].every(([x, c]) => near(b.pathShare(x, c), api.pathShare(x, c), 1e-12)));
  const years = Array.from({ length: 76 }, (_, i) => 2025 + i);
  const series = (v0, v1, c) => Object.fromEntries(years.map(y => [y, v0 + (v1 - v0) * api.pathShare((y - 2025) / 75, c)]));
  for (const [kind, v0, v1] of [["tfr", 1.0, 1.5], ["e0", 70, 80], ["mac", 28, 31]]) {
    const found = [-2, 0, 0.5, 1.45, 3, 8.2].map(c => b.fitC(series(v0, v1, c), kind).c);
    t.check(`подбор c (${kind}): восстанавливает c = −2; 0; 0,5; 1,45; 3; 8,2`, [-2, 0, 0.5, 1.45, 3, 8.2].every((c, i) => near(found[i], c, 0.05)), found.join("; "));
  }
  const flat = b.fitC(series(1.0, 1.05, 3), "tfr"), noEnd = b.fitC({ 2025: 1.2 }, "tfr");
  t.check("малое изменение ряда — c = 0 (прямая); нет значения 2100 — подбора нет", flat.c === 0 && noEnd === null);

  const shares = b.truncShares(30, 5);
  t.check("доли групп матерей: 7 групп, сумма 1, пик в 25–29 или 30–34", shares.length === 7 && near(sum(shares), 1, 1e-12) && [2, 3].includes(shares.indexOf(Math.max(...shares))));
  t.check("центр μ подобран: среднее по серединам групп равно MAC", [22, 27, 29.15, 33, 38].every(mac => near(sum(b.truncShares(b.solveMu(5, mac), 5).map((q, k) => q * (17.5 + 5 * k))), mac, 1e-9)));
  t.check("скрипт и страница одинаково считают рождаемость", (() => {
    const page = api.asfrWeights({ tfr: 5, mac: 30.5, sd: 5.4 }), script = b.truncShares(b.solveMu(5.4, 30.5), 5.4);
    return page.every((x, k) => near(x, script[k], 1e-9));
  })());
  const recovered = [3, 5, 5.4, 8].map(s => b.fitSigma(b.truncShares(b.solveMu(s, 29), s), 29));
  t.check("подбор σ: восстанавливает σ = 3; 5; 5,4; 8 с нулевым расхождением", [3, 5, 5.4, 8].every((s, i) => near(recovered[i].sigma, s, 0.01) && recovered[i].di < 0.01));

  // контрольное значение исследования: Франция, 2025 (ASFR ООН по группам 15–19 … 45–49, MAC 31,789)
  const fra = [3.155, 30.406, 87.992, 115.048, 69.008, 19.213, 1.47], total = sum(fra), f = b.fitSigma(fra.map(v => v / total), 31.789);
  t.check("Франция 2025: σ 5,419, μ 31,779, расхождение 0,73 % (значения исследования)", near(f.sigma, 5.419, 0.005) && near(f.mu, 31.779, 0.005) && near(f.di, 0.73, 0.02),
    `σ ${f.sigma.toFixed(3)}, μ ${f.mu.toFixed(3)}, DI ${f.di.toFixed(2)}`);
}

// Из годовых рядов в поля страны: концы, затухания, MAC и среднее по годам σ
function testBuildFill(api, t) {
  console.log("Сборка данных: поля страны из рядов");
  const b = loadBuildTools(), c = b.newCountry("X"), years = Array.from({ length: 76 }, (_, i) => 2025 + i);
  const line = (v0, v1, cc) => Object.fromEntries(years.map(y => [y, v0 + (v1 - v0) * api.pathShare((y - 2025) / 75, cc)]));
  const s = { tfr: line(1.2, 1.7, 2), e0m: line(75, 85, 0.5), e0f: line(80, 90, 1), mac: line(29, 31.5, 6), asfr: {} };
  for (let y = 2025; y <= 2100; y += 5) {     // σ: 4 в 2025 году и 6 в остальные 15 лет, среднее 5,875
    const sigma = y === 2025 ? 4 : 6, q = b.truncShares(b.solveMu(sigma, s.mac[y]), sigma);
    s.asfr[y] = Object.fromEntries(q.map((v, k) => [15 + 5 * k, v * 100]));
  }
  b.fillFromSeries(c, s);
  t.check("TFR: значения 2025 и 2100 и затухание", c.tfr_2025 === 1.2 && c.tfr_2100 === 1.7 && near(c.tfr_c, 2, 0.05));
  t.check("e0: значения 2100 мужчин и женщин и затухания", c.e0m_2100 === 85 && c.e0f_2100 === 90 && near(c.e0m_c, 0.5, 0.05) && near(c.e0f_c, 1, 0.05));
  t.check("MAC: значения 2025 и 2100 и затухание", c.mac === 29 && c.mac_2100 === 31.5 && near(c.mac_c, 6, 0.05));
  t.check("SD — среднее σ по годам с шагом 5", near(c.sd, 5.875, 0.02), "" + c.sd);
}

function testBuildApply(t) {
  console.log("Сборка данных: раскладка значений");
  const b = loadBuildTools(), c = b.newCountry("X");
  const row = (id, sex, year, age, value) => ({ id, sex, year, age, value });
  for (const [id, age, v] of [[46, 0, 11], [46, 95, 22], [46, 100, 33], [79, 0, 1], [79, 1, 2], [79, 5, 3], [79, 100, 4], [81, 0, 5], [81, 100, 6]]) b.apply(c, row(id, id === 46 ? "male" : "female", 2025, age, v));
  t.check("пирамида: возраст 0 → группа 0, 95 → 19, 100 → 20", c.pyramid.male[0] === 11 && c.pyramid.male[19] === 22 && c.pyramid.male[20] === 33);
  t.check("m и q: возрасты 0, 1, 5 … 100 → группы 0, 1, 2 … 21", c.mortality.female.m[0] === 1 && c.mortality.female.m[1] === 2 && c.mortality.female.m[2] === 3 && c.mortality.female.m[21] === 4 && c.mortality.female.q[0] === 5 && c.mortality.female.q[21] === 6);
  b.apply(c, row(79, "female", 2025, 3, 99)); b.apply(c, row(46, "male", 2030, 10, 99)); b.apply(c, row(46, "both", 2025, 10, 99));
  t.check("лишнее не записывается: возраст 3 в таблицах m, не 2025 год в пирамиде, пол «оба» в пирамиде", c.mortality.female.m.indexOf(99) === -1 && c.pyramid.male[2] === null);
  b.apply(c, row(58, "both", 2025, 0, 1.068)); b.apply(c, row(66, "both", 2025, 0, 1.376291)); b.apply(c, row(49, "both", 2030, 0, 1234.4)); b.apply(c, row(49, "both", 2101, 0, 5));
  t.check("SRB «на 1 девочку» → «на 100» с 1 знаком, NMR 3 знака, население по годам 2025–2100", c.srb === 106.8 && c.nmr === 1.376 && c.population[5] === 1234 && c.population.filter(v => v !== null).length === 1);
}

// Повторы строк: первая остаётся, одинаковые считаются, разные считаются все, но запоминаются не более 20
function testBuildDuplicates(t) {
  const b = loadBuildTools(), keyCols = ["IndicatorId", "VariantId", "Iso3", "SexId", "Time", "AgeStart"];
  const row = (age, value, file, line) => ({ fields: Object.fromEntries(keyCols.map(k => [k, k === "AgeStart" ? String(age) : "1"]).concat([["Value", value]])), file, line });
  const rows = [row(0, "5", "a.csv", 2), row(1, "6", "a.csv", 3), row(0, "5", "b.csv", 2)];                       // один повтор без расхождения
  for (let age = 10; age < 35; age++) rows.push(row(age, "1", "a.csv", age), row(age, "2", "b.csv", age));        // 25 расхождений
  const d = b.dropDuplicates(rows);
  t.check("повторы: остаётся первая строка, 3 уникальных ключа + 25; одинаковых 1, разных 25", d.rows.length === 27 && d.same === 1 && d.differ === 25 && d.rows.every(r => r.file === "a.csv"));
  t.check("повторы: запоминается 20 расхождений, у первого видны значения, файл и строка обеих записей", d.conflicts.length === 20 && d.conflicts[0].includes("1 (a.csv:10)") && d.conflicts[0].includes("2 (b.csv:10)"), d.conflicts[0]);
  const text = b.describeDuplicates(d);
  t.check("отчёт о повторах: итог, 20 строк, «и ещё 5»", text[0].includes("с теми же значениями 1, с разными 25") && text.filter(l => l.startsWith("  ") && l.includes("a.csv:")).length === 20 && text.at(-1).includes("и ещё 5"), text.at(-1));
  t.check("повторы без расхождений: предупреждения нет", b.describeDuplicates(b.dropDuplicates(rows.slice(0, 3))).length === 1);
}

// Скрипт целиком: небольшие выгрузки в каталоге, проверяется результат и indicators_all.csv
function testBuildEndToEnd(t) {
  console.log("Сборка данных: запуск скрипта");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "build-data-"));
  const head = '"IndicatorId","Location","Iso3","Time","VariantId","SexId","AgeStart","Value","Note"';
  const line = (id, year, variant, sex, age, value, iso = "TST") => `"${id}","Test land","${iso}","${year}","${variant}","${sex}","${age}","${value}","x"`;
  const write = (name, rows) => fs.writeFileSync(path.join(dir, name), "﻿" + [head, ...rows].join("\r\n") + "\r\n");
  write("Array params.csv", [line(46, 2025, 4, 1, 100, 33), line(46, 2025, 4, 1, 0, 11), line(46, 2025, 5, 1, 5, 55)]);
  write("Single Params.csv", [line(58, 2025, 4, 3, 0, 1.068), line(46, 2025, 4, 1, 0, 12), line(19, 2025, 4, 3, 0, 1.2), line(19, 2100, 4, 3, 0, 1.6), line(19, 2060, 4, 3, 0, 1.4)]);
  write("ASFR.csv", [line(58, 2025, 4, 3, 0, 1.068)]);   // повтор с тем же значением: только считается
  const out = spawnSync(process.execPath, [path.resolve(PROJECT_DIR, BUILD_SCRIPT)], { cwd: dir, encoding: "utf8" });
  t.check("скрипт сборки завершился без ошибок", out.status === 0, out.stderr);
  const csv = fs.readFileSync(path.join(dir, "indicators_all.csv"), "utf8"), rows = csv.replace(/^﻿/, "").split("\r\n").filter(Boolean);
  t.check("indicators_all.csv: BOM, CRLF, поля и порядок колонок как в выгрузке, без Location и Note", csv.startsWith("﻿") && rows[0] === "IndicatorId,Iso3,Time,VariantId,SexId,AgeStart,Value");
  t.check("indicators_all.csv: без кавычек, повтор убран (оставлено первое значение), другой вариант сохранён, порядок по показателю",
    rows.length === 1 + 7 && rows.includes("46,TST,2025,4,1,0,11") && !rows.includes("46,TST,2025,4,1,0,12") && rows.includes("46,TST,2025,5,1,5,55")
    && rows.slice(1).map(r => +r.match(/\d+/)[0]).every((v, i, a) => i === 0 || v >= a[i - 1]), rows.join(" | "));
  t.check("отчёт о повторах: 1 с тем же значением, 1 с разным, место обеих записей (файл:строка)",
    out.stdout.includes("с теми же значениями 1, с разными 1") && out.stdout.includes("Array params.csv:3") && out.stdout.includes("Single Params.csv:3"), out.stdout);
  const data = JSON.parse(fs.readFileSync(path.join(dir, "countries_data.json"), "utf8")).countries.TST;
  t.check("JSON: пирамида, SRB и TFR взяты из варианта Median; другой вариант не попал", data.pyramid.male[20] === 33 && data.pyramid.male[1] === null && data.srb === 106.8 && data.tfr_2025 === 1.2 && data.tfr_2100 === 1.6);
  fs.rmSync(dir, { recursive: true, force: true });
}

function runBuildTests(api, t) {
  if (!fs.existsSync(path.join(PROJECT_DIR, BUILD_SCRIPT))) { t.skip("скрипта " + BUILD_SCRIPT + " нет: проверки сборки данных пропущены"); return; }
  testBuildMath(api, t);
  testBuildApply(t);
  testBuildDuplicates(t);
  testBuildFill(api, t);
  testBuildEndToEnd(t);
}

async function main() {
  const t = newReport(), api = loadModel(), fileText = readCountriesFile();
  api.COUNTRIES.CHN_EMBEDDED = JSON.parse(JSON.stringify(api.COUNTRIES.CHN));   // встроенный Китай для эталонов: файл может его заменить
  if (fileText !== null) {
    for (const [iso, c] of Object.entries(JSON.parse(fileText).countries)) {
      if (api.isComplete(c)) api.COUNTRIES[iso] = c; else incompleteInFile.push(iso);
    }
  } else t.skip("файла " + JSON_FILE + " нет: тесты модели идут только по встроенному Китаю");
  runModelTests(api, t);
  runBuildTests(api, t);
  await runPageTests(api, t);
  console.log(`\nПроверок: ${t.ok + t.fail}, успешно: ${t.ok}, ошибок: ${t.fail}, пропусков: ${t.skipped}`);
  if (t.fail) process.exitCode = 1;
}

main();

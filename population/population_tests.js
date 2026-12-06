import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

/*
 * Тесты модели населения. Запуск из каталога проекта:  node population_tests.js
 *   1. Модель: код берётся из <script> в population_model.html и выполняется в Node (страница не нужна).
 *   2. Страница: открывается в Chromium через Playwright, без своего сервера (запросы перехватываются).
 *      Если Playwright не установлен (npm install playwright), выполняется только часть 1.
 * Если поведение модели изменено намеренно, обновите REFERENCE ниже; других мест править не нужно.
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
const RUS_TRAJ = { ...ALL_TRAJ, tfr_c: 2.14, e0m_c: 0.58, e0f_c: 0.24 };   // затухания по рядам ООН
const REFERENCE = [
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), базовый", over: {}, y2050: 1178.97, y2100: 414.44 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), TFR 1,3", over: { tfr: 1.3 }, y2050: 1231.42, y2100: 558.53 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), TFR 2,1", over: { tfr: 2.1 }, y2050: 1383.91, y2100: 1161.20 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), e0 80,2 / 85,9", over: { e0m: 80.2, e0f: 85.9 }, y2050: 1260.66, y2100: 472.18 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), TFR 1,3 и e0 +5", over: { tfr: 1.3, e0m: 80.65, e0f: 86.25 }, y2050: 1320.43, y2100: 626.17 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), траектория TFR", over: { tfr_on: true }, y2050: 1194.68, y2100: 487.26 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), траектории e0", over: { e0m_on: true, e0f_on: true }, y2050: 1239.23, y2100: 546.53 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории", over: ALL_TRAJ, y2050: 1255.00, y2100: 621.55 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), MAC 27", over: { mac: 27 }, y2050: 1172.32, y2100: 393.43 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), MAC 31", over: { mac: 31 }, y2050: 1183.69, y2100: 430.46 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), SRB 105", over: { srb: 105 }, y2050: 1179.03, y2100: 418.37 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), NMR 0", over: { nmr: 0 }, y2050: 1185.21, y2100: 425.60 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), NMR −1", over: { nmr: -1 }, y2050: 1152.51, y2100: 368.82 },
  { iso: "RUS", name: "Россия, траектории, NMR 2,3, типовой профиль", over: { ...RUS_TRAJ, nmr: 2.3 }, y2050: 134.24, y2100: 110.57 },
  { iso: "RUS", name: "Россия, траектории, NMR 2,3, без профиля", over: { ...RUS_TRAJ, nmr: 2.3, mprofile: "none" }, y2050: 133.62, y2100: 103.35 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории, без ограничения k (k_full_age 100)", over: ALL_TRAJ, options: { k_full_age: 100 }, y2050: 1255.20, y2100: 633.14 },
  { iso: "RUS", name: "Россия, траектории, NMR 2,3, типовой профиль, без ограничения k", over: { ...RUS_TRAJ, nmr: 2.3 }, options: { k_full_age: 100 }, y2050: 134.38, y2100: 111.39 },
  { iso: "RUS", name: "Россия, траектории, NMR 2", over: { ...RUS_TRAJ, nmr: 2 }, y2050: 133.14, y2100: 107.12 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), SD 5,45", over: { sd: 5.45 }, y2050: 1178.85, y2100: 414.94 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), траектория MAC 29,28 → 31,22 (c 8,2), SD 5,45", over: { mac_on: true, mac_end: 31.22, mac_c: 8.2, sd: 5.45 }, y2050: 1182.31, y2100: 430.20 },
  { iso: "CHN_EMBEDDED", name: "Китай (встроенный), все траектории и MAC, SD 5,45", over: { ...ALL_TRAJ, mac_on: true, mac_end: 31.22, mac_c: 8.2, sd: 5.45 }, y2050: 1258.71, y2100: 640.48 }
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

// Один прогон: страна, значения по умолчанию плюс переопределения
function simulate(api, iso, over = {}, overrides) {
  api.setCountry(iso);
  return api.runModel(Object.assign({}, api.DEFAULTS, over), overrides);
}
// Выполняет fn с временно подменёнными options (после выхода значения возвращаются)
function withOptions(api, over, fn) {
  const saved = { ...api.options };
  Object.assign(api.options, over);
  try { return fn(); } finally { Object.assign(api.options, saved); }
}
const popAt = (res, year) => res.periods.find(p => p.year_end === year).population_end.total;

/* ===== Часть 1. Модель ===== */
function testData(api, t) {
  console.log("Данные");
  t.check("встроенный Китай полон", api.isComplete(api.COUNTRIES.CHN));
  for (const [iso, c] of Object.entries(api.COUNTRIES)) {
    const pyr = sum(c.pyramid.male) + sum(c.pyramid.female);
    t.check(iso + ": пирамида 2025 совпадает с населением ООН 2025", rel(pyr, c.population[0]) < 1e-4,
      `${pyr} против ${c.population[0]}`);
    t.check(iso + ": пирамиды в млрд-масштабе целых людей", c.pyramid.male.every(v => v >= 0));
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
      t.check("нет отрицательных групп: " + tag, !negative);
      t.check("15 периодов: " + tag, res.periods.length === 15);
    }
  }
}

function testMortality(api, t) {
  console.log("Смертность");
  const mort = api.COUNTRIES.CHN.mortality;
  const e0m = api.lifeTable(mort.male, 1).e0, e0f = api.lifeTable(mort.female, 1).e0;
  t.check("e0 Китая по таблице М 75,65", near(e0m, 75.65, 0.01), "" + e0m);
  t.check("e0 Китая по таблице Ж 81,25", near(e0f, 81.25, 0.01), "" + e0f);
  t.check("e0 по умолчанию даёт k = 1", api.mortalityFor(mort.male, e0m).k === 1);
  for (const target of [60, 70, 80.2, 85, 95]) {
    const m = api.mortalityFor(mort.male, target);
    t.check("калибровка e0 = " + target, near(m.e0, target, 1e-6), "" + m.e0);
    t.check("k " + (target > e0m ? "< 1" : "> 1") + " при e0 = " + target, target > e0m ? m.k < 1 : m.k > 1);
  }
  const res = simulate(api, "CHN", { e0m: 80.2, e0f: 85.9 });
  t.check("k для e0 80,2 / 85,9: 0,641 / 0,574", near(res.calibration.k_m, 0.641, 0.001) && near(res.calibration.k_f, 0.574, 0.001));

  // ограничение k: до 80 лет полностью, затем убывает до 0 к 100+ (на логарифмической шкале)
  const o = api.OPTION_DEFAULTS;
  t.check("константы: k_full_age 80, k_zero_age 100", o.k_full_age === 80 && o.k_zero_age === 100);
  t.check("k до 80 лет действует полностью", [0, 1, 10, 17].every(i => api.ageK(i, 0.3, o) === 0.3));
  t.check("k в 85, 90, 95 лет: 0,75; 0,5; 0,25 степени", [[18, 0.75], [19, 0.5], [20, 0.25]].every(([i, w]) => near(api.ageK(i, 0.3, o), Math.pow(0.3, w), 1e-12)));
  t.check("в группе 100+ k не действует", api.ageK(21, 0.3, o) === 1 && api.ageK(21, 3, o) === 1);
  const open = api.lifeTable(mort.male, 0.3);
  t.check("100+: дожитие как в WPP при k ≠ 1", near(open.S[20], Math.exp(-5 * mort.male.m[21]), 1e-12));
  const noLimit = withOptions(api, { k_full_age: 100 }, () => api.lifeTable(mort.male, 0.3));
  t.check("k_full_age 100 снимает ограничение (k на все возрасты)", noLimit.S[20] > open.S[20]);
  for (const [iso, c] of Object.entries(api.COUNTRIES)) {
    for (const [sex, key] of [["male", "e0m_2100"], ["female", "e0f_2100"]]) {
      if (!Number.isFinite(c[key])) continue;
      const m = api.mortalityFor(c.mortality[sex], c[key]);
      t.check(`e0 2100 достижима: ${iso} ${sex === "male" ? "М" : "Ж"} ${c[key]}`, near(m.e0, c[key], 1e-6), "" + m.e0);
    }
  }
}

function testMigration(api, t) {
  console.log("Миграция");
  const typical = api.migrationWeights("typical_2015"), block = (w, a, b) => sum(w.slice(a, b + 1));
  t.check("профиль: 21 группа, сумма 1", typical.length === 21 && near(sum(typical), 1, 1e-9));
  t.check("профиль 0–14 = 20,3 %", near(block(typical, 0, 2), 0.203, 1e-9));
  t.check("профиль 15–24 = 22,4 %", near(block(typical, 3, 4), 0.224, 1e-9));
  t.check("профиль 25–54 = 47,4 %", near(block(typical, 5, 10), 0.474, 1e-9));
  t.check("профиль 55–99 = 9,9 %", near(block(typical, 11, 20), 0.099, 1e-9));
  t.check("«без профиля» — null", api.migrationWeights("none") === null);
  t.check("неизвестное имя — профиль по умолчанию", api.migrationWeights("нет такого").join() === typical.join());

  // словарь в долях и в процентах с другими границами; группа 100+ получает возрасты 100–104
  api.MIGRATION_PROFILES.test = { label: "t", ages: { 17: 13.6, 34: 63.8, 64: 20.6, 104: 1.9 } };
  const w = api.migrationWeights("test");
  t.check("словарь в процентах: сумма 1", near(sum(w), 1, 1e-9));
  t.check("словарь: возраст 0–14 получает 15 из 18 лет первого диапазона", near(sum(w.slice(0, 3)), 13.6 / 99.9 * 15 / 18, 1e-9));
  t.check("словарь: группа 100+ = 5 из 40 лет диапазона 65–104", near(w[20], 1.9 / 99.9 * 5 / 40, 1e-9));
  delete api.MIGRATION_PROFILES.test;

  for (const iso of Object.keys(api.COUNTRIES)) {
    const zero = simulate(api, iso, { nmr: 0 });
    t.check(iso + ": NMR 0 — миграции нет", zero.periods.every(p => Math.abs(p.net_migration) < 1e-3));
    const inflow = simulate(api, iso, { nmr: 2 }), first = inflow.periods[0];
    const expected = (Math.pow(1.002, 5) - 1) * first.population_start;
    t.check(iso + ": приток за первый период ≈ ((1+NMR)^5 − 1) × население", rel(first.net_migration, expected) < 0.15,
      `${first.net_migration} против ${expected}`);
    const out = simulate(api, iso, { nmr: -3 });
    t.check(iso + ": отток отрицателен", out.periods.every(p => p.net_migration < 0));
    t.check(iso + ": мигранты по профилю увеличивают население сильнее, чем при «без профиля»",
      popAt(simulate(api, iso, { nmr: 2 }), 2100) > popAt(simulate(api, iso, { nmr: 2, mprofile: "none" }), 2100));
  }
}

function testTrajectories(api, t) {
  console.log("Траектории");
  const over = { tfr_on: true, tfr: 1.0, tfr_end: 2.0, tfr_c: 1.5 };
  const res = simulate(api, "CHN", over);
  res.periods.forEach((p, i) => {
    const x = (2025 + 5 * i + 2.5 - 2025) / 75;
    const want = 1.0 + (2.0 - 1.0) * (1 - Math.exp(-1.5 * x)) / (1 - Math.exp(-1.5));
    t.check("TFR периода " + p.label, near(p.drivers.tfr, want, 1e-12), `${p.drivers.tfr} против ${want}`);
  });
  const line = simulate(api, "CHN", { tfr_on: true, tfr: 1.0, tfr_end: 2.0, tfr_c: 0 });
  t.check("c = 0 — прямая", line.periods.every((p, i) => near(p.drivers.tfr, 1 + (5 * i + 2.5) / 75, 1e-12)));
  const off = simulate(api, "CHN", { tfr: 1.2, tfr_end: 2.0 });
  t.check("флажок выключен — значение постоянно", off.periods.every(p => p.drivers.tfr === 1.2));
  t.check("pathShare(1, c) = 1", near(api.pathShare(1, 1.45), 1, 1e-12) && near(api.pathShare(1, 0), 1, 1e-12));

  const macRun = simulate(api, "CHN", { mac_on: true, mac: 29, mac_end: 31, mac_c: 8.2 });
  t.check("MAC периода идёт по траектории", macRun.periods.every((p, i) => near(p.drivers.mac, 29 + 2 * api.pathShare((5 * i + 2.5) / 75, 8.2), 1e-12)));
  t.check("MAC: флажок выключен — значение постоянно", simulate(api, "CHN", { mac: 29, mac_end: 31 }).periods.every(p => p.drivers.mac === 29));
  t.check("MAC: рост возраста матери в Китае увеличивает население 2100", popAt(macRun, 2100) > popAt(simulate(api, "CHN", { mac: 29 }), 2100));
  for (const iso of Object.keys(api.COUNTRIES)) {
    api.setCountry(iso);
    const d = api.DEFAULTS, c = api.COUNTRIES[iso];
    t.check(iso + ": траектория MAC по умолчанию: конец = mac_2100 или MAC, c = mac_c или 0", d.mac_end === (c.mac_2100 ?? c.mac) && d.mac_c === (c.mac_c ?? 0) && d.mac_on === false);
    t.check(iso + ": траектория MAC выключена — расчёт как с постоянным MAC", popAt(simulate(api, iso, {}), 2100) === popAt(simulate(api, iso, { mac_end: d.mac + 3, mac_c: 5 }), 2100));
  }
}

function testFertility(api, t) {
  console.log("Рождаемость");
  api.setCountry("CHN");
  const sd = 5, mid = k => 17.5 + 5 * k;
  const asfr = api.asfrWeights({ tfr: 1.7, mac: 29.15, sd });
  t.check("ASFR: 7 групп, сумма × 5 = TFR", asfr.length === 7 && near(sum(asfr) * 5, 1.7, 1e-9));
  t.check("ASFR: пик в группе 25–29 или 30–34", [2, 3].includes(asfr.indexOf(Math.max(...asfr))));
  for (const mac of [22, 27, 29.15, 33, 38]) {
    for (const s of [3, 5, 5.7, 9]) {
      const w = api.asfrWeights({ tfr: 2, mac, sd: s });
      t.check(`ASFR: средний возраст по серединам групп = MAC (MAC ${mac}, SD ${s})`, near(sum(w.map((x, k) => x * mid(k))) / sum(w), mac, 1e-6));
    }
  }
  const wide = api.asfrWeights({ tfr: 1.7, mac: 29.15, sd: 5.7 });
  t.check("ASFR: большая SD меняет форму, но не TFR", near(sum(wide) * 5, 1.7, 1e-9) && wide[0] > asfr[0]);
  const base = simulate(api, "CHN", {}), wideRun = simulate(api, "CHN", { sd: 5.7 }), open = simulate(api, "CHN", {}, { k_full_age: 90 });
  t.check("runModel: overrides попадают в результат, остальные константы по умолчанию", open.options.k_full_age === 90 && open.options.k_zero_age === 100 && base.options.k_full_age === 80);
  t.check("runModel: каждый расчёт начинается со значений по умолчанию", popAt(simulate(api, "CHN", {}), 2100) === popAt(base, 2100));
  t.check("runModel: другая SD меняет расчёт", popAt(wideRun, 2100) !== popAt(base, 2100));
  t.check("SD страны попадает в параметры; без sd в данных — DEFAULT_SD", base.params.sd === (api.COUNTRIES.CHN.sd ?? api.DEFAULT_SD));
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
  testTrajectories(api, t);
  testReference(api, t);
}

/* ===== Часть 2. Страница ===== */
function loadPlaywright() {
  try { return require("playwright"); } catch (e) { return null; }
}

// Открывает страницу в чистом контексте. json: текст файла стран или null (файла нет: ответ 404)
async function openPage(browser, html, json, viewport = { width: 1100, height: 800 }) {
  const context = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
  await context.route(SITE + "/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/" + HTML_FILE) return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    if (pathname === JSON_PATH && json !== null) return route.fulfill({ status: 200, contentType: "application/json", body: json });
    return route.fulfill({ status: 404, body: "not found" });
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && !m.text().includes("Failed to load resource")) errors.push(m.text()); });
  await page.goto(SITE + "/" + HTML_FILE);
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
  const mdl = simulate(api, "CHN", {});
  t.check("начальные карточки Китая = модель", near(await cardMln(page, 1), popAt(mdl, 2100) / 1e6, 0.01));

  await page.fill("#tfr", "1.3");
  t.check("TFR 1,3 пересчитывает карточку", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3 }), 2100) / 1e6, 0.01));

  await page.check("#tfr_on");
  t.check("флажок траектории снимает затемнение", !(await page.locator("#tr_tfr").getAttribute("class")).includes("off"));
  await page.uncheck("#tfr_on");

  await page.fill("#mac_end", "32");
  await page.fill("#mac_c", "5");
  await page.check("#mac_on");
  t.check("флажок MAC снимает затемнение", !(await page.locator("#tr_mac").getAttribute("class")).includes("off"));
  t.check("траектория MAC пересчитывает карточку", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3, mac_on: true, mac_end: 32, mac_c: 5 }), 2100) / 1e6, 0.01));
  await page.uncheck("#mac_on");
  await page.fill("#mac_end", String(api.DEFAULTS.mac_end));
  await page.fill("#mac_c", String(api.DEFAULTS.mac_c));

  await page.selectOption("#mprofile", "none");
  t.check("профиль «без профиля» меняет результат", near(await cardMln(page, 1), popAt(simulate(api, "CHN", { tfr: 1.3, mprofile: "none" }), 2100) / 1e6, 0.01));
  t.check("профили в списке совпадают с кодом", (await page.$$eval("#mprofile option", o => o.map(x => x.value))).join() === Object.keys(api.MIGRATION_PROFILES).join());

  // единицы таблицы
  const popCell = () => page.locator("#table tbody tr.start td").nth(4).textContent();
  t.check("по умолчанию таблица в млн", (await popCell()).includes(","));
  await page.uncheck("#mln");
  t.check("полные числа без десятичной запятой", !(await popCell()).includes(","));
  await page.check("#mln");

  // справка по терминам
  const helpOpen = () => page.isVisible("#help");
  t.check("справка по умолчанию скрыта", !(await helpOpen()));
  await page.click("#helpBtn");
  t.check("кнопка «i» открывает справку", (await helpOpen()) && (await page.getAttribute("#helpBtn", "aria-expanded")) === "true");
  await page.click("#helpBtn");
  t.check("повторное нажатие закрывает справку", !(await helpOpen()));
  await page.click("#helpBtn"); await page.keyboard.press("Escape");
  t.check("Esc закрывает справку", !(await helpOpen()));
  await page.click("#helpBtn"); await page.fill("#tfr", "1.3");
  t.check("справка не мешает работе полей", (await helpOpen()) && (await page.inputValue("#tfr")) === "1.3");
  await page.keyboard.press("Escape");

  // хранение настроек: после перезагрузки поля остаются, у другой страны свои значения
  await page.reload(); await page.waitForSelector("#cards .card");
  t.check("настройки сохранены после перезагрузки", (await page.inputValue("#tfr")) === "1.3" && (await page.inputValue("#mprofile")) === "none");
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
    await page.selectOption("#country", "CHN");
    t.check("Китай: прежние настройки вернулись", (await page.inputValue("#tfr")) === "1.3");
  }
  await page.click("#reset");
  t.check("«Сбросить» возвращает умолчания", near(parseFloat(await page.inputValue("#tfr")), api.COUNTRIES.CHN.tfr_2025, 0.001) && (await page.inputValue("#mprofile")) === "typical_2015");

  // копирование JSON
  await page.fill("#tfr", "1.2");
  await page.click("#copy");
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  t.check("JSON: страна и параметры", copied.country.iso3 === "CHN" && copied.params.tfr === 1.2);
  const docVersion = fs.readFileSync(path.join(PROJECT_DIR, "population_model.md"), "utf8").match(/Версия (\d+\.\d+)/)?.[1];
  t.check("JSON: версия модели совпадает с документацией", copied.model === "Population model v" + docVersion);
  t.check("JSON: константы и калибровка", copied.constants.k_full_age === 80 && copied.constants.k_zero_age === 100 && Number.isFinite(copied.calibration.k_m));
  t.check("JSON: 15 периодов и ряд ООН из 76 лет", copied.periods.length === 15 && copied.wpp_reference.population.length === 76);
  t.check("JSON: у каждого периода пирамида 21 × 2", copied.periods.every(p => p.pyramid_end.m.length === 21 && p.pyramid_end.f.length === 21));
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
  const playwright = loadPlaywright();
  if (!playwright) { t.skip("Playwright не установлен (npm install playwright): проверка страницы не выполнена"); return; }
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

async function main() {
  const t = newReport(), api = loadModel(), fileText = readCountriesFile();
  api.COUNTRIES.CHN_EMBEDDED = JSON.parse(JSON.stringify(api.COUNTRIES.CHN));   // встроенный Китай для эталонов: файл может его заменить
  if (fileText !== null) {
    for (const [iso, c] of Object.entries(JSON.parse(fileText).countries)) if (api.isComplete(c)) api.COUNTRIES[iso] = c;
  } else t.skip("файла " + JSON_FILE + " нет: тесты модели идут только по встроенному Китаю");
  runModelTests(api, t);
  await runPageTests(api, t);
  console.log(`\nПроверок: ${t.ok + t.fail}, успешно: ${t.ok}, ошибок: ${t.fail}, пропусков: ${t.skipped}`);
  if (t.fail) process.exitCode = 1;
}

main();

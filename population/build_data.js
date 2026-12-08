import fs from "node:fs";
import path from "node:path";

/* ===== Настройки ===== */
const DATA_DIR = ".";                         // каталог с выгрузками и результатом
const INPUT_FILES = ["Array params.csv", "Single Params.csv", "ASFR.csv"];
const OUTPUT_FILE = "countries_data.json";     // если файл уже есть, он обновляется, а не создаётся заново
const OUTPUT_DATA = "indicators_all.csv";      // все прочитанные значения, компактно, в формате выгрузки (для передачи исполнителям)
// Поля выгрузки, которые попадают в OUTPUT_DATA; названия и порядок колонок и значения остаются как в первом входном файле
const KEPT_FIELDS = ["IndicatorId", "VariantId", "Iso3", "SexId", "Time", "AgeStart", "Value"];
const DUP_LIMIT = 20;                          // сколько расхождений между повторами строк выводится в отчёте (счётчик общий)
const VARIANT_ID = 4;                          // 4 = Median
const BASE_YEAR = 2025, END_YEAR = 2100;
const SEX = { 1: "male", 2: "female", 3: "both" };
// Округление при записи (знаков после запятой): численность — целые люди, возрасты (e0, MAC) — 2 знака, остальные единичные значения — 3 знака
// (SRB считается «на 100 девочек», поэтому у него остаётся 1 знак). Таблицы смертности m и q не округляются
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;
// IndicatorId: 46 пирамида, 79 m, 81 q, 49 население, 19 TFR, 61 e0, 18 MAC, 58 SRB, 66 NMR, 17 ASFR по возрасту матери
// Затухание c (TFR, e0, MAC): перебор c от −C_LIMIT до C_LIMIT с шагом C_STEP по сумме квадратов отклонений формулы
// v0 + (v1 − v0)·g(x, c) от годового ряда ООН 2025–2100. small — если ряд меняется меньше, c = 0 (прямая);
// warn — наибольшая ошибка подгонки, выше которой в отчёте стоит «!»
const C_LIMIT = 15, C_STEP = 0.05;
const FIT = { tfr: { small: 0.1, warn: 0.05 }, e0: { small: 0.5, warn: 0.5 }, mac: { small: 0.5, warn: 0.3 } };
const SIGMA_RANGE = [1.5, 15], MU_RANGE = [5, 60];   // пределы поиска σ и центра μ усечённой нормали, лет
const GROUP_START = [15, 20, 25, 30, 35, 40, 45];     // группы матерей 15–19 … 45–49

/* Все поля страны. Единичные значения идут первыми; затухания c в Data Portal нет: по умолчанию 0 (линейное изменение), при необходимости правятся вручную */
function newCountry(name) {
    const nulls = n => Array(n).fill(null), years = END_YEAR - BASE_YEAR + 1;
    return {
        name,
        tfr_2025: null, tfr_2100: null, tfr_c: 0,
        e0m_2100: null, e0m_c: 0, e0f_2100: null, e0f_c: 0,
        mac: null, mac_2100: null, mac_c: 0, sd: null, srb: null, nmr: null, migration_profile: null,
        pyramid: { male: nulls(21), female: nulls(21) },
        mortality: { male: { m: nulls(22), q: nulls(22) }, female: { m: nulls(22), q: nulls(22) } },
        population: nulls(years)                   // оба пола, с BASE_YEAR по END_YEAR
    };
}

/* Разбор CSV: деление по запятым вне кавычек (в именах вроде "m(x,n)" есть запятые). Возвращает названия колонок и строки;
   у строки fields — значения полей KEPT_FIELDS в том виде, как они записаны в файле; file и line — откуда строка (номер строки в файле, заголовок — первая) */
function readCsv(file) {
    const text = fs.readFileSync(path.join(DATA_DIR, file), "utf8").replace(/^\uFEFF/, "");   // файлы с BOM
    const [head, ...lines] = text.split(/\r?\n/).map((text, i) => ({ text, line: i + 1 })).filter(l => l.text);
    const split = l => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/^"|"$/g, ""));
    const col = Object.fromEntries(split(head.text).map((h, i) => [h, i]));
    const rows = lines.map(l => ({ f: split(l.text), line: l.line })).map(({ f, line }) => ({
        id: +f[col.IndicatorId], variant: +f[col.VariantId], iso3: f[col.Iso3], name: f[col.Location],
        sex: SEX[f[col.SexId]], year: +f[col.Time], age: +f[col.AgeStart], value: parseFloat(f[col.Value]),
        fields: Object.fromEntries(KEPT_FIELDS.map(k => [k, f[col[k]]])), file, line
    }));
    return { head: Object.keys(col), rows };
}

/* Убирает повторы ключа (все поля KEPT_FIELDS, кроме Value): остаётся первая строка, одинаково для OUTPUT_DATA и OUTPUT_FILE.
   Повтор с тем же значением безвреден, его только считаем. Повтор с другим значением — расхождение источников, возможная ошибка:
   считаем все, а где они встретились (файл и строка обеих записей), запоминаем не более DUP_LIMIT */
function dropDuplicates(rows) {
    const keyCols = KEPT_FIELDS.filter(c => c !== "Value"), unique = new Map(), conflicts = [];
    let same = 0, differ = 0;
    for (const r of rows) {
        const key = keyCols.map(c => r.fields[c]).join("|"), first = unique.get(key);
        if (!first) unique.set(key, r);
        else if (first.fields.Value === r.fields.Value) same++;
        else {
            differ++;
            if (conflicts.length < DUP_LIMIT) conflicts.push(`${key}: ${first.fields.Value} (${first.file}:${first.line}) и ${r.fields.Value} (${r.file}:${r.line})`);
        }
    }
    return { rows: [...unique.values()], same, differ, conflicts };
}

/* Строки отчёта о повторах */
function describeDuplicates({ same, differ, conflicts }) {
    const lines = [`Повторы строк: с теми же значениями ${same}, с разными ${differ}`];
    if (differ) {
        lines.push("Предупреждение: разные значения одного ключа (ключ: значения в файле:строке; оставлено первое)", ...conflicts.map(c => "  " + c));
        if (differ > conflicts.length) lines.push(`  … и ещё ${differ - conflicts.length}`);
    }
    return lines;
}

/* Записывает OUTPUT_DATA: поля KEPT_FIELDS в порядке первого входного файла, строки как в выгрузке (CRLF, BOM; кавычки только у полей, где они нужны),
   по порядку показатель, вариант, страна, пол, год, возраст; rows — уже без повторов */
function writeIndicators(head, rows) {
    const cols = head.filter(h => KEPT_FIELDS.includes(h));
    const order = ["IndicatorId", "VariantId", "Iso3", "SexId", "Time", "AgeStart"].filter(c => cols.includes(c));
    const cmp = (a, b) => (isNaN(a) || isNaN(b)) ? String(a).localeCompare(b) : a - b;
    const list = rows.map(r => r.fields).sort((a, b) => { for (const c of order) { const d = cmp(a[c], b[c]); if (d) return d; } return 0; });
    const line = vals => vals.map(v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(",");
    const text = "\uFEFF" + [line(cols), ...list.map(f => line(cols.map(c => f[c])))].join("\r\n") + "\r\n";
    fs.writeFileSync(path.join(DATA_DIR, OUTPUT_DATA), text);
    console.log(`Записано: ${path.join(DATA_DIR, OUTPUT_DATA)} (${list.length} строк)`);
}

/* Кладёт одно значение на своё место */
function apply(c, r) {
    const { id, sex, year, age, value: v } = r, base = year === BASE_YEAR, step5 = age % 5 === 0;
    if (id === 46 && base && step5 && c.pyramid[sex]) c.pyramid[sex][Math.min(age / 5, 20)] = round(v, 0);
    else if ((id === 79 || id === 81) && base && (age < 2 || step5) && c.mortality[sex])
        c.mortality[sex][id === 79 ? "m" : "q"][age < 2 ? age : age / 5 + 1] = v;
    else if (id === 49 && sex === "both" && year >= BASE_YEAR && year <= END_YEAR) c.population[year - BASE_YEAR] = round(v, 0);
    else if (id === 58 && base) c.srb = round(v * 100, 1);   // на портале «на 1 девочку» (1,068), у нас «на 100 девочек» (106,8)
    else if (id === 66 && base) c.nmr = round(v, 3);
}

const sum = a => a.reduce((s, x) => s + x, 0);

/* Нормальное распределение: erf по Абрамовицу–Стегуну, как на странице */
function erf(x) {
    const s = Math.sign(x); x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}
const normCdf = z => 0.5 * (1 + erf(z / Math.SQRT2));

/* Затухание c: доля пути g(x, c), x = (год − BASE_YEAR)/(END_YEAR − BASE_YEAR) */
const pathShare = (x, c) => Math.abs(c) < 1e-6 ? x : (1 - Math.exp(-c * x)) / (1 - Math.exp(-c));

/* Подбор c по ряду {год: значение}; kind — ключ в FIT. Возвращает значения концов, c и ошибки подгонки */
function fitC(series, kind) {
    const v0 = series[BASE_YEAR], v1 = series[END_YEAR];
    if (!Number.isFinite(v0) || !Number.isFinite(v1)) return null;
    const years = Object.keys(series).map(Number).filter(y => y >= BASE_YEAR && y <= END_YEAR);
    const errors = c => years.map(y => v0 + (v1 - v0) * pathShare((y - BASE_YEAR) / (END_YEAR - BASE_YEAR), c) - series[y]);
    let best = 0;
    if (Math.abs(v1 - v0) >= FIT[kind].small) {
        let bestSse = Infinity;
        for (let n = 0; n <= C_LIMIT / C_STEP; n++)       // 0, +C_STEP, −C_STEP, …: при равенстве остаётся меньшее |c|
            for (const c of n ? [n * C_STEP, -n * C_STEP] : [0]) {
                const sse = sum(errors(c).map(e => e * e));
                if (sse < bestSse - 1e-12) { bestSse = sse; best = c; }
            }
    }
    const e = errors(best).map(Math.abs);
    return { v0, v1, c: round(best, 2), rmse: Math.sqrt(sum(e.map(x => x * x)) / e.length), max: Math.max(...e), warn: Math.max(...e) > FIT[kind].warn };
}

/* Доли групп 15–19 … 45–49 усечённой нормали (центр mu, ширина sigma) */
function truncShares(mu, sigma) {
    const w = GROUP_START.map(a => normCdf((a + 5 - mu) / sigma) - normCdf((a - mu) / sigma));
    return w.map(x => x / sum(w));
}

/* Центр mu, при котором среднее по серединам групп (17,5 … 47,5) равно mac */
function solveMu(sigma, mac) {
    let [lo, hi] = MU_RANGE;
    for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (sum(truncShares(mid, sigma).map((q, k) => q * (GROUP_START[k] + 2.5))) < mac) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
}

/* σ усечённой нормали для одного года: доли p по 7 группам и опубликованный MAC; золотое сечение по сумме квадратов отклонений долей */
function fitSigma(p, mac) {
    const sse = s => sum(truncShares(solveMu(s, mac), s).map((q, k) => (q - p[k]) ** 2));
    const phi = (Math.sqrt(5) - 1) / 2;
    let [a, b] = SIGMA_RANGE, x1 = b - phi * (b - a), x2 = a + phi * (b - a), f1 = sse(x1), f2 = sse(x2);
    for (let i = 0; i < 32; i++) {
        if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - phi * (b - a); f1 = sse(x1); }
        else { a = x1; x1 = x2; f1 = f2; x2 = a + phi * (b - a); f2 = sse(x2); }
    }
    const sigma = (a + b) / 2, q = truncShares(solveMu(sigma, mac), sigma);
    return { sigma, mu: solveMu(sigma, mac), di: 50 * sum(q.map((v, k) => Math.abs(v - p[k]))) };
}

/* Значения из годовых рядов: TFR, e0, MAC (значения концов и c) и σ возраста матери (среднее по годам с шагом 5) */
function fillFromSeries(c, s) {
    const fits = [];
    const put = (kind, label, series, setEnds) => {
        const f = fitC(series, kind);
        if (f) { setEnds(f); fits.push({ label, ...f }); }
    };
    put("tfr", "tfr", s.tfr, f => { c.tfr_2025 = round(f.v0, 3); c.tfr_2100 = round(f.v1, 3); c.tfr_c = f.c; });
    put("e0", "e0m", s.e0m, f => { c.e0m_2100 = round(f.v1, 2); c.e0m_c = f.c; });
    put("e0", "e0f", s.e0f, f => { c.e0f_2100 = round(f.v1, 2); c.e0f_c = f.c; });
    put("mac", "mac", s.mac, f => { c.mac = round(f.v0, 2); c.mac_2100 = round(f.v1, 2); c.mac_c = f.c; });
    const sigmas = [];
    for (let y = BASE_YEAR; y <= END_YEAR; y += 5) {
        const row = GROUP_START.map(a => s.asfr[y]?.[a]);
        if (row.every(Number.isFinite) && Number.isFinite(s.mac[y])) sigmas.push(fitSigma(row.map(v => v / sum(row)), s.mac[y]));
    }
    if (sigmas.length) c.sd = round(sum(sigmas.map(r => r.sigma)) / sigmas.length, 2);
    return { fits, di: sigmas.length ? sum(sigmas.map(r => r.di)) / sigmas.length : null };
}

/* Что ещё не заполнено */
function report(countries) {
    const nulls = x => Array.isArray(x) ? x.filter(v => v === null).length
        : x && typeof x === "object" ? Object.values(x).reduce((s, v) => s + nulls(v), 0) : +(x === null);
    for (const [iso3, c] of Object.entries(countries)) {
        const miss = Object.entries(c).filter(([, v]) => nulls(v)).map(([k, v]) => `${k}${typeof v === "object" ? " ×" + nulls(v) : ""}`);
        console.log(`${iso3} ${c.name}: ` + (miss.length ? "не заполнено → " + miss.join(", ") : "всё заполнено"));
    }
}

/* Копит годовые ряды для подбора c и σ; остальные значения сразу кладёт на место */
function collect(series, r) {
    const s = series[r.iso3] ??= { tfr: {}, e0m: {}, e0f: {}, mac: {}, asfr: {} };
    if (r.id === 19 && r.sex === "both") s.tfr[r.year] = r.value;
    else if (r.id === 61 && (r.sex === "male" || r.sex === "female")) s[r.sex === "male" ? "e0m" : "e0f"][r.year] = r.value;
    else if (r.id === 18 && r.sex === "both") s.mac[r.year] = r.value;
    else if (r.id === 17 && r.sex === "both") (s.asfr[r.year] ??= {})[r.age] = r.value;
    else return false;
    return true;
}

/* Итоги подбора: c, ошибки (в единицах показателя) и среднее DI по подбору σ (доля рождений в «неверной» группе, %) */
function reportFits(info) {
    for (const [iso3, { fits, di }] of Object.entries(info)) {
        if (!fits.length && di === null) { console.log(`${iso3} подгонка: годовых рядов нет`); continue; }
        console.log(`${iso3} подгонка: ` + fits.map(f => `${f.label} c=${f.c} (RMSE ${f.rmse.toFixed(3)}, max ${f.max.toFixed(3)}${f.warn ? " !" : ""})`).join("; ")
            + (di === null ? "; σ не рассчитана" : `; σ: DI ${di.toFixed(1)} %`));
    }
}

function main() {
    const outFile = path.join(DATA_DIR, OUTPUT_FILE);
    const data = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8"))
        : { source: "UN WPP 2024, Data Portal, Median", countries: {} };
    // добавляем в уже существующие страны поля, появившиеся в схеме позже
    for (const [k, c] of Object.entries(data.countries)) data.countries[k] = Object.assign(newCountry(c.name), c);
    const series = {}, inputs = INPUT_FILES.map(readCsv), dup = dropDuplicates(inputs.flatMap(csv => csv.rows));
    describeDuplicates(dup).forEach(l => console.log(l));
    for (const r of dup.rows) {
        if (r.variant !== VARIANT_ID || !Number.isFinite(r.value)) continue;
        const c = data.countries[r.iso3] ??= newCountry(r.name);
        if (!collect(series, r)) apply(c, r);
    }
    writeIndicators(inputs[0].head, dup.rows);
    const fitInfo = {};
    for (const [iso3, s] of Object.entries(series)) fitInfo[iso3] = fillFromSeries(data.countries[iso3], s);
    // массивы чисел — в одну строку, чтобы файл читался глазами
    fs.writeFileSync(outFile, JSON.stringify(data, null, 1).replace(/\[[^\[\]{}]*\]/g, m => m.replace(/\s+/g, " ")));
    console.log("Записано: " + outFile);
    report(data.countries);
    reportFits(fitInfo);
}

main();

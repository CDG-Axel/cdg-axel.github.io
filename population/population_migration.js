// population_migration.js
// Net migration by age from UN WPP 2024 (Median), residual method on single ages.
// Two modes: import the exported functions, or run from the command line:
//   node population_migration.js <data.csv|data.csv.gz> <command> ...
// Commands (TSV output, no prose):
//   check  ISO [from to]                              missing values and balance residual by year
//   series ISO from to                                net migration by calendar year (thousand, permille of population)
//   table  ISO years [unit=k|pct] [sex=0|1|2] [bounds=...]   detailed table: age groups (or ranges) by step
//   build  ISO years [kmin=2] [kmax=10] [bounds=...]  period profile: full, reduced (best bounds for each number of ranges), error in years
// years: steps by start year, "2013-2018" or "2004-2008,2010". A step is 1 July t to 30 June t + 1,
//   so 2013-2018 ends on 30 June 2019. bounds: comma list ending in 104, each bound at a 5-year group edge (4, 9, ..., 104).
// Data used (indicator codes): 47 population by single age, 69 deaths by single age, 57 births by sex, 65 net migration.
//
// Exported functions:
//   loadData, val, windowSum, totalPop, annualRate                      reading and yearly series
//   singleAgeStep, stepGroups                                           the residual method, one step, single ages and 21 groups
//   parseYears, parseBounds, tableLines                                 periods, ranges and the detailed table
//   periodProfile, profileError, mergeGroups, buildLines                period profile, its error and reduced profiles
//   checkCountry, runCli(args, out)                                     diagnostics and the command line handler (does nothing without arguments)

import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GROUPS = 21;
export const FIRST_YEAR = 1990;
export const LAST_ESTIMATE_YEAR = 2023;

// Name of a 5-year age group: 0-4, 5-9, ..., 95-99, 100+
export function groupName(g) {
  if (g === 20) {
    return '100+';
  }
  return (g * 5) + '-' + (g * 5 + 4);
}

// Reads the CSV and returns a Map: "ind|iso|time|sex|age" -> value
export function loadData(path) {
  // a .gz file is unpacked in memory, nothing is written to disk
  let buffer = fs.readFileSync(path);
  if (path.endsWith('.gz')) {
    buffer = zlib.gunzipSync(buffer);
  }
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }
  const lines = text.split(/\r?\n/);
  const data = new Map();
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      continue;
    }
    const parts = lines[i].replace(/"/g, '').split(',');
    const key = parts[0] + '|' + parts[1] + '|' + parts[2] + '|' + parts[4] + '|' + parts[5];
    data.set(key, parseFloat(parts[6]));
  }
  return data;
}

export function val(data, ind, iso, time, sex, age) {
  const key = ind + '|' + iso + '|' + time + '|' + sex + '|' + age;
  if (!data.has(key)) {
    throw new Error('no value for ' + key);
  }
  return data.get(key);
}

// Sum of a calendar-year flow over the window t0 -> t1 (1 July to 1 July), half weights at both ends
export function windowSum(data, ind, iso, sex, age, t0, t1) {
  let sum = 0.5 * val(data, ind, iso, t0, sex, age);
  for (let t = t0 + 1; t < t1; t++) {
    sum += val(data, ind, iso, t, sex, age);
  }
  sum += 0.5 * val(data, ind, iso, t1, sex, age);
  return sum;
}

// Total population (both sexes, ages 0..100) on 1 July, from single ages (47)
export function totalPop(data, iso, time) {
  let sum = 0;
  for (let sex = 1; sex <= 2; sex++) {
    for (let x = 0; x <= 100; x++) {
      sum += val(data, 47, iso, time, sex, x);
    }
  }
  return sum;
}

// Net migration as % of the 1 July population, per calendar year
export function annualRate(data, iso, from, to) {
  const rows = [];
  for (let t = from; t <= to; t++) {
    const nm = val(data, 65, iso, t, 3, 0);
    const pop = totalPop(data, iso, t);
    rows.push({ year: t, net: nm, pop: pop, rate: nm / pop * 100 });
  }
  return rows;
}

// ---- Annual steps on single ages (indicators 47 population, 69 deaths, 57 births) ----

// One step 1 July t -> 1 July t+1 for one sex. Returns net migrants by age at the end of the step (0..100, 100 = 100+).
// Deaths of the cohort aged x on 1 July t are taken from calendar-year deaths by age at death with Lexis weights:
// 0.375 D(t, x) + 0.125 D(t, x+1) + 0.125 D(t+1, x) + 0.375 D(t+1, x+1).
export function singleAgeStep(data, iso, sex, t) {
  const p0 = [];
  const p1 = [];
  const d0 = [];
  const d1 = [];
  for (let x = 0; x <= 100; x++) {
    p0.push(val(data, 47, iso, t, sex, x));
    p1.push(val(data, 47, iso, t + 1, sex, x));
    d0.push(val(data, 69, iso, t, sex, x));
    d1.push(val(data, 69, iso, t + 1, sex, x));
  }
  const births = 0.5 * val(data, 57, iso, t, sex, 0) + 0.5 * val(data, 57, iso, t + 1, sex, 0);
  const cohortDeaths = [];
  for (let x = 0; x < 100; x++) {
    cohortDeaths.push(0.375 * d0[x] + 0.125 * d0[x + 1] + 0.125 * d1[x] + 0.375 * d1[x + 1]);
  }
  cohortDeaths.push(0.375 * d0[100] + 0.125 * d1[100]);
  const birthDeaths = 0.125 * d0[0] + 0.375 * d1[0];
  const mig = [];
  mig.push(p1[0] - (births - birthDeaths));
  for (let x = 1; x < 100; x++) {
    mig.push(p1[x] - (p0[x - 1] - cohortDeaths[x - 1]));
  }
  mig.push(p1[100] - (p0[99] - cohortDeaths[99] + p0[100] - cohortDeaths[100]));
  return mig;
}


// ---- Periods, ranges, tables ----

// "2013-2018,2020" -> [2013, ..., 2018, 2020]. A step t needs the population on 1 July t and t + 1.
export function parseYears(text) {
  const years = [];
  const parts = text.split(',');
  for (let i = 0; i < parts.length; i++) {
    const ends = parts[i].split('-');
    const from = parseInt(ends[0], 10);
    let to = from;
    if (ends.length === 2) {
      to = parseInt(ends[1], 10);
    }
    if (ends.length > 2 || isNaN(from) || isNaN(to) || to < from) {
      throw new Error('bad years: ' + text);
    }
    for (let t = from; t <= to; t++) {
      if (t < FIRST_YEAR || t >= LAST_ESTIMATE_YEAR) {
        throw new Error('step ' + t + ' is outside ' + FIRST_YEAR + '-' + (LAST_ESTIMATE_YEAR - 1));
      }
      if (years.indexOf(t) < 0) {
        years.push(t);
      }
    }
  }
  years.sort(function (a, b) { return a - b; });
  return years;
}

// "14,24,34,54,104" -> ranges of 5-year groups [{first: 0, last: 2}, ...]. Without text every group is a range.
export function parseBounds(text) {
  const ranges = [];
  if (text === undefined || text === '') {
    for (let g = 0; g < GROUPS; g++) {
      ranges.push({ first: g, last: g });
    }
    return ranges;
  }
  const parts = text.split(',');
  let first = 0;
  for (let i = 0; i < parts.length; i++) {
    const b = parseInt(parts[i], 10);
    let last = (b + 1) / 5 - 1;
    if (b === 104) {
      last = 20;
    }
    if (isNaN(b) || last !== Math.floor(last) || last < first || last > 20) {
      throw new Error('bad bounds (use 4, 9, ..., 104, ascending): ' + text);
    }
    ranges.push({ first: first, last: last });
    first = last + 1;
  }
  if (first !== GROUPS) {
    throw new Error('the last bound must be 104: ' + text);
  }
  return ranges;
}

function rangeLabel(r) {
  const low = r.first * 5;
  let high = r.last * 5 + 4;
  if (r.last === 20 && r.first === 20) {
    return '100+';
  }
  if (r.last === 20) {
    high = 104;
  }
  return low + '-' + high;
}

// One step as 21 age groups, by sex (persons): { 1: [...], 2: [...] }
export function stepGroups(data, iso, t) {
  const out = {};
  for (let sex = 1; sex <= 2; sex++) {
    const mig = singleAgeStep(data, iso, sex, t);
    const g = [];
    for (let k = 0; k < GROUPS; k++) {
      g.push(0);
    }
    for (let x = 0; x <= 100; x++) {
      g[Math.floor(x / 5)] += mig[x];
    }
    out[sex] = g;
  }
  return out;
}

// Mean population of a step (average of 1 July t and t + 1)
function stepPop(data, iso, t) {
  return 0.5 * totalPop(data, iso, t) + 0.5 * totalPop(data, iso, t + 1);
}

// Detailed table, one column per step. unit: 'k' thousand persons, 'pct' share of the column total.
// sex: 0 both, 1 male, 2 female. Rows after the groups: total_k (selected sex), un_k (UN, both sexes), permille (both sexes).
export function tableLines(data, iso, years, unit, sex, boundsText) {
  const ranges = parseBounds(boundsText);
  const steps = [];
  const totals = [];
  const lines = [];
  for (let i = 0; i < years.length; i++) {
    const sg = stepGroups(data, iso, years[i]);
    steps.push(sg);
    let total = 0;
    for (let k = 0; k < GROUPS; k++) {
      if (sex === 0 || sex === 1) {
        total += sg[1][k];
      }
      if (sex === 0 || sex === 2) {
        total += sg[2][k];
      }
    }
    totals.push(total);
  }
  lines.push('group\t' + years.join('\t'));
  for (let r = 0; r < ranges.length; r++) {
    const cells = [rangeLabel(ranges[r])];
    for (let i = 0; i < years.length; i++) {
      let value = 0;
      for (let k = ranges[r].first; k <= ranges[r].last; k++) {
        if (sex === 0 || sex === 1) {
          value += steps[i][1][k];
        }
        if (sex === 0 || sex === 2) {
          value += steps[i][2][k];
        }
      }
      if (unit === 'pct') {
        cells.push((value / totals[i] * 100).toFixed(1));
      } else {
        cells.push((value / 1000).toFixed(1));
      }
    }
    lines.push(cells.join('\t'));
  }
  const totalRow = ['total_k'];
  const unRow = ['un_k'];
  const rateRow = ['permille'];
  for (let i = 0; i < years.length; i++) {
    const t = years[i];
    let both = 0;
    for (let k = 0; k < GROUPS; k++) {
      both += steps[i][1][k] + steps[i][2][k];
    }
    totalRow.push((totals[i] / 1000).toFixed(1));
    unRow.push(((0.5 * val(data, 65, iso, t, 3, 0) + 0.5 * val(data, 65, iso, t + 1, 3, 0)) / 1000).toFixed(1));
    rateRow.push((both / stepPop(data, iso, t) * 1000).toFixed(2));
  }
  lines.push(totalRow.join('\t'));
  lines.push(unRow.join('\t'));
  lines.push(rateRow.join('\t'));
  return lines;
}

// ---- Period profile ----

// Pooled age profile of a period: shares (fractions) of the summed migration, and shares of every step
export function periodProfile(data, iso, years) {
  const pooled = [];
  for (let k = 0; k < GROUPS; k++) {
    pooled.push(0);
  }
  const stepShares = [];
  let poolTotal = 0;
  let poolWomen = 0;
  let popSum = 0;
  for (let i = 0; i < years.length; i++) {
    const sg = stepGroups(data, iso, years[i]);
    let total = 0;
    const both = [];
    for (let k = 0; k < GROUPS; k++) {
      both.push(sg[1][k] + sg[2][k]);
      total += both[k];
      poolWomen += sg[2][k];
    }
    const shares = [];
    for (let k = 0; k < GROUPS; k++) {
      pooled[k] += both[k];
      shares.push(both[k] / total);
    }
    stepShares.push(shares);
    poolTotal += total;
    popSum += stepPop(data, iso, years[i]);
  }
  if (poolTotal <= 0) {
    throw new Error('the net migration of the period is not positive');
  }
  const profile = [];
  for (let k = 0; k < GROUPS; k++) {
    profile.push(pooled[k] / poolTotal);
  }
  return {
    years: years,
    profile: profile,
    stepShares: stepShares,
    netPerYear: poolTotal / years.length,
    permille: poolTotal / popSum * 1000,
    womenPct: poolWomen / poolTotal * 100
  };
}

// Error of a profile in years of age: for every step the minimal mean age shift that turns the profile into the
// distribution of that step, 5 * sum |cumulative share of the profile - cumulative share of the step|; the worst step counts.
export function profileError(profile, stepShares, years) {
  let worst = 0;
  let worstYear = years[0];
  for (let i = 0; i < stepShares.length; i++) {
    let cp = 0;
    let cq = 0;
    let sum = 0;
    for (let k = 0; k < GROUPS - 1; k++) {
      cp += profile[k];
      cq += stepShares[i][k];
      sum += Math.abs(cp - cq);
    }
    if (5 * sum > worst) {
      worst = 5 * sum;
      worstYear = years[i];
    }
  }
  return { error: worst, year: worstYear };
}

// Best split of the 21 groups into k ranges: minimal total shift between the profile and its range-averaged version.
// Returns ranges [{first, last}].
export function mergeGroups(profile, k) {
  const n = profile.length;
  if (k > n) {
    k = n;
  }
  const cum = [];
  let run = 0;
  for (let g = 0; g < n; g++) {
    run += profile[g];
    cum.push(run);
  }
  // cost[i][j]: shift caused by merging groups i..j into one range (equal split inside the range)
  const cost = [];
  for (let i = 0; i < n; i++) {
    cost.push([]);
    let before = 0;
    if (i > 0) {
      before = cum[i - 1];
    }
    for (let j = 0; j < n; j++) {
      let sum = 0;
      if (j > i) {
        const len = j - i + 1;
        const mass = cum[j] - before;
        for (let g = i; g < j; g++) {
          sum += Math.abs(cum[g] - (before + (g - i + 1) / len * mass));
        }
      }
      cost[i].push(5 * sum);
    }
  }
  const best = [];
  const prev = [];
  for (let r = 0; r <= k; r++) {
    best.push([]);
    prev.push([]);
    for (let j = 0; j < n; j++) {
      best[r].push(Infinity);
      prev[r].push(-1);
    }
  }
  for (let j = 0; j < n; j++) {
    best[1][j] = cost[0][j];
  }
  for (let r = 2; r <= k; r++) {
    for (let j = r - 1; j < n; j++) {
      for (let i = r - 1; i <= j; i++) {
        const c = best[r - 1][i - 1] + cost[i][j];
        if (c < best[r][j]) {
          best[r][j] = c;
          prev[r][j] = i;
        }
      }
    }
  }
  const ranges = [];
  let j = n - 1;
  for (let r = k; r >= 1; r--) {
    let first = 0;
    if (r > 1) {
      first = prev[r][j];
    }
    ranges.unshift({ first: first, last: j });
    j = first - 1;
  }
  return ranges;
}

// Profile values by group when every range is split equally between its groups
function spreadRanges(profile, ranges) {
  const out = [];
  for (let k = 0; k < GROUPS; k++) {
    out.push(0);
  }
  for (let r = 0; r < ranges.length; r++) {
    let mass = 0;
    for (let k = ranges[r].first; k <= ranges[r].last; k++) {
      mass += profile[k];
    }
    for (let k = ranges[r].first; k <= ranges[r].last; k++) {
      out[k] = mass / (ranges[r].last - ranges[r].first + 1);
    }
  }
  return out;
}

// {14: 20.3, 24: 22.4, ...}: upper age bound and share in %
function rangesText(profile, ranges) {
  let text = '{';
  for (let r = 0; r < ranges.length; r++) {
    let mass = 0;
    for (let k = ranges[r].first; k <= ranges[r].last; k++) {
      mass += profile[k];
    }
    let upper = ranges[r].last * 5 + 4;
    if (ranges[r].last === 20) {
      upper = 104;
    }
    if (r > 0) {
      text += ', ';
    }
    let share = (mass * 100).toFixed(1);
    if (share === '-0.0') {
      share = '0.0';
    }
    text += upper + ': ' + share;
  }
  return text + '}';
}

// Lines of the build command: information, full profile, then reduced profiles (or one custom split)
export function buildLines(data, iso, years, periodText, kmin, kmax, boundsText) {
  const p = periodProfile(data, iso, years);
  const lines = [];
  lines.push('iso\tperiod\tsteps\tnet_k_per_year\tpermille\twomen_pct');
  lines.push([iso, periodText, years.length, (p.netPerYear / 1000).toFixed(1), p.permille.toFixed(2), p.womenPct.toFixed(1)].join('\t'));
  lines.push('kind\tranges\terror_years\tworst_step\tprofile');
  const all = parseBounds('');
  const full = profileError(p.profile, p.stepShares, years);
  lines.push(['full', GROUPS, full.error.toFixed(2), full.year, rangesText(p.profile, all)].join('\t'));
  if (boundsText !== undefined && boundsText !== '') {
    const ranges = parseBounds(boundsText);
    const spread = spreadRanges(p.profile, ranges);
    const e = profileError(spread, p.stepShares, years);
    lines.push(['custom', ranges.length, e.error.toFixed(2), e.year, rangesText(p.profile, ranges)].join('\t'));
    return lines;
  }
  for (let k = kmin; k <= kmax; k++) {
    const ranges = mergeGroups(p.profile, k);
    const spread = spreadRanges(p.profile, ranges);
    const e = profileError(spread, p.stepShares, years);
    lines.push(['reduced', ranges.length, e.error.toFixed(2), e.year, rangesText(p.profile, ranges)].join('\t'));
  }
  return lines;
}

// Missing values and the balance residual (persons) per annual step
export function checkCountry(data, iso, from, to) {
  let missing = 0;
  for (let t = from; t <= to; t++) {
    for (let sex = 1; sex <= 2; sex++) {
      for (let x = 0; x <= 100; x++) {
        if (!data.has('47|' + iso + '|' + t + '|' + sex + '|' + x)) {
          missing++;
        }
        if (!data.has('69|' + iso + '|' + t + '|' + sex + '|' + x)) {
          missing++;
        }
      }
      if (!data.has('57|' + iso + '|' + t + '|' + sex + '|0')) {
        missing++;
      }
    }
    if (!data.has('65|' + iso + '|' + t + '|3|0')) {
      missing++;
    }
  }
  let maxRes = 0;
  let maxYear = from;
  if (missing === 0) {
    for (let t = from; t < to; t++) {
      let d0 = 0;
      let d1 = 0;
      let b0 = 0;
      let b1 = 0;
      for (let sex = 1; sex <= 2; sex++) {
        for (let x = 0; x <= 100; x++) {
          d0 += val(data, 69, iso, t, sex, x);
          d1 += val(data, 69, iso, t + 1, sex, x);
        }
        b0 += val(data, 57, iso, t, sex, 0);
        b1 += val(data, 57, iso, t + 1, sex, 0);
      }
      const n0 = val(data, 65, iso, t, 3, 0);
      const n1 = val(data, 65, iso, t + 1, 3, 0);
      const balance = 0.5 * (b0 + b1) - 0.5 * (d0 + d1) + 0.5 * (n0 + n1);
      const res = totalPop(data, iso, t + 1) - totalPop(data, iso, t) - balance;
      if (Math.abs(res) > Math.abs(maxRes)) {
        maxRes = res;
        maxYear = t;
      }
    }
  }
  return { iso: iso, from: from, to: to, missing: missing, maxResidual: maxRes, atYear: maxYear };
}

// ---- Command line ----

// key=value arguments from startIndex on, as text
function readOptions(args, startIndex) {
  const opts = {};
  for (let i = startIndex; i < args.length; i++) {
    const at = args[i].indexOf('=');
    if (at > 0) {
      opts[args[i].slice(0, at)] = args[i].slice(at + 1);
    }
  }
  return opts;
}

// Does nothing without arguments. out receives one line at a time (console.log by default).
export function runCli(args, out) {
  if (args.length === 0) {
    return;
  }
  if (out === undefined) {
    out = console.log;
  }
  const data = loadData(args[0]);
  const cmd = args[1];
  const iso = args[2];
  if (cmd === 'check') {
    let from = FIRST_YEAR;
    let to = LAST_ESTIMATE_YEAR;
    if (args.length >= 5) {
      from = parseInt(args[3], 10);
      to = parseInt(args[4], 10);
    }
    const c = checkCountry(data, iso, from, to);
    out('iso\tfrom\tto\tmissing\tmax_balance_residual\tat_year');
    out([c.iso, c.from, c.to, c.missing, c.maxResidual.toFixed(1), c.atYear].join('\t'));
  } else if (cmd === 'series') {
    const rows = annualRate(data, iso, parseInt(args[3], 10), parseInt(args[4], 10));
    out('year\tnet_k\tpermille');
    for (let i = 0; i < rows.length; i++) {
      out([rows[i].year, (rows[i].net / 1000).toFixed(1), (rows[i].rate * 10).toFixed(2)].join('\t'));
    }
  } else if (cmd === 'table') {
    const opts = readOptions(args, 4);
    let unit = 'k';
    if (opts.unit !== undefined) {
      unit = opts.unit;
    }
    let sex = 0;
    if (opts.sex !== undefined) {
      sex = parseInt(opts.sex, 10);
    }
    const lines = tableLines(data, iso, parseYears(args[3]), unit, sex, opts.bounds);
    for (let i = 0; i < lines.length; i++) {
      out(lines[i]);
    }
  } else if (cmd === 'build') {
    const opts = readOptions(args, 4);
    let kmin = 2;
    let kmax = 10;
    if (opts.kmin !== undefined) {
      kmin = parseInt(opts.kmin, 10);
    }
    if (opts.kmax !== undefined) {
      kmax = parseInt(opts.kmax, 10);
    }
    const lines = buildLines(data, iso, parseYears(args[3]), args[3], kmin, kmax, opts.bounds);
    for (let i = 0; i < lines.length; i++) {
      out(lines[i]);
    }
  } else {
    out('unknown command: ' + cmd + ' (check, series, table, build)');
  }
}

// Runs only when this file is started directly with node, never when it is imported
const mainFile = process.argv[1];
if (mainFile !== undefined && import.meta.url === pathToFileURL(path.resolve(mainFile)).href) {
  runCli(process.argv.slice(2));
}

// Regression tests for the HS calculators (Playwright; needs `npm i playwright` and its Chromium). From the project root:
//   node tests/hs-calc-autotest.js            run all checks; prints only failures and a summary, exit code 1 on failure
//   node tests/hs-calc-autotest.js --record   the same, and rewrite the golden numbers from the CURRENT pages
// hs-calc-autotest.json holds golden "remaining"/"rewards" per scenario and sample point (first taken from the original
// pre-refactor pages). Record only after an intentional change of event data or formulas, and review the printed diff.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const S = __dirname, OUT = require('os').tmpdir(), RECORD = process.argv.includes('--record');
const GOLDEN_FILE = path.join(S, 'hs-calc-autotest.json');
function serve(root, port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  return new Promise(res => {
    const srv = http.createServer((q, r) => {
      const p = path.join(root, q.url.split('?')[0] === '/' ? '/index.html' : q.url.split('?')[0]);
      if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'content-type': types[path.extname(p)] || 'text/plain' }); r.end(fs.readFileSync(p));
    }).listen(port, () => res(srv));
  });
}
const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
let total = 0, fails = 0;
const check = (name, ok, extra = '') => { total++; if (!ok) { fails++; console.log('FAIL ' + name + '  ' + extra); } };

// one scenario = one line, one sample = one line: a re-recorded file gives a readable diff
const formatGolden = (g) => '{\n  "scenarios": [\n' + g.scenarios.map(s =>
  `    {"name": ${JSON.stringify(s.name)}, "page": ${JSON.stringify(s.page)}, "type": ${JSON.stringify(s.type)}${s.variant ? `, "variant": ${JSON.stringify(s.variant)}` : ''}, "vip": ${s.vip}, "samples": [\n`
  + s.samples.map(x => `      ${JSON.stringify(x)}`).join(',\n') + '\n    ]}').join(',\n') + '\n  ]\n}\n';

(async () => {
  const sNew = await serve(path.resolve(S, '..'), 8765);
  const browser = await chromium.launch();
  const mk = async (tz = 'Europe/Helsinki', vp = { width: 1100, height: 900 }) => {
    const ctx = await browser.newContext({ timezoneId: tz, viewport: vp });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errs.push(m.text()); });
    return { ctx, page, errs };
  };
  const txt = (page, sel) => page.locator(sel).first().textContent();
  // days left as the user would pick them, computed independently from the stored end moment
  const storedDays = (page, key) => page.evaluate((k) => Math.max(0, Math.ceil((JSON.parse(localStorage.getItem(k)).endTimestamp - Date.now()) / 864e5) - 1), key);

  // ---------- golden numbers: remaining / rewards at the sample points ----------
  for (const sc of golden.scenarios) {
    const { ctx, page, errs } = await mk();
    await page.goto('http://localhost:8765/' + sc.page);
    if (sc.type !== null) await page.click(`#type${sc.type}`);
    if (sc.variant) await page.click(`#variant${sc.variant}`);
    if (sc.vip) await page.click('#vip + .vip-check');
    const input = sc.type !== null ? '#range' : '#crystals';
    const bad = [];
    for (const x of sc.samples) {
      await page.fill(input, String(x.crystals));
      const got = { remaining: Number(await txt(page, '#statRemaining')), rewards: Number(await txt(page, '#statRewards')) };
      if (got.remaining !== x.remaining || got.rewards !== x.rewards) {
        bad.push(`c=${x.crystals}: golden ${x.remaining}/${x.rewards} got ${got.remaining}/${got.rewards}`);
        if (RECORD) Object.assign(x, got);
      }
    }
    check(`${sc.name}: remaining/rewards match golden (${sc.samples.length} samples)`, RECORD || bad.length === 0, bad.join('; '));
    check(`${sc.name}: no JS errors`, errs.length === 0, errs.join('|'));
    if (RECORD && bad.length) console.log(`RECORDED ${sc.name}:\n  ${bad.join('\n  ')}`);
    await ctx.close();
  }

  // ---------- new-page behaviour ----------
  {
    const { ctx, page, errs } = await mk();
    await page.goto('http://localhost:8765/lightning-lane-calc.html');
    // LL: crystals 44 => stage 2, progress 24/30, first row done
    await page.fill('#crystals', '44');
    check('LL: bar label 24 / 30 at 44 crystals', (await txt(page, '.bar-label')).trim() === '24 / 30');
    check('LL: stage 2 is current row, row 1 done', await page.evaluate(() => {
      const r = [...document.querySelectorAll('tbody tr')]; return r[0].className === 'done' && r[1].className === 'current-main' && r[2].className === 'current-bar' && r[3].className === 'after-current'; }));
    check('LL: 💎 column shows cumulative thresholds', await page.evaluate(() => document.querySelector('tbody tr td.crystals-col').textContent === '20'));
    check('LL: VIP column present (4 columns)', await page.locator('thead th').count() === 4);
    check('LL: bar row colspan = 4', await page.locator('tr.current-bar td').getAttribute('colspan') === '4');
    check('LL: controls visible = input, apply, 0, 6, clear', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[id^="days"]')].filter(c => !c.hidden).map(c => c.id))) === JSON.stringify(['daysInput', 'daysApply', 'days0', 'days6', 'daysClear']));
    // end of event
    await page.fill('#crystals', '8100');
    check('LL: finished event => all rows done, no current row', await page.evaluate(() => !document.querySelector('.current-main') && document.querySelectorAll('tr.done').length === 16));
    check('LL: finished => remaining 0, rewards 0', (await txt(page, '#statRemaining')) === '0' && (await txt(page, '#statRewards')) === '0');
    await page.fill('#crystals', '44');
    // days -> 08:00 UTC
    await page.click('#days6');
    const endTs = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Lightning'))).endTimestamp;
    check('LL: end moment is 08:00:00 UTC', new Date(endTs).toISOString().slice(11) === '08:00:00.000Z', new Date(endTs).toISOString());
    const timer = Number(await txt(page, '#statTimer')), rem = Number(await txt(page, '#statRemaining')),
      rew = Number(await txt(page, '#statRewards')), farm = Number(await txt(page, '#statFarm')), lv = await txt(page, '#statLevels');
    check('LL: farm = max(0, remaining - rewards - timer); levels = ceil(farm/9)', farm === Math.max(0, rem - rew - timer) && lv === `~${Math.ceil(farm / 9)}`, `${rem} ${rew} ${timer} ${farm} ${lv}`);
    check('LL: days button 6 highlighted', await page.locator('#days6').evaluate(n => n.classList.contains('active')));
    await page.fill('#daysInput', '3'); await page.click('#daysApply');
    check('LL: input+apply sets 3 days', (await page.locator('#daysInput').inputValue()) === '3' && (await storedDays(page, 'hs_calc_Lightning')) === 3 && (await page.locator('#days0.active, #days6.active').count()) === 0);
    await page.fill('#daysInput', '2'); await page.press('#daysInput', 'Enter');
    check('LL: Enter in the days field applies it and leaves the field', (await storedDays(page, 'hs_calc_Lightning')) === 2 && await page.evaluate(() => document.activeElement.id !== 'daysInput'));
    await page.fill('#crystals', '44'); await page.press('#crystals', 'Enter');
    check('LL: Enter leaves the crystals field', await page.evaluate(() => document.activeElement.id !== 'crystals'));
    await page.click('#daysClear');
    check('LL: clear removes end time, timer stats show —', (await txt(page, '#endTime')).trim() === '' && (await txt(page, '#statFarm')) === '—');
    // VIP + persistence
    await page.click('#vip + .vip-check').catch(() => {});
    await page.click('#days2', { timeout: 500 }).catch(() => {});
    await page.click('#days6');
    await page.reload();
    const st = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Lightning')));
    check('LL: state persisted under hs_calc_Lightning', st.crystals === 44 && (await storedDays(page, 'hs_calc_Lightning')) === 6 && st.vip === true, JSON.stringify(st));
    check('LL: state restored after reload', (await page.locator('#crystals').inputValue()) === '44' && await page.locator('#vip').isChecked() && (await txt(page, '#endTime')).trim() !== '');
    check('LL: no JS errors', errs.length === 0, errs.join('|'));
    await page.screenshot({ path: OUT + '/ll-desktop.png', fullPage: true });
    await ctx.close();
  }
  {
    const { ctx, page, errs } = await mk('Europe/Moscow');
    await page.goto('http://localhost:8765/crystal-hunt-calc.html');
    check('CH: default type is 20 (active button)', await page.locator('#type20').evaluate(n => n.classList.contains('active')));
    check('CH: 20 → controls 0,1,2,clear; 3 hidden', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[id^="days"]')].filter(c => !c.hidden).map(c => c.id))) === JSON.stringify(['days0', 'days1', 'days2', 'daysClear']));
    check('CH: 3 columns (no VIP)', await page.locator('thead th').count() === 3);
    check('CH: 💎 column shows stage width (60, 75, 90)', await page.evaluate(() => [...document.querySelectorAll('td.crystals-col')].slice(0, 3).map(n => n.textContent).join() === '60,75,90'));
    await page.fill('#stage', '3'); await page.fill('#stageEnergy', '40');
    check('CH: stage 3 / energy 40 => range 175, bar 40 / 90', (await page.locator('#range').inputValue()) === '175' && (await txt(page, '.bar-label')).trim() === '40 / 90');
    await page.fill('#range', '135');
    check('CH: range 135 => stage 3, energy 0', (await page.locator('#stage').inputValue()) === '3' && (await page.locator('#stageEnergy').inputValue()) === '0');
    // typing is not overwritten, leaving the field normalizes it
    await page.fill('#stage', '');
    check('CH: emptied stage field is not refilled while focused', (await page.locator('#stage').inputValue()) === '');
    await page.press('#stage', 'Tab');
    check('CH: stage field normalized on blur', (await page.locator('#stage').inputValue()) === '1');
    await page.fill('#stage', ''); await page.press('#stage', 'Enter');
    check('CH: Enter leaves the stage field and normalizes it', (await page.locator('#stage').inputValue()) === '1' && await page.evaluate(() => document.activeElement.id !== 'stage'));
    await page.fill('#stageEnergy', '9999'); await page.press('#stageEnergy', 'Tab');
    check('CH: energy clamped to stage width-1 on blur (59)', (await page.locator('#stageEnergy').inputValue()) === '59');
    await page.fill('#range', '135');
    await page.click('#type25');
    check('CH: 25 → 3 button visible', await page.locator('#days3').isVisible());
    check('CH: 25 → 25 table rows', await page.locator('tbody tr:not(.current-bar)').count() === 25);
    await page.fill('#range', '5000');
    await page.click('#type20');
    check('CH: switching 25→20 clamps crystals to 3795', (await page.locator('#range').inputValue()) === '3795');
    await page.click('#days2');
    const endTsCH = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Crystal'))).endTimestamp;
    check('CH: end moment is 08:00:00 UTC', new Date(endTsCH).toISOString().slice(11) === '08:00:00.000Z', new Date(endTsCH).toISOString());
    await page.reload();
    const st = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Crystal')));
    check('CH: one key hs_calc_Crystal holds type+progress', st.type === '20' && st.crystals === 3795, JSON.stringify(st));
    check('CH: no JS errors', errs.length === 0, errs.join('|'));
    await ctx.close();
  }
  // End moment = nearest 08:00 UTC + N·24h, whatever the device's time zone (and its DST) is. The page clock is set with page.clock.
  {
    const cases = [  // [time zone, now (UTC), days, expected end moment (UTC)]
      ['Europe/Helsinki',    '2026-11-28T07:59:00Z', 0, '2026-11-28T08:00:00.000Z'],  // before 08:00 → today
      ['Europe/Helsinki',    '2026-11-28T08:00:00Z', 0, '2026-11-29T08:00:00.000Z'],  // exactly 08:00 → tomorrow
      ['Europe/Helsinki',    '2026-03-25T12:00:00Z', 6, '2026-04-01T08:00:00.000Z'],  // Helsinki clocks go forward on Mar 29
      ['Europe/Helsinki',    '2026-10-22T12:00:00Z', 6, '2026-10-29T08:00:00.000Z'],  // Helsinki clocks go back on Oct 25
      ['America/Los_Angeles', '2026-03-05T12:00:00Z', 6, '2026-03-12T08:00:00.000Z'], // US clocks go forward on Mar 8
      ['Europe/Moscow',      '2026-10-22T12:00:00Z', 6, '2026-10-29T08:00:00.000Z'],  // no DST at all
    ];
    for (const [tz, now, days, expected] of cases) {
      const { ctx, page } = await mk(tz);
      await page.clock.install({ time: new Date(now) });
      await page.goto('http://localhost:8765/lightning-lane-calc.html');
      await page.click(days === 0 ? '#days0' : '#days6');
      const ts = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Lightning'))).endTimestamp;
      check(`end moment ${tz} ${now.slice(0, 16)} +${days}d`, new Date(ts).toISOString() === expected, `got ${new Date(ts).toISOString()}, expected ${expected}`);
      await ctx.close();
    }
  }
  // The end moment is shown in the device's local time (08:00 UTC = 11:00 in UTC+3, 10:00 in UTC+2)
  {
    const cases = [
      ['Europe/Moscow',   '2026-11-28T00:00:00Z', '28.11.2026 11:00'],
      ['Europe/Helsinki', '2026-11-28T00:00:00Z', '28.11.2026 10:00'],  // winter, UTC+2
      ['Europe/Helsinki', '2026-07-10T00:00:00Z', '10.07.2026 11:00'],  // summer, UTC+3
      ['Europe/Berlin',   '2026-11-28T00:00:00Z', '28.11.2026 09:00'],
    ];
    for (const [tz, now, expected] of cases) {
      const { ctx, page } = await mk(tz);
      await page.clock.install({ time: new Date(now) });
      await page.goto('http://localhost:8765/lightning-lane-calc.html');
      await page.click('#days0');
      const shown = (await txt(page, '#endTime')).trim();
      check(`shown end time ${tz} ${now.slice(0, 10)}`, shown.startsWith(expected), `got "${shown}", expected ${expected}`);
      await ctx.close();
    }
  }
  // ---------- timer tick: only the time-dependent part is redrawn ----------
  {
    const { ctx, page } = await mk('Europe/Helsinki');
    await page.clock.install({ time: new Date('2026-10-22T12:00:00+03:00') });
    await page.goto('http://localhost:8765/lightning-lane-calc.html');
    await page.click('#days0');
    const before = { timer: await txt(page, '#statTimer'), end: await txt(page, '#endTime') };
    await page.evaluate(() => { const tb = document.getElementById('tableRows'); window.__tb = tb; window.__tr = tb.firstElementChild; });
    await page.clock.fastForward('04:00');   // +4 min: crosses a 3-minute energy step and a minute of the countdown
    const after = { timer: await txt(page, '#statTimer'), end: await txt(page, '#endTime') };
    check('tick: timer energy decreased after 4 min', Number(after.timer) < Number(before.timer), `${before.timer} -> ${after.timer}`);
    check('tick: countdown text changed after 4 min', before.end !== after.end, `${before.end} -> ${after.end}`);
    check('tick: table body and its rows are the same DOM nodes', await page.evaluate(() => {
      const tb = document.getElementById('tableRows'); return tb === window.__tb && tb.firstElementChild === window.__tr;
    }));
    await ctx.close();
  }
  // ---------- reward variants (Regular | Bloom) ----------
  {
    const { ctx, page, errs } = await mk();
    await page.goto('http://localhost:8765/crystal-hunt-calc.html');
    const cls = (sel) => page.locator(sel).evaluate(n => n.classList.contains('active'));
    const tableText = () => page.locator('#tableRows').innerText();
    check('variants: Regular is the default', await cls('#variantRegular') && !(await cls('#variantBloom')) && !(await tableText()).includes('💧'));
    await page.fill('#range', '135');
    const regularRewards = await txt(page, '#statRewards');
    await page.click('#variantBloom');
    const bloomText = await tableText();
    check('variants: Bloom is active, drops shown as 💧 amount (no word Drops)', await cls('#variantBloom') && bloomText.includes('💧 10') && bloomText.includes('💧 25') && !bloomText.includes('Drops'));
    check('variants: stage rewards differ per variant (energy only: Regular 630, Bloom 610 at 135)', regularRewards === '630' && (await txt(page, '#statRewards')) === '610', `${regularRewards} / ${await txt(page, '#statRewards')}`);
    await page.reload();
    check('variants: Bloom is restored after reload', await cls('#variantBloom') && (await tableText()).includes('💧 15'));
    await page.click('#type25');
    check('variants: Bloom stays selected on 25 stages and has its own rewards (stage 16: 💧 25)',
      await cls('#variantBloom') && await page.locator('#variantBloom').isEnabled() && (await tableText()).includes('💧 25'));
    await page.click('#type20');
    check('variants: back on 20 stages Bloom is still selected', await cls('#variantBloom') && (await tableText()).includes('💧 15'));
    await page.evaluate(() => localStorage.setItem('hs_calc_Crystal', JSON.stringify({ type: '20', variant: 'Nope', crystals: 0 })));
    await page.reload();
    check('variants: an unknown saved variant falls back to Regular', await cls('#variantRegular') && !(await tableText()).includes('💧'));
    check('variants: no JS errors', errs.length === 0, errs.join('|'));
    await ctx.close();
  }
  // ---------- days left follow the clock (nothing but the end moment is stored) ----------
  {
    const { ctx, page } = await mk('Europe/Helsinki');
    await page.clock.install({ time: new Date('2026-10-22T12:00:00+03:00') });
    await page.goto('http://localhost:8765/lightning-lane-calc.html');
    await page.click('#days6');
    check('days: after choosing 6 the field shows 6 and button 6 is active', (await page.locator('#daysInput').inputValue()) === '6' && await page.locator('#days6').evaluate(n => n.classList.contains('active')));
    await page.clock.fastForward(24 * 3600 * 1000);   // one day later (crosses one 08:00 UTC)
    check('days: a day later the field shows 5 and no button is active', (await page.locator('#daysInput').inputValue()) === '5' && (await page.locator('#days0.active, #days6.active').count()) === 0);
    await page.clock.fastForward(120 * 3600 * 1000);  // five more days → the end is the nearest one
    check('days: at the end the field shows 0 and button 0 is active', (await page.locator('#daysInput').inputValue()) === '0' && await page.locator('#days0').evaluate(n => n.classList.contains('active')));
    await ctx.close();
  }
  // ---------- mobile ----------
  for (const [file, name] of [['crystal-hunt-calc', 'ch'], ['lightning-lane-calc', 'll']]) {
    const { ctx, page } = await mk('Europe/Helsinki', { width: 390, height: 800 });
    await page.goto(`http://localhost:8765/${file}.html`);
    await page.click('#days1').catch(() => {});
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`mobile ${name}: no horizontal overflow (${over}px)`, over <= 0);
    await page.screenshot({ path: `${OUT}/${name}-mobile.png`, fullPage: true });
    await ctx.close();
  }
  {
    const { ctx, page } = await mk('Europe/Helsinki', { width: 1100, height: 900 });
    await page.goto('http://localhost:8765/crystal-hunt-calc.html');
    await page.fill('#range', '700'); await page.click('#days1');
    await page.screenshot({ path: `${OUT}/ch-desktop.png`, fullPage: true });
    await ctx.close();
  }
  await browser.close(); sNew.close();
  if (RECORD) { fs.writeFileSync(GOLDEN_FILE, formatGolden(golden)); console.log('golden recorded: ' + GOLDEN_FILE); }
  console.log(fails ? `${fails} of ${total} FAILED` : `${total}/${total} OK`);
  process.exit(fails ? 1 : 0);
})();

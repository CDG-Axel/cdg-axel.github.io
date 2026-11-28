// Regression tests for the HS calculators (Playwright). Run from the project root:  node tests/hs-calc-autotest.js <dir with reference pages>
// Needs: npm i playwright (+ its Chromium). The reference pages (copies of the pages BEFORE a change) are taken from the argument;
// the numbers of the new pages are compared with them. hs-calc-autotest.json is an independent copy of the event tables.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const S = __dirname, OLD = path.resolve(process.argv[2]), OUT = require('os').tmpdir();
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
const D = require('./hs-calc-autotest.json');
let fails = 0;
const check = (name, ok, extra = '') => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  ' + extra)); };

(async () => {
  const sNew = await serve(path.resolve(S, '..'), 8765);
  const sOld = await serve(OLD, 8766);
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

  // ---------- compare with old versions ----------
  for (const type of ['20', '25']) {
    const th = D[type].crystals;
    const samples = [0, 1, 59, 60, 61, 134, 135, 1000, th[th.length - 2], th[th.length - 1] - 1];
    const o = await mk(), n = await mk();
    await o.page.goto('http://localhost:8766/crystal-hunt-calc.html');
    await n.page.goto('http://localhost:8765/crystal-hunt-calc.html');
    await o.page.click(type === '20' ? '#btn20' : '#btn25');
    await n.page.click(`#type${type}`);
    let bad = [];
    for (const c of samples) {
      const lvl = th.filter(t => c >= t).length + 1, inLvl = c - (lvl > 1 ? th[lvl - 2] : 0);
      await o.page.fill('#curLevel', String(lvl)); await o.page.fill('#curEnergy', String(inLvl));
      await n.page.fill('#range', String(c));
      const oldT = await txt(o.page, '#statTotal'), oldR = await txt(o.page, '#statRewards');
      const newT = await txt(n.page, '#statRemaining'), newR = await txt(n.page, '#statRewards');
      if (oldT !== newT || oldR !== newR) bad.push(`c=${c}: old ${oldT}/${oldR} new ${newT}/${newR}`);
    }
    check(`CH ${type}: remaining/rewards match old version (${samples.length} samples)`, bad.length === 0, bad.join('; '));
    check(`CH ${type}: no JS errors`, n.errs.length === 0 && o.errs.length === 0, n.errs.join('|'));
    await o.ctx.close(); await n.ctx.close();
  }
  {
    const th = D.LL.crystals;
    const samples = [0, 19, 20, 49, 50, 89, 1000, 8099, 8100];
    for (const vip of [false, true]) {
      const o = await mk(), n = await mk();
      await o.page.goto('http://localhost:8766/lightning-lane-calc.html');
      await n.page.goto('http://localhost:8765/lightning-lane-calc.html');
      if (vip) { await o.page.evaluate(() => document.getElementById('vipCheck').click()); await n.page.evaluate(() => document.querySelector('#vip').click()); }
      let bad = [];
      for (const c of samples) {
        await o.page.fill('#curCrystals', String(c));
        await n.page.fill('#crystals', String(c));
        const oldT = await txt(o.page, '#statTotal'), oldR = await txt(o.page, '#statRewards');
        const newT = await txt(n.page, '#statRemaining'), newR = await txt(n.page, '#statRewards');
        if (oldT !== newT || oldR !== newR) bad.push(`c=${c}: old ${oldT}/${oldR} new ${newT}/${newR}`);
      }
      check(`LL vip=${vip}: remaining/rewards match old version`, bad.length === 0, bad.join('; '));
      check(`LL vip=${vip}: no JS errors`, n.errs.length === 0, n.errs.join('|'));
      await o.ctx.close(); await n.ctx.close();
    }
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
    // days -> 11:00 local
    await page.click('#days6');
    const et = await txt(page, '#endTime');
    check('LL: end time is 11:00 (Helsinki): ' + et.trim(), / 11:00 /.test(et));
    const timer = Number(await txt(page, '#statTimer')), rem = Number(await txt(page, '#statRemaining')),
      rew = Number(await txt(page, '#statRewards')), farm = Number(await txt(page, '#statFarm')), lv = await txt(page, '#statLevels');
    check('LL: farm = max(0, remaining - rewards - timer); levels = ceil(farm/9)', farm === Math.max(0, rem - rew - timer) && lv === `~${Math.ceil(farm / 9)}`, `${rem} ${rew} ${timer} ${farm} ${lv}`);
    check('LL: days button 6 highlighted', await page.locator('#days6').evaluate(n => n.classList.contains('active')));
    await page.fill('#daysInput', '3'); await page.click('#daysApply');
    check('LL: input+apply sets 3 days', (await page.locator('#daysInput').inputValue()) === '3' && JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Lightning'))).endDays === 3);
    await page.click('#daysClear');
    check('LL: clear removes end time, timer stats show —', (await txt(page, '#endTime')).trim() === '' && (await txt(page, '#statFarm')) === '—');
    // VIP + persistence
    await page.click('#vip + .vip-check').catch(() => {});
    await page.click('#days2', { timeout: 500 }).catch(() => {});
    await page.click('#days6');
    await page.reload();
    const st = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Lightning')));
    check('LL: state persisted under hs_calc_Lightning', st.crystals === 44 && st.endDays === 6 && st.vip === true, JSON.stringify(st));
    check('LL: state restored after reload', (await page.locator('#crystals').inputValue()) === '44' && await page.locator('#vip').isChecked() && (await txt(page, '#endTime')).includes('11:00'));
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
    const et = await txt(page, '#endTime');
    check('CH: end time is 11:00 (Moscow): ' + et.trim(), / 11:00 /.test(et));
    await page.reload();
    const st = JSON.parse(await page.evaluate(() => localStorage.getItem('hs_calc_Crystal')));
    check('CH: one key hs_calc_Crystal holds type+progress', st.type === '20' && st.crystals === 3795, JSON.stringify(st));
    check('CH: no JS errors', errs.length === 0, errs.join('|'));
    await ctx.close();
  }
  // DST / "nearest 11:00": the page clock is set with page.clock, the check goes through the real UI
  {
    const cases = [
      ['Europe/Helsinki', '2026-03-25T12:00:00+02:00', 6, '01.04.2026 11:00'], // clocks go forward on Mar 29
      ['Europe/Helsinki', '2026-10-22T12:00:00+03:00', 6, '29.10.2026 11:00'], // clocks go back on Oct 25 (12:00 → count from tomorrow)
      ['Europe/Helsinki', '2026-11-28T09:00:00+02:00', 0, '28.11.2026 11:00'], // before 11:00 → today
      ['Europe/Helsinki', '2026-11-28T11:00:00+02:00', 0, '29.11.2026 11:00'], // exactly 11:00 → tomorrow
      ['Europe/Moscow',   '2026-03-25T12:00:00+03:00', 6, '01.04.2026 11:00'],
      ['Europe/Moscow',   '2026-10-22T12:00:00+03:00', 6, '29.10.2026 11:00'],
    ];
    for (const [tz, now, days, expected] of cases) {
      const { ctx, page } = await mk(tz);
      await page.clock.install({ time: new Date(now) });
      await page.goto('http://localhost:8765/lightning-lane-calc.html');
      await page.click(days === 0 ? '#days0' : '#days6');
      const shown = (await txt(page, '#endTime')).trim();
      check(`clock ${tz} ${now.slice(0, 16)} +${days}d → ${shown.slice(0, 16)}`, shown.startsWith(expected), `expected ${expected}`);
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
  await browser.close(); sNew.close(); sOld.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
})();

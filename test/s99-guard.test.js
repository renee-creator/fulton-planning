'use strict';
// TREE's startup guard (December 23, 2026). A browser that can run TREE never sees it. When one of TREE's two scripts
// cannot be read or stops before its end, the page says so in plain words in place of a heading and nothing more, keeps
// everything on the device, offers Reload TREE and Observe TREE, and tells the program watch which browser it was.
// Every script TREE serves is also read by the engine the tests run in, so a piece of syntax an engine cannot read is
// found before a release. Run with TREE_BROWSER=webkit for Safari's engine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser } = require('./fixture.js');
const makeWatch = require('../watch.js');
const ROOT = path.join(__dirname, '..');
const GUARD = fs.readFileSync(path.join(ROOT, 'src', 'guard.html'), 'utf8');
const guardJs = GUARD.replace(/^<script>\n?/, '').replace(/<\/script>\s*$/, '');

test('the guard is written in the oldest form of the language and touches nothing kept on the device', async t => {
  // no arrow, no template text, no const or let, no async, no optional chaining, no spread, no class, no default values
  const code = guardJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  for (const [re, what] of [[/=>/, 'an arrow'], [/`/, 'template text'], [/\b(const|let)\s/, 'const or let'], [/\basync\b|\bawait\b/, 'async'], [/\?\.|\?\?/, 'optional chaining'], [/\.\.\./, 'spread'], [/\bclass\s/, 'a class']])
    assert.ok(!re.test(code), 'the guard uses ' + what);
  let acorn = null; try { acorn = require('acorn'); } catch (e) {}
  if (acorn) acorn.parse(guardJs, { ecmaVersion: 5 }); else t.diagnostic('acorn is not installed here, so the guard was checked by pattern only');
  // it removes and clears nothing: no storage is cleared, no database deleted, no key removed
  assert.ok(!/removeItem|\.clear\(|deleteDatabase|indexedDB|caches\b|unregister/.test(code), 'the guard never clears anything on the device');
  assert.deepStrictEqual([...code.matchAll(/lsSet\('([^']+)'/g)].map(m => m[1]), ['tree-boot'], 'the one thing it writes is the stage marker');
  // the built page carries it first, ahead of every other script
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.strictEqual(fs.readFileSync(path.join(ROOT, 'tree.html'), 'utf8'), page);
  const body = page.slice(page.indexOf('<body>'));
  assert.ok(body.indexOf('<script>') === body.indexOf(GUARD.trim().slice(0, 40)) && body.indexOf('window.TREE_GUARD = {') > 0 && body.indexOf('window.TREE_GUARD = {') < body.indexOf('"use strict"'), 'the guard is the first script in the page');
  assert.strictEqual(page.split('TREE_GUARD.parts.shim=1').length, 2); assert.strictEqual(page.split('TREE_GUARD.parts.app=1').length, 2);
});

test('a stopped start reaches the program watch as a finding the first time', async () => {
  let t = Date.parse('2026-11-04T17:00:00Z');
  const w = makeWatch({ now: () => t, statusLines: () => [], notify: async () => {}, mail: async () => {}, save: () => {}, scrub: x => x.replace(/\bMia\b/g, '[name]') });
  w.load(null);
  w.usage({ boot: { failed: true, part: 'program', browser: 'Safari 14', what: "Unexpected token '?' near Mia" } }, 'Ann');
  const f = w.findings().find(x => x.kind === 'bootfail');
  assert.ok(f, 'one report is a finding'); assert.strictEqual(f.title, 'TREE could not start on a device');
  assert.match(JSON.stringify(f), /Safari 14/); assert.match(f.text, /The program did not start\. The browser said Unexpected token/);
  assert.ok(!JSON.stringify(f).includes('Mia') && !JSON.stringify(f).includes('Ann'), 'no name is kept');
  assert.ok(Array.isArray(f.plan) && f.plan.length >= 2);
  // an opening that worked is not a failure
  w.usage({ boot: { opened: true, browser: 'Chrome 131', tries: 0 } }, 'Bea');
  assert.strictEqual(w.findings().filter(x => x.kind === 'bootfail')[0].count, 1);
});

test('TREE\'s startup guard in a browser', async t => {
  const engine = await browser(); if (!engine) { t.skip('Playwright is not installed here'); return; }
  const fx = await start();
  const b = await engine.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const PAGE = fs.readFileSync(path.join(ROOT, 'tree.html'), 'utf8');
  const open = async (opts) => {
    const o = opts || {}; const j = o.signedIn === false ? null : await fx.login('Ann', '1357');
    const ctx = await b.newContext({ viewport: { width: 390, height: 800 } }); const p = await ctx.newPage();
    const errors = [], told = [], opened = []; p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => { if (/\/api\/watch\/usage/.test(r.url())) { try { const d = JSON.parse(r.postData() || '{}'); if (d.boot && d.boot.failed) told.push(d.boot); else if (d.boot && d.boot.opened) opened.push(d.boot); } catch (e) {} } });
    if (j) await p.addInitScript(([tk, n]) => { localStorage.setItem('fp-token', tk); localStorage.setItem('fp-name', n); localStorage.setItem('tree.kept-thing', 'an educator\'s words waiting'); }, [j.token, j.name]);
    if (o.page) await p.route(u => /\/tree\.html/.test(u.pathname), r => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: o.page }));
    if (o.block) await p.route(o.block, r => r.abort());
    await p.goto(fx.page); await p.waitForLoadState('domcontentloaded'); await p.waitForTimeout(o.wait || 1500);
    return { p, errors, told, opened, close: () => ctx.close() };
  };
  const guardText = p => p.evaluate(() => { const g = document.getElementById('tree-guard'); return g ? g.innerText : ''; });

  await t.test('a browser that runs TREE never sees the guard, signed in or at the sign-in screen', async () => {
    const s = await open(); await s.p.waitForFunction(() => typeof goView === 'function' && window.FP_NAME && window.FP_NAME(), null, { timeout: 15000 });
    assert.deepStrictEqual(await s.p.evaluate(() => [window.TREE_GUARD.done, window.TREE_GUARD.shown, !!document.getElementById('tree-guard')]), [true, false, false]);
    assert.deepStrictEqual(s.told, []); assert.deepStrictEqual(s.errors, []); await s.close();
    const s2 = await open({ signedIn: false }); await s2.p.waitForSelector('#gate:not([hidden]) #gate-name', { timeout: 15000 });
    assert.deepStrictEqual(await s2.p.evaluate(() => [window.TREE_GUARD.done, window.TREE_GUARD.shown]), [true, false]); await s2.close();
  });

  await t.test('a program the browser cannot read becomes a page that says so, with everything on the device kept', async () => {
    // one piece of syntax no engine reads is set into TREE's program, the way an unsupported piece reads to an old browser
    const marker = '<script>\n/* ---------- Program data'; assert.strictEqual(PAGE.split(marker).length, 2);
    const s = await open({ page: PAGE.replace(marker, marker.replace('<script>\n', '<script>\nvar treeTest = 1 ?. ?? 2 @;\n')) });
    await s.p.waitForSelector('#tree-guard', { timeout: 10000 });
    const text = await guardText(s.p);
    assert.match(text, /TREE could not start on this device/); assert.match(text, /Part of TREE did not load, or this browser is too old to run it\./);
    assert.match(text, /Anything waiting to be saved on this device is kept\./); assert.match(text, /Reload TREE/); assert.match(text, /Open Observe TREE to keep an observation/);
    assert.ok(!/[:—]/.test(text), 'plain sentences');
    assert.strictEqual(await s.p.evaluate(() => document.getElementById('tree-guard-observe').getAttribute('href')), 'observe.html');
    // the page behind is covered, so the heading alone is never what an educator is left with
    const cover = await s.p.evaluate(() => { const r = document.getElementById('tree-guard').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), getComputedStyle(document.getElementById('tree-guard')).backgroundColor]; });
    assert.deepStrictEqual(cover, [390, 800, 'rgb(255, 255, 255)']);
    // what was on the device is still there, and the stage marker is the one thing added
    const kept = await s.p.evaluate(() => ({ token: !!localStorage.getItem('fp-token'), thing: localStorage.getItem('tree.kept-thing'), boot: JSON.parse(localStorage.getItem('tree-boot')) }));
    assert.strictEqual(kept.token, true); assert.strictEqual(kept.thing, 'an educator\'s words waiting'); assert.ok(kept.boot && ['script', 'health', 'records', 'draw'].includes(kept.boot.stage), 'the opening is left marked as one that did not finish');
    // the program watch is told once, with the browser's family and main version and what the browser said
    await s.p.waitForTimeout(2500);
    // the records arrived meanwhile, and the opening is still not counted as one that worked
    assert.ok(await s.p.evaluate(() => !!JSON.parse(localStorage.getItem('tree-boot'))), 'the marker stays after the records arrive');
    assert.strictEqual(s.opened.length, 0, 'no working opening is counted for this browser');
    assert.strictEqual(s.told.length, 1); assert.strictEqual(s.told[0].part, 'program'); assert.match(s.told[0].browser, /^[A-Za-z]{2,12}( \d{1,3})?$/); assert.ok(s.told[0].what.length > 3, 'what the browser said, ' + s.told[0].what);
    await s.close();
  });

  await t.test('a sign-in script that stops is said the same way, and with no sign-in nothing is sent anywhere', async () => {
    const at = PAGE.indexOf('/* In our library.'); assert.ok(at > 0);
    const s = await open({ signedIn: false, page: PAGE.slice(0, at) + 'throw new Error("stopped early");\n' + PAGE.slice(at) });
    await s.p.waitForSelector('#tree-guard', { timeout: 10000 });
    assert.match(await guardText(s.p), /TREE could not start on this device/);
    assert.strictEqual(await s.p.evaluate(() => window.TREE_GUARD.parts.shim || 0), 0);
    await s.p.waitForTimeout(600); assert.deepStrictEqual(s.told, [], 'nobody is signed in, so nothing is sent');
    await s.close();
  });

  await t.test('a script file that does not arrive is said too, and Reload TREE opens TREE once it arrives', async () => {
    const s = await open({ block: '**/wording.js*' });
    const shown = await s.p.evaluate(() => !!document.getElementById('tree-guard'));
    const works = await s.p.evaluate(() => typeof goView === 'function' && !!window.TREE_GUARD.parts.app);
    assert.ok(shown !== works, 'either TREE started whole or the guard said it could not, never a heading alone');
    if (shown) { await s.p.unroute('**/wording.js*'); await s.p.click('#tree-guard-reload');
      await s.p.waitForFunction(() => typeof goView === 'function' && window.FP_NAME && window.FP_NAME() && !document.getElementById('tree-guard'), null, { timeout: 20000 }); }
    await s.close();
  });

  await t.test('every script TREE serves is read by this engine', async () => {
    const ctx = await b.newContext(); const p = await ctx.newPage(); await p.goto(fx.page.replace(/tree\.html.*/, 'tree-icons/favicon-32.png')).catch(() => {});
    const files = ['print-kit.js', 'wording.js', 'lens-text.js', 'sitemap.js', 'tree-staff.js', 'tree-grant.js', 'tree-kitchen.js', 'tree-newsletter.js', 'tree-settings.js', 'enroll-forms.js', 'policy-md.js'];
    const inline = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(x => x.length > 2000);
    assert.ok(inline.length >= 3, 'the guard, the sign-in script and the program');
    const obs = fs.readFileSync(path.join(ROOT, 'observe.html'), 'utf8'); const obsInline = [...obs.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(x => x.length > 500);
    const all = [...files.map(f => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]), ...inline.map((x, i) => ['tree.html script ' + (i + 1), x]), ...obsInline.map((x, i) => ['observe.html script ' + (i + 1), x])];
    let read = 0;
    for (const [name, text] of all) {
      // new Function reads the script without running it. A piece the engine cannot read is a SyntaxError here.
      const bad = await p.evaluate(src => { try { new Function(src); return ''; } catch (e) { return e && e.name === 'SyntaxError' ? String(e.message) : ''; } }, text);
      assert.strictEqual(bad, '', name + ' cannot be read by this engine'); read++;
    }
    t.diagnostic(read + ' scripts read by ' + (process.env.TREE_BROWSER || 'chromium') + ' ' + b.version());
    assert.ok(read >= 14); await ctx.close();
  });
});

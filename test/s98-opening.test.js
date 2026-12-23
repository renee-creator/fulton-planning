'use strict';
// December 18, 2026. Opening TREE never waits without end and never shows an empty TREE as if it were the school's.
// The connecting screen stays until the records are here, a records request that fails or arrives cut short is asked
// again, what waits on the device is kept through it, an opening that stopped is told to the program watch by the next
// one, and a sign-in in use is renewed quietly while a changed passcode still ends it. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { start, browser } = require('./fixture.js');
const makeWatch = require('../watch.js');

const SECRET_ENV = 'opening-test-secret-0123456789abcdef';
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const key = crypto.createHash('sha256').update('fulton-planning|session|' + SECRET_ENV, 'utf8').digest();
const token = (n, days, v) => { const body = b64u(JSON.stringify(Object.assign({ n, e: Date.now() + days * 864e5 }, v != null ? { v } : {}))); return body + '.' + b64u(crypto.createHmac('sha256', key).update(body).digest()); };
const read = t => JSON.parse(Buffer.from(t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
const ACCOUNTS = put => put('access/accounts.json', { accounts: [{ name: 'Ann', room: 'West', code: '1357', v: 1 }] });

test('a sign-in in use is renewed before its sixty days end, and a changed passcode still ends it', async t => {
  const fx = await start({ env: { SESSION_SECRET: SECRET_ENV }, more: ACCOUNTS });
  t.after(() => fx.stop());
  const fresh = (await fx.login('Ann', '1357')).token; assert.ok(fresh);
  const a = await fx.as(fresh, '/api/data'); assert.strictEqual(a.status, 200); assert.strictEqual(a.body.token, undefined, 'a new sign-in is not renewed');
  const old = token('Ann', 10, 1);
  const b = await fx.as(old, '/api/data'); assert.strictEqual(b.status, 200); assert.ok(b.body.token && b.body.token !== old, 'a sign-in with ten days left is renewed');
  const s = read(b.body.token); assert.strictEqual(s.n, 'Ann'); assert.strictEqual(s.v, 1, 'the renewed sign-in keeps the account version'); assert.ok(s.e - Date.now() > 59 * 864e5, 'and lasts sixty days again');
  assert.strictEqual((await fx.as(b.body.token, '/api/changes', { since: b.body.rev, bootId: b.body.bootId })).status, 200, 'the renewed sign-in works');
  // a sign-in from before the passcode was changed or cleared carries an older version, and is refused, never renewed
  const stale = await fx.as(token('Ann', 10, 0), '/api/data'); assert.strictEqual(stale.status, 401); assert.strictEqual(stale.body.token, undefined);
  // a sign-in already past its end is refused, never renewed
  assert.strictEqual((await fx.as(token('Ann', -1, 1), '/api/data')).status, 401);
  // someone with no sign-in in TREE is refused
  assert.strictEqual((await fx.as(token('Zed', 10, 1), '/api/data')).status, 401);
});

test('the program watch hears of an opening that stopped, and reads times by their middle', () => {
  let t = Date.parse('2026-12-21T16:00:00Z'); const w = makeWatch({ now: () => t }); w.load(null);
  w.usage({ boot: { stopped: 'records', ms: 42000, tries: 0, browser: 'Safari 16' } }, 'Ann');
  assert.strictEqual(w.findings().filter(f => f.kind === 'bootstop').length, 0, 'once for one person is not yet a finding');
  w.usage({ boot: { stopped: 'records', ms: 9000, tries: 2, browser: 'Safari 16' } }, 'Bea');
  const f = w.findings().find(x => x.kind === 'bootstop'); assert.ok(f, 'twice, or two people, is a finding');
  assert.strictEqual(f.count, 2); assert.strictEqual(f.people, 2); assert.deepStrictEqual(f.where, ['Safari 16']); assert.match(f.plan[0], /school's records were loading/);
  // a page closed at once, a stage TREE does not have and a browser name that is not a family and a number are left out
  w.usage({ boot: { stopped: 'records', ms: 3000, browser: 'Safari 16' } }, 'Cal');
  w.usage({ boot: { stopped: 'signin', ms: 90000, browser: 'Safari 16' } }, 'Cal');
  w.usage({ boot: { stopped: '__proto__', ms: 90000, browser: 'Safari 16' } }, 'Cal');
  w.usage({ boot: { stopped: 'draw', ms: 20000, browser: 'Mozilla/5.0 (Macintosh; Ann Example)' } }, 'Cal');
  const all = w.findings(); assert.strictEqual(all.find(x => x.kind === 'bootstop' && /records/.test(x.text)).count, 2);
  assert.ok(!JSON.stringify(w.snapshot()).includes('Macintosh'), 'a whole browser string is never kept');
  assert.ok(!JSON.stringify(w.snapshot()).includes('Ann'), 'a name is never kept as written');
  // one very long wait among short ones. The middle says what most people met
  for (const ms of [4000, 4200, 4100, 3900, 600000]) w.slow('/photo/abc', ms);
  const s = w.findings().find(x => x.kind === 'slow'); assert.strictEqual(s.median, 4100); assert.ok(s.avg > 100000); assert.match(s.plan[0], /half of those took under 4\.1 seconds/);
  // the server's own counts for the day are added up, and the longest pause is kept as the longest
  // each opening that worked is counted by its browser
  w.usage({ boot: { opened: true, browser: 'Chrome 131' } }, 'Ann'); w.usage({ boot: { opened: true, browser: 'Chrome 131' } }, 'Bea'); w.usage({ boot: { opened: true, browser: 'iOS 15' } }, 'Cal');
  assert.deepStrictEqual(w.view().browsers, { 'Chrome 131': 2, 'iOS 15': 1 });
  w.tally({ asked: 10, drive: 4, loopMaxMs: 30 }); w.tally({ asked: 5, drive: 1, loopMaxMs: 12, 'bad key': 9 });
  assert.deepStrictEqual(w.view().tally, { asked: 15, drive: 5, loopMaxMs: 30 });
  // the next day the samples are let go and the middle is kept
  t += 26 * 3600e3; w.usage({}, 'Ann'); const kept = w.snapshot().history[0]; const it = kept.items.find(i => i.kind === 'slow');
  assert.strictEqual(it.s, undefined); assert.strictEqual(it.p50, 4100); assert.deepStrictEqual(kept.tally, { asked: 15, drive: 5, loopMaxMs: 30 });
});

// a page of TREE signed in as the director, with the records request answered as the test chooses
async function page(fx, b, plan, before) {
  const j = await fx.login('Dee', 'director-pass-1');
  const ctx = await b.newContext({ viewport: { width: 1100, height: 800 } }); const p = await ctx.newPage();
  const seen = { data: 0, usage: [], errors: [] }; p.on('pageerror', e => seen.errors.push(e.message));
  await p.addInitScript(([t, n, extra]) => { localStorage.setItem('fp-token', t); localStorage.setItem('fp-name', n); localStorage.setItem('fp-director', '1'); if (extra && !sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v); } }, [j.token, j.name, before || null]);
  await p.route(u => u.pathname === '/api/data' || u.pathname === '/api/watch/usage', async route => {
    const q = route.request(); if (q.method() !== 'POST') return route.continue();
    if (new URL(q.url()).pathname === '/api/watch/usage') { try { seen.usage.push(JSON.parse(q.postData() || '{}')); } catch (e) {} return route.continue(); }
    const what = plan[seen.data++] || 'ok';
    if (what === 'drop') return route.abort('connectionreset');
    if (what === 'cut') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{"bootId":"x","data":{"plans":' });
    if (what === 'empty') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{}' });
    if (what === 'refuse') return route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{"error":"This sign-in opens Kitchen TREE only."}' });
    if (what === 'hang') return;   // never answered
    return route.continue();
  });
  return { p, seen, token: j.token, close: () => ctx.close() };
}
const gateShown = p => p.evaluate(() => !document.getElementById('gate').hidden);
const waitText = p => p.evaluate(() => (document.getElementById('gate-wait') || {}).textContent || '');
const opened = p => p.waitForFunction(() => document.getElementById('gate').hidden && typeof goView === 'function', null, { timeout: 60000 });

test('a records request that drops, arrives cut short or arrives empty is asked again, behind the connecting screen', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start(); const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  await fx.ready();
  const s = await page(fx, b, ['drop', 'cut', 'empty', 'ok']);
  await s.p.goto(fx.page);
  await s.p.waitForFunction(() => /trying again/.test((document.getElementById('gate-wait') || {}).textContent || ''), null, { timeout: 20000 });
  assert.ok(await gateShown(s.p), 'the connecting screen stays while the records are asked for again');
  assert.ok(!(await s.p.evaluate(() => document.body.innerText.includes('Saving on this device'))), 'TREE never says Saving on this device here');
  await opened(s.p);
  assert.strictEqual(s.seen.data, 4, 'three failed answers, then the records');
  assert.ok(await s.p.evaluate(() => document.getElementById('conn').textContent.includes('school')), 'and TREE is joined to the school\'s records');
  assert.strictEqual(await s.p.evaluate(() => localStorage.getItem('tree-boot')), null, 'a finished opening leaves no marker');
  await s.p.waitForTimeout(800);
  const told = s.seen.usage.find(u => u.boot); assert.ok(told, 'the program watch hears the records needed more tries'); assert.strictEqual(told.boot.tries, 3); assert.match(told.boot.browser, /^[A-Za-z]+ \d+$/);
  assert.deepStrictEqual(s.seen.errors, []);
});

test('a save waiting on the device is kept through a failed opening and sent once TREE opens', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start(); const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  await fx.ready();
  const s = await page(fx, b, ['ok', 'drop', 'drop', 'ok']);
  await s.p.goto(fx.page); await opened(s.p);
  // a save is left waiting in the device's own store, as it is when the connection drops as someone keeps their work
  await s.p.evaluate(() => new Promise((ok, no) => { const q = indexedDB.open('tree-saves', 1); q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains('s')) q.result.createObjectStore('s', { keyPath: 'sid' }); };
    q.onsuccess = () => { const tx = q.result.transaction('s', 'readwrite'); tx.objectStore('s').put({ sid: 'sopeningtest1', who: 'dee', op: 'set', kind: 'slides', id: 'openingtest', extra: { data: { title: 'Kept through a failed opening', updatedAt: Date.now() } }, at: Date.now(), n: 1, sent: 0, failed: Date.now() }); tx.oncomplete = ok; tx.onerror = no; }; q.onerror = no; }));
  await s.p.reload();
  await s.p.waitForFunction(() => /trying again/.test((document.getElementById('gate-wait') || {}).textContent || ''), null, { timeout: 20000 });
  await opened(s.p);
  let doc = null; for (let i = 0; i < 40 && !doc; i++) { await new Promise(r => setTimeout(r, 500)); const d = await fx.as(s.token, '/api/data'); doc = d.body.data && d.body.data.slides && d.body.data.slides.openingtest; }
  assert.ok(doc && doc.title === 'Kept through a failed opening', 'the waiting save reached the records');
});

test('an opening that stopped is told by the next one, a refusal says why, and a request with no answer is given up and asked again', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start(); const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  await fx.ready();
  // the last opening on this device stopped half a minute into loading the records
  // one reading of the clock, so the half minute is exact whichever millisecond the test runs in
  const t0 = Date.now(); const marker = JSON.stringify({ stage: 'records', at: t0 - 90000, last: t0 - 60000 });
  const s = await page(fx, b, ['ok'], { 'tree-boot': marker });
  await s.p.goto(fx.page); await opened(s.p); await s.p.waitForTimeout(800);
  const told = s.seen.usage.find(u => u.boot); assert.ok(told); assert.strictEqual(told.boot.stopped, 'records'); assert.strictEqual(told.boot.ms, 30000); assert.strictEqual(told.boot.tries, 0);
  assert.deepStrictEqual(Object.keys(told.boot).sort(), ['browser', 'ms', 'opened', 'stopped', 'tries'], 'nothing else is sent');
  await s.close();
  // a refusal with a reason is said on the connecting screen, with a way to sign in as someone else, and not asked again
  const r = await page(fx, b, ['refuse']);
  await r.p.goto(fx.page);
  await r.p.waitForFunction(() => /Kitchen TREE only/.test((document.getElementById('gate-wait') || {}).textContent || ''), null, { timeout: 20000 });
  assert.ok(await gateShown(r.p)); assert.ok(await r.p.evaluate(() => !!document.getElementById('gate-out') && !!document.getElementById('gate-reload')));
  await r.p.waitForTimeout(3000); assert.strictEqual(r.seen.data, 1, 'a refusal is not asked again');
  assert.ok(!(await r.p.evaluate(() => document.getElementById('conn').textContent.includes('Saving on this device'))));
  await r.close();
  // a request the server never answers is given up after its limit, and the next try opens TREE
  const h = await page(fx, b, ['hang', 'ok']);
  await h.p.goto(fx.page);
  await h.p.waitForFunction(() => /Opening the school's records/.test((document.getElementById('gate-wait') || {}).textContent || ''), null, { timeout: 10000 });
  await h.p.waitForFunction(() => /trying again/.test((document.getElementById('gate-wait') || {}).textContent || ''), null, { timeout: 40000 });
  await opened(h.p); assert.strictEqual(h.seen.data, 2);
});

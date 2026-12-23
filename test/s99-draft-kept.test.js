'use strict';
// When a device will not keep a copy of unsent work (December 23, 2026). A phone or tablet can refuse to store a draft,
// most often one with a photo, in a private browsing window or with its storage full. TREE used to say Saved on this
// phone all the same, and the draft was never sent again and was lost when the page closed. Now a refused photo is kept
// as text. If the device still keeps nothing, TREE and Observe TREE say so in plain words, keep the work in the open
// page, send it from there once, ask before the page closes, and tell the program watch by count and browser only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');
const makeWatch = require('../watch.js');
const PHOTO = fs.readFileSync(path.join(__dirname, '..', 'post_photo.jpg'));
const NOTE = 'Saved on this phone, it will send when you are connected';
const LOOSE = 'This device could not save a copy. Keep TREE open until it sends.';
const LOOSE_OBS = 'This phone could not save a copy. Keep Observe TREE open until it is sent.';

// a device that stores words and refuses photos, the way a private browsing window does
const refusePhotos = () => { const put = IDBObjectStore.prototype.put; const has = v => v instanceof Blob || (v && typeof v === 'object' && Object.values(v).some(x => x instanceof Blob || (x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).some(y => y instanceof Blob))));
  IDBObjectStore.prototype.put = function (v, k) { if (has(v)) throw new DOMException('Error preparing Blob/File data to be stored in object store', 'DataCloneError'); return arguments.length > 1 ? put.call(this, v, k) : put.call(this, v); }; };
// a device that stores nothing at all, the way one with no storage left does
const refuseAll = () => { IDBObjectStore.prototype.put = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; };

test('the program watch counts a device that would not keep a copy', async () => {
  let t = Date.parse('2026-11-04T17:00:00Z');
  const w = makeWatch({ now: () => t, statusLines: () => [], notify: async () => {}, mail: async () => {}, save: () => {}, scrub: x => x });
  w.load(null);
  w.usage({ draft: { loose: 1, text: 0, browser: 'iOS 17' } }, 'Ann');
  const f = w.findings().find(x => x.kind === 'draftloose');
  assert.ok(f, 'one device that kept nothing is a finding'); assert.strictEqual(f.title, 'A device would not save a copy of unsent work'); assert.strictEqual(f.severity, 'medium');
  assert.match(JSON.stringify(f), /iOS 17/); assert.ok(!JSON.stringify(f).includes('Ann'), 'no name is kept'); assert.ok(f.plan.length >= 2);
  // a photo kept as text lost nothing, so it is only counted until it happens five times
  for (let i = 0; i < 4; i++) w.usage({ draft: { loose: 0, text: 1, browser: 'iOS 17' } }, 'Bea');
  assert.ok(!w.findings().some(x => x.kind === 'drafttext'));
  w.usage({ draft: { loose: 0, text: 1, browser: 'iOS 17' } }, 'Bea');
  assert.strictEqual(w.findings().find(x => x.kind === 'drafttext').severity, 'low');
});

test('TREE and a device that will not keep a copy', async t => {
  const engine = await browser(); if (!engine) { t.skip('Playwright is not installed here'); return; }
  const fx = await start();
  const b = await engine.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const records = (kind, words) => { const d = path.join(fx.dir, kind); if (!fs.existsSync(d)) return []; return fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))).filter(x => !words || JSON.stringify(x).includes(words)); };
  const originals = () => (fs.existsSync(path.join(fx.dir, 'originals')) ? fs.readdirSync(path.join(fx.dir, 'originals')).length : 0);
  const note = p => p.evaluate(() => { const el = document.getElementById('draftnote'); return !!el && !el.hidden && el.offsetParent !== null ? el.textContent : ''; });
  const leaving = p => p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
  const toasts = p => p.evaluate(() => { window.__toasts = []; const real = toast; toast = (m, ...r) => { window.__toasts.push(String(m)); return real(m, ...r); }; });
  const keepOffline = async (s, words) => {
    // the server cannot be reached from before the photo is chosen, so the photo itself has to wait on the device.
    // (Safari's test engine cannot prepare a photo with its own offline switch on, so the server's addresses are cut instead.)
    await s.p.evaluate(() => document.querySelector('#newnotice').click()); await s.p.waitForSelector('#nf-noticed');
    await s.p.route('**/api/original', r => r.abort()); await s.p.route('**/api/write', r => r.abort());
    await s.p.setInputFiles('#nf-photo', { name: 'pond.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await s.p.waitForSelector('.nf-photo img', { timeout: 15000 }); await s.p.waitForSelector('#nf-save:not([disabled])', { timeout: 15000 });
    await s.p.fill('#nf-noticed', words); await toasts(s.p);
    await s.p.click('#nf-save'); await s.p.waitForTimeout(1500);
  };
  const backOnline = async s => { await s.p.unroute('**/api/original'); await s.p.unroute('**/api/write'); for (let i = 0; i < 6 && (await note(s.p)); i++) { await s.p.evaluate(() => window.dispatchEvent(new Event('online'))); await s.p.waitForTimeout(2500); } await new Promise(r => setTimeout(r, 1500)); };
  const sent = [];
  const withDevice = async (name, device) => { const s = await signedIn(fx, b, name, '1357', 390); if (device) await s.p.evaluate(device);
    s.p.on('request', r => { if (/\/api\/watch\/usage/.test(r.url())) { try { const d = JSON.parse(r.postData() || '{}'); if (d.draft) sent.push(d.draft); } catch (e) {} } }); return s; };

  await t.test('a device that refuses photos keeps the photo as text, so Saved on this phone is true', async () => {
    const s = await withDevice('Ann', refusePhotos); const before = originals();
    await keepOffline(s, 'Lark carried the bucket to the bean house.');
    assert.strictEqual(await note(s.p), NOTE);
    const st = await s.p.evaluate(async () => { const raw = await draftTx('readonly', x => x.getAll()); const mine = await draftMine(); const o = mine.find(r => r.kind === 'obs');
      return { raw: (raw || []).filter(r => r.kind === 'obs').map(r => ({ text: typeof r.blobText === 'string' && r.blobText.slice(0, 22), blob: r.blob instanceof Blob })), back: o && o.blob instanceof Blob ? o.blob.size : 0, type: o && o.blob && o.blob.type, loose: draftLoose.size, toasts: window.__toasts }; });
    assert.strictEqual(st.raw.length, 1, 'the device holds the draft'); assert.strictEqual(st.raw[0].text, 'data:image/jpeg;base64', 'with its photo as text'); assert.strictEqual(st.raw[0].blob, false);
    assert.ok(st.back > 10000 && st.type === 'image/jpeg', 'read back, the photo is a photo again, ' + st.back + ' bytes'); assert.strictEqual(st.loose, 0);
    assert.ok(st.toasts.includes(NOTE) && !st.toasts.includes(LOOSE));
    assert.strictEqual(await leaving(s.p), false, 'the device has it, so closing the page is not stopped');
    assert.strictEqual(records('notices', 'Lark carried the bucket').length, 0);
    await backOnline(s);
    const recs = records('notices', 'Lark carried the bucket');
    assert.strictEqual(recs.length, 1, 'sent once'); assert.ok(recs[0].photo && recs[0].photo.id && !recs[0].photo.pending && !recs[0].photo.data, 'with its photo');
    assert.strictEqual(originals() - before, 2, 'the photo and its small copy, each kept once');
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'obs').length)), 0, 'nothing is left waiting');
    // the photo that reached the records is the one chosen
    const file = fs.readdirSync(path.join(fx.dir, 'originals')).find(f => f.includes(recs[0].photo.id) || recs[0].photo.id.includes(f.replace(/\.[^.]+$/, '')));
    assert.ok(file, 'the photo is in the records under its id');
    const bytes = fs.readFileSync(path.join(fx.dir, 'originals', file)); assert.ok(bytes.length > 10000 && bytes[0] === 0xFF && bytes[1] === 0xD8, 'a whole JPEG, ' + bytes.length + ' bytes');
    await s.p.evaluate(() => uxSend()); await s.p.waitForTimeout(500);
    assert.ok(sent.some(d => d.text >= 1 && d.loose === 0 && /^[A-Za-z]{2,12}( \d{1,3})?$/.test(d.browser)), 'the program watch is told a photo was kept as text');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('a device that keeps nothing is told so in plain words, and the work is sent once from the open page', async () => {
    sent.length = 0; const s = await withDevice('Ann', refuseAll); const before = originals();
    await keepOffline(s, 'Wren poured water down the slide.');
    assert.strictEqual(await note(s.p), LOOSE, 'the note never says Saved on this phone');
    const st = await s.p.evaluate(() => ({ loose: draftLoose.size, stored: 0, cls: document.getElementById('draftnote').classList.contains('loose'), toasts: window.__toasts, main: document.querySelector('#main').innerText,
      color: getComputedStyle(document.getElementById('draftnote')).color, danger: (() => { const x = document.createElement('span'); x.style.color = 'var(--danger)'; document.body.append(x); const c = getComputedStyle(x).color; x.remove(); return c; })() }));
    assert.strictEqual(st.loose, 1); assert.ok(st.cls); assert.strictEqual(st.color, st.danger, 'it stands out');
    assert.ok(st.toasts.includes(LOOSE) && !st.toasts.includes(NOTE), 'the message on keeping says the same, ' + JSON.stringify(st.toasts));
    assert.ok(!st.main.includes(NOTE), 'nowhere on the page says Saved on this phone');
    assert.ok(!/[:—]/.test(LOOSE));
    assert.strictEqual(await s.p.evaluate(() => draftTx('readonly', x => x.getAll()).then(a => (Array.isArray(a) ? a : []).filter(r => r.kind === 'obs').length)), 0, 'the device holds nothing');
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'obs').length)), 1, 'the open page still holds it, to send');
    assert.strictEqual(await leaving(s.p), true, 'closing the page is asked about first');
    assert.strictEqual(records('notices', 'Wren poured water').length, 0);
    await backOnline(s);
    const recs = records('notices', 'Wren poured water');
    assert.strictEqual(recs.length, 1, 'sent once'); assert.ok(recs[0].photo && recs[0].photo.id && !recs[0].photo.pending, 'with its photo');
    assert.strictEqual(originals() - before, 2);
    assert.strictEqual(await note(s.p), ''); assert.strictEqual(await s.p.evaluate(() => draftLoose.size), 0); assert.strictEqual(await leaving(s.p), false);
    // later turns send nothing more
    await s.p.evaluate(() => window.dispatchEvent(new Event('online'))); await s.p.waitForTimeout(2000);
    assert.strictEqual(records('notices', 'Wren poured water').length, 1);
    await s.p.evaluate(() => uxSend()); await s.p.waitForTimeout(500);
    assert.ok(sent.some(d => d.loose >= 1), 'the program watch is told');
    assert.ok(sent.every(d => Object.keys(d).sort().join() === 'browser,loose,text'), 'by count and browser only');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('a device that keeps drafts as it should sees and sends exactly what it did before', async () => {
    sent.length = 0; const s = await withDevice('Bea', null);
    await keepOffline(s, 'Finch found a feather by the gate.');
    assert.strictEqual(await note(s.p), NOTE);
    const st = await s.p.evaluate(async () => ({ loose: draftLoose.size, raw: ((await draftTx('readonly', x => x.getAll())) || []).filter(r => r.kind === 'obs').length, toasts: window.__toasts }));
    assert.strictEqual(st.loose, 0); assert.strictEqual(st.raw, 1); assert.ok(st.toasts.includes(NOTE) && !st.toasts.includes(LOOSE));
    assert.strictEqual(await leaving(s.p), false);
    await backOnline(s);
    assert.strictEqual(records('notices', 'Finch found a feather').length, 1);
    await s.p.evaluate(() => uxSend()); await s.p.waitForTimeout(500);
    // Safari's test engine refuses photos by itself, so there a photo kept as text is told. No engine is told of a device keeping nothing.
    assert.ok(!sent.some(d => d.loose), 'nothing is told of a device that kept its drafts');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('Observe TREE says the same on a phone that keeps nothing, and sends the observation once', async () => {
    const j = await fx.login('Ann', '1357');
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await ctx.newPage(); const errors = []; p.on('pageerror', e => errors.push(e.message));
    const told = []; p.on('request', r => { if (/\/api\/watch\/usage/.test(r.url())) { try { const d = JSON.parse(r.postData() || '{}'); if (d.draft) told.push(d.draft); } catch (e) {} } });
    await p.addInitScript(([tk, n]) => { localStorage.setItem('fp-token', tk); localStorage.setItem('fp-name', n); }, [j.token, j.name]);
    await p.addInitScript(refuseAll);
    await p.goto(`http://localhost:${fx.web}/observe.html?server=${fx.api}`); await p.waitForSelector('#f-noticed');
    await p.setInputFiles('#f-photo', { name: 'pond.jpg', mimeType: 'image/jpeg', buffer: PHOTO }); await p.waitForSelector('.photo img', { timeout: 15000 });
    await p.fill('#f-noticed', 'Robin sorted the acorns by size.'); await p.waitForTimeout(400);
    await ctx.setOffline(true); await p.click('#f-keep'); await p.waitForTimeout(1200);
    const status = await p.textContent('#status');
    assert.ok(status.includes(LOOSE_OBS), 'the status says the phone kept no copy, ' + status); assert.ok(!/Saved on this phone/.test(status));
    const waiting = await p.evaluate(() => (document.querySelector('#waiting') || {}).innerText || '');
    assert.ok(waiting.includes(LOOSE_OBS) && !/saved on this phone/i.test(waiting), waiting);
    assert.strictEqual(await p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), true);
    assert.strictEqual(records('notices', 'Robin sorted the acorns').length, 0);
    await ctx.setOffline(false); for (let i = 0; i < 6 && !records('notices', 'Robin sorted the acorns').length; i++) { await p.evaluate(() => window.dispatchEvent(new Event('online'))); await p.waitForTimeout(2500); }
    await new Promise(r => setTimeout(r, 2000));
    const recs = records('notices', 'Robin sorted the acorns');
    assert.strictEqual(recs.length, 1, 'sent once'); assert.ok(recs[0].photo && recs[0].photo.id, 'with its photo');
    await p.evaluate(() => window.dispatchEvent(new Event('online'))); await p.waitForTimeout(2500);
    assert.strictEqual(records('notices', 'Robin sorted the acorns').length, 1);
    assert.ok(told.some(d => d.loose === 1), 'the program watch is told'); assert.deepStrictEqual(errors, []); await ctx.close();
  });

  await t.test('Observe TREE on a phone that refuses photos keeps the photo as text and says Saved on this phone', async () => {
    const j = await fx.login('Bea', '1357');
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await ctx.newPage(); const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.addInitScript(([tk, n]) => { localStorage.setItem('fp-token', tk); localStorage.setItem('fp-name', n); }, [j.token, j.name]);
    await p.addInitScript(refusePhotos);
    await p.goto(`http://localhost:${fx.web}/observe.html?server=${fx.api}`); await p.waitForSelector('#f-noticed');
    await p.setInputFiles('#f-photo', { name: 'pond.jpg', mimeType: 'image/jpeg', buffer: PHOTO }); await p.waitForSelector('.photo img', { timeout: 15000 });
    await p.fill('#f-noticed', 'Jay built a ramp for the marbles.'); await p.waitForTimeout(400);
    await ctx.setOffline(true); await p.click('#f-keep'); await p.waitForTimeout(1200);
    assert.match(await p.textContent('#status'), /Saved on this phone/);
    const held = await p.evaluate(() => new Promise(ok => { const q = indexedDB.open('observe-tree', 1); q.onsuccess = () => { const st = q.result.transaction('kv', 'readonly').objectStore('kv'); const k = st.getAllKeys(), v = st.getAll();
      v.onsuccess = () => ok(k.result.map((key, i) => String(key).split('|')[0] + (v.result[i] && typeof v.result[i].__photoText === 'string' ? ' as text' : v.result[i] instanceof Blob ? ' as photo' : ''))); }; }));
    assert.ok(held.includes('out'), 'the phone holds the observation, ' + held.join(', ')); assert.ok(held.includes('blob as text'), 'and its photo as text, ' + held.join(', '));
    assert.strictEqual(await p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), false, 'closing the page is not stopped');
    await ctx.setOffline(false); for (let i = 0; i < 6 && !records('notices', 'Jay built a ramp').length; i++) { await p.evaluate(() => window.dispatchEvent(new Event('online'))); await p.waitForTimeout(2500); }
    await new Promise(r => setTimeout(r, 2000));
    const recs = records('notices', 'Jay built a ramp'); assert.strictEqual(recs.length, 1); assert.ok(recs[0].photo && recs[0].photo.id, 'with its photo');
    assert.deepStrictEqual(errors, []); await ctx.close();
  });
});

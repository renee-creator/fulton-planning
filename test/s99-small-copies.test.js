'use strict';
// Small copies first (December 23, 2026). Lists and cards show the 640 pixel copy of a photo. A photo drawn larger than
// that copy can fill is replaced by the server's 1200 pixel copy. A copy that cannot load gives way to the next, ending
// with the original. A screen sent to the printer takes the larger copies, and a photo opened by itself is the original.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');
const PHOTO = fs.readFileSync(path.join(__dirname, '..', 'post_photo.jpg'));   // 1080 by 1350

test('Small copies first in lists and cards', async t => {
  const engine = await browser(); if (!engine) { t.skip('Playwright is not installed here'); return; }
  const fx = await start();
  const b = await engine.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Ann', '1357', 1280);
  const asked = []; s.p.on('request', r => { const u = r.url(); if (/\/(photo|original)\//.test(u)) asked.push(u); });
  // an observation with a photo is kept the ordinary way, which keeps the original and its small copy
  await s.p.evaluate(() => document.querySelector('#newnotice').click()); await s.p.waitForSelector('#nf-noticed');
  await s.p.setInputFiles('#nf-photo', { name: 'pond.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
  await s.p.waitForSelector('.nf-photo img', { timeout: 15000 }); await s.p.waitForSelector('#nf-save:not([disabled])', { timeout: 15000 });
  await s.p.fill('#nf-noticed', 'Wren held the frog gently.'); await s.p.click('#nf-save');
  await s.p.waitForFunction(() => [...notices.values()].some(n => /Wren held/.test(n.noticed || '') && n.photo && n.photo.id && n.photo.thumb && !n.photo.pending), null, { timeout: 20000 });
  const ids = await s.p.evaluate(() => { const n = [...notices.values()].find(n => /Wren held/.test(n.noticed || '')); nPreview.delete(n.id); window.FP_PHOTO_SIZES = [1200, 1920]; photoBad.clear(); return { n: n.id, photo: n.photo.id, thumb: n.photo.thumb, w: n.photo.w, h: n.photo.h }; });
  assert.ok(ids.photo && ids.thumb && ids.photo !== ids.thumb);
  const draw = (css) => s.p.evaluate(async ([id, css]) => { const n = notices.get(id); document.querySelectorAll('.t-probe').forEach(x => x.remove());
    const im = document.createElement('img'); im.className = 't-probe'; im.style.cssText = 'position:fixed;left:0;top:0;z-index:9;' + css; im.src = photoThumb(n); document.body.append(im);
    await new Promise(ok => { im.addEventListener('load', ok, { once: true }); im.addEventListener('error', ok, { once: true }); }); return im.src; }, [ids.n, css]);
  const probe = () => s.p.evaluate(() => { const im = document.querySelector('.t-probe'); return { src: im.src, w: im.naturalWidth, h: im.naturalHeight }; });

  await t.test('the address a list uses is the small copy, and the photo opened by itself is the original', async () => {
    const u = await s.p.evaluate(id => [photoThumb(notices.get(id)), photoSrc(notices.get(id))], ids.n);
    assert.ok(u[0].includes('/original/' + encodeURIComponent(ids.thumb)), 'the list address is the small copy, ' + u[0]);
    assert.ok(u[1].includes('/original/' + encodeURIComponent(ids.photo)), 'the photo by itself is the original');
  });

  await t.test('a photo drawn small stays the small copy, 640 on the long side, and the larger copy is never asked for', async () => {
    asked.length = 0;
    await draw('width:240px;height:240px;object-fit:cover'); await s.p.waitForTimeout(1200);
    const p = await probe();
    assert.strictEqual(Math.max(p.w, p.h), 640); assert.ok(p.src.includes(encodeURIComponent(ids.thumb)));
    assert.ok(!asked.some(u => /\/photo\//.test(u)), 'no 1200 pixel copy was asked for');
    assert.ok(!asked.some(u => u.includes('/original/' + encodeURIComponent(ids.photo))), 'the original was not asked for');
  });

  await t.test('a photo drawn large is replaced by the 1200 pixel copy once that copy has arrived', async () => {
    const first = await draw('width:900px');
    assert.ok(first.includes(encodeURIComponent(ids.thumb)), 'the small copy shows first');
    await s.p.waitForFunction(() => /\/photo\//.test(document.querySelector('.t-probe').src) && document.querySelector('.t-probe').naturalWidth > 640, null, { timeout: 15000 });
    const p = await probe();
    assert.match(p.src, /\/photo\/[^?]+\?w=1200/); assert.ok(Math.max(p.w, p.h) > 640 && Math.max(p.w, p.h) <= 1350, 'sharper than the small copy, ' + p.w + ' by ' + p.h);
  });

  await t.test('the observations list in TREE shows the small copy', async () => {
    await s.p.evaluate(() => goView('moments')); await s.p.waitForSelector('#main img', { timeout: 10000 }); await s.p.waitForTimeout(1500);
    const imgs = await s.p.evaluate(th => [...document.querySelectorAll('#main img')].filter(im => im.src.includes(th) || /\/photo\//.test(im.src)).map(im => ({ src: im.src, w: im.naturalWidth, h: im.naturalHeight, cw: im.clientWidth, ch: im.clientHeight })), encodeURIComponent(ids.thumb));
    assert.ok(imgs.length >= 1, 'the photo is in the list');
    for (const im of imgs) { const stretched = Math.max(im.cw / im.w, im.ch / im.h) > 1.25;
      assert.ok(stretched || Math.max(im.w, im.h) <= 640, 'a photo drawn within its small copy stays the small copy'); }
  });

  await t.test('a small copy that cannot load is asked again once, then gives way to the 1200 pixel copy', async () => {
    // a browser that already holds a photo shows it without asking again, so each address here is one it has not seen
    await s.p.evaluate(() => { photoBad.clear(); const o = window.__origUrl = window.__origUrl || window.FP_ORIGINAL_URL; window.FP_ORIGINAL_URL = id => o(id) + '&fresh=a'; }); let tries = 0;
    const pat = '**/original/' + encodeURIComponent(ids.thumb) + '*';
    await s.p.route(pat, r => { tries++; r.abort(); });
    try {
      await draw('width:200px');
      await s.p.waitForFunction(() => /\/photo\//.test(document.querySelector('.t-probe').src) && document.querySelector('.t-probe').naturalWidth > 0, null, { timeout: 15000 });
      assert.strictEqual(tries, 2, 'asked once, then once more with a fresh key');
      assert.ok(Math.max((await probe()).w, (await probe()).h) > 640);
    } finally { await s.p.unroute(pat); }
  });

  await t.test('when neither copy can load, the original shows', async () => {
    await s.p.evaluate(() => { photoBad.clear(); const o = window.__origUrl; window.FP_ORIGINAL_URL = id => o(id) + '&fresh=b'; const ph = window.__photoUrl = window.__photoUrl || window.FP_PHOTO_URL; window.FP_PHOTO_URL = (id, w) => { const u = ph(id, w); return u ? u + '&fresh=b' : u; }; });
    const pat = '**/original/' + encodeURIComponent(ids.thumb) + '*';
    await s.p.route(pat, r => r.abort()); await s.p.route('**/photo/**', r => r.abort());
    try {
      await draw('width:200px');
      await s.p.waitForFunction(id => document.querySelector('.t-probe').src.includes('/original/' + id) && document.querySelector('.t-probe').naturalWidth > 0, encodeURIComponent(ids.photo), { timeout: 15000 });
      assert.strictEqual((await probe()).w, 1080, 'the original, whole');
    } finally { await s.p.unroute(pat); await s.p.unroute('**/photo/**'); await s.p.evaluate(() => { window.FP_ORIGINAL_URL = window.__origUrl; window.FP_PHOTO_URL = window.__photoUrl; }); }
  });

  await t.test('a screen sent to the printer takes the 1200 pixel copies', async () => {
    await s.p.evaluate(() => photoBad.clear());
    await draw('width:200px'); assert.ok((await probe()).src.includes(encodeURIComponent(ids.thumb)));
    await s.p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    assert.match((await probe()).src, /\/photo\/[^?]+\?w=1200/);
  });

  await t.test('a photo with no small copy takes the 1200 pixel copy, as before', async () => {
    const u = await s.p.evaluate(id => { const n = JSON.parse(JSON.stringify(notices.get(id))); delete n.photo.thumb; n.id = 'no-thumb'; return photoThumb(n); }, ids.n);
    assert.match(u, /\/photo\/[^?]+\?w=1200/);
  });

  await t.test('the original kept in the records is untouched', async () => {
    const r = await fetch(await s.p.evaluate(id => photoSrc(notices.get(id)), ids.n));
    assert.strictEqual(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.ok(buf.length > 20000 && buf[0] === 0xFF && buf[1] === 0xD8, 'a whole JPEG, ' + buf.length + ' bytes');
    const dims = await s.p.evaluate(async u => { const im = new Image(); im.src = u; await im.decode(); return [im.naturalWidth, im.naturalHeight]; }, await s.p.evaluate(id => photoSrc(notices.get(id)), ids.n));
    assert.deepStrictEqual(dims.sort((a, b) => a - b), [ids.w, ids.h].sort((a, b) => a - b), 'the original keeps the size recorded when it was kept');
  });
  assert.deepStrictEqual(s.errors, []); await s.close();
});

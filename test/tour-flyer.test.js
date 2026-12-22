'use strict';
// The tour flyer (December 21, 2026). One sheet with Food at Fulton Community School on one side and the school on the
// other. The school side takes only photos the face check found no face in, waits for the director to choose them, and
// carries her words, the answers families wonder about and a code to scan. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { start, browser, signedIn } = require('./fixture.js');
const jpg = async (w, h) => 'data:image/jpeg;base64,' + (await sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 160, b: 130 } } }).jpeg().toBuffer()).toString('base64');

test('the tour flyer offers photos with no face, waits for the director and prints two sides', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now();
  const fx = await start({ more: put => { for (let i = 0; i < 6; i++) put(`notices/n${i}.json`, { id: 'n' + i, at: now - (10 - i) * day, classroom: 'South', by: 'Ann', children: [], noticed: `Moment ${i} in the garden.`, photo: { data: ph, w: 600, h: 800 } }); } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    tfBusy = { on: false, left: 0, fail: true }; goView('tourflyer'); await wait(500);
    const c = tfCfg(); c.faces = { n0: 0, n1: 2, n2: 0, n3: 0, n4: 1, n5: 0 }; renderTourflyer();
    const offered = tfClear().map(n => n.id), before = c.picks.length, food = (() => { return [tfCutFrom([], { width: 600, height: 800 }), tfCutFrom([{ x: .5, y: .2, r: .1 }], { width: 600, height: 800 }), tfCutFrom([{ x: .5, y: .7, r: .1 }], { width: 600, height: 800 })]; })(), noPrint = !document.querySelector('[data-print="ftour"]');
    document.querySelector('[data-tfuse]').click(); await wait(200);
    const picks = tfCfg().picks.slice(), canPrint = !!document.querySelector('[data-print="ftour"]');
    document.querySelector('[data-tfpick="n0"]').click(); await wait(200);
    const d = await tourSchoolDoc(), step = d.blocks.find(x => x.t === 'step'), qa = d.blocks.filter(x => x.t === 'qa');
    tfCfg().text.tuition = ''; tfCfg().text.link = ''; const d2 = await tourSchoolDoc(), step2 = d2.blocks.find(x => x.t === 'step');
    const cc = tfCfg(); cc.cuts = { n1: .3, n4: -1 }; cc.food = [{ id: 'n1', cut: .35 }, { id: 'n2', cut: 0 }, { id: 'n4', cut: 0 }];
    const fd = await tourFoodDoc(), row = fd.blocks.find(x => x.t === 'photos').items.map(x => [x.key, !x.src && photoCache.get(x.key).h < 800 * .66]);
    renderTourflyer(); for (let i = 0; i < 3; i++) document.querySelector('[data-tfcut="n1"][data-by="-0.1"]').click(); const floor = tfFoodPicks()[0].cut;
    const ds = [fd, d]; await loadPhotos(ds); const blob = await makePdf(ds, '', 'quiet'); const pdf = new TextDecoder('latin1').decode(await blob.arrayBuffer());
    return { food, row, floor, offered, before, noPrint, picks, canPrint, after: tfCfg().picks.slice(), photos: (d.blocks.find(x => x.t === 'photos') || { items: [] }).items.map(x => x.key), qr: step && step.qr && step.qr.length, by: step && step.by, qa: qa.length, text: d.blocks.flatMap(x => [x.text, x.q, x.a, x.label, ...[].concat(x.by || [])]).filter(Boolean).join(' '), qa2: d2.blocks.filter(x => x.t === 'qa').length, close2: step2.text, qr2: step2.qr, pages: (pdf.match(/\/Type\s*\/Page[^s]/g) || []).length, one: d.onePage };
  });
  assert.deepStrictEqual(r.offered, ['n5', 'n3', 'n2', 'n0'], 'only photos with no face are offered, newest first');
  assert.deepStrictEqual(r.food, [0, .29, -1], 'a photo is trimmed below the faces, or not used when they sit too low');
  assert.deepStrictEqual(r.row, [['tff:n1:0.35', true], ['n2', false]], 'a trimmed photo prints without its top, one with faces too low is left out');
  assert.strictEqual(r.floor, .3, 'the top can never be shown past the faces');
  assert.strictEqual(r.before, 0); assert.ok(r.noPrint, 'nothing prints before the director chooses the photos');
  assert.deepStrictEqual(r.picks, ['n5', 'n3', 'n2']); assert.ok(r.canPrint);
  assert.deepStrictEqual(r.after, ['n3', 'n2', 'n0'], 'a new photo takes the place of the first');
  assert.deepStrictEqual(r.photos, ['n3', 'n2', 'n0']);
  assert.ok(r.qr > 20, 'the code to scan is drawn'); assert.strictEqual(r.by[0], 'Renee Whitlock-Hemsouvanh, Director');
  assert.strictEqual(r.qa, 8); assert.ok(!/[()\u2014:]/.test(r.text.replace(/\d:\d\d/g, '')), 'no parentheses, long dashes or colons in the words');
  assert.strictEqual(r.qa2, 7, 'a question with no answer stays off'); assert.ok(!/Scan the code/.test(r.close2) && !r.qr2, 'no code, no line about scanning');
  assert.strictEqual(r.pages, 2, 'one page a side'); assert.ok(r.one);
  assert.deepStrictEqual(s.errors, []);
});

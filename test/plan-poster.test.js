'use strict';
// A plan on 11 by 17 for a classroom wall (December 20, 2026). The plan's own pages, each enlarged onto its own 11 by 17
// sheet, from the plan's More menu. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('a Classroom plan downloads on 11 by 17, two pages side by side on a landscape sheet', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); const wk = d.toLocaleDateString('en-CA');
  const fx = await start({ more: put => {
    put('plans/p1.json', { id: 'p1', type: 'classroom', classroom: 'South', weekOf: wk, educator: 'Ann', createdAt: 1, updatedAt: 1,
      fields: { observation: 'Children have been building bridges over the creek with sticks and stones.', intentions: 'Offer planks and rope.', meeting: 'Look at photos of bridges together.' } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(() => { view = 'plans'; currentId = 'p1'; renderAll(); });
  await s.p.waitForSelector('#dlposter', { state: 'attached', timeout: 15000 });
  const got = await s.p.evaluate(async () => { let r = null; window.saveFile = async (blob, name) => { r = { name, bytes: [...new Uint8Array(await blob.arrayBuffer())] }; };
    document.querySelector('details.planmore').open = true; document.querySelector('#dlposter').click();
    for (let i = 0; i < 100 && !r; i++) await new Promise(ok => setTimeout(ok, 100));
    if (!r) return null; const L = await TREE_KIT.pdfLib(); const doc = await L.PDFDocument.load(new Uint8Array(r.bytes)); const plain = await makePdf([plans.get('p1')], '', 'quiet');
    const one = await L.PDFDocument.load(await plain.arrayBuffer());
    return { name: r.name, sizes: doc.getPages().map(p => [Math.round(p.getWidth()), Math.round(p.getHeight())]), letterPages: one.getPageCount() }; });
  assert.ok(got, 'a file was made');
  assert.match(got.name, / 11 by 17\.pdf$/);
  assert.strictEqual(got.sizes.length, Math.ceil(got.letterPages / 2), 'a Classroom plan puts two pages on each sheet');
  for (const [w, h] of got.sizes) assert.ok(w === 1224 && h === 792, 'every sheet is landscape 11 by 17');
  // an Individual plan of more than one page is one landscape sheet too
  const ind = await s.p.evaluate(async () => { const long = 'Children tested which bridges held over the creek and which washed away. '.repeat(40);
    const p = { id: 'p2', type: 'individual', classroom: 'South', weekOf: plans.get('p1').weekOf, fields: { area: 'Garden', dates: 'This week', observation: long, intent: long, materials: long, questions: long } };
    const L = await TREE_KIT.pdfLib(); const plain = await L.PDFDocument.load(await (await makePdf([p], '', 'quiet')).arrayBuffer());
    let r = null; window.saveFile = async blob => { r = await L.PDFDocument.load(new Uint8Array(await blob.arrayBuffer())); }; await planPoster(p);
    return { pages: plain.getPageCount(), sheets: r.getPageCount(), w: Math.round(r.getPages()[0].getWidth()) }; });
  assert.ok(ind.pages >= 2, 'the test plan runs past one page'); assert.strictEqual(ind.sheets, 1); assert.strictEqual(ind.w, 1224);
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

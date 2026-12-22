'use strict';
// November 30, 2026. Work samples. A stack of scans is added from Observations. TREE reads the name and the date written
// on each page, tags the child only when the name clearly matches one on the list, suggests the medium, and keeps each as
// an observation marked Work sample. One it could not read with confidence waits to be checked. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), http = require('http');
const { start, browser, signedIn } = require('./fixture.js');
const PHOTO = fs.readFileSync(path.join(__dirname, '..', 'post_photo.jpg'));

test('Work samples are read, tagged and kept, and an unsure one waits', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  // a stand-in for the reader. The page named after Wren reads clearly, the other does not
  const asked = [];
  const reader = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const text = JSON.stringify(JSON.parse(b).messages); asked.push(text);
    const out = /wren-sample/.test(text) ? { written: 'Wren', child: 'Wren', date: '2026-11-20', medium: 'oil pastel', sure: true, words: 'This is my goat and she is eating the hay.' } : { written: 'Lrk?', child: '', date: '', medium: 'Pencil', sure: false };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })); }); });
  await new Promise(r => reader.listen(0, '127.0.0.1', r));
  const fx = await start({ env: { ANTHROPIC_API_KEY: 'sk-ant-test-key', ANTHROPIC_API_BASE: 'http://127.0.0.1:' + reader.address().port }, more: put => {
    put('children/k1.json', { id: 'k1', first: 'Wren', last: 'Hale', classroom: 'North', status: 'active' });
    put('children/k2.json', { id: 'k2', first: 'Lark', last: 'One', classroom: 'West', status: 'active' }); } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); reader.close(); });
  const s = await signedIn(fx, b, 'Ann', '1357', 1100);
  await s.p.evaluate(() => goView('moments')); await s.p.waitForSelector('#ws-files', { state: 'attached', timeout: 15000 });
  await s.p.setInputFiles('#ws-files', [{ name: 'wren-sample_11-20.jpg', mimeType: 'image/jpeg', buffer: PHOTO }, { name: 'scan-2.jpg', mimeType: 'image/jpeg', buffer: PHOTO }]);
  await s.p.waitForFunction(() => [...notices.values()].filter(n => n.sample).length === 2 && !wsSt.busy, null, { timeout: 60000 });
  const got = await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).map(n => ({ kids: n.children, room: n.classroom, day: iso(new Date(n.at)), sample: n.sample, photo: !!(n.photo && (n.photo.id || n.photo.data)), by: n.by })).sort((a, b) => a.kids.length - b.kids.length));

  assert.deepStrictEqual(got.find(g => g.kids.length), { kids: ['k1'], room: 'North', day: '2026-11-20', sample: { medium: 'Oil pastel' }, photo: true, by: 'Ann' }, 'the clear one is tagged, dated and given its medium');
  const said = await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).map(n => n.noticed || '').sort());
  assert.deepStrictEqual(said, ['', '"This is my goat and she is eating the hay."'], 'words written on the page come in as the child said them, and none are made up');
  const un = got.find(g => !g.kids.length); assert.ok(un, 'nothing is tagged on a guess'); assert.strictEqual(un.sample.check, true); assert.strictEqual(un.sample.written, 'Lrk?'); assert.strictEqual(un.sample.medium, 'Pencil');
  assert.ok(asked.every(a => /Wren/.test(a) && /Lark/.test(a) && /Oil pastel/.test(a)), 'the reader is given our children and our mediums');
  // the unsure one waits on the Observations page and on Today, and is kept once the educator chooses the child
  await s.p.waitForSelector('.kmph[data-nwedit]', { timeout: 10000 });
  assert.strictEqual(await s.p.$$eval('.kmph[data-nwedit]', els => els.length), 1);
  assert.ok((await s.p.evaluate(() => todayWaiting().map(w => w.t))).includes('A work sample to check'));
  await s.p.click('.kmph[data-nwedit]'); await s.p.waitForSelector('#nf-medium');
  assert.match(await s.p.textContent('#nf-setup'), /TREE read the name on the page as "Lrk\?"/);
  await s.p.click('#nf-save'); await s.p.waitForTimeout(300);
  assert.ok(await s.p.$('#nf-medium'), 'it is not kept without a child');
  await s.p.evaluate(() => { noticeForm.children = ['k2']; }); await s.p.selectOption('#nf-medium', 'Charcoal'); await s.p.click('#nf-save');
  await s.p.waitForFunction(() => ![...notices.values()].some(n => n.sample && n.sample.check), null, { timeout: 10000 });
  const fixed = await s.p.evaluate(() => [...notices.values()].find(n => n.sample && n.children[0] === 'k2'));
  assert.deepStrictEqual(fixed.sample, { medium: 'Charcoal' });
  // the card says what it is
  await s.p.evaluate(() => goView('moments')); await s.p.waitForTimeout(500);
  const main = await s.p.textContent('#main'); assert.match(main, /Work sample, charcoal/); assert.ok(!/to check/.test(main));
  assert.deepStrictEqual((await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).map(n => setupLabel(n)))).sort(), ['Work sample, charcoal', 'Work sample, oil pastel']);
  assert.deepStrictEqual(s.errors, []);

  // with no connection the samples are held on the device, and go by themselves once it is back online
  const before = await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).length);
  await s.p.context().setOffline(true); await s.p.waitForFunction(() => navigator.onLine === false);
  await s.p.setInputFiles('#ws-files', [{ name: 'wren-sample_11-19.jpg', mimeType: 'image/jpeg', buffer: PHOTO }]);
  await s.p.waitForFunction(() => wsSt.waiting === 1 && !wsSt.busy, null, { timeout: 20000 });
  assert.strictEqual(await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).length), before, 'nothing is kept while offline');
  assert.match(await s.p.textContent('#main'), /1 work sample waiting to send/);
  await s.p.context().setOffline(false);
  await s.p.waitForFunction(n => [...notices.values()].filter(x => x.sample).length === n + 1 && wsSt.waiting === 0 && !wsSt.busy, before, { timeout: 60000 });
  assert.strictEqual(await s.p.evaluate(() => wsHeld().then(a => a.length)), 0, 'the held copy leaves the device once it is kept');
  assert.ok(!/waiting to send/.test(await s.p.textContent('#main')));
  await s.close();
});

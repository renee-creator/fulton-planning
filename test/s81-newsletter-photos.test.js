'use strict';
// November 30, 2026. A photo chosen for a newsletter part always shows in its row, so one tap takes it out, even after
// Suggest more offers other photos. A chosen photo whose observation is gone holds no place. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('a chosen photo that is no longer offered still shows and can be taken out', async t => {
  const now = new Date(), month = new Date(now.getTime() - now.getTimezoneOffset() * 6e4).toISOString().slice(0, 7);
  const fx = await start({ more: put => {
    for (const n of ['n1', 'n2', 'n3', 'n4']) put(`notices/${n}.json`, { id: n, at: Date.now() - 3600e3, classroom: 'North', noticed: 'The hens crossed the yard, ' + n + '.', photo: { id: 'p-' + n, w: 800, h: 600 } });
    put(`newsletters/nl-${month}.json`, { id: 'nl-' + month, month, status: 'draft', note: '', suggestions: [], topics: [], reading: [], coming: [], comingAdded: [],
      school: [{ text: 'Our hens wander the yard.' }], schoolOffer: ['n2', 'n3', 'n4'], schoolPhotos: [{ notice: 'n1', cap: 'An earlier choice' }, { notice: 'gone', cap: 'Its observation was removed' }], createdAt: Date.now(), by: 'Dee' });
  } });
  t.after(() => fx.stop());
  const b = await browser(); if (!b) { t.diagnostic('Playwright is not installed here, so the page was not opened.'); return; }
  const chrome = await b.launch(); t.after(() => chrome.close());
  const s = await signedIn(fx, chrome, 'Dee', 'director-pass-1', 1100);
  await s.p.evaluate(m => { nlMonth = m; goView('newsletter'); }, month); await s.p.waitForSelector('[data-nlsph]', { timeout: 15000 });
  const row = () => s.p.$$eval('[data-nlsph]', els => els.map(e => [e.dataset.nlsph, e.getAttribute('aria-pressed')]));
  assert.deepStrictEqual(await row(), [['n1', 'true'], ['n2', 'false'], ['n3', 'false'], ['n4', 'false']], 'the earlier choice shows first, marked');
  const caps = () => s.p.$$eval('[data-nlf^="schoolPhotos."]', els => els.map(e => [e.dataset.nlf, e.value]));
  assert.deepStrictEqual(await caps(), [['schoolPhotos.0.cap', 'An earlier choice']], 'the photo whose observation is gone has no caption box');
  // a second photo fits, since the one that is gone holds no place
  await s.p.click('[data-nlsph="n3"]'); await s.p.waitForFunction(() => (document.querySelector('[data-nlsph="n3"]') || document.body).getAttribute('aria-pressed') === 'true');
  assert.strictEqual((await caps()).length, 2);
  // a third does not, and taking the earlier one out makes room
  await s.p.click('[data-nlsph="n4"]'); await s.p.waitForTimeout(300);
  assert.strictEqual((await row()).find(r => r[0] === 'n4')[1], 'false');
  await s.p.click('[data-nlsph="n1"]'); await s.p.waitForFunction(() => (document.querySelector('[data-nlsph="n1"]') || document.body).getAttribute('aria-pressed') === 'false');
  await s.p.click('[data-nlsph="n4"]'); await s.p.waitForFunction(() => (document.querySelector('[data-nlsph="n4"]') || document.body).getAttribute('aria-pressed') === 'true');
  assert.deepStrictEqual(await s.p.evaluate(m => newsletters.get('nl-' + m).schoolPhotos.map(p => p.notice), month), ['n3', 'n4']);
  assert.ok((await row()).some(r => r[0] === 'n1' && r[1] === 'false'), 'the photo taken out stays in the row to choose again');
  assert.deepStrictEqual(s.errors, []); await s.close();
});

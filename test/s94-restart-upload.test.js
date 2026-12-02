'use strict';
// December 2, 2026. A server that is restarting is treated as a dropped connection. A work sample added during the
// restart is held on the device and goes by itself afterward. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');
const PHOTO = fs.readFileSync(path.join(__dirname, '..', 'post_photo.jpg'));

test('A work sample added while the server restarts waits and then goes by itself', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more: put => put('children/k1.json', { id: 'k1', first: 'Wren', last: 'Hale', classroom: 'North', status: 'active' }) });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Ann', '1357', 1100);
  let down = true;
  await s.p.route('**/api/original', r => down ? r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The server is restarting. Try again in a minute.' }) }) : r.continue());
  await s.p.evaluate(() => goView('moments')); await s.p.waitForSelector('#ws-files', { state: 'attached', timeout: 15000 });
  await s.p.setInputFiles('#ws-files', [{ name: 'scan-1.jpg', mimeType: 'image/jpeg', buffer: PHOTO }]);
  await s.p.waitForFunction(() => !wsSt.busy && wsSt.done === 1, null, { timeout: 60000 });
  assert.deepStrictEqual(await s.p.evaluate(() => ({ held: wsSt.held, failed: wsSt.failed })), { held: 1, failed: 0 }, 'it is held, not lost');
  assert.strictEqual(await s.p.evaluate(() => [...notices.values()].filter(n => n.sample).length), 0);
  down = false;
  await s.p.evaluate(() => wsCount().then(() => wsFlush()));
  await s.p.waitForFunction(() => [...notices.values()].filter(n => n.sample && n.photo && n.photo.id).length === 1 && !wsSt.busy, null, { timeout: 60000 });
  assert.strictEqual(await s.p.evaluate(() => wsHeld().then(a => a.length)), 0, 'nothing is left waiting');
  assert.deepStrictEqual(s.errors.filter(e => !/503/.test(e)), []);
});

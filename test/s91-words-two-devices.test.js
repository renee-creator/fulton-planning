'use strict';
// December 2, 2026. Words typed in a box and kept as a draft are let go on every device once they were used on one.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('Typed words on two devices', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({});
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const tok = (await fx.login('Ann', '1357')).token;
  const s = await signedIn(fx, b, 'Ann', '1357', 1200);
  const until = async (fn, arg) => { for (const t0 = Date.now(); Date.now() - t0 < 30000;) { const v = await s.p.evaluate(fn, arg); if (v) return v; await s.p.waitForTimeout(400); } return null; };
  await s.p.evaluate(() => { view = 'library'; renderMain = () => {}; const m = document.querySelector('#main'); const el = document.createElement('textarea'); el.id = 'sn-text'; m.appendChild(el); });
  await s.p.fill('#sn-text', 'The garden is closed this afternoon.');
  const rec = await until(() => { const r = drafts.get(awRecId()); return r && Object.keys(r.words || {}).length ? r : null; });
  assert.ok(rec, 'the words reached the records'); const key = Object.keys(rec.words)[0];
  await s.p.evaluate(() => document.activeElement && document.activeElement.blur());

  await t.test('words used on another device leave this one and leave the box', async () => {
    await fx.as(tok, '/api/write', { op: 'set', kind: 'drafts', id: rec.id, data: { id: rec.id, by: 'Ann', kind: 'words', words: {}, updatedAt: Date.now() + 1000 } });
    assert.ok(await until(k => !AW.has(k), key), 'this device let the words go');
    assert.strictEqual(await s.p.inputValue('#sn-text'), '', 'the box is empty');
    await s.p.evaluate(() => { awNow(); awRestore(); }); await s.p.waitForTimeout(1500);
    assert.strictEqual(await s.p.inputValue('#sn-text'), '', 'they do not come back');
    assert.deepStrictEqual(await s.p.evaluate(() => (drafts.get(awRecId()) || {}).words || {}), {}, 'and they are not written again');
  });

  await t.test('words typed on another device still arrive', async () => {
    await fx.as(tok, '/api/write', { op: 'set', kind: 'drafts', id: rec.id, data: { id: rec.id, by: 'Ann', kind: 'words', words: { [key]: 'Typed on the phone.' }, updatedAt: Date.now() + 2000 } });
    assert.ok(await until(k => AW.get(k) === 'Typed on the phone.', key));
    await s.p.evaluate(() => awRestore());
    assert.strictEqual(await s.p.inputValue('#sn-text'), 'Typed on the phone.');
  });

  await t.test('words being typed here are left alone', async () => {
    await s.p.fill('#sn-text', 'Typed on the phone. And more here.');
    await fx.as(tok, '/api/write', { op: 'set', kind: 'drafts', id: rec.id, data: { id: rec.id, by: 'Ann', kind: 'words', words: {}, updatedAt: Date.now() - 60000 } });
    await s.p.waitForTimeout(4000);
    assert.strictEqual(await s.p.inputValue('#sn-text'), 'Typed on the phone. And more here.');
    assert.deepStrictEqual(s.errors, []);
  });
});

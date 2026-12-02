'use strict';
// December 1, 2026. An observation held on a device never takes over the Observations page. It waits as a card, it is
// let go by itself once it was kept on another device with nothing newer here, and Back to observations sets a form down.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('An observation held on this device', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more: put => put('children/c1.json', { first: 'Lark', last: 'Oneill', classroom: 'West', status: 'active' }) });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const openForm = async p => { await p.evaluate(() => document.querySelector('#newnotice').click()); await p.waitForSelector('#nf-noticed'); };
  const again = async p => { await p.reload(); await p.waitForFunction(() => typeof goView === 'function' && window.FP_NAME && window.FP_NAME() && typeof draftReady !== 'undefined' && draftReady && noticesSeen, null, { timeout: 20000 }); await p.waitForTimeout(1500);
    await p.evaluate(() => { view = 'moments'; currentId = null; renderNav(); renderMain(); }); await p.waitForTimeout(300); };
  const tok = (await fx.login('Ann', '1357')).token;

  await t.test('one finished on another device is let go by itself, and no draft is made from it', async () => {
    const s = await signedIn(fx, b, 'Ann', '1357', 1200);
    await openForm(s.p); await s.p.fill('#nf-noticed', 'Lark lined the acorns along the bench.'); await s.p.waitForTimeout(2500);
    const id = await s.p.evaluate(() => noticeForm.id);
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'form').length)), 1);
    // the phone keeps it, with the child tagged, and its draft leaves the records
    await fx.as(tok, '/api/write', { op: 'create', kind: 'notices', id, data: { id, noticed: 'Lark lined the acorns along the bench.', wonder: '', by: 'Ann', at: Date.now(), week: '2026-11-30', classroom: 'West', children: ['c1'] } });
    await again(s.p);
    assert.strictEqual(await s.p.locator('#nf-noticed').count(), 0, 'the form does not open');
    assert.strictEqual(await s.p.locator('#heldcard').count(), 0);
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'form').length)), 0, 'the held copy is gone from this device');
    assert.strictEqual(await s.p.evaluate(() => draftsList().length), 0, 'no draft of changes is made');
    assert.deepStrictEqual(await s.p.evaluate(i => notices.get(i).children, id), ['c1'], 'the kept observation is as the phone kept it');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('one with something newer waits as a card, opens when asked, and can be let go', async () => {
    const s = await signedIn(fx, b, 'Ann', '1357', 1200);
    await openForm(s.p); await s.p.fill('#nf-noticed', 'Wren poured the water twice.'); await s.p.waitForTimeout(2500);
    // only this device has it. Its draft never reached the records
    const did = await s.p.evaluate(() => noticeForm.draftId); await s.p.route('**/api/write', r => r.abort());
    await fx.as(tok, '/api/write', { op: 'delete', kind: 'drafts', id: did });
    await again(s.p); await s.p.unroute('**/api/write');
    assert.strictEqual(await s.p.locator('#nf-noticed').count(), 0, 'the list shows first');
    assert.match(await s.p.textContent('#heldcard'), /Held on this device/); assert.match(await s.p.textContent('#heldcard'), /Wren poured the water twice/);
    assert.ok(await s.p.locator('.moment, [data-nid], #newnotice').count() > 0);
    await s.p.click('[data-heldopen]'); await s.p.waitForSelector('#nf-noticed');
    assert.strictEqual(await s.p.inputValue('#nf-noticed'), 'Wren poured the water twice.');
    // Back to observations sets it down, and the list is there again
    await s.p.fill('#nf-noticed', 'Wren poured the water twice, then a third time.');
    await s.p.click('#nf-back'); await s.p.waitForSelector('[data-draftopen]', { state: 'attached' });
    assert.strictEqual(await s.p.locator('#nf-noticed').count(), 0);
    // once its draft is in the records it shows once, under Your drafts
    assert.strictEqual(await s.p.locator('#heldcard').count(), 0); assert.match(await s.p.evaluate(() => document.querySelector('#main').textContent), /Your drafts[\s\S]*then a third time/);
    // a new observation can be started and kept while that one waits
    await openForm(s.p); assert.strictEqual(await s.p.inputValue('#nf-noticed'), '');
    await s.p.fill('#nf-noticed', 'Pip found a snail under the log.'); await s.p.click('#nf-save'); await s.p.waitForTimeout(1500);
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'form').length)), 1, 'the waiting one is untouched on this device');
    await s.p.evaluate(() => document.querySelector('[data-draftopen]').click()); await s.p.waitForSelector('#nf-noticed');
    assert.strictEqual(await s.p.inputValue('#nf-noticed'), 'Wren poured the water twice, then a third time.');
    await s.p.click('#nf-back'); await s.p.waitForSelector('[data-draftdel]', { state: 'attached' });
    s.p.once('dialog', d => d.accept());
    await s.p.evaluate(() => document.querySelector('[data-draftdel]').click()); await s.p.waitForTimeout(800);
    assert.strictEqual(await s.p.evaluate(() => draftsList().length), 0);
    assert.strictEqual(await s.p.evaluate(() => draftMine().then(a => a.filter(r => r.kind === 'form').length)), 0);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });
});

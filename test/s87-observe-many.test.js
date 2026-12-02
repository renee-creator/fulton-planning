'use strict';
// December 1, 2026. Several photos chosen at once in Observe TREE. Each becomes its own observation, the first open to
// write and the others waiting under Drafts as a stack, or all stay on one observation as photos of one moment.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser } = require('./fixture.js');
const PHOTO = fs.readFileSync(path.join(__dirname, '..', 'post_photo.jpg'));
const three = ['a.jpg', 'b.jpg', 'c.jpg'].map(name => ({ name, mimeType: 'image/jpeg', buffer: PHOTO }));

test('Several photos at once in Observe TREE', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more: put => {
    put('settings/program.json', { id: 'program', classrooms: ['West', 'North', 'South'], groups: [], places: ['Piazza', 'Garden'], areas: ['Block area', 'Mud kitchen'] });
    put('children/c1.json', { first: 'Lark', last: 'Oneill', classroom: 'West', status: 'active' }); } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const records = kind => { const d = path.join(fx.dir, kind); if (!fs.existsSync(d)) return []; return fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))); };
  const until = async (fn, ms) => { for (const t0 = Date.now(); Date.now() - t0 < (ms || 30000);) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 400)); } return null; };
  const open = async name => {
    const j = await fx.login(name, '1357');
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.addInitScript(([tk, n]) => { localStorage.setItem('fp-token', tk); localStorage.setItem('fp-name', n); }, [j.token, j.name]);
    await p.goto(`http://localhost:${fx.web}/observe.html?server=${fx.api}`); await p.waitForSelector('#f-noticed');
    return { p, errors, close: () => ctx.close() };
  };

  await t.test('each photo becomes its own observation, written one after another', async () => {
    const s = await open('Ann');
    assert.ok(await s.p.locator('#f-photo').evaluate(el => el.multiple), 'several photos can be chosen');
    await s.p.setInputFiles('#f-photo', three);
    await s.p.waitForSelector('#f-each'); assert.match(await s.p.textContent('#f-many'), /3 photos chosen/);
    await s.p.click('#f-each');
    await s.p.waitForSelector('#f-stack'); assert.strictEqual((await s.p.textContent('#f-stack')).trim(), 'Photo 1 of 3');
    // the two others wait as drafts, on the phone and then in TREE with their photos
    assert.ok(await until(() => { const ds = records('drafts').filter(d => d.stack && !d.deleted); return ds.length === 3 && ds.every(d => d.form.photo && d.form.photo.id); }), 'three drafts reach TREE with their photos');
    assert.match(await s.p.textContent('#drafts'), /Drafts, 2/); assert.match(await s.p.textContent('#drafts'), /photo 2 of 3/);
    await s.p.fill('#f-noticed', 'Lark stacked the round blocks first.'); await s.p.click('#f-keep');
    await s.p.waitForFunction(() => { const el = document.querySelector('#f-stack'); return el && el.textContent.trim() === 'Photo 2 of 3'; });
    await s.p.fill('#f-noticed', 'Then she tried the square ones.'); await s.p.click('#f-keep');
    await s.p.waitForFunction(() => { const el = document.querySelector('#f-stack'); return el && el.textContent.trim() === 'Photo 3 of 3'; });
    await s.p.fill('#f-noticed', 'The tower fell and she laughed.'); await s.p.click('#f-keep');
    await s.p.waitForFunction(() => !document.querySelector('#f-stack'));
    const kept = await until(() => { const ns = records('notices').filter(n => !n.deleted && n.by === 'Ann'); return ns.length === 3 && ns.every(n => n.photo && n.photo.id) && ns; });
    assert.ok(kept, 'three observations are kept, each with its photo');
    assert.strictEqual(new Set(kept.map(n => n.photo.id)).size, 3); assert.ok(kept.every(n => !n.group));
    assert.ok(await until(() => records('drafts').filter(d => d.stack && !d.deleted).length === 0), 'the drafts are let go');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('all the photos stay on one observation as one moment', async () => {
    const s = await open('Ann');
    await s.p.setInputFiles('#f-photo', three); await s.p.click('#f-one');
    await s.p.waitForSelector('.strip img'); assert.strictEqual(await s.p.locator('.strip img').count(), 2);
    await s.p.fill('#f-noticed', 'Three looks at the same water table.'); await s.p.click('#f-keep');
    const kept = await until(() => { const ns = records('notices').filter(n => !n.deleted && n.noticed === 'Three looks at the same water table.'); return ns.length === 3 && ns.every(n => n.photo && n.photo.id) && ns; });
    assert.ok(kept, 'three records share the words'); assert.strictEqual(new Set(kept.map(n => n.group)).size, 1); assert.ok(kept[0].group);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('photos the server did not take at first are sent again without the page being opened again', async () => {
    const s = await open('Ann');
    await s.p.evaluate(() => { const real = window.setInterval; window.TEST_TICK = () => window.OBSERVE_TEST.sendWaitingPhotos(); });
    let block = true; await s.p.route('**/api/original', r => block ? r.abort() : r.continue());
    await s.p.setInputFiles('#f-photo', three); await s.p.click('#f-each'); await s.p.waitForSelector('#f-stack');
    await s.p.waitForTimeout(1500);
    const waiting = () => records('drafts').filter(d => d.stack && !d.deleted && d.form.photo && d.form.photo.id).length;
    const before = waiting();
    block = false; await s.p.evaluate(() => window.TEST_TICK());
    assert.ok(await until(() => waiting() >= before + 2), 'the two waiting photos reach TREE on a later try');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('a photo of a space is kept with its kind of area, no child and no words', async () => {
    const s = await open('Ann');
    assert.strictEqual(await s.p.locator('[data-setup]').count(), 0, 'the choices show once there is a photo');
    await s.p.setInputFiles('#f-photo', [three[0]]); await s.p.waitForSelector('[data-setup="space"]');
    await s.p.click('[data-setup="space"]'); await s.p.waitForSelector('[data-area]');
    assert.deepStrictEqual(await s.p.$$eval('[data-area]', els => els.map(e => e.dataset.area)), ['Block area', 'Mud kitchen'], 'the school\'s own list of areas');
    assert.strictEqual(await s.p.locator('#f-kidsgrp').isHidden(), true);
    await s.p.click('[data-area="Block area"]'); await s.p.click('#f-keep');
    const kept = await until(() => records('notices').find(n => !n.deleted && n.space === true));
    assert.ok(kept, 'kept with no words'); assert.deepStrictEqual(kept.areas, ['Block area']); assert.deepStrictEqual(kept.children || [], []); assert.ok(kept.photo && kept.photo.id);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('an invitation from the piazza is kept with its place and area, and a work sample asks for the child', async () => {
    const s = await open('Ann');
    await s.p.setInputFiles('#f-photo', [three[0]]); await s.p.waitForSelector('[data-setup="invitation"]');
    assert.deepStrictEqual(await s.p.$$eval('[data-setup]', els => els.map(e => e.dataset.setup)), ['invitation', 'sample', 'space'], 'the same choices as TREE');
    await s.p.click('[data-setup="invitation"]'); await s.p.waitForSelector('[data-setup="provocation"]');
    await s.p.click('[data-setup="provocation"]'); await s.p.click('[data-area="Mud kitchen"]'); await s.p.click('[data-place="Piazza"]');
    assert.strictEqual(await s.p.locator('#f-kidsgrp').isHidden(), true);
    await s.p.click('#f-keep');
    const inv = await until(() => records('notices').find(n => !n.deleted && n.invitation === true));
    assert.ok(inv, 'kept with no words'); assert.strictEqual(inv.provocation, true); assert.deepStrictEqual(inv.areas, ['Mud kitchen']); assert.deepStrictEqual(inv.place, ['Piazza']); assert.ok(inv.placeSet && inv.placeSet.by === 'Ann');
    await s.p.waitForTimeout(2500);
    assert.deepStrictEqual(records('notices').find(n => n.id === inv.id).place, ['Piazza'], 'a place chosen by hand is not read again');
    // a work sample
    await s.p.setInputFiles('#f-photo', [three[1]]); await s.p.waitForSelector('[data-setup="sample"]');
    await s.p.click('[data-setup="sample"]'); await s.p.selectOption('#f-medium', 'Clay'); await s.p.click('#f-keep');
    await s.p.waitForTimeout(500); assert.strictEqual(records('notices').filter(n => !n.deleted && n.sample).length, 0, 'not kept until the child is chosen');
    await s.p.click('[data-kid]'); await s.p.click('#f-keep');
    const smp = await until(() => records('notices').find(n => !n.deleted && n.sample));
    assert.ok(smp); assert.strictEqual(smp.sample.medium, 'Clay'); assert.strictEqual(smp.children.length, 1);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('a draft finished on another device is let go on the phone', async () => {
    const s = await open('Ann'); const tok = (await fx.login('Ann', '1357')).token;
    await s.p.fill('#f-noticed', 'Half written on the phone.'); await s.p.waitForTimeout(2500);
    const d = await until(() => records('drafts').find(x => !x.deleted && x.form && x.form.noticed === 'Half written on the phone.'));
    assert.ok(d, 'the draft reached TREE');
    // a computer keeps it, which takes the draft out of the records
    await fx.as(tok, '/api/write', { op: 'create', kind: 'notices', id: d.form.id, data: { id: d.form.id, noticed: 'Half written on the phone, finished on the computer.', wonder: '', by: 'Ann', at: Date.now(), week: '2026-11-30', classroom: 'West', children: [] } });
    await s.p.evaluate(async () => { const idb = window.OBSERVE_TEST.idb; const ks = await idb.keys(); for (const k of ks) if (String(k).includes('|draft|') || String(k).includes('draft')) { const v = await idb.get(k); if (v && v.doc) { v.doc.updatedAt = Date.now() - 200000; await idb.set(k, v); } } });
    await s.p.reload(); await s.p.waitForSelector('#f-noticed'); await s.p.waitForTimeout(2500);
    assert.strictEqual(await s.p.inputValue('#f-noticed'), '', 'the form starts fresh');
    assert.doesNotMatch(await s.p.textContent('#drafts'), /Half written/, 'the draft is gone from the phone');
    assert.ok(!(await s.p.evaluate(() => window.OBSERVE_TEST.draftList())).some(x => x.id === '' + d.id + ''), 'the phone no longer holds it');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('one photo is added the way it always was', async () => {
    const s = await open('Ann');
    await s.p.setInputFiles('#f-photo', [three[0]]); await s.p.waitForSelector('figure.photo img');
    assert.strictEqual(await s.p.locator('#f-each').count(), 0); assert.strictEqual(await s.p.locator('#f-stack').count(), 0);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });
});

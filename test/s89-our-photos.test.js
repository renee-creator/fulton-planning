'use strict';
// December 1, 2026. Our photos, the second tab of the Idea bank. Photos of spaces and invitations are looked up by kind
// of photo, kind of area and class, one area in one class reads oldest to newest, two can be compared and one starred.
// The observation form marks a photo Classroom space (environment) with its kind of area. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');

test('Our photos in the Idea bank, and a space photo kept from the form', async t => {
  const day = d => new Date(d + 'T18:00:00Z').getTime();
  const fx = await start({ more: put => {
    const n = (id, o) => put(`notices/${id}.json`, Object.assign({ id, by: 'Dee', noticed: 'Words for ' + id + '.', wonder: '', children: [], week: '2026-11-30', photo: { id: 'p-' + id, w: 800, h: 600 } }, o));
    n('s1', { at: day('2026-08-24'), classroom: 'North', space: true, areas: ['Block area'], noticed: 'Unit blocks on low shelves by the window.' });
    n('s2', { at: day('2026-10-12'), classroom: 'North', space: true, areas: ['Block area'], noticed: 'Ramps and a mirror added.' });
    n('s3', { at: day('2026-11-20'), classroom: 'West', space: true, areas: ['Block area', 'Loose parts'], noticed: 'Blocks beside the loose parts.' });
    n('s4', { at: day('2026-11-21'), classroom: 'North', space: true, noticed: 'A corner with no area chosen yet.' });
    n('i1', { at: day('2026-11-10'), classroom: 'North', invitation: true, areas: ['Block area'], noticed: 'Tubes set out with the blocks.' });
    n('i2', { at: day('2026-11-11'), classroom: 'South', invitation: true, provocation: true, noticed: 'A covered basket on the rug.' });
    n('o1', { at: day('2026-11-12'), classroom: 'North', children: ['c1'], noticed: 'Wren built a tower.' });
    put('settings/program.json', { id: 'program', classrooms: ['West', 'North', 'South'], places: ['Piazza', 'Garden'] });
    put('children/c1.json', { first: 'Wren', last: 'Alder', classroom: 'North', status: 'active' }); } });
  t.after(() => fx.stop());
  const b = await browser(); if (!b) { t.diagnostic('Playwright is not installed here, so the page was not opened.'); return; }
  const chrome = await b.launch(); t.after(() => chrome.close());
  const records = kind => { const d = path.join(fx.dir, kind); return fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))); };
  const until = async (fn, ms) => { for (const t0 = Date.now(); Date.now() - t0 < (ms || 15000);) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 300)); } return null; };
  const s = await signedIn(fx, chrome, 'Dee', 'director-pass-1', 1200);
  const tiles = () => s.p.$$eval('.optile', els => els.map(e => e.id.slice(3)));
  const tap = sel => s.p.evaluate(q => document.querySelector(q).click(), sel);

  await s.p.evaluate(() => goView('ideabank')); await s.p.waitForSelector('[data-ibtab="ours"]', { timeout: 20000 });
  await tap('[data-ibtab="ours"]'); await s.p.waitForSelector('.optile');
  assert.deepStrictEqual((await tiles()).slice().sort(), ['i1', 'i2', 's1', 's2', 's3', 's4'], 'spaces and invitations, and no observation of a child');
  assert.match(await s.p.textContent('[data-opkind="space"]'), /Spaces, 4/); assert.match(await s.p.textContent('[data-opkind="provocation"]'), /Provocations, 1/);
  // block areas in every class, then only the North class, oldest to newest
  await tap('[data-opkind="space"]'); await tap('[data-oparea1="Block area"]');
  assert.deepStrictEqual((await tiles()).slice().sort(), ['s1', 's2', 's3']);
  assert.deepStrictEqual((await s.p.$$eval('#main .lbl', els => els.map(e => e.textContent))).sort(), ['North class', 'West class'], 'grouped by class');
  await tap('[data-opwhere="North"]');
  assert.deepStrictEqual(await tiles(), ['s1', 's2'], 'oldest first');
  assert.match(await s.p.evaluate(() => document.querySelector('#main').textContent), /Block area in the North class, oldest to newest/);
  // two set side by side, and one starred
  await tap('[data-oppick="s1"]'); await tap('[data-oppick="s2"]');
  assert.strictEqual(await s.p.locator('#opcompare .opcmp img').count(), 2);
  await tap('[data-opstar="s2"]');
  assert.ok(await until(() => records('notices').some(n => n.id === 's2' && n.star === true)), 'the star is kept on the observation');
  await tap('[data-opstaronly]'); assert.deepStrictEqual(await tiles(), ['s2']); await tap('[data-opstaronly]');
  // one with no area gets its area here
  await tap('[data-opkind=""]'); await tap('[data-oparea1="none"]'); await tap('[data-opwhere=""]');
  assert.deepStrictEqual((await tiles()).slice().sort(), ['i2', 's4']);
  await tap('[data-opedit="s4"]'); await tap('[data-oparea="s4|Reading area"]');
  assert.ok(await until(() => records('notices').some(n => n.id === 's4' && (n.areas || []).includes('Reading area'))));
  // search
  await tap('[data-oparea1=""]'); await s.p.fill('#op-q', 'mirror'); await s.p.waitForTimeout(700);
  assert.deepStrictEqual(await tiles(), ['s2']);
  // the written ideas are one tap away, and the choice of tab is remembered
  await tap('[data-ibtab="ideas"]'); await s.p.waitForFunction(() => !document.querySelector('.opfilters'));
  // December 2, 2026. A card opens Our photos set to its area, and a photo names the card it is on
  await s.p.evaluate(() => ibOpen('block-area')); await s.p.waitForSelector('[data-ibours="block-area"]');
  assert.match(await s.p.textContent('[data-ibours="block-area"]'), /See all our photos of this, 4/);
  await s.p.evaluate(() => { ib.photos['block-area'] = [{ obs: 's1', by: 'TREE', at: 1 }]; });
  await tap('[data-ibours="block-area"]'); await s.p.waitForSelector('.optile');
  assert.deepStrictEqual((await tiles()).slice().sort(), ['i1', 's1', 's2', 's3'], 'every photo tagged Block area, spaces and invitations');
  assert.match(await s.p.textContent('#op-s1'), /On the card Block area/); assert.doesNotMatch(await s.p.textContent('#op-s2'), /On the card/);
  await tap('#op-s1 [data-ibopen="block-area"]'); await s.p.waitForFunction(() => !document.querySelector('.opfilters') && /Block area/.test(document.querySelector('#main').textContent));
  await tap('[data-ibtab="ours"]'); await s.p.waitForSelector('.opfilters'); await tap('[data-oparea1=""]'); await tap('[data-ibtab="ideas"]');

  // the form marks a photo of a space, with its kind of area, and keeps it with no child and no words
  await s.p.evaluate(() => { noticeForm = Object.assign(newNotice(), { classroom: 'West', photo: { id: 'p-new', w: 800, h: 600, status: 'done' } }); view = 'moments'; renderNav(); renderMain(); });
  await s.p.waitForSelector('[data-nfsetup="space"]');
  assert.strictEqual(await s.p.locator('[data-nfarea]').count(), 0, 'the kinds of area show once it is a space or an invitation');
  await tap('[data-nfsetup="space"]'); await s.p.waitForSelector('[data-nfarea]');
  assert.match(await s.p.textContent('#nf-kids'), /No children are tagged on a photo of a space/);
  // the place is chosen on the form too, and shows open for a space or an invitation
  await s.p.waitForSelector('[data-nfplace="Piazza"]'); await tap('[data-nfplace="Piazza"]');
  await tap('[data-nfarea="Light table"]'); await tap('#nf-save');
  const kept = await until(() => records('notices').find(n => n.photo && n.photo.id === 'p-new'));
  assert.ok(kept, 'kept'); assert.strictEqual(kept.space, true); assert.deepStrictEqual(kept.areas, ['Light table']); assert.deepStrictEqual(kept.children, []); assert.ok(!kept.invitation);
  assert.deepStrictEqual(kept.place, ['Piazza']); assert.ok(kept.placeSet);
  await s.p.waitForTimeout(2500); assert.deepStrictEqual(records('notices').find(n => n.id === kept.id).place, ['Piazza'], 'TREE does not read the place again');
  // a kept observation gets a place from the form through Change the place
  await s.p.evaluate(() => document.querySelector('[data-nwedit="o1"]').click()); await s.p.waitForSelector('[data-nfplaceopen]');
  await tap('[data-nfplaceopen]'); await s.p.waitForSelector('[data-nfplace="Garden"]'); await tap('[data-nfplace="Garden"]'); await tap('#nf-save');
  assert.ok(await until(() => { const n = records('notices').find(x => x.id === 'o1'); return n && JSON.stringify(n.place) === '["Garden"]'; }), 'the place of a kept observation is saved');
  assert.match(await s.p.evaluate(() => document.querySelector('#main').textContent), /Classroom space, light table/);
  assert.deepStrictEqual(s.errors, []); await s.close();
});

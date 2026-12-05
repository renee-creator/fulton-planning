'use strict';
// The progression (December 4, 2026). Two pieces read too high early on no longer mark a child as solid too soon. Each
// measure's accepted pieces are laid in date order and the forward only line that fits the most of them is found. A piece
// within one level of the line is on the progression, one well above it is an early glimpse, and one well under it is an
// earlier behavior seen later. Nothing is set aside for either, the child's page marks them, and the printout shows the
// progression in order with every piece listed at the back. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

const DAY = 864e5, ago = d => Date.now() - d * DAY;
const it = (code, level, at, src) => ({ code, level, view: 'ptk', status: 'accepted', at, evidence: 'Played with a friend at the ramp.', src: { kind: 'notices', id: src, title: 'Ramp ' + src, at }, reviewedBy: 'Ann', reviewedAt: at });
const more = put => {
  put('children/sol.json', { first: 'Sol', last: 'Test', classroom: 'West', status: 'active', dob: '2022-03-01', drdp: { items: {
    // two high readings long ago, then the steady evidence of where Sol was
    h1: it('SED 4', 'Integrating Earlier', ago(400), 'a1'), h2: it('SED 4', 'Integrating Earlier', ago(390), 'a2'),
    e1: it('SED 4', 'Exploring Later', ago(300), 'a3'), b1: it('SED 4', 'Building Earlier', ago(200), 'a4'), b2: it('SED 4', 'Building Earlier', ago(150), 'a5'),
    m1: it('SED 4', 'Building Middle', ago(100), 'a6'), m2: it('SED 4', 'Building Middle', ago(50), 'a7'),
    // an earlier behavior seen well after Sol had moved on
    p1: it('PD 2', 'Building Middle', ago(300), 'c1'), p2: it('PD 2', 'Building Middle', ago(290), 'c2'), p3: it('PD 2', 'Building Later', ago(200), 'c3'), p4: it('PD 2', 'Exploring Later', ago(20), 'c4') } } });
};

test('two high pieces early on hold nothing back, and each piece is placed beside the progression', async t => {
  const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more }); t.after(() => fx.stop());
  const br = await b.launch(); t.after(() => br.close());
  const d = await signedIn(fx, br, 'Dee', 'director-pass-1', 1100); t.after(() => d.close());
  await d.p.evaluate(() => goView('children')); await d.p.waitForFunction(() => children.get('sol'), null, { timeout: 15000 });
  const r = await d.p.evaluate(() => { const c = children.get('sol'), st = drdpLevelState(c), I = c.drdp.items, D = 864e5, now = Date.now();
    const doc = portfolioDrdpDoc(c, 'first'), ev = doc.blocks.find(x => x.t === 'evpath' && /Peers/.test(x.title)), tb = doc.blocks.find(x => x.t === 'table');
    return { place: ['h1', 'h2', 'e1', 'b1', 'b2', 'm1', 'm2', 'p1', 'p2', 'p3', 'p4'].map(k => drdpPlace(st, I[k])),
      stand: drdpStandText(drdpStand(st, 'SED 4')), pd: drdpStandText(drdpStand(st, 'PD 2')),
      why: [drdpLevelWhy(st, 'SED 4', 'Building Later', now - 10 * D), drdpLevelWhy(st, 'SED 4', 'Exploring Later', now - 10 * D), drdpLevelWhy(st, 'PD 2', 'Exploring Later', now - 10 * D)],
      tidy: drdpTidyPlan(c).length, levels: ev.cells.map(q => q.level), notes: tb.rows.map(x => x[4]).filter(Boolean).sort(), rows: tb.rows.length }; });
  assert.deepStrictEqual(r.place, ['ahead', 'ahead', '', '', '', '', '', '', '', '', 'later']);
  assert.deepStrictEqual([r.stand, r.pd], ['Solid at Building Middle, beginning to show Integrating Earlier', 'Solid at Building Middle, beginning to show Building Later']);
  assert.deepStrictEqual(r.why, ['', 'behind', 'behind'], 'the level past where Sol is stays open, and new documentation that reads lower is still left out');
  assert.strictEqual(r.tidy, 0, 'nothing is tidied for reading lower');
  assert.deepStrictEqual(r.levels, ['Exploring Later', 'Building Earlier', 'Building Middle'], 'the printout follows the progression, earliest level first, without the early glimpses');
  assert.deepStrictEqual([r.notes, r.rows], [['Early glimpse', 'Early glimpse', 'Seen later'], 11], 'every piece is listed at the back with its note');
  // the child's page marks them
  await d.p.evaluate(() => { kidOpen = 'sol'; kidTab = 'drdp'; goView('child'); }); await d.p.waitForSelector('[data-drrow="SED 4"]', { state: 'attached', timeout: 15000 });
  assert.deepStrictEqual(await d.p.evaluate(() => [document.querySelectorAll('[data-drplace="ahead"]').length, document.querySelectorAll('[data-drplace="later"]').length]), [2, 1]);
  assert.match(await d.p.innerText('#main'), /Early glimpse marks a piece that reads well past the pieces around it/);
  assert.deepStrictEqual(d.errors, []);
});

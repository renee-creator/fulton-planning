'use strict';
// The project report, Summary and Full set (December 20, 2026). It never prints TREE's notes on why it offered something,
// prints an observation kept twice only once, and its dates run from the first entry to the last. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('the project report is the team\'s record, once and in full', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more: put => {
    put('projects/x1.json', { id: 'x1', name: 'Creek', home: 'South', status: 'active', classrooms: [{ room: 'South' }], threads: [], why: 'TREE saw a pattern.', underneath: 'Stories may travel.' });
    put('notices/n1.json', { id: 'n1', at: new Date(2026, 9, 28, 9).getTime(), classroom: 'North', by: 'Ann', projectId: 'x1', noticed: 'We saw Carol on the walk.' });
    put('notices/n2.json', { id: 'n2', at: new Date(2026, 9, 28, 10).getTime(), classroom: 'North', by: 'Ann', projectId: 'x1', noticed: 'Carol and Bella\nWe saw Carol on the walk.', photo: { id: 'p2', w: 800, h: 600 } });
    put('notices/n3.json', { id: 'n3', at: new Date(2026, 11, 1, 9).getTime(), classroom: 'South', by: 'Ann', projectId: 'x1', noticed: 'The Iris group mentored the West class.' });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(() => { const x = projects.get('x1'); const full = projectDoc(x, true), sum = projectDoc(x, false);
    const txt = d => JSON.stringify(d.blocks); return { why: /Why TREE offered it/.test(txt(full) + txt(sum)), carol: (txt(full).match(/We saw Carol on the walk/g) || []).length, seen: full.meta.find(m => m[0] === 'Seen')[1], gathered: full.meta.find(m => m[0] === 'Gathered')[1] }; });
  assert.strictEqual(r.why, false, 'no note on why TREE offered something');
  assert.strictEqual(r.carol, 1, 'an observation kept twice prints once');
  assert.match(r.seen, /December 1, 2026$/, 'the dates reach the last entry: ' + r.seen);
  assert.match(r.gathered, /^2 observations/);
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

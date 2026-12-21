'use strict';
// The review of the prints for display (December 20, 2026). Each photo on a thread's wall sheet carries its own
// observation's words, a display piece never names an educator, boxes are white with a thin border, a child's words
// never print with two sets of quote marks or twice, a repeated Wall title carries its day, and half sheets and posters
// are laid out at their own size. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { start, browser, signedIn } = require('./fixture.js');

test('prints for display, after the review', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 90, g: 140, b: 110 } } }).jpeg().toBuffer()).toString('base64');
  const day = 864e5, t0 = Date.now() - 30 * day;
  const fx = await start({ more: put => {
    put('children/k1.json', { id: 'k1', first: 'Ava', classroom: 'South' });
    put('threads/t1.json', { id: 't1', name: 'Bridges', classroom: 'South', question: 'What holds a bridge up?', evidence: [], next: ['Offer planks'], weeks: [] });
    put('projects/x1.json', { id: 'x1', name: 'Creek', home: 'South', status: 'active', classrooms: [{ room: 'South' }], threads: [{ id: 't1', at: t0 }],
      wall: { sheets: [{ id: 's1', kind: 'moment', title: 'Creek', photos: ['n1'], text: '', quotes: [], include: true }, { id: 's2', kind: 'moment', title: 'Creek', photos: ['n2'], text: '', quotes: [], include: true }] } });
    put('notices/n1.json', { id: 'n1', at: t0, classroom: 'South', by: 'Ann', children: ['k1'], threadId: 't1', projectId: 'x1', noticed: 'Building\nAva - "It holds!"\nAva tested the plank.', photo: { data: ph, w: 800, h: 600 } });
    put('notices/n2.json', { id: 'n2', at: t0 + 5 * day, classroom: 'South', by: 'Ann', children: ['k1'], threadId: 't1', projectId: 'x1', noticed: 'The children laid stones across the water.', photo: { data: ph, w: 800, h: 600 } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(() => {
    const th = threads.get('t1'), tw = threadWallDoc(th, false), g = tw.blocks.find(b => b.t === 'grid');
    const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), A = ACC.story; const ops = [];
    cWords(doc, { blocks: [{ t: 'box', text: 'A question' }, { t: 'quote', words: '"It holds!"', by: 'Ava' }] }, A, 1, 300, 400, 0, ops);
    const box = ops.find(o => o.t === 'rect'), q = ops.find(o => o.t === 'text' && /holds/.test(o.txt));
    const kid = threadKidDocs(th)[0].blocks.filter(b => b.t === 'quote').length;
    const wall = wallDocs(projects.get('x1')).map(d => d.title);
    return { caps: g.tiles.map(x => [x.name, x.credit]), details: momentDetails(notices.get('n1')), fill: box.fill, stroke: !!box.stroke, quote: q.txt, kid, wall };
  });
  assert.deepStrictEqual(r.caps[0], ['\u201cIt holds!\u201d', 'Ava'], 'the photo carries its own child\'s words and name');
  assert.match(r.caps[1][0], /laid stones/, 'a photo with no child\'s words carries its first sentence');
  assert.ok(!r.details.includes('Ann'), 'no educator name on a display piece');
  assert.deepStrictEqual(r.fill, [255, 255, 255]); assert.ok(r.stroke, 'a box is white with a thin border');
  assert.ok(!/""|\u201c"|"\u201d/.test(r.quote), 'one set of quote marks: ' + r.quote);
  assert.strictEqual(r.kid, 1, 'a child\'s words found twice in a note print once');
  assert.strictEqual(r.wall[0].startsWith('Creek, '), true, 'a title that repeats the project name carries its day');
  assert.notStrictEqual(r.wall[0], r.wall[1], 'two sheets never share a title');
  // a half sheet is laid out at half letter, and a poster with the larger type
  const sizes = await s.p.evaluate(async () => { const got = []; const real = window.makePdf; window.makePdf = async (docs, n, ret) => { got.push(docs.map(d => [d.pw, d.ph, d.tsize || ''])); return null; };
    const th = threads.get('t1'); await halfSheets([threadWallDoc(th, false, true)], 'x'); await wallPoster([threadWallDoc(th, false)], 'y'); window.makePdf = real; return got; });
  assert.deepStrictEqual(sizes[0][0].slice(0, 2), [396, 612], 'the half sheet is laid out at half letter');
  assert.strictEqual(sizes[1][0][2], 'l', 'the poster uses the larger type');
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

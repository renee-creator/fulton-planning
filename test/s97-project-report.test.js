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
  // December 23, 2026. The director saw the report with and without the why and chose to have it print again, so the why
  // stays with what TREE offered on the prints as on the screen. This reverses the December 20 choice.
  assert.strictEqual(r.why, true, 'the why TREE offered something prints with it');
  assert.strictEqual(r.carol, 1, 'an observation kept twice prints once');
  assert.match(r.seen, /December 1, 2026$/, 'the dates reach the last entry: ' + r.seen);
  assert.match(r.gathered, /^2 observations/);
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

// A thread's Print for the classroom at three sizes, the lens's statement on 11 by 17, and no notes from TREE on the
// thread and lens prints (December 20, 2026)
test('thread classroom sizes, lens statement and team records without TREE notes', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const sharp = require('sharp');
  const ph = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 90, g: 140, b: 110 } } }).jpeg().toBuffer()).toString('base64');
  const fx = await start({ more: put => {
    put('threads/t1.json', { id: 't1', name: 'Bridges', classroom: 'South', question: 'What holds a bridge up?', evidence: [], weeks: [], origin: { why: 'TREE noticed bridges.' } });
    put('notices/n1.json', { id: 'n1', at: Date.now() - 864e5, classroom: 'South', by: 'Ann', threadId: 't1', noticed: 'The children laid stones across the water.', photo: { data: ph, w: 800, h: 600 } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(async () => { const got = []; window.saveFile = async (blob, name) => { got.push(name); };
    const realPoster = window.wallPoster, realHalf = window.halfSheets; window.wallPoster = async (d, n) => got.push('poster:' + n); window.halfSheets = async (d, n) => got.push('half:' + n);
    const click = async ds => { const el = document.createElement('button'); Object.assign(el.dataset, ds); await printsClick(el); };
    await click({ print: 'threadkids', id: 't1' }); await click({ print: 'threadkids', id: 't1', size: 'poster' });
    LENS.description = LENS.description || 'A meaning'; await click({ print: 'lensposter' });
    window.wallPoster = realPoster; window.halfSheets = realHalf;
    return { got, why: /Why TREE offered it/.test(JSON.stringify(threadDoc(threads.get('t1')))) }; });
  assert.ok(r.got[0].startsWith('half:'), 'two per page as before');
  assert.ok(r.got[1].startsWith('poster:') && /11 by 17/.test(r.got[1]), 'an 11 by 17 choice');
  assert.ok(r.got[2].startsWith('poster:Lens') && /11 by 17/.test(r.got[2]), 'the lens on 11 by 17');
  assert.strictEqual(r.why, true, 'the why prints on the thread print too (December 23, 2026)');
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

// The weekly reading report prints as the report alone (December 21, 2026)
test('the weekly reading report prints without the screen controls', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({});
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(() => { document.querySelector('#main').insertAdjacentHTML('beforeend', '<section class="card wrctl" id="c1">Read this week again</section><section class="card wrrep" id="r1"><h3>Report</h3><div class="actions" id="a1"><button>Threads</button></div></section><details class="card fold" id="f1"><summary>What the reading found</summary></details>'); });
  await s.p.emulateMedia({ media: 'print' });
  const r = await s.p.evaluate(() => { const d = sel => { const e = document.querySelector(sel); return e ? getComputedStyle(e).display : 'missing'; };
    return { ctl: d('#c1'), rep: d('#r1'), links: d('#a1'), fold: d('#f1'), fab: d('.fab'), tab: d('.tabbar') }; });
  assert.strictEqual(r.ctl, 'none'); assert.notStrictEqual(r.rep, 'none'); assert.strictEqual(r.links, 'none'); assert.strictEqual(r.fold, 'none');
  if (r.fab !== 'missing') assert.strictEqual(r.fab, 'none'); if (r.tab !== 'missing') assert.strictEqual(r.tab, 'none');
  await s.close();
});

// The lens on 11 by 17 for display, its meaning, one closer reading moment with a photo, and a quote (December 21, 2026)
test('the lens 11 by 17 shows the meaning, a chosen moment and a quote', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const sharp = require('sharp');
  const ph = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 600, height: 800, channels: 3, background: { r: 200, g: 150, b: 60 } } }).jpeg().toBuffer()).toString('base64');
  const fx = await start({ more: put => {
    put('notices/n1.json', { id: 'n1', at: Date.now() - 864e5, classroom: 'North', by: 'Ann', noticed: 'She joined circles.', photo: { data: ph, w: 600, h: 800 } });
    put('notices/n3.json', { id: 'n3', at: Date.now() - 864e5, classroom: 'North', by: 'Ann', noticed: 'He drew a map.', photo: { data: ph, w: 600, h: 800 } });
    put('notices/n2.json', { id: 'n2', at: Date.now() - 864e5, classroom: 'North', by: 'Ann', noticed: 'Chalk soup.' });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(async () => { lRoom = 'All'; LENS.wallQuote = '"Look, green!"'; LENS.wallQuoteBy = 'A child';
    scans.set(lensKey('All'), { createdAt: Date.now(), questionsAsked: LENS.questions, moments: [{ planId: 'n2', quote: 'Chalk soup.', answers: ['Soup'] }, { planId: 'n1', quote: 'She joined circles.', answers: ['Joining circles', 'Pencil'] }, { planId: 'n3', quote: 'He drew a map.', answers: ['A map'] }] });
    const first = lensWallMoment('All').planId; view = 'lens'; renderLens();
    const pick = document.querySelector('[data-lenspick="n3"]'); if (pick) pick.click(); const chosen = lensWallMoment('All').planId;
    let doc = null; const real = window.wallPoster; window.wallPoster = async d => { doc = d[0]; }; const el = document.createElement('button'); el.dataset.print = 'lensposter'; await printsClick(el); window.wallPoster = real;
    return { first, chosen, intro: doc.intro, photo: doc.photos.length, quote: doc.blocks[0].words, box: doc.blocks.find(x => x.t === 'box').text }; });
  assert.strictEqual(r.first, 'n1', 'the first moment with a photo by default');
  assert.strictEqual(r.chosen, 'n3', 'the director chooses another');
  assert.ok(r.intro.length > 10 && r.photo === 1 && r.quote === 'He drew a map.');
  assert.match(r.box, /Look, green!/); assert.ok(!/""|\u201c"/.test(r.box), 'one set of quote marks');
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

// gap sentences about the plan stay off the lens wall sheet (December 21, 2026)
test('the lens 11 by 17 leaves out what the plan does not describe', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const fx = await start(); const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(() => [lensWallSeen('Chalk and a strainer in what the plan calls the sensory van. The plan does not describe the quality of the materials.'),
    lensWallSeen('The plan names the sensory van and does not describe light, order or layout.'),
    lensWallSeen('Luca rubbed the chalk over the strainer. He switched colors. The plan does not record an educator response.'),
    lensWallSeen('Chalk in several colors and a strainer are named.'),
    lensWallSeen('Luca says "look I am making soup." No educator words are recorded, so the tone of the adult is not visible.'),
    lensWallSeen("The educator records Luca's words. It may be that Luca was deciding what his soup needed next.")]);
  assert.deepStrictEqual(r, ['', '', 'Luca rubbed the chalk over the strainer. He switched colors.', '', 'Luca says "look I am making soup."', 'It may be that Luca was deciding what his soup needed next.']);
  await s.close();
});

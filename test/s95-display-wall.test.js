'use strict';
// The prints for the walls (December 19, 2026). A slide can print landscape with its photos anywhere, and as a poster or
// at child height. A photo taken off a slide takes its observation's words with it. A wall can hang landscape and open
// with the project's story. A thread and the lens each print one photo-led sheet for the wall. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start, browser, signedIn } = require('./fixture.js');

test('wall prints: landscape slides, leftover words, wall page and opening, thread and lens sheets', async t => {
  const at = Date.now() - 3 * 86400e3;
  const fx = await start({ more: put => {
    put('notices/m0.json', { id: 'm0', at, classroom: 'West', children: [], noticed: 'Pip made soup in the sandbox.\nPip - Soup is hot!', photo: { id: 'p-m0', w: 800, h: 600 } });
    put('notices/m1.json', { id: 'm1', at: at + 1000, classroom: 'West', children: [], noticed: 'Wren washed the tools.\nWren - Wash, wash, wash.', photo: { id: 'p-m1', w: 600, h: 800 } });
    put('notices/m2.json', { id: 'm2', at: at + 2000, classroom: 'West', children: [], noticed: 'Pip poured water into the pan.\nPip - More water!', photo: { id: 'p-m2', w: 800, h: 600 } });
  } });
  t.after(() => fx.stop());
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const b = await chromium.launch(); t.after(() => b.close());
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280); t.after(() => s.close());
  const p = s.p;
  await p.waitForFunction(() => typeof notices !== 'undefined' && notices.get('m2'), null, { timeout: 15000 });

  const r = await p.evaluate(async () => {
    const out = {};
    const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), A = ACC.story;
    // a slide in landscape with its photos above the words, and the same slide upright, as before
    const base = { id: 'sx', title: 'Making soup', text: 'We made soup.', photos: ['m0'], momentIds: ['m0'], quotes: [], children: [], classroom: 'West', pos: 'top' };
    const up = cLayout(doc, slideDoc(base), A), land = cLayout(doc, slideDoc(Object.assign({}, base, { page: 'land' })), A);
    out.up = [up.land, up.PW < up.PH]; out.land = [land.land, land.PW > land.PH, land.pos];
    // a square slide stays square even when landscape was chosen before
    const sq = cLayout(doc, slideDoc(Object.assign({}, base, { page: 'land', sq: true })), A); out.sq = [sq.land, sq.PW === sq.PH];
    // photos on the left still turn the page as before, with no page set
    const left = cLayout(doc, slideDoc(Object.assign({}, base, { pos: 'left' })), A); out.left = left.land;
    // full page photo on a landscape page
    const full = cLayout(doc, slideDoc(Object.assign({}, base, { page: 'land', pos: 'full' })), A); out.full = [full.land, full.PW > full.PH];
    // taking a photo off takes its observation and its children's words, but not the slide's own observation
    const sl = { id: 'sy', title: 'Soup', text: '', photos: ['m0', 'm1'], momentIds: ['m0', 'm1'], quotes: [{ name: 'Pip', words: 'Soup is hot!' }, { name: 'Wren', words: 'Wash, wash, wash.' }], children: [] };
    slideDropMoment(sl, 'm1'); out.drop = [sl.momentIds.join(','), sl.quotes.map(q => q.words).join('|')];
    const sl2 = { id: 'sz', photos: ['m0'], momentIds: ['m0'], quotes: [{ name: 'Pip', words: 'Soup is hot!' }] };
    slideDropMoment(sl2, 'm0'); out.keepFirst = [sl2.momentIds.join(','), sl2.quotes.length];
    // a wall, upright and landscape, with and without its opening sheet
    const x = { id: 'px', name: 'Soup kitchen', home: 'West', experience: 'Children cooked in the sandbox.', underneath: 'Caring for others through food.', intent: 'We will offer real pots.', wall: { sheets: [{ id: 'w1', kind: 'moment', title: 'Soup', photos: ['m0'], text: 'We made soup.', quotes: [], include: true }, { id: 'w2', kind: 'moment', title: 'Washing', photos: ['m1'], text: '', quotes: [], include: false }] } };
    out.wallUp = wallDocs(x).map(d => !!d.lp).join(',');
    x.wall.opening = true; const op = wallDocs(x); out.opening = [op.length, op[0].title, op[0].blocks.map(b => b.t).join(','), op[0].photos.length];
    x.wall.page = 'land'; const wl = wallDocs(x); out.wallLand = wl.map(d => cLayout(doc, d, A).land).join(',');
    delete x.wall.opening; delete x.wall.page; out.wallBack = wallDocs(x).length;
    // a thread's sheet for the wall, photos first
    const th = { id: 'tx', name: 'Soup', question: 'What makes it soup?', classroom: 'West', weeks: [], evidence: [], next: ['Real pots', 'Herbs from the garden'] };
    threads.set(th.id, th); notices.get('m0').threadId = 'tx'; notices.get('m1').threadId = 'tx'; notices.get('m2').threadId = 'tx'; obsIdx = null;
    const tw = threadWallDoc(th, false), twl = threadWallDoc(th, true);
    const g = tw.blocks.find(b => b.t === 'grid'); out.thread = [g && g.tiles.length, g && g.tiles.every(x => x.key && x.name), tw.blocks[0].t, tw.blocks.some(b => b.t === 'box'), tw.blocks.some(b => b.t === 'sect' && b.label === 'What we might offer next'), cLayout(doc, tw, A).land, cLayout(doc, twl, A).land];
    const lw = lensWallDoc(false); out.lens = [typeof lw.title, Array.isArray(lw.blocks), lw.centered, lw.details.includes('All saved plans')];
    // the half letter and poster prints accept a landscape sheet
    out.fns = [typeof halfSheets, typeof wallPoster, typeof wallMenu];
    return out;
  });
  assert.deepStrictEqual(r.up, [false, true], 'an upright slide stays upright');
  assert.deepStrictEqual(r.land, [true, true, 'top'], 'a landscape page keeps its photos above the words');
  assert.deepStrictEqual(r.sq, [false, true], 'square stays square');
  assert.strictEqual(r.left, true, 'photos on the left still turn the page');
  assert.deepStrictEqual(r.full, [true, true], 'a full page photo can be landscape');
  assert.deepStrictEqual(r.drop, ['m0', 'Soup is hot!'], 'the removed photo\'s observation and words go');
  assert.deepStrictEqual(r.keepFirst, ['m0', 1], 'the slide\'s own observation stays');
  assert.strictEqual(r.wallUp, 'false', 'a wall is upright unless chosen');
  assert.deepStrictEqual(r.opening, [2, 'Soup kitchen', 'para,box,para', 1], 'the opening sheet leads the wall');
  assert.strictEqual(r.wallLand, 'true,true', 'every sheet of a landscape wall turns');
  assert.strictEqual(r.wallBack, 1, 'without the opening, the wall is as before');
  // since December 20, 2026 each photo carries its own observation's words beneath it, then the question and the team's next steps
  assert.deepStrictEqual(r.thread, [3, true, 'grid', true, true, false, true], 'the thread sheet leads with photos and their own words, the question and what is next');
  assert.deepStrictEqual(r.lens, ['string', true, true, false], 'the lens sheet names the class and the months, never the range setting');
  assert.deepStrictEqual(r.fns, ['function', 'function', 'function']);

  // the slide page: Landscape under Page, larger tiles, and switching slides leaves nothing from the last one
  const ui = await p.evaluate(async () => {
    const mk = (id, ph, words) => { const sl = { id, year: yearFromTime(Date.now()), at: Date.now(), by: 'Dee', title: 'Slide ' + id, text: '', autoFilled: true, photos: [ph], momentIds: [ph], quotes: words, children: [], classroom: 'West', measures: [] }; slides.set(id, sl); FRESH_SLIDES.add(id); return sl; };
    mk('sa', 'm0', [{ name: 'Pip', words: 'Soup is hot!' }]); mk('sb', 'm1', [{ name: 'Wren', words: 'Wash, wash, wash.' }]);
    slideOpen = 'sa'; goView('slide'); await new Promise(r => setTimeout(r, 400));
    const pageBtns = [...document.querySelectorAll('[data-sfset="sq"]')].map(b => b.textContent);
    const tile = document.querySelector('.wsph'); const tw = tile ? tile.getBoundingClientRect().width : 0;
    const wordsA = [...document.querySelectorAll('[data-sfq]')].map(b => b.textContent).join('|');
    slideOpen = 'sb'; goView('slide'); await new Promise(r => setTimeout(r, 400));
    const wordsB = [...document.querySelectorAll('[data-sfq]')].map(b => b.textContent).join('|');
    const titleB = document.querySelector('[data-sf="title"]').value;
    document.querySelector('[data-sfset="sq"][data-v="land"]').click(); await new Promise(r => setTimeout(r, 300));
    const pressed = document.querySelector('[data-sfset="sq"][data-v="land"]').getAttribute('aria-pressed');
    return { pageBtns, tw, wordsA, wordsB, titleB, pressed, page: slides.get('sb').page, poster: !!document.querySelector('[data-print="slideposter"]'), kids: !!document.querySelector('[data-print="slidekids"]') };
  });
  assert.deepStrictEqual(ui.pageBtns, ['Letter', 'Landscape', 'Square']);
  assert.ok(ui.tw >= 100, 'photo tiles are larger, ' + ui.tw);
  assert.ok(/Soup is hot/.test(ui.wordsA) && !/Wash/.test(ui.wordsA), 'slide A shows only its words, ' + ui.wordsA);
  assert.ok(/Wash/.test(ui.wordsB) && !/Soup is hot/.test(ui.wordsB), 'slide B shows only its words, ' + ui.wordsB);
  assert.strictEqual(ui.titleB, 'Slide sb');
  assert.strictEqual(ui.pressed, 'true'); assert.strictEqual(ui.page, 'land');
  assert.ok(ui.poster && ui.kids, 'a slide offers the poster and child height prints');
  assert.deepStrictEqual(s.errors, []);
});

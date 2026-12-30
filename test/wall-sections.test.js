'use strict';
// Wall sections, a gathering page in Documentation (December 21, 2026). A wall spot is filled from a thread, the lens, a
// Project Wall, slides, Moments of the month or a class's plans, a holder can be exchanged, child height holders in the
// hallway take photos only, and the set prints as letter sheets and 11 by 17 sheets at each holder's size. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { start, browser, signedIn } = require('./fixture.js');
const jpg = async (w, h, c = [120, 160, 130]) => 'data:image/jpeg;base64,' + (await sharp({ create: { width: w, height: h, channels: 3, background: { r: c[0], g: c[1], b: c[2] } } }).jpeg().toBuffer()).toString('base64');
const sizes = b64 => { const s = Buffer.from(b64, 'base64').toString('latin1'); return [...s.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/g)].map(m => Math.round(+m[1]) + 'x' + Math.round(+m[2])); };
const capture = `window.__got=[];window.saveFile=async(blob,name)=>{const a=new Uint8Array(await blob.arrayBuffer());let t='';for(let i=0;i<a.length;i+=8192)t+=String.fromCharCode.apply(null,a.subarray(i,i+8192));window.__got.push({name,b64:btoa(t)})};`;

test('a hallway section fills from a thread, keeps child height to photos, exchanges and prints', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now();
  const fx = await start({ more: put => {
    put('threads/t1.json', { id: 't1', name: 'Creek walks', question: 'What stories does the creek hold for us?', classroom: 'South', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 20; i++) put(`notices/n${i}.json`, Object.assign({ id: 'n' + i, at: now - (30 - i) * day, classroom: 'South', by: 'Ann', threadId: 't1', children: [], noticed: `Moment ${i} at the creek.\nAva - "I see a duck ${i}"` }, i % 5 === 4 ? {} : { photo: { data: ph, w: 600, h: 800 } }, i === 2 ? { sample: true } : {}));
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(capture);
  const r = await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 600));
    const place = wsPlaces().find(p => p.id === 'O3'), c = wsCfg('O3'), F = wsFillWall(place, c);
    const kids = place.slots.filter(x => x.child).map(x => F.out[x.id]), all = place.slots.map(x => F.out[x.id]).filter(Boolean).map(i => i.key);
    document.querySelector('[data-wsslot="t1"]').click(); const before = F.out.t1.key; const btn = document.querySelector('[data-wspick^="n:"]'); const want = btn.dataset.wspick; btn.click();
    const after = wsFillWall(place, wsCfg('O3')).out.t1.key;
    await wsPrint(false); await wsPrint(true);
    wsPlaceId = 'K1'; renderWallsec(); const k1 = wsCfg('K1').src; wsPlaceId = 'O3'; renderWallsec();
    const cen = wsFillWall(place, wsCfg('O3')).out.p, cdoc = await wsItemDoc(cen, place.slots.find(x => x.id === 'p'));
plans.set('px', { id: 'px', type: 'classroom', classroom: 'South', weekOf: '2026-12-14' }); scans.set(lensKey('All'), { createdAt: 1, questionsAsked: LENS.questions, moments: [{ planId: 'px', quote: 'The children keep returning to chalk.', answers: ['Mixing chalk and water.'] }] });
    const lp = wsPool('lens:' + LENS.id + '|All', '', ''), lmi = lp.find(i => i.words), lmd = lmi ? await wsItemDoc(lmi, place.slots.find(x => x.id === 't1')) : null; scans.delete(lensKey('All'));
    return { lm: lmi && lmi.childOk === false && lmd && lmd.blocks[0].words, places: wsPlaces().map(p => p.id).join(','), cen: cen.key, intro: cdoc.intro, cphoto: cdoc.photos.length, cmoment: cen.moment, job: place.job, lensSrc: wsSources().filter(x => x[0].startsWith('lens:')).length, k1, n: place.slots.length, src: c.src, keys: all, kidsOk: kids.every(i => i && i.childOk), dup: all.length !== new Set(all).size, filled: all.length, before, want, after, title: document.querySelector('#main h2').textContent, got: window.__got }; });
  assert.strictEqual(r.title, 'Wall sections'); assert.match(r.job, /school-wide project/i); assert.ok(r.lensSrc >= 1 && r.k1 && r.k1.startsWith('lens:'), 'every lens is a source and the lens opens the hallway'); assert.strictEqual(r.n, 14); assert.strictEqual(r.src, 'thread:t1');
  assert.strictEqual(r.filled, 14); assert.strictEqual(r.lm, 'The children keep returning to chalk.', 'a lens moment from a plan is a words sheet'); assert.ok(!/entry-b/.test(r.places)); assert.strictEqual(r.cen, 'tc:t1', 'the centerpiece is the thread\'s own'); assert.match(r.intro, /What stories does the creek hold/); assert.strictEqual(r.cphoto, 1); assert.ok(!r.keys.includes('n:' + r.cmoment), 'its moment is not repeated'); assert.ok(r.kidsOk, 'child height holders carry photos of children'); assert.ok(!r.dup, 'no moment twice');
  assert.notStrictEqual(r.before, r.want); assert.strictEqual(r.after, r.want, 'the exchange holds');
  const [letter, big] = r.got; assert.match(letter.name, /Wall section Hallway, office door to adult bathroom on letter paper\.pdf/); assert.match(big.name, /11 by 17 sheets\.pdf/);
  const ls = sizes(letter.b64); assert.strictEqual(ls.filter(x => x === '792x612').length, 10, 'eight landscape letter and the two halves of the 11 by 17'); assert.strictEqual(ls.filter(x => x === '612x792').length, 5, 'five upright letter');
  assert.deepStrictEqual(sizes(big.b64), ['792x1224']);
  assert.doesNotMatch(Buffer.from(letter.b64, 'base64').toString('latin1'), /\(Ann\)/);
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

test('the entry wall set and a classroom display print at their sizes', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), now = new Date(), prev = new Date(now.getFullYear(), now.getMonth() - 1, 12, 10).getTime();
  const mon = (d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); })(now);
  const fx = await start({ more: put => {
    let k = 0; for (const room of ['West', 'North', 'South']) for (let i = 0; i < 5; i++) { const id = 'k' + (k++); put(`children/${id}.json`, { id, first: room[0] + 'kid' + i, last: 'Test', classroom: room });
      put(`notices/m${id}.json`, { id: 'm' + id, at: prev, classroom: room, by: 'Ann', children: [id], noticed: 'In the garden.', photo: { data: ph, w: 600, h: 800 } }); }
    put('plans/cp.json', { id: 'cp', type: 'classroom', classroom: 'West', weekOf: mon, educator: 'Ann', status: 'draft', fields: { intentions: 'Water and weight' }, createdAt: 1, updatedAt: 1 });
    for (const [id, g] of [['g1', 'Iris'], ['g2', 'Lavender']]) put(`plans/${id}.json`, { id, type: 'smallgroup', classroom: 'West', group: g, weekOf: mon, educator: 'Ann', status: 'draft', fields: { rationale: 'Something written.' }, createdAt: 1, updatedAt: 1 });
    put('plans/i1.json', { id: 'i1', type: 'individual', classroom: 'West', weekOf: mon, educator: 'Ann', focus: 'smallgroup', groups: [], fields: { rationale: 'A written plan.' }, status: 'draft', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 3; i++) put(`notices/e${i}.json`, Object.assign({ id: 'e' + i, at: Date.now() - 1000, classroom: 'West', by: 'Ann', planId: 'g1', children: [], noticed: 'Evidence ' + i + ' for the Iris plan.' }, i ? { photo: { data: ph, w: 600, h: 800 } } : {}));
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(() => { window.shFaceModel = async () => ({}); window.shFindFaces = async () => [{ x: 0.5, y: 0.35, r: 0.1 }]; });
  await s.p.evaluate(capture);
  const r = await s.p.evaluate(async () => { wsPlaceId = 'entry'; goView('wallsec'); await new Promise(r => setTimeout(r, 1200));
    const place = wsPlaces()[0], F = wsFillEntry(place, wsCfg('entry')); const kids = Object.values(F.out).filter(Boolean).map(x => x.c.id);
    await wsPrint(false); await wsPrint(true);
    wsPlaceId = 'room-west'; renderWallsec(); await new Promise(r => setTimeout(r, 400)); const rp = wsPlaces().find(p => p.id === 'room-west'), R = wsFillRoom(rp, wsCfg('room-west'));
    await wsPrint(false); await wsPrint(true);
    const mk = (room, n, dob) => Array.from({ length: n }, (_, i) => ({ c: { id: room + i, first: 'A' + String(i).padStart(2, '0'), classroom: room, dob } }));
    const real = wsEntrySheets([...mk('West', 15, '2024-03-01'), ...mk('North', 22, '2023-03-01'), ...mk('South', 17, '2022-03-01')], 8).map(x => x.room[0] + x.ids.length);
    const bx = place.slots.map(s => [s.x - WS_SZ[s.k][0] / 2, s.x + WS_SZ[s.k][0] / 2, s.top, s.top - WS_SZ[s.k][1]]), span = [Math.min(...bx.map(a => a[3])), Math.max(...bx.map(a => a[2])), Math.max(...bx.map(a => a[1])) - Math.min(...bx.map(a => a[0]))];
    return { heads: wsHeadParts(wsCfg('entry'), 2), sign: wsSign(wsCfg('entry')), sheets: wsEntrySheets(F.kids, 8), real, span, kids, uniq: new Set(kids).size, plans: ['b1', 'b2', 'b3'].map(k => R.out[k] && R.out[k].id), cp: R.out.cp && R.out.cp.id, ev: rp.slots.filter(x => x.role === 'ev' && R.out[x.id]).map(x => x.g + ':' + R.out[x.id].key), got: window.__got.map(g => ({ name: g.name, b64: g.b64 })) }; });
  // a class sheet shows its children's photos on the plan, and opening it lets a child's photo be changed
  await s.p.evaluate(() => { wsPlaceId = 'entry'; wsOpen = ''; renderWallsec(); }); await s.p.waitForTimeout(400);
  await s.p.click('[data-wsslot="cl1"]'); const cls = await s.p.evaluate(() => ({ imgs: document.querySelectorAll('[data-wsslot="cl1"] img').length, kids: [...document.querySelectorAll('[data-wsclasskid]')].map(b => b.dataset.wsclasskid) }));
  assert.ok(cls.imgs >= 2, 'photos on the class sheet tile'); assert.strictEqual(cls.kids.length, cls.imgs, 'each child of the sheet in the tray');
  await s.p.click(`[data-wsclasskid="${cls.kids[0]}"]`); const opts = await s.p.locator('[data-wsmotm]').count(); assert.ok(opts >= 1, 'the child\u2019s moments to choose from');
  if (opts > 1) { const want = await s.p.locator('[data-wsmotm][aria-pressed="false"]').first().getAttribute('data-wsmotm'); await s.p.locator('[data-wsmotm][aria-pressed="false"]').first().click();
    const now = await s.p.evaluate(([cid]) => { const pl = wsPlaces().find(p => p.id === 'entry'), F = wsFillEntry(pl, wsCfg('entry')); return F.kids.find(r => r.c.id === cid).p.n.id; }, want.split('|')); assert.strictEqual(now, want.split('|')[1], 'the chosen moment is on the sheet'); }
  assert.strictEqual(r.kids.length, 2, 'a single moment on each side of the Lens'); assert.strictEqual(r.uniq, 2);
  assert.deepStrictEqual(r.heads, ['Our', 'community'], 'the heading is shared between its two holders'); assert.strictEqual(r.sign, 'We belong here');
  assert.strictEqual(r.sheets.reduce((n, x) => n + x.ids.length, 0), 15, 'every child is on a class sheet'); assert.strictEqual(new Set(r.sheets.flatMap(x => x.ids)).size, 15); assert.strictEqual(r.sheets.length, 6, 'a class of five takes two sheets');
  assert.deepStrictEqual(r.real, ['S6', 'S6', 'S5', 'N8', 'N7', 'N7', 'W8', 'W7'], '54 children on eight sheets, the oldest class first');
  assert.ok(r.span[0] >= 13.5 && r.span[1] <= 76 && r.span[2] <= 36, 'one piece, a yard wide, with the mirror low');
  const [el, eb, rl, rb] = r.got;
  const els = sizes(el.b64); assert.ok(els.filter(x => x === '792x612').length >= 9, 'two heading sheets, the sign and six class sheets, sideways'); assert.strictEqual(els.filter(x => x === '612x792').length - 2 * sizes(eb.b64).length, 2, 'two upright single moments, and the Lens in two upright halves');
  assert.ok(sizes(eb.b64).every(x => x === '1224x792'), 'the Lens is the only 11 by 17 sheet, sideways');
  assert.strictEqual(r.cp, 'cp'); assert.deepStrictEqual(r.plans.slice().sort(), ['g1', 'g2', 'i1']);
  const g = rpIndex => r.ev.filter(x => x.startsWith(rpIndex + ':')).length; assert.ok(r.ev.some(x => /n:e0/.test(x)), 'a words only observation is evidence here');
  assert.strictEqual(r.ev.filter(x => /n:e\d/.test(x)).length, 3, 'the plan\'s own observations fill its holders');
  assert.ok(sizes(rl.b64).length >= 8 && sizes(rl.b64).every(x => x === '612x792'), 'plans, evidence and the Classroom plan in two upright halves'); assert.deepStrictEqual(sizes(rb.b64), ['1224x792']);
  assert.deepStrictEqual(s.errors, []);
  await s.close();
});

test('the director writes the words on a main sheet, and the project, thread and lens keep theirs', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now();
  const fx = await start({ more: put => {
    put('projects/p1.json', { id: 'p1', name: 'Kindness', status: 'active', classrooms: ['South'], threads: [], experience: 'Children were being destructive and it was hard on the group.', underneath: 'Perhaps children are working out belonging.', intent: 'We decided to live accountability.', wall: { sheets: [{ id: 's1', include: true, title: 'A start', photos: ['n1'] }] } });
    put('threads/t1.json', { id: 't1', name: 'Creek walks', question: 'What does the creek hold?', classroom: 'South', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 6; i++) put(`notices/n${i}.json`, { id: 'n' + i, at: now - (10 - i) * day, classroom: 'South', by: 'Ann', threadId: 't1', children: [], noticed: `Moment ${i} at the creek.\nAva - "I see a duck ${i}"`, photo: { data: ph, w: 600, h: 800 } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 500)); wsCfg('O3').src = 'project:p1'; renderWallsec(); });
  const lead = await s.p.evaluate(() => wsPlaces().find(p => p.id === 'O3').slots.find(x => x.lead).id);
  await s.p.click(`[data-wsslot="${lead}"]`); await s.p.click('[data-wswords]');
  const box = s.p.locator('[data-wsw="exp"]'); await box.waitFor();
  assert.match(await box.inputValue(), /destructive/);
  await box.fill(''); await box.pressSequentially('Children were asking big questions about belonging.', { delay: 15 });
  await s.p.evaluate(() => { window.__b = document.querySelector('[data-wsw="exp"]'); renderWallsec(); });
  assert.ok(await s.p.evaluate(() => window.__b === document.querySelector('[data-wsw="exp"]') && document.activeElement === window.__b), 'the box is never replaced while she writes');
  await s.p.locator('[data-wsw="t"]').fill('A community of kindness'); await s.p.locator('[data-wsw="intent"]').fill(''); await s.p.evaluate(() => document.activeElement.blur()); await s.p.waitForTimeout(1600);
  // Write more with TREE drafts one passage, and nothing changes until she chooses Use this
  await s.p.evaluate(() => { window.__asked = []; window.askRead = async (pr, o) => { window.__asked.push({ pr, o }); return { text: 'Children were asking big questions about belonging \u2014 and they kept returning to them.', enough: true, quote: wallQuotes().findIndex(q => /Rachel Carson/.test(q.by)) + 1, note: 'Added what the children returned to.' }; }; });
  await s.p.click('[data-wsmore="under"]'); await s.p.locator('[data-wsmoreq="under"]').fill('say why it matters'); await s.p.evaluate(() => renderWallsec());
  assert.strictEqual(await s.p.locator('[data-wsmoreq="under"]').inputValue(), 'say why it matters', 'the page stays still while she asks');
  const before = await s.p.locator('[data-wsw="under"]').inputValue(); await s.p.click('[data-wsmorego="under"]'); await s.p.locator('[data-wsmoreuse="under"]').waitFor();
  assert.strictEqual(await s.p.locator('[data-wsw="under"]').inputValue(), before, 'a draft changes nothing by itself');
  const more = await s.p.evaluate(() => ({ pr: window.__asked[0].pr, o: window.__asked[0].o, box: document.querySelector('[data-wsmorebox="under"]').textContent }));
  assert.match(more.pr, /say why it matters/); assert.match(more.pr, /Checked quotations/); assert.match(more.pr, /Rachel Carson, The Sense of Wonder, 1965/); assert.ok(!/Maya Angelou|Shakespeare|African Proverb/.test(more.pr), 'only quotes with a source are offered'); assert.strictEqual(more.o.purpose, 'wallwords');
  assert.match(more.box, /belonging, and they kept returning/, 'no dash reaches the draft'); assert.match(more.box, /A checked quote that fits/); assert.match(more.box, /Rachel Carson/);
  await s.p.click('[data-wsmoreuse="under"]'); await s.p.waitForTimeout(1500);
  assert.strictEqual(await s.p.locator('[data-wsw="under"]').inputValue(), 'Children were asking big questions about belonging, and they kept returning to them.');
  await s.p.locator('[data-wsw="under"]').fill('Perhaps children are working out belonging.'); await s.p.evaluate(() => document.activeElement.blur()); await s.p.waitForTimeout(1500);
  // an observation sheet with words can be written for the wall too, and a photo sheet at child height cannot
  const any = await s.p.evaluate(async () => { const place = wsPlaces().find(p => p.id === wsPlaceId), c = wsCfg(wsPlaceId), F = wsFillWall(place, c), sl = place.slots.find(x => !x.child && !x.lead && F.out[x.id] && F.out[x.id].key.startsWith('n:')), kid = place.slots.find(x => x.child && F.out[x.id]);
    if (!sl) return { none: true }; const M = wsMain(place, c, sl, F), raw = await M.make(true), part = dispParts(raw, '').find(x => x.f === 'text' || x.f === 'words'); dispItems()[M.key] = { [part.k]: { v: 'Written for the wall.' } };
    const fin = await wsItemDoc(F.out[sl.id], sl), txt = JSON.stringify(fin.blocks); delete dispItems()[M.key]; return { key: M.key, hit: /Written for the wall\./.test(txt), kid: kid ? !!wsMain(place, c, kid, F) : false, orig: notices.get(M.key.slice(7)).noticed }; });
  if (!any.none) { assert.match(any.key, /^item:n:/); assert.ok(any.hit, 'the sheet prints the wall wording'); assert.strictEqual(any.kid, false); assert.ok(!/Written for the wall/.test(any.orig), 'the observation keeps its own words'); }
  if (process.env.SHOT) await s.p.screenshot({ path: process.env.SHOT, fullPage: true });
  const r = await s.p.evaluate(async () => {
    const x = projects.get('p1'), d = wsOpening(x), wall = wallOpeningDoc(Object.assign({}, x, { wall: Object.assign({}, x.wall, { opening: true }) }));
    const saved = await new Promise(r => db.doc('settings/wallsec-words').onSnapshot(v => r(v.data())));
    // a thread's words belong to the moment, its question to the thread
    const th = threads.get('t1'), I = dispItems(), a = notices.get('n5'), c = notices.get('n4'), pr = dispParts(threadCenterDoc(th, a, true), 'n5');
    I['thread:t1'] = { i: { v: 'What does the water tell us?' }, [pr.find(q => q.f === 'words').k]: { v: 'I see a duck by the bank' } };
    const ta = threadCenterDoc(th, a), tc = threadCenterDoc(th, c);
    // the lens, measured with her words
    LENS.description = 'We see each child as capable.'; const lr = await lensPosterDoc('All', true); I['lens:' + LENS.id] = { i: { v: 'Each child arrives full of ideas.' } }; const lf = await lensPosterDoc('All');
    return { title: d.title, texts: d.blocks.map(b => b.text), wall: wall.title, orig: [x.name, x.experience], items: Object.keys(saved.items['project:p1']), tai: ta.intro, tq: ta.blocks[0].words, tci: tc.intro, tcq: tc.blocks[0].words, lr: lr.intro, lf: lf.intro, name: LENS.description, back: document.querySelectorAll('[data-wswback]').length };
  });
  assert.strictEqual(r.title, 'A community of kindness'); assert.strictEqual(r.wall, r.title, 'the Project Wall prints the same words');
  assert.deepStrictEqual(r.texts, ['Children were asking big questions about belonging.', 'Perhaps children are working out belonging.'], 'a blank passage comes off');
  assert.deepStrictEqual(r.orig, ['Kindness', 'Children were being destructive and it was hard on the group.'], 'the project keeps its own words');
  assert.deepStrictEqual(r.items.sort(), ['exp', 'intent', 't']); assert.strictEqual(r.back, 3);
  assert.strictEqual(r.tai, 'What does the water tell us?'); assert.strictEqual(r.tq, 'I see a duck by the bank'); assert.strictEqual(r.tci, r.tai); assert.match(r.tcq, /duck 4/, 'a new moment starts with its own words');
  assert.strictEqual(r.lr, 'We see each child as capable.'); assert.strictEqual(r.lf, 'Each child arrives full of ideas.'); assert.strictEqual(r.name, r.lr);
  await s.p.click('[data-wswback="exp"]'); await s.p.waitForTimeout(400);
  assert.match(await s.p.evaluate(() => wsOpening(projects.get('p1')).blocks[0].text), /destructive/, 'the original words come back');
  assert.deepStrictEqual(s.errors, []);
});

test('only the pieces marked as up count toward the children on display', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const day = 864e5, now = Date.now(), names = ['Ava', 'Ben', 'Cleo', 'Dov', 'Elsie', 'Finn'], hue = [[150, 180, 140], [200, 160, 120], [120, 150, 180]], shots = [];
  for (const c of hue) shots.push(await jpg(600, 800, c));
  const fx = await start({ more: put => {
    put('threads/t1.json', { id: 't1', name: 'Creek walks', question: 'What does the creek hold?', classroom: 'South', createdAt: 1, updatedAt: 1 });
    names.forEach((n, i) => put(`children/k${i}.json`, { id: 'k' + i, first: n, last: 'T', classroom: i < 3 ? 'South' : 'North', dob: '2022-05-01', status: 'active' }));
    for (let i = 0; i < 9; i++) put(`notices/n${i}.json`, { id: 'n' + i, at: now - (12 - i) * day, classroom: 'South', by: 'Ann', threadId: 't1', children: i === 4 ? ['k0', 'k1'] : ['k' + (i % 5)], noticed: `Moment ${i} at the creek.`, photo: { data: shots[i % 3], w: 600, h: 800 } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 600)); wsCfg('O3').src = 'thread:t1'; renderWallsec(); });
  const read = () => s.p.evaluate(() => ({ n: wsShownCounts(), items: Object.values(wsShown()), can: Object.values(wsFillWall(wsPlaces().find(p => p.id === 'O3'), wsCfg('O3')).out).filter(Boolean).length }));
  assert.deepStrictEqual((await read()).n, {}, 'looking at a section counts nothing');
  await s.p.click('[data-wsmark="start"]'); await s.p.click('[data-wsmark="all"]');
  const all = await read(); assert.strictEqual(all.items.length, all.can);
  const n6 = await s.p.evaluate(() => { const F = wsFillWall(wsPlaces().find(p => p.id === 'O3'), wsCfg('O3')); return Object.keys(F.out).find(k => F.out[k] && F.out[k].key === 'n:n6'); });
  await s.p.click(`[data-wsslot="${n6}"]`); const less = await read();
  assert.strictEqual(less.items.length, all.can - 1, 'a piece not used is left out'); assert.strictEqual(less.n.k1, all.n.k1 - 1);
  if (process.env.SHOT2) await s.p.addStyleTag({ content: "header,.fab,[class*=fab]{visibility:hidden!important;position:static!important}" }), await s.p.locator('#main').screenshot({ path: process.env.SHOT2 });
  await s.p.click('[data-wsmark="done"]'); await s.p.waitForTimeout(1500);
  const r = await s.p.evaluate(async () => { const saved = await new Promise(q => db.doc('settings/wallsec-' + wsShownId()).onSnapshot(v => q(v.data())));
    const before = JSON.stringify(wsShownCounts()); wsCfg('O3').picks = {}; wsCfg('O3').src = 'slides'; renderWallsec();
    return { saved: Object.keys(saved.items).length, same: before === JSON.stringify(wsShownCounts()), text: document.querySelector('#main').textContent }; });
  assert.strictEqual(r.saved, less.items.length); assert.ok(r.same, 'a piece still counts after the wall changes'); assert.match(r.text, /Finn[^]*Not yet/); assert.match(r.text, /2 of 6 not shown yet/);
  // a child's record, after the wall has changed. The check comes off for that child alone, and goes back
  await s.p.click('[data-wskid="k0"]'); const rows = s.p.locator('[data-wsup]'), had = less.n.k0;
  assert.strictEqual(await rows.count(), had); assert.strictEqual(await s.p.locator('label:has([data-wsup]) img').count(), had, 'each piece shows its photo');
  const both = less.items.find(x => x.key === 'n:n4') || less.items.find(x => x.kids.length === 2), mark = await s.p.evaluate(key => Object.entries(wsShown()).find(e => e[1].key === key)[0], both.key), box = s.p.locator(`[data-wsup="${mark}"]`);
  await box.uncheck();
  if (process.env.SHOT3) await s.p.locator('#main').screenshot({ path: process.env.SHOT3 });
  const off = await read(); assert.strictEqual(off.n.k0 || 0, had - 1); assert.strictEqual(off.n.k1, less.n.k1, 'another child in the same photo still counts'); assert.strictEqual(await rows.count(), had, 'the piece stays in the record');
  await s.p.waitForTimeout(1500); assert.deepStrictEqual(await s.p.evaluate(m => new Promise(q => db.doc('settings/wallsec-' + wsShownId()).onSnapshot(v => q(v.data().items[m].off))), mark), ['k0']);
  await box.check(); assert.strictEqual((await read()).n.k0, had);
  // a second page, open at the same time, takes every mark off, one of them made moments before. They stay off for both
  await s.p.evaluate(async () => { wsCfg('O3').src = 'thread:t1'; const pl = wsPlaces().find(p => p.id === 'O3'), F = wsFillWall(pl, wsCfg('O3')), sl = pl.slots.find(x => F.out[x.id] && F.out[x.id].key === 'n:n6'); wsMark(pl, sl, F.out[sl.id], true); wsSave(wsShownId()); await new Promise(r => setTimeout(r, 1500)); });
  const s2 = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s2.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 1200)); });
  assert.strictEqual(await s2.p.evaluate(() => Object.keys(wsShown()).length), less.items.length + 1);
  await s2.p.evaluate(async () => { wsCfg(wsShownId()).items = {}; wsSave(wsShownId()); await new Promise(r => setTimeout(r, 1800)); });
  await s2.p.reload(); await s2.p.waitForFunction(() => typeof db !== 'undefined' && db);
  assert.deepStrictEqual(await s2.p.evaluate(async () => { goView('wallsec'); await new Promise(r => setTimeout(r, 1500)); return [wsGot.has(wsShownId()), Object.keys(wsShown()).length]; }), [true, 0], 'a mark taken off does not come back');
  await s.p.evaluate(() => { wsCfg('O3').src = 'thread:t1'; renderWallsec(); });
  assert.deepStrictEqual(s.errors, []);
});

test('photos already on a wall are offered last, and the children vary', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now();
  const fx = await start({ more: put => {
    put('threads/t1.json', { id: 't1', name: 'Creek walks', question: 'What does the creek hold?', classroom: 'South', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 10; i++) put(`children/k${i}.json`, { id: 'k' + i, first: 'Kid' + i, classroom: 'South', dob: '2022-05-01', status: 'active' });
    // the earliest twenty are all of one child, and the rest are one each
    for (let i = 0; i < 40; i++) put(`notices/n${i}.json`, { id: 'n' + i, at: now - (45 - i) * day, classroom: 'South', by: 'Ann', threadId: 't1', children: ['k' + (i < 20 ? 0 : i % 10)], noticed: `Moment ${i} at the creek.`, photo: { data: ph, w: 600, h: 800 } });
  } });
  const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 800)); wsCfg('O3').src = 'thread:t1'; wsCfg('O3').src2 = 'none'; wsCfg('O7').src2 = 'none'; renderWallsec();
    window.ids = id => { const p = wsPlaces().find(x => x.id === id), F = wsFillAt(p, wsCfg(id)); return p.slots.map(x => F.out[x.id]).filter(Boolean).flatMap(i => wsPieceIds(i)); };
    window.kids = l => { const n = {}; for (const i of l) for (const k of notices.get(i).children) n[k] = (n[k] || 0) + 1; return n; }; });
  const one = await s.p.evaluate(() => { const l = ids('O3'), p = wsPlaces().find(x => x.id === 'O3'), F = wsFillAt(p, wsCfg('O3')), rows = [true, false].map(c => p.slots.filter(x => !x.lead && !!x.child === c).sort((a, b) => b.top - a.top || a.x - b.x).map(x => F.out[x.id].at)); return { l, n: kids(l), rows }; });
  assert.strictEqual(one.l.length, 14); assert.strictEqual(Object.keys(one.n).length, 10, 'every child is in the set'); assert.ok(Math.max(...Object.values(one.n)) <= 2, 'no child is repeated while another waits');
  for (const r of one.rows) assert.deepStrictEqual(r, r.slice().sort((x, y) => x - y), 'the rows still hang in date order');
  await s.p.click('[data-wsmark="start"]'); await s.p.click('[data-wsmark="all"]'); await s.p.click('[data-wsmark="done"]'); await s.p.waitForTimeout(1200);
  assert.deepStrictEqual(await s.p.evaluate(() => ids('O3')), one.l, 'a marked set stays as it hangs');
  // another place with the same thread, and the same place after it starts over
  const next = await s.p.evaluate(() => { wsCfg('O7').src = 'thread:t1'; const c = wsCfg('O3'); Object.assign(wsCfg('O7'), { from: c.from, to: c.to }); return ids('O7'); });
  assert.deepStrictEqual(next.filter(i => one.l.includes(i)), [], 'another place gets other photos');
  await s.p.click('[data-wsreset]'); const two = await s.p.evaluate(() => ids('O3'));
  assert.strictEqual(two.length, 14); assert.deepStrictEqual(two.filter(i => one.l.includes(i)), [], 'starting over brings other photos');
  // the choices for a holder put the used ones last, and say so
  await s.p.evaluate(() => { const p = wsPlaces().find(x => x.id === 'O3'); wsOpen = p.slots.find(x => !x.lead && !x.child).id; renderWallsec(); });
  const tray = await s.p.evaluate(() => [...document.querySelectorAll('[data-wspick^="n:"]')].map(x => /Already on a wall/.test(x.textContent)));
  assert.ok(tray.includes(true) && tray.includes(false)); assert.strictEqual(tray.lastIndexOf(false) < tray.indexOf(true), true, 'the used ones come last');
  // the printed set carries no footer, no page mark and no tape note
  const text = await s.p.evaluate(async cap => { eval(cap); await wsPrint(false); const a = window.__got[0]; return { name: a.name, b64: a.b64 }; }, capture);
  if (process.env.SHOT4) require('fs').writeFileSync(process.env.SHOT4, Buffer.from(text.b64, 'base64'));
  assert.ok(sizes(text.b64).length === 15, 'the center sheet in two halves and thirteen letter sheets');
  { const raw = Buffer.from(text.b64, 'base64').toString('latin1'); assert.strictEqual((raw.match(/\/Subtype\s*\/Image/g) || []).length, 15, 'one plain picture a page'); assert.ok(!/\/Subtype\s*\/Form/.test(raw) && !/\/FontFile/.test(raw), 'nothing a printer can stall on'); }
  const foot = await s.p.evaluate(async () => { const o = displayFoot; let drew = 0; displayFoot = (doc, A, pi) => { if (!(pi && pi.noFoot)) drew++; o(doc, A, pi); }; try { await wsDocBlob(threadCenterDoc(threads.get('t1'), notices.get('n39')), 'P'); await wsDocBlob(momentDoc(notices.get('n30')), 'L'); } finally { displayFoot = o; } return drew; });
  assert.strictEqual(foot, 0, 'no display sheet draws a footer');
  // the sheet is used almost to its edge, inside what the printer can reach
  const room = await s.p.evaluate(() => { const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), out = []; for (const [w, h] of [[600, 800], [800, 600], [700, 700]]) for (const land of [true, false]) {
    const md = Object.assign({}, momentDoc(notices.get('n30')), { noFoot: true, sideHead: land, lp: land, pos: land ? 'left' : 'top', title: '', photos: [{ key: 'n30', src: '', w, h }] }), L = cLayout(doc, md, ACC.story), im = L.ops.find(o => o.t === 'img');
    out.push({ edge: Math.min(im.x, im.y, L.PW - im.x - im.w, L.PH - im.y - im.h), full: Math.max(im.w / (L.PW - 44), im.h / (L.PH - 44)), area: im.w * im.h / (L.PW * L.PH) }); } return out; });
  for (const x of room) { assert.ok(x.edge >= 18, 'inside the printer edge'); assert.ok(x.area > .42, 'the photo leads the sheet, ' + JSON.stringify(room)); }
  const twice = await s.p.evaluate(() => { const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), at = noFoot => cLayout(doc, { centered: true, display: true, noFoot, sideHead: true, lp: true, pos: 'left', title: '"Shake, shake"', details: ['West class'], photos: [{ key: 'n30', src: '', w: 800, h: 600 }], blocks: [{ t: 'quote', words: 'Shake, shake', by: '' }] }, ACC.story).ops.filter(o => o.t === 'text' && o.k === 'bm').length > 0; return [at(true), at(false)]; });
  assert.deepStrictEqual(twice, [false, true], 'words that are the title print once on a wall');
  // a reading with an upright photo stands beside it, every answer kept, inside the sheet
  const lens = await s.p.evaluate(() => { const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), S = i => ({ t: 'sect', label: 'What did the child notice ' + i, text: 'The answer number ' + i + ' names what the child tried with the water and the stones.' }), B = PW * .86;
    const L = cLayout(doc, { centered: true, display: true, noFoot: true, onePage: true, title: 'Our lens', intro: 'We look closely.', details: ['South class'], pw: B, ph: B * 17 / 11, photos: [{ key: 'n30', src: '', w: 600, h: 800 }], blocks: [{ t: 'quote', words: 'It floats', by: '' }, S(1), S(2), S(3), { t: 'box', text: 'A line that inspires us.', by: 'Someone' }] }, ACC.individual), im = L.ops.find(o => o.t === 'img');
    return { split: L.split, h: im.h / L.PH, s: L.s, labels: L.ops.filter(o => o.t === 'text' && /[123]\?*$/.test(o.txt) && o.cs).length, low: Math.max(...L.ops.filter(o => o.t === 'text').map(o => o.y)) < L.PH - 18 }; });
  assert.ok(lens.split && lens.h > .38 && lens.s >= 1 && lens.low, JSON.stringify(lens)); assert.strictEqual(lens.labels, 3, 'every answer stays');
  // a set marked before its pieces were kept in place still holds
  const kept = await s.p.evaluate(() => { const c = wsCfg('O3'), p = wsPlaces().find(x => x.id === 'O3'), l = ids('O3'); const F = wsFillAt(p, c); p.slots.forEach(x => F.out[x.id] && wsMark(p, x, F.out[x.id], true)); c.picks = {}; delete c.pins; renderWallsec(); return [l, ids('O3')]; });
  assert.deepStrictEqual(kept[1], kept[0], 'an earlier marked set does not change on the page');
  const ti = await s.p.evaluate(() => { const L = 'NovaLee helps to collect items from our garden to add into the creations being made in the mud kitchen.', cut = 'NovaLee helps to collect items from our', S = 'I know the boys put a stool on the creek to represent a bridge.';
    const doc = TREE_KIT.pdf({ unit: 'pt', format: 'letter' }), long = 'The children carried every bucket from the creek to the garden beds and back again before the rain came in the afternoon', h = cLayout(doc, { centered: true, display: true, noFoot: true, sideHead: true, lp: true, pos: 'left', title: long, details: [], photos: [{ key: 'n30', src: '', w: 600, h: 800 }], blocks: [] }, ACC.story).ops.filter(o => o.t === 'text' && o.k === 'bs').map(o => o.txt).join(' ');
    return [wholeTitle(cut, [L], []), wholeTitle(cut, [L], [L]), wholeTitle('I know the boys put a stool on the creek', [S], []), wholeTitle('Rhythm Sticks', ['Rhythm sticks have become a fixture.'], []), wholeTitle('From bunnies to goats, a morning', ['From bunnies to goats, a morning\nFrom bunnies to goats, a morning of care.'], []), h === long, obsLabel({ noticed: 'They walked to the creek and looked for the place where the water turns around the stones. Then lunch.', photo: {} })]; });
  assert.deepStrictEqual(ti, ['', '', 'I know the boys put a stool on the creek to represent a bridge', 'Rhythm Sticks', 'From bunnies to goats, a morning', true, 'They walked to the creek and looked for the place where the water turns around the stones.'], 'no title stops in the middle');
  assert.deepStrictEqual(s.errors, []);
});

test('two displays never offer the same moment, and children and classes vary', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now(), R = ['South', 'North', 'West'];
  const fx = await start({ more: put => {
    for (const id of ['t1', 't2']) put(`threads/${id}.json`, { id, name: 'Thread ' + id, question: 'What is here?', classroom: '', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 12; i++) put(`children/k${i}.json`, { id: 'k' + i, first: 'Kid' + i, classroom: R[i % 3], dob: '2022-05-01', status: 'active' });
    // most moments are South's, and every fourth is a second photo of the moment before it
    for (let i = 0; i < 44; i++) { const g = i % 4 === 3 ? i - 1 : i, k = (i >> 2) % 2 ? (g * 5) % 12 : (g % 4) * 3; put(`notices/n${i}.json`, { id: 'n' + i, at: now - (50 - g) * day, classroom: R[k % 3], by: 'Ann', threadId: 't1', threadIds: ['t1', 't2'], children: ['k' + k], noticed: `Moment ${g} at the creek, where the water moved over the stones.`, photo: { data: ph, w: 600, h: 800 } }); }
  } });
  const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 800));
    for (const id of ['O3', 'K3']) Object.assign(wsCfg(id), { src: 'thread:t1', from: '2020-01-01', to: '2030-01-01', picks: {} });
    const ids = id => { const p = wsPlaces().find(x => x.id === id), F = wsFillAt(p, wsCfg(id)); return p.slots.map(x => F.out[x.id]).filter(Boolean).flatMap(i => wsPieceIds(i)); };
    await null; const a = ids('O3'); await null; const c = ids('K3'); const cnt = (l, f) => l.reduce((n, i) => { const k = f(notices.get(i)); n[k] = (n[k] || 0) + 1; return n; }, {});
    return { a: a.map(wsMoment), c: c.map(wsMoment), kids: cnt(a, n => n.children[0]), rooms: cnt(a, n => n.classroom) }; });
  assert.strictEqual(r.a.length, 14); assert.strictEqual(new Set(r.a).size, 14, 'no moment twice in a section'); assert.ok(r.c.length > 8); assert.deepStrictEqual(r.c.filter(m => r.a.includes(m)), [], 'nor in two displays, though neither is printed or marked');
  // exchanging one holder leaves every other holder as it was, and Shuffle still brings a new set after
  const at = () => s.p.evaluate(() => { const p = wsPlaces().find(x => x.id === 'O3'), F = wsFillAt(p, wsCfg('O3')); return Object.fromEntries(p.slots.map(x => [x.id, F.out[x.id] ? F.out[x.id].key : ''])); });
  await s.p.evaluate(() => { wsPlaceId = 'O3'; renderWallsec(); }); const b0 = await at();
  for (const id of ['c2', 't1']) { const was = await at(); await s.p.click(`[data-wsslot="${id}"]`); await s.p.click('[data-wspick^="n:"]'); const now2 = await at();
    assert.notStrictEqual(now2[id], was[id]); assert.deepStrictEqual(Object.keys(was).filter(k => k !== id && was[k] !== now2[k]), [], 'only the holder exchanged changes'); }
  await s.p.click('[data-wsslot="m1"]'); await s.p.click('[data-wspick="empty"]'); const e1 = await at(); assert.strictEqual(e1.m1, ''); assert.strictEqual(Object.keys(b0).filter(k => e1[k] !== b0[k]).length, 3);
  await s.p.click('[data-wsshuffle]'); const sh = await at(); assert.ok(Object.keys(sh).filter(k => sh[k] !== e1[k]).length > 3, 'Shuffle still changes the rest'); assert.strictEqual(sh.m1, '');
  assert.ok(Math.max(...Object.values(r.kids)) <= 2, JSON.stringify(r.kids)); assert.strictEqual(Object.keys(r.rooms).length, 3); assert.ok(Math.max(...Object.values(r.rooms)) - Math.min(...Object.values(r.rooms)) <= 3, JSON.stringify(r.rooms));
  assert.deepStrictEqual(s.errors, []);
});

test('TREE suggests related moments, then a mix, for holders a source cannot fill', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ph = await jpg(600, 800), day = 864e5, now = Date.now(), R = ['South', 'North', 'West'];
  const fx = await start({ more: put => {
    put('threads/t1.json', { id: 't1', name: 'Creek walks', question: 'What does the creek water carry?', classroom: 'South', createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 12; i++) put(`children/k${i}.json`, { id: 'k' + i, first: 'Kid' + i, classroom: R[i % 3], dob: '2022-05-01', status: 'active' });
    const N = (i, text, th) => put(`notices/n${i}.json`, Object.assign({ id: 'n' + i, at: now - (60 - i) * day, classroom: R[i % 3], by: 'Ann', children: ['k' + i % 12], noticed: text, photo: { data: ph, w: 600, h: 800 } }, th ? { threadId: 't1' } : {}));
    for (let i = 0; i < 4; i++) N(i, `Walk ${i}. The creek water carried leaves past the stones and under the bridge.`, true);
    for (let i = 4; i < 12; i++) N(i, `Day ${i}. Buckets of creek water were carried to the stones by the garden bridge.`);
    for (let i = 12; i < 40; i++) N(i, `Easel ${i}. Thick purple paint covered the paper with a wide brush and a sponge.`);
  } });
  const b = await chromium.launch(); t.after(async () => { await b.close(); await fx.stop(); });
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  const r = await s.p.evaluate(async () => { wsPlaceId = 'O3'; goView('wallsec'); await new Promise(r => setTimeout(r, 800)); const c = wsCfg('O3'); Object.assign(c, { src: 'thread:t1', from: '2020-01-01', to: '2030-01-01', picks: {} }); renderWallsec();
    const P = wsPlaces().find(x => x.id === 'O3'), look = () => { const F = wsFillWall(P, c), l = P.slots.map(x => F.out[x.id]).filter(Boolean); return { n: l.length, tiers: l.map(i => i.tier || 0).sort().join(''), rel: l.filter(i => i.tier === 1).every(i => /creek/.test(notices.get(i.key.slice(2)).noticed)), keys: l.map(i => i.key).sort().join(), dup: new Set(l.flatMap(i => wsPieceIds(i))).size }; };
    const note = document.querySelector('#main .hint').textContent, menu = [...document.querySelectorAll('[data-ws="src"] option')].map(o => o.textContent).filter(x => /mix/.test(x)).length, a = look();
    document.querySelector('[data-wsshuffle]').click(); const sh = look(); c.src2 = 'none'; const none = look(); c.src2 = ''; c.src = 'mix:North'; c.picks = {}; c.pins = {}; const F = wsFillWall(P, c), mix = P.slots.map(x => F.out[x.id]).filter(Boolean);
    return { a, sh, none, note, menu, mix: mix.length, north: mix.every(i => notices.get(i.key.slice(2)).classroom === 'North'), linked: [...notices.values()].filter(n => n.threadId === 't1').length }; });
  // a source whose own moments are all of the same few children gives way to related moments of other children
  const few = await s.p.evaluate(() => { const Y = wsYearPool(); threads.set('tf', { id: 'tf', name: 'Creek bridge', question: 'What does the creek bridge hold?' }); for (let i = 0; i < 10; i++) notices.set('f' + i, Object.assign({}, notices.get('n0'), { id: 'f' + i, threadId: 'tf', group: '', children: ['k' + i % 2], noticed: `Bridge day ${i}. The creek water ran under the stones of the bridge.`, at: Date.now() - (30 - i) * 864e5 })); wsYear = null;
    const c = { src: 'thread:tf', from: '2020-01-01', to: '2030-01-01', picks: {} }, P = wsPlaces().find(x => x.id === 'K8'), F = wsFillWall(P, c), n = {}; P.slots.map(x => F.out[x.id]).filter(Boolean).forEach(i => wsPieceKids(i).forEach(k => { n[k] = (n[k] || 0) + 1; })); for (let i = 0; i < 10; i++) notices.delete('f' + i); threads.delete('tf'); wsYear = null; return n; });
  assert.ok(Math.max(...Object.values(few)) <= 2 && Object.keys(few).length >= 8, 'no child more than twice, ' + JSON.stringify(few));
  // the year's record decides. Children already on display more than most wait, though nothing of theirs hangs today
  const yr = await s.p.evaluate(() => { const c = { src: 'mix:All', from: '2020-01-01', to: '2030-01-01', picks: {} }, P = wsPlaces().find(x => x.id === 'K8'), kids = () => { const F = wsFillWall(P, c), n = {}; P.slots.map(x => F.out[x.id]).filter(Boolean).forEach(i => wsPieceKids(i).forEach(k => { n[k] = (n[k] || 0) + 1; })); return n; };
    const before = kids(), who = Object.keys(before).slice(0, 3), I = wsShown(); for (let i = 0; i < 5; i++) for (const k of who) I['old|' + k + i] = { key: 'n:gone' + k + i, place: 'O1', kids: [k], ids: [], at: 1 }; const after = kids(); for (const k of Object.keys(I)) if (k.startsWith('old|')) delete I[k]; return [before, after, who]; });
  assert.strictEqual(yr[2].length, 3); assert.ok(Object.keys(yr[1]).length >= 5 && yr[2].every(k => !yr[1][k]), 'children ahead for the year wait, ' + JSON.stringify(yr));
  assert.strictEqual(r.a.n, 14, 'every holder is filled'); assert.strictEqual(r.a.dup, 14); assert.match(r.a.tiers, /^0{4,5}1{8}2+$/, 'its own moments, then the related ones, then a mix'); assert.ok(r.a.rel, 'related moments share the source\'s words');
  assert.match(r.note, /TREE filled 8 with related moments and \d from a mix of the year/); assert.strictEqual(r.menu, 4);
  // a source named for cooking reads baking and chopping as its own, and the find box reaches any moment of the year
  const kin = await s.p.evaluate(() => { const Y = wsYearPool(); Y.rel.clear(); threads.set('tc', { id: 'tc', name: 'Cooking with tools they are trusted with', question: 'What can they do by themselves?' });
    const mk = (id, text) => notices.set(id, Object.assign({}, notices.get('n20'), { id, noticed: text, group: '', at: Date.now() - 5 * 864e5 })); mk('x1', 'Ben was chopping apples and baking muffins with the small knife.'); mk('x2', 'Tools for the sand, a shovel and a sieve, were trusted to the group.'); wsYear = null;
    const r = wsRelated('thread:tc', []).map(i => i.key); return [r[0], r.includes('n:x2') ? r.indexOf('n:x2') > 0 : true, wsFind('muffin').map(i => i.key), wsFind('purple sponge').length, [wsStem('cooking'), wsStem('baked'), wsStem('eggs'), wsStem('chopping')]]; });
  assert.deepStrictEqual(kin, ['n:x1', true, ['n:x1'], 28, ['cook', 'bak', 'egg', 'chop']]);
  await s.p.evaluate(() => { const c = wsCfg('O3'); c.src = 'thread:t1'; c.src2 = ''; c.picks = {}; c.pins = {}; wsOpen = 'm2'; renderWallsec(); });
  const before = await s.p.evaluate(() => { const p = wsPlaces().find(x => x.id === 'O3'), F = wsFillAt(p, wsCfg('O3')); return Object.fromEntries(p.slots.map(x => [x.id, (F.out[x.id] || {}).key])); });
  await s.p.locator('[data-wsfind]').pressSequentially('muffin', { delay: 20 }); await s.p.waitForSelector('#wsfound [data-wspick="n:x1"]');
  assert.ok(await s.p.evaluate(() => document.activeElement.dataset.wsfind != null && document.activeElement.value === 'muffin'), 'typing is not interrupted');
  await s.p.click('#wsfound [data-wspick="n:x1"]'); const after = await s.p.evaluate(() => { const p = wsPlaces().find(x => x.id === 'O3'), F = wsFillAt(p, wsCfg('O3')); return Object.fromEntries(p.slots.map(x => [x.id, (F.out[x.id] || {}).key])); });
  assert.strictEqual(after.m2, 'n:x1'); assert.deepStrictEqual(Object.keys(before).filter(k => k !== 'm2' && before[k] !== after[k]), [], 'a found moment goes in its holder and nothing else moves');
  assert.strictEqual(r.sh.n, 14); assert.notStrictEqual(r.sh.keys, r.a.keys, 'Shuffle brings a different set'); assert.ok(r.none.n <= 5, 'None leaves them empty');
  assert.strictEqual(r.mix, 13, 'every North moment there is'); assert.ok(r.north); assert.strictEqual(r.linked, 4, 'nothing is added to the thread');
  assert.deepStrictEqual(s.errors, []);
});

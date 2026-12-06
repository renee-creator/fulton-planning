'use strict';
// Kaymbu Moments brought in straight from Kaymbu. The children tagged in Kaymbu, a photo already in TREE, the screener and
// one post as one observation, checked with made-up records and made-up photos. Nothing here reaches Kaymbu.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');

const recs = () => ({ notices: new Map(), children: new Map(), settings: new Map(), drafts: new Map(), clips: new Map(), kaymbu: new Map() });
function setup(extra, ask) {
  const store = { ready: true, recs: recs() };
  const kid = (id, first, last, classroom, group) => store.recs.children.set(id, { doc: { first, last, classroom, group } });
  kid('c1', 'Wren', 'Alder', 'North', 'Marigold'); kid('c2', 'Pip', 'Birch', 'North', 'Marigold'); kid('c3', 'Pip', 'Cedar', 'South', 'Iris');
  store.recs.settings.set('main', { doc: { classrooms: ['West', 'North', 'South'], groups: [{ name: 'Marigold', room: 'North', educator: 'Dee' }, { name: 'Iris', room: 'South', educator: 'Ann' }] } });
  const photos = new Map(); let kept = 0; const posts = [];
  const kaymbu = {
    laDay: t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t)),
    mondayOf: d => d, postGroup: (t, r, d) => 'g-' + t.slice(0, 5) + r + d,
    getBuf: async url => ({ status: 200, type: 'image/jpeg', buf: photos.get(url.split('/').pop()) }),
    bestPhoto: async url => ({ buf: Buffer.from('x'), url, w: 2000, h: 1500 }), keepPhoto: async () => 'p' + (++kept), size: () => ({ w: 400, h: 300 }),
    kidsPlace: ids => { const ks = ids.map(i => store.recs.children.get(i).doc); if (!ks.length) return {}; const one = a => a.every(x => x === a[0]) ? a[0] : '';
      const g = one(ks.map(k => k.group)); return { room: one(ks.map(k => k.classroom)), group: g ? { name: g, room: one(ks.map(k => k.classroom)) } : null }; },
    groupLead: (g, r) => ({ 'Marigold|North': 'Dee', 'Iris|South': 'Ann' })[g + '|' + r] || '',
  };
  const pull = require('../kaymbu-pull.js')({ store, log: () => {}, kaymbu, noteChange: () => {}, scheduleSave: () => {}, askClaude: ask || (async () => ({ status: 200, text: JSON.stringify({ content: [{ text: '{"keep":false,"why":"A menu for families"}' }] }) })),
    video: { fromKaymbu: async () => 'v1' }, onPost: (ids, o) => posts.push([ids, o]) });
  return Object.assign({ store, pull, photos, posts, kaymbu }, extra || {});
}
// a busy photo with plenty of edges, a near copy of it, and a dark one
async function img(seed, dark) {
  const w = 120, h = 90, px = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = i % w, y = Math.floor(i / w); const v = dark ? 8 : ((((x >> 3) + (y >> 3) + seed) & 1) ? 230 : 20) + ((x * 7 + y * 13 + seed * 31) % 17); px.fill(v, i * 3, i * 3 + 3); }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();
}
const T = '2026-10-21T17:00:00.000Z';
const mom = (id, o) => Object.assign({ _id: id, type: 'image', students: [], studentInfo: {}, classroomName: 'North', caption: '', annotation: '', dateCaptured: T, creationDate: T,
  pictureThumb: `/media/x/${id}-aaaa_bbbb_thumb.jpg`, isPrivate: false }, o);
const tag = (...names) => ({ students: names.map((n, i) => 's' + i), studentInfo: Object.fromEntries(names.map((n, i) => ['s' + i, { firstName: n.split(' ')[0], lastName: n.split(' ')[1] || '' }])) });

test('the photo name matches a Moment shared by email', () => {
  const { pull } = setup();
  assert.strictEqual(pull.keyOf({ pictureThumb: '/media/57b/2026/moments/8/f/7/f/8f7f-uu_322b_thumb.jpg' }), '8f7f-uu_322b.jpg');
  assert.strictEqual(pull.keyOf({ pictureThumb: '/moments/53/videos/28fd_a92e_thumb.jpg' }), '28fd_a92e.jpg');
  assert.strictEqual(pull.keyOf({ _id: 'abc' }), 'km-abc');
});

test('children are matched by first and last name, and a first name one child has', () => {
  const { pull } = setup();
  assert.deepStrictEqual(pull.matchChildren([{ first: 'Pip', last: 'Cedar' }, { first: 'Wren', last: '' }]), { ids: ['c3', 'c1'], unmatched: [] });
  assert.deepStrictEqual(pull.matchChildren([{ first: 'Pip', last: '' }, { first: 'Juno', last: 'Fir' }]), { ids: [], unmatched: ['Pip', 'Juno Fir'] }, 'two children named Pip and a child TREE does not have are left for an educator');
});

test('one post comes in as one observation, and the screener sets aside without deleting', async () => {
  const x = setup();
  x.photos.set('m1-aaaa_bbbb_thumb.jpg', await img(1)); x.photos.set('m2-aaaa_bbbb_thumb.jpg', await img(1)); x.photos.set('m3-aaaa_bbbb_thumb.jpg', await img(0, true));
  x.photos.set('m4-aaaa_bbbb_thumb.jpg', await img(2)); x.photos.set('m5-aaaa_bbbb_thumb.jpg', await img(3));
  const post = [mom('m1', Object.assign({ batchId: 'b1', caption: 'Corn grinding', annotation: 'Wren grinds the corn while Pip pours.' }, tag('Wren Alder', 'Pip Birch'))),
    mom('m2', Object.assign({ batchId: 'b1' }, tag('Wren Alder'))), mom('m3', Object.assign({ batchId: 'b1' }, tag('Pip Birch'))), mom('m4', Object.assign({ batchId: 'b1' }, tag('Pip Birch')))];
  const r = await x.pull.takePost(post, {});
  assert.strictEqual(r.kept, 2, 'the clearest of two near copies and one other photo');
  assert.deepStrictEqual(r.reasons, { dark: 1, similar: 1 });
  const ns = [...x.store.recs.notices.values()].map(v => v.doc);
  assert.ok(ns.every(n => n.noticed === 'Corn grinding\nWren grinds the corn while Pip pours.'), 'a photo with no words takes its post\'s words');
  assert.strictEqual(new Set(ns.map(n => n.group)).size, 1, 'one observation with several photos');
  assert.ok(ns.every(n => n.by === 'Dee' && n.smallGroup === 'Marigold' && n.classroom === 'North'));
  assert.ok(ns.every(n => n.kaymbu.pull === 1 && n.kaymbu.batch === 'b1' && n.kaymbu.check === false));
  const aside = [...x.store.recs.kaymbu.values()].map(v => v.doc);
  assert.strictEqual(aside.length, 2); assert.ok(aside.every(a => a.why)); assert.ok(aside.every(a => a.status === (a.reason === 'similar' ? 'accepted' : 'aside')), 'a near copy is left out by itself');
  assert.strictEqual(x.posts.length, 1, 'the caption is sorted once for the post');
  // the same post read again changes nothing
  const again = await x.pull.takePost(post, {});
  assert.deepStrictEqual([again.kept, again.aside], [0, 0]);
  // no words and no children, and a menu photo with words and no children
  const r2 = await x.pull.takePost([mom('m5', { caption: 'Lunch this week' })], {});
  const r3 = await x.pull.takePost([mom('m6', { pictureThumb: '' })], {});
  assert.deepStrictEqual([r2.reasons, r3.reasons], [{ notlearning: 1 }, { nowords: 1 }]);
  // taken before the school year
  const r4 = await x.pull.takePost([mom('m7', Object.assign({ dateCaptured: '2025-09-26T17:00:00.000Z', caption: 'Volcano' }, tag('Wren Alder')))], {});
  assert.deepStrictEqual(r4.reasons, { before: 1 });
});

test('a photo already in TREE keeps what educators did, and Kaymbu\'s other children never put it back on the Waiting list', async () => {
  const x = setup();
  x.store.recs.notices.set('n1', { doc: { id: 'n1', noticed: 'Sand', children: [], kaymbu: { v: 3, key: 'e1-aaaa_bbbb.jpg', check: true } } });
  x.store.recs.notices.set('n2', { doc: { id: 'n2', noticed: 'Water', children: ['c1'], editedBy: 'Dee', kaymbu: { v: 3, key: 'e2-aaaa_bbbb.jpg' } } });
  x.store.recs.notices.set('n3', { doc: { id: 'n3', noticed: 'Mud', children: ['c1'], kaymbu: { v: 3, key: 'e3-aaaa_bbbb.jpg', check: false } } });
  x.store.recs.notices.set('n4', { doc: { id: 'n4', noticed: 'Clay', children: ['c1'], kaymbu: { v: 3, key: 'e4-aaaa_bbbb.jpg', check: false, checkedBy: 'Dee', checkedAt: 5 } } });
  const r = await x.pull.takePost([mom('e1', tag('Wren Alder')), mom('e2', tag('Wren Alder', 'Pip Cedar')), mom('e3', tag('Wren Alder', 'Pip Cedar')), mom('e4', tag('Wren Alder', 'Pip Cedar'))], {});
  assert.deepStrictEqual([r.kept, r.merged], [0, 4]);
  const n1 = x.store.recs.notices.get('n1').doc, n2 = x.store.recs.notices.get('n2').doc;
  assert.deepStrictEqual([n1.children, n1.kaymbu.check], [['c1'], false], 'nobody had tagged it, so Kaymbu\'s children are taken');
  assert.deepStrictEqual([n2.children, n2.kaymbu.suggest, n2.kaymbu.check], [['c1'], undefined, undefined], 'an educator changed it, so it stays as they left it');
  const n3 = x.store.recs.notices.get('n3').doc, n4 = x.store.recs.notices.get('n4').doc;
  assert.deepStrictEqual([n3.children, n3.kaymbu.suggest, n3.kaymbu.check], [['c1'], ['c3'], false], 'nobody has checked it, so the other child is offered on its form without waiting on Today');
  assert.deepStrictEqual([n4.children, n4.kaymbu.suggest, n4.kaymbu.check], [['c1'], undefined, false], 'a person checked it, so Kaymbu\'s tags do not reopen it');
});

test('the look back credits a Moment with no small group to its class team, and comes in quietly', async () => {
  const x = setup(); x.photos.set('w1-aaaa_bbbb_thumb.jpg', await img(2));
  const r = await x.pull.takePost([mom('w1', Object.assign({ classroomName: 'South', caption: 'Ramps', annotation: 'Two friends tilt the ramp.' }, tag('Wren Alder', 'Pip Cedar')))], { back: true });
  assert.strictEqual(r.kept, 1);
  const n = [...x.store.recs.notices.values()][0].doc;
  assert.deepStrictEqual([n.by, n.kaymbu.back, n.kaymbu.keptAt === n.at], ['South class team', 1, true]);
  assert.strictEqual(x.posts[0][1].back, true);
});

test('a Moment whose photo Kaymbu will not send is set aside, asked for once more each look, and not after three tries', async () => {
  process.env.KAYMBU_PHOTO_WAIT_MS = '5';
  const x = setup(); x.photos.set('f1-aaaa_bbbb_thumb.jpg', await img(4));
  const asked = []; x.kaymbu.bestPhoto = async url => { asked.push(url); return null; };
  const post = () => [mom('f1', Object.assign({ caption: 'Leaf rubbing', annotation: 'Wren rubs a crayon over a leaf.' }, tag('Wren Alder')))];
  const r = await x.pull.takePost(post(), {});
  assert.deepStrictEqual([r.kept, r.aside, r.reasons, r.failed], [0, 1, { nophoto: 1 }, undefined], 'the Moment is kept aside, not dropped');
  assert.strictEqual(asked.length, 2, 'asked once more after a short wait');
  assert.ok(/_thumb\.jpg$/.test(asked[1]), 'the second ask is for the small copy');
  let a = x.store.recs.kaymbu.get('af1').doc;
  assert.deepStrictEqual([a.reason, a.status, a.tries, a.why], ['nophoto', 'aside', 1, 'Kaymbu would not send the photo']);
  assert.ok(x.pull.view().aside.some(d => d.id === 'af1' && d.reason === 'nophoto'), 'it shows on the Kaymbu page');
  // the next two looks ask again, and after three tries Kaymbu is not asked again
  await x.pull.takePost(post(), {}); await x.pull.takePost(post(), {});
  a = x.store.recs.kaymbu.get('af1').doc; assert.deepStrictEqual([a.tries, asked.length], [3, 6]);
  const r4 = await x.pull.takePost(post(), {});
  assert.deepStrictEqual([r4.aside, asked.length, x.store.recs.kaymbu.get('af1').doc.tries], [0, 6, 3]);
  assert.strictEqual(x.store.recs.notices.size, 0);
  // a Moment whose photo comes on a later try is kept and leaves the Set aside list
  const y = setup(); y.photos.set('f2-aaaa_bbbb_thumb.jpg', await img(5));
  let n = 0; y.kaymbu.bestPhoto = async url => (++n === 1 ? null : { buf: Buffer.from('x'), url, w: 320, h: 240 });
  const ok = await y.pull.takePost([mom('f2', Object.assign({ caption: 'Seeds' }, tag('Wren Alder')))], {});
  assert.deepStrictEqual([ok.kept, ok.aside], [1, 0], 'the second ask brought the photo');
  const z = setup(); z.photos.set('f3-aaaa_bbbb_thumb.jpg', await img(6)); z.kaymbu.bestPhoto = async () => null;
  const f3 = () => [mom('f3', Object.assign({ caption: 'Shells' }, tag('Wren Alder')))];
  await z.pull.takePost(f3(), {}); z.kaymbu.bestPhoto = async url => ({ buf: Buffer.from('x'), url, w: 2000, h: 1500 });
  const later = await z.pull.takePost(f3(), {});
  assert.strictEqual(later.kept, 1); assert.strictEqual(z.store.recs.kaymbu.get('af3').doc.status, 'back');
  assert.ok(!z.pull.view().aside.some(d => d.id === 'af3'));
  delete process.env.KAYMBU_PHOTO_WAIT_MS;
});

test('quiet hours are evenings, nights and weekends in Los Angeles', () => {
  const { pull } = setup();
  assert.strictEqual(pull.quietHours(Date.parse('2026-11-11T20:00:00Z')), false, 'noon on a Wednesday');
  assert.strictEqual(pull.quietHours(Date.parse('2026-11-12T04:00:00Z')), true, '8 pm on a Wednesday');
  assert.strictEqual(pull.quietHours(Date.parse('2026-11-14T20:00:00Z')), true, 'Saturday');
});

test('Settings shows Kaymbu Moments to the director, with what was set aside and Put it back', async t => {
  const { start, browser, signedIn } = require('./fixture.js');
  const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
  const more = put => { put('kaymbu/state.json', { id: 'state', lastRun: Date.now(), lastCounts: { read: 4, kept: 2, merged: 1, aside: 1, videos: 0 }, lookback: { since: '2026-08-15', status: 'ready', estimate: { at: Date.now(), moments: 3190, posts: 741, newPosts: 600, kept: 2400, merged: 300, aside: 120, reasons: { nowords: 100, before: 20 }, videos: 63, asked: 10, dollars: 9, nights: 1 } } });
    put('kaymbu/akm1.json', { id: 'akm1', kid: 'km1', key: 'km1.jpg', reason: 'nowords', why: 'No words and no children tagged', thumb: '', room: 'North', kaymbuClass: 'North', words: '', students: [], day: '2026-10-21', published: Date.now(), status: 'aside' }); };
  const fx = await start({ more }); t.after(() => fx.stop());
  const br = await b.launch(); t.after(() => br.close());
  const s = await signedIn(fx, br, 'Dee', 'director-pass-1', 1100); t.after(() => s.close());
  await s.p.evaluate(() => { setOpen = 'Kaymbu Moments'; goView('settings'); });
  await s.p.waitForFunction(() => /Set aside, 1/.test((document.querySelector('#kpcard') || {}).innerText || ''), null, { timeout: 15000 });
  const text = await s.p.evaluate(() => document.querySelector('#kpcard').innerText);
  assert.match(text, /KAYMBU_EMAIL and KAYMBU_PASSWORD/, 'not turned on without the login on Render');
  assert.doesNotMatch(text, /Start the look back/, 'the look back waits for the login');
  assert.match(await s.p.evaluate(() => document.querySelector('#kpcard summary').innerText), /Not turned on/);
  assert.doesNotMatch(text, /[—–]/, 'no dashes');
  const dee = (await fx.login('Dee', 'director-pass-1')).token, shared = (await fx.login('Shared', 'shared-pass-1')).token;
  const view = (await fx.as(dee, '/api/kaymbu/pull')).body;
  assert.strictEqual(view.aside.length, 1);
  assert.strictEqual((await fx.as(shared, '/api/kaymbu/pull')).status, 403, 'only the director');
  assert.strictEqual((await fx.as(dee, '/api/write', { op: 'put', kind: 'kaymbu', id: 'state', data: {} })).status, 403, 'TREE keeps these records itself');
  assert.deepStrictEqual(s.errors, []);
});

test('the weekly reading report offers Read this week again to the director', async t => {
  const { start, browser, signedIn } = require('./fixture.js');
  const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({}); t.after(() => fx.stop());
  const br = await b.launch(); t.after(() => br.close());
  const s = await signedIn(fx, br, 'Dee', 'director-pass-1', 1100); t.after(() => s.close());
  await s.p.evaluate(() => goView('wreport'));
  await s.p.waitForFunction(() => /Read this week again/.test(document.querySelector('#main').innerText), null, { timeout: 15000 });
  assert.match(await s.p.evaluate(() => document.querySelector('[data-readagain]').textContent), /Read this week again/);
  assert.deepStrictEqual(s.errors, []);
});

test('earlier years are counted by Kaymbu\'s own id for each child enrolled now, and nothing comes in', () => {
  const x = setup();
  x.store.recs.children.set('c4', { doc: { first: 'Moss', last: 'Fen', classroom: 'South', status: 'withdrawn' } });
  x.store.recs.children.get('c3').doc.dob = '2022-04-06';
  const kids = x.pull.enrolledKids(); const hold = x.pull.holding();
  const before = x.pull.laMidnight('2026-08-15');
  const acc = { seen: new Set(), read: 0, names: {}, link: {}, early: [] };
  const old = '2024-10-02T17:00:00.000Z', older = '2023-09-05T17:00:00.000Z', long = '2014-07-18T17:00:00.000Z';
  const who = (pairs) => ({ students: pairs.map(p => p[0]), studentInfo: Object.fromEntries(pairs.map(p => [p[0], { firstName: p[1], lastName: p[2] }])) });
  x.pull.tallyBook(acc, [
    mom('b4', who([['kW', 'Wren', 'Alder']])),                                                       // this year ties kW to Wren
    mom('b5', who([['kP', 'Pip', 'Cedar']])),
    mom('b1', Object.assign({ dateCaptured: old, creationDate: old }, who([['kW', 'Wren', 'Alder'], ['kP', 'Pip', 'Cedar']]))),
    mom('b2', Object.assign({ dateCaptured: older, creationDate: older, video: true }, who([['kP', 'Pip', 'Cedar']]))),
    mom('b3', Object.assign({ dateCaptured: old, creationDate: old }, who([['kM', 'Moss', 'Fen']]))),
    mom('b6', Object.assign({ dateCaptured: long, creationDate: long }, who([['kOld', 'Pip', 'Cedar']]))),   // another Pip Cedar, before this one was born
    mom('b7', Object.assign({ dateCaptured: long, creationDate: long }, who([['kW2', 'Wren', '']]))),        // a first name only, from years ago
    mom('b1', Object.assign({ dateCaptured: old, creationDate: old }, who([['kW', 'Wren', 'Alder']]))),
  ], before, kids, hold);
  const s = x.pull.bookSummary(acc, kids, before);
  assert.deepStrictEqual([s.moments, s.photos, s.videos], [2, 1, 1], 'a withdrawn child, an older child of the same name, a first name only and a repeat are left out');
  assert.strictEqual(s.oldest, '2023-09-05');
  assert.deepStrictEqual(s.rooms.South, { children: 1, withMoments: 1, moments: 2, videos: 1, first: '2023-09-05' });
  assert.deepStrictEqual(s.rooms.North, { children: 2, withMoments: 1, moments: 1, videos: 0, first: '2024-10-02' });
  assert.strictEqual(s.kids.find(k => k.id === 'c2').n, 0);
  assert.strictEqual(x.store.recs.notices.size + x.store.recs.kaymbu.size, 0);
});

test('the earlier years count keeps its place, and what it saved reads back to the same counts', () => {
  const x = setup();
  const kids = x.pull.enrolledKids(); const hold = x.pull.holding(); const before = x.pull.laMidnight('2026-08-15');
  const old = '2024-10-02T17:00:00.000Z', older = '2023-09-05T17:00:00.000Z';
  const who = (pairs) => ({ students: pairs.map(p => p[0]), studentInfo: Object.fromEntries(pairs.map(p => [p[0], { firstName: p[1], lastName: p[2] }])) });
  const pageA = [mom('a1', who([['kW', 'Wren', 'Alder']])), mom('a2', Object.assign({ dateCaptured: old, creationDate: old }, who([['kW', 'Wren', 'Alder'], ['kP', 'Pip', 'Cedar']])))];
  const pageB = [mom('a2', Object.assign({ dateCaptured: old, creationDate: old }, who([['kW', 'Wren', 'Alder']]))), mom('a3', Object.assign({ dateCaptured: older, creationDate: older, video: true }, who([['kP', 'Pip', 'Cedar']])))];
  // all at once
  const one = { seen: new Set(), read: 0, names: {}, link: {}, early: [] };
  x.pull.tallyBook(one, pageA, before, kids, hold); x.pull.tallyBook(one, pageB, before, kids, hold);
  // saved after the first page, read back after a restart, then the second page
  const part = { seen: new Set(), read: 0, names: {}, link: {}, early: [] };
  x.pull.tallyBook(part, pageA, before, kids, hold);
  const saved = JSON.parse(JSON.stringify(x.pull.packAcc(part, before, 'cursor', pageA.map(m => m._id))));
  const back = x.pull.unpackAcc(saved);
  x.pull.tallyBook(back, pageB, before, kids, hold);
  const a = x.pull.bookSummary(one, kids, before), b = x.pull.bookSummary(back, kids, before);
  delete a.at; delete b.at;
  assert.deepStrictEqual(b, a);
  assert.strictEqual(saved.after, 'cursor');
});

test('a near copy of a kept photo is left out by itself and never waits on the Set aside list', () => {
  const x = setup();
  const put = (id, reason) => x.store.recs.kaymbu.set(id, { doc: { id, kid: id.slice(1), reason, status: 'aside' } });
  put('a1', 'similar'); put('a2', 'dark');
  assert.strictEqual(x.pull.leaveNearCopies(), 1);
  const v = x.pull.view();
  assert.deepStrictEqual(v.aside.map(a => a.id), ['a2']);
  assert.strictEqual(v.accepted, 0, 'one TREE left out is not counted as one the director left out');
  assert.strictEqual(x.store.recs.kaymbu.get('a1').doc.status, 'accepted');
});

test('earlier photos are kept once in Drive for each child they belong to, never as observations, and videos stay in Kaymbu', async () => {
  const x = setup();
  x.store.recs.children.get('c3').doc.dob = '2022-04-06';
  const kids = x.pull.enrolledKids(); const hold = x.pull.holding();
  const old = '2024-10-02T17:00:00.000Z', long = '2014-07-18T17:00:00.000Z';
  const who = (pairs) => ({ students: pairs.map(p => p[0]), studentInfo: Object.fromEntries(pairs.map(p => [p[0], { firstName: p[1], lastName: p[2] }])) });
  const link = { kW: 'c1', kP: 'c3' };
  const both = mom('e1', Object.assign({ dateCaptured: old, creationDate: old, caption: 'Ramps' }, who([['kW', 'Wren', 'Alder'], ['kP', 'Pip', 'Cedar']])));
  assert.strictEqual(await x.pull.bringMoment(both, kids, link, hold, ''), 'kept');
  assert.strictEqual(await x.pull.bringMoment(both, kids, link, hold, ''), 'have', 'a second pass keeps nothing twice');
  assert.strictEqual(await x.pull.bringMoment(mom('e2', Object.assign({ dateCaptured: old, creationDate: old, video: true }, who([['kP', 'Pip', 'Cedar']]))), kids, link, hold, ''), 'video');
  assert.strictEqual(await x.pull.bringMoment(mom('e3', Object.assign({ dateCaptured: long, creationDate: long }, who([['kOld', 'Pip', 'Cedar']]))), kids, link, hold, ''), '', 'before the child was born');
  const a = x.pull.bookDoc('c1'), b = x.pull.bookDoc('c3');
  assert.strictEqual(a.items.length, 1); assert.strictEqual(b.items.length, 1);
  assert.strictEqual(a.items[0].photo, 'p1'); assert.strictEqual(b.items[0].photo, 'p1', 'one photo kept for both children');
  assert.deepStrictEqual([a.items[0].words, a.items[0].day, a.items[0].kids], ['Ramps', '2024-10-02', ['c1', 'c3']]);
  assert.strictEqual(x.store.recs.notices.size, 0);
});

// December 4, 2026. Earlier photos read by hand. What a photo shows is kept with the photo, and the photo is marked read.
test('what an earlier photo shows is kept with the photo for each child, beside the words, and the photo is marked read', () => {
  const x = setup();
  x.store.recs.kaymbu.set('book-c1', { doc: { id: 'book-c1', child: 'c1', items: [{ m: 'e1', at: 1, day: '2024-10-02', words: 'Ramps', kids: ['c1', 'c3'], photo: 'p1' }, { m: 'e2', at: 2, day: '2024-10-03', words: '', kids: ['c1'], photo: 'p2' }] } });
  x.store.recs.kaymbu.set('book-c3', { doc: { id: 'book-c3', child: 'c3', items: [{ m: 'e1', at: 1, day: '2024-10-02', words: 'Ramps', kids: ['c1', 'c3'], photo: 'p1' }] } });
  const out = x.pull.earlyTake([{ m: 'e1', kids: ['c1', 'c3'], shows: 'Two children roll a ball  down a ramp.' }, { m: 'e2', kids: ['c1'], shows: '' }, { m: '', kids: ['c1'], shows: 'x' }, null]);
  assert.deepStrictEqual(out, { marked: 2, notes: 2 });
  const a = x.pull.bookDoc('c1').items, b = x.pull.bookDoc('c3').items;
  assert.deepStrictEqual([a[0].shows, a[0].words, a[1].shows, b[0].shows], ['Two children roll a ball down a ramp.', 'Ramps', undefined, 'Two children roll a ball down a ramp.']);
  assert.deepStrictEqual(x.pull.earlyTake([{ m: 'e1', kids: ['c1', 'c3'], shows: 'Two children roll a ball down a ramp.' }]), { marked: 0, notes: 0 }, 'a second time changes nothing');
  assert.strictEqual(x.store.recs.kaymbu.get('drdpearly').doc.read.e1, 3);
});

// November 19, 2026. A setup photographed with no children in it is kept as an invitation, off the to tag list.
const says = o => async () => ({ status: 200, text: JSON.stringify({ content: [{ text: JSON.stringify(o) }] }) });
test('a photo with no children in it comes in as an invitation', async () => {
  const x = setup(null, says({ keep: true, children: false, why: 'Materials set out' }));
  x.photos.set('i1-aaaa_bbbb_thumb.jpg', await img(4)); x.photos.set('i2-aaaa_bbbb_thumb.jpg', await img(5));
  const r = await x.pull.takePost([mom('i1', { caption: 'Rabbit yard' })], {});
  const r2 = await x.pull.takePost([mom('i2', {})], {});
  assert.deepStrictEqual([r.kept, r2.kept], [1, 1], 'words or none, a photo with no children is kept');
  for (const v of x.store.recs.notices.values()) { const n = v.doc; assert.strictEqual(n.invitation, true); assert.deepStrictEqual(n.children, []); assert.strictEqual(n.kaymbu.check, false); assert.strictEqual(n.kaymbu.kidsLook.children, false); assert.ok(!n.provocation); }
});
// December 1, 2026. A photo with no words and no children tagged comes in, whatever is in it.
test('a photo with children in it and no words comes in to be tagged, and so does one with words', async () => {
  const x = setup(null, says({ keep: true, children: true, why: 'Children digging' }));
  x.photos.set('j1-aaaa_bbbb_thumb.jpg', await img(6)); x.photos.set('j2-aaaa_bbbb_thumb.jpg', await img(7));
  const r = await x.pull.takePost([mom('j1', {})], {});
  assert.deepStrictEqual([r.kept, r.reasons], [1, {}]); assert.strictEqual(x.store.recs.kaymbu.size, 0, 'nothing is set aside');
  const r2 = await x.pull.takePost([mom('j2', { caption: 'Digging' })], {});
  assert.strictEqual(r2.kept, 1);
  for (const v of x.store.recs.notices.values()) { const n = v.doc; assert.ok(!n.invitation && !n.sample); assert.strictEqual(n.kaymbu.check, true); assert.strictEqual(n.kaymbu.kidsLook.children, true); }
  // one the reader could not answer for still comes in, and a video with no words is still set aside
  const y = setup(null, async () => ({ status: 500, text: '' }));
  y.photos.set('j3-aaaa_bbbb_thumb.jpg', await img(11));
  const r3 = await y.pull.takePost([mom('j3', {})], {});
  assert.deepStrictEqual([r3.kept, r3.unread], [1, 1]);
  const r4 = await y.pull.takePost([mom('j4', { video: true, type: 'video' })], {});
  assert.deepStrictEqual(r4.reasons, { nowords: 1 });
});
test('a child\'s finished work with no child in the photo comes in as a Work sample', async () => {
  const asked = [];
  const ask = async content => { const text = content.find(c => c.type === 'text').text; asked.push(text);
    const o = /one child's work/.test(text) ? (asked.filter(t => /one child's work/.test(t)).length === 1 ? { written: 'Wren', child: 'Wren', date: '2026-10-20', medium: 'oil pastel', sure: true } : { written: 'Pp', child: '', date: '', medium: 'Pencil', sure: false })
      : { keep: true, children: false, work: true, why: 'A drawing' };
    return { status: 200, text: JSON.stringify({ content: [{ text: JSON.stringify(o) }] }) }; };
  const x = setup(null, ask);
  x.photos.set('s1-aaaa_bbbb_thumb.jpg', await img(12)); x.photos.set('s2-aaaa_bbbb_thumb.jpg', await img(13));
  const r = await x.pull.takePost([mom('s1', {})], {}); const r2 = await x.pull.takePost([mom('s2', { classroomName: 'South' })], {});
  assert.deepStrictEqual([r.kept, r2.kept], [1, 1]);
  const [a, b] = [...x.store.recs.notices.values()].map(v => v.doc);
  assert.deepStrictEqual(a.sample, { medium: 'Oil pastel' }); assert.deepStrictEqual(a.children, ['c1']); assert.ok(!a.invitation); assert.strictEqual(a.kaymbu.check, false);
  assert.strictEqual(x.kaymbu.laDay(a.at), '2026-10-20', 'the date written on the page is the day of the sample');
  assert.deepStrictEqual(b.sample, { medium: 'Pencil', check: true, written: 'Pp' }); assert.deepStrictEqual(b.children, []); assert.strictEqual(b.classroom, 'South');
  assert.ok(asked.some(t => /Wren, Pip B\., Pip C\./.test(t)), 'two children with one first name are told apart by a last initial');
  // a setup is still an invitation
  const y = setup(null, says({ keep: true, children: false, work: false, why: 'Materials set out' }));
  y.photos.set('s3-aaaa_bbbb_thumb.jpg', await img(14)); await y.pull.takePost([mom('s3', {})], {});
  const n = [...y.store.recs.notices.values()][0].doc; assert.strictEqual(n.invitation, true); assert.ok(!n.sample);
});
test('photos set aside for having no words are brought into TREE', async () => {
  let reads = 0;
  const x = setup(null, async () => { reads++; return { status: 200, text: JSON.stringify({ content: [{ text: '{"keep":true,"children":false,"work":false,"why":"A tray of shells"}' }] }) }; });
  for (const id of ['b1', 'b2', 'b4']) x.photos.set(id + '-aaaa_bbbb_thumb.jpg', await img(15 + id.charCodeAt(1)));
  const put = (id, o) => x.store.recs.kaymbu.set('a' + id, { doc: Object.assign({ id: 'a' + id, kid: id, key: id + '-aaaa_bbbb.jpg', reason: 'nowords', why: 'No words and no children tagged', room: 'North', kaymbuClass: 'North', status: 'aside' }, o) });
  put('b1', { kidsLook: 1763600000000 });      // looked at before, children in it
  put('b2', {});                               // never looked at
  put('b3', { status: 'accepted' });           // the director chose to leave it out
  put('b4', { video: true });                  // a video stays set aside
  put('b5', {});                               // Kaymbu no longer has it
  x.pull._setApi(async (m, p) => { const id = p.split('/').pop(); return id === 'b5' ? {} : { moment: mom(id, {}) }; });
  assert.strictEqual(await x.pull.asideInviteTick(30, true), 2);
  const st = id => x.store.recs.kaymbu.get('a' + id).doc.status;
  assert.deepStrictEqual(['b1', 'b2', 'b3', 'b4', 'b5'].map(st), ['back', 'back', 'accepted', 'aside', 'aside']);
  const ns = [...x.store.recs.notices.values()].map(v => v.doc); assert.strictEqual(ns.length, 2);
  const one = ns.find(n => n.kaymbu.kid === 'b1'), two = ns.find(n => n.kaymbu.kid === 'b2');
  assert.strictEqual(one.kaymbu.check, true); assert.strictEqual(one.kaymbu.kidsLook.children, true); assert.ok(!one.invitation, 'one already looked at comes in to be tagged');
  assert.strictEqual(two.invitation, true); assert.strictEqual(reads, 1, 'only the one never looked at is read');
  assert.ok(ns.every(n => n.by === 'North class team' && n.kaymbu.back === 1));
  assert.strictEqual(await x.pull.asideInviteTick(30, true), 0, 'nothing is brought in twice');
});
test('photos waiting to be tagged are looked at once, and one with no children becomes an invitation', async () => {
  const x = setup(null, says({ children: false }));
  x.photos.set('w1.jpg', await img(8));
  const w = (id, o) => x.store.recs.notices.set(id, { doc: Object.assign({ id, noticed: '', classroom: 'North', children: [], kaymbu: { v: 3, check: true, src: 'https://d1.cloudfront.net/w1.jpg' } }, o) });
  w('n1'); w('n2', { children: ['c1'] }); w('n3', { kaymbu: { v: 3, check: true, src: 'https://d1.cloudfront.net/w1.jpg', suggest: ['c1'] } });
  assert.strictEqual(await x.pull.inviteSweep(), 1);
  const d = id => x.store.recs.notices.get(id).doc;
  assert.strictEqual(d('n1').invitation, true); assert.strictEqual(d('n1').kaymbu.check, false); assert.strictEqual(d('n1').kaymbu.checkedBy, 'TREE');
  assert.ok(!d('n2').invitation && !d('n3').invitation, 'a photo with a child tagged or offered is left for a person');
  assert.strictEqual(await x.pull.inviteSweep(), 0, 'nothing is read twice');
});
test('an answer with more text after its JSON, braces and all, is still read', async () => {
  const extra = o => async () => ({ status: 200, text: JSON.stringify({ content: [{ text: JSON.stringify(o) + '\n\n{"note": "the photo shows {blocks} only"}' }] }) });
  const x = setup(null, extra({ keep: true, children: false, why: 'Materials set out, a "tray" {of} shells' }));
  x.photos.set('k1-aaaa_bbbb_thumb.jpg', await img(9));
  const r = await x.pull.takePost([mom('k1', {})], {});
  assert.strictEqual(r.kept, 1); assert.strictEqual(r.unread, 0);
  const n = [...x.store.recs.notices.values()][0].doc; assert.strictEqual(n.invitation, true);
  const y = setup(null, extra({ children: false }));
  y.photos.set('w2.jpg', await img(10));
  y.store.recs.notices.set('m1', { doc: { id: 'm1', noticed: '', classroom: 'North', children: [], kaymbu: { v: 3, check: true, src: 'https://d1.cloudfront.net/w2.jpg' } } });
  assert.strictEqual(await y.pull.inviteSweep(), 1);
});

test('Kaymbu Moments leaves out finished jobs and shows only what still waits', async t => {
  const { start, browser, signedIn } = require('./fixture.js');
  const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({}); t.after(() => fx.stop());
  const br = await b.launch(); t.after(() => br.close());
  const s = await signedIn(fx, br, 'Dee', 'director-pass-1', 1100); t.after(() => s.close());
  const html = await s.p.evaluate(() => {
    const est = { at: Date.now(), before: '2026-08-15', oldest: '2024-03-01', moments: 6464, photos: 6283, videos: 181, held: 19, mb: 2200, rooms: { North: { children: 22, withMoments: 21, moments: 4761, first: '2025-06-01' } }, kids: [] };
    const base = { configured: true, lastRun: Date.now(), lastCounts: { read: 0, kept: 0, merged: 0, aside: 0 }, aside: [],
      lookback: { since: '2026-08-15', status: 'done', finishedAt: Date.now(), done: { kept: 2035, merged: 679, aside: 146, videos: 52 } },
      book: { status: 'ready', estimate: est, bring: { status: 'done', done: { kept: 6261, inTree: 19 } } },
      early: { status: 'done', finishedAt: Date.now(), done: 1007, found: 685, photos: 6261, children: 40 } };
    kpInfo = base; const done = kaymbuPullHtml();
    kpInfo = Object.assign({}, base, { lookback: Object.assign({}, base.lookback, { status: 'running' }), book: Object.assign({}, base.book, { bring: { status: 'running', done: { kept: 10 } } }), early: Object.assign({}, base.early, { status: 'reading', left: 5 }) });
    const going = kaymbuPullHtml(); kpInfo = null; return { done, going };
  });
  assert.match(html.done, /Every hour/, 'the hourly look stays');
  assert.match(html.done, /Look now/);
  assert.doesNotMatch(html.done, /The look back|Earlier years, for the books|Count again|Every earlier photo is kept|photos read|Earlier years, for DRDP evidence/, 'finished jobs say nothing');
  assert.match(html.going, /The look back/, 'a look back that is running still shows');
  assert.match(html.going, /Earlier years, for the books/, 'keeping photos that is still running shows');
  assert.match(html.going, /Reading the earlier years/, 'a reading that is still running shows');
});

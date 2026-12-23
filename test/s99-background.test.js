'use strict';
// Background work steps aside for people (December 23, 2026).
// 1. The program watch keeps its counts in the records at most hourly, with a letter, the morning plan and a finding
//    marked handled still kept at the next look, and everything kept when the server stops.
// 2. TREE's own photo work holds 2 of the 4 Drive places during school hours and may hold all 4 outside them.
// 3. A print or export marks its photos as background after the first six.
// 4. The week's reading and the readable copies wait for school hours to pass, begin at any hour from Thursday, and
//    begin at once when the director asks.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const makeWatch = require('../watch.js');
const { start, browser, signedIn } = require('./fixture.js');

test('the program watch keeps its counts at most once an hour', async () => {
  let t = Date.parse('2026-11-04T17:00:00Z'); const kept = [];
  const w = makeWatch({ now: () => t, statusLines: () => [], notify: async () => {}, mail: async () => {}, save: d => kept.push(JSON.parse(JSON.stringify(d))), scrub: x => x });
  w.load(null);
  const look = async () => { t += 10 * 60e3; await w.tick(); };
  w.slow('/api/data', 5000); await look();
  const first = kept.length; assert.ok(first >= 1, 'the first look after starting keeps what it has');
  // five more looks inside the hour, each with something new counted, keep nothing
  for (let i = 0; i < 4; i++) { w.slow('/api/data', 5000); await look(); }
  assert.strictEqual(kept.length, first, 'nothing more is kept inside the hour');
  // the look that passes the hour keeps every count since
  w.slow('/api/data', 5000); await look(); w.slow('/api/data', 5000); await look();
  assert.strictEqual(kept.length, first + 1);
  const it = Object.values(kept[kept.length - 1].items).find(x => x.kind === 'slow') || kept[kept.length - 1].items.find(x => x.kind === 'slow');
  assert.ok(it && it.count >= 6, 'every slow page counted in between is in the keep, ' + (it && it.count));
  // a finding marked handled is kept at the next look, without waiting for the hour
  const n = kept.length; w.handle('slow|/api/data', 'Dee'); await look();
  assert.strictEqual(kept.length, n + 1, 'the director marking a finding handled is kept at once');
  // nothing new, nothing kept
  await look(); await look(); await look(); await look(); await look(); await look(); await look();
  assert.strictEqual(kept.length, n + 1, 'an hour with nothing new keeps nothing');
  // what is waiting is kept when the server stops
  w.slow('/api/data', 5000); assert.strictEqual(w.flush(), true); assert.strictEqual(kept.length, n + 2);
  assert.strictEqual(w.flush(), false, 'nothing waiting, nothing kept');
});

function slowDrive(ms) {
  let now = 0, most = 0, lowNow = 0;
  const server = http.createServer((req, res) => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (b.op !== 'get') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
    now++; most = Math.max(most, now);
    setTimeout(() => { now--; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: Buffer.from('photo ' + b.id).toString('base64') })); }, ms);
  }); });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ url: 'http://127.0.0.1:' + server.address().port + '/exec', most: () => most, reset: () => { most = 0; }, close: () => new Promise(r => server.close(r)) })));
}
function photos(url, schoolHours) {
  process.env.DRIVE_PHOTOS_URL = url; process.env.KAYMBU_INBOX_KEY = 'test-key';
  delete require.cache[require.resolve('../photos-drive.js')];
  return require('../photos-drive.js')({ store: { originals: new Map() }, log: () => {}, gh: async () => ({}), repo: 'x/y', readPhoto: async () => ({}), cacheFile: () => {}, schoolHours });
}

test('background photo work holds 2 places in school hours and up to 4 outside them, and a person still goes first', async () => {
  const d = await slowDrive(50);
  try {
    let school = true; const p = photos(d.url, () => school);
    await Promise.all(Array.from({ length: 8 }, (_, i) => p.read({ drive: 'in-hours-' + i }, { low: true })));
    assert.strictEqual(d.most(), 2, 'two at a time in school hours');
    d.reset(); school = false;
    await Promise.all(Array.from({ length: 8 }, (_, i) => p.read({ drive: 'evening-' + i }, { low: true })));
    assert.strictEqual(d.most(), 4, 'four at a time in the evening');
    // in the evening a person's photo goes ahead of every background read that has not started
    const order = [];
    const low = Array.from({ length: 12 }, (_, i) => p.read({ drive: 'eve-bg-' + i }, { low: true }).then(() => order.push('bg')));
    await new Promise(r => setTimeout(r, 10));
    const person = p.read({ drive: 'eve-person' }).then(() => order.push('person'));
    await Promise.all([...low, person]);
    assert.ok(order.indexOf('person') <= 5, 'the person was answered ' + (order.indexOf('person') + 1) + ' of 13, after only the reads already under way');
    assert.ok(d.most() <= 4);
  } finally { await d.close(); }
});

test('prints, the week\'s reading and the readable copies in the page', async t => {
  const engine = await browser(); if (!engine) { t.skip('Playwright is not installed here'); return; }
  const fx = await start();
  const b = await engine.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const at = iso => new Date(iso).getTime();
  const MON_10AM = '2026-11-02T18:00:00Z', MON_5PM = '2026-11-03T01:00:00Z', MON_6AM = '2026-11-02T14:00:00Z', THU_10AM = '2026-11-05T18:00:00Z', SAT_NOON = '2026-11-07T20:00:00Z', FRI_3PM = '2026-11-06T23:00:00Z', WED_359 = '2026-11-04T23:59:00Z', WED_4PM = '2026-11-05T00:00:00Z';

  await t.test('the first six photos of a print are a person\'s, and the rest are marked as background', async () => {
    const s = await signedIn(fx, b, 'Ann', '1357', 1280);
    const seen = [];
    await s.p.route('**/original/**', r => { seen.push(r.request().url()); r.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]) }); });
    await s.p.route('**/photo/**', r => { seen.push(r.request().url()); r.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]) }); });
    await s.p.evaluate(async () => { PHOTO_RUN.at = []; for (let i = 0; i < 10; i++) await fetchPhoto(window.FP_ORIGINAL_URL('print-photo-' + i + '.jpg')).catch(() => {}); });
    const first = id => seen.find(u => u.includes('print-photo-' + id + '.jpg'));
    for (let i = 0; i < 6; i++) assert.ok(first(i) && !/[?&]bg=1/.test(first(i)), 'photo ' + (i + 1) + ' is asked for as a person\'s');
    for (let i = 6; i < 10; i++) assert.ok(first(i) && /[?&]bg=1/.test(first(i)), 'photo ' + (i + 1) + ' is marked as background');
    // a short print later is a person's again
    const again = await s.p.evaluate(async () => { PHOTO_RUN.at = PHOTO_RUN.at.map(x => x - 31000); return photoRunLong(); });
    assert.strictEqual(again, false);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('school hours are Monday to Friday, 7 am to 4 pm in Santa Rosa', async () => {
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
    const ask = iso => s.p.evaluate(ms => { window.TREE_HOURS_CLOCK = () => ms; return [schoolHoursNow(), weeklyMayBegin()]; }, at(iso));
    assert.deepStrictEqual(await ask(MON_10AM), [true, false], 'Monday at 10 am waits');
    assert.deepStrictEqual(await ask(MON_6AM), [false, true], 'Monday at 6 am may begin');
    assert.deepStrictEqual(await ask(WED_359), [true, false], 'Wednesday at 3:59 pm waits');
    assert.deepStrictEqual(await ask(WED_4PM), [false, true], 'Wednesday at 4 pm may begin');
    assert.deepStrictEqual(await ask(MON_5PM), [false, true], 'Monday at 5 pm may begin');
    assert.deepStrictEqual(await ask(SAT_NOON), [false, true], 'Saturday may begin');
    assert.deepStrictEqual(await ask(THU_10AM), [true, true], 'from Thursday it begins at any hour, so a week is never missed');
    assert.deepStrictEqual(await ask(FRI_3PM), [true, true]);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('the week\'s reading waits on a Monday morning, begins after 4 pm, and begins at once when the director asks', async () => {
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
    // the reading itself is stood in for, so the test sees only whether it begins
    await s.p.evaluate(() => { window.__claims = 0; const real = window.FP_API; window.FP_API = (p, body) => { if (p === '/api/weekly/claim') { window.__claims++; return Promise.resolve({ busy: true }); } return real(p, body); }; });
    const tryAt = (iso, rec) => s.p.evaluate(async ([ms, rec]) => { window.TREE_HOURS_CLOCK = () => ms; window.__claims = 0; weeklyBusy = false; scanBusy = false; weeklyRec = rec; if (!sample) sample = { json: async () => ({}) }; await weeklyReads(); return { claims: window.__claims, waits: weeklyWaits }; }, [at(iso), rec]);
    const wk = await s.p.evaluate(() => mondayOf(new Date()));
    assert.deepStrictEqual(await tryAt(MON_10AM, null), { claims: 0, waits: true }, 'Monday at 10 am it does not begin');
    const card = await s.p.evaluate(() => againCardHtml());
    assert.match(card, /This week's reading begins by itself after 4 pm/); assert.match(card, /Read this week again/);
    assert.deepStrictEqual(await tryAt(MON_5PM, null), { claims: 1, waits: false }, 'Monday at 5 pm it begins');
    assert.deepStrictEqual(await tryAt(THU_10AM, null), { claims: 1, waits: false }, 'Thursday morning it begins');
    assert.deepStrictEqual(await tryAt(MON_10AM, { week: wk, startedAt: 0, done: false, doneSteps: [], again: Date.now() }), { claims: 1, waits: false }, 'the director\'s Read this week again begins at 10 am on a Monday');
    assert.deepStrictEqual(s.errors, []); await s.close();
  });

  await t.test('the readable copies wait the same way, and Make readable copies now does not wait', async () => {
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
    const src = await s.p.evaluate(() => String(rcSoon));
    assert.match(src, /weeklyMayBegin\(\)/, 'the set that begins by itself asks whether school hours have passed');
    // the director's button calls rcMake(true) directly, which asks nothing about the hour
    const made = await s.p.evaluate(ms => { window.TREE_HOURS_CLOCK = () => ms; return /weeklyMayBegin|schoolHoursNow/.test(String(rcMake)); }, at(MON_10AM));
    assert.strictEqual(made, false);
    const hint = await s.p.evaluate(() => readableHtml());
    assert.match(hint, /It begins after 4 pm on a school day, overnight or on a weekend/); assert.doesNotMatch(hint, /the first time you open TREE on a computer or iPad after Sunday night/);
    assert.deepStrictEqual(s.errors, []); await s.close();
  });
});

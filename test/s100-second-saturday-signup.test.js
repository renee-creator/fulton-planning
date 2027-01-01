'use strict';
// Second Saturday's public page and its sign up, December 30, 2026. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), http = require('http');
const { start, browser, signedIn } = require('./fixture.js');
const wait = ms => new Promise(r => setTimeout(r, ms));
const day = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

test('the Second Saturday page shows the mornings marked ready and keeps each sign up for the director and the office', async t => {
  // a stand-in for the school mailbox, so the confirmation that goes out can be read
  const mails = []; const box = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { try { mails.push(JSON.parse(b)); } catch (e) {} r.writeHead(200); r.end('{}'); }); });
  await new Promise(ok => box.listen(0, '127.0.0.1', ok));
  const fx = await start({ env: { FAMILY_MAIL_URL: 'http://127.0.0.1:' + box.address().port, FAMILY_MAIL_KEY: 'k' }, more: put => {
    const g = (id, title, date, more) => put(`participation/${id}.json`, Object.assign({ id, kind: 'item', type: 'event', gathering: 'second-saturday', onCalendar: true, title, date, start: '09:00', end: '12:00', plan: 'The plan stays with the staff.', note: '', signups: [], open: false }, more));
    g('it-a', 'Second Saturday, The Communal Table', day(20), { note: 'Making and breaking bread.', open: true });
    g('it-b', 'Second Saturday, What Lives Beneath Us', day(48), { note: 'A worm compost bin.', open: true, spots: 5 });
    g('it-c', 'Second Saturday, Colors of the Garden', day(76), { note: 'Not ready yet.' });
    g('it-old', 'Second Saturday, Last Month', day(-8), { open: true });
    put('participation/it-job.json', { id: 'it-job', kind: 'item', type: 'task', gatheringId: 'it-a', title: 'Second Saturday helper', date: day(20), hours: 4, spots: 1, signups: [], open: true });
  } });
  t.after(async () => { await fx.stop(); box.close(); });
  await fx.ready();
  const dee = (await fx.login('Dee', 'director-pass-1')).token, ann = (await fx.login('Ann', '1357')).token, gia = (await fx.login('Gia', '1357')).token;
  const pub = b => fx.as('', '/public/secondsaturday/signup', { signup: b });
  const base = { name: 'Lou Test', email: 'lou@example.test', adults: 2, children: 1, family: 'new', mornings: ['it-a', 'it-b'] };

  await t.test('the page is closed until the director turns it on, and only she can', async () => {
    assert.deepStrictEqual((await fx.as('', '/public/secondsaturday', {})).body, { open: false });
    assert.match((await pub(base)).body.error || '', /not open/);
    assert.strictEqual((await fx.as(ann, '/api/staff/secondsat', {})).status, 403);
    assert.strictEqual((await fx.as(gia, '/api/staff/secondsat/switch', { on: true })).status, 403);
    assert.strictEqual((await fx.as(dee, '/api/staff/secondsat/switch', { on: true })).body.settings.on, true);
  });

  await t.test('it shows only the coming mornings marked ready, with the note for families and never the plan', async () => {
    const p = (await fx.as('', '/public/secondsaturday', {})).body;
    assert.strictEqual(p.open, true); assert.strictEqual(p.title, 'Second Saturday');
    assert.deepStrictEqual(p.mornings.map(m => m.id), ['it-a', 'it-b']);
    assert.deepStrictEqual(p.mornings.map(m => m.title), ['The Communal Table', 'What Lives Beneath Us']);
    assert.strictEqual(p.mornings[0].note, 'Making and breaking bread.');
    assert.ok(!JSON.stringify(p).includes('stays with the staff'));
    assert.strictEqual(p.mornings[0].helperLeft, 1); assert.strictEqual(p.mornings[1].left, 5); assert.strictEqual(p.mornings[0].left, null);
    assert.ok(p.know.includes('We are a nut free campus.') && /educator will already be at work/.test(p.about));
  });

  await t.test('a sign up needs a name, an email, an adult, who the family is and a morning', async () => {
    assert.match((await pub(Object.assign({}, base, { name: '' }))).body.error, /your name/);
    assert.match((await pub(Object.assign({}, base, { email: 'lou' }))).body.error, /email/);
    assert.match((await pub(Object.assign({}, base, { adults: 0 }))).body.error, /adult/);
    assert.match((await pub(Object.assign({}, base, { family: '' }))).body.error, /current family/);
    assert.match((await pub(Object.assign({}, base, { mornings: ['it-c', 'it-old'] }))).body.error, /choose one morning/);
  });

  await t.test('a sign up is kept, confirmed by email, counted for educators, and read by name only by the director and the office', async () => {
    const ok = await pub(Object.assign({}, base, { notes: 'Egg allergy', ages: '3' }));
    assert.strictEqual(ok.body.ok, true); assert.strictEqual(ok.body.mornings.length, 2); assert.ok(!ok.body.mail);
    // the sign up reaches the records a moment later, as every staff record does
    const kept = () => { try { return fs.readdirSync(path.join(fx.dir, 'staff/secondsat')).filter(f => /^ss/.test(f)).length; } catch (e) { return 0; } };
    for (let i = 0; i < 40 && !kept(); i++) await wait(250);
    assert.strictEqual(kept(), 1);
    assert.strictEqual(mails.length, 1); assert.strictEqual(mails[0].to, 'lou@example.test');
    assert.match(mails[0].body, /^Hello Lou Test,/); assert.match(mails[0].body, /The Communal Table, \w+day, \w+ \d+, \d{4}, 9:00 am to 12:00 pm/); assert.match(mails[0].body, /Fulton Community School$/);
    assert.ok(!/[—:](?!\d)/.test(mails[0].body.replace(/\d:\d\d/g, '')), 'the email has no dash or colon outside a clock time');
    for (const who of [dee, gia]) { const L = (await fx.as(who, '/api/staff/secondsat', {})).body.signups; assert.strictEqual(L[0].name, 'Lou Test'); assert.strictEqual(L[0].notes, 'Egg allergy'); }
    const g = (await fx.as(ann, '/api/gatherings', {})).body;
    assert.ok(!JSON.stringify(g).includes('Lou Test'));
    await fx.as(dee, '/api/write', { op: 'update', kind: 'participation', id: 'it-a', patch: { released: true } }); await wait(800);
    const seen = (await fx.as(ann, '/api/gatherings', {})).body.list.find(x => x.id === 'it-a');
    assert.deepStrictEqual(seen.signedUp, { households: 1, people: 3, helpers: 0 }); assert.ok(!JSON.stringify(seen).includes('Lou'));
  });

  await t.test('a helper is a current family, a helper spot fills once, and a family signing up again counts once', async () => {
    const mia = await pub({ name: 'Mia Test', email: 'mia@example.test', adults: 1, children: 1, family: 'current', helper: true, mornings: ['it-a'] });
    assert.strictEqual(mia.body.mornings[0].helper, true);
    assert.strictEqual((await fx.as('', '/public/secondsaturday', {})).body.mornings[0].helperLeft, 0);
    const noa = await pub({ name: 'Noa Test', email: 'noa@example.test', adults: 1, children: 0, family: 'current', helper: true, mornings: ['it-a'] });
    assert.strictEqual(noa.body.mornings[0].helper, false); assert.deepStrictEqual(noa.body.helperFull, ['The Communal Table']);
    // someone new to our school who ticks the helper box comes as a family
    const again = await pub(Object.assign({}, base, { helper: true, adults: 1, children: 1, mornings: ['it-a'] }));
    assert.strictEqual(again.body.mornings[0].helper, false);
    await wait(300);
    const seen = (await fx.as(ann, '/api/gatherings', {})).body.list.find(x => x.id === 'it-a');
    assert.deepStrictEqual(seen.signedUp, { households: 3, people: 5, helpers: 1 });
  });

  await t.test('a morning with limited spots stops at its number, and a form robot is answered and not kept', async () => {
    // Lou's three people hold three of the five spots on the second morning
    assert.strictEqual((await fx.as('', '/public/secondsaturday', {})).body.mornings[1].left, 2);
    assert.match((await pub({ name: 'Big Group', email: 'big@example.test', adults: 2, children: 2, family: 'new', mornings: ['it-b'] })).body.error, /room for 2 more/);
    const before = (await fx.as(dee, '/api/staff/secondsat', {})).body.signups.length;
    const robot = await pub(Object.assign({}, base, { email: 'robot@example.test', website: 'http://spam.example' }));
    assert.strictEqual(robot.body.ok, true);
    assert.strictEqual((await fx.as(dee, '/api/staff/secondsat', {})).body.signups.length, before);
    assert.strictEqual((await pub({ name: 'Two More', email: 'two@example.test', adults: 1, children: 1, family: 'former', mornings: ['it-b'] })).body.ok, true);
    const m = (await fx.as('', '/public/secondsaturday', {})).body.mornings[1]; assert.strictEqual(m.full, true);
    assert.match((await pub({ name: 'Late', email: 'late@example.test', adults: 1, children: 0, family: 'new', mornings: ['it-b'] })).body.error, /is full/);
  });

  await t.test('the office takes a family off one morning and puts them back, and the words start from ours', async () => {
    const L = (await fx.as(gia, '/api/staff/secondsat', {})).body.signups; const two = L.find(s => s.email === 'two@example.test');
    await fx.as(gia, '/api/staff/secondsat/off', { id: two.id, morning: 'it-b', off: true });
    assert.strictEqual((await fx.as('', '/public/secondsaturday', {})).body.mornings[1].left, 2);
    await fx.as(gia, '/api/staff/secondsat/off', { id: two.id, morning: 'it-b', off: false });
    assert.strictEqual((await fx.as('', '/public/secondsaturday', {})).body.mornings[1].full, true);
    const pg = await fx.as(dee, '/api/staff/page', { path: 'staff/wording/second-saturday-page.md' });
    assert.strictEqual(pg.status, 200); assert.match(JSON.stringify(pg.body), /Come when you can and stay as long as you like/);
  });

  await t.test('the page shown inside a locked frame on the school website reaches its three addresses and nothing else', async () => {
    const framed = (p, method) => fetch(fx.api + p, { method: method || 'POST', headers: { 'Content-Type': 'application/json', Origin: 'null' }, body: method === 'OPTIONS' ? undefined : '{}' });
    const list = await framed('/public/secondsaturday'); assert.strictEqual(list.status, 200);
    assert.strictEqual(list.headers.get('access-control-allow-origin'), 'null'); assert.strictEqual((await list.json()).open, true);
    const pre = await framed('/public/secondsaturday/signup', 'OPTIONS'); assert.strictEqual(pre.status, 204); assert.strictEqual(pre.headers.get('access-control-allow-origin'), 'null');
    assert.notStrictEqual((await framed('/public/secondsaturday/img')).status, 403);
    for (const p of ['/public/menu', '/public/playgarden', '/public/secondsaturdays', '/public/secondsaturday/other', '/family/open', '/login', '/api/data', '/api/staff/secondsat']) {
      const r = await framed(p); assert.strictEqual(r.status, 403, p); assert.strictEqual(r.headers.get('access-control-allow-origin'), null, p); }
    const pre2 = await framed('/api/data', 'OPTIONS'); assert.strictEqual(pre2.headers.get('access-control-allow-origin'), null);
    const none = await fetch(fx.api + '/public/secondsaturday', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); assert.strictEqual(none.status, 403);
  });

  await t.test('the director chooses the photos, kept only when no face was found, and the page shows them', async () => {
    const jpg = fs.readFileSync(path.join(__dirname, 'fixtures-standin.jpg')).toString('base64');
    const kept = await fx.as(dee, '/api/original', { name: 'second-saturday.jpg', data: jpg }); assert.strictEqual(kept.status, 200); assert.match(kept.body.id, /^[a-z0-9]{12}-second-saturday\.jpg$/);
    assert.strictEqual((await fx.as(gia, '/api/staff/secondsat/photo', { slot: 'top', id: kept.body.id, noFace: true })).status, 403);
    assert.strictEqual((await fx.as(dee, '/api/staff/secondsat/photo', { slot: 'top', id: kept.body.id })).status, 400);
    assert.strictEqual((await fx.as(dee, '/api/staff/secondsat/photo', { slot: 'it-nope', id: kept.body.id, noFace: true })).status, 404);
    for (const slot of ['top', 'it-a', 'it-c']) assert.strictEqual((await fx.as(dee, '/api/staff/secondsat/photo', { slot, id: kept.body.id, noFace: true })).status, 200);
    const p = (await fx.as('', '/public/secondsaturday', {})).body;
    assert.strictEqual(p.photo, true); assert.strictEqual(p.mornings[0].photo, true); assert.strictEqual(p.mornings[1].photo, false);
    const img = async slot => { const r = await fetch(fx.api + '/public/secondsaturday/img', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:' + fx.web }, body: JSON.stringify({ slot }) }); return { status: r.status, type: r.headers.get('content-type'), size: (await r.arrayBuffer()).byteLength }; };
    const top = await img('top'); assert.strictEqual(top.status, 200); assert.strictEqual(top.type, 'image/jpeg'); assert.ok(top.size > 500);
    assert.strictEqual((await img('it-a')).status, 200);
    // a morning that is not ready shows no photo to the public, and neither does a slot that does not exist
    assert.strictEqual((await img('it-c')).status, 404); assert.strictEqual((await img('it-b')).status, 404);
    await fx.as(dee, '/api/staff/secondsat/photo', { slot: 'it-a', remove: true });
    assert.strictEqual((await fx.as('', '/public/secondsaturday', {})).body.mornings[0].photo, false); assert.strictEqual((await img('it-a')).status, 404);
  });

  await t.test('the public page signs a family up in a browser, and the director sees it on the gathering', async () => {
    const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
    const br = await b.launch(); t.after(() => br.close());
    const p = await (await br.newContext({ viewport: { width: 390, height: 800 } })).newPage(); const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.goto(`http://localhost:${fx.web}/secondsaturday.html?server=${fx.api}`); await p.waitForSelector('#ssf');
    assert.match(await p.textContent('#app'), /The Communal Table/);
    await p.waitForFunction(() => { const im = document.querySelector('img.hero'); return im && !im.hidden && im.naturalWidth > 0; }, null, { timeout: 15000 }); assert.ok(!(await p.textContent('#app')).includes('Colors of the Garden'));
    assert.ok(await p.isDisabled('input[name=morning][value="it-b"]'), 'a full morning cannot be chosen');
    await p.check('input[name=morning][value="it-a"]'); await p.fill('input[name=name]', 'Pia Test'); await p.fill('input[name=email]', 'pia@example.test');
    assert.ok(await p.isHidden('#helperbox')); await p.check('input[name=family][value=current]'); assert.ok(await p.isVisible('#helperbox'));
    assert.match(await p.textContent('#helpernote'), /helper spots are taken for The Communal Table/);
    await p.click('#go'); await p.waitForSelector('.done');
    assert.match(await p.textContent('.done'), /You are signed up/); assert.match(await p.textContent('.done'), /pia@example\.test/);
    assert.deepStrictEqual(errors, []);
    // shown inside a locked frame, as on the school website, the thank you takes the place of the Sign up button so the
    // family sees it without moving, the page above stays, and the answers are closed
    const q = await (await br.newContext({ viewport: { width: 390, height: 800 } })).newPage(); const qe = []; q.on('pageerror', e => qe.push(e.message));
    // the sign ups above have used this address's six tries for the hour, so this one arrives as if from another place
    await q.route('**/public/secondsaturday/signup', r => r.request().method() === 'POST' ? r.continue({ headers: Object.assign({}, r.request().headers(), { 'x-forwarded-for': '203.0.113.77' }) }) : r.continue());
    const code = `<style>html,body{margin:0}iframe{width:100%;border:0;display:block;height:5100px}</style><iframe src="http://localhost:${fx.web}/secondsaturday.html?server=${fx.api}"></iframe>`;
    await q.setContent(`<body style="margin:0"><div style="height:300px">School site</div><iframe sandbox="allow-scripts allow-forms allow-popups allow-presentation" style="width:100%;height:5100px;border:0" srcdoc='${code}'></iframe></body>`);
    let fr; for (let i = 0; i < 100 && !fr; i++) { fr = q.frames().find(x => x.url().includes('secondsaturday.html')); if (!fr) await q.waitForTimeout(100); } assert.ok(fr, 'the page opens inside the frame');
    await fr.waitForSelector('#ssf'); await fr.check('input[name=morning][value="it-a"]'); await fr.fill('input[name=name]', 'Fran Framed'); await fr.fill('input[name=email]', 'fran@example.test'); await fr.check('input[name=family][value=new]');
    await fr.locator('#go').scrollIntoViewIfNeeded(); const goY = (await fr.locator('#go').boundingBox()).y; await fr.click('#go'); await fr.waitForSelector('#thanks .done');
    assert.match(await fr.textContent('#thanks'), /Thank you/); assert.match(await fr.textContent('#thanks'), /You are signed up/); assert.match(await fr.textContent('#thanks'), /fran@example\.test/);
    assert.match(await fr.textContent('#app'), /The Communal Table/); assert.ok(await fr.isDisabled('input[name=name]')); assert.strictEqual(await fr.locator('#go').count(), 0);
    const box = await fr.locator('#thanks').boundingBox(); assert.ok(Math.abs(box.y - goY) < 420, 'the thank you sits where the button was, at ' + Math.round(box.y) + ' against ' + Math.round(goY)); assert.ok(box.y >= 0 && box.y + box.height <= 810, 'the whole thank you is on the screen, from ' + Math.round(box.y) + ' to ' + Math.round(box.y + box.height));
    assert.deepStrictEqual(qe, []); await q.close();
    const d = await signedIn(fx, b.launch ? br : b, 'Dee', 'director-pass-1', 1100); t.after(() => d.close());
    await d.p.evaluate(() => goView('gatherings')); await d.p.waitForFunction(() => /Signed up on the public page/.test(document.querySelector('#main').textContent), null, { timeout: 15000 });
    const main = await d.p.textContent('#main');
    assert.match(main, /The public sign up page/); assert.match(main, /The photo at the top of the page/); assert.match(main, /Change the photo/); assert.match(main, /Pia Test/); assert.match(main, /Turn the page off/);
    assert.deepStrictEqual(d.errors, []);
  });

  await t.test('turned off, the page says so and keeps no sign up', async () => {
    await fx.as(dee, '/api/staff/secondsat/switch', { on: false });
    assert.deepStrictEqual((await fx.as('', '/public/secondsaturday', {})).body, { open: false });
    assert.match((await pub(base)).body.error || '', /not open/);
  });
});

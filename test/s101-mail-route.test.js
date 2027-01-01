'use strict';
// The emails TREE sends by itself go through the TREE mailbox, with the older script as backup, and one that neither
// sends is on the office's list (January 2027). Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const mailOut = require('../mail-out.js');
const { start, browser, signedIn } = require('./fixture.js');
const mockDrive = require('./mock-drive.js');
const day = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const until = async (f, ms) => { for (const t0 = Date.now(); Date.now() - t0 < (ms || 10000);) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 150)); } return f(); };

function unit({ tree, older }) {
  const recs = {}, calls = { tree: [], older: [] }, logs = [];
  const m = mailOut({ settingDoc: id => recs[id] || {}, setSetting: (id, d) => { recs[id] = d; }, log: (...a) => logs.push(a.join(' ')),
    drive: { on: () => !!tree, ask: async b => { calls.tree.push(b); return tree(b); } },
    older: { on: () => !!older, send: async (...a) => { calls.older.push(a); return older(...a); } } });
  return { m, recs, calls, logs };
}
const sent = async () => ({ sent: 1, failed: [] }), broken = async () => { throw new Error('Drive said no'); };

test('the TREE mailbox is used first, and the older script only when it does not send', async () => {
  let u = unit({ tree: sent, older: sent });
  await u.m.send('A kind', 'pip@example.test', 'Hello', 'One <b>\n\nTwo\nhttps://example.test/a?b=1&c=2');
  assert.strictEqual(u.calls.tree.length, 1); assert.strictEqual(u.calls.older.length, 0);
  const b = u.calls.tree[0]; assert.deepStrictEqual([b.op, b.to, b.subject], ['mail', ['pip@example.test'], 'Hello']);
  assert.match(b.html, /<p>One &lt;b&gt;<\/p>/); assert.match(b.html, /Two<br><a href="https:\/\/example\.test\/a\?b=1&amp;c=2">/); assert.match(b.text, /^One <b>/);
  for (const tree of [broken, async () => ({ sent: 0, failed: ['pip@example.test'] }), null]) {
    u = unit({ tree, older: sent }); await u.m.send('A kind', 'pip@example.test', 'Hello', 'Words');
    assert.strictEqual(u.calls.older.length, 1); assert.deepStrictEqual(u.m.fails(), []);
  }
});

test('an email neither mailbox sends is listed once, without its words, and comes off when it is sent later or taken off', async () => {
  let up = false; const u = unit({ tree: b => (up ? sent() : broken()), older: null });
  for (let i = 0; i < 2; i++) await assert.rejects(u.m.send('A kind', 'pip@example.test', 'Subject words', 'Your code is 123456'), /Drive said no/);
  await assert.rejects(u.m.send('Another', 'pip@example.test', 'S', 'W'));
  assert.deepStrictEqual(u.m.fails().map(x => x.kind), ['Another', 'A kind']);
  assert.ok(!/123456|Subject words/.test(JSON.stringify(u.recs)), 'no words and no code are kept');
  assert.ok(!u.logs.join('\n').includes('pip@example.test'), 'no address is logged');
  up = true; await u.m.send('A kind', 'pip@example.test', 'S', 'W'); assert.deepStrictEqual(u.m.fails().map(x => x.kind), ['Another']);
  assert.deepStrictEqual(u.m.done(u.m.fails()[0].id), []);
  const off = unit({}); assert.strictEqual(off.m.canSend(), false); await assert.rejects(off.m.send('A kind', 'p@example.test', 'S', 'W'), /not set up/); assert.strictEqual(off.m.fails().length, 1);
});

const school = put => {
  put('children/k1.json', { first: 'Wren', last: 'Hale', classroom: 'North', status: 'active', parents: [{ name: 'Ada', email: 'ada@example.test' }] });
  put('participation/config.json', { id: 'config', test: false, testers: [], roles: [{ id: 'r1', name: 'Ada', email: 'ada@example.test', role: 'pac' }] });
  put('participation/it-a.json', { id: 'it-a', kind: 'item', type: 'event', gathering: 'second-saturday', onCalendar: true, title: 'Second Saturday, Bread', date: day(20), start: '09:00', end: '12:00', note: 'Bread.', signups: [], open: true });
};
const signup = { name: 'Lou Test', email: 'lou@example.test', adults: 1, children: 1, family: 'new', mornings: ['it-a'] };
async function open(t, env) {
  const fx = await start({ env: Object.assign({ FAMILY_MAIL_URL: '', FAMILY_MAIL_KEY: '' }, env), more: school }); t.after(() => fx.stop()); await fx.ready();
  const dee = (await fx.login('Dee', 'director-pass-1')).token; await fx.as(dee, '/api/staff/secondsat/switch', { on: true });
  await fx.as(dee, '/api/pantry/settings', { shopperEmail: 'shop@example.test' }); return { fx, dee };
}

test('on the server all five emails reach the TREE mailbox with no older script set', async t => {
  const drive = await mockDrive.start({}); t.after(() => drive.close());
  const { fx, dee } = await open(t, { DRIVE_PHOTOS_URL: drive.url, KAYMBU_INBOX_KEY: drive.key });
  const ann = (await fx.login('Ann', '1357')).token, got = (to, re) => until(() => drive.mails.find(m => m.to === to && re.test(m.subject)));
  const r = await fx.as('', '/public/secondsaturday/signup', { signup }); assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.mailed, true);
  assert.match((await got('lou@example.test', /signed up for Second Saturday/)).text, /^Hello Lou Test,/);
  assert.deepStrictEqual((await fx.as('', '/family/code', { email: 'ada@example.test' })).body, { ok: true });
  assert.match((await got('ada@example.test', /family page code/)).text, /code for our family page is \d{6}\./);
  await fx.as(ann, '/api/pantry/request', { section: 'facilities', name: 'A loose gate' }); assert.ok(await got('shop@example.test', /^Facilities request/));
  await fx.as(dee, '/api/pantry/request', { name: 'Oats', store: 'costco' }); const s = await fx.as(dee, '/api/pantry/sendlist', {});
  assert.strictEqual(s.status, 200, JSON.stringify(s.body).slice(0, 200)); assert.ok(await got('shop@example.test', /shopping list/));
  const w = await fx.as(dee, '/api/family/pacwelcome', { email: 'ada@example.test' }); assert.strictEqual(w.status, 200, JSON.stringify(w.body));
  assert.ok(await got('ada@example.test', /Parent Advisory Council/));
  assert.deepStrictEqual((await fx.as(dee, '/api/mail-fails', {})).body.list, []);
});

test('when no mailbox sends, the sign up is kept, the page promises no email, and the office sees and clears it', async t => {
  const drive = await mockDrive.start({ fail: b => b.op === 'mail' }); t.after(() => drive.close());
  const { fx, dee } = await open(t, { DRIVE_PHOTOS_URL: drive.url, KAYMBU_INBOX_KEY: drive.key });
  const gia = (await fx.login('Gia', '1357')).token, ann = (await fx.login('Ann', '1357')).token;
  assert.match((await fx.as('', '/family/code', { email: 'ada@example.test' })).body.error, /could not be sent/);
  const b = await browser(); if (!b) { t.skip('Playwright is not installed here'); return; }
  const br = await b.launch(); t.after(() => br.close());
  const p = await (await br.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  await p.goto(`http://localhost:${fx.web}/secondsaturday.html?server=${fx.api}`); await p.waitForSelector('#ssf');
  await p.check('input[name=morning][value="it-a"]'); await p.fill('input[name=name]', 'Lou Test'); await p.fill('input[name=email]', 'lou@example.test'); await p.check('input[name=family][value=new]');
  await p.click('#go'); await p.waitForSelector('.done'); const said = await p.textContent('.done');
  assert.match(said, /Your place is saved/); assert.doesNotMatch(said, /on its way/);
  assert.strictEqual((await fx.as(gia, '/api/staff/secondsat', {})).body.signups.length, 1);
  assert.strictEqual((await fx.as(ann, '/api/mail-fails', {})).status, 403);
  const data = await fx.as(ann, '/api/data', {}); assert.ok(!JSON.stringify(data.body).includes('lou@example.test'), 'an educator never receives the list');
  assert.deepStrictEqual((await fx.as(gia, '/api/mail-fails', {})).body.list.map(x => x.kind).sort(), ['Family page sign-in code', 'Second Saturday confirmation']);
  const s = await signedIn(fx, br, 'Gia', '1357', 1100); t.after(() => s.close());
  await s.p.evaluate(() => goView('today')); await s.p.waitForSelector('#mailfails', { timeout: 15000 });
  assert.match(await s.p.textContent('#mailfails'), /Second Saturday confirmation.*lou@example\.test/s);
  if (process.env.SHOT) await s.p.locator('#mailfails').screenshot({ path: process.env.SHOT });
  await s.p.click('#mailfails [data-mailfaildone] >> nth=0'); await s.p.waitForFunction(() => document.querySelectorAll('#mailfails [data-mailfaildone]').length === 1, null, { timeout: 10000 });
  await s.p.click('#mailfails [data-mailfaildone]'); await s.p.waitForFunction(() => !document.querySelector('#mailfails'), null, { timeout: 10000 });
  assert.deepStrictEqual((await fx.as(dee, '/api/mail-fails', {})).body.list, []); assert.deepStrictEqual(s.errors, []);
});

test('the older script sends when the TREE mailbox refuses', async t => {
  const mails = []; const box = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { mails.push(JSON.parse(b)); r.end('{}'); }); }); await new Promise(ok => box.listen(0, '127.0.0.1', ok)); t.after(() => box.close());
  const drive = await mockDrive.start({ fail: b => b.op === 'mail' }); t.after(() => drive.close());
  const { fx, dee } = await open(t, { DRIVE_PHOTOS_URL: drive.url, KAYMBU_INBOX_KEY: drive.key, FAMILY_MAIL_URL: 'http://127.0.0.1:' + box.address().port, FAMILY_MAIL_KEY: 'k' });
  const r = await fx.as('', '/public/secondsaturday/signup', { signup }); assert.strictEqual(r.body.mailed, true); assert.deepStrictEqual(mails.map(m => m.to), ['lou@example.test']);
  assert.deepStrictEqual((await fx.as(dee, '/api/mail-fails', {})).body.list, []);
});

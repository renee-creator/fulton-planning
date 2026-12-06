'use strict';
// The program watch counts glitches, user errors, slow pages and failing jobs, and each morning turns the last day into
// findings, each with a plan of correction, sent to the director. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const makeWatch = require('../watch.js');

// a clock that starts on a weekday at 6 in the morning in California, and moves on when asked
function clock() { let t = Date.parse('2026-11-04T14:00:00Z'); return { now: () => t, add: ms => { t += ms; } }; }

test('repeated trouble becomes findings with a plan, and the morning report reaches the director once', async () => {
  const c = clock(), sent = [], mailed = [], kept = [];
  let red = [];
  const w = makeWatch({ now: c.now, statusLines: () => red, notify: async m => sent.push(m), mail: async (s, b) => mailed.push({ s, b }), save: d => kept.push(d), scrub: t => t.replace(/\bMia\b/g, '[name]') });
  w.load(null);
  // one server error, a refused form seen by three people, a slow page and a job that could not run three times
  w.fromLog(['Request error', 'TypeError: x is undefined\n    at handle (/srv/server.js:120:5)']);
  for (const who of ['Ann', 'Bea', 'Cal']) w.refused('/api/write?x=1', 400, 'Add a week first.', who);
  for (let i = 0; i < 3; i++) { w.slow('/api/data', 5200); w.fromLog(['Menus from the Kitchen Digest could not be read', 'timeout']); }
  // routine lines and one-offs are not findings
  w.fromLog(['Backup sent,', 4, 'files']);
  w.refused('/api/write', 400, 'A one-off.', 'Ann');
  // a page's trouble message with a child's name, and a message that tells of something done
  for (const who of ['Ann', 'Bea', 'Cal']) assert.ok(w.fromPage({ kind: 'message', text: 'Mia could not be added to the group. Try again.', view: 'plans' }, who));
  assert.ok(!w.fromPage({ kind: 'message', text: 'Saved.', view: 'plans' }, 'Ann'));
  // good news from the DRDP review is not trouble, and a clip streaming on a display is not slow (December 6, 2026)
  for (const text of ['3 accepted. 2 set aside, no longer needed.', '1 accepted.', 'Accepted for ATL-REG 1. 1 more set aside, no longer needed.', 'Set aside, since that level is no longer needed.'])
    assert.ok(!w.fromPage({ kind: 'message', text, view: 'drdp' }, 'Ann'), text);
  for (let i = 0; i < 3; i++) w.slow('/clip/abc123', 25000);

  const f = w.findings();
  const kinds = f.map(x => x.kind).sort();
  assert.deepStrictEqual(kinds, ['error', 'job', 'slow', 'trouble', 'user']);
  assert.strictEqual(f[0].kind, 'error', 'the error comes first');
  for (const x of f) { assert.ok(Array.isArray(x.plan) && x.plan.length >= 2, 'each finding carries a plan'); assert.ok(x.type && x.severity && x.title); }
  const user = f.find(x => x.kind === 'user');
  assert.strictEqual(user.people, 3); assert.deepStrictEqual(user.where, ['/api/write']);
  assert.ok(!JSON.stringify(f).includes('Ann'), 'a person is counted, never named');

  // before 7 nothing is sent. After 7, one report, and only one that day
  assert.strictEqual(await w.tick(), null); assert.strictEqual(sent.length, 0);
  c.add(1.5 * 3600e3);
  const out = await w.tick();
  assert.strictEqual(out.length, 5); assert.strictEqual(sent.length, 1); assert.match(sent[0].title, /5 things to correct/);
  assert.strictEqual(mailed.length, 1); assert.match(mailed[0].b, /Plan of correction/);
  assert.strictEqual(await w.tick(), null); assert.strictEqual(sent.length, 1);
  assert.ok(kept.length >= 1, 'the counts are kept in the records');

  // outside TREE the names are taken out
  const outside = w.view(true);
  assert.ok(!JSON.stringify(outside).includes('Mia')); assert.ok(JSON.stringify(outside).includes('[name]'));

  // handled hides a finding until the trouble happens again
  w.handle(user.key, 'Dee');
  assert.ok(!w.findings().some(x => x.key === user.key));
  c.add(60e3); w.refused('/api/write', 400, 'Add a week first.', 'Ann');
  assert.ok(w.findings().some(x => x.key === user.key), 'it comes back when it happens again');

  // a red save line is urgent and goes out at once, at most once in six hours
  red = [[false, 'Saves are waiting to reach the records.']];
  await w.tick(); await w.tick();
  assert.strictEqual(sent.filter(m => /attention now/.test(m.title)).length, 1);
  assert.strictEqual(w.findings()[0].severity, 'urgent');
  // once handled while still red, it sends nothing more, even after six hours
  const save = w.findings()[0]; w.handle(save.key, 'Dee');
  c.add(7 * 3600e3); await w.tick();
  assert.strictEqual(sent.filter(m => /attention now/.test(m.title)).length, 1);
  // outside TREE no key carries the message it was made from
  assert.ok(w.view(true).findings.every(f => /^f-[0-9a-f]{16}$/.test(f.key)));
});

test('five of the same server error within any hour is urgent, even after an earlier one that day', async () => {
  const c = clock(), sent = [];
  const w = makeWatch({ now: c.now, notify: async m => sent.push(m) }); w.load(null);
  w.fromLog(['Request error', 'TypeError: a']);
  c.add(2 * 3600e3);
  for (let i = 0; i < 4; i++) { w.fromLog(['Request error', 'TypeError: a']); c.add(60e3); }
  assert.strictEqual(sent.length, 0, 'four in the hour is not yet urgent');
  w.fromLog(['Request error', 'TypeError: a']);
  await new Promise(r => setImmediate(r));
  assert.strictEqual(sent.length, 1); assert.match(sent[0].body, /five times within an hour/);
});

test('what was counted survives a restart, and a new day moves it to the history', () => {
  const c = clock(), kept = [];
  const a = makeWatch({ now: c.now, save: d => kept.push(d) }); a.load(null);
  for (let i = 0; i < 4; i++) a.fromLog(['Photos could not be sent to Google Drive', 'quota']);
  a.tick();
  const doc = kept[kept.length - 1]; assert.strictEqual(doc.items.length, 1);
  // the next day a new server reads what was kept
  c.add(24 * 3600e3);
  const b = makeWatch({ now: c.now }); b.fromLog(['Photos could not be sent to Google Drive', 'quota']); b.load(JSON.parse(JSON.stringify(doc)));
  const snap = b.snapshot();
  assert.strictEqual(snap.history.length, 1); assert.strictEqual(snap.history[0].totals.job, 4);
  assert.strictEqual(snap.items[0].count, 1);
  // yesterday's and today's are read together, so the job shows as five
  assert.strictEqual(b.findings().find(x => x.kind === 'job').count, 5);
});

test('the server gives the director the findings, takes page reports, and gives the outside report only with its key', async t => {
  process.env.WATCH_KEY = 'watch-key-for-tests-1';
  const { start } = require('./fixture.js');
  const fx = await start(); t.after(() => { delete process.env.WATCH_KEY; return fx.stop(); });
  const dee = (await fx.login('Dee', 'director-pass-1')).token, ann = (await fx.login('Ann', '1357')).token;
  // a page error reported five times by two people, and an educator who may not read the watch
  for (let i = 0; i < 3; i++) assert.strictEqual((await fx.as(ann, '/api/watch/page', { kind: 'error', text: 'Cannot read properties of undefined', src: 'tree.html:10', view: 'plans' })).status, 200);
  assert.strictEqual((await fx.as(ann, '/api/watch')).status, 403);
  assert.strictEqual((await fx.as(ann, '/api/watch/usage', { load: 2000, views: { today: 1 } })).status, 200);
  const r = await fx.as(dee, '/api/watch');
  assert.strictEqual(r.status, 200);
  const g = r.body.findings.find(x => x.kind === 'client');
  assert.ok(g, 'the page error is a finding'); assert.ok(g.plan.length >= 3);
  // marking it handled hides it
  const h = await fx.as(dee, '/api/watch/handled', { key: g.key });
  assert.ok(!h.body.findings.some(x => x.key === g.key));
  // the report outside TREE needs the key
  assert.strictEqual((await fetch(fx.api + '/watch/report')).status, 403);
  assert.strictEqual((await fetch(fx.api + '/watch/report', { headers: { 'x-tree-key': 'wrong' } })).status, 403);
  const o = await fetch(fx.api + '/watch/report', { headers: { 'x-tree-key': 'watch-key-for-tests-1' } });
  assert.strictEqual(o.status, 200);
  const j = await o.json(); assert.ok(Array.isArray(j.findings)); assert.ok(Array.isArray(j.status));
});

test('how TREE feels to use becomes findings: slow to open, slow pages, hunting, forms left, observations waiting, pages no one opens', () => {
  const c = clock();
  const w = makeWatch({ now: c.now }); w.load(null);
  for (const who of ['Ann', 'Bea', 'Cal', 'Dot', 'Eve']) w.usage({ load: 9000, renders: [{ view: 'children', ms: 2600 }], views: { today: 2, children: 1 }, obs: { opened: 2, left: 1 } }, who);
  w.usage({ lost: [{ from: 'plans' }] }, 'Ann'); w.usage({ lost: [{ from: 'plans' }] }, 'Bea');
  w.usage({ stuck: [3 * 3600e3] }, 'Ann');
  // what is not a count or a page name is left out
  w.usage({ views: { 'Ann\'s plan': 4, '<b>': 1 }, renders: [{ view: 'today', ms: 'slow' }], load: -5 }, 'Ann');
  const f = w.findings(), by = k => f.find(x => x.kind === k);
  assert.ok(by('pageload') && by('pageload').count === 5 && Math.round(by('pageload').avg) === 9000);
  assert.ok(by('render') && /children/.test(by('render').plan[0]));
  assert.ok(by('lost') && by('lost').people === 2);
  assert.ok(by('abandon') && /opened 10 times and left without keeping 5 times/.test(by('abandon').plan[0]));
  assert.ok(by('stuck') && by('stuck').severity === 'high');
  assert.ok(!f.some(x => x.kind === 'obsopen'), 'opening the form is only counted');
  for (const x of f) assert.ok(x.plan.length >= 3);
  assert.ok(!JSON.stringify(w.snapshot().visits).includes('Ann'));

  // a page opened in earlier weeks and not in the last two is offered as possibly not needed
  const d = makeWatch({ now: c.now }); d.load(null);
  for (let i = 0; i < 28; i++) { d.usage({ views: i < 14 ? { grant: 1, today: 3 } : { today: 3 } }, 'Ann'); c.add(24 * 3600e3); d.findings(); }
  const u = d.findings().find(x => x.kind === 'unused');
  assert.ok(u, 'the unused page is found'); assert.deepStrictEqual(u.where, ['the grant page']);
  // marked handled, it stays handled while the same pages go unused
  d.handle(u.key, 'Dee'); c.add(3600e3);
  assert.ok(!d.findings().some(x => x.kind === 'unused'));

  // one observation waiting half an hour, then still waiting at two hours, is one wait of two hours and a finding
  const e = makeWatch({ now: c.now }); e.load(null);
  e.usage({ stuck: [31 * 60000] }, 'Ann');
  assert.ok(!e.findings().some(x => x.kind === 'stuck'), 'half an hour once is not yet a finding');
  e.usage({ stuck: [{ ms: 2.1 * 3600e3, again: true }] }, 'Ann');
  const st = e.findings().find(x => x.kind === 'stuck');
  assert.ok(st); assert.strictEqual(st.count, 1);
});

test('a save that works on its retry is not a finding, and one whose retry also fails is (November 9, 2026)', () => {
  const c = clock(); const w = makeWatch({ now: c.now }); w.load(null);
  const safe = () => w.findings().filter(f => f.title === 'A job that keeps records safe could not run');
  w.fromLog(['Save failed', 'notices/a.json', 'busy']); w.fromLog(['Save written after earlier failures', 'notices/a.json', 'after', 1, 'minutes']);
  assert.strictEqual(safe().length, 0, 'the retry worked');
  w.fromLog(['Save failed', 'notices/a.json', 'busy']); w.fromLog(['Save written after earlier failures', 'notices/a.json', 'after', 1, 'minutes']);
  assert.strictEqual(safe().length, 0, 'a later one-time failure that recovers stays quiet too');
  w.fromLog(['Save failed', 'notices/b.json', 'bad token']); w.fromLog(['Save failed', 'notices/b.json', 'bad token']);
  assert.strictEqual(safe().length, 1, 'the retry did not work');
  assert.match(safe()[0].text, /retry did not work/);
});

test('a fallback that works is not a failed job, and records that load on the retry are not either (issue 46)', () => {
  const c = clock(); const w = makeWatch({ now: c.now }); w.load(null);
  const jobs = () => w.snapshot().items.filter(i => i.kind === 'job');
  w.fromLog(['GitHub could not list the records in one go, listing each folder on its own']);
  w.fromLog(['GitHub could not list', 'staff', 'in one go, reading its folders one by one']);
  w.fromLog(['GitHub could not list', 'photos', 'in time, so the server starts without it and lists it once running']);
  w.fromLog(['GraphQL could not give', 3, 'records in full, reading them from the raw file address']);
  w.fromLog(['Could not read the DRDP descriptors, trying again in', 5, 'minutes,', 'timeout']);
  assert.deepStrictEqual(jobs(), [], 'each fallback stays quiet');
  w.fromLog(['Could not load records.', 'GitHub GraphQL answered 504 Gateway Timeout']);
  w.fromLog(['Loaded 12 plans, 30 notices, 4 threads']);
  assert.deepStrictEqual(jobs(), [], 'one failed load put right by the retry stays quiet');
  w.fromLog(['Could not load records.', 'GitHub GraphQL answered 504 Gateway Timeout']);
  w.fromLog(['Loaded through GraphQL 12 plans, 30 notices, 2 posts']);
  w.fromLog(['Could not load records.', 'GitHub GraphQL answered 504 Gateway Timeout']);
  assert.deepStrictEqual(jobs(), [], 'a load in between starts the count again');
  w.fromLog(['Could not load records.', 'GitHub GraphQL answered 504 Gateway Timeout']);
  assert.strictEqual(jobs().length, 1, 'two failed loads in a row are trouble');
  assert.strictEqual(jobs()[0].count, 1);
  assert.match(jobs()[0].text, /Could not load records/);
  w.fromLog(['Menus from the Kitchen Digest could not be read', 'timeout']);
  assert.strictEqual(jobs().length, 2, 'an ordinary failure is still counted');
  assert.ok(jobs().some(i => /Kitchen Digest could not be read/.test(i.text)));
});

test('work TREE does by itself is a background job when it fails, and never an error anyone saw', () => {
  const c = clock();
  const w = makeWatch({ now: c.now, statusLines: () => [], save: () => {}, scrub: t => t });
  w.load(null);
  // the readable copies could not reach Drive twice, a one-off pair, and a background reading was turned away as busy
  w.refused('/api/readable', 502, 'The mailbox script did not answer. Drive did not answer in time', 'Ann', true);
  w.refused('/api/readable', 502, 'The mailbox script did not answer. Drive did not answer in time', 'Ann', true);
  w.refused('/api/read', 429, 'TREE\'s writing help is busy. Wait a minute and try again.', 'Ann', true);
  assert.deepStrictEqual(w.findings(), [], 'nothing to correct from twice');
  // the third time it becomes a background job that could not run
  w.refused('/api/readable', 502, 'The mailbox script did not answer. Drive did not answer in time', 'Ann', true);
  const f = w.findings();
  assert.deepStrictEqual(f.map(x => x.kind), ['job']);
  assert.strictEqual(f[0].title, 'A background job could not run');
  // the same answer to a person is still an error on the server
  w.refused('/api/write', 502, 'GitHub would not store the file.', 'Bea');
  assert.ok(w.findings().some(x => x.kind === 'error'));
});

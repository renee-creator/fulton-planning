'use strict';
// the nightly backup, through the real server against a small made-up set of records, and the restore that reads it back
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const mock = require('./mock-github.js');

const CODE = 'ann-made-up-passcode-8642';
const put = (dir, rel, doc, indent) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc, null, indent == null ? 2 : indent) + '\n'); };
async function server(dir, env) {
  const gh = await mock.start(dir, 0, { treeDelay: 1500 });
  const port = 4600 + Math.floor(Math.random() * 300);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { GITHUB_API: 'http://127.0.0.1:' + gh.port, GITHUB_TOKEN: 't', PORT: String(port), KAYMBU_INBOX_KEY: 'test-key', TEACHER_PASSCODES: 'Dee=director-pass-1' }, env || {}), stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 60; i++) { try { await fetch(url + '/nothing'); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); } }
  return { url, stop: async () => { p.kill(); await gh.close(); } };
}

test('the backup holds every staff folder and the director and office names, never a passcode, and restores as the server writes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-rec-'));
  // a passcode no time stamp or count can hold by chance. With 8642, a time written during the run held those four
  // digits about one run in a hundred, and the test read it as a passcode (December 22, 2026)
  put(dir, 'access/accounts.json', { accounts: [{ name: 'Ann', code: CODE, v: 1 }] });
  put(dir, 'access/roles.json', { directors: ['Dee'], office: ['Gia'] });
  put(dir, 'plans/p1.json', { id: 'p1', type: 'classroom', fields: {} });
  put(dir, 'staff/people/ann.json', { name: 'Ann', profile: { role: 'educator' } }, 1);
  put(dir, 'staff/journal/ann.json', { entries: [{ id: 'j1', date: '2026-10-02', joy: 'a moment' }] }, 1);
  put(dir, 'staff/pd/licensing/01-a.md', '## A piece\n\nAbout 5 minutes\n');
  // the school's wording and the other Markdown records outside staff/pd, and a photo kept in Google Drive by its marker
  put(dir, 'staff/wording/family.md', '# Family page\n\n## Welcome\n\nOur words.\n');
  put(dir, 'staff/newed/day-one.md', '## Day one\n\nA start.\n');
  const refName = 'photos/k-2026-10-02-abc~1AbCdEfGhIjKlMnOp~12345.ref';
  put(dir, refName, '1AbCdEfGhIjKlMnOp');
  const s = await server(dir);
  try {
    let r; for (let i = 0; i < 120; i++) { r = await fetch(s.url + '/inbound/backup', { method: 'POST', headers: { 'x-tree-key': 'test-key', 'Content-Type': 'application/json' }, body: '{}' }); if (r.status === 200) break; await new Promise(ok => setTimeout(ok, 250)); }
    assert.strictEqual(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer()); const text = (buf[0] === 0x1f ? zlib.gunzipSync(buf) : buf).toString('utf8');
    const b = JSON.parse(text);
    for (const k of ['access/roles.json', 'staff/people/ann.json', 'staff/journal/ann.json', 'staff/pd/licensing/01-a.md', 'staff/wording/family.md', 'staff/newed/day-one.md', 'plans/p1.json']) assert.ok(b.files[k], k);
    assert.ok(!b.files['access/accounts.json']);
    const ph = b.manifest.photos; assert.strictEqual(ph.inDrive, 1);
    assert.deepStrictEqual(ph.list.find(p => p.drive), { id: 'k-2026-10-02-abc', size: 12345, drive: '1AbCdEfGhIjKlMnOp', ref: refName });
    assert.ok(!text.includes(CODE), 'no passcode in the backup');
    assert.ok(!text.includes('director-pass-1'), 'nor the director passcode the server was started with');
    const file = path.join(dir, 'b.json.gz'); fs.writeFileSync(file, buf);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-out-'));
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'restore-backup.js'), file, out], { stdio: 'ignore' });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(out, 'access/roles.json'), 'utf8')).office, ['Gia']);
    assert.ok(!fs.existsSync(path.join(out, 'access/accounts.json')));
    assert.strictEqual(fs.readFileSync(path.join(out, 'staff/journal/ann.json'), 'utf8'), fs.readFileSync(path.join(dir, 'staff/journal/ann.json'), 'utf8'));
    // every Markdown record comes back as written, not only the PD library, and the photo marker is made again from the manifest
    for (const k of ['staff/pd/licensing/01-a.md', 'staff/wording/family.md', 'staff/newed/day-one.md']) assert.strictEqual(fs.readFileSync(path.join(out, k), 'utf8'), fs.readFileSync(path.join(dir, k), 'utf8'), k);
    assert.strictEqual(fs.readFileSync(path.join(out, refName), 'utf8'), '1AbCdEfGhIjKlMnOp');
  } finally { await s.stop(); }
});

// the mailbox script itself, run with small stand-ins for Google's services, as the nightly time would run it
function runGs(file, files, day) {
  const vm = require('vm');
  const triggers = [{ h: 'weeklyBackup' }, { h: 'checkKaymbu' }], made = [], trashed = [], log = [];
  const fileOf = n => { let name = n; return { getName: () => name, setTrashed: () => { trashed.push(name); files.splice(files.indexOf(name), 1); }, setName: x => { files[files.indexOf(name)] = x; name = x; } }; };
  const folder = { getId: () => 'f1', getName: () => 'TREE backups', getFilesByName: n => { const l = files.filter(x => x === n).map(fileOf); return { hasNext: () => l.length > 0, next: () => l.shift() }; },
    getFiles: () => { const l = files.slice().map(fileOf); return { hasNext: () => l.length > 0, next: () => l.shift() }; }, createFile: b => { files.push(b.name); return b; } };
  const gz = zlib.gzipSync(JSON.stringify({ manifest: { date: day, files: 3, counts: { plans: 1 } }, files: {} }));
  const blob = bytes => ({ name: '', setContentType() { return this; }, setName(n) { this.name = n; return this; }, copyBlob() { return blob(bytes); }, getBytes: () => bytes });
  const ctx = { TREE_SERVER: 'https://x/inbound/kaymbu', TREE_KEY: 'k', Logger: { log: m => log.push(m) },
    ScriptApp: { getProjectTriggers: () => triggers.map(t => ({ getHandlerFunction: () => t.h, t })), deleteTrigger: x => triggers.splice(triggers.indexOf(x.t), 1),
      newTrigger: h => { const o = { h }; const c = { timeBased: () => c, everyDays: n => { o.days = n; return c; }, onWeekDay: d => { o.weekday = d; return c; }, atHour: n => { o.hour = n; return c; }, nearMinute: () => c, inTimezone: z => { o.tz = z; return c; }, create: () => { triggers.push(o); made.push(o); } }; return c; }, WeekDay: { MONDAY: 'MONDAY' } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'f1', setProperty: () => {} }) },
    DriveApp: { getFolderById: () => folder, getFoldersByName: () => ({ hasNext: () => true, next: () => folder }), createFolder: () => folder },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getBlob: () => blob(gz), getContentText: () => '' }) },
    Utilities: { sleep: () => {}, ungzip: b => ({ getDataAsString: () => zlib.gunzipSync(b.getBytes()).toString('utf8') }), formatDate: () => day } };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
  return { ctx, triggers, made, trashed, log };
}
test('the mailbox script backs up every night, replaces the Monday time, keeps the newest 30 nightly and 26 weekly backups, and keeps one from each past week first', () => {
  const gs = path.join(__dirname, '..', 'tools', 'weekly-backup.gs');
  // 26 Monday backups from before, then 40 nights
  const files = ['notes.txt'];
  for (let i = 0; i < 26; i++) files.push('TREE backup ' + new Date(Date.UTC(2026, 3, 6) + i * 7 * 864e5).toISOString().slice(0, 10) + '.json.gz');
  const g = runGs(gs, files, '2026-10-24');
  g.ctx.setupNightlyBackup();
  assert.deepStrictEqual(g.triggers.map(t => t.h).sort(), ['checkKaymbu', 'nightlyBackup']);
  assert.strictEqual(g.made[0].days, 1); assert.strictEqual(g.made[0].hour, 22); assert.strictEqual(g.made[0].tz, 'America/Los_Angeles'); assert.ok(!g.made[0].weekday);
  // the old name sets the same nightly time, and an old Monday time still makes a backup
  g.ctx.setupWeeklyBackup(); assert.strictEqual(g.triggers.filter(t => t.h === 'nightlyBackup').length, 1);
  for (let i = 0; i < 40; i++) { g.ctx.Utilities.formatDate = () => ''; const d = new Date(Date.UTC(2026, 9, 1) + i * 864e5).toISOString().slice(0, 10);
    g.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200, getHeaders: () => ({ 'x-backup-date': d }), getBlob: () => { const gz = zlib.gzipSync(JSON.stringify({ manifest: { date: d } })); return { setContentType() { return this; }, setName(n) { this.name = n; return this; }, copyBlob() { return { getBytes: () => gz }; }, getBytes: () => gz }; }, getContentText: () => '' });
    (i % 2 ? g.ctx.weeklyBackup : g.ctx.nightlyBackup)(); }
  const nightly = files.filter(f => /^TREE backup/.test(f)).sort(), weekly = files.filter(f => /^TREE weekly backup/.test(f)).sort();
  assert.strictEqual(nightly.length, 30);
  assert.ok(files.includes('notes.txt'), 'other files stay');
  assert.strictEqual(nightly[nightly.length - 1], 'TREE backup 2026-11-09.json.gz');
  assert.strictEqual(nightly[0], 'TREE backup 2026-10-11.json.gz');
  // one from each past week is kept as that week's backup, the newest 26, so the backups reach back about six months
  assert.strictEqual(weekly.length, 26);
  const mon = n => { const t = new Date(n.match(/\d{4}-\d{2}-\d{2}/)[0] + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  assert.strictEqual(new Set(weekly.map(mon)).size, 26, 'one for each week');
  assert.ok(weekly.includes('TREE weekly backup 2026-10-10.json.gz'), 'the newest night of a past week is that week\'s backup');
  assert.ok(weekly.some(f => f < 'TREE weekly backup 2026-10-01'), 'the Monday backups from before start the weekly set');
  assert.ok(!files.includes('TREE backup 2026-04-06.json.gz') && !files.includes('TREE weekly backup 2026-04-06.json.gz'), 'the oldest week went to the trash');
  // the same part, pasted with the whole mailbox script, is the same code
  // the part runs from its own header to the next header at the start of a line, or to the end of the file
  const part = s => { const from = s.indexOf('/*\n  Nightly backup of TREE'); assert.ok(from >= 0, 'the backup header is there'); return s.slice(from).split(/\n\/\*\n/)[0].trim(); };
  assert.strictEqual(part(fs.readFileSync(path.join(__dirname, '..', 'tools', 'kaymbu-apps-script.gs'), 'utf8')), part(fs.readFileSync(gs, 'utf8')));
});

test('the nightly file holds the records without pictures, the pictures come on their own, only new or changed ones, with a full set on request, and Render can wait for /ready', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-rec-'));
  put(dir, 'plans/p1.json', { id: 'p1', type: 'classroom', fields: {} });
  put(dir, 'staff/people/ann.json', { name: 'Ann', profile: { role: 'educator' } }, 1);
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  fs.mkdirSync(path.join(dir, 'staff/policies/img'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'staff/policies/img/a.png'), png); fs.writeFileSync(path.join(dir, 'staff/policies/img/b.png'), Buffer.concat([png, Buffer.from([1])]));
  // a short pause between saves, since the one-time steps leave many saves for the backup to write first
  const s = await server(dir, { WRITE_GAP_MS: '20' });
  const ask = (p, extra) => fetch(s.url + p, { method: 'POST', headers: Object.assign({ 'x-tree-key': 'test-key', 'Content-Type': 'application/json' }, extra || {}), body: '{}' });
  const open = async r => JSON.parse(zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8'));
  try {
    let ready; for (let i = 0; i < 120; i++) { ready = await fetch(s.url + '/ready'); if (ready.status === 200) break; assert.strictEqual(ready.status, 503); await new Promise(ok => setTimeout(ok, 250)); }
    assert.strictEqual(ready.status, 200);
    let r; for (let i = 0; i < 60; i++) { r = await ask('/inbound/backup'); if (r.status === 200) break; await new Promise(ok => setTimeout(ok, 250)); }
    assert.strictEqual(r.status, 200); assert.ok(r.headers.get('x-backup-date'));
    const b = await open(r);
    assert.ok(b.files['plans/p1.json']); assert.ok(!Object.keys(b.files).some(k => k.startsWith('staff/policies/')), 'no pictures in the nightly file');
    assert.strictEqual(b.manifest.pictures.total, 2);
    // the first picture backup sends both, and once the script says it is saved, the next sends none
    r = await ask('/inbound/backup/pictures'); assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('x-backup-count'), '2');
    const p = await open(r); assert.strictEqual(Buffer.from(p.files['staff/policies/img/a.png'].base64, 'base64').toString('hex'), png.toString('hex'));
    // the restore writes the pictures back as the images they were
    const file = path.join(dir, 'p.json.gz'); fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(p)));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-out-'));
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'restore-backup.js'), file, out], { stdio: 'ignore' });
    assert.deepStrictEqual(fs.readFileSync(path.join(out, 'staff/policies/img/a.png')), png);
    r = await fetch(s.url + '/inbound/backup/saved', { method: 'POST', headers: { 'x-tree-key': 'test-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pictures', token: p.manifest.token }) });
    assert.strictEqual(r.status, 200);
    r = await ask('/inbound/backup/pictures'); assert.strictEqual(r.headers.get('x-backup-count'), '0');
    // a full set is asked for once, and after it is saved the pictures are only the new ones again
    r = await ask('/inbound/backup/pictures?full=1'); assert.strictEqual(r.headers.get('x-backup-count'), '2');
    const f = await open(r);
    await fetch(s.url + '/inbound/backup/saved', { method: 'POST', headers: { 'x-tree-key': 'test-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pictures', token: f.manifest.token }) });
    r = await ask('/inbound/backup/pictures'); assert.strictEqual(r.headers.get('x-backup-count'), '0');
    // the records file being saved is noted for the card in Settings
    r = await fetch(s.url + '/inbound/backup/saved', { method: 'POST', headers: { 'x-tree-key': 'test-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'records', bytes: 1234 }) });
    assert.strictEqual(r.status, 200);
    // without BACKUP_KEY the key in the address still works for tonight
    r = await fetch(s.url + '/inbound/backup/pictures?key=test-key', { method: 'POST', body: '{}' }); assert.strictEqual(r.status, 200);
    r = await fetch(s.url + '/inbound/backup/pictures?key=wrong', { method: 'POST', body: '{}' }); assert.strictEqual(r.status, 403);
  } finally { await s.stop(); }
});

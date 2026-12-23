'use strict';
/* A small made-up school for the tests, written to a fresh folder, with the mock GitHub and the real server started on
   it, and the page served from this repository. Every name here is invented. */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net');
const { spawn } = require('child_process');
const mock = require('./mock-github.js');
const ROOT = path.join(__dirname, '..');

// the content steps the tests leave out unless a test asks for one. Every step from s61 on is read from server.js, so a
// new step is left out of the other tests' starts by itself and cannot change what they count
const ONCE_SKIP_DEFAULT = [...new Set(['starterBooks,s13Review,s14Wording,s15Materials,s17Ages,s18Sensory,s19Pd1,s20Pd2,s21Pd3,s22Pd4,s23Pd5,s24PdFix,s25Training,s26Anchors,s27Visual,s28Never,s29Credit,s30Visuals,s31IndoorPiazza,s32Identity,s33OurLibrary,s34ShelfChecks,s35OnCampus,s36FireVisit,s37FamilyEvenings,s38Toolkits,s39UnicornCafe,s40Piazza,s41PiazzaCafe,s42SimpleInvitations,s43SensoryRecipes,s44FoodRecipes,s45CloseSupervision,s46DriedRecipes,s47Pictures,s48Books,s49PdRefresh,s50PdScreens,s51Citations,s52Wording,s53Paths,s54PlantStages,s55SofterWords,s56RecordText,s57PathLicensing,s58PdPieces,s59BeanHouse,s60IdeaFacts'.split(','), ...[...fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').matchAll(/ONCE\.push\(\['(s(\d+)[A-Za-z0-9]*)'/g)].filter(m => Number(m[2]) >= 61).map(m => m[1])].flat())].join(',');

function records() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-fx-'));
  const put = (rel, doc, indent) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc, null, indent || 2) + '\n'); };
  put('access/accounts.json', { accounts: [
    { name: 'Ann', room: 'West', code: '1357', v: 1 }, { name: 'Bea', room: 'North', code: '1357', v: 1 }, { name: 'Gia', code: '1357', v: 1 },
    { name: 'Kit', kitchen: true, code: '1357', v: 1 }, { name: 'Neo', newHire: true, code: '1357', v: 1 }] });
  put('access/roles.json', { directors: ['Dee'], office: ['Gia'] });
  put('settings/educators.json', { id: 'educators', names: [{ name: 'Ann', room: 'West' }, { name: 'Bea', room: 'North' }] });
  put('settings/program.json', { id: 'program', classrooms: ['West', 'North', 'South'], groups: [], planResOn: true });
  put('staff/school.json', { open: { records: true, pd: true, handbook: true, newed: true, growth: true }, goTo: 'Gia', checkin: { week: 1, secondTime: '13:00', minutes: 20 }, meeting: { start: '13:15', end: '14:30' }, philosophy: '### A heading\n\nWords.' }, 1);
  for (const [n, pr] of [['Ann', { role: 'educator', planHour: '09:00', checkin: 'slot', startDate: '2020-01-01' }], ['Bea', { role: 'educator', planHour: '10:15', checkin: 'slot', startDate: '2020-01-01' }], ['Gia', { role: 'staff' }], ['Kit', { role: 'staff' }], ['Neo', { role: 'educator', startDate: '2026-11-02' }]])
    put(`staff/people/${n.toLowerCase()}.json`, { name: n, profile: pr }, 1);
  // a check-in kept before the check-in had five parts, with answers to the questions no longer asked
  const ym = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }).slice(0, 7);
  put('staff/growth/bea.json', { checkins: [{ id: 'c1', date: ym + '-01', temp: { self: 3, dir: 4, words: 'A full month' }, align: { rating: 4, note: 'More shared planning time' }, work: 'The garden beds', challenge: 'Rainy days indoors', support: 'A second easel', plus: 'Morning meeting', delta: 'Transitions', goals: { g1: 'Halfway there' }, focus: { settled: 'Wonder aloud with children' }, followup: 'Order the easel', effect: 4, at: 1, by: 'Dee' }] }, 1);
  put('staff/handbook/a-section.json', { id: 'a-section', title: 'A section', group: 'new', order: 1, body: 'Some words.' }, 1);
  put('staff/pd/licensing/01-a-piece.md', '<!--\nlist: title22\nweek: 1\n-->\n## A piece\n\nTitle 22\n\n### What it says\n\nWords.\n\n### One question\n\nWhat do you do?\n');
  put('staff/pd/modules/02-documentation.md', '<!--\nminutes: 90\nserves: obs\n-->\n# Documentation at Fulton\n\nLead.\n\n## Why it matters\n\nWords.\n\n## Reflect\n\nA question.\n');
  return dir;
}

// opt.more(put) adds records, and opt.feed() gives the text of a school calendar feed served at /feeds/conf.ics, connected
// as the calendar named Conferences
async function start(opt) {
  opt = opt || {};
  const dir = opt.dir || records();
  // the system gives each test server and its file server a free port, so test files running at the same time never
  // pick the same one (November 21, 2026). The file server keeps its port open from here on, and the server's port is
  // found free just before TREE starts.
  const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.unref(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  let serve = (q, r) => { r.writeHead(503); r.end(); };
  const files = http.createServer((q, r) => serve(q, r)); await new Promise((ok, no) => { files.once('error', no); files.listen(0, '127.0.0.1', ok); });
  const web = files.address().port, port = await freePort();
  const put = (rel, doc) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2) + '\n'); };
  if (opt.more) opt.more(put);
  if (opt.feed) { put('calendar/settings/program.json', { calendars: [{ id: 'cal3', name: 'Conferences', color: 'clay' }], spaces: [], dayStart: 420, dayEnd: 1080, weekends: true });
    put('calendar/settings/feeds.json', { addresses: { cal3: `http://127.0.0.1:${web}/feeds/conf.ics` } }); }
  const gh = await mock.start(dir, 0, opt.gh);
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: Object.assign({}, process.env, { GITHUB_API: 'http://127.0.0.1:' + gh.port, GITHUB_RAW: 'http://127.0.0.1:' + gh.port + '/raw', GITHUB_TOKEN: 't', PORT: String(port),
    TEACHER_PASSCODES: 'Dee=director-pass-1,Shared=shared-pass-1', ALLOWED_ORIGINS: 'http://localhost:' + web, FLUSH_DELAY_MS: '500', WRITE_GAP_MS: '20', FAMILY_SHOW_CODE: '1', FEED_TEST_BASE: `http://127.0.0.1:${web}/feeds`, ONCE_SKIP: ONCE_SKIP_DEFAULT }, opt.env || {}), stdio: process.env.FX_LOG ? 'inherit' : 'ignore' });
  serve = (q, r) => { if (opt.feed && q.url.startsWith('/feeds/conf.ics')) { r.writeHead(200, { 'Content-Type': 'text/calendar' }); r.end(opt.feed()); return; }
    const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/, '') || 'tree.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'Content-Type': /\.html$/.test(f) ? 'text/html' : /\.js$/.test(f) ? 'text/javascript' : /\.png$/.test(f) ? 'image/png' : 'application/octet-stream' }); fs.createReadStream(f).pipe(r); };
  const api = 'http://127.0.0.1:' + port;
  // wait up to 45 seconds for the server to answer at all. The tests have always gone on once / answers, while the records
  // may still be loading, so /ready is not used here. A server that never answers stops the test with a plain message.
  let up = false;
  for (const t0 = Date.now(); Date.now() - t0 < 45000;) { try { await fetch(api + '/', { signal: AbortSignal.timeout(5000) }); up = true; break; } catch (e) { await new Promise(r => setTimeout(r, 150)); } }
  if (!up) { srv.kill(); files.close(); await gh.close(); throw new Error('TREE did not start in 45 s'); }
  const login = async (name, passcode) => (await fetch(api + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:' + web }, body: JSON.stringify({ name, passcode }), signal: AbortSignal.timeout(90000) })).json();
  // a request to the server as someone signed in. It and login stop after 90 seconds, so a stalled request fails the
  // test instead of holding the file open
  const as = async (token, p, body) => { const r = await fetch(api + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:' + web, Authorization: 'Bearer ' + token }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(90000) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  // waits until the records, the calendar and the staff records are all loaded, for a test whose first check needs them
  const ready = async () => { for (const t0 = Date.now(); Date.now() - t0 < 60000;) { try { if ((await fetch(api + '/ready', { signal: AbortSignal.timeout(5000) })).status === 200) return; } catch (e) {} await new Promise(r => setTimeout(r, 150)); } throw new Error('TREE did not finish loading in 60 s'); };
  return { dir, gh, api, web, ready, page: `http://localhost:${web}/tree.html?server=${api}`, login, as, stop: async () => { srv.kill(); files.close(); await gh.close(); } };
}

// a browser page signed in as someone, or null when Playwright is not installed here
// TREE_BROWSER=webkit runs the browser tests in Safari's engine, and firefox in Firefox's (December 23, 2026)
async function browser() { try { const pw = require('playwright'); return pw[['webkit', 'firefox'].includes(process.env.TREE_BROWSER) ? process.env.TREE_BROWSER : 'chromium']; } catch (e) { return null; } }
async function signedIn(fx, b, name, passcode, width, viewAs) {
  const j = await fx.login(name, passcode);
  const ctx = await b.newContext({ viewport: { width: width || 360, height: 800 } }); const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  // TREE's own weekly work waits for school hours to pass. The tests run at any hour, so a signed-in test page tells the
  // time for that one rule as a Saturday at noon in Santa Rosa, unless the test sets its own (s99-background.test.js).
  await p.addInitScript(() => { if (!window.TREE_HOURS_CLOCK) window.TREE_HOURS_CLOCK = () => Date.parse('2026-12-19T20:00:00Z'); });
  await p.addInitScript(([t, n, d, va]) => { localStorage.setItem('fp-token', t); localStorage.setItem('fp-name', n); localStorage.setItem('fp-director', d ? '1' : ''); if (va) sessionStorage.setItem('tree.viewas', JSON.stringify(va)); }, [j.token, j.name, j.director, viewAs || null]);
  await p.goto(fx.page); await p.waitForFunction(() => typeof goView === 'function' && window.FP_NAME && window.FP_NAME(), null, { timeout: 15000 }); await p.waitForTimeout(1500);
  return { p, errors, close: () => ctx.close() };
}
module.exports = { start, browser, signedIn, records };

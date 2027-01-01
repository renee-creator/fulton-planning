// TREE server (grew out of Fulton Planning Studio)
// Runs on Render. Signs educators in with personal passcodes, keeps every curriculum plan,
// thread and program setting as a file in a private GitHub repository, and passes Claude
// requests (drafting, strengthening, transcribing plans) to Anthropic. Every failure returns a clear message.
//
// Render settings (Environment)
//   TEACHER_PASSCODES   Name=passcode pairs separated by commas, like  FirstName=a long passcode,OtherName=another long passcode
//   GITHUB_TOKEN        fine-grained token with Contents read and write on the records repository only
//   RECORDS_REPO        owner/name of the private records repository (default renee-creator/fulton-planning-records)
//   DIRECTOR_NAMES      names from TEACHER_PASSCODES who may change Program settings and delete plans, as a list of first names
//   ANTHROPIC_API_KEY   the same key TREE uses
//   ALLOWED_ORIGINS     extra websites allowed to use this server, separated by commas (optional)
//   KAYMBU_INBOX_KEY    a long secret shared with the Kaymbu Apps Script, which turns on the Kaymbu inbox (optional)
//   BACKUP_KEY          a long secret for the nightly backup script only. Until it is set the backup uses KAYMBU_INBOX_KEY
//
// Open this service's address in a browser to see a status page.

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const MAX_BODY_BYTES = 30 * 1024 * 1024;
const INBOUND_MAX_BYTES = 20 * 1024 * 1024;   // an email from the mailbox script, read before its key can be checked
const LOGIN_MAX_BYTES = 64 * 1024;            // a sign-in is a name and a few numbers
const SMALL_MAX_BYTES = 256 * 1024;           // a Family page or public form, or a staff request without a good sign-in
const FAMILY_PHOTO_MAX_BYTES = 9 * 1024 * 1024; // one photo for the All About Me book, up to 6 MB before it is encoded
const FLUSH_DELAY_MS = Number(process.env.FLUSH_DELAY_MS) || 15000;   // typing is gathered into one GitHub save
const UPSTREAM_TIMEOUT_MS = 300000;
const READS_PER_HOUR = Number(process.env.READS_PER_HOUR) || 800;      // whole-school scans send one request per plan
const CAREFUL_PER_HOUR = Number(process.env.CAREFUL_PER_HOUR) || 400;
const READS_AT_ONCE = 6;
const RECORDS_REPO = (process.env.RECORDS_REPO || 'renee-creator/fulton-planning-records').trim();
const GITHUB_API = (process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
const ANTHROPIC_BASE = new URL(process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com');
const KINDS = ['plans', 'threads', 'scans', 'settings', 'projects', 'notices', 'drafts', 'children', 'conferences', 'slides', 'inquiries', 'newsletters', 'bins', 'menus', 'grant', 'stories', 'posts', 'participation', 'reports', 'lens', 'clips', 'screenings', 'kaymbu', 'books'];
// a clip record, clips/<id>.json, is written by the server alone as a video clip arrives and is read. The educator it is for and the director receive it.
const OWN_KINDS = ['drafts', 'clips', 'screenings'];
/* an ASQ-3 or ASQ:SE-2 screening, screenings/<id>.json, is for the director and the educators of the child's class, and
   whoever started it. Every result is kept, so only the director removes one. */
const edRoom = name => { const a = accountFor(name); if (a && a.room) return a.room; const ed = store.recs.settings.get('educators'); const r = ed && !ed.deleted && ed.doc && (ed.doc.names || []).find(x => x && nameKey(x.name) === nameKey(name)); return (r && r.room) || ''; };
const kidRoom = id => { const r = store.recs.children.get(String(id || '')); return (r && !r.deleted && r.doc && r.doc.classroom) || ''; };
const screenSeen = (doc, name) => !!doc && (nameKey(doc.createdBy) === nameKey(name) || (!!kidRoom(doc.child) && nameKey(kidRoom(doc.child)) === nameKey(edRoom(name))));
// a record's path, kind/id.json, for any kind
const KIND_RE = new RegExp('^(' + KINDS.join('|') + ')\\/([^/]+)\\.json$');
// records only the director sees and changes. The monthly family newsletter is made in the director's view. The weekly
// reading report is the director's, and each class team reads its own class's through /api/reports/mine.
// kaymbu/ holds where TREE's reading of Kaymbu has reached and the Moments its screener set aside, for the director
const DIRECTOR_KINDS = ['newsletters', 'grant', 'posts', 'reports', 'kaymbu'];
// a project's wall is the director's. Educators receive the project without it, and their saves keep it as it is.
// a child's enrollment health and contact details and the signed agreement are for the director and the office, so
// an educator receives the child without them. The parts a family writes on the Family page are kept through any
// whole-record save of the child, so a stale copy on a phone can never erase them.
const OFFICE_CHILD_FIELDS = ['enrollForm', 'familyAgreement', 'familyAgreementHistory'];
const FAMILY_CHILD_FIELDS = [...OFFICE_CHILD_FIELDS, 'familyQuestionnaire', 'familyStrengths', 'aboutMe', 'familyChecks', 'handbookAck', 'visit', 'onboarding'];
const forViewer = (kind, doc, director, office) => {
  if (!doc) return doc;
  if (kind === 'projects' && !director && doc.wall !== undefined) return Object.fromEntries(Object.entries(doc).filter(([k]) => k !== 'wall'));
  if (kind === 'children' && !director && !office && OFFICE_CHILD_FIELDS.some(k => doc[k] !== undefined)) return Object.fromEntries(Object.entries(doc).filter(([k]) => !OFFICE_CHILD_FIELDS.includes(k)));
  return doc;
};
// the settings records kept from everyone but the director, in what each page receives and in the changes sent after
// the three pantry records belong to Kitchen TREE (pantry.js) and reach a page only through /api/pantry/
const DIRECTOR_SETTINGS = ['display', 'keeping', 'saves', 'readable', 'staffnotes', 'watch', 'backuppics', 'lulu', 'pantry', 'pantrylist', 'pantrytasks', 'learned', 'mailfails'];
// Moments of the month, settings/motm-YYYY-MM, hold each month's picks and photo checks, which any educator may change (December 20, 2026)
// Moments of the month and Wall sections keep the team's choices in settings, so any educator may save them
const MOTM_ID = /^(motm-\d{4}-\d{2}|wallsec-[a-z0-9-]{1,40})$/;
const directorSetting = (kind, id) => kind === 'settings' && DIRECTOR_SETTINGS.includes(id);
const DIRECTOR_FIELDS = ['feedback', 'feedbackBy', 'feedbackAt', 'reviewedAt', 'reviewedBy', 'byDirector'];
// every box on the Individual and Classroom plans has writing before a plan is sent to the director, except Final remarks
const SEND_NEED = { individual: ['area', 'dates', 'observation', 'intent', 'materials', 'questions'], classroom: ['observation', 'intentions', 'meeting', 'interests', 'indoor', 'outdoor', 'brainstorm'] };
// an educator sends a plan only once its boxes are written. Once sent or reviewed it stays so, and only the director
// marks it reviewed or sends it back to draft. The older Small Group plan keeps its own status row, never reviewed by an educator.
function planStatusFor(cur, next) {
  const was = cur && !cur.deleted && cur.doc ? cur.doc.status || 'draft' : 'draft', want = next.status || 'draft';
  const need = SEND_NEED[next.type];
  if (!need) return want === 'reviewed' && was !== 'reviewed' ? was : want;
  if (was === 'ready' || was === 'reviewed') return was;
  if (want === 'ready' && need.every(k => String((next.fields || {})[k] || '').trim())) return 'ready';
  return 'draft';
}
// a plan the director writes is marked as hers and needs no review. It is ready once every box has writing, the same
// rule as an educator's, and she can take it back to draft.
function directorPlanStatus(next) {
  const need = SEND_NEED[next.type]; let want = next.status || 'draft'; if (want === 'reviewed') want = 'ready';
  if (want === 'ready' && need && !need.every(k => String((next.fields || {})[k] || '').trim())) return 'draft';
  return want;
}
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,150}$/i;
// a phone's client id for one save of a draft, so a save sent twice is kept once. The last few thousand are remembered.
const CID_RE = /^[a-z0-9][a-z0-9._:-]{0,120}$/i;
const writeCids = new Map(), originalsComing = new Map();
function cidSeen(k) { writeCids.set(k, Date.now()); if (writeCids.size > 5000) writeCids.delete(writeCids.keys().next().value); }

/* ---------- helpers ---------- */
// every line the server logs is also read by the program watch, which counts the ones that tell of trouble
let watchLog = null;
const log = (...a) => { console.log(new Date().toISOString(), ...a); if (watchLog) try { watchLog(a); } catch (e) {} };
function cleanKey(raw) { return String(raw || '').replace(/[\s"'​-‍﻿]/g, ''); }
function githubToken() { return cleanKey(process.env.GITHUB_TOKEN); }
function anthropicKey() {
  const env = process.env;
  if (cleanKey(env.ANTHROPIC_API_KEY).startsWith('sk-ant-')) return cleanKey(env.ANTHROPIC_API_KEY);
  for (const n of Object.keys(env)) if (cleanKey(env[n]).startsWith('sk-ant-')) return cleanKey(env[n]);
  return '';
}

/* ---------- teacher passcodes and sessions ---------- */
function normCode(s) { return String(s == null ? '' : s).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(); }
function sha(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest(); }
const PASS_RAW = String(process.env.TEACHER_PASSCODES || process.env.SCHOOL_PASSCODES || '');
const TEACHERS = PASS_RAW.split(',').map(e => e.trim()).filter(Boolean).map(e => {
  const cut = e.indexOf('=');
  const name = cut > 0 ? e.slice(0, cut).trim() : '';
  const code = normCode(cut > 0 ? e.slice(cut + 1) : e);
  return { name: /^[A-Za-z0-9 _.&'-]{1,40}$/.test(name) ? name : (cut > 0 ? '' : 'Staff'), code, hash: sha(code) };
}).filter(t => t.name && t.code.length >= 6 && t.name !== 'Staff');   // the shared Staff passcode is retired, so every educator signs in with their own name
// the director's and the office's names are kept in the private records, access/roles.json, or set on Render, never in this file
const DIRECTORS = String(process.env.DIRECTOR_NAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const roles = { directors: [], office: [] };
const inRole = (list, name) => list.some(n => String(n || '').trim().toLowerCase() === String(name || '').trim().toLowerCase());
function isDirector(name) { if (DIRECTORS.includes(String(name || '').toLowerCase()) || inRole(roles.directors, name)) return true; const a = accountFor(name); return !!(a && a.director); }
const SKIPPED_PASSCODES = PASS_RAW.split(',').filter(e => e.trim() && !/^staff=/i.test(e.trim()) && e.includes('=')).length - TEACHERS.length;
// sign-ins and photo links are signed with SESSION_SECRET on Render, when it is set and long enough, so renewing the GitHub
// token or changing a Render passcode never signs everyone out. Without it, the older mix is used as before.
const SESSION_SECRET = String(process.env.SESSION_SECRET || '');
const SECRET = SESSION_SECRET.length >= 24 ? sha('fulton-planning|session|' + SESSION_SECRET) : sha('fulton-planning|' + SESSION_SECRET + '|' + githubToken() + '|' + PASS_RAW);
const SESSION_DAYS = 60;

function b64u(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function sign(body) { return b64u(crypto.createHmac('sha256', SECRET).update(body).digest()); }
/* A sign-in in use is renewed quietly once fewer than 53 days remain, for the main page as for Observe TREE (December 18,
   2026). The renewed sign-in carries the same account version, so clearing a passcode, removing a sign-in or an educator
   leaving still ends it at once, as checkSession reads that version on every request. */
function renewedSession(req, name) { const h = String(req.headers.authorization || ''); let s0 = null; try { s0 = JSON.parse(Buffer.from(h.slice(7).trim().split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) {} return s0 && s0.e && s0.e - Date.now() < (SESSION_DAYS - 7) * 864e5 ? makeSession(name, s0.v != null ? s0.v : undefined) : undefined; }
function makeSession(name, v) { const body = b64u(JSON.stringify(Object.assign({ n: name, e: Date.now() + SESSION_DAYS * 864e5 }, v != null ? { v } : {}))); return body + '.' + sign(body); }
/* A photo's address carries a key for that photo alone. A signed-in page holds a twelve-hour secret and makes each
   photo's key from it and the photo's id, so an address copied out of TREE opens only that one photo, and only until
   the key runs out. Pages the server builds, the Family page and the staff room display, get each photo's key made here. */
// printing a book with Lulu, lulu.js
const lulu = require('./lulu.js').make({ SECRET, log: (...a) => log(...a) });
function photoSecret(e) { return b64u(crypto.createHmac('sha256', SECRET).update('photos|' + e).digest()); }
function makeFileKey() { const e = Date.now() + 12 * 36e5; return e.toString(36) + '.' + photoSecret(e); }
function photoMac(secret, id) { return b64u(crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(String(id), 'utf8').digest()).slice(0, 32); }
function photoKey(id) { const e = Date.now() + 12 * 36e5; return e.toString(36) + '.' + photoMac(photoSecret(e), id); }
// the community view with each of our own photos given its address, which needs no sign-in, and a stand-in's credit kept
function communityOut(who) {
  const c = staff.community(who); if (!c) return null;
  const ph = x => !x ? null : x.own ? { src: photoSrc(x.own) } : { src: x.url, credit: x.credit || '', link: x.link || '' };
  const plants = c.plants ? { plants: c.plants.plants.map(p => Object.assign({}, p, { photo: ph(p.photo) })), fieldGuides: c.plants.fieldGuides.map(f => ({ title: f.title, intro: f.intro || '', entries: f.entries.map(e => Object.assign({}, e, { photo: ph(e.photo) })) })),
    animals: who === 'family' ? (c.plants.animals || []).map(a => Object.assign({}, a, { photo: ph(a.photo), names: a.names.map(n => Object.assign({}, n, { photo: ph(n.photo) })) })) : [] } : null;
  return { places: c.places, parks: c.parks || null, plants };
}
function photoSrc(id) { return '/original/' + encodeURIComponent(id) + '?t=' + encodeURIComponent(photoKey(id)); }
function checkPhotoKey(tok, id) {
  if (!tok || tok.length > 120 || !id) return false;
  const [e36, mac] = tok.split('.'); const e = parseInt(e36, 36);
  if (!mac || !(e > Date.now()) || e > Date.now() + 13 * 36e5) return false;
  const want = photoMac(photoSecret(e), id);
  return want.length === mac.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac));
}
function readSession(req) {
  const h = String(req.headers.authorization || '');
  const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  return checkSession(tok);
}
// whether a request carries a TREE sign-in with a good signature that has not run out, without asking the sign-ins
// file, which may not be read yet in the first seconds after a start
function signedRequest(req) {
  const h = String(req.headers.authorization || ''); const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!tok || tok.length > 600) return false;
  const [body, mac] = tok.split('.'); if (!body || !mac) return false;
  const want = sign(body); if (want.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return false;
  let s; try { s = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) { return false; }
  return !!s && typeof s.n === 'string' && s.e > Date.now();
}
function checkSession(tok) {
  if (!tok || tok.length > 600) return null;
  const [body, mac] = tok.split('.');
  if (!body || !mac) return null;
  const want = sign(body);
  if (want.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return null;
  let s; try { s = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) { return null; }
  if (!s || typeof s.n !== 'string' || !(s.e > Date.now())) return null;
  // an educator removed on Render, or whose TREE sign-in was removed, had its code cleared or has left Fulton, is signed out
  if (s.v != null) { const a = accountFor(s.n); if (!a || (a.v || 0) !== s.v || !a.code || isFormerAccount(a)) return null; return { name: a.name }; }
  if (!TEACHERS.some(t => t.name === s.n)) return null;
  return { name: s.n };
}
// why a sign-in was turned down, for the log only, so a surprise sign-out can be traced to its cause
function sessionWhy(req) {
  const h = String(req.headers.authorization || ''); const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!tok) return 'no sign-in sent';
  const [body, mac] = tok.split('.'); let s = null;
  try { s = JSON.parse(Buffer.from(String(body).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) {}
  if (!s || typeof s.n !== 'string') return 'unreadable sign-in';
  const who = s.n.slice(0, 40);
  if (!mac || sign(body).length !== mac.length || !crypto.timingSafeEqual(Buffer.from(sign(body)), Buffer.from(mac))) return who + ', signature does not match (the server key changed)';
  if (!(s.e > Date.now())) return who + ', sign-in older than ' + SESSION_DAYS + ' days';
  if (s.v != null) { const a = accountFor(s.n); if (!a) return who + ', sign-in removed'; if (isFormerAccount(a)) return who + ', left Fulton ' + a.leaveOn; if (!a.code) return who + ', passcode cleared'; if ((a.v || 0) !== s.v) return who + ', passcode changed or reset since (' + s.v + ' then, ' + (a.v || 0) + ' now)'; }
  else if (!TEACHERS.some(t => t.name === s.n)) return who + ', no longer set on Render';
  return who + ', reason unknown';
}
function matchPasscode(given) {
  if (typeof given !== 'string' || !given || given.length > 200) return null;
  const h = sha(normCode(given));
  let hit = null;
  for (const t of TEACHERS) if (crypto.timingSafeEqual(h, t.hash)) hit = t;
  return hit;
}
const wrongTries = new Map(); let wrongAll = [];
// Render adds the visitor's real address as the last entry, and earlier entries can be made up by the sender
function who(req) { const parts = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); return parts[parts.length - 1] || (req.socket && req.socket.remoteAddress) || 'unknown'; }
function blocked(ip) { const now = Date.now(); const t = wrongTries.get(ip); return !!t && t.until > now && t.count >= 40; }
function noteWrong(ip) { const now = Date.now(); if (wrongTries.size > 5000) for (const [k, v] of wrongTries) if (v.until <= now) wrongTries.delete(k); const t = wrongTries.get(ip); if (!t || t.until <= now) wrongTries.set(ip, { count: 1, until: now + 600000 }); else t.count++; }

/* ---------- TREE sign-ins. Each educator signs in with their first name and a 4-digit passcode they set the first time.
   The director adds educators, can see their codes, and can clear a code so it is set again. The file lives under access/
   in the records, never in what is sent to a browser, and only the director's Settings asks for it. ---------- */
const ACCOUNTS_PATH = 'access/accounts.json', ROLES_PATH = 'access/roles.json';
function takeRoles(text) { try { const d = JSON.parse(text || '{}'); roles.directors = Array.isArray(d.directors) ? d.directors.map(String) : []; roles.office = Array.isArray(d.office) ? d.office.map(String) : []; } catch (e) { log('The roles file could not be read'); } }
const accounts = { list: [], sha: null, loaded: false, saving: Promise.resolve() };
const nameKey = n => String(n || '').normalize('NFKC').replace(/\./g, ' ').trim().replace(/\s+/g, ' ').toLowerCase();
function accountFor(name) { const k = nameKey(name); return k ? accounts.list.find(a => nameKey(a.name) === k) : null; }
async function loadAccounts() {
  const r = await gh('GET', `/repos/${RECORDS_REPO}/contents/${ACCOUNTS_PATH}?ref=${encodeURIComponent(store.branch)}`);
  if (r.status === 200) { accounts.sha = r.json.sha; try { const d = JSON.parse(Buffer.from(r.json.content || '', 'base64').toString('utf8')); if (Array.isArray(d.accounts)) accounts.list = d.accounts.filter(a => a && a.name); } catch (e) { log('The sign-ins file could not be read'); } let gave = false; for (const a of accounts.list) if (a.start) { delete a.start; gave = true; } if (gave) saveAccounts('TREE'); }
  else if (r.status !== 404) throw new Error('GitHub answered ' + r.status + ' when reading the sign-ins.');
  const rr = await gh('GET', `/repos/${RECORDS_REPO}/contents/${ROLES_PATH}?ref=${encodeURIComponent(store.branch)}`);
  if (rr.status === 200) takeRoles(Buffer.from(rr.json.content || '', 'base64').toString('utf8'));
  accounts.loaded = true;
}
function saveAccounts(by) {
  // an educator's class is kept on their sign-in. The educators list and Conference settings' Educators by class follow it.
  try { if (store.ready && onceDone('educatorList')) syncEducators(); } catch (e) { log('The educators list could not follow the sign-ins', e.message); }
  accounts.saving = accounts.saving.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const content = Buffer.from(JSON.stringify({ note: 'TREE sign-ins. Keep this file private.', accounts: accounts.list }, null, 2) + '\n', 'utf8').toString('base64');
      const r = await gh('PUT', `/repos/${RECORDS_REPO}/contents/${ACCOUNTS_PATH}`, { message: 'Update sign-ins by ' + by, content, branch: store.branch, ...(accounts.sha ? { sha: accounts.sha } : {}) });
      if (r.status === 200 || r.status === 201) { accounts.sha = r.json.content.sha; return true; }
      if (r.status === 409 || r.status === 422) { const g = await gh('GET', `/repos/${RECORDS_REPO}/contents/${ACCOUNTS_PATH}?ref=${encodeURIComponent(store.branch)}`); accounts.sha = g.status === 200 ? g.json.sha : null; continue; }
      log('Could not save the sign-ins', r.status); return false;
    }
    return false;
  }).catch(e => { log('Could not save the sign-ins', e.message); return false; });
  return accounts.saving;
}
// a name that keeps getting the code wrong is held for fifteen minutes
// a name that keeps getting the code wrong waits fifteen minutes, then twice as long after each further run of five, up to a day
const nameTries = new Map();
// a lock is kept on the sign-in itself as well, so a restart never clears it
const savedLock = n => { const a = accountFor(n); return a && a.lock && a.lock.until > Date.now() ? a.lock : null; };
function nameBlocked(n) { const t = nameTries.get(nameKey(n)); return (!!t && t.until > Date.now()) || !!savedLock(n); }
// wrong tries count against the sign-in that was matched, whatever part of the name was typed
function nameWrong(n, acct) { if (acct && acct.name) n = acct.name; const k = nameKey(n), now = Date.now(); if (!k) return; if (nameTries.size > 5000) for (const [x, v] of nameTries) if (v.until <= now && now - v.last > 864e5) nameTries.delete(x);
  const t = nameTries.get(k) || { count: 0, locks: 0, until: 0, last: 0 }; if (now - t.last > 864e5) { t.count = 0; t.locks = 0; }
  const sl = savedLock(n); if (sl && !t.locks) t.locks = sl.locks || 0;
  t.count++; t.last = now; if (t.count >= 5) { t.until = now + Math.min(15 * 60000 * Math.pow(2, t.locks), 864e5); t.locks++; t.count = 0;
    const a = accountFor(n); if (a) { a.lock = { until: t.until, locks: t.locks }; saveAccounts('TREE, a sign-in locked after wrong passcodes'); } }
  nameTries.set(k, t); }
function clearLock(a) { if (!a) return; nameTries.delete(nameKey(a.name)); if (a.lock) { delete a.lock; saveAccounts('TREE, a sign-in unlocked'); } }
function waitWords(n) { const sl = savedLock(n), t0 = nameTries.get(nameKey(n)); const t = t0 && t0.until > Date.now() ? t0 : sl; const m = t ? Math.ceil((t.until - Date.now()) / 60000) : 15; return m >= 90 ? Math.round(m / 60) + ' hours' : m + ' minute' + (m === 1 ? '' : 's'); }
// a new sign-in, or one whose code was cleared, chooses its own four numbers at its first sign-in, with no start code
const sameText = (a, b) => { a = String(a || ''); b = String(b || ''); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); };
const cleanName = n => String(n || '').normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 30);
const okName = n => /^[A-Za-z][A-Za-z .'-]{0,29}$/.test(n);
// the names offered on plans leave out an educator who has left Fulton
function teacherNames() { return [...new Set([...TEACHERS.map(x => x.name), ...accounts.list.filter(a => !isFormerAccount(a)).map(a => a.name)])]; }
/* An educator leaving Fulton keeps their account with their last day, leaveOn. Sign-in ends at the end of that day, in
   California. From the day after they are a former educator. They cannot sign in, hear no reminders, leave the check-in
   schedule, the small group leads and the names offered on plans, and their private records wait in Former educators for
   the director. What they wrote in observations, plans and documentation keeps their name as written. */
const laDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const isFormerAccount = a => !!(a && /^\d{4}-\d{2}-\d{2}$/.test(a.leaveOn || '') && a.leaveOn < laDay());
function isFormerEducator(name) { return isFormerAccount(accountFor(name)); }
// someone with records, any file under staff/ for them or any observation, plan or documentation they wrote, leaves
// Fulton rather than being removed. Remove is kept for a sign-in added by mistake.
function wroteAnything(name) {
  const k = nameKey(name); if (!k) return false;
  const named = v => String(v || '').split(/,|&|\band\b|\//i).some(x => nameKey(x) === k);
  for (const [kind, f] of [['notices', 'by'], ['plans', 'educator'], ['slides', 'by'], ['stories', 'by']]) for (const r of store.recs[kind].values()) if (r && !r.deleted && r.doc && named(r.doc[f])) return true;
  return false;
}
const hasRecords = name => wroteAnything(name) || (typeof staff !== 'undefined' && staff.hasFiles(name));
// a kitchen sign-in reaches the Kitchen page, Today and the calendar, and nothing about children or money
// the office, named in access/roles.json in the records, works with the director on families, enrollment and participation
const OFFICE_NAMES = String(process.env.OFFICE_NAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const isOffice = name => { if (isDirector(name)) return true; if (OFFICE_NAMES.includes(String(name || '').toLowerCase()) || inRole(roles.office, name)) return true; const a = accountFor(name); return !!(a && a.office); };
// what only the director and the office see, the families' participation
const OFFICE_KINDS = ['participation'];
const isKitchen = name => { if (isDirector(name)) return false; const a = accountFor(name); return !!(a && a.kitchen); };
const kitchenSees = (kind, id) => kind === 'menus' || (kind === 'settings' && id === 'staples');
function accountView(a) { return { name: a.name, room: a.room || '', director: !!a.director, kitchen: !!a.kitchen, newHire: !!a.newHire, code: a.code || '', start: '', setAt: a.setAt || 0, addedBy: a.addedBy || '', lastAt: a.lastAt || 0,
  leaveOn: a.leaveOn || '', former: isFormerAccount(a), records: hasRecords(a.name),
  // who is not set up yet. Never signed in is a sign-in still on its start code that never chose a passcode, and
  // reminders are off when no phone takes them now, since a phone that stops taking them is dropped
  never: !a.code && !a.setAt && !a.lastAt, phones: (a.push || []).length }; }

/* ---------- GitHub storage ---------- */
/* Every change to the records goes through one queue, one at a time. GitHub makes each change a commit on the same
   branch, and two commits made in the same moment refuse each other, so a dozen saves that arrived together used to
   fail together. Reading is never queued. GitHub asks for a pause of about a second between changes, and while the
   server is stopping for an update the pause is shorter, so what is waiting is written before it stops. */
let ghWrites = Promise.resolve(), ghWroteAt = 0, ghWaiting = 0, ghHurry = false;
const WRITE_GAP_MS = /^\d+$/.test(process.env.WRITE_GAP_MS || '') ? Number(process.env.WRITE_GAP_MS) : 1000;
function gh(method, path, body) {
  if (method === 'GET' || path === '/graphql') return ghNow(method, path, body);
  ghWaiting++;
  const job = ghWrites.then(async () => {
    const gap = ghHurry ? Math.min(WRITE_GAP_MS, 150) : WRITE_GAP_MS;
    const wait = ghWroteAt + gap - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
    try { return await ghNow(method, path, body); } finally { ghWroteAt = Date.now(); ghWaiting--; }
  });
  ghWrites = job.catch(() => {});
  return job;
}
function ghNow(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(GITHUB_API + path);
    const data = body ? JSON.stringify(body) : null;
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request({ method, hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, headers: {
      'Authorization': 'Bearer ' + githubToken(), 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fulton-planning', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) {} resolve({ status: res.statusCode, json, text, headers: res.headers }); });
      res.on('error', reject);
    });
    req.setTimeout(60000, () => req.destroy(new Error('GitHub did not answer in time')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}
/* When GitHub's hourly allowance for ordinary requests is spent, records are read through GitHub's GraphQL door instead,
   which has its own allowance and reads a hundred files in one request. A restart then costs a handful of requests. */
async function gql(query) { const r = await gh('POST', '/graphql', { query }); if (r.status !== 200 || !r.json || r.json.errors) throw new Error('GitHub GraphQL answered ' + r.status + (r.json && r.json.errors ? ' ' + JSON.stringify(r.json.errors).slice(0, 200) : '')); return r.json.data; }
const gqlRepo = () => { const [o, n] = RECORDS_REPO.split('/'); return `repository(owner:${JSON.stringify(o)},name:${JSON.stringify(n)})`; };
// GitHub gives up on a GraphQL request it cannot answer in about ten seconds, with a 502 or 504, or with a 200 that carries
// a timeout, a node limit or "something went wrong". A request with no answer in a minute counts the same
const gqlGone = e => /answered (502|504)|timeout|timed out|did not answer in time|NODE_LIMIT|went wrong/i.test(String(e && e.message));
// every file the loader needs, listed folder by folder, in the same shape the tree listing gives. All the folders are asked
// for in one request. When GitHub gives up on that, each folder is asked for on its own, the large photo folders last, so
// a start still lists the records as they grow
async function gqlFiles(branch) {
  const dirs = [...KINDS, 'originals', 'photos', 'drdp', 'access'];
  const ask = list => gql(`query{${gqlRepo()}{${list.map((k, i) => `d${i}:object(expression:${JSON.stringify(branch + ':' + k)}){...on Tree{entries{name oid type}}}`).join(' ')}}}`);
  const files = [];
  const take = (k, t) => { for (const e of ((t || {}).entries || [])) if (e.type === 'blob') files.push({ type: 'blob', path: k + '/' + e.name, sha: e.oid }); };
  try { const d = await ask(dirs); const repo = d.repository || {}; dirs.forEach((k, i) => take(k, repo['d' + i])); return files; }
  catch (e) { if (!gqlGone(e)) throw e; log('GitHub could not list the records in one go, listing each folder on its own'); }
  const big = ['originals', 'photos'];
  for (const k of [...dirs.filter(k => !big.includes(k)), ...big]) {
    let d;
    try { d = await (k === 'photos' ? askNames(branch, k) : ask([k])); }
    catch (e) { if (!gqlGone(e)) throw e; await new Promise(r => setTimeout(r, 2000));
      try { d = await (k === 'photos' ? askNames(branch, k) : ask([k])); }
      catch (e2) {
        /* a photo folder too large for GitHub to list in time no longer stops a start. The records are read without it,
           and it is listed once the server is running (November 15, 2026) */
        if (big.includes(k) && gqlGone(e2)) { log('GitHub could not list', k, 'in time, so the server starts without it and lists it once running'); store.unlisted = [...new Set([...(store.unlisted || []), k])]; continue; }
        throw new Error(e2.message + ' when listing ' + k); } }
    take(k, (d.repository || {}).d0);
  }
  return files;
}
// a large photo folder asked for by its file names alone, which GitHub answers faster than names with their ids
const askNames = (branch, k) => gql(`query{${gqlRepo()}{d0:object(expression:${JSON.stringify(branch + ':' + k)}){...on Tree{entries{name type}}}}}`);
/* a photo folder the start could not list, listed while the server runs. The folder's own id comes through GraphQL, and
   its file names through one ordinary request when the hourly allowance has room, or through GraphQL again. Tried every
   five minutes until it comes through. Until then a photo whose place is not known yet is looked up the usual way. */
let unlistedBusy = false;
async function listUnlisted() {
  if (unlistedBusy || !(store.unlisted || []).length) return; unlistedBusy = true;
  try {
    for (const k of store.unlisted.slice()) {
      let names = null;
      try { const d = await gql(`query{${gqlRepo()}{d:object(expression:${JSON.stringify(store.branch + ':' + k)}){oid}}}`); const oid = ((d.repository || {}).d || {}).oid;
        if (oid) { const r = await gh('GET', `/repos/${RECORDS_REPO}/git/trees/${oid}`); if (r.status === 200 && r.json && Array.isArray(r.json.tree)) names = r.json.tree.filter(f => f.type === 'blob').map(f => ({ name: f.path, sha: f.sha, size: f.size })); } } catch (e) {}
      if (!names) { try { const d = await askNames(store.branch, k); names = (((d.repository || {}).d0 || {}).entries || []).filter(e => e.type === 'blob').map(e => ({ name: e.name })); } catch (e) {} }
      if (!names) continue;
      for (const f of names) { const path = k + '/' + f.name;
        if (k === 'photos') photosDrive.seen(path);
        else if (k === 'originals' && !store.originals.has(f.name)) store.originals.set(f.name, { path, sha: f.sha || '', size: f.size || 0 }); }
      store.unlisted = store.unlisted.filter(x => x !== k); log('Listed', k, 'once running,', names.length, 'files');
    }
  } finally { unlistedBusy = false; if ((store.unlisted || []).length) setTimeout(() => listUnlisted(), 5 * 60e3).unref(); }
}
// every file under a folder, its folders included to four levels, for the educator records when the allowance is spent
async function gqlDeep(branch, dirs) {
  const files = [];
  for (const k of dirs) await gqlDeepOne(branch, k, files, 4);
  return files;
}
// one folder to the given depth in one query. When GitHub cannot answer a large nested query in time (502 or 504), the
// folder is listed one level and each of its subfolders is read on its own, so a folder that has grown still lists.
async function gqlDeepOne(branch, dir, files, depth) {
  const lvl = n => n ? `entries{name oid type object{...on Tree{${lvl(n - 1)}}}}` : 'entries{name oid type}';
  const ask = n => gql(`query{${gqlRepo()}{d:object(expression:${JSON.stringify(branch + ':' + dir)}){...on Tree{${lvl(n)}}}}}`);
  const walk = (base, t) => { for (const e of (t && t.entries) || []) { const pth = base + '/' + e.name; if (e.type === 'blob') files.push({ type: 'blob', path: pth, sha: e.oid }); else if (e.type === 'tree') walk(pth, e.object); } };
  try { const d = await ask(depth); walk(dir, (d.repository || {}).d); return; }
  catch (e) { if (!gqlGone(e) || depth < 1) throw e; log('GitHub could not list', dir, 'in one go, reading its folders one by one'); }
  const d = await ask(0); const subs = [];
  for (const e of (((d.repository || {}).d || {}).entries) || []) { const pth = dir + '/' + e.name; if (e.type === 'blob') files.push({ type: 'blob', path: pth, sha: e.oid }); else if (e.type === 'tree') subs.push(pth); }
  for (const s of subs) await gqlDeepOne(branch, s, files, depth - 1);
}
// the text of many files at once, by their ids, ninety to a request. When GitHub gives up on a request, the same files are
// asked for again in halves, down to a few at a time, so a batch of large files still comes through
async function gqlTexts(shas) {
  const out = new Map();
  const one = async part => {
    try {
      const d = await gql(`query{${gqlRepo()}{${part.map((s, j) => `b${j}:object(oid:${JSON.stringify(s)}){...on Blob{text isTruncated}}`).join(' ')}}}`);
      part.forEach((s, j) => { const b = (d.repository || {})['b' + j]; if (b && typeof b.text === 'string' && !b.isTruncated) out.set(s, b.text); });
    } catch (e) {
      if (!gqlGone(e) || part.length <= 5) throw e;
      const half = Math.ceil(part.length / 2); await one(part.slice(0, half)); await one(part.slice(half));
    }
  };
  for (let i = 0; i < shas.length; i += 90) await one(shas.slice(i, i + 90));
  return out;
}
const restSpent = r => r && (r.status === 403 || r.status === 429);
// the records' texts through GraphQL, and any file GraphQL gives back empty or cut short is read from the raw file
// address instead, six at a time. A file that still cannot be read is listed in the answer's missing array.
async function recordTexts(jobs) {
  const texts = await gqlTexts(jobs.map(j => j.sha));
  const left = jobs.filter(j => texts.get(j.sha) == null), missing = [];
  if (left.length) log('GraphQL could not give', left.length, 'record' + (left.length === 1 ? '' : 's') + ' in full, reading them from the raw file address');
  const readOne = async j => { try { const r = await rawText(j.path, store.branch); if (r.status === 200) texts.set(j.sha, r.text); else missing.push(j.path); } catch (e) { missing.push(j.path); } };
  for (let i = 0; i < left.length; i += 6) await Promise.all(left.slice(i, i + 6).map(readOne));
  return { texts, missing };
}
// records that could not be read at this start are logged, and the one-time steps wait for a start that reads everything,
// so a step never runs against half the records
function noteMissing(missing) {
  if (!missing.length) return;
  store.partial = true;
  log('Could not read', missing.length, 'record' + (missing.length === 1 ? '' : 's') + ' at this start, so the one-time steps wait for the next start.', missing.slice(0, 20).join(', ') + (missing.length > 20 ? ', ...' : ''));
}
// a file's text from GitHub's raw file address, which has an allowance of its own, for a file too large for GraphQL to
// give while the hourly allowance is spent, so a start never waits on the hour
const GITHUB_RAW = (process.env.GITHUB_RAW || 'https://raw.githubusercontent.com').replace(/\/+$/, '');
function rawText(filePath, branch) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${GITHUB_RAW}/${RECORDS_REPO}/${encodeURIComponent(branch || 'main')}/${String(filePath).split('/').map(encodeURIComponent).join('/')}`);
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request({ method: 'GET', hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, headers: { 'Authorization': 'Bearer ' + githubToken(), 'User-Agent': 'fulton-planning' } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(60000, () => req.destroy(new Error('GitHub did not answer in time')));
    req.on('error', reject);
    req.end();
  });
}
// a photo read from GitHub as raw bytes, which takes a quarter of the memory of reading it as text. At most four are read
// at once, and a photo asked for by several cards at the same moment is read only once.
function ghRaw(path) {
  return new Promise((resolve, reject) => {
    const url = new URL(GITHUB_API + path);
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request({ method: 'GET', hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, headers: {
      'Authorization': 'Bearer ' + githubToken(), 'Accept': 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'fulton-planning' } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { let buf = Buffer.concat(chunks);
        // should GitHub ever answer with the usual wrapped form, the photo is unwrapped from it
        if (buf[0] === 0x7b) { try { const j = JSON.parse(buf.toString('utf8')); if (j && j.content) buf = Buffer.from(j.content, 'base64'); } catch (e) {} }
        resolve({ status: res.statusCode, buf }); });
      res.on('error', reject);
    });
    req.setTimeout(60000, () => req.destroy(new Error('GitHub did not answer in time')));
    req.on('error', reject);
    req.end();
  });
}
const photoReads = new Map(); let photoRunning = 0; const photoQueue = [];
function readPhoto(sha) {
  if (photoReads.has(sha)) return photoReads.get(sha);
  const job = new Promise((resolve, reject) => {
    const go = () => { photoRunning++; ghRaw(`/repos/${RECORDS_REPO}/git/blobs/${sha}`).then(resolve, reject).finally(() => { photoRunning--; photoReads.delete(sha); const next = photoQueue.shift(); if (next) next(); }); };
    if (photoRunning < 4) go(); else photoQueue.push(go);
  });
  photoReads.set(sha, job);
  return job;
}
// the calendar keeps its own part of the records, under calendar/
const calendar = require('./calendar.js')({ fileSha: p => currentSha(p), gh, log, repo: RECORDS_REPO, gqlTexts: shas => gqlTexts(shas), gqlList: branch => gqlDeep(branch, ['calendar']), gqlBranch: async () => { const d = await gql(`query{${gqlRepo()}{defaultBranchRef{name}}}`); return ((d.repository || {}).defaultBranchRef || {}).name || 'main'; }, token: githubToken, oneLists: () => oneLists(), extraEvents: conferenceEvents, extraRev: () => rev + '.' + (typeof staff !== 'undefined' ? staff.rev() : 0) });
// each family conference with a day, as an entry on the calendar. Only the child's first name is shown.
function conferenceEvents(from, to, me) {
  const events = []; const plus = (t, m) => { const [h, mm] = t.split(':').map(Number); const v = h * 60 + mm + m; return String(Math.floor(v / 60) % 24).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0'); };
  // a calendar entry's id never carries a child's record id, which holds their full name and birthday
  const hid = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
  // the kitchen sees birthdays and meals, never family conferences
  if (!(me && isKitchen(me.name))) for (const [id, r] of store.recs.conferences) {
    const c = r.doc; if (r.deleted || !c || !c.confDate || c.confDate < from || c.confDate > to) continue;
    const k = store.recs.children.get(c.childId); const first = k && !k.deleted && k.doc.first ? k.doc.first : 'A child', room = k && !k.deleted && k.doc.classroom ? String(k.doc.classroom) : '';
    // a child who has left keeps their past conferences, and nothing after their last day shows as coming up
    if (k && !k.deleted && k.doc.status === 'withdrawn' && c.confDate > (k.doc.leftOn || String(k.doc.withdrawnAt || '').slice(0, 10) || '0000')) continue;
    const t = /^\d{2}:\d{2}$/.test(c.confTime || '') ? c.confTime : '';
    // a conference reads only Conference, the child's name and class, such as Conference, Wren, North
    events.push(Object.assign({ id: 'tconf.' + hid(id), cal: 'tconf', conf: true, title: 'Conference, ' + first + (room ? ', ' + room : ''), desc: '' }, t ? { allDay: false, start: c.confDate + 'T' + t, end: c.confDate + 'T' + plus(t, 20) } : { allDay: true, start: c.confDate, end: c.confDate }));
  }
  // a walk or a garden day families are invited to, from the participation sign-ups, shows on the calendar for staff
  for (const [id, r] of store.recs.participation) {
    // a gathering shows for staff from the day it is planned, before families are invited
    const it = r.doc; if (r.deleted || !it || it.kind !== 'item' || !it.onCalendar || (it.open === false && !it.gathering) || !/^\d{4}-\d{2}-\d{2}$/.test(it.date || '') || it.date < from || it.date > to) continue;
    // a gathering not yet released shows only to the director and the office
    if ((it.gathering || it.gatheringId) && !gthReleased(it) && !gthSees(me && me.name)) continue;
    const t = /^\d{2}:\d{2}$/.test(it.start || '') ? it.start : '';
    events.push(Object.assign({ id: 'tfam.' + hid(id), cal: 'tfam', title: (it.gathering && it.open === false ? 'Gathering, not yet open to families, ' : 'Families invited, ') + String(it.title || 'a walk').slice(0, 80) + (it.classroom ? ', ' + it.classroom : ''), desc: '' }, t ? { allDay: false, start: it.date + 'T' + t, end: it.date + 'T' + (/^\d{2}:\d{2}$/.test(it.end || '') ? it.end : plus(t, 60)) } : { allDay: true, start: it.date, end: it.date }));
  }
  // every child at Fulton has a birthday on the calendar each year, from the birthday on the roster
  const y0 = +from.slice(0, 4), y1 = +to.slice(0, 4);
  for (const [id, r] of store.recs.children) {
    const k = r.doc; if (r.deleted || !k || !k.first || k.status === 'withdrawn' || !/^\d{4}-\d{2}-\d{2}$/.test(String(k.dob || '').slice(0, 10))) continue;
    const dob = String(k.dob).slice(0, 10), by = +dob.slice(0, 4), md = dob.slice(5);
    for (let y = y0; y <= y1; y++) {
      if (y <= by) continue;
      const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
      const day = y + '-' + (md === '02-29' && !leap ? '02-28' : md);
      if (day < from || day > to) continue;
      events.push({ id: 'tbday.' + hid(id) + '.' + y, cal: 'tbday', title: `${k.first}'s birthday`, desc: `${k.first} turns ${y - by}${k.classroom ? ', ' + k.classroom + ' class' : ''}`, allDay: true, start: day, end: day });
    }
  }
  // staff birthdays, kept by the director in Settings with the month and day only, so no age is shown
  const sb = store.recs.settings.get('staffbirthdays'), MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  for (const p of (sb && !sb.deleted && sb.doc && Array.isArray(sb.doc.people) ? sb.doc.people : [])) {
    const name = String((p && p.name) || '').trim(), md = String((p && p.date) || '');
    const mm = +md.slice(0, 2), dd = +md.slice(3);
    if (!name || !/^\d{2}-\d{2}$/.test(md) || mm < 1 || mm > 12 || dd < 1 || dd > MONTH_DAYS[mm - 1]) continue;
    for (let y = y0; y <= y1; y++) {
      const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
      const day = y + '-' + (md === '02-29' && !leap ? '02-28' : md);
      if (day < from || day > to) continue;
      events.push({ id: 'tbday.staff.' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.' + y, cal: 'tbday', title: `${name}'s birthday`, desc: 'Staff birthday', allDay: true, start: day, end: day });
    }
  }
  // the month's snack and lunch, from the menus the director adds in TREE
  for (const [, r] of store.recs.menus) {
    const m = r.doc; if (r.deleted || !m || !m.days) continue;
    for (const [day, d] of Object.entries(m.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to || !d || d.closed) continue;
      // a morning snack, lunch, and an afternoon snack after lunch, each at the time kept with the month's menu.
      // Monday has the morning snack only. A meal without a time shows across the day.
      const am = String(d.am || '').trim(), pm = new Date(day + 'T12:00:00Z').getUTCDay() === 1 ? '' : String(d.pm || '').trim(), lunch = String(d.lunch || '').trim();
      const times = m.times || {}, note = m.notes || {};
      const meal = (key, title, desc) => { const t = /^\d{2}:\d{2}$/.test(times[key] || '') ? times[key] : ''; events.push(Object.assign({ id: 'tmenu.' + day + '.' + key, cal: 'tmenu', title, desc: desc || '' }, t ? { allDay: false, start: day + 'T' + t, end: day + 'T' + plus(t, 30) } : { allDay: true, start: day, end: day })); };
      if (am) meal('am', 'Morning snack, ' + am, note.snack);
      if (lunch) meal('lunch', 'Lunch, ' + lunch, note.lunch);
      if (pm) meal('pm', 'Afternoon snack, ' + pm, note.snack);
    }
  }
  // check-in Mondays with each educator's own time, and PD days set in TREE, from staff.js. Each educator sees their own.
  if (me && typeof staff !== 'undefined') for (const e of staff.calendarExtra(from, to, me)) events.push(e);
  return { events, status: { tconf: { connected: true, ok: true }, tbday: { connected: true, ok: true }, tmenu: { connected: true, ok: true }, tgrow: { connected: true, ok: true }, tfam: { connected: true, ok: true }, tgarden: { connected: true, ok: true } } };
}
const store = { ready: false, partial: false, error: '', branch: 'main', recs: { plans: new Map(), threads: new Map(), scans: new Map(), settings: new Map(), projects: new Map(), notices: new Map(), drafts: new Map(), children: new Map(), conferences: new Map(), slides: new Map(), stories: new Map(), inquiries: new Map(), newsletters: new Map(), bins: new Map(), menus: new Map(), grant: new Map(), posts: new Map(), participation: new Map(), reports: new Map(), lens: new Map(), clips: new Map(), screenings: new Map(), kaymbu: new Map(), books: new Map() }, originals: new Map(), loadedAt: 0, saveError: '' };
// Moments shared from Kaymbu by email arrive here through the school's Google Workspace mailbox
// photos kept in the school's Google Drive, through the TREE mailbox's Apps Script, when DRIVE_PHOTOS_URL is set on Render
const photosDrive = require('./photos-drive.js')({ store, log, gh, repo: RECORDS_REPO, readPhoto: sha => readPhoto(sha), cacheFile: (id, b) => cacheFile(id, b) });
const readable = require('./readable.js')({ drive: photosDrive, store, log, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id) });
// the weeks the school is closed, read from the calendar and the menus each hour, so nothing asks for a closed week's work
const closedWeeks = require('./closed-weeks.js')({ calendarEvents: (f, t) => calendar.events(f, t), menus: () => [...store.recs.menus.values()].filter(r => r && !r.deleted && r.doc).map(r => r.doc),
  today: () => laDayOf(Date.now()), settingDoc: id => settingDoc(id), setSetting: (id, d) => setSetting(id, d), log });
const closedTick = () => { if (store.ready && calendar.ready) closedWeeks.refresh().catch(e => log('Closed weeks could not be read', e.message)); };
// read soon after a start and twice more while the calendar feeds finish loading, then each hour
for (const t of [90e3, 5 * 60e3, 15 * 60e3]) setTimeout(closedTick, t).unref(); setInterval(closedTick, 60 * 60e3).unref();
const reminders = require('./reminders.js')({ closed: closedWeeks, store, accounts, accountFor, isFormer: n => isFormerEducator(n), saveAccounts: n => saveAccounts(n), isDirector, isKitchen, log, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id) });
const signupSync = require('./signup-sync.js')({ oneLists: () => oneLists(), store, log, readFeed: l => readSignupFeed(l, true), noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id) });
// the older mailbox script, set as FAMILY_MAIL_URL and FAMILY_MAIL_KEY, which the program watch's own email also uses
const olderMail = { on: () => !!(process.env.FAMILY_MAIL_URL && process.env.FAMILY_MAIL_KEY), send: async (to, subject, body) => {
  const url = process.env.FAMILY_MAIL_URL, key = process.env.FAMILY_MAIL_KEY; if (!url || !key) throw new Error('Family email is not set up yet');
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, to, subject, body }), redirect: 'follow', signal: AbortSignal.timeout(45000) });
  if (!r.ok) throw new Error('The mailbox answered ' + r.status);
} };
// the single emails TREE sends by itself go through the TREE mailbox, with the older script as backup. See mail-out.js
const mailOut = require('./mail-out.js')({ drive: photosDrive, older: olderMail, settingDoc: id => settingDoc(id), setSetting: (id, doc) => setSetting(id, doc), log });
const mailCode = (to, code) => mailOut.send('Family page sign-in code', to, 'Your Fulton Community School family page code', `Your code for our family page is ${code}. It works for 15 minutes.\n\nFulton Community School`);
const familyPage = require('./family.js')({ mailText: (to, subject, body) => mailOut.send('Parent Advisory Council welcome', to, subject, body), community: () => communityOut('family'), volunteer: { forFamily: () => staff.volunteer.forFamily(), job: id => staff.volunteer.job(id), slotCard: (id, signed) => staff.volunteer.slotCard(id, signed) }, released: it => gthReleased(it), recipeOf: id => staff.recipeForFamily(id), addRecipe: (who, b) => staff.library.add(who, b, 'family'), wording: id => staff.wordingDoc(id), store, log, sign, photoSrc: id => photoSrc(id), noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id), mailCode, keepPhoto: (id, buf) => keepOriginal(id, buf, 'image/jpeg', 'All About Me photo from the Family page'), handbook: () => staff.handbook, walks: () => staff.walksForFamily(), garden: () => staff.garden.forFamily(), siteMap: () => staff.garden.siteMap(calendar.spaces(), false), pieces: () => staff.familyPiecesForFamily(), ideasOn: () => { try { return !!staff.ideabank.familyOn(); } catch (e) { return false; } } });
/* The program watch. It counts glitches, user errors, slow pages, failing jobs and a red server status, and each morning
   sends the director a plan of correction, by phone and, with WATCH_EMAIL set, by email. See watch.js. */
const watch = require('./watch.js')({
  log, statusLines: () => statusLines(),
  notify: async msg => { for (const d of accounts.list.filter(a => isDirector(a.name)).map(a => a.name)) await reminders.sendTo(d, msg); },
  mail: process.env.WATCH_EMAIL ? (subject, body) => olderMail.send(process.env.WATCH_EMAIL, subject, body) : null,
  save: doc => { const cur = store.recs.settings.get('watch'); store.recs.settings.set('watch', { doc: Object.assign({ id: 'watch' }, doc, { updatedByName: 'Program watch', savedAt: Date.now() }), sha: cur && cur.sha, path: 'settings/watch.json', local: true }); noteChange('settings', 'watch'); scheduleSave('settings', 'watch'); },
  scrub: text => watchScrub(text),
});
watchLog = a => watch.fromLog(a);
// names of children, families and staff are taken out of anything the watch shows outside TREE
function watchScrub(text) {
  let t = String(text || ''); const names = new Set();
  for (const r of store.recs.children.values()) if (r && r.doc) for (const n of [r.doc.first, r.doc.last, r.doc.preferred]) if (n && String(n).trim().length > 1) names.add(String(n).trim());
  for (const a of accounts.list || []) for (const n of String(a.name || '').split(/\s+/)) if (n.length > 1) names.add(n);
  for (const n of [...names].sort((a, b) => b.length - a.length)) t = t.replace(new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'), '[name]');
  return t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
}
// a browser's family and main version from what it calls itself, such as iOS 17 or Chrome 131, and nothing more
function uaBrowser(ua) { const u = String(ua || ''); let m;
  if (/iPhone|iPad|iPod/.test(u) && (m = u.match(/OS (\d+)_/))) return 'iOS ' + m[1];
  if ((m = u.match(/Edg\/(\d+)/))) return 'Edge ' + m[1];
  if ((m = u.match(/Firefox\/(\d+)/))) return 'Firefox ' + m[1];
  if ((m = u.match(/Chrome\/(\d+)/))) return 'Chrome ' + m[1];
  if (/Safari\//.test(u) && (m = u.match(/Version\/(\d+)/))) return 'Safari ' + m[1];
  return 'Other'; }
// the counts kept in the records are read once the records are, and every ten minutes the watch looks again
async function watchTick() { if (!watch.isLoaded() && store.ready) { const r = store.recs.settings.get('watch'); watch.load(r && !r.deleted ? r.doc : null); } await watch.tick(); }
setInterval(() => { watchTick().catch(e => log('Program watch could not look', e.message)); }, 10 * 60e3).unref();
const feedBin = require('./feed-bin.js')({ store, log, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id) });
const kaymbuInbox = require('./kaymbu.js')({ isDirector: name => isDirector(name), digest: b => menuIntake.fromDigest(b), store, log, gh, repo: RECORDS_REPO, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id), cacheFile: (id, b) => cacheFile(id, b), accountFor: n => accountFor(n), educatorNames: () => teacherNames(), keepInDrive: (id, b, t) => photosDrive.keep(id, b, t), onNotice: id => { queueThreadSuggest(id); placeSoon(id); queueSort(id, 'kaymbu'); } });
// video clips from the Video folder or the TREE address become draft observations, read once by Google's Gemini API, when the director has turned Video clips on
const videoClips = require('./video.js')({ store, log, drive: photosDrive, keepOriginal: (id, b, t, m) => keepOriginal(id, b, t, m), noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id), accountFor: n => accountFor(n), readSubject: s => kaymbuInbox.readSubject(s), photoSize: b => kaymbuInbox.size(b), isDirector: n => isDirector(n),
  directors: () => [...new Set([...roles.directors, ...accounts.list.filter(a => a.director && !isFormerAccount(a)).map(a => a.name), ...TEACHERS.map(t => t.name).filter(n => DIRECTORS.includes(n.toLowerCase()))].map(String).filter(Boolean))] });
// Kaymbu Moments read straight from Kaymbu every hour, and the look back to the start of the school year (kaymbu-pull.js)
const kaymbuPull = require('./kaymbu-pull.js')({ store, log, kaymbu: kaymbuInbox, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id),
  askClaude: (c, careful, extra) => askClaude(c, careful, extra), video: videoClips, onPost: (ids, o) => kaymbuPost(ids, o), lessons: (p, n) => lessons(p, n), learn: (p, k, t) => learn(p, k, t) });
kaymbuPull.start();
// the month's menus, opened from the links in the Kitchen Digest and read by Claude
// a file TREE keeps, such as a menu PDF, goes to Google Drive like the photos, or to the records when Drive is not set up
async function keepOriginal(id, buf, type, message) {
  if (photosDrive.on() && await photosDrive.keep(id, buf, type)) return id;
  let r;
  for (let k = 0; k < 4; k++) {
    if (k) await new Promise(ok => setTimeout(ok, 1500 * k));
    r = await gh('PUT', `/repos/${RECORDS_REPO}/contents/originals/${id}`, { message: message || 'Add a file', content: buf.toString('base64'), branch: store.branch });
    if (r.status !== 409 && r.status !== 422 && r.status < 500) break;
  }
  if (r.status !== 201 && r.status !== 200) throw new Error('GitHub answered ' + r.status);
  store.originals.set(id, { path: `originals/${id}`, sha: r.json.content.sha, size: buf.length }); cacheFile(id, buf);
  return id;
}
// a file kept with keepOriginal, read back as bytes for a request that has already checked who may see it
async function readOriginal(id) {
  let o = store.originals.get(id);
  if (!o && ID_RE.test(id)) { const r = await gh('GET', `/repos/${RECORDS_REPO}/contents/originals/${encodeURIComponent(id)}?ref=${encodeURIComponent(store.branch)}&fresh=${Date.now()}`); if (r.status === 200 && r.json && r.json.sha) { o = { path: `originals/${id}`, sha: r.json.sha, size: r.json.size }; store.originals.set(id, o); } }
  if (!o) throw new Error('It is not in the records.');
  if (o.drive) return photosDrive.read(o);
  const b = await readPhoto(o.sha); if (b.status !== 200) throw new Error('GitHub answered ' + b.status); return b.buf;
}
// educator records, the New Educator section, the PD library pieces and the Policies and Procedures, in staff.js
function lensNow() { const r = store.recs.settings.get('program'); const v = r && !r.deleted && r.doc ? r.doc : {}; const ls = Array.isArray(v.lenses) && v.lenses.length ? v.lenses : v.lens ? [Object.assign({ year: true }, v.lens)] : [];
  const l = ls.find(x => x && x.year) || ls[0]; return l ? { name: String(l.name || ''), description: String(l.description || '') } : null; }
/* A note from the director to all staff, or to one person, shows on Today for the day it is sent. Notes are kept in
   settings/staffnotes, which only the director's TREE receives whole. Each person is sent only the notes for them. */
function staffNotes() { const r = store.recs.settings.get('staffnotes'); return ((r && !r.deleted && r.doc && r.doc.list) || []).filter(x => x && x.id && x.text); }
function notesFor(name) { const t = laDayOf(Date.now()); return staffNotes().filter(x => x.day === t && (x.to === 'all' || nameKey(x.to) === nameKey(name))).map(x => ({ id: x.id, text: x.text, by: x.by, to: x.to === 'all' ? 'all' : 'you', at: x.at })); }
function sendNote(text, to, by) {
  const cur = store.recs.settings.get('staffnotes'); const doc = cur && !cur.deleted && cur.doc ? cur.doc : { list: [] };
  const cut = laDayOf(Date.now() - 60 * 864e5);
  const list = (doc.list || []).filter(x => x && x.day >= cut).slice(-200);
  const n = { id: 'sn' + crypto.randomBytes(5).toString('hex'), text: String(text).slice(0, 2000), to: to === 'all' ? 'all' : String(to).slice(0, 60), day: laDayOf(Date.now()), at: Date.now(), by };
  list.push(n); setSetting('staffnotes', Object.assign({}, doc, { list })); return n;
}
/* One-time steps. A change the server makes to records already there, such as a setting moved out of TREE's public
   code, is a step run once at start, through the save queue. settings/once records each step that has run, so none runs
   twice, and until a step has run TREE reads the old values. A step that is not ready yet, because what it needs has not
   loaded, says so and is tried again at the next start of that part. */
const ONCE = [];
// the tests leave out a step that adds many pages at start, such as the starter books, unless a test asks for it
const ONCE_SKIP = new Set(String(process.env.ONCE_SKIP || '').split(',').map(x => x.trim()).filter(Boolean));
// a test of one step can name it in ONCE_ONLY, and every other step is left out
const ONCE_ONLY = new Set(String(process.env.ONCE_ONLY || '').split(',').map(x => x.trim()).filter(Boolean));
function onceDone(id) { const r = store.recs.settings.get('once'); return !!(r && !r.deleted && r.doc && r.doc.done && r.doc.done[id]); }
// a step may finish later, such as one that takes away a page on GitHub. Steps still run one at a time and in order.
let onceBusy = null;
function runOnce() {
  if (!store.ready) return;
  confHoursSoon();
  // with records unread at this start, the one-time steps wait for a start, or a recheck, that reads them all
  if (store.partial) return;
  if (onceBusy) { onceBusy.again = true; return; }
  const run = { again: false }; onceBusy = run;
  const mark = id => { const r = store.recs.settings.get('once'); const doc = r && !r.deleted && r.doc ? r.doc : { done: {} };
    setSetting('once', Object.assign({}, doc, { done: Object.assign({}, doc.done || {}, { [id]: new Date().toISOString() }) }));
    log('One-time step done,', id); };
  (async () => {
    for (const [id, fn] of ONCE) {
      if (onceDone(id) || ONCE_SKIP.has(id) || (ONCE_ONLY.size && !ONCE_ONLY.has(id))) continue;
      try { let out = fn(); if (out && typeof out.then === 'function') out = await out; if (out === false) continue; mark(id); }
      catch (e) { log('One-time step could not run,', id, e.message); }
    }
  })().finally(() => { onceBusy = null; if (run.again) runOnce(); });
}
// the educator names are one list, settings/educators. Conference settings keep the names by class, made from that list.
function syncEducators() {
  // the class on each sign-in is the one kept. A name on the list with a sign-in takes that sign-in's class.
  { const ed0 = store.recs.settings.get('educators');
    if (ed0 && !ed0.deleted && ed0.doc && Array.isArray(ed0.doc.names) && accounts.loaded) { let changed = false;
      const names = ed0.doc.names.map(x => { const a = x && x.name ? accountFor(x.name) : null; if (!a || isFormerAccount(a)) return x; const room = String(a.room || ''); if (String(x.room || '') === room) return x; changed = true; return Object.assign({}, x, { room }); });
      if (changed) { setSetting('educators', Object.assign({}, ed0.doc, { names })); log('The educators list follows each sign-in\'s class'); } } }
  const ed = store.recs.settings.get('educators'), mn = store.recs.settings.get('main');
  if (!ed || ed.deleted || !ed.doc || !Array.isArray(ed.doc.names) || !mn || mn.deleted || !mn.doc) return;
  const by = {}; for (const r of oneLists().classrooms) by[r] = [];
  for (const x of ed.doc.names) { if (!x || !x.name || !x.room || isFormerEducator(x.name)) continue; (by[x.room] = by[x.room] || []).push(String(x.name)); }
  if (JSON.stringify(by) === JSON.stringify(mn.doc.educators || {})) return;
  mn.doc.educators = by; mn.local = true; noteChange('settings', 'main'); scheduleSave('settings', 'main'); log('Educators by class copied from the educator list');
}
ONCE.push(['educatorList', () => { syncEducators(); }]);
// presenting2027 wrote the October details of the two starting Presenting entries into the records on October 25, 2026.
// Its words now live only in the records, so the step is kept by name in settings/once and has nothing left to run.
// how often four educators plan was kept in TREE's public code. It moves into the reminder settings once, from a file
// added to the private records for this step, which then leaves the records.
ONCE.push(['planDefaults', () => {
  const pd = store.recs.settings.get('plandefaults'); if (!pd || pd.deleted || !pd.doc || !pd.doc.people) return false;
  const nf = store.recs.settings.get('notify'); const doc = nf && !nf.deleted && nf.doc ? nf.doc : {};
  const people = Object.assign({}, doc.people || {}); const first = n => nameKey(n).split(' ')[0];
  const names = [...accounts.list.map(a => a.name), ...rosterNames()];
  for (const [f, plans] of Object.entries(pd.doc.people)) {
    if (!['weekly', 'monthly', 'none'].includes(plans)) continue;
    const known = Object.keys(people).find(n => first(n) === first(f));
    if (known) { if (!people[known].plans) people[known] = Object.assign({}, people[known], { plans }); continue; }
    const full = names.find(n => first(n) === first(f)) || f;
    people[full] = { plans };
  }
  setSetting('notify', Object.assign({}, doc, { people }));
  pd.deleted = true; noteChange('settings', 'plandefaults'); scheduleSave('settings', 'plandefaults');
}]);
// Session 9's two changes to records already there. The mandated reporter link points to the California page, and each
// current employee has the 2026 Know Your Rights notice on file outside TREE. Each waits until the educator records load.
ONCE.push(['schoolWords', () => staff.once.schoolWords({ welcome: require('./family.js').DEFAULT_WELCOME })]);
ONCE.push(['trainingLinks', () => staff.once.trainingLinks()]);
ONCE.push(['kyr2026', () => staff.once.kyr2026()]);
// the director's volunteer job cards, copied once from once/volunteer-jobs.json into the records, word for word
ONCE.push(['volunteerJobs', () => staff.once.volunteerJobs()]);
// November 23, 2026. Organize a Swap joins the job cards, and Sort the Lost and Found ends by leaving the front tidy
ONCE.push(['s81VolunteerSwap', () => staff.once.swap()]);
// the director's list of museums and cultural places, added once from once/museums.json
ONCE.push(['museums', () => staff.once.edits('museums', recsEdit)]);
// the parks near us from the director's field guide, added once from once/parks.json
ONCE.push(['parks', () => staff.once.edits('parks', recsEdit)]);
// the museum list with its opening sections and photos, and the parks with every part of the guide and photos
ONCE.push(['museums2', () => staff.once.edits('museums2', recsEdit)]);
ONCE.push(['parks2', () => staff.once.edits('parks2', recsEdit)]);
// a photo for each recipe, in its opening comment
ONCE.push(['recipePhotos', () => staff.once.edits('recipePhotos', recsEdit)]);
// the Idea bank's Help answers, and the Help answers and PD pages that named Documentation for the pages now under Plans,
// Planning resources, from once/ideabank-words.json
ONCE.push(['ideabankWords', () => staff.once.edits('ideabankWords', recsEdit)]);
// the provocations and curiosity prompts with no kit or company names, from once/no-kit-names.json
ONCE.push(['noKitNames', () => staff.once.edits('noKitNames', recsEdit)]);
// October 30, 2026. One Kaymbu email the director sent on October 25 held moments from North and West. An educator
// naming who shared it put her own name on every photo in it, other small groups' too. Each takes its small group's lead.
ONCE.push(['kaymbuLeads1030', () => {
  const set = (store.recs.settings.get('main') || {}).doc || {}; const groups = Array.isArray(set.groups) ? set.groups : [];
  let n = 0;
  for (const [id, r] of store.recs.notices) {
    const d = r.doc; if (r.deleted || !d || !d.kaymbu || d.kaymbu.mail !== '1792948692000' || !d.smallGroup) continue;
    const g = groups.find(x => x && x.name === d.smallGroup && (!x.room || !d.classroom || x.room === d.classroom));
    if (!g || !g.educator || d.by === g.educator) continue;
    d.by = String(g.educator); d.kaymbu = Object.assign({}, d.kaymbu); delete d.kaymbu.sentBy;
    noteChange('notices', id); scheduleSave('notices', id); n++;
  }
  log('Kaymbu moments given their small group lead,', n);
}]);
// the director's choice on October 30, 2026. Using a butter knife, from the same email and with no small group, is Lauren F's.
ONCE.push(['butterKnife1030', () => {
  const r = store.recs.notices.get('nmvlg7cln1ad6a3'); if (!r || r.deleted || !r.doc) return;
  if (r.doc.by !== 'Lauren F') { r.doc.by = 'Lauren F'; noteChange('notices', 'nmvlg7cln1ad6a3'); scheduleSave('notices', 'nmvlg7cln1ad6a3'); log('Using a butter knife moved to Lauren F'); }
}]);
// October 31, 2026. A copy of a whole child record kept the old way for Clear test entries would put back an old record over
// everything staff added since, such as Zyah's from October 10. Those copies are let go. New ones keep only what a tester changed.
ONCE.push(['oldTestCopies1031', () => {
  let n = 0;
  for (const [id, r] of store.recs.participation) { const d = r.doc; if (r.deleted || !d || d.kind !== 'undo' || Array.isArray(d.keys)) continue; r.deleted = true; noteChange('participation', id); scheduleSave('participation', id); n++; }
  log('Old whole-record test copies let go,', n);
}]);
/* A draft whose observation is already kept is let go. The draft and the observation share an id when the draft was
   finished on any device, a photo kept in an observation is the same photo the draft holds, and a draft with no photo
   whose words are the kept observation's words is the same observation. Changes waiting on a kept observation, which
   name it in editOf, are left alone. Called for one observation as it is kept, and once for all when the records load. */
function draftsOfKept(noticeId) {
  const words = d => String((d && d.noticed) || '').replace(/\s+/g, ' ').trim();
  const kept = noticeId ? [store.recs.notices.get(noticeId)].filter(r => r && !r.deleted && r.doc).map(r => r.doc) : [...store.recs.notices.values()].filter(r => r && !r.deleted && r.doc).map(r => r.doc);
  if (!kept.length) return 0;
  const ids = new Set(kept.map(n => n.id)), photos = new Map(), said = new Map();
  for (const n of kept) { if (n.photo && n.photo.id) photos.set(String(n.photo.id), nameKey(n.by)); const w = words(n); if (w.length >= 20 && !(n.photo && n.photo.id)) said.set(nameKey(n.by) + '|' + w, true); }
  let n = 0;
  for (const [id, r] of store.recs.drafts) { const d = r && !r.deleted && r.doc; if (!d || !d.form || d.editOf) continue;
    const f = d.form, by = nameKey(d.by), rest = [...(f.siblings || []), ...(d.queue || [])];
    const same = ids.has(f.id) || (f.photo && f.photo.id && photos.get(String(f.photo.id)) === by) || (!(f.photo && f.photo.id) && !rest.length && said.has(by + '|' + words(f)));
    // a stack of photos still being written keeps its draft until the last one is kept
    if (!same || rest.some(x => x && !ids.has(x.id) && !(x.photo && x.photo.id && photos.get(String(x.photo.id)) === by))) continue;
    r.deleted = true; r.local = true; noteChange('drafts', id); scheduleSave('drafts', id); n++; }
  if (n) log('Drafts of observations already kept were let go,', n);
  return n;
}
// Ellie's photos from October 30 were kept, but the observations she was writing never left her phone. Each photo waits
// for her as a draft, under Your drafts on Observations, so she can write it again.
ONCE.push(['ellieDrafts1030', () => {
  const photos = [['2d96b7f4bcdb', '2026-10-30T20:18:44Z'], ['c513080ce25c', '2026-10-30T20:19:43Z'], ['94152b66475e', '2026-10-30T20:19:47Z'],
    ['ed7a0819d986', '2026-10-30T20:19:59Z'], ['0a5e1827340f', '2026-10-30T20:20:03Z'], ['cc4b9ac32ba2', '2026-10-30T20:20:14Z'],
    ['3d64bcd7edfa', '2026-10-30T20:20:18Z'], ['fa19bc9e4858', '2026-10-30T20:20:30Z'], ['0967abf63f0e', '2026-10-30T20:20:38Z'],
    ['b0437a49a215', '2026-10-30T22:52:31Z'], ['b5745746d66b', '2026-10-30T22:52:33Z']];
  const a = { name: 'Ellie' };
  const used = new Set(); for (const [, r] of store.recs.notices) { const d = r.doc; if (r.deleted || !d || !d.photo) continue; if (d.photo.id) used.add(String(d.photo.id).slice(0, 12)); }
  let n = 0;
  photos.forEach(([h, when], i) => {
    if (used.has(h)) return;
    const at = Date.parse(when), id = 'dellie1030' + String(i + 1).padStart(2, '0'), nid = 'nellie1030' + String(i + 1).padStart(2, '0');
    if (store.recs.drafts.has(id)) return;
    const doc = { id, by: a.name, startedAt: at, updatedAt: at, queue: [],
      form: { id: nid, noticed: '', wonder: '', classroom: '', by: a.name, at, week: '2026-10-26', projectId: '', threadId: '', photo: { id: h + '-moment-photo.jpg' } } };
    store.recs.drafts.set(id, { doc, path: `drafts/${id}.json`, local: true }); noteChange('drafts', id); scheduleSave('drafts', id); n++;
  });
  log('Drafts made from Ellie\'s photos,', n);
}]);
// steps that change records already there from a list of changes kept in the private records. A record in the main
// records changes through the save queue.
function recsEdit(path, fn) {
  const m = String(path).match(/^([a-z]+)\/([^/]+)\.json$/); if (!m || !KINDS.includes(m[1])) return false;
  const r = store.recs[m[1]].get(m[2]); if (!r || r.deleted || !r.doc) return false;
  const next = fn(r.doc); if (JSON.stringify(next) === JSON.stringify(r.doc)) return false;
  r.doc = next; r.local = true; noteChange(m[1], m[2]); scheduleSave(m[1], m[2]); return true;
}
// Session 10's changes to records already there, in order, each from its own list in the private records. Naming the
// school runs first, since later lists read the words it leaves.
for (const name of ['schoolName', 'helpCurrent', 'regLinks', 'trainingVideos', 'readingLinks', 'handwash', 'restoreStale', 'plantNames', 'moduleTitles', 'letterTitle', 'policyWording', 'readingArticles', 'helpNew'])
  ONCE.push([name, () => staff.once.edits(name, recsEdit)]);
// Session 11's change to the late pick-up email link in Educator Duties & Procedures, from its list in the private records
ONCE.push(['dutiesEmail', () => staff.once.edits('dutiesEmail', recsEdit)]);
ONCE.push(['lovejoyBooks', () => staff.once.edits('lovejoyBooks', recsEdit)]);
ONCE.push(['freeStories', () => staff.once.edits('freeStories', recsEdit)]);
// November 3, 2026. A starter set of books for the book collection, from once/starter-books.json, each a draft for the director to vet
ONCE.push(['starterBooks', () => staff.once.edits('starterBooks', recsEdit)]);
// November 3, 2026. Fixes from the director's review, from once/s13-review.json, with proposals for what changes a policy or the Family Handbook
ONCE.push(['s13Review', () => staff.once.edits('s13Review', recsEdit)]);
ONCE.push(['s14Wording', () => staff.once.edits('s14Wording', recsEdit)]);
// November 4, 2026. About this material inserted first on both sides of the material cards, from once/s15-materials.json
ONCE.push(['s15Materials', () => staff.once.edits('s15Materials', recsEdit)]);
ONCE.push(['s17Ages', () => staff.once.edits('s17Ages', recsEdit)]);
ONCE.push(['s18Sensory', () => staff.once.edits('s18Sensory', recsEdit)]);
ONCE.push(['s19Pd1', () => staff.once.edits('s19Pd1', recsEdit)]);
ONCE.push(['s20Pd2', () => staff.once.edits('s20Pd2', recsEdit)]);
ONCE.push(['s21Pd3', () => staff.once.edits('s21Pd3', recsEdit)]);
ONCE.push(['s22Pd4', () => staff.once.edits('s22Pd4', recsEdit)]);
ONCE.push(['s23Pd5', () => staff.once.edits('s23Pd5', recsEdit)]);
ONCE.push(['s24PdFix', () => staff.once.edits('s24PdFix', recsEdit)]);
ONCE.push(['s25Training', () => staff.once.edits('s25Training', recsEdit)]);
ONCE.push(['s26Anchors', () => staff.once.edits('s26Anchors', recsEdit)]);
ONCE.push(['s27Visual', () => staff.once.edits('s27Visual', recsEdit)]);
ONCE.push(['s29Credit', () => staff.once.edits('s29Credit', recsEdit)]);
ONCE.push(['s30Visuals', () => staff.once.edits('s30Visuals', recsEdit)]);
ONCE.push(['s31IndoorPiazza', () => staff.once.edits('s31IndoorPiazza', recsEdit)]);
ONCE.push(['s32Identity', () => staff.once.edits('s32Identity', recsEdit)]);
ONCE.push(['s33OurLibrary', () => staff.once.edits('s33OurLibrary', recsEdit)]);
ONCE.push(['s34ShelfChecks', () => staff.once.edits('s34ShelfChecks', recsEdit)]);
ONCE.push(['s35OnCampus', () => staff.once.edits('s35OnCampus', recsEdit)]);
ONCE.push(['s36FireVisit', () => staff.once.edits('s36FireVisit', recsEdit)]);
ONCE.push(['s37FamilyEvenings', () => staff.once.edits('s37FamilyEvenings', recsEdit)]);
ONCE.push(['s38Toolkits', () => staff.once.edits('s38Toolkits', recsEdit)]);
ONCE.push(['s39UnicornCafe', () => staff.once.edits('s39UnicornCafe', recsEdit)]);
ONCE.push(['s40Piazza', () => staff.once.edits('s40Piazza', recsEdit)]);
ONCE.push(['s41PiazzaCafe', () => staff.once.edits('s41PiazzaCafe', recsEdit)]);
ONCE.push(['s42SimpleInvitations', () => staff.once.edits('s42SimpleInvitations', recsEdit)]);
ONCE.push(['s43SensoryRecipes', () => staff.once.edits('s43SensoryRecipes', recsEdit)]);
ONCE.push(['s44FoodRecipes', () => staff.once.edits('s44FoodRecipes', recsEdit)]);
ONCE.push(['s45CloseSupervision', () => staff.once.edits('s45CloseSupervision', recsEdit)]);
ONCE.push(['s46DriedRecipes', () => staff.once.edits('s46DriedRecipes', recsEdit)]);
ONCE.push(['s47Pictures', () => staff.once.edits('s47Pictures', recsEdit)]);
ONCE.push(['s48Books', () => staff.once.edits('s48Books', recsEdit)]);
// the PD library's out of date facts, sign-in, conference booking, meetings, small group, the go-to person and DRDP, November 7, 2026
ONCE.push(['s49PdRefresh', () => staff.once.edits('s49PdRefresh', recsEdit)]);
// the TREE series, the How To guides and Licensing matched to TREE today, first weeks check-ins with the director, and proofreading before a plan is saved, November 7, 2026
ONCE.push(['s50PdScreens', () => staff.once.edits('s50PdScreens', recsEdit)]);
// the PD library's quotes, studies, years and links corrected after the fact check of November 7, 2026
ONCE.push(['s51Citations', () => staff.once.edits('s51Citations', recsEdit)]);
// the PD library's wording brought in line with our writing rules, November 7, 2026
ONCE.push(['s52Wording', () => staff.once.edits('s52Wording', recsEdit)]);
// fourteen PD paths beside the TREE series, each open for educators to choose, November 7, 2026
ONCE.push(['s53Paths', () => staff.once.edits('s53Paths', recsEdit)]);
// stage photos for the plants, blossom, fruit, leaf, and seed or bark, each plant only while it has none, November 7, 2026
ONCE.push(['s54PlantStages', () => staff.once.edits('s54PlantStages', recsEdit)]);
// commitments, naming a mistake and a word that you will be back, where pages said promise, November 7, 2026
ONCE.push(['s55SofterWords', () => staff.once.edits('s55SofterWords', recsEdit)]);
// leftover Google Doc underlines, dots and page numbers in the handbook and policies, and the garden pages' wording, November 7, 2026
ONCE.push(['s56RecordText', () => staff.once.edits('s56RecordText', recsEdit)]);
// the Licensing pieces as a step of the Safety and Licensing path, only while it has none, November 7, 2026
ONCE.push(['s57PathLicensing', () => staff.once.edits('s57PathLicensing', recsEdit)]);
// printables for five modules, five Learning together pieces for families, and a Presenting section for every module that lacked one, November 7, 2026
ONCE.push(['s58PdPieces', () => staff.once.edits('s58PdPieces', recsEdit)]);
ONCE.push(['s59BeanHouse', () => staff.once.edits('s59BeanHouse', recsEdit)]);
ONCE.push(['s60IdeaFacts', () => staff.once.edits('s60IdeaFacts', recsEdit)]);
// past dates taken out of educator-facing PD text, November 10, 2026
ONCE.push(['s61PastDates', () => staff.once.edits('s61PastDates', recsEdit)]);
// past dates taken out of PD Readings lists, November 10, 2026
ONCE.push(['s62ReadingDates', () => staff.once.edits('s62ReadingDates', recsEdit)]);
// Photographing Documentation, a new PD module as a draft for the director, with two printables, November 10, 2026
ONCE.push(['s63PhotoModule', () => staff.once.edits('s63PhotoModule', recsEdit)]);
// Photographing Documentation, its In depth tab and Presenting section, November 10, 2026
ONCE.push(['s64PhotoDepth', () => staff.once.edits('s64PhotoDepth', recsEdit)]);
// Photographing Documentation source notes after the last checks, November 10, 2026
ONCE.push(['s65PhotoChecks', () => staff.once.edits('s65PhotoChecks', recsEdit)]);
// Lao sticky rice (khao niao), a new food recipe kept beside the rice balls, November 10, 2026
ONCE.push(['s65LaoStickyRice', () => staff.once.edits('s65LaoStickyRice', recsEdit)]);
// Sticky rice with seaweed renamed Rice balls with seaweed, November 10, 2026
ONCE.push(['s66RiceBalls', () => staff.once.edits('s66RiceBalls', recsEdit)]);
// Lao sticky rice with jeow and khai paen, and the rice balls named by culture, November 10, 2026
ONCE.push(['s67LaoJeow', () => staff.once.edits('s67LaoJeow', recsEdit)]);
// Lao sticky rice nori lines tidied, November 11, 2026
ONCE.push(['s68LaoNori', () => staff.once.edits('s68LaoNori', recsEdit)]);
// Photographing Documentation public rule becomes no recognizable faces, November 11, 2026
ONCE.push(['s69RecognizableFaces', () => staff.once.edits('s69RecognizableFaces', recsEdit)]);
// The links to the DRDP (2025) instrument point to the state's current file of August 20, 2026, November 14, 2026
ONCE.push(['s71DrdpAugust', () => staff.once.edits('s71DrdpAugust', recsEdit)]);
// Photographing Documentation, a shorter Reading on the Overview tab, with the full Reading kept in In depth, November 15, 2026
ONCE.push(['s72PhotoOverview', () => staff.once.edits('s72PhotoOverview', recsEdit)]);
// Play schemas, positioning and orientation join the Idea bank needs with a card each, a visual of the nine schemas in
// The Study of Play, and three readings on schemas, November 17, 2026
ONCE.push(['s73PlaySchemas', () => staff.once.edits('s73PlaySchemas', recsEdit)]);
// Piaget's three cognitive stages card names his three, functional play, symbolic play and games with rules, with its source, November 19, 2026
ONCE.push(['s75PiagetCard', () => staff.once.edits('s75PiagetCard', recsEdit)]);
// The Study of Play names Piaget's three stages on the Overview and In depth tabs, constructive play credited to Smilansky, November 19, 2026
ONCE.push(['s76PiagetModule', () => staff.once.edits('s76PiagetModule', recsEdit)]);
// The family piece on play names Piaget's three stages, constructive play credited to Smilansky, November 19, 2026
ONCE.push(['s77PiagetFamily', () => staff.once.edits('s77PiagetFamily', recsEdit)]);
// Accuracy check, first area. Sources and overstated claims corrected in The Study of Play, Beyond Discipline and The Educator as Mentor, November 19, 2026
ONCE.push(['s78AccuracyOne', () => staff.once.edits('s78AccuracyOne', recsEdit)]);
// Accuracy check, the rest of the PD library. Katz timing in The Professional Educator, a DRDP line, and original sources named on printables, November 19, 2026
ONCE.push(['s79AccuracyTwo', () => staff.once.edits('s79AccuracyTwo', recsEdit)]);
// Link check of the PD library. The DRDP view link and its date, two article links and two book links corrected, November 20, 2026
ONCE.push(['s80LinkFixes', () => staff.once.edits('s80LinkFixes', recsEdit)]);
// December 4, 2026. Safety, licensing and money wording from the full check, from once/s81-safety-wording.json
ONCE.push(['s81SafetyWording', () => staff.once.edits('s81SafetyWording', recsEdit)]);
ONCE.push(['s82AgreementPrices', () => staff.once.edits('s82AgreementPrices', recsEdit)]);
/* The North class sign-up sheet of November 3, 2026, class representatives and PAC. TREE's code is public, so it holds
   only a short fingerprint of each parent's email. The name and email are taken from the enrollment record that matches,
   and a parent already on the list keeps their entry. */
ONCE.push(['northSignups1103', () => {
  const crypto = require('crypto'); const fp = e => crypto.createHash('sha256').update(String(e || '').trim().toLowerCase()).digest('hex').slice(0, 16);
  const want = [['bc5b89128452e75e', 'rep'], ['dfb98b47a5fe4f63', 'rep'], ['0370578be825af2a', 'rep'], ['0c051c9a1ab1ce0b', 'rep'],
    ['bc5b89128452e75e', 'pac'], ['dfb98b47a5fe4f63', 'pac'], ['0370578be825af2a', 'pac'], ['be572465cec12f5d', 'pac'], ['0c051c9a1ab1ce0b', 'pac']];
  const found = new Map();
  for (const [, r] of store.recs.children) { const d = r.doc; if (r.deleted || !d || d.classroom !== 'North' || !Array.isArray(d.parents)) continue;
    for (const p of d.parents) if (p && p.email && p.name && !found.has(fp(p.email))) found.set(fp(p.email), { name: String(p.name), email: String(p.email).trim() }); }
  if (!found.size) return;
  const r = store.recs.participation.get('config'); const doc = r && !r.deleted && r.doc ? r.doc : { kind: 'config' };
  const roles = Array.isArray(doc.roles) ? doc.roles.slice() : []; let n = 0;
  for (const [h, role] of want) { const p = found.get(h); if (!p) continue;
    if (roles.some(x => x && String(x.email || '').toLowerCase() === p.email.toLowerCase() && x.role === role)) continue;
    roles.push({ name: p.name, email: p.email, role, classroom: 'North' }); n++; }
  if (!n) return;
  const next = Object.assign({}, doc, { kind: 'config', roles, updatedAt: Date.now() });
  if (r) { r.doc = next; r.local = true; } else store.recs.participation.set('config', { doc: next, path: 'participation/config.json', local: true });
  noteChange('participation', 'config'); scheduleSave('participation', 'config'); log('North sign-ups added to the PAC and representatives list,', n);
}]);
ONCE.push(['gardenAgreements', () => staff.once.edits('gardenAgreements', recsEdit)]);
ONCE.push(['presentingFixes', () => staff.once.edits('presentingFixes', recsEdit)]);
ONCE.push(['helpSession11', () => staff.once.edits('helpSession11', recsEdit)]);
// Session 12's changes to records already there, each from its own list in the private records
for (const name of ['s12Library', 's12Songs', 's12Pd', 's12Family', 's12Proposals', 's12Readings', 's12Garden', 's12Help', 's12NoSlowCooker', 's12ReadAlouds', 's12Review'])
  ONCE.push([name, () => staff.once.edits(name, recsEdit)]);
// Session 13's alignment of the Idea bank cards and the PD modules, from its list in the private records
ONCE.push(['s13Alignment', () => staff.once.edits('s13Alignment', recsEdit)]);
ONCE.push(['s13Depth', () => staff.once.edits('s13Depth', recsEdit)]);
ONCE.push(['s13Consistency', () => staff.once.edits('s13Consistency', recsEdit)]);
ONCE.push(['s13Format', () => staff.once.edits('s13Format', recsEdit)]);
ONCE.push(['s13Drdp', () => staff.once.edits('s13Drdp', recsEdit)]);
ONCE.push(['s13New', () => staff.once.edits('s13New', recsEdit)]);
ONCE.push(['s14Artists', () => staff.once.edits('s14Artists', recsEdit)]);
for (const k of ['s14Garden', 's14Chart', 's14Library', 's14Images']) ONCE.push([k, () => staff.once.edits(k, recsEdit)]);
/* November 4, 2026. A Kaymbu moment the director sent over with no small group and no educator named kept her name as the
   one who kept it. Each is credited to its class team instead, North class team and so on, and the name it had stays in
   creditWas. A moment with no class keeps its name. Run once, and a moment already changed is left as it is. */
ONCE.push(['s16Credit', () => {
  let n = 0;
  for (const [id, r] of store.recs.notices) {
    const d = r && !r.deleted && r.doc; if (!d || !d.kaymbu || !d.kaymbu.sentBy || d.smallGroup || d.creditWas !== undefined) continue;
    const room = d.classroom || (Array.isArray(d.classrooms) && d.classrooms[0]) || '';
    if (!isDirector(d.by) || !room) continue;
    d.creditWas = d.by; d.by = room + ' class team'; r.local = true; noteChange('notices', id); scheduleSave('notices', id); n++;
  }
  log('Kaymbu moments credited to their class team,', n);
}]);
function rosterNames() { const r = store.recs.settings.get('educators'); return ((r && !r.deleted && r.doc && r.doc.names) || []).filter(x => x && x.name).map(x => String(x.name)); }
// the journal opens with the reader's own passcode each time, checked here as at sign-in
function checkPasscode(name, given) {
  given = String(given || ''); const a = accountFor(name); let ok = false;
  if (a && a.code) ok = sameText(given, a.code); else { const t = matchPasscode(given); ok = !!t && nameKey(t.name) === nameKey(name); }
  if (!ok) nameWrong(name); return ok;
}
/* The director has a TREE sign-in like every educator, so reminders reach her phone. A director named on Render or in
   the roles list with no sign-in gets one, which she sets up by signing in with her name and choosing four numbers. Her Render
   passcode keeps working as a backup, and the sign-in she already has stays signed in. */
function ensureDirectorSignIns() {
  if (!accounts.loaded) return;
  const names = [...new Set([...TEACHERS.filter(t => isDirector(t.name)).map(t => t.name), ...roles.directors].map(cleanName).filter(okName))];
  const add = names.filter(n => !accountFor(n));
  if (!add.length) return;
  for (const n of add) { accounts.list.push({ name: n, room: '', director: true, newHire: false, addedBy: 'TREE', addedAt: Date.now(), code: '', v: 0 }); log('TREE sign-in made for the director', n); }
  saveAccounts('TREE');
}
/* once an educator's last day has passed, they come off the names offered on plans, the class lists and the small group
   leads. What was taken is kept on the account, so bringing them back puts it back where nothing else took its place. */
function settleFormer() {
  if (!store.ready || !accounts.loaded) return; let changed = false;
  for (const a of accounts.list) {
    if (!isFormerAccount(a) || a.settled === a.leaveOn) continue;
    const k = nameKey(a.name), took = { roster: null, rooms: [], groups: [] };
    const ed = store.recs.settings.get('educators');
    if (ed && !ed.deleted && ed.doc && Array.isArray(ed.doc.names)) { const r = ed.doc.names.find(x => x && nameKey(x.name) === k); if (r) { took.roster = r; setSetting('educators', Object.assign({}, ed.doc, { names: ed.doc.names.filter(x => x !== r) })); } }
    const mn = store.recs.settings.get('main');
    if (mn && !mn.deleted && mn.doc && mn.doc.educators && typeof mn.doc.educators === 'object') {
      const eds = {}; for (const [room, ns] of Object.entries(mn.doc.educators)) { const l = Array.isArray(ns) ? ns : []; if (l.some(n => nameKey(n) === k)) took.rooms.push(room); eds[room] = l.filter(n => nameKey(n) !== k); }
      if (took.rooms.length) setSetting('main', Object.assign({}, mn.doc, { educators: eds })); }
    const pg = store.recs.settings.get('program');
    if (pg && !pg.deleted && pg.doc && Array.isArray(pg.doc.groups)) {
      const gs = pg.doc.groups.map(g => { if (g && g.educator && nameKey(g.educator) === k) { took.groups.push(g.name); return Object.assign({}, g, { educator: '' }); } return g; });
      if (took.groups.length) setSetting('program', Object.assign({}, pg.doc, { groups: gs })); }
    // a phone that took reminders hears nothing more
    a.leftFrom = took; a.settled = a.leaveOn; delete a.push; changed = true;
    if (typeof staff !== 'undefined') staff.markLeft(a.name, a.leaveOn).catch(() => {});
    log('Left Fulton,', a.name, 'last day', a.leaveOn, '. Off the educators list and', took.groups.length, 'small groups');
  }
  if (changed) saveAccounts('TREE');
}
function restoreFormer(a) {
  const took = a.leftFrom || {}, k = nameKey(a.name);
  if (took.roster) { const ed = store.recs.settings.get('educators'); const doc = ed && !ed.deleted && ed.doc ? ed.doc : { names: [] }; const names = Array.isArray(doc.names) ? doc.names : [];
    if (!names.some(x => x && nameKey(x.name) === k)) setSetting('educators', Object.assign({}, doc, { names: [...names, took.roster] })); }
  const mn = store.recs.settings.get('main');
  if ((took.rooms || []).length && mn && !mn.deleted && mn.doc) { const eds = Object.assign({}, mn.doc.educators || {}); let put = false;
    for (const room of took.rooms) { const l = Array.isArray(eds[room]) ? eds[room] : []; if (!l.some(n => nameKey(n) === k)) { eds[room] = [...l, a.name]; put = true; } }
    if (put) setSetting('main', Object.assign({}, mn.doc, { educators: eds })); }
  const pg = store.recs.settings.get('program');
  if ((took.groups || []).length && pg && !pg.deleted && pg.doc && Array.isArray(pg.doc.groups)) { let put = false;
    const gs = pg.doc.groups.map(g => g && took.groups.includes(g.name) && !g.educator ? (put = true, Object.assign({}, g, { educator: a.name })) : g);
    if (put) setSetting('program', Object.assign({}, pg.doc, { groups: gs })); }
  delete a.leftFrom;
}
/* ---------- Keeping records. How long a former child's and a former educator's records are kept, from Title 22 as the
   Department of Social Services publishes it, and the director's choice for each one once the period is reached.
   Nothing is removed until she chooses Remove and confirms it. A period that cannot be confirmed there is left blank
   for her to set. The removed files stay in the records' history on GitHub and in the nightly backups made before. ---------- */
const KEEP_SOURCES = {
  child: { years: 3, reg: 'Title 22, section 101221(g), Children\'s Records', words: 'Originals or photocopies of all children\'s records shall be kept for at least three years following termination of service to the child.', url: 'https://www.cdss.ca.gov/ord/entres/getinfo/pdf/ccc5.pdf' },
  staff: { years: 3, reg: 'Title 22, section 101217(d), Personnel Records', words: 'All personnel records shall be retained for at least three years following termination of employment.', url: 'https://www.cdss.ca.gov/ord/entres/getinfo/pdf/ccc4.pdf' } };
function keepDoc() { const r = store.recs.settings.get('keeping'); return r && !r.deleted && r.doc ? r.doc : {}; }
const KEEP_FIELD = { child: 'childYears', staff: 'staffYears' };
const keepYears = kind => { const d = keepDoc(), f = KEEP_FIELD[kind]; if (!(f in d)) return KEEP_SOURCES[kind].years || 0; return +d[f] > 0 ? +d[f] : 0; };
function setKeep(fields, by) { const cur = store.recs.settings.get('keeping'); store.recs.settings.set('keeping', { doc: Object.assign({ id: 'keeping' }, keepDoc(), fields, { updatedByName: by, savedAt: Date.now() }), sha: cur && cur.sha, path: 'settings/keeping.json', local: true }); noteChange('settings', 'keeping'); scheduleSave('settings', 'keeping'); }
const addYears = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
// the former children and former educators whose keeping period has passed, waiting for the director's choice
function keepingDue() {
  const t = laDay(), dec = keepDoc().decisions || {}, out = [], ISO_D = /^\d{4}-\d{2}-\d{2}$/;
  const waits = (key, due) => { const until = (dec[key] || {}).until || ''; return due <= t && (!until || until <= t); };
  const cy = keepYears('child'), sy = keepYears('staff');
  if (cy) for (const [id, r] of store.recs.children) { const k = r && !r.deleted && r.doc; if (!k || k.status !== 'withdrawn') continue; const left = k.leftOn || String(k.withdrawnAt || '').slice(0, 10); if (!ISO_D.test(left)) continue;
    const due = addYears(left, cy); if (waits('child:' + id, due)) out.push({ kind: 'child', id, name: [k.first, k.last].filter(Boolean).join(' ') || 'A child', left, due, years: cy, kept: (dec['child:' + id] || {}).until || '' }); }
  if (sy) for (const a of accounts.list) { if (!isFormerAccount(a)) continue; const due = addYears(a.leaveOn, sy), key = 'staff:' + nameKey(a.name);
    if (waits(key, due)) out.push({ kind: 'staff', id: a.name, name: a.name, left: a.leaveOn, due, years: sy, kept: (dec[key] || {}).until || '' }); }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
const keepKey = it => it.kind + ':' + (it.kind === 'staff' ? nameKey(it.id) : it.id);
function dropRecord(kind, id) { const r = store.recs[kind].get(id); if (!r || r.deleted) return 0; r.deleted = true; r.local = true; noteChange(kind, id); scheduleSave(kind, id); return 1; }
function setSetting(id, doc) { const cur = store.recs.settings.get(id); store.recs.settings.set(id, { doc: Object.assign({}, doc, { id, updatedByName: 'TREE', savedAt: Date.now() }), sha: cur && cur.sha, path: `settings/${id}.json`, local: true }); noteChange('settings', id); scheduleSave('settings', id); }
/* What TREE has learned (December 2, 2026). The director's own choices become short lessons, kept in settings/learned
   for the director only. Each place TREE reads gets its newest lessons with the reading. She reads, changes or removes
   any of them in Settings, and one she removed is never written again. */
const LEARN_PLACES = ['cards', 'kaymbu', 'samples', 'food'];
function learnedDoc() { const d = settingDoc('learned'); const lines = {}; for (const p of LEARN_PLACES) lines[p] = Array.isArray(d.lines && d.lines[p]) ? d.lines[p] : []; return { lines, gone: Array.isArray(d.gone) ? d.gone : [] }; }
function learn(place, key, text) {
  if (!LEARN_PLACES.includes(place)) return false; const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300); key = String(key || '').slice(0, 120); if (!t || !key) return false;
  const d = learnedDoc(); if (d.gone.includes(key) || d.lines[place].some(x => x.key === key)) return false;
  d.lines[place] = d.lines[place].concat([{ id: 'l' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), key, text: t, at: Date.now(), auto: true }]).slice(-80);
  setSetting('learned', { lines: d.lines, gone: d.gone.slice(-400) }); return true;
}
const lessons = (place, n, first) => { const L = learnedDoc().lines[place] || []; const f = first ? L.filter(x => x.text.includes(first)) : []; const rest = L.filter(x => !f.includes(x));
  return f.slice(-6).concat(rest.slice(-Math.max(0, (n || 10) - Math.min(6, f.length)))).map(x => '- ' + x.text).join('\n'); };
// the director's choices on Idea bank card photos, written as lessons
function learnFromCards() {
  if (!staff.isReady() || !staff.ideabank.fill) return 0; const P = staff.ideabank.fill.photos(); const title = new Map(staff.ideabank.fill.cards().map(c => [c.id, c.title])); let n = 0;
  const words = obs => { const r = store.recs.notices.get(obs); const t = r && !r.deleted && r.doc ? String(r.doc.noticed || '').replace(/\s+/g, ' ').trim().slice(0, 110) : ''; return t ? ' The photo came with the words "' + t.replace(/"/g, "'") + '".' : (String(obs).startsWith('stk_') ? ' It was a stock photo.' : ''); };
  for (const x of P.off || []) if (x.why && title.has(x.card) && learn('cards', 'off|' + x.card + '|' + x.obs, `A photo was taken off the card "${title.get(x.card)}". The reason was ${String(x.why).toLowerCase()}.${words(x.obs)}`)) n++;
  for (const x of P.picks || []) if (title.has(x.card) && learn('cards', x.do + '|' + x.card + '|' + x.obs, `The director ${x.do === 'first' ? 'made a photo the first one on' : 'chose a photo for'} the card "${title.get(x.card)}".${words(x.obs)}`)) n++;
  return n;
}
const newsMail = require('./news-mail.js')({ familyPage, drive: photosDrive, isDirector, log });
const staff = require('./staff.js')({ newsMail: (P, b, m, q, r, h) => newsMail.handle(P, b, m, q, r, h), onLoad: () => runOnce(), fileSha: p => currentSha(p), ask: (c, careful, extra) => askClaude(c, careful, extra), hasAsk: () => !!anthropicKey(), gh, repo: RECORDS_REPO, gqlTexts: shas => gqlTexts(shas), gqlList: () => gqlDeep(store.branch, ['staff', 'family']), rawText: p => rawText(p, store.branch), store, log, classrooms: () => oneLists().classrooms, accounts, accountFor, saveAccounts: n => saveAccounts(n), isDirector, isKitchen, isOffice, nameKey, keepOriginal: (id, b, t, m) => keepOriginal(id, b, t, m), readOriginal, reminders, lensNow, rosterNames,
  checkPasscode, nameBlocked, calendarEvents: (f, t) => calendar.events(f, t), spaces: () => calendar.spaces(), setSetting, roleNames: () => [...roles.directors, ...roles.office, ...DIRECTORS] });
staff.useRecsEdit(recsEdit);
setInterval(() => { try { settleFormer(); } catch (e) { log('Former educators could not be settled', e.message); } }, 10 * 60e3).unref();
// Kitchen TREE, the pantry, the weekly shopping list by store and the shared tasks, on its own page kitchen.html (pantry.js)
const f2fWorksheet = require('./f2f-worksheet.js');
const pantry = require('./pantry.js')({ store, log, setSetting, settingDoc: id => settingDoc(id), isDirector, isKitchen: n => isKitchen(n) || (isOffice(n) && !isDirector(n)), accountFor, accounts, saveAccounts: n => saveAccounts(n), nameKey, cleanName: n => cleanName(n), okName: n => okName(n), mailText: (to, subject, body, kind) => mailOut.send(kind, to, subject, body),
  pushTo: (n, m) => reminders.sendTo(n, m), keepOriginal: (id, b, t, m) => keepOriginal(id, b, t, m), photoSrc: id => photoSrc(id),
  feedOrders: () => { const out = []; for (const r of store.recs.grant.values()) { const d = r && !r.deleted && r.doc; if (d && d.kind === 'order' && /feed cooperative/i.test(d.distributor || '') && d.fulfilled) out.push(d); } return out; },
  menuDays: d => { const r = store.recs.menus.get(d.slice(0, 7)); return r && !r.deleted && r.doc && r.doc.days ? r.doc.days[d] : null; } });
// Book TREE, the director's own writing desk, on its own page book.html (bookstudio.js)
const bookStudio = require('./bookstudio.js')({ gh, repo: () => RECORDS_REPO, branch: () => store.branch, log, readOriginal: id => readOriginal(id), askClaude: (c, careful, x) => askClaude(c, careful, x), isDirector });
const menuIntake = require('./menu-intake.js')({ keepFile: (id, b, t, m) => keepOriginal(id, b, t, m), store, log, askClaude, anthropicKey, noteChange: (k, id) => noteChange(k, id), scheduleSave: (k, id) => scheduleSave(k, id) });
setInterval(() => menuIntake.run().catch(e => log('Menus from the Kitchen Digest could not be read', e.message)), 30 * 60000).unref();
const KEY_NO_WRITE = 'GitHub will not let the access key save changes. On GitHub, edit the Planning records token and set Contents to Read and write.';
const KEY_PROBLEM = 'GitHub rejected the access key, so changes cannot be saved. The GitHub token on Render has probably expired. Renew it on GitHub and paste the new one into GITHUB_TOKEN on Render.';
const SAVE_WAIT = 'Changes are taking longer than usual to reach GitHub. They are kept on the server and saving keeps trying, so keep working, and avoid closing the app for a few minutes.';
function isRateLimit(r) { return r.status === 429 || (r.status === 403 && (/rate limit|abuse/i.test((r.json && r.json.message) || '') || !!(r.headers && (r.headers['retry-after'] || r.headers['x-ratelimit-remaining'] === '0')))); }
let rev = 0; const changeLog = []; const BOOT_ID = crypto.randomBytes(6).toString('hex');
function noteChange(kind, id) { rev++; changeLog.push({ rev, kind, id }); if (changeLog.length > 5000) changeLog.splice(0, 1000); if (kind === 'conferences') confHoursSoon(); }
// a conference marked complete adds its hour to the child's participation, a moment after the save
let confHoursTimer = null;
function confHoursSoon() { clearTimeout(confHoursTimer); confHoursTimer = setTimeout(() => { try { if (store.ready) { familyPage.conferenceHours(); familyPage.firstFridays(); } } catch (e) { log('Conference hours not added,', e.message); } }, 1500); if (confHoursTimer.unref) confHoursTimer.unref(); }

let loading = null;
// how much room the records use. GitHub asks for under 1 GB and strongly recommends under 5 GB. Its own count includes
// the history, so a deleted photo still counts. It is read again every six hours.
async function readRepoSize() { try { const r = await gh('GET', `/repos/${RECORDS_REPO}?fresh=${Date.now()}`); if (r.status === 200) { store.repoKb = Number(r.json.size) || 0; store.repoKbAt = Date.now(); } } catch (e) {} }
setInterval(readRepoSize, 6 * 3600e3).unref();
function storageNow() { let photos = 0, bytes = 0, inDrive = 0; for (const o of store.originals.values()) { if (o.drive) { inDrive++; continue; } photos++; bytes += Number(o.size) || 0; } return { photos, photoBytes: bytes, inDrive, driveOn: photosDrive.on(), repoBytes: Math.max((store.repoKb || 0) * 1024, bytes), at: store.repoKbAt || 0 }; }
function loadAll() { if (!loading) loading = doLoad().finally(() => { loading = null; if (!store.ready && githubToken()) setTimeout(loadAll, 60000); }); return loading; }
async function doLoadGraph() {
  log('GitHub allowance spent, reading the records through GraphQL');
  const d = await gql(`query{${gqlRepo()}{defaultBranchRef{name}}}`);
  store.branch = ((d.repository || {}).defaultBranchRef || {}).name || 'main';
  let files; try { files = await gqlFiles(store.branch); } catch (e) { throw new Error(e.message + ', while listing the records through GraphQL'); }
  const jobs = [];let accSha = '', rolesSha = '';
  for (const f of files) {
    const m = f.path.match(KIND_RE);
    if (m) jobs.push({ kind: m[1], id: m[2], path: f.path, sha: f.sha });
    if (f.path === DRDP_PATH) drdpSha = f.sha;
    if (f.path === ACCOUNTS_PATH) accSha = f.sha;
    if (f.path === ROLES_PATH) rolesSha = f.sha;
    const o = f.path.match(/^originals\/([^/]+)$/);
    if (o) { const cur = store.originals.get(o[1]); if (cur && cur.drive) cur.leftover = { path: f.path, sha: f.sha }; else store.originals.set(o[1], { path: f.path, sha: f.sha, size: 0 }); }
    if (f.path.startsWith('photos/')) photosDrive.seen(f.path);
  }
  if ((store.unlisted || []).length) setTimeout(() => listUnlisted(), 1000).unref();
  const small = await gqlTexts([...(accSha ? [accSha] : []), ...(rolesSha ? [rolesSha] : []), ...(drdpSha ? [drdpSha] : [])]);
  if (rolesSha) takeRoles(small.get(rolesSha));
  if (accSha) { accounts.sha = accSha; try { const a = JSON.parse(small.get(accSha) || '{}'); if (Array.isArray(a.accounts)) accounts.list = a.accounts.filter(x => x && x.name); } catch (e) { log('The sign-ins file could not be read'); } }
  accounts.loaded = true;
  let got; try { got = await recordTexts(jobs); } catch (e) { throw new Error(e.message + ', while reading ' + jobs.length + ' records through GraphQL'); }
  const { texts, missing } = got;
  for (const j of jobs) { const tx = texts.get(j.sha); if (tx == null) continue; try { store.recs[j.kind].set(j.id, { doc: JSON.parse(tx), sha: j.sha, path: j.path }); } catch (e) { log('Skipped unreadable record', j.path); missing.push(j.path); } }
  noteMissing(missing);
  if (drdpSha) { try { DRDP_DESC = JSON.parse(small.get(drdpSha)); } catch (e) { DRDP_DESC = null; } }
  if (!store.recheckSet) { store.recheckSet = true; setTimeout(() => recheckRecords().catch(e => log('Could not read the records again', e.message)), 15 * 60000); }
  store.ready = true; store.error = ''; store.loadedAt = Date.now(); settleSoon(); try { draftsOfKept(); } catch (e) { log('Kept drafts could not be checked', e.message); }
  try { linkPlansToObservations(); } catch (e) { log('Plans could not be linked to their observations', e.message); }
  try { settleFormer(); } catch (e) { log('Former educators could not be settled', e.message); }
  try { ensureDirectorSignIns(); } catch (e) { log('The director sign-in could not be made', e.message); }
  runOnce();
  try { draftFamilySummaries(); } catch (e) { log('Family Summaries could not be drafted', e.message); }
  try { if (onceDone('educatorList')) syncEducators(); } catch (e) { log('The educators list could not follow the sign-ins', e.message); }
  // the educator records load the same way, through GraphQL when the allowance is spent
  staff.load().then(() => runOnce(), e => log('Educator records could not be read', e.message));
  log(`Loaded through GraphQL ${store.recs.plans.size} plans, ${store.recs.notices.size} notices, ${store.recs.posts.size} posts`);
}
async function doLoad() {
  if (!githubToken()) { store.error = 'No GITHUB_TOKEN is saved on Render. Add it under Environment.'; log(store.error); return; }
  try {
    const repo = await gh('GET', `/repos/${RECORDS_REPO}`);
    if (restSpent(repo)) { await doLoadGraph(); return; }
    if (repo.status === 404) throw new Error(`The records repository ${RECORDS_REPO} was not found, or the GitHub token cannot see it. Check RECORDS_REPO and give the token access to that repository.`);
    if (repo.status === 401) throw new Error('GitHub rejected the token. Make a new fine-grained token with Contents read and write on the records repository.');
    if (repo.status !== 200) throw new Error('GitHub answered ' + repo.status + ' when opening the records repository.');
    store.branch = repo.json.default_branch || 'main';
    store.repoKb = Number(repo.json.size) || 0; store.repoKbAt = Date.now();
    await loadAccounts();
    const tree = await gh('GET', `/repos/${RECORDS_REPO}/git/trees/${encodeURIComponent(store.branch)}?recursive=1&fresh=${Date.now()}`);
    if (tree.json && tree.json.truncated) log('GitHub listed only part of the records');
    if (tree.status === 409) { store.ready = true; store.loadedAt = Date.now(); return; }   // empty repository
    if (tree.status !== 200) throw new Error('GitHub answered ' + tree.status + ' when listing records.');
    const files = (tree.json.tree || []).filter(t => t.type === 'blob');
    const jobs = [];
    for (const f of files) {
      const m = f.path.match(KIND_RE);
      if (m) jobs.push({ kind: m[1], id: m[2], path: f.path, sha: f.sha });
      if (f.path === DRDP_PATH) drdpSha = f.sha;
      const o = f.path.match(/^originals\/([^/]+)$/);
      if (o) { const cur = store.originals.get(o[1]); if (cur && cur.drive) cur.leftover = { path: f.path, sha: f.sha }; else store.originals.set(o[1], { path: f.path, sha: f.sha, size: f.size }); }
      if (f.path.startsWith('photos/')) photosDrive.seen(f.path);
    }
    let i = 0;
    const worker = async () => {
      while (i < jobs.length) {
        const j = jobs[i++];
        const b = await gh('GET', `/repos/${RECORDS_REPO}/git/blobs/${j.sha}`);
        if (restSpent(b)) { const e = new Error('spent'); e.spent = true; throw e; }
        if (b.status !== 200) throw new Error('GitHub answered ' + b.status + ' when reading ' + j.path);
        try { const doc = JSON.parse(Buffer.from(b.json.content, 'base64').toString('utf8')); store.recs[j.kind].set(j.id, { doc, sha: j.sha, path: j.path }); }
        catch (e) { log('Skipped unreadable record', j.path); }
      }
    };
    try { await Promise.all(Array.from({ length: 8 }, worker)); }
    catch (e) { if (!e.spent) throw e; log('GitHub allowance spent while reading records, reading the rest through GraphQL');
      const left = jobs.filter(j => !store.recs[j.kind].has(j.id)); const { texts, missing } = await recordTexts(left);
      for (const j of left) { const tx = texts.get(j.sha); if (tx == null) continue; try { store.recs[j.kind].set(j.id, { doc: JSON.parse(tx), sha: j.sha, path: j.path }); } catch (er) { log('Skipped unreadable record', j.path); missing.push(j.path); } }
      noteMissing(missing); }
    await loadDrdp();
    if (!store.recheckSet) { store.recheckSet = true; setTimeout(() => recheckRecords().catch(e => log('Could not read the records again', e.message)), 75000); }
    store.ready = true; store.error = ''; store.loadedAt = Date.now(); settleSoon(); try { draftsOfKept(); } catch (e) { log('Kept drafts could not be checked', e.message); }
    // a former educator comes off the lists as soon as the records are read, as the GraphQL path does
    try { settleFormer(); } catch (e) { log('Former educators could not be settled', e.message); }
    try { ensureDirectorSignIns(); } catch (e) { log('The director sign-in could not be made', e.message); }
    runOnce();
    try { draftFamilySummaries(); } catch (e) { log('Family Summaries could not be drafted', e.message); }
    try { if (onceDone('educatorList')) syncEducators(); } catch (e) { log('The educators list could not follow the sign-ins', e.message); }
    staff.load().then(() => runOnce(), e => log('Educator records could not be read', e.message));
    kaymbuInbox.repair().catch(e => log('Kaymbu moments could not be put right', e.message)).finally(() => { try { linkPlansToObservations(); } catch (e) { log('Plans could not be linked to their observations', e.message); } });
    setTimeout(() => menuIntake.run().catch(e => log('Menus from the Kitchen Digest could not be read', e.message)), 20000).unref();
    if (photosDrive.on()) setTimeout(() => photosDrive.moveAll().catch(e => log('Photos could not move to Google Drive', e.message)), 60000).unref();
    log(`Loaded ${store.recs.plans.size} plans, ${store.recs.notices.size} notices, ${store.recs.threads.size} threads, ${store.recs.projects.size} projects, ${store.recs.children.size} children, ${store.recs.conferences.size} conferences, ${store.recs.slides.size} slides, ${store.recs.settings.size} settings`);
  } catch (e) { store.error = e.message; log('Could not load records.', e.message); }
}

// a plan that holds an observation's words, written or pasted in before plans kept the observation's id, keeps the id
// now, once, so a plan and its observations are found by id and never by matching words
// the conference preparation step once stored under a person's name is stored as the director's, the step's own words
ONCE.push(['prepDirector', () => {
  let n = 0;
  for (const [id, r] of store.recs.conferences) {
    if (!r || r.deleted || !r.doc || !r.doc.prep || !Object.prototype.hasOwnProperty.call(r.doc.prep, 'renee')) continue;
    if (recsEdit('conferences/' + id + '.json', d => { const prep = Object.assign({}, d.prep); if (prep.director === undefined) prep.director = prep.renee; delete prep.renee; return Object.assign({}, d, { prep }); })) n++;
  }
  log('Conference preparation, the step to invite the director kept under its own name on', n, 'conferences');
}]);
// the classes and the small groups are one list each, kept in Program settings. Conference settings, the calendar and
// every page read them from there. Until the one-time step oneLists has run, the classes Conference settings kept are read.
function settingDoc(id) { const r = store.recs.settings.get(id); return r && !r.deleted && r.doc ? r.doc : {}; }
function oneLists() {
  const pg = settingDoc('program'), mn = settingDoc('main');
  const clean = a => (Array.isArray(a) ? a : []).map(x => String(x || '').trim()).filter(Boolean);
  const classrooms = clean(pg.classrooms).length ? clean(pg.classrooms) : clean(mn.classrooms);
  const groups = (Array.isArray(pg.groups) ? pg.groups : []).filter(g => g && g.name).map(g => ({ name: String(g.name), room: String(g.room || ''), educator: String(g.educator || '') }));
  return { classrooms, groups };
}
// what the three lists held when they became one, for the director to read in Settings
function listDifferences() {
  const pg = settingDoc('program'), mn = settingDoc('main'), cal = calendar.classesKept() || { classes: [], groups: [] };
  const out = []; const j = a => (a || []).join(', ');
  const progC = (pg.classrooms || mn.classrooms || []);
  if (j(mn.classrooms) !== j(progC)) out.push(`Conference settings listed the classes as ${j(mn.classrooms) || 'none'}. Program settings keeps ${j(progC)}.`);
  if (cal.classes.length && j(cal.classes) !== j(progC)) out.push(`Calendar settings listed the classes as ${j(cal.classes)}. Program settings keeps ${j(progC)}.`);
  const gk = g => (g || []).map(x => x.name + ' in ' + (x.room || 'no class')).join(', ');
  if (Array.isArray(mn.groups) && gk(mn.groups) !== gk(pg.groups)) out.push(`Conference settings listed the small groups as ${gk(mn.groups)}. Program settings keeps ${gk(pg.groups)}.`);
  if (cal.groups.length && gk(cal.groups) !== gk(pg.groups)) out.push(`Calendar settings listed the small groups as ${gk(cal.groups)}. Program settings keeps ${gk(pg.groups)}.`);
  const sp = calendar.allSpaces().map(x => x.name.toLowerCase());
  const places = (Array.isArray(pg.places) ? pg.places : []).filter(Boolean);
  const onlyP = places.filter(x => !sp.includes(String(x).toLowerCase())), onlyS = calendar.allSpaces().filter(x => !places.some(p => String(p).toLowerCase() === x.name.toLowerCase())).map(x => x.name);
  if (onlyP.length) out.push(`Where it happens in Program settings had ${onlyP.join('; ')}, which the calendar's spaces did not. ${onlyP.filter(x => !/^classroom$/i.test(x)).join('; ') || 'None'} joined the spaces, kept off the sign-up list.${onlyP.some(x => /^classroom$/i.test(x)) ? ' Classroom on its own is each class\'s classroom space.' : ''}`);
  if (onlyS.length) out.push(`The calendar's spaces had ${onlyS.join('; ')}, which Where it happens in Program settings did not. They stay as spaces.`);
  return out;
}
/* Kaymbu photos waiting to be checked, put right once (November 14, 2026). Matching a photo to its Kaymbu Moment had put
   it back on the Waiting list whenever Kaymbu tagged a child TREE had not, even after a person had checked it. A photo a
   person checked comes off the list as they left it. A photo with children tagged, waiting only on Kaymbu's other
   children, comes off too and keeps those names offered on its form. What stays is a true question, no child tagged, two
   children with one first name, or a name the note may mean. */
ONCE.push(['kaymbuCheckKept', () => {
  let n = 0;
  for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; const k = d && d.kaymbu; if (!k || !k.check) continue;
    const have = (d.children || []).filter(Boolean).length > 0;
    if (k.checkedBy) { d.kaymbu = Object.assign({}, k, { check: false }); delete d.kaymbu.suggest; delete d.kaymbu.maybe; delete d.kaymbu.unsure; }
    else if (have && !(k.unsure || []).length && !k.maybe) d.kaymbu = Object.assign({}, k, { check: false });
    else continue;
    noteChange('notices', id); scheduleSave('notices', id); n++; }
  log('Kaymbu photos taken off the Waiting list,', n);
}]);
ONCE.push(['oneLists', () => {
  if (!calendar.ready || !calendar.classesKept()) return false;
  const pg = store.recs.settings.get('program'), mn = settingDoc('main'); if (!pg || pg.deleted || !pg.doc) return false;
  const differences = listDifferences();
  if (!(Array.isArray(pg.doc.classrooms) && pg.doc.classrooms.length)) { const cal = calendar.classesKept() || { classes: [] };
    const from = (Array.isArray(mn.classrooms) && mn.classrooms.length) ? mn.classrooms : cal.classes;
    setSetting('program', Object.assign({}, pg.doc, { classrooms: from.slice() })); }
  const places = (Array.isArray(pg.doc.places) ? pg.doc.places : []).filter(x => x && !/^classroom$/i.test(x));
  calendar.addHiddenSpaces(places);
  setSetting('onelists', { at: new Date().toISOString(), differences });
  log('One list of classes, small groups and spaces.', differences.length, 'differences kept for the director');
}]);
const PLAN_KINDS = ['classroom', 'individual', 'smallgroup'];
function linkPlansToObservations() {
  const ns = []; for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d) continue; const bit = String(d.noticed || '').replace(/\s+/g, ' ').trim().slice(0, 50); if (bit.length >= 20) ns.push([id, bit]); }
  let n = 0;
  for (const [pid, r] of store.recs.plans) {
    const p = r && !r.deleted && r.doc; if (!p || p.id === 'example' || !PLAN_KINDS.includes(p.type)) continue;
    const text = Object.values(p.fields || {}).map(v => String(v || '').replace(/\s+/g, ' ')).join('\n'); if (!text.trim()) continue;
    const have = new Set(p.noticeAdded || []); const add = ns.filter(([id, bit]) => !have.has(id) && text.includes(bit)).map(([id]) => id);
    if (!add.length) continue;
    p.noticeAdded = [...have, ...add]; p.noticeUsed = [...new Set([...(p.noticeUsed || []), ...add])];
    noteChange('plans', pid); scheduleSave('plans', pid); n++;
  }
  if (n) log('Plans linked to the observations written in them,', n);
}

/* The Family Summary, the one page a family keeps from a conference. TREE drafts it the day before the conference from
   the educators' own words on the form, as the Transition summary's family copy is written. Another child is a friend,
   the educators' DRDP words stay, since they make learning visible, and a sentence written for the educator, such as
   one saying what the documentation does not show, is left out too. The educator reads and changes it before it prints. */
const FOR_EDUCATOR = /\b(does not|doesn't|did not|do not) (say|show|tell)\b|\bnot clear (whether|if)\b|\bunclear (whether|if)\b|\bto confirm\b|\bneeds? confirming\b|\b(an|the) educators? (could|might|may|should) (check|confirm|add|note|look)\b|\bcheck with\b|\bwould (show|confirm|need)\b|\bmore evidence\b|\bnext (level|step) (would|could)\b/i;
// the family's copy reads as plain sentences. TREE's evidence notes, such as (a friend took..., Oct 14, 2026) or a line
// ending in a date, are for the educators and are left out, a bullet becomes its own sentence, an ellipsis ends one, and
// a stop is never followed by a comma
const MONTHS_RE = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.? \\d{1,2},? \\d{4}';
const famPlain = t => String(t || '')
  .replace(new RegExp('\\s*\\([^()]*,\\s*' + MONTHS_RE + '\\)', 'g'), '')
  .split('\n').map(l => l.replace(/^\s*(?:[-•*·]|\d+[.)])\s+/, '').trim()).filter(l => l && !new RegExp('(?:\\.\\.\\.|…),\\s*' + MONTHS_RE + '\\s*$').test(l))
  .map(l => /[.!?"”)]$/.test(l) ? l : l + '.').join('\n')
  .replace(/(?:\.{2,}|…)/g, '.').replace(/([a-z]{2,}[.!?])\s*,+/g, '$1').replace(/,\s*([.!?])/g, '$1').replace(/([.!?])\1+/g, '$1').replace(/[ \t]{2,}/g, ' ').replace(/([.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase()).trim();
const forPrint = t => String(t || '').split('\n').map(l => l.split(/(?<=[.!?])\s+/).filter(x => !FOR_EDUCATOR.test(x)).join(' ')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
// educator for teacher in our own words, never inside a child's quoted words, which stay exactly as they were said
const educatorWord = t => String(t || '').split(/("[^"]*"|“[^”]*”)/).map((part, i) => i % 2 ? part : part.replace(/\b([Tt])eachers?\b/g, m => (m[0] === 'T' ? 'E' : 'e') + 'ducator' + (/s$/.test(m) ? 's' : ''))).join('');
const FAM_AREAS = [['approaches', 'Curiosity and staying with what matters to them'], ['social', 'Friends, feelings and getting along'], ['language', 'Talking, listening and stories'], ['cognition', 'Wondering, counting and solving problems'], ['physical', 'Moving, growing and caring for their body']];
function familySummaryDraft(cf, child) {
  const fam = require('./family.js'); const all = [...store.recs.children.values()].filter(r => r && !r.deleted && r.doc).map(r => Object.assign({ id: r.doc.id }, r.doc));
  const f = cf.fields || {};
  // a short form of another child's name, such as the first letters of it, reads as a friend too, and TREE's own count of
  // who a child is seen with, such as a friend S (18), is left for the educators
  const others = all.filter(c => c && c.id !== child.id && c.first).map(c => String(c.first));
  // only a short form, two to four letters, that is no everyday word, month, class, group or educator's name
  const L = oneLists(); const keep = new Set([...(L.classrooms || []), ...(L.groups || []).flatMap(g => [g.name, g.educator]), ...(L.educators || []).map(e => e && (e.name || e)), 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'The', 'They', 'She', 'Her', 'His', 'And', 'But', 'Then', 'When', 'With'].filter(Boolean).flatMap(x => String(x).split(/\s+/)));
  const prefix = t => String(t || '').replace(/\b([A-Z][a-z]{1,3})\b/g, (m, w, at, str) => { const start = !str.slice(0, at).trim() || /[.!?]["”]?\s*$|\n\s*$/.test(str.slice(0, at)); if (start || w === child.first || keep.has(w) || fam.EVERYDAY.has(w.toLowerCase()) || fam.NEVER_NAMES.has(w)) return m; return others.some(o => o !== w && o.startsWith(w) && o.length > w.length) ? 'a friend' : m; });
  const counts = t => String(t || '').split(/(?<=[.!?])\s+/).filter(x => !/\(\d+\)/.test(x) && !/^In observations together/i.test(x)).join(' ');
  // our words for families, educator for teacher, and sentences joined with stops in place of dashes and colons
  const ours = t => educatorWord(t).replace(/\s*[—–]\s*|\s+-\s+/g, ', ').replace(/(\w):\s+/g, '$1. ').replace(/;\s*/g, '. ');
  const clean = t => famPlain(prefix(fam.withoutOthers(forPrint(counts(ours(famPlain(t)))), child, all)));
  // a short highlight is the first two sentences of the educators' own words
  const short = (t, n) => { const ss = clean(t).replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter(x => x && x.trim().split(/\s+/).length > 1); return ss.slice(0, n || 2).join(' '); };
  const g = oneLists().groups.find(x => x.name === child.group && (!x.room || !child.classroom || x.room === child.classroom)) || null;
  return { draftedAt: Date.now(), draftedBy: 'TREE', readAt: 0, readBy: '', plain: true,
    parts: { returns: short(f.interests, 2), friends: [g ? `${child.first} is in the ${g.name} group${g.educator ? ' with ' + g.educator : ''}.` : '', short(f.friends, 2)].filter(Boolean).join(' '),
      areas: Object.fromEntries(FAM_AREAS.map(([k]) => [k, short(f[k], 2)])), strengths: short(f.strengths, 2), goals: clean(f.goals), nextSteps: clean(f.nextSteps) } };
}
/* the draft reads in complete sentences for the family. The quick model rewrites each part from the educators' own words
   only, in short warm sentences, with nothing added, no rating and no other child's name. What it gives back is cleaned
   again the same way, and a part it cannot rewrite keeps the draft's words for the educator to finish. Each part tells the
   family why the moment matters for the child's growth, in plain words with the professional term beside them, never
   describing a photo or the documentation and never naming a DRDP measure or level (November 9, 2026). */
async function familySummarySentences(fs, child) {
  if (!fs || !fs.parts || !anthropicKey()) return fs;
  const P = fs.parts; const first = String(child.first || 'your child');
  // the group line TREE writes itself stays as it is, ahead of the friends the educators named
  const groupLine = (String(P.friends || '').match(/^[^.]* is in the [^.]* group[^.]*\./) || [''])[0];
  const parts = { returns: P.returns, friends: String(P.friends || '').slice(groupLine.length).trim(), strengths: P.strengths, goals: P.goals, nextSteps: P.nextSteps, ...Object.fromEntries(Object.entries(P.areas || {}).map(([k, v]) => ['area_' + k, v])) };
  const keys = Object.keys(parts).filter(k => String(parts[k] || '').trim()); if (!keys.length) return fs;
  const prompt = `These are an educator's short notes about a preschool child named ${first}, for a one page summary the family takes home after a conference. Rewrite each note for the family as two or three warm sentences that tell them why this matters for ${first}'s growth. Name the moment in a few words only, as an anchor, and spend the sentences on what it shows about how ${first} is learning and developing and why that matters at this age. Give each idea in plain everyday words with the professional term beside it in parentheses, such as working with a friend toward a shared idea (cooperative play). Never describe what is in a photo or the documentation, never say the photo or the documentation, and never restate the obvious. The notes may name a DRDP measure. Use what that measure means to explain the why, and never write the measure's name or a level name such as Building Middle. Keep any words the child said exactly as quoted, when they help show the why. Use only what each note and its measure tell you. Invent no events. Never rate, score or compare the child. Never name another child. Keep "a friend" and "friends" as they are. Write in the present tense where you can. Use no colons, no dashes, no semicolons, no lists, no analogies and no apologies. Say educator, never teacher. Answer only with JSON with the same keys and the rewritten text as each value.
${JSON.stringify(Object.fromEntries(keys.map(k => [k, String(parts[k]).slice(0, 1200)])))}`;
  let out = null;
  // room for every part to be written out in full, so the answer is never cut off before it ends
  try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 6000 }); if (res.status !== 200) return Object.assign({}, fs, { turnedAway: true });
    const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    if (m.stop_reason === 'max_tokens') { log('The Family Summary answer ran out of room'); return fs; }
    out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { log('The Family Summary could not be set in sentences', e.message); return fs; }
  const fam = require('./family.js'); const all = [...store.recs.children.values()].filter(r => r && !r.deleted && r.doc).map(r => Object.assign({ id: r.doc.id }, r.doc));
  // a DRDP level name the answer still carries, with an Under the measure opener, is left for the educators
  const LVL = '(?:Responding|Exploring|Building|Integrating) (?:Earlier|Middle|Later)';
  // a sentence naming a measure and level, or describing the photo or the documentation, was written for the educators
  const forFamily = t => String(t || '').split(/(?<=[.!?])\s+/).filter(x => !new RegExp('\\bat (?:the )?' + LVL).test(x) && !/^In the photo\b|\bthe (?:photo|picture|documentation) (?:says|shows|notes)\b|\b(?:photo|documentation) (?:says|shows|notes)\b/i.test(x)).join(' ');
  const noLevels = t => forFamily(String(t || '').replace(new RegExp('(^|[.!?]\\s+)Under [^.]*?,\\s*at ' + LVL + ',\\s*', 'g'), '$1').replace(new RegExp(',\\s*at (?:the )?' + LVL + '(?: level)?(?=,|[.!?])', 'g'), '').replace(/(^|[.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase()));
  const tidy = t => famPlain(fam.withoutOthers(forPrint(educatorWord(noLevels(t)).replace(/\s*[—–]\s*/g, ', ').replace(/;\s*/g, '. ').replace(/:\s+/g, '. ').replace(/\s+/g, ' ').trim().replace(/([.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase())), child, all));
  const got = k => (out && typeof out[k] === 'string' && out[k].trim()) ? tidy(out[k]).slice(0, 1500) : parts[k];
  const areas = Object.fromEntries(Object.keys(P.areas || {}).map(k => [k, String(P.areas[k] || '').trim() ? got('area_' + k) : P.areas[k]]));
  const fr = String(parts.friends || '').trim() ? got('friends') : '';
  return Object.assign({}, fs, { sentences: true, parts: Object.assign({}, P, { returns: got('returns'), friends: [groupLine, fr].filter(Boolean).join(' '), strengths: got('strengths'), goals: got('goals'), nextSteps: got('nextSteps'), areas }) });
}
// setting a draft in sentences is tried a few times, since a busy moment can turn one request away
// it is asked again only when the request was turned away unanswered (a busy moment). An answer that came back but could
// not be read is never asked again on its own, since each try is billed; the draft keeps the educators' notes and
// Draft again in TREE asks once more
async function sentencesOf(d, child) { for (let i = 0; i < 3; i++) { let out = null; try { out = await familySummarySentences(d, child); } catch (e) { return d; } if (out && out.sentences) return out; if (!out || !out.turnedAway || !anthropicKey()) break; await new Promise(ok => setTimeout(ok, 4000 * (i + 1))); } return d; }
async function draftFamilySummary(cf, child) { return sentencesOf(familySummaryDraft(cf, child), child); }
/* every Family Summary is set in full sentences. Drafts wait in a line and are rewritten one at a time, so a morning of
   conferences never asks all at once, and a draft no educator has read or changed yet that is still in note form is
   set in sentences on the next round */
const sentenceLine = []; let sentenceBusy = false;
// a summary is set into sentences on its own once. If that does not work it waits in note form for the educator or
// director, who can choose Draft again
const sentenceTries = new Map();
function queueSentences(id) { const t = sentenceTries.get(id) || { n: 0, at: 0 }; if (t.n >= 1) return; if (!sentenceLine.includes(id)) { sentenceTries.set(id, { n: t.n + 1, at: Date.now() }); sentenceLine.push(id); } runSentences(); }
async function runSentences() {
  if (sentenceBusy) return; sentenceBusy = true;
  try { while (sentenceLine.length) { const id = sentenceLine.shift(); const r = store.recs.conferences.get(id); const cf = r && !r.deleted && r.doc; const fs = cf && cf.familySummary;
      if (!fs || fs.sentences || fs.autoTried || fs.readAt || fs.editedAt) continue;
      const k = store.recs.children.get(cf.childId); const child = k && !k.deleted && k.doc; if (!child) continue;
      const d = await sentencesOf(fs, Object.assign({ id: cf.childId }, child)); const r2 = store.recs.conferences.get(id);
      if (!r2 || !r2.doc || r2.doc.familySummary !== fs) continue;
      // a try that did not work is noted on the summary itself, so a restart of TREE never tries it again on its own
      if (!d.sentences) { r2.doc.familySummary = Object.assign({}, fs, { autoTried: Date.now() }); r2.local = true; noteChange('conferences', id); scheduleSave('conferences', id); continue; }
      r2.doc.familySummary = d; r2.doc.updatedAt = new Date().toISOString(); r2.local = true; noteChange('conferences', id); scheduleSave('conferences', id);
      await new Promise(ok => setTimeout(ok, 1500)); } }
  finally { sentenceBusy = false; }
}
// each morning and when TREE starts, a conference tomorrow or today with no Family Summary gets its draft
// a Family Summary drafted before its sentences were kept plain is tidied once, the educator's own changes included,
// since the tidy only takes out evidence notes, bullet marks and a comma after a stop
function tidyFamilySummaries() {
  let n = 0;
  for (const [id, r] of store.recs.conferences) { const fs = r && !r.deleted && r.doc && r.doc.familySummary; if (!fs || !fs.parts || fs.plain) continue;
    const P = fs.parts; const fix = v => typeof v === 'string' ? famPlain(v) : v;
    r.doc.familySummary = Object.assign({}, fs, { plain: true, parts: Object.assign({}, P, { returns: fix(P.returns), friends: fix(P.friends), strengths: fix(P.strengths), goals: fix(P.goals), nextSteps: fix(P.nextSteps), areas: Object.fromEntries(Object.entries(P.areas || {}).map(([k, v]) => [k, fix(v)])) }) });
    r.local = true; noteChange('conferences', id); scheduleSave('conferences', id); n++; }
  if (n) log('Family Summaries tidied,', n);
}
function draftFamilySummaries() {
  if (!store.ready) return; try { tidyFamilySummaries(); } catch (e) { log('Family Summaries could not be tidied', e.message); } const t = laDayOf(Date.now()), t1 = laDayOf(Date.now() + 864e5); let n = 0;
  for (const [id, r] of store.recs.conferences) { const cf = r && !r.deleted && r.doc; if (!cf || !cf.confDate || (cf.confDate !== t && cf.confDate !== t1) || cf.familySummary || cf.status === 'complete') continue;
    const k = store.recs.children.get(cf.childId); const child = k && !k.deleted && k.doc; if (!child || child.status === 'withdrawn') continue;
    cf.familySummary = familySummaryDraft(cf, Object.assign({ id: cf.childId }, child)); r.local = true; noteChange('conferences', id); scheduleSave('conferences', id); n++;
    // then set in complete sentences, unless an educator has read or changed it in the meantime
    queueSentences(id); }
  // a draft still in note form, not yet read or changed, waits its turn to be set in sentences
  // only for a conference still to come, so an old one is never retried
  for (const [id, r] of store.recs.conferences) { const fs = r && !r.deleted && r.doc && r.doc.familySummary; if (fs && fs.parts && !fs.sentences && !fs.autoTried && !fs.readAt && !fs.editedAt && r.doc.status !== 'complete' && (!r.doc.confDate || r.doc.confDate >= t)) queueSentences(id); }
  if (n) log('Family Summaries drafted for tomorrow\'s conferences,', n);
}
setInterval(() => { try { draftFamilySummaries(); } catch (e) { log('Family Summaries could not be drafted', e.message); } }, 60 * 60e3).unref();
// what the director's Records to tidy holds, worked out from the records the server has, kept a few minutes
let tidyCache = null;
const planOrObs = id => [store.recs.plans.get(id), store.recs.notices.get(id)].some(r => r && !r.deleted && r.doc);
function tidyList() {
  if (tidyCache && Date.now() - tidyCache.at < 5 * 60e3) return tidyCache.out;
  const live = kind => [...store.recs[kind].values()].filter(r => r && !r.deleted && r.doc).map(r => r.doc);
  const kidName = id => { const r = store.recs.children.get(id); const c = r && !r.deleted && r.doc; return c ? [c.first, c.last].filter(Boolean).join(' ') : 'A child no longer in TREE'; };
  const drdp = [], threads = [], photos = [];
  for (const n of live('notices')) for (const it of ((n.drdp && n.drdp.items) || [])) if (it && it.childId && !(n.children || []).includes(it.childId))
    drdp.push({ notice: n.id, item: it.id, code: it.code || '', child: it.childId, childName: kidName(it.childId), classroom: n.classroom || '', noticed: String(n.noticed || '').slice(0, 160), on: (n.children || []).map(kidName) });
  for (const t of live('threads')) for (const e of (t.evidence || [])) if (e && e.planId && !planOrObs(e.planId))
    threads.push({ thread: t.id, name: t.name || '', planId: e.planId, week: e.week || '', text: String(e.text || '').slice(0, 160) });
  // a photo counts as linked when any record, the educators' records and the calendar included, names its file
  let blob = '';
  try { const parts = []; for (const m of Object.values(store.recs)) for (const r of m.values()) if (r && !r.deleted && r.doc) parts.push(JSON.stringify(r.doc));
    for (const d of Object.values(calendar.dump())) parts.push(JSON.stringify(d)); for (const d of Object.values(staff.dump())) parts.push(typeof d === 'string' ? d : JSON.stringify(d)); blob = parts.join('\n'); } catch (e) { blob = null; }
  const keep = settingDoc('tidy').keep || {};
  /* A photo is listed only when it may be missing from an observation TREE can name. A photo kept from the observation
     form carries a name made from the observation it was picked for and who kept it, so TREE finds that observation, and
     lists the photo only while the observation is still here and has no photo. Expected leftovers stay off the list and
     stay in the tree@ Drive, never deleted, such as a photo picked on a form that was never kept, earlier pictures of a
     remade Instagram post, a small copy, and a photo replaced on an observation or from one that was removed. */
  const byHash = new Map();
  for (const n of live('notices')) for (const who of new Set([n.by, n.createdByName, n.updatedByName, n.editedBy].filter(Boolean)))
    byHash.set(crypto.createHash('sha256').update(nameKey(who) + '|' + n.id + '.photo').digest('hex').slice(0, 12), n);
  if (blob != null) for (const [id, o] of store.originals) {
    if (!o || !o.drive || !/-moment-photo\.jpe?g$/i.test(id) || keep[id] || blob.includes(id)) continue;
    const n = byHash.get(id.slice(0, 12)); if (!n || (n.photo && n.photo.id)) continue;
    photos.push({ id, size: Number(o.size) || 0, notice: n.id, day: n.day || (n.at ? new Date(n.at).toISOString().slice(0, 10) : ''), by: n.by || '', classroom: n.classroom || '', noticed: String(n.noticed || '').slice(0, 160) });
  }
  photos.sort((a, b) => String(b.day).localeCompare(String(a.day)) || a.id.localeCompare(b.id));
  const out = { drdp, threads, photos, kept: Object.keys(keep).length };
  tidyCache = { at: Date.now(), out }; return out;
}

// one bundle of every record, built once from what the server holds. Each file keeps its path in the records repository,
// so tools/restore-backup.js can write the set back as it was.
let lastBackup = null;
function backupBundle(saved) {
  const files = {}, counts = {};
  for (const [kind, m] of Object.entries(store.recs)) { let n = 0; for (const [id, r] of m) { if (!r || r.deleted || !r.doc) continue; files[`${kind}/${id}.json`] = r.doc; n++; } counts[kind] = n; }
  let cal = 0; try { for (const [p, d] of Object.entries(calendar.dump())) { files[p] = d; cal++; } } catch (e) { log('The calendar could not be added to the backup', e.message); }
  counts.calendar = cal;
  let st = 0; try { for (const [p, d] of Object.entries(staff.dump())) { files[p] = d; st++; } } catch (e) { log('Educator records could not be added to the backup', e.message); }
  counts.staff = st;
  if (DRDP_DESC) { files[DRDP_PATH] = DRDP_DESC; counts.drdp = 1; }
  // who is the director and the office holds names only, never a passcode, so it comes back with a restore
  if (roles.directors.length || roles.office.length) { files[ROLES_PATH] = { note: 'Who TREE treats as the director and as the office. Kept here in the private records so no name is in TREE\'s public code.', directors: roles.directors, office: roles.office }; counts.roles = 1; }
  const photos = [...store.originals.entries()].map(([id, o]) => Object.assign({ id, size: Number(o.size) || 0 }, o.drive ? { drive: o.drive, ref: o.ref } : { path: o.path }));
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  return { manifest: { kind: 'TREE backup', date: day, at: new Date().toISOString(), version: process.env.RENDER_GIT_COMMIT || 'unknown', repo: RECORDS_REPO, branch: store.branch, files: Object.keys(files).length, counts, savedFirst: saved,
      photos: { total: photos.length, inDrive: photos.filter(p => p.drive).length, list: photos },
      left: 'Sign-ins, access/accounts.json, are not in the backup because they hold passcodes. The director and office names, access/roles.json, are. Photos are listed by id and Drive id, and the photo files stay in Google Drive and the records.' }, files };
}
/* Settling after a start (November 17, 2026). For a few minutes after a change goes live the server this one replaced is
   still running and saving. Twelve minutes after this one has read the records, they are read again from GitHub, and
   only then do the nightly passes run, so readings the earlier server finished are found and not paid for twice. A
   check GitHub turns away is tried again five minutes later. */
const SETTLE_MS = Number(process.env.SETTLE_MS) || 12 * 60000;
function settleSoon(wait) {
  if (store.settleTimer) return;
  store.settleTimer = setTimeout(async () => { store.settleTimer = null;
    let ok = false; try { ok = await recheckRecords(); } catch (e) { log('Could not read the records again', e.message); }
    if (ok) { store.settledAt = Date.now(); log('Records read again after the start, so the nightly passes can run'); } else settleSoon(5 * 60000);
  }, wait == null ? SETTLE_MS : wait);
  if (store.settleTimer.unref) store.settleTimer.unref();
}
async function recheckRecords() {
  const tree = await gh('GET', `/repos/${RECORDS_REPO}/git/trees/${encodeURIComponent(store.branch)}?recursive=1&fresh=${Date.now()}`);
  if (tree.status !== 200) return false;
  let n = 0;
  for (const f of (tree.json.tree || [])) {
    const m = f.type === 'blob' && f.path.match(KIND_RE); if (!m) continue;
    const rec = store.recs[m[1]].get(m[2]);
    if (rec && (rec.local || rec.sha === f.sha || rec.deleted)) continue;   // changed here since the start, or already the same
    const b = await gh('GET', `/repos/${RECORDS_REPO}/git/blobs/${f.sha}`); if (b.status !== 200) continue;
    // a change made here while GitHub was answering is newer than what GitHub holds, so it stays
    const now = store.recs[m[1]].get(m[2]); if (now && (now.local || now.deleted || now !== rec)) continue;
    try { const doc = JSON.parse(Buffer.from(b.json.content, 'base64').toString('utf8')); store.recs[m[1]].set(m[2], { doc, sha: f.sha, path: f.path }); noteChange(m[1], m[2]); n++; } catch (e) {}
  }
  if (n) log('Read', n, 'records again that changed while the server was starting');
  // photos kept by the server this one replaced, while this one was starting, are found by their markers too
  let ph = 0;
  for (const f of (tree.json.tree || [])) {
    if (f.type !== 'blob') continue;
    const r = f.path.match(/^photos\/([^~/]+)~/); if (r && !store.originals.has(r[1]) && photosDrive.seen(f.path)) { ph++; continue; }
    const o = f.path.match(/^originals\/([^/]+)$/); if (o && !store.originals.has(o[1])) { store.originals.set(o[1], { path: f.path, sha: f.sha, size: f.size }); ph++; }
  }
  if (ph) log('Found', ph, 'photos kept while the server was starting');
  // a full listing also lists any photo folder the start could not
  if (!tree.json.truncated && (store.unlisted || []).length) { log('Listed', store.unlisted.join(' and '), 'with the records'); store.unlisted = []; }
  if (store.partial) {
    const unread = (tree.json.tree || []).filter(f => { const m = f.type === 'blob' && f.path.match(KIND_RE); return m && !store.recs[m[1]].has(m[2]); });
    if (!unread.length) { store.partial = false; log('Every record is read now, so the one-time steps can run'); runOnce(); }
  }
  return true;
}

/* ---------- FEED orders, for the Farm to School grant ----------
   Each confirmation becomes a record under grant/, one per order, with every item, its producer, unit, price and
   quantity. Bins are counted as food for student education and everything else as food for meals, which the director
   can change line by line. An order kept again keeps those choices. */
const { parseOrder, textOf } = require('./feed-order.js');
const orderQueue = []; let ordersRunning = false;
async function runOrders() {
  if (ordersRunning) return; ordersRunning = true;
  try { while (orderQueue.length) { const j = orderQueue.shift(); try { const r = await readOrderPart(j.part, j.by); log(r.doc ? 'Order kept, ' + r.doc.id + (r.doc.review ? ', waiting to be checked' : '') : r.skip ? 'Not an order, ' + j.part.name.slice(0, 80) + '. ' + r.skip : 'Order could not be read, ' + j.part.name.slice(0, 80) + '. ' + r.error); } catch (e) { log('Order could not be read,', e.message); } } }
  finally { ordersRunning = false; }
}
// FEED's confirmations and invoices are read exactly. Any other vendor's order is read by Claude and waits for the
// director to check it on the grant page before it is trusted.
async function readOrderPart(part, by) {
  const raw = typeof part.raw === 'string' ? part.raw : '';
  if (raw && /FEED Cooperative/i.test(raw.slice(0, 200000) + (part.subject || ''))) { const r = keepOrder(raw, by); if (!r.error) return r; }
  if (!anthropicKey()) return { error: 'Reading orders is not set up yet, so only FEED orders can be read.' };
  let content;
  if (part.data && /pdf/i.test(part.type + part.name)) content = [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: part.data } }];
  else if (part.data && /^image\//i.test(part.type)) content = [{ type: 'image', source: { type: 'base64', media_type: part.type, data: part.data } }];
  else { const text = textOf(raw).slice(0, 40000); if (text.length < 40) return { skip: 'It was empty.' }; content = [{ type: 'text', text }]; }
  content.push({ type: 'text', text: `The director of a California preschool forwarded this for its Farm to School grant records. If it is an order, invoice or receipt for food the school bought, read it. If it is anything else, such as a shipping notice, a newsletter, a marketing email or a message, return {"order": false, "why": "a few words"}.
For an order, return a JSON object with "order": true, "vendor", who sold it, "number", the order or invoice number, "date", the delivery or invoice date as YYYY-MM-DD, "items", an array of objects with "item", "producer", the farm or company that grew or made it when the document names one, otherwise the vendor, "unit", "qty" as a number, "price" as a number and "total" as a number, and then "subtotal", "delivery" and "total" as numbers.
Copy names and numbers exactly as written. Never invent a number, and use null when one is missing. Leave taxes, delivery and fees out of the items. Return only the JSON.` });
  const r = await askClaude(content, true);
  if (r.status !== 200) { log('Order reading answered', r.status); return { error: 'The order could not be read just now.' }; }
  let o; try { const t = (JSON.parse(r.text).content || []).filter(x => x.type === 'text').map(x => x.text).join(''); o = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch (e) { return { error: 'The answer could not be read.' }; }
  if (!o || o.order === false) return { skip: String((o && o.why) || '') };
  const items = (Array.isArray(o.items) ? o.items : []).filter(x => x && x.item).map(x => ({ item: String(x.item), producer: String(x.producer || o.vendor || ''), unit: String(x.unit || ''), qty: Number(x.qty) || 0, price: x.price == null ? null : Number(x.price), total: x.total == null ? null : Number(x.total), use: 'meals' }));
  if (!items.length) return { skip: 'No food items were found.' };
  const vendor = String(o.vendor || 'Unknown vendor'); const date = /^\d{4}-\d{2}-\d{2}$/.test(o.date || '') ? o.date : '';
  // an order with no date it could read takes the day it was kept, so it still counts, and waits to be checked
  const laToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const slug = vendor.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'vendor';
  const num = String(o.number || '').replace(/[^A-Za-z0-9]+/g, '').slice(0, 30) || crypto.createHash('sha1').update(vendor + date + JSON.stringify(items)).digest('hex').slice(0, 10);
  // a FEED invoice read from a PDF is kept under the same name as its order email, so one order is never counted twice
  const feed = /\bfeed\b/i.test(vendor) && /^\d+$/.test(num);
  const id = feed ? 'order-' + num : 'order-' + slug + '-' + num; const cur = store.recs.grant.get(id); const was = cur && !cur.deleted ? cur.doc : null;
  if (feed && was && was.readBy !== 'Claude') return { doc: was };
  // a line the director already placed, meals or education, keeps that choice when the order is read again
  if (was) { const uses = new Map((was.items || []).map(x => [x.item + '|' + x.unit, x])); items.forEach(x => { const u = uses.get(x.item + '|' + x.unit); if (u) { x.use = u.use || x.use; if (u.useSet) x.useSet = true; if (u.serve) x.serve = u.serve; } }); }
  const fulfilled = date || (was && was.fulfilled) || laToday;
  const reading = { fulfilled, items, subtotal: o.subtotal == null ? null : Number(o.subtotal), delivery: o.delivery == null ? null : Number(o.delivery), total: o.total == null ? null : Number(o.total), distributor: vendor, ...(date ? {} : { noDate: true }) };
  // an order the director already checked keeps its lines, and the new reading waits beside it for the director to choose
  if (was && was.review === false) return keepRevision(id, cur, reading, { order: String(o.number || ''), readBy: 'Claude', from: String(part.name || '').slice(0, 120), by });
  const doc = Object.assign({ id, kind: 'order', order: String(o.number || ''), placed: '' }, reading, { noDate: !date || undefined,
    review: !date || (was ? !!was.review : true), readBy: 'Claude', from: String(part.name || '').slice(0, 120), keptAt: (was && was.keptAt) || Date.now(), keptBy: (was && was.keptBy) || by, updatedByName: by });
  if (!doc.noDate) delete doc.noDate;
  store.recs.grant.set(id, { doc, sha: cur && cur.sha, path: `grant/${id}.json`, local: true });
  noteChange('grant', id); scheduleSave('grant', id);
  return { doc };
}
// the same lines read again change nothing. Different lines are kept as a revision the director uses or sets aside.
const ORDER_FIELDS = ['fulfilled', 'items', 'subtotal', 'delivery', 'total', 'distributor'];
function sameReading(a, b) { const lines = d => JSON.stringify((d.items || []).map(x => [x.item, x.unit, x.producer, Number(x.qty) || 0, x.price == null ? null : Number(x.price), x.total == null ? null : Number(x.total)])); return lines(a) === lines(b) && (a.total == null ? null : Number(a.total)) === (b.total == null ? null : Number(b.total)) && (!b.fulfilled || a.fulfilled === b.fulfilled || b.noDate); }
function keepRevision(id, cur, reading, about) {
  const was = cur.doc;
  if (sameReading(was, reading)) { if (was.revision) { delete was.revision; cur.local = true; noteChange('grant', id); scheduleSave('grant', id); } return { doc: was, same: true }; }
  const revision = {}; for (const k of ORDER_FIELDS) revision[k] = reading[k];
  if (reading.noDate) revision.noDate = true;
  Object.assign(revision, { order: about.order || was.order || '', readBy: about.readBy, from: about.from || '', at: Date.now(), by: about.by });
  was.revision = revision; was.updatedByName = about.by; cur.local = true;
  noteChange('grant', id); scheduleSave('grant', id);
  log('Order', id, 'was already checked, so the new reading waits beside it');
  return { doc: was, revision: true };
}
function keepOrder(raw, by) {
  const o = parseOrder(raw);
  if (!o.order || !o.items.length) return { error: 'This does not look like a FEED order confirmation. No order number or items were found.' };
  const id = 'order-' + o.order; const cur = store.recs.grant.get(id); const was = cur && !cur.deleted ? cur.doc : null;
  const uses = new Map(((was && was.items) || []).map(x => [x.item + '|' + x.unit + '|' + x.producer, x]));
  o.items = o.items.map(x => { const u = uses.get(x.item + '|' + x.unit + '|' + x.producer); return Object.assign(x, { use: (u && u.use) || (/FEED Bin/i.test(x.item) ? 'education' : 'meals') }, u && u.useSet ? { useSet: true } : {}, u && u.serve ? { serve: u.serve } : {}); });
  if (was && was.review === false) { const rd = Object.assign({}, o); if (!rd.fulfilled) rd.fulfilled = was.fulfilled || rd.placed || ''; return keepRevision(id, cur, rd, { order: o.order, readBy: 'FEED', from: '', by }); }
  const doc = Object.assign({ id, kind: 'order' }, o, { keptAt: (was && was.keptAt) || Date.now(), keptBy: (was && was.keptBy) || by, updatedByName: by });
  store.recs.grant.set(id, { doc, sha: cur && cur.sha, path: `grant/${id}.json`, local: true });
  noteChange('grant', id); scheduleSave('grant', id);
  // an older copy of the same order read from its PDF invoice is removed, so the order counts once
  const dup = store.recs.grant.get('order-feed-cooperative-' + o.order);
  if (dup && !dup.deleted) { dup.deleted = true; dup.local = true; noteChange('grant', 'order-feed-cooperative-' + o.order); scheduleSave('grant', 'order-feed-cooperative-' + o.order); log('Removed a second copy of FEED order', o.order); }
  return { doc };
}

/* ---------- the kitchen's week ----------
   Educators see what is coming for lunch and snack, read from the orders kept for the grant, with nothing about money. */
const laDayOf = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const addDay = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const mondayFor = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return addDay(d, -((w + 6) % 7)); };
// "OG Strawberry, Albion" reads "Albion strawberry", and "Melon, Charentais - Savor" reads "Charentais melon, Savor"
function kitchenName(item) {
  let t = String(item || '').replace(/^\s*OG\b\s*/i, '').replace(/\([^)]*\)/g, '').replace(/\b\d+\s*(#|lb|lbs|oz|ct|ea)\b/gi, '').replace(/\s+/g, ' ').trim();
  const [main, dash] = t.split(/\s+-\s+/);
  const [food, ...vars] = String(main || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!food) return { name: t, food: '' };
  const v = vars.join(' ');
  const name = (v ? v + ' ' + food.toLowerCase() : food) + (dash ? ', ' + dash.trim() : '');
  return { name: name.charAt(0).toUpperCase() + name.slice(1), food: food.toLowerCase() };
}
// a week's produce for the kitchen. One food from one farm is one line, so two lettuces from Longer Table Farm read
// Lettuce, Little Gem Green and Little Gem Red. Food bought for education stays with the classes.
function kitchenItemsFor(mon) {
  const items = [];
  for (const [, r] of store.recs.grant) {
    const o = r && !r.deleted && r.doc; if (!o || o.kind !== 'order') continue;
    const day = o.fulfilled || ''; if (!(day >= mon && day <= addDay(mon, 6))) continue;
    for (const x of o.items || []) {
      if (x.use === 'education' || /FEED\s*Bin/i.test(x.item || '') || /^feed cooperative/i.test(String(x.producer || '').trim()) || /\bbox\b/i.test(x.item || '')) continue;
      const k = kitchenName(x.item); if (!k.name) continue;
      const farm = String(x.producer || '').trim();
      // how the kitchen serves it, a side dish, cooked into a dish, or both, once the director has said
      const serve = x.serve && typeof x.serve === 'object' ? Object.assign({ side: !!x.serve.side, cooked: !!x.serve.cooked }, typeof x.serve.dish === 'string' && x.serve.dish ? { dish: x.serve.dish } : {}) : null;
      const have = items.find(y => y.food === k.food && y.farm === farm);
      if (!have) items.push(Object.assign({ name: k.name, names: [k.name], food: k.food, farm, day }, serve ? { serve } : {}));
      else { if (!have.names.includes(k.name)) have.names.push(k.name); if (serve) have.serve = Object.assign({ side: !!(have.serve && have.serve.side) || serve.side, cooked: !!(have.serve && have.serve.cooked) || serve.cooked }, (have.serve && have.serve.dish) || serve.dish ? { dish: (have.serve && have.serve.dish) || serve.dish } : {}); }
    }
  }
  for (const it of items) if (it.names.length > 1) {
    const re = new RegExp('\\s*\\b' + it.food.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 's?\\b', 'i');
    const kinds = it.names.map(n => n.replace(re, '').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim()).filter(Boolean);
    it.name = it.food[0].toUpperCase() + it.food.slice(1) + (kinds.length ? ', ' + (kinds.length < 2 ? kinds[0] : kinds.slice(0, -1).join(', ') + ' and ' + kinds[kinds.length - 1]) : '');
  }
  items.sort((a, b) => a.food.localeCompare(b.food) || a.name.localeCompare(b.name));
  return items;
}
function kitchenWeeks() {
  const mon = mondayFor(laDayOf(Date.now()));
  return [mon, addDay(mon, 7)].map(m => ({ monday: m, items: kitchenItemsFor(m).map(({ names, ...it }) => it) }));
}

/* ---------- DRDP (2025) definitions and level descriptors ----------
   The official wording of each measure, read from the DRDP (2025) Infant and Toddler View and Preschool Transitional
   Kindergarten View, the editions of August 20, 2026. It is kept in the private records, never in the page, and added to
   a DRDP request here. */
const DRDP_PATH = 'drdp/descriptors.json';
let drdpSha = '', DRDP_DESC = null;
// One line of the stored wording left out the example characters the state's instrument of August 20, 2026 carries. Every
// other definition and level was compared with that instrument line by line on November 14, 2026 and matches.
function drdpStateWording(d) { try { const m = d && d.ptk && d.ptk['FLD 5'] && d.ptk['FLD 5'].levels; if (m && typeof m.BM === 'string') m.BM = m.BM.replace('Identifies some characters by meaning', 'Identifies some characters (e.g., 山; 火) by meaning'); } catch (e) {} }
const DRDP_LV = { RE: 'Responding Earlier', RL: 'Responding Later', EE: 'Exploring Earlier', EM: 'Exploring Middle', EL: 'Exploring Later', BE: 'Building Earlier', BM: 'Building Middle', BL: 'Building Later', IE: 'Integrating Earlier', IM: 'Integrating Middle', IL: 'Integrating Later' };
async function loadDrdp() {
  if (!drdpSha) { DRDP_DESC = null; log('No DRDP descriptors in the records, so DRDP requests go without the official wording'); return; }
  const take = (text, how) => { const d = JSON.parse(text); drdpStateWording(d); DRDP_DESC = d; drdpFails = 0; drdpRetryAt = 0; clearTimeout(drdpTimer); log('DRDP descriptors loaded' + how + ',', Object.keys(d.ptk || {}).length, 'preschool and', Object.keys(d.it || {}).length, 'infant and toddler measures'); };
  let why = '', resetAt = 0;
  try {
    const b = await gh('GET', `/repos/${RECORDS_REPO}/git/blobs/${drdpSha}`);
    if (b.status === 200 && b.json && typeof b.json.content === 'string') { take(Buffer.from(b.json.content, 'base64').toString('utf8'), ''); return; }
    why = 'GitHub answered ' + b.status;
    // a spent allowance says when it comes back, so the next try waits for that rather than a fixed time
    if (isRateLimit(b)) { const h = b.headers || {}; resetAt = h['retry-after'] ? Date.now() + Number(h['retry-after']) * 1000 : Number(h['x-ratelimit-reset']) * 1000 || 0; }
  } catch (e) { why = e.message; }
  /* When GitHub refuses the ordinary read, most often because the hourly allowance is spent after a restart, the
     wording is read through GraphQL, which has an allowance of its own, the way the records are. Until November 13,
     2026 the wording stayed unread for up to an hour after a restart, and DRDP readings went without it. */
  try { const t = (await gqlTexts([drdpSha])).get(drdpSha); if (t) { take(t, ' through GraphQL'); return; } why += ', and GraphQL gave nothing'; }
  catch (e) { why += ', and ' + e.message; }
  DRDP_DESC = null;
  const wait = resetAt > Date.now() ? Math.min(Math.max(resetAt - Date.now() + 5000, 60e3), 60 * 60e3) : [2, 5, 10][Math.min(drdpFails, 2)] * 60e3;
  drdpRetryAt = Date.now() + wait; drdpFails++;
  // the next try comes by itself, so the wording is ready before the next reading asks for it
  clearTimeout(drdpTimer); drdpTimer = setTimeout(() => { ensureDrdp().catch(() => {}); }, wait + 1000); if (drdpTimer.unref) drdpTimer.unref();
  log('Could not read the DRDP descriptors, trying again in', Math.round(wait / 60e3), 'minutes,', why);
}
// descriptors that could not be read at the start are read again by themselves after a wait, or sooner if a reading needs them
let drdpFails = 0, drdpRetryAt = 0, drdpLoading = null, drdpTimer = null;
async function ensureDrdp() {
  if (DRDP_DESC || !drdpSha || Date.now() < drdpRetryAt) return;
  if (!drdpLoading) drdpLoading = loadDrdp().finally(() => { drdpLoading = null; });
  await drdpLoading;
}
// the records hold the official wording but it is not read yet, so a DRDP reading now would go without it
const drdpWaiting = () => !!drdpSha && !DRDP_DESC;
function drdpBlock(view, codes) {
  const v = DRDP_DESC && DRDP_DESC[view]; if (!v) return '';
  const want = Array.isArray(codes) && codes.length ? new Set(codes.map(String)) : null;
  const label = view === 'it' ? 'Infant and Toddler View' : 'Preschool Transitional Kindergarten View';
  let out = `Official DRDP (2025) ${label}. For each measure, its definition and the descriptor of each developmental level it uses, earliest to latest, word for word from the instrument.\n`;
  for (const [code, m] of Object.entries(v)) {
    if (want && !want.has(code)) continue;
    out += `\n${code} ${m.name}. ${m.def}\n` + Object.entries(m.levels).map(([k, d]) => `  ${DRDP_LV[k] || k}: ${d}`).join('\n') + '\n';
  }
  return out;
}

// Saving to GitHub. Each file is saved by one chain at a time, and quick edits are gathered.
const chains = new Map(); const timers = new Map(); const dirtyPaths = new Map(); const failingSince = new Map();
function saveWarn() { const now = Date.now(); for (const t of failingSince.values()) if (now - t > 90000) return SAVE_WAIT; return ''; }
// a record still changing is saved at least once a minute, since the quiet seconds may never come
const firstDirty = new Map(); const LONGEST_WAIT_MS = Math.max(FLUSH_DELAY_MS, 60000);
function scheduleSave(kind, id) {
  const path = `${kind}/${id}.json`; dirtyPaths.set(path, { kind, id });
  if (!firstDirty.has(path)) firstDirty.set(path, Date.now());
  clearTimeout(timers.get(path));
  const wait = Math.max(0, Math.min(FLUSH_DELAY_MS, firstDirty.get(path) + LONGEST_WAIT_MS - Date.now()));
  timers.set(path, setTimeout(() => flushPath(path), wait));
}
function flushPath(path) {
  clearTimeout(timers.get(path)); timers.delete(path); firstDirty.delete(path);
  const item = dirtyPaths.get(path); if (!item) return chains.get(path) || Promise.resolve();
  dirtyPaths.delete(path);
  const run = (chains.get(path) || Promise.resolve()).then(() => writeFile(item.kind, item.id)).then(() => { const since = failingSince.get(path); if (since) log('Save written after earlier failures', path, 'after', Math.max(1, Math.round((Date.now() - since) / 60000)), 'minutes'); failingSince.delete(path); }, e => {
    log('Save failed', path, e.message); if (!failingSince.has(path)) failingSince.set(path, Date.now());
    if (!dirtyPaths.has(path)) dirtyPaths.set(path, item);
    if (!stopping) { clearTimeout(timers.get(path)); timers.set(path, setTimeout(() => flushPath(path), 30000)); } });
  chains.set(path, run);
  return run;
}
// the files each sign-in changed and that are still waiting, so a phone locking sends its own changes on, not everyone's
const dirtyBy = new Map();
function wroteBy(name, path) { const k = nameKey(name); if (!k) return; if (!dirtyBy.has(k)) dirtyBy.set(k, new Set()); dirtyBy.get(k).add(path); }
async function flushMine(name) {
  const k = nameKey(name), mine = dirtyBy.get(k) || new Set(); dirtyBy.delete(k);
  const paths = [...mine].filter(p => dirtyPaths.has(p) || chains.has(p));
  await Promise.all(paths.map(flushPath)); await Promise.all(paths.map(p => chains.get(p) || Promise.resolve()));
  return paths.every(p => !dirtyPaths.has(p));
}
// the calendar and the educator records keep no note of who changed what, so a phone locking sends them on at most
// once every thirty seconds across the school, and a lock inside that time answers at once
let otherFlushAt = 0, otherFlushOk = true;
async function flushOthers() {
  if (Date.now() - otherFlushAt < 30000) return otherFlushOk; otherFlushAt = Date.now();
  otherFlushOk = (await Promise.all([calendar.flushEverything().catch(() => false), staff.flushAll().catch(() => false)])).every(Boolean);
  return otherFlushOk;
}
// true when everything waiting reached GitHub
async function flushEverything() { await Promise.all([...dirtyPaths.keys()].map(flushPath)); await Promise.all([...chains.values()]); return dirtyPaths.size === 0; }
// the address changes each time, so GitHub never hands back a copy from before the last save
// the messages of the latest commits that changed a file, kept a minute, or null when GitHub cannot be asked just now.
// When the hourly allowance is spent, the same history is read through GraphQL, which has an allowance of its own
const commitCache = new Map();
const savedAsks = new Map(), savedLogged = new Map();
const commitLooks = new Map();   // a file to the lookup already running for it, so many asks share one request
function commitCached(path) { const c = commitCache.get(path); return c && Date.now() - c.at < 60000 ? c.msgs : undefined; }
function keepCommits(path, msgs) { commitCache.set(path, { at: Date.now(), msgs }); if (commitCache.size > 500) commitCache.delete(commitCache.keys().next().value); return msgs; }
async function commitMessagesGql(path) {
  const d = await gql(`query{${gqlRepo()}{ref(qualifiedName:${JSON.stringify('refs/heads/' + store.branch)}){target{...on Commit{history(first:100,path:${JSON.stringify(path)}){nodes{message committedDate}}}}}}}`);
  const nodes = (((((d.repository || {}).ref || {}).target || {}).history || {}).nodes) || [];
  const msgs = nodes.map(n => String((n && n.message) || '')); msgs.full = nodes.length >= 100;
  msgs.oldest = msgs.full ? Date.parse(nodes[nodes.length - 1].committedDate || '') || 0 : 0;
  return msgs;
}
async function commitMessages(path) {
  const c = commitCached(path); if (c !== undefined) return c;
  try { const r = await gh('GET', `/repos/${RECORDS_REPO}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(store.branch)}&per_page=100&fresh=${Date.now()}`);
    if (restSpent(r)) { try { return keepCommits(path, await commitMessagesGql(path)); } catch (e) { return null; } }
    if (r.status !== 200 || !Array.isArray(r.json)) return null;
    // each message with its time, and whether the list is full, so older commits may be left out of it
    const msgs = r.json.map(x => String((x.commit && x.commit.message) || '')); msgs.full = r.json.length >= 100;
    msgs.oldest = msgs.full ? Date.parse((r.json[r.json.length - 1].commit || {}).committer && r.json[r.json.length - 1].commit.committer.date || '') || 0 : 0; return keepCommits(path, msgs); }
  catch (e) { return null; }
}
// one lookup at a time for each file, however many devices ask about it
function lookCommits(path) { if (!commitLooks.has(path)) commitLooks.set(path, commitMessages(path).finally(() => commitLooks.delete(path))); return commitLooks.get(path); }
// a file's version on GitHub, null when the file is not there, or undefined when GitHub cannot say just now. When the
// hourly allowance for ordinary reads is spent, the version is read through GraphQL, so a save refused because the file
// changed can still be written on the newest version instead of being refused again and again (program watch, issue 39)
async function currentSha(path) {
  const r = await gh('GET', `/repos/${RECORDS_REPO}/contents/${path}?ref=${encodeURIComponent(store.branch)}&fresh=${Date.now()}`);
  if (r.status === 200) return r.json.sha;
  if (r.status === 404) return null;
  if (restSpent(r)) { try { const d = await gql(`query{${gqlRepo()}{f:object(expression:${JSON.stringify(store.branch + ':' + path)}){oid}}}`); const f = (d.repository || {}).f; return f && f.oid ? f.oid : null; } catch (e) {} }
  return undefined;
}
/* Each save from a device carries a save id. The id rides in the commit's message, so once GitHub has the commit the
   save is known to be written, even after the server restarts. A device keeps its copy of a save until it hears so. */
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,63}$/;
const sidsWaiting = new Map(), sidsWritten = new Map(), sidsByPath = new Map();   // save id to its file, save id to when it was written, and a file to the save ids it holds
function sidWritten(sid) { sidsWaiting.delete(sid); sidsWritten.set(sid, Date.now()); if (sidsWritten.size > 20000) sidsWritten.delete(sidsWritten.keys().next().value); }
// a save that needed more than three tries is noted for the director's Today, with the record's name
const HARD_TRIES = 3;
function recordLabel(kind, id, doc) {
  doc = doc || {};
  const one = { children: 'Child', notices: 'Observation', plans: 'Plan', threads: 'Thread', projects: 'Project', conferences: 'Conference', participation: 'Participation', settings: 'Settings', slides: 'Slide', stories: 'Story', inquiries: 'Team inquiry', screenings: 'Screening', books: 'Book', menus: 'Menu', grant: 'Grant record', bins: 'Weekly bin', family: 'Family', scans: 'Scan', newsletters: 'Newsletter', posts: 'Post' }[kind] || kind;
  const kidName = c => c ? [c.first || c.firstName || c.name || '', c.last || c.lastName || ''].join(' ').trim() : '';
  let name = '';
  if (kind === 'children') name = kidName(doc);
  else if (kind === 'conferences') { const c = store.recs.children.get(doc.childId || ''); name = (c && !c.deleted ? kidName(c.doc) : '') || doc.childName || ''; }
  else if (kind === 'notices') name = doc.at ? new Date(doc.at).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'long', day: 'numeric', year: 'numeric' }) + (doc.by || doc.createdByName ? ', kept by ' + (doc.by || doc.createdByName) : '') : '';
  else name = doc.title || doc.name || doc.question || '';
  return (one + (name ? ', ' + String(name).slice(0, 80) : '')).trim();
}
function noteHardSave(kind, id, tries) {
  if (kind === 'settings' && id === 'saves') return;
  const rec = store.recs[kind] && store.recs[kind].get(id);
  const cur = store.recs.settings.get('saves'); const doc = cur && !cur.deleted ? cur.doc : { id: 'saves', hard: [] };
  const cut = Date.now() - 30 * 86400e3;
  const hard = (doc.hard || []).filter(h => h.at > cut).slice(-49);
  hard.push({ path: `${kind}/${id}.json`, label: recordLabel(kind, id, rec && rec.doc), tries, at: Date.now() });
  log('Save needed', tries, 'tries', `${kind}/${id}.json`);
  store.recs.settings.set('saves', { doc: Object.assign({}, doc, { id: 'saves', hard, updatedByName: 'TREE' }), sha: cur && cur.sha, path: 'settings/saves.json', local: true });
  noteChange('settings', 'saves'); scheduleSave('settings', 'saves');
}
const ghPause = ms => new Promise(res => setTimeout(res, ms));
async function writeFile(kind, id) {
  const rec = store.recs[kind].get(id); const path = `${kind}/${id}.json`;
  // the save ids this write carries. They count as written only once GitHub has the commit.
  const sids = sidsByPath.get(path) || []; sidsByPath.delete(path);
  const tag = sids.length ? ` (saves ${sids.join(' ')})` : '';
  const done = tries => { for (const s of sids) sidWritten(s); if (tries > HARD_TRIES) noteHardSave(kind, id, tries); };
  let tries = 0;
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      // after a refusal, GitHub is given a moment, and the save is tried again on the newest version of the file
      if (attempt) await ghPause(Math.min(8000, 600 * attempt));
      tries++;
      let r;
      if (!rec || rec.deleted) {
        const shaNow = (rec && rec.sha) || await currentSha(path);
        if (shaNow === undefined) throw new Error('GitHub could not say which version of the file to remove');
        const forget = () => { const now = store.recs[kind].get(id); if (!now || now === rec) store.recs[kind].delete(id); };   // keep a record made again since the delete
        if (!shaNow) { forget(); done(tries); return; }
        r = await gh('DELETE', `/repos/${RECORDS_REPO}/contents/${path}`, { message: `Remove ${kind} ${id}${tag}`, sha: shaNow, branch: store.branch });
        if (r.status === 200 || r.status === 404) { forget(); done(tries); return; }
      } else {
        const content = Buffer.from(JSON.stringify(rec.doc, null, 2) + '\n', 'utf8').toString('base64');
        const by = rec.doc.updatedByName ? ` by ${rec.doc.updatedByName}` : '';
        r = await gh('PUT', `/repos/${RECORDS_REPO}/contents/${path}`, { message: `Update ${kind} ${id}${by}${tag}`, content, branch: store.branch, ...(rec.sha ? { sha: rec.sha } : {}) });
        if (r.status === 200 || r.status === 201) { rec.sha = r.json.content.sha; store.saveError = ''; done(tries); return; }
      }
      // changed on GitHub since, or the branch moved under it. The app's copy is kept and written on the newest version.
      if (r.status === 409 || r.status === 422) { const s = await currentSha(path); if (s === undefined) throw new Error('GitHub could not say which version of the file is newest'); if (rec) rec.sha = s || undefined; continue; }
      if (isRateLimit(r)) { log('GitHub asked to slow down'); await ghPause(Math.min(60000, 1000 * (Number(r.headers && r.headers['retry-after']) || 10))); continue; }
      if (r.status >= 500) continue;   // GitHub could not write it just then, such as Could not create file
      if (r.status === 401) { store.saveError = KEY_PROBLEM; log('GitHub rejected the token'); }
      if (r.status === 403) { store.saveError = KEY_NO_WRITE; log('GitHub key cannot write'); }
      throw new Error('GitHub answered ' + r.status + ' ' + (r.json && r.json.message || ''));
    }
    throw new Error('GitHub kept refusing the save after ' + tries + ' tries');
  } catch (e) {
    // nothing is dropped. The save ids wait with the record for the next try.
    if (sids.length) sidsByPath.set(path, [...sids, ...(sidsByPath.get(path) || [])]);
    throw e;
  }
}

async function probeKey() {
  if (!store.saveError || !store.ready) return;
  try {
    const path = 'server-check.json'; const sha0 = await currentSha(path);
    const r = await gh('PUT', `/repos/${RECORDS_REPO}/contents/${path}`, { message: 'Check that saving works again', content: Buffer.from(JSON.stringify({ checkedAt: new Date().toISOString() }) + '\n').toString('base64'), branch: store.branch, ...(sha0 ? { sha: sha0 } : {}) });
    if (r.status === 200 || r.status === 201) { store.saveError = ''; log('Saving to GitHub works again'); for (const p of dirtyPaths.keys()) flushPath(p); }
  } catch (e) {}
}
setInterval(probeKey, 120000).unref();

/* A save sends a whole record, or part of one, from the copy a page holds. A page open on another device or tab can
   hold an older copy, and its save would put back words a newer save had changed, such as Final remarks or a DRDP
   piece of evidence. The server keeps each record's versions from the last ten minutes with the tab each came from.
   A value a save sends that is the value from before another tab's newer save keeps the newer value, and a newer
   piece another tab added stays. The same tab changing its own words back, or anyone removing a piece on purpose,
   is never held. */
const RECENT = new Map(), RECENT_MS = 10 * 60e3, SKIP_KEYS = new Set(['id', 'updatedAt', 'updatedBy', 'updatedByName', 'savedAt']);
const plainObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const sameVal = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
function recentOf(fpath, cur) {
  const now = Date.now(); let list = (RECENT.get(fpath) || []).filter(v => now - v.at < RECENT_MS);
  if (!list.length && cur && !cur.deleted && cur.doc) list = [{ at: now, dev: '', doc: JSON.parse(JSON.stringify(cur.doc)) }];
  RECENT.set(fpath, list); return list;
}
function keepRecent(fpath, doc, dev) {
  const list = RECENT.get(fpath) || []; list.push({ at: Date.now(), dev, doc: JSON.parse(JSON.stringify(doc || {})) });
  RECENT.set(fpath, list.slice(-24));
  if (RECENT.size > 400) for (const [k, l] of RECENT) if (!l.length || Date.now() - l[l.length - 1].at > RECENT_MS) RECENT.delete(k);
}
const atPlace = (doc, ks) => { let t = doc; for (const k of ks) { if (!plainObj(t)) return undefined; t = t[k]; } return t; };
// holds one value back when the save is sending what the record held before another tab's newer save
function heldBack(list, ks, sent, now, dev) {
  if (!dev || sameVal(sent, now)) return false;
  let i = list.length - 1; while (i > 0 && sameVal(atPlace(list[i].doc, ks), now)) i--;
  if (i === list.length - 1 || !sameVal(atPlace(list[i + 1].doc, ks), now)) return false;
  return list[i + 1].dev !== dev && sameVal(atPlace(list[i].doc, ks), sent);
}
// a whole record sent from an older copy keeps what newer saves from other tabs wrote
function guardSet(list, now, sent, dev, ks = [], held = []) {
  for (const k of new Set([...Object.keys(now || {}), ...Object.keys(sent || {})])) {
    if (!ks.length && SKIP_KEYS.has(k)) continue;
    const a = now ? now[k] : undefined, b = sent ? sent[k] : undefined, path = [...ks, k];
    if (plainObj(a) && plainObj(b)) { guardSet(list, a, b, dev, path, held); continue; }
    if (heldBack(list, path, b, a, dev)) { if (a === undefined) delete sent[k]; else sent[k] = JSON.parse(JSON.stringify(a)); held.push(path.join('.')); }
  }
  return held;
}
// a part of a record sent from an older copy keeps what newer saves from other tabs wrote, piece by piece
function guardPatch(list, now, patch, dev, ks = [], held = []) {
  for (const [k, v] of Object.entries(patch || {})) {
    if ((!ks.length && SKIP_KEYS.has(k)) || (v && typeof v === 'object' && v.__delete__ === true)) continue;
    const a = now ? now[k] : undefined, path = [...ks, k];
    if (plainObj(v) && plainObj(a)) { guardPatch(list, a, v, dev, path, held); continue; }
    if (heldBack(list, path, v, a, dev)) { delete patch[k]; held.push(path.join('.')); }
  }
  return held;
}
/* suggestions from earlier photos read by hand, put on each child's DRDP as waiting suggestions. A suggestion already
   there, by its id or by the same photo and measure, is left alone, so a file can be taken twice (December 4, 2026). */
function earlyTakeItems(items) {
  let added = 0, children = 0, skipped = 0; const now = Date.now();
  for (const [cid, list] of Object.entries(items && typeof items === 'object' ? items : {})) {
    const cur = ID_RE.test(cid) ? store.recs.children.get(cid) : null;
    if (!cur || cur.deleted || !cur.doc || !list || typeof list !== 'object') { skipped += Object.keys(list || {}).length; continue; }
    const have = (cur.doc.drdp && cur.doc.drdp.items) || {}; const patch = {};
    for (const [id, x] of Object.entries(list)) {
      const src = (x && x.src) || {};
      const ok = /^d[a-z0-9]{6,24}$/.test(id) && !have[id] && x && typeof x === 'object' && typeof x.code === 'string' && /^[A-Z]{2,5} \d{1,2}$/.test(x.code) && (x.view === 'it' || x.view === 'ptk')
        && typeof x.level === 'string' && /^[A-Za-z ]{5,40}$/.test(x.level) && src.kind === 'book' && typeof src.id === 'string' && src.id && src.id.length <= 80
        && !Object.values(have).concat(Object.values(patch)).some(o => o && o.src && o.src.kind === 'book' && o.src.id === src.id && o.code === x.code);
      if (!ok) { skipped++; continue; }
      const emerging = x.emerging === true;
      patch[id] = { code: x.code, view: x.view, level: x.level, emerging, evidence: String(x.evidence || '').replace(/\s*[—–]\s*/g, ', ').slice(0, 600),
        src: { kind: 'book', id: src.id, title: String(src.title || '').slice(0, 80), at: Number(src.at) || 0, photo: String(src.photo || '').slice(0, 120), words: String(src.words || '').slice(0, 1200) },
        at: now, by: 'reading', early: true, status: 'suggested', suggested: { level: x.level, emerging } };
    }
    const n = Object.keys(patch).length; if (!n) continue;
    deepMerge(cur.doc, { drdp: { items: patch } }); cur.local = true; noteChange('children', cid); scheduleSave('children', cid); added += n; children++;
  }
  return { added, children, skipped };
}
function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v && typeof v === 'object' && v.__delete__ === true) { delete target[k]; continue; }
    if (v && typeof v === 'object' && !Array.isArray(v)) { if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {}; deepMerge(target[k], v); }
    else target[k] = v;
  }
  return target;
}

/* ---------- Anthropic ---------- */
const QUICK_MODELS = [process.env.ANTHROPIC_MODEL, 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5-5'].map(m => (m || '').trim()).filter((m, i, a) => m && a.indexOf(m) === i);
const CAREFUL_MODELS = [process.env.ANTHROPIC_CAREFUL_MODEL, 'claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-opus-4-5'].map(m => (m || '').trim()).filter((m, i, a) => m && a.indexOf(m) === i);
const MODEL_SETTINGS = { 'claude-haiku-5-5': { max_tokens: 8000, output_config: { effort: 'low' } } };
const modelAt = { quick: 0, careful: 0, saving: 0 };
function postAnthropic(payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const lib = ANTHROPIC_BASE.protocol === 'http:' ? http : https;
    const req = lib.request({ hostname: ANTHROPIC_BASE.hostname, port: ANTHROPIC_BASE.port || undefined, path: '/v1/messages', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-api-key': anthropicKey(), 'anthropic-version': '2023-06-01' } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') })); res.on('error', reject);
    });
    req.setTimeout(UPSTREAM_TIMEOUT_MS, () => req.destroy(new Error('Claude did not answer in time')));
    req.on('error', reject); req.end(body);
  });
}
// how TREE's writing help names the school in what it writes itself. Words it copies or quotes keep their own.
const SCHOOL_NAME = 'When you write in your own words, call the school we and our in sentences, and Fulton Community School where a name is needed, such as in a title. Never call it Fulton on its own, and never Community School on its own. Text you copy, transcribe or quote keeps its own words.';
// the careful lane uses Sonnet to save cost (November 16, 2026), with no end date since November 17. The director
// moves it back to the careful models by setting CAREFUL_USE_OPUS to yes on Render.
const CAREFUL_SAVING = !/^(yes|on|true|1)$/i.test(String(process.env.CAREFUL_USE_OPUS || '').trim());
const SAVING_MODELS = ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-4-6'];
async function askClaude(content, careful, extra) {
  // the careful lane uses Sonnet to save cost until the director chooses otherwise on Render
  const saving = careful && CAREFUL_SAVING;
  const lane = saving ? 'saving' : careful ? 'careful' : 'quick'; const list = saving ? SAVING_MODELS : careful ? CAREFUL_MODELS : QUICK_MODELS;
  while (true) {
    const model = list[modelAt[lane]];
    // careful requests (finding threads, project stories, scans) can write long answers, so they get more room
    const payload = Object.assign({ model, max_tokens: careful ? 20000 : 8000, system: SCHOOL_NAME, messages: [{ role: 'user', content }] }, MODEL_SETTINGS[model] || {}, extra || {});
    let r = await postAnthropic(payload);
    // a search that pauses part way is asked to carry on, a few times at most
    for (let k = 0; k < 3 && r.status === 200; k++) { let m; try { m = JSON.parse(r.text); } catch (e) { break; } if (m.stop_reason !== 'pause_turn') break;
      payload.messages = [{ role: 'user', content }, { role: 'assistant', content: m.content }]; r = await postAnthropic(payload); }
    let retired = false; try { retired = r.status === 404 && JSON.parse(r.text).error.type === 'not_found_error'; } catch (e) {}
    if (retired && modelAt[lane] < list.length - 1) { log('Model ' + model + ' is not available, switching'); modelAt[lane]++; continue; }
    return r;
  }
}

/* ---------- a thread an observation might belong to ----------
   When an educator keeps an observation, or a Kaymbu post arrives, TREE quietly asks the quick model whether its words
   fit a thread the team is following. The answer is only a suggestion, kept on the observation and every photo of its post,
   for an educator to add with a tap or turn down. Nothing joins a thread without that tap. */
const suggestWait = new Map(); const suggestTimes = []; let suggestRunning = false; const suggestQueue = [];
const SUGGEST_PER_HOUR = Number(process.env.SUGGEST_PER_HOUR) || 120;
// the hour the allowance is counted over, shorter only in the tests
const SUGGEST_WINDOW_MS = Number(process.env.SUGGEST_WINDOW_MS) || 3600e3;
// the sorts after an import use at most this share of the hourly allowance, so educators and the nightly passes keep room
const SORT_SHARE = Math.min(SUGGEST_PER_HOUR, Math.max(1, Math.floor(SUGGEST_PER_HOUR * (Number(process.env.SORT_SHARE) || 0.6))));
// 0 when there is room for one more request under the limit, or the time a request leaves the hour and room opens
function suggestRoomAt(limit) {
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  return suggestTimes.length < limit ? 0 : suggestTimes[suggestTimes.length - limit] + SUGGEST_WINDOW_MS + 1000;
}
const SUGGEST_DELAY_MS = Number(process.env.SUGGEST_DELAY_MS) || 45000;
function noticeGroupDocs(doc) {
  const out = [];
  if (doc && doc.group) { for (const [, r] of store.recs.notices) if (!r.deleted && r.doc && r.doc.group === doc.group) out.push(r.doc); }
  else if (doc) out.push(doc);
  return out.sort((a, b) => (a.at || 0) - (b.at || 0));
}
function queueThreadSuggest(id) {
  const r = store.recs.notices.get(id); if (!r || r.deleted || !r.doc) return;
  const key = r.doc.group || id;
  // the words are often typed after the photo is kept, so the check waits until the observation has been quiet for a little while
  clearTimeout(suggestWait.get(key));
  suggestWait.set(key, setTimeout(() => { suggestWait.delete(key); suggestQueue.push(id); runSuggestQueue(); }, SUGGEST_DELAY_MS));
}
async function runSuggestQueue() {
  if (suggestRunning) return; suggestRunning = true;
  try { while (suggestQueue.length) { const id = suggestQueue.shift(); try { await suggestThreadFor(id); } catch (e) { log('Thread suggestion skipped,', e.message); } } }
  finally { suggestRunning = false; }
}
// the threads open for suggesting, each with its question, the team's notes, its last eight quotes and what the team
// already decided after earlier suggestions. One observation's own declines and memberships are left out for it.
function suggestThreadsFor(docs) {
  const ids = new Set(docs.map(d => d.id));
  const declined = new Set(docs.flatMap(d => d.threadNo || []));
  const inThread = t => docs.some(d => d.threadId === t.id) || (t.evidence || []).some(e => e && ids.has(e.planId || e.id));
  const live = [];
  for (const [tid, tr] of store.recs.threads) { const t = tr.doc; if (tr.deleted || !t || t.status === 'closed' || t.unfollowed) continue; if (declined.has(tid) || inThread(t)) continue;
    // what the team already decided for this thread, so the suggestion is weighed against the team's own judgment
    const added = (t.evidence || []).filter(e => e && e.via === 'suggest' && e.why).slice(-3).map(e => ({ words: String(e.text || '').slice(0, 140), why: String(e.why).slice(0, 140) }));
    const no = []; for (const [, nr] of store.recs.notices) { const nd = nr.doc; if (nr.deleted || !nd) continue; for (const w of nd.threadNoWhy || []) if (w && w.id === tid) no.push({ words: [nd.noticed, nd.wonder].filter(Boolean).join(' ').slice(0, 140), why: String(w.why || '').slice(0, 140), at: w.at || 0 }); }
    const turnedDown = no.sort((a, b) => b.at - a.at).slice(0, 3).map(({ words, why }) => ({ words, why }));
    live.push(Object.assign({ id: tid, name: String(t.name || '').slice(0, 80), question: String(t.question || '').slice(0, 200), team_notes: String(t.notes || '').trim().slice(0, 600), seen: (t.evidence || []).slice(-8).map(e => String(e && e.text || '').slice(0, 160)).filter(Boolean) }, added.length ? { added } : {}, turnedDown.length ? { turnedDown } : {})); }
  return live;
}
// the words of one observation, with every photo of its post, and whether they are enough to ask about
function suggestWordsOf(docs) {
  const words = [...new Set(docs.map(d => [d.noticed, d.wonder].filter(Boolean).join('\n').trim()).filter(Boolean))].join('\n').trim();
  const shows = (docs.map(d => (d.drdp && d.drdp.photo) || d.photoNote).find(t => t && String(t).trim()) || '').toString().slice(0, 500);
  const ids = new Set(docs.map(d => d.id)); let held = false;
  for (const [, q] of store.recs.inquiries) if (!q.deleted && q.doc && (q.doc.obs || []).some(x => ids.has(x))) held = true;
  return { words, shows, enough: !held && words.split(/\s+/).filter(Boolean).length >= 6 };
}
const SUGGEST_FIT = 'Name a fit when the children in the observation are pursuing the thread\'s question, and otherwise none. A shared topic or place alone is not enough. Where a thread lists added, those are observations the team placed in it after a suggestion like this one, with the reason given. Where it lists turnedDown, the team said those observations do not belong, so do not suggest that thread for an observation like them.';
const suggestClean = v => String(v || '').replace(/\s*[—–]\s*/g, ', ').replace(/:\s*/g, '. ').replace(/\s+/g, ' ').trim().slice(0, 160);
/* An observation is read against a thread once. TREE keeps which threads it has read the observation against, with a
   mark of the words it read. A night with the same words reads it only against threads opened since, and an
   observation with no new thread costs nothing. Changed words are read again against every open thread. */
function threadsToAsk(docs, words, live) {
  const wk = sha(words).toString('hex').slice(0, 16);
  const oldKey = sha(words + '|' + live.map(t => t.id).sort().join(',')).toString('hex').slice(0, 16);
  // an observation read before this change against these same threads counts as read against them
  if (docs.some(d => d.threadSuggestKey === oldKey && !Array.isArray(d.threadSuggestAsked))) return { wk, ask: [], asked: live.map(t => t.id), keep: (docs.find(d => d.threadSuggest) || {}).threadSuggest || [], carry: true };
  const prior = docs.find(d => d.threadSuggestWords === wk && Array.isArray(d.threadSuggestAsked));
  const asked = prior ? prior.threadSuggestAsked : []; const done = new Set(asked);
  return { wk, ask: live.filter(t => !done.has(t.id)), asked, keep: prior ? (prior.threadSuggest || []) : [] };
}
function writeThreadSuggest(docs, wk, askedIds, picks) {
  for (const d of docs) { const rr = store.recs.notices.get(d.id); if (!rr || rr.deleted) continue;
    rr.doc.threadSuggestWords = wk; rr.doc.threadSuggestAsked = [...new Set(askedIds)];
    if (picks.length) rr.doc.threadSuggest = picks; else delete rr.doc.threadSuggest;
    noteChange('notices', d.id); scheduleSave('notices', d.id); }
}
// earlier suggestions still standing, with the new ones after them, two at most
function mergePicks(keep, picks, live) { const open = new Set([...store.recs.threads].filter(([, tr]) => tr && !tr.deleted && tr.doc && tr.doc.status !== 'closed' && !tr.doc.unfollowed).map(([id]) => id)); const seen = new Set(); return [...(keep || []), ...picks].filter(p => p && open.has(p.id) && !seen.has(p.id) && seen.add(p.id)).slice(0, 2); }
async function suggestThreadFor(id) {
  const r = store.recs.notices.get(id); if (!r || r.deleted || !r.doc) return;
  const docs = noticeGroupDocs(r.doc); const lead = docs[0] || r.doc;
  const { words, shows, enough } = suggestWordsOf(docs);
  if (!enough) return;   // never from a photo alone, nor from a word or two, and an observation a team inquiry holds stays with the inquiry
  // what the educator's photo shows, from the DRDP reading or TREE's note on it, helps read the words and is never a reason alone
  const all = suggestThreadsFor(docs);
  if (!all.length) return;
  const plan = threadsToAsk(docs, words, all);
  if (plan.carry) { writeThreadSuggest(docs, plan.wk, plan.asked, plan.keep); return; }
  const live = plan.ask; if (!live.length) return;
  if (!anthropicKey()) return;
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  if (suggestTimes.length >= SUGGEST_PER_HOUR) return; suggestTimes.push(now);
  const prompt = `An educator at a preschool kept this observation.\n<<<\n${words.slice(0, 1500)}\n>>>\n${shows ? `What the educator's photo shows, as TREE described it, to help read the words only.\n<<<\n${shows}\n>>>\n` : ''}These are the threads the team is following. A thread is a question or idea children keep returning to, written as the educators' hypothesis.\n${JSON.stringify(live)}\nSay whether the observation belongs to one or two of these threads. ${SUGGEST_FIT}\nFor each fit give the thread id and a short reason of six to fourteen words in plain educator language, about what the children did, using no colons and no dashes.\nReply with only JSON like {"threads":[{"id":"","why":""}]} and an empty list when none fits.`;
  let out = null;
  try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 400 });
    if (res.status !== 200) return;
    const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    const j = txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1); out = JSON.parse(j); } catch (e) { return; }
  const okIds = new Set(live.map(t => t.id));
  const fresh = (Array.isArray(out && out.threads) ? out.threads : []).filter(x => x && okIds.has(x.id)).slice(0, 2).map(x => ({ id: x.id, why: suggestClean(x.why), at: now }));
  const picks = mergePicks(plan.keep, fresh);
  writeThreadSuggest(docs, plan.wk, [...plan.asked, ...live.map(t => t.id)], picks);
  log(picks.length ? `Thread suggested for ${lead.id}${docs.length > 1 ? ' and ' + (docs.length - 1) + ' more photos' : ''}, ${picks.map(p => (store.recs.threads.get(p.id) || {}).doc.name).join(' and ')}` : `No thread fits ${lead.id}`);
}
/* The nightly pass. Every observation that is in no thread, has not declined every open thread and has not been asked
   against the threads as they stand now is read, ten to a request, against the same threads with the same wording.
   It runs once a night in a quiet hour, Pacific, and whenever the records say it has not run today, and it also fills
   in each observation's place. The counts go to the log. */
const NIGHTLY_HOUR = Number(process.env.NIGHTLY_HOUR) || 3;
let nightlyBusy = false;
function laHourNow() { return +new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hour12: false }) % 24; }
async function nightlyThreadPass(force) {
  if (nightlyBusy || !store.ready || store.partial) return null;
  nightlyBusy = true;
  const counts = { looked: 0, asked: 0, batches: 0, suggested: 0, none: 0, placed: 0 };
  try {
    const seen = new Set(), groups = [];
    for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d) continue;
      // the place is read from the words and the settings, no model needed, for every observation with none yet
      if (!Array.isArray(d.place)) { const pl = placeOf(d); d.place = pl; noteChange('notices', id); scheduleSave('notices', id); counts.placed++; }
      const docs = noticeGroupDocs(d); const lead = docs[0] || d; if (seen.has(lead.id)) continue; seen.add(lead.id);
      if (docs.some(x => x.threadId)) continue;
      counts.looked++;
      const { words, shows, enough } = suggestWordsOf(docs); if (!enough) continue;
      const all = suggestThreadsFor(docs); if (!all.length) continue;
      const plan = threadsToAsk(docs, words, all);
      if (plan.carry) { writeThreadSuggest(docs, plan.wk, plan.asked, plan.keep); counts.carried = (counts.carried || 0) + 1; continue; }
      const live = plan.ask; if (!live.length) { counts.unchanged = (counts.unchanged || 0) + 1; continue; }
      groups.push({ docs, lead, words, shows, live, plan });
    }
    counts.asked = groups.length;
    if (groups.length && anthropicKey()) {
      // the threads are the same for every observation that is in none and has declined none, so a batch shares one list
      for (let i = 0; i < groups.length; i += 10) {
        const batch = groups.slice(i, i + 10);
        const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
        if (suggestTimes.length >= SUGGEST_PER_HOUR) { log('Nightly thread pass stopped at the hourly allowance'); break; } suggestTimes.push(now);
        const threadsById = new Map(); for (const g of batch) for (const t of g.live) threadsById.set(t.id, t);
        const obs = batch.map(g => ({ id: g.lead.id, words: g.words.slice(0, 1200), photo: g.shows || undefined, threads: g.live.map(t => t.id) }));
        const prompt = `Educators at a preschool kept these observations.\n${JSON.stringify(obs)}\nThese are the threads the team is following. A thread is a question or idea children keep returning to, written as the educators' hypothesis. Each observation lists the thread ids it may be read against, and photo is what the educator's photo shows, as TREE described it, to help read the words only.\n${JSON.stringify([...threadsById.values()])}\nFor each observation say whether it belongs to one or two of its threads. ${SUGGEST_FIT}\nFor each fit give the thread id and a short reason of six to fourteen words in plain educator language, about what the children did, using no colons and no dashes.\nReply with only JSON like {"observations":[{"id":"","threads":[{"id":"","why":""}]}]}, one entry for each observation, with an empty threads list when none fits.`;
        let out = null;
        try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 2500 });
          if (res.status !== 200) { log('Nightly thread pass, a batch was not answered,', res.status); continue; }
          const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
          out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { log('Nightly thread pass, a batch could not be read,', e.message); continue; }
        counts.batches++;
        const answers = new Map((Array.isArray(out && out.observations) ? out.observations : []).filter(x => x && x.id).map(x => [x.id, x]));
        for (const g of batch) {
          const a = answers.get(g.lead.id); if (!a) continue;   // an observation the answer left out is asked again another night
          const ok = new Set(g.live.map(t => t.id));
          const fresh = (Array.isArray(a.threads) ? a.threads : []).filter(x => x && ok.has(x.id)).slice(0, 2).map(x => ({ id: x.id, why: suggestClean(x.why), at: now }));
          const picks = mergePicks(g.plan.keep, fresh);
          writeThreadSuggest(g.docs, g.plan.wk, [...g.plan.asked, ...g.live.map(t => t.id)], picks); if (fresh.length) counts.suggested++; else counts.none++;
        }
        // each batch is saved to GitHub as soon as it is read, so a restart part way never reads it again
        for (const g of batch) for (const d of g.docs) flushPath(`notices/${d.id}.json`);
      }
    }
    log(`Nightly thread pass, ${counts.looked} observations in no thread, ${counts.unchanged || 0} already read against every open thread, ${counts.asked} read in ${counts.batches} batches, ${counts.suggested} with a thread suggested, ${counts.none} fit none, ${counts.placed} given a place`);
    const cur = store.recs.settings.get('nightly'); const doc = cur && !cur.deleted && cur.doc ? cur.doc : {};
    setSetting('nightly', Object.assign({}, doc, { lastDay: laDayOf(Date.now()), lastAt: Date.now(), counts }));
    flushPath('settings/nightly.json');
  } finally { nightlyBusy = false; }
  return counts;
}
function nightlyDue() {
  if (!store.ready || store.partial) return false;
  const cur = store.recs.settings.get('nightly'); const last = cur && !cur.deleted && cur.doc ? cur.doc.lastDay : '';
  // after a start the nightly passes wait until the records have been read again from GitHub, once the server this one
  // replaced has saved its last changes, so a reading that server already paid for is never read again (November 17, 2026)
  if (!store.settledAt) return false;
  const h = laHourNow(); return (h === NIGHTLY_HOUR || h === (NIGHTLY_HOUR + 1) % 24) && last !== laDayOf(Date.now());
}
/* The nightly lens pass. The Lens page finds a sentence by a word of the lens, and a word alone misleads, so "wait in
   line" lands under Graphic Languages. Each night every candidate sentence not yet read goes to the careful lane with
   its context, twenty to a request, and the model says whether the sentence shows the lens and why, in one plain
   sentence. The answers are kept in lens/passages.json under a key made from the lens, the plan and the sentence, and
   the page shows only the kept ones. A director or educator can overrule any answer by hand, and a by-hand entry is
   never written over. A night reads about 300 sentences and leaves the rest for the next. */
const LT = require('./lens-text.js');
const LENS_PASS_CAP = Number(process.env.LENS_PASS_CAP) || 300;
let lensPassBusy = false;
// this year's lenses as the page holds them, from Program settings, with the default lens when none is kept
function lensesActive() {
  const r = store.recs.settings.get('program'); const v = r && !r.deleted && r.doc ? r.doc : {};
  const raw = Array.isArray(v.lenses) && v.lenses.length ? v.lenses : v.lens ? [Object.assign({ year: true }, v.lens)] : [];
  const list = a => Array.isArray(a) ? a.map(x => String(x || '').trim()).filter(Boolean) : null;
  const ls = raw.map((l, i) => ({ id: String(l && l.id || '') || (i === 0 ? 'lens1' : 'lens' + (i + 1)), name: String(l && l.name || '').trim() || LT.LENS_DEFAULT.name,
    description: String(l && l.description != null ? l.description : LT.LENS_DEFAULT.description), words: list(l && l.words) || LT.LENS_DEFAULT.words.slice(), questions: list(l && l.questions) || LT.LENS_DEFAULT.questions.slice(), year: !!(l && l.year) }));
  if (!ls.length) return [Object.assign({ id: 'lens1', year: true }, LT.LENS_DEFAULT)];
  const year = ls.filter(l => l.year); return year.length ? year : [ls[0]];
}
function lensPassages() { const r = store.recs.lens.get('passages'); return r && !r.deleted && r.doc ? r.doc : {}; }
function saveLensPassages(doc) { const cur = store.recs.lens.get('passages'); store.recs.lens.set('passages', { doc, sha: cur && cur.sha, path: 'lens/passages.json', local: true }); noteChange('lens', 'passages'); scheduleSave('lens', 'passages'); }
const lensWhyClean = v => String(v || '').replace(/\s*[—–]\s*/g, ', ').replace(/:\s*/g, '. ').replace(/;\s*/g, '. ').replace(/\s+/g, ' ').trim().slice(0, 220);
// the context a sentence is read in, the whole observation or the plan part it came from, about 600 characters around it
function lensContextOf(text, sent) {
  const t = String(text || '').replace(/\s+/g, ' ').trim(); if (t.length <= 600) return t;
  const at = Math.max(0, t.toLowerCase().indexOf(sent.toLowerCase().slice(0, 40))); const from = Math.max(0, Math.min(at - 250, t.length - 600));
  return (from ? '… ' : '') + t.slice(from, from + 600).trim() + (from + 600 < t.length ? ' …' : '');
}
// every sentence a lens word finds in the saved plans and observations, newest first, with what it is read against
function lensCandidates() {
  const out = [];
  const plans = []; for (const [, r] of store.recs.plans) { const p = r && !r.deleted && r.doc; if (p && p.id !== 'example' && !p.blank && PLAN_KINDS.includes(p.type) && p.fields) plans.push(p); }
  // photos that share one note are one observation, so a sentence they share is read once, under the first
  const seenLead = new Set(), obs = [];
  for (const [, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d) continue; const docs = noticeGroupDocs(d); const lead = docs[0] || d; if (seenLead.has(lead.id)) continue; seenLead.add(lead.id);
    const shows = (docs.map(x => (x.drdp && x.drdp.photo) || x.photoNote).find(t => t && String(t).trim()) || '').toString().slice(0, 300);
    obs.push({ id: lead.id, type: 'notice', weekOf: lead.week || laDayOf(lead.at || 0), fields: { noticed: lead.noticed || '', wonder: lead.wonder || '' }, at: lead.at || 0, photo: shows }); }
  const all = [...plans.map(p => ({ p, at: p.updatedAt || p.createdAt || 0, week: p.weekOf || '' })), ...obs.map(p => ({ p, at: p.at, week: p.weekOf }))].sort((a, b) => b.week.localeCompare(a.week) || b.at - a.at);
  for (const L of lensesActive()) {
    const re = LT.lensRegex(L, true); if (!re) continue;
    for (const { p } of all) { const seen = new Set();
      const whole = p.type === 'notice' ? [p.fields.noticed, p.fields.wonder].filter(Boolean).join(' ') : '';
      for (const [label, text] of LT.planParts(p)) for (const sent of LT.sentences(text)) {
        re.lastIndex = 0; if (!re.test(sent)) continue;
        const low = sent.toLowerCase(); if (seen.has(low)) continue; seen.add(low);
        out.push({ key: LT.passageKey(L.id, p.id, sent), lens: L, planId: p.id, sentence: sent.slice(0, 300), part: label, context: lensContextOf(whole || text, sent), photo: p.photo || '' });
      } }
  }
  return out;
}
async function nightlyLensPass(force) {
  if (lensPassBusy || !store.ready || store.partial) return null;
  lensPassBusy = true;
  const counts = { found: 0, waiting: 0, read: 0, batches: 0, kept: 0, aside: 0, left: 0 };
  try {
    const have = lensPassages();
    const all = lensCandidates(); counts.found = all.length;
    const todo = all.filter(c => !have[c.key]); counts.waiting = todo.length;
    const now = Date.now(); const take = todo.slice(0, LENS_PASS_CAP); counts.left = todo.length - take.length;
    if (take.length && anthropicKey()) {
      const next = Object.assign({}, lensPassages());
      // the sentences of one lens share one request, so the lens is described once
      const byLens = new Map(); for (const c of take) { if (!byLens.has(c.lens.id)) byLens.set(c.lens.id, []); byLens.get(c.lens.id).push(c); }
      for (const [, list] of byLens) for (let i = 0; i < list.length; i += 20) {
        const batch = list.slice(i, i + 20), L = batch[0].lens;
        const t = Date.now(); while (suggestTimes.length && t - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
        if (suggestTimes.length >= SUGGEST_PER_HOUR) { log('Nightly lens pass stopped at the hourly allowance'); break; } suggestTimes.push(t);
        // the educators' words go as written, and nothing about a child is added to them
        const items = batch.map(c => Object.assign({ key: c.key, part: c.part, sentence: c.sentence, context: c.context }, c.photo ? { photo: c.photo } : {}));
        const prompt = `Educators at a preschool wrote these sentences in their plans and observations. Each sentence was found by a word from a list, and a word alone can mislead, so read each sentence with its context and say whether it truly shows the lens.
The lens is ${L.name}. ${L.description}
The questions the school reads a passage with. ${L.questions.join(' ')}
Keep a sentence when, read with its context, it shows a child or children doing what the lens describes, or an educator planning for it, inviting it or responding to it. Set it aside when the word is used in another sense, such as waiting in line, a line of children, a sign-in sheet, a paper towel or a letter to families, or when the sentence only lists a material with no one doing anything with it. The context and the photo note help you read the sentence and are never a reason on their own.
For each sentence give its key, keep as true or false, and why as one plain short sentence in educator language naming what in the sentence or its context shows the lens, or what the word means there instead. Use no colons and no dashes in why, and do not name any child.
Reply with only JSON like {"passages":[{"key":"","keep":true,"why":""}]}, one entry for each sentence.
${JSON.stringify(items)}`;
        let out = null;
        try { const res = await askClaude([{ type: 'text', text: prompt }], true, { max_tokens: 4000 });
          if (res.status !== 200) { log('Nightly lens pass, a batch was not answered,', res.status); continue; }
          const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
          out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { log('Nightly lens pass, a batch could not be read,', e.message); continue; }
        counts.batches++;
        const answers = new Map((Array.isArray(out && out.passages) ? out.passages : []).filter(x => x && typeof x.key === 'string').map(x => [x.key, x]));
        for (const c of batch) {
          const a = answers.get(c.key); if (!a || typeof a.keep !== 'boolean') continue;   // a sentence the answer left out is read again another night
          const cur = next[c.key]; if (cur && cur.byHand) continue;   // what a person decided stays
          next[c.key] = { lens: L.id, planId: c.planId, kept: a.keep, why: lensWhyClean(a.why), at: now, by: 'TREE' };
          counts.read++; if (a.keep) counts.kept++; else counts.aside++;
        }
        // each batch is saved to GitHub as soon as it is read, so a restart part way never reads it again
        const live0 = lensPassages(); for (const k of Object.keys(live0)) if (live0[k] && live0[k].byHand) next[k] = live0[k];
        if (counts.read) { saveLensPassages(Object.assign({}, next)); flushPath('lens/passages.json'); }
      }
      // what was read is kept, and a by-hand entry made while the model was answering stays
      const live = lensPassages(); for (const k of Object.keys(live)) if (live[k] && live[k].byHand) next[k] = live[k];
      if (counts.read) saveLensPassages(next);
    }
    log(`Nightly lens pass, ${counts.found} sentences found by a word, ${counts.waiting} not yet read, ${counts.read} read in ${counts.batches} batches, ${counts.kept} kept, ${counts.aside} set aside, ${counts.left} left for another night`);
  } finally { lensPassBusy = false; }
  return counts;
}
// a director's or educator's own answer on one passage. It stands, and the nightly pass never writes over it.
function setLensPassageByHand(key, keep, why, name) {
  const next = Object.assign({}, lensPassages()); const cur = next[key] || {};
  const found = cur.planId ? cur : lensCandidates().find(c => c.key === key); if (!found) return null;
  next[key] = { lens: cur.lens || found.lens.id, planId: cur.planId || found.planId, kept: !!keep, why: lensWhyClean(why), at: Date.now(), by: name, byHand: true };
  saveLensPassages(next); return next[key];
}
/* ---------- sorting noticed from wondered ----------
   An observation has What I noticed and What I wonder. A Kaymbu moment arrives as one caption in the noticed box, and an
   educator sometimes types both into it. TREE reads the sentences on the quick lane and says which ones are the
   educator wondering, interpreting or planning. Only whole sentences move, in their order, and no word changes, since
   the move is made here from the numbered sentences the model answered with. A Kaymbu caption is sorted as it arrives,
   with the original kept so Put it back restores it. Typed words are never moved without the educator's tap, so a typed
   observation gets an offer, sortOffer, and the same offer is made in the night for older observations. */
const SORT_NIGHT_CAP = Number(process.env.SORT_NIGHT_CAP) || 200;
const sortWhyClean = v => String(v || '').replace(/\s*[—–]\s*/g, ', ').replace(/:\s*/g, '. ').replace(/;\s*/g, '. ').replace(/\s+/g, ' ').trim().slice(0, 240);
const sortSpans = text => LT.sentenceSpans(text);
const sortEnough = d => !!d && !String(d.wonder || '').trim() && sortSpans(d.noticed).length >= 2;
// the sentences of a noticed box, numbered, read once by the quick model. The answer is the numbers of the sentences
// that move and one plain sentence on why. Nothing moves unless the numbers exist and at least one sentence stays.
async function sortNoticed(text) {
  const spans = sortSpans(text); if (spans.length < 2) return null;
  if (!anthropicKey()) throw new Error('no key');
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  if (suggestTimes.length >= SUGGEST_PER_HOUR) throw new Error('hourly allowance'); suggestTimes.push(now);
  const prompt = `An educator at a preschool wrote this observation in the box What I noticed. The form has a second box, What I wonder. Read each numbered sentence and say which ones belong in What I wonder.
A sentence moves when it is the educator wondering, interpreting or planning. Signs are I wonder, maybe, perhaps, it seems, I think, could it be, might, next time we could, a question mark, and a sentence that interprets what a child meant or felt rather than describing what happened.
A sentence that describes what happened stays. A sentence that does both stays. When you are not sure, leave it where it is. Never reword a sentence. At least one sentence must stay in What I noticed.
${spans.map((p, i) => `${i + 1}. ${p.text}`).join('\n')}
Reply with only JSON like {"wonder":[3],"why":""} where wonder holds the numbers of the sentences that move, an empty list when none does, and why is one plain short sentence in educator language saying why the sentence reads as wondering, starting with This sentence or These sentences. Never refer to a sentence by its number, its position or its words, since the educator sees the sentence quoted beside your why. Use no colons, no dashes, and no rather than or not this but that phrasing.`;
  let out = null;
  // the quick model may think before it answers, so the answer has room for that and the short JSON after it
  const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 1500 });
  if (res.status !== 200) throw new Error('not answered, ' + res.status);
  let m = null, txt = '';
  try { m = JSON.parse(res.text); txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join(''); out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); }
  // why an answer could not be read, its stop reason and length, never its words
  catch (e) { throw new Error(`could not be read, stopped by ${(m && m.stop_reason) || 'unknown'}, ${txt.length} characters`); }
  const idx = [...new Set((Array.isArray(out && out.wonder) ? out.wonder : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= spans.length).map(n => n - 1))].sort((a, b) => a - b);
  if (!idx.length || idx.length >= spans.length) return null;
  return Object.assign({ wonderIdx: idx, why: sortWhyClean(out.why) }, applySort(text, idx));
}
// the move itself, from the numbers. Each box keeps its sentences in the order they were written.
function applySort(text, idx) {
  const spans = sortSpans(text), set = new Set(idx);
  return { noticed: LT.joinSpans(spans.filter((p, i) => !set.has(i))), wonder: LT.joinSpans(spans.filter((p, i) => set.has(i))) };
}
// the numbers an offer holds are good only while the words are the ones it was made for
const sortOfferOk = d => !!(d && d.sortOffer && Array.isArray(d.sortOffer.wonderIdx) && d.sortOffer.wonderIdx.length && d.sortOffer.wonderIdx.length < sortSpans(d.noticed).length && d.sortOffer.wonderIdx.every(i => Number.isInteger(i) && i >= 0 && i < sortSpans(d.noticed).length));
// the sort is written on the observation, a Kaymbu caption moved as it arrived or a typed one the educator said yes to
function writeSorted(id, d, r, why) {
  d.sorted = { at: Date.now(), by: 'TREE', why: why || '', from: { noticed: d.noticed, wonder: d.wonder || '' } };
  d.noticed = r.noticed; d.wonder = r.wonder; delete d.sortOffer;
  keepRecent(`notices/${id}.json`, d, 'TREE'); noteChange('notices', id); scheduleSave('notices', id);
}
// one queue for the sorts and offers asked after an import or a save, run one at a time, asked once more after a wait
// when the model did not answer. When the sorts have used their share of the hourly allowance, the queue waits until
// room opens and goes on, so a large import is sorted in the end and nothing is dropped
const sortQueue = []; let sortRunning = false, sortPause = null; const sortWait = new Map();
const SORT_DELAY_MS = Number(process.env.SORT_DELAY_MS) || 20000;
function queueSort(id, mode) {
  const r = store.recs.notices.get(id); if (!r || r.deleted || !r.doc) return;
  clearTimeout(sortWait.get(id));
  sortWait.set(id, setTimeout(() => { sortWait.delete(id); if (!sortQueue.some(j => j.id === id)) sortQueue.push({ id, mode, tries: 0 }); runSortQueue(); }, mode === 'kaymbu' ? 0 : SORT_DELAY_MS));
}
async function runSortQueue() {
  if (sortRunning || sortPause) return; sortRunning = true;
  try { while (sortQueue.length) {
    const at = suggestRoomAt(SORT_SHARE);
    if (at) { const ms = Math.max(1000, at - Date.now());
      log('Sorting waits for room in the hourly allowance,', sortQueue.length, 'waiting, about', Math.ceil(ms / 60000), 'minutes');
      sortPause = setTimeout(() => { sortPause = null; runSortQueue(); }, ms); break; }
    const job = sortQueue.shift();
    try { await sortOne(job.id, job.mode); }
    catch (e) { if (/hourly allowance/.test(e.message)) { sortQueue.unshift(job); continue; }
      if (job.tries < 1) { job.tries++; setTimeout(() => { sortQueue.push(job); runSortQueue(); }, 30000); } else log('Sorting skipped for', job.id, e.message); } } }
  finally { sortRunning = false; }
}
/* A post brought in straight from Kaymbu. Its photos share one caption, so the caption is sorted into noticed and wondered
   once for the whole post, the way a caption that arrives by email is sorted. A post from the look back is sorted at the
   pace the hourly allowance leaves room for, and its threads are left for the week's reading. */
const postSortQueue = []; let postSorting = false;
function kaymbuPost(ids, o) {
  for (const id of ids) placeSoon(id);
  if (!(o && o.back) && ids[0]) queueThreadSuggest(ids[0]);
  postSortQueue.push({ ids, tries: 0 }); runPostSorts();
}
async function runPostSorts() {
  if (postSorting) return; postSorting = true;
  try { while (postSortQueue.length) { const job = postSortQueue.shift();
    const docs = job.ids.map(id => { const r = store.recs.notices.get(id); return r && !r.deleted && r.doc ? r.doc : null; }).filter(Boolean);
    const first = docs.find(d => sortEnough(d) && !d.sorted && !d.sortDismissed); if (!first || !anthropicKey()) continue;
    const text = first.noticed; let r;
    try { r = await sortNoticed(text); }
    catch (e) { if (/allowance/.test(e.message) && job.tries < 30) { job.tries++; postSortQueue.push(job); await new Promise(ok => setTimeout(ok, 10 * 60e3).unref()); continue; } log('A Kaymbu post was not sorted,', e.message); continue; }
    for (const d of docs) { if (d.noticed !== text || String(d.wonder || '').trim() || d.sorted) continue;
      if (r) writeSorted(d.id, d, r, r.why); else { d.sortChecked = Date.now(); noteChange('notices', d.id); scheduleSave('notices', d.id); } } } }
  finally { postSorting = false; }
}
// a Kaymbu caption is sorted and kept. A typed observation is offered its sort and nothing moves.
async function sortOne(id, mode) {
  const rec = store.recs.notices.get(id); const d = rec && !rec.deleted && rec.doc; if (!d || !sortEnough(d) || d.sorted || d.sortDismissed || !anthropicKey()) return;
  if (mode !== 'kaymbu' && d.sortOffer) return;
  const text = d.noticed;
  const r = await sortNoticed(text);
  const now = store.recs.notices.get(id); const d2 = now && !now.deleted && now.doc; if (!d2 || d2.noticed !== text || String(d2.wonder || '').trim()) return;   // the words changed while the model read them
  if (!r) { if (mode !== 'kaymbu') { d2.sortChecked = Date.now(); noteChange('notices', id); scheduleSave('notices', id); } return; }
  if (mode === 'kaymbu') { writeSorted(id, d2, r, r.why); log('Kaymbu caption sorted into noticed and wondered', id); return; }
  d2.sortOffer = { wonderIdx: r.wonderIdx, why: r.why, at: Date.now() }; delete d2.sortChecked;
  keepRecent(`notices/${id}.json`, d2, 'TREE'); noteChange('notices', id); scheduleSave('notices', id); log('Sort offered on', id);
}
// the night's pass over older observations with no wonder, up to a couple of hundred, each asked once
async function nightlySortPass() {
  if (!store.ready || store.partial) return null;
  const counts = { looked: 0, asked: 0, offered: 0, none: 0, failed: 0, given: 0 };
  const todo = [];
  for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d) continue;
    if (!sortEnough(d) || d.sorted || d.sortOffer || d.sortDismissed || d.sortChecked) continue; counts.looked++; todo.push(id); }
  const take = todo.sort((a, b) => ((store.recs.notices.get(b).doc.at || 0) - (store.recs.notices.get(a).doc.at || 0))).slice(0, SORT_NIGHT_CAP);
  if (anthropicKey()) for (const id of take) {
    const d = store.recs.notices.get(id).doc; const text = d.noticed;
    // an observation whose answer could not be read twice is left as it is, so the same ones are not asked every night
    let r; try { r = await sortNoticed(text); } catch (e) { log('Nightly sort pass, an observation was not answered,', e.message); if (/allowance/.test(e.message)) break; counts.failed++;
      if (/could not be read/.test(e.message)) { d.sortTries = (d.sortTries || 0) + 1; if (d.sortTries >= 2) { d.sortChecked = Date.now(); counts.given++; } keepRecent(`notices/${id}.json`, d, 'TREE'); noteChange('notices', id); scheduleSave('notices', id); }
      continue; }
    counts.asked++;
    if (d.noticed !== text || String(d.wonder || '').trim()) continue;
    delete d.sortTries;
    if (r) { d.sortOffer = { wonderIdx: r.wonderIdx, why: r.why, at: Date.now() }; counts.offered++; } else { d.sortChecked = Date.now(); counts.none++; }
    keepRecent(`notices/${id}.json`, d, 'TREE'); noteChange('notices', id); scheduleSave('notices', id);
  }
  log(`Nightly sort pass, ${counts.looked} observations with no wonder, ${counts.asked} read, ${counts.offered} offered a sort, ${counts.none} left as they are${counts.failed ? `, ${counts.failed} not answered, ${counts.given} of them given up after two tries` : ''}`);
  return counts;
}
// Yes, No and Put it back on one observation, and the director's Accept all for a class
function sortAction(action, id, name, classroom) {
  const may = d => isDirector(name) || [d.by, d.keptBy].some(n => n && nameKey(n) === nameKey(name));
  const accept = (id, d) => { if (!sortOfferOk(d)) return false; const r = applySort(d.noticed, d.sortOffer.wonderIdx); writeSorted(id, d, r, d.sortOffer.why); return true; };
  if (action === 'acceptAll') {
    if (!isDirector(name)) return { status: 403, error: 'Only the director accepts every offer for a class.' };
    let n = 0; for (const [nid, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || !d.sortOffer || (classroom && d.classroom !== classroom)) continue; if (accept(nid, d)) n++; }
    log('Sort offers accepted for', classroom || 'every class', n, 'by', name); return { status: 200, body: { ok: true, moved: n } };
  }
  const rec = store.recs.notices.get(id); const d = rec && !rec.deleted && rec.doc;
  if (!d) return { status: 404, error: 'That observation is not here.' };
  if (!may(d)) return { status: 403, error: 'Only the educator who kept this observation or the director can change it.' };
  if (action === 'accept') { if (!accept(id, d)) return { status: 409, error: 'The words have changed since the sort was offered.' }; }
  else if (action === 'dismiss') { delete d.sortOffer; d.sortDismissed = true; keepRecent(`notices/${id}.json`, d, 'TREE'); noteChange('notices', id); scheduleSave('notices', id); }
  else if (action === 'undo') { if (!d.sorted || !d.sorted.from) return { status: 409, error: 'There is nothing to put back.' };
    d.noticed = String(d.sorted.from.noticed || ''); d.wonder = String(d.sorted.from.wonder || ''); delete d.sorted; d.sortDismissed = true;
    keepRecent(`notices/${id}.json`, d, 'TREE'); noteChange('notices', id); scheduleSave('notices', id); }
  else return { status: 400, error: 'Say what to do.' };
  log('Sort', action, 'on', id, 'by', name); return { status: 200, body: { ok: true, doc: d } };
}
// the thread pass, the lens pass and the sort pass run together, in the night and when the director asks
// photos on the Idea bank cards, filled each night from our own kept photos, each looked at once before it goes on
let sharpForFill = null; try { sharpForFill = require('sharp'); } catch (e) {}
const ideabankFill = require('./ideabank-fill.js')({
  cards: () => (staff.isReady() && staff.ideabank.fill ? staff.ideabank.fill.cards() : []), photos: () => staff.ideabank.fill.photos(), save: d => staff.ideabank.fill.save(d),
  notices: () => [...store.recs.notices.entries()].filter(([, r]) => r && !r.deleted && r.doc).map(([id, r]) => Object.assign({ id }, r.doc)),
  readOriginal: id => readOriginal(id), askClaude: (c, careful, x) => askClaude(c, careful, x), sharp: sharpForFill, log, lessons: (n, first) => { try { learnFromCards(); } catch (e) {} return lessons('cards', n, first); } });
async function nightlyPass(force) {
  try { if (staff.isReady() && store.ready && !store.partial) await ideabankFill.run({ day: laDayOf(Date.now()) }); } catch (e) { log('Idea bank photos could not be filled', e.message); }
  const counts = await nightlyThreadPass(force);
  let lens = null; try { lens = await nightlyLensPass(force); } catch (e) { log('Nightly lens pass could not run', e.message); }
  let sort = null; try { sort = await nightlySortPass(); } catch (e) { log('Nightly sort pass could not run', e.message); }
  return counts ? { counts, lens, sort } : null;
}
setInterval(() => { if (nightlyDue()) nightlyPass().catch(e => log('Nightly pass could not run', e.message)); }, 10 * 60e3).unref();

/* ---------- where an observation happened ----------
   A place is read, never typed. The site's places are Program settings' Where it happens list and the calendar's spaces,
   with the garden's beds and animal yards from the Garden, the creek, and a few plain names for the rest. An observation's
   place is read from its words, its Kaymbu subject, its small group's signed-up space on the plan it was kept for, the
   weekly bin it came with, and the calendar sign-up of its class that day. A thread's place is the places of its
   observations and a project's the places of its threads, worked out when asked and never stored. */
// a calendar space booked for a large group, such as Large group, Tire swing yard, is the place itself, Tire swing yard
const tidyPlace = n => { const t = String(n || '').trim().replace(/^large group,?\s*/i, ''); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; };
function sitePlaces() {
  const out = new Map(); const add = (name, words) => { const n = tidyPlace(name); if (!n) return; const k = n.toLowerCase(); if (!out.has(k)) out.set(k, { name: n, words: new Set() }); for (const w of words || []) { const x = String(w || '').toLowerCase().trim(); if (x.length >= 3) out.get(k).words.add(x); } };
  const prog = (store.recs.settings.get('program') || {}).doc || {};
  for (const p of Array.isArray(prog.places) ? prog.places : []) add(p, [p]);
  try { for (const s of calendar.spaces()) add(s.name, [s.name]); } catch (e) {}
  let gs = null; try { gs = staff.garden && staff.garden.setupFor ? staff.garden.setupFor() : null; } catch (e) {}
  for (const b of (gs && gs.beds) || []) add(b.name, [b.name]);
  // the goats' yard is Goat yard, the same name Program settings uses, and the animals' own names point there too
  for (const a of (gs && gs.animals) || []) { const n = String(a.name || '').replace(/,.*$/, '').trim(); if (!n) continue; add(n.replace(/s$/, '') + ' yard', [n, n.replace(/s$/, ''), ...(a.names || []).map(x => x && x.name)]); }
  add('Creek', ['creek']); add('Kitchen', ['kitchen', 'culinary']); add('Studio', ['studio', 'atelier']); add('Classroom', ['classroom', 'class room']);
  add('Piazza', ['piazza']); add('Library', ['library']); add('Sandbox', ['sandbox', 'sand box', 'sand table']);
  for (const r of oneLists().classrooms) add(r + ' classroom', [r + ' classroom', r + ' class room', r + ' room']);
  // the plain names inside a longer one, so Goat yard also answers to goat and goats, and Tire swing yard to tire swing
  for (const p of out.values()) { const base = p.name.toLowerCase().replace(/\b(yard|studio|atelier|classroom|beds?|plantings|trees|area)\b/g, '').replace(/^large group,?\s*/, '').replace(/\s+/g, ' ').trim(); if (base.length >= 4 && !/^(the|our|long|north|south|west|indoor|outdoor|front|around|fence)$/.test(base)) { p.words.add(base); if (/s$/.test(base)) p.words.add(base.replace(/s$/, '')); else p.words.add(base + 's'); } }
  return [...out.values()];
}
const placeWordRe = w => new RegExp('(^|[^a-z])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)', 'i');
function placesIn(text, places) { const t = String(text || '').toLowerCase(); if (!t.trim()) return []; const out = []; for (const p of places) if ([...p.words].some(w => placeWordRe(w).test(t)) && !out.includes(p.name)) out.push(p.name); return out; }
function placeOf(obs) {
  if (!obs) return []; const places = sitePlaces(); const found = [];
  const take = (text) => { for (const n of placesIn(text, places)) if (!found.includes(n)) found.push(n); };
  take([obs.noticed, obs.wonder].filter(Boolean).join('\n'));
  if (obs.kaymbu && obs.kaymbu.subject) take(obs.kaymbu.subject);
  // the plan the observation was kept for names the small group's signed-up space, or where it happens
  const pr = obs.planId && store.recs.plans.get(obs.planId); const p = pr && !pr.deleted && pr.doc;
  if (p) { if (p.space && p.space.spaceName) take(p.space.spaceName); if (p.where) take(p.where); }
  else if (obs.smallGroup) {
    // the group's Individual plan of that week, when the observation names none, gives its signed-up space
    const wk = obs.week || (obs.at ? mondayFor(laDayOf(obs.at)) : '');
    for (const [, r] of store.recs.plans) { const q = r && !r.deleted && r.doc; if (!q || q.type !== 'individual' || q.weekOf !== wk || !(q.groups || [q.group]).includes(obs.smallGroup)) continue; if (q.space && q.space.spaceName) take(q.space.spaceName); if (q.where) take(q.where); }
  }
  // the Individual plan's sign-up is the calendar space for the group, booked on the calendar from the plan, so the
  // calendar space is read through the plan above. An observation kept with the weekly bin happened where the bin is opened.
  if (obs.bin) take('kitchen');
  return found.slice(0, 4);
}
// the same, with the educator's own calendar sign-up that day added, which takes a read of the calendar
async function placeOfWithCalendar(obs) {
  const found = placeOf(obs);
  try { if (obs && obs.at && obs.by && calendar.ready) { const day = laDayOf(obs.at); const c = await Promise.race([calendar.today({ director: false, name: obs.by }, day, day), new Promise(r => setTimeout(() => r(null), 4000))]);
    const sp = new Map(calendar.spaces().map(s => [s.id, s.name])); const who = nameKey(obs.by);
    for (const b of (c && c.bookings) || []) if (b && nameKey(b.by) === who) { const n = tidyPlace(sp.get(b.spaceId)); if (n && !found.includes(n)) found.push(n); } } } catch (e) {}
  return found.slice(0, 4);
}
// an observation's place is written the moment it is kept, once its words have settled, and never typed by anyone
// a place chosen by hand stays as it was chosen, and TREE never reads it again (November 6, 2026)
function placeSoon(id) { setTimeout(async () => { const r = store.recs.notices.get(id); const d = r && !r.deleted && r.doc; if (!d || d.placeSet) return;
  try { const pl = await placeOfWithCalendar(d); if (JSON.stringify(pl) === JSON.stringify(d.place || [])) return; d.place = pl; noteChange('notices', id); scheduleSave('notices', id); } catch (e) { log('Place not read for', id, e.message); } }, 1500).unref(); }
function threadPlace(t) { const out = []; const ids = new Set((t && t.evidence || []).map(e => e && (e.planId || e.id)).filter(Boolean));
  for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || !(d.threadId === t.id || ids.has(id))) continue; for (const pl of Array.isArray(d.place) ? d.place : placeOf(d)) if (!out.includes(pl)) out.push(pl); }
  return out; }
function projectPlace(x) { const out = []; for (const l of (x && x.threads) || []) { const tr = l && store.recs.threads.get(l.id); if (!tr || tr.deleted || !tr.doc) continue; for (const pl of threadPlace(tr.doc)) if (!out.includes(pl)) out.push(pl); }
  for (const n of projectNotices(x)) for (const pl of Array.isArray(n.place) ? n.place : []) if (!out.includes(pl)) out.push(pl); return out; }
/* The observations a project holds. Those kept for it, those the director added to its evidence, and every observation
   of each of its threads, since a project is read through its threads. Set aside ones are left out. The client's
   projNotices should follow this same rule. */
function projectNotices(x) {
  if (!x) return []; const out = new Map();
  const tids = new Set((x.threads || []).map(t => t && t.id).filter(Boolean));
  const fromEv = new Set((x.evidence || []).map(e => e && (e.planId || e.id)).filter(Boolean));
  for (const id of tids) { const d = store.recs.threads.get(id); if (d && !d.deleted && d.doc) for (const e of d.doc.evidence || []) if (e && (e.planId || e.id)) fromEv.add(e.planId || e.id); }
  const aside = new Set((x.setAside || []).map(a => a && a.id).filter(Boolean));
  for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || aside.has(id)) continue;
    if (d.projectId === x.id || fromEv.has(id) || (d.threadId && tids.has(d.threadId))) out.set(id, d); }
  return [...out.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
}
// the weekly place sheet, what is alive on site this week, for the printer. The garden's calendar for the week, each
// plant ready this month with its bed, the animals with their names and the week's care, and the weekly bin with its farms.
function placeSheet(me, mon) {
  mon = /^\d{4}-\d{2}-\d{2}$/.test(mon || '') ? mon : mondayFor(laDayOf(Date.now()));
  const mm = mon.slice(5, 7); let gs = null, tasks = [];
  try { gs = staff.garden && staff.garden.setupFor ? staff.garden.setupFor() : null; } catch (e) {}
  // the director's switch turns the garden tasks off an educator's place sheet too
  try { if (!(staff.garden.tasksOff && staff.garden.tasksOff(me))) for (let i = 0; i < 5; i++) { const d = addDay(mon, i); for (const t of staff.garden.tasksFor(d)) tasks.push({ day: d, text: t.text, bed: t.bedName || '', room: t.room || '', kind: t.kind, done: !!t.done }); } } catch (e) {}
  const beds = new Map(((gs && gs.beds) || []).map(b => [b.id, b]));
  const plants = ((gs && gs.plants) || []).filter(p => p && !p.planned && !p.hidden && (p.ready || []).includes(mm)).map(p => ({ name: p.common, where: p.where || (beds.get(p.bed) || {}).name || '', eat: p.eat || '' }));
  const animals = ((gs && gs.animals) || []).map(a => ({ name: a.name, names: (a.names || []).map(n => n && n.name).filter(Boolean), care: (a.care || []).map(c => c.text).filter(Boolean).slice(0, 4) }));
  let bin = null; for (const [, r] of store.recs.bins) { const b = r && !r.deleted && r.doc; if (!b || !b.date) continue; if (mondayFor(b.date) === mon) bin = { date: b.date, items: (b.items || []).map(i => ({ name: i.name, farms: i.farms || [] })) }; }
  const places = sitePlaces().map(p => p.name);
  return { week: mon, places, garden: { tasks, plants }, animals, bin };
}

/* ---------- a plan's reflection flows into the threads it follows ----------
   The page brings Final remarks to the threads a plan carries. Here the same words also reach a thread when the plan's
   Observation rationale quotes or links an observation that is in that thread, so a reflection on a thread's own
   observation joins the thread's evidence. One entry a plan, marked via reflection, replaced when the words change and
   taken out when the plan no longer touches the thread. A thread the page already wrote the reflection to is left alone. */
const AFTER_KEY = { individual: ['remarks', 'Final remarks'], smallgroup: ['reflection', 'After the week'] };
function sentFit(v, n) { const t = String(v || '').replace(/\s+/g, ' ').trim(); if (!n || t.length <= n) return t; const ss = t.match(/[^.!?]+(?:[.!?]+["'”’)]*|$)/g) || [t]; let out = ''; for (const x of ss) { const nx = (out + x).trim(); if (out && nx.length > n) break; out = nx; } return out || t; }
// the observations a plan quotes or links, by id, and by the first words of its What I noticed written into the plan
function planObservationIds(p) {
  const ids = new Set([...(p.noticeAdded || []), ...(p.noticeUsed || []), ...((p.source && p.source.ids) || []), ...(p.evidenceRefs || []).filter(r => r && r.kind === 'obs').map(r => r.id)].filter(Boolean));
  const text = String((p.fields || {}).observation || '').replace(/\s+/g, ' ');
  if (text.trim().length >= 20) for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || ids.has(id)) continue; const bit = String(d.noticed || '').replace(/\s+/g, ' ').trim().slice(0, 50); if (bit.length >= 20 && text.includes(bit)) ids.add(id); }
  return ids;
}
function flowReflection(pid) {
  const pr = store.recs.plans.get(pid); const p = pr && !pr.deleted && pr.doc; if (!p || p.id === 'example' || !AFTER_KEY[p.type]) return 0;
  const [key, label] = AFTER_KEY[p.type]; const text = String((p.fields || {})[key] || '').trim();
  const off = new Set(p.threadOff || []); const obsIds = planObservationIds(p);
  const e = { planId: p.id, week: p.weekOf, room: p.classroom || '', section: label, obs: true, text: sentFit(text, 300), via: 'reflection' };
  let n = 0;
  for (const [tid, tr] of store.recs.threads) { const t = tr && !tr.deleted && tr.doc; if (!t) continue;
    const ev = Array.isArray(t.evidence) ? t.evidence : [];
    const own = p.threadId === tid || (p.threadLinks || []).some(l => l && l.id === tid);
    const inThread = id => { const nr = store.recs.notices.get(id); const d = nr && !nr.deleted && nr.doc; return !!d && (d.threadId === tid || ev.some(x => x && (x.planId || x.id) === id)); };
    const on = !off.has(tid) && !!text && (own || [...obsIds].some(inThread));
    const pageWrote = ev.some(x => x && x.planId === p.id && x.auto === 'reflection');
    const i = ev.findIndex(x => x && x.planId === p.id && x.via === 'reflection');
    if (on && !pageWrote) { if (i < 0) t.evidence = [...ev, e]; else if (ev[i].text !== e.text || ev[i].week !== e.week) t.evidence = ev.map((x, j) => j === i ? e : x); else continue; }
    else if (i >= 0) t.evidence = ev.filter((x, j) => j !== i);
    else continue;
    tr.local = true; noteChange('threads', tid); scheduleSave('threads', tid); n++;
  }
  if (n) log('Reflection of plan', pid, 'reached', n, 'thread' + (n === 1 ? '' : 's'));
  return n;
}

/* ---------- a lens's picks, written back on the observations ----------
   When a lens reading is kept, each observation it quotes takes the lens's id in lensIds, added once, so threads, plans
   and PD can read which lens found it without opening the scan. A plan the lens quotes is left as it is. */
function writeLensIds(scanId) {
  const sr = store.recs.scans.get(scanId); const s = sr && !sr.deleted && sr.doc; if (!s || s.kind !== 'lens' || !Array.isArray(s.moments)) return 0;
  const prog = (store.recs.settings.get('program') || {}).doc || {};
  const lensId = String(s.lensId || (Array.isArray(prog.lenses) && prog.lenses[0] && prog.lenses[0].id) || 'lens1');
  let n = 0;
  for (const m of s.moments) { const id = m && m.planId; const nr = id && store.recs.notices.get(id); const d = nr && !nr.deleted && nr.doc; if (!d) continue;
    const have = Array.isArray(d.lensIds) ? d.lensIds : []; if (have.includes(lensId)) continue;
    d.lensIds = [...have, lensId]; nr.local = true; noteChange('notices', id); scheduleSave('notices', id); n++; }
  if (n) log('Lens', lensId, 'written on', n, 'observation' + (n === 1 ? '' : 's'));
  return n;
}

/* ---------- followed threads a project may take in ----------
   The week's project reading also reads each active project against the threads the team follows that it does not
   hold yet. Each thread's question and last eight quotes are set beside the project's experience, reading, intent and
   classes, and the quick model names the ones whose children are pursuing what the project is about. They wait on the
   project as threadSuggest for the director, and leave it when the thread is added or turned down. */
async function suggestThreadsForProject(pid) {
  const pr = store.recs.projects.get(pid); const x = pr && !pr.deleted && pr.doc; if (!x || (x.status || 'active') !== 'active') return { none: true };
  const have = new Set((x.threads || []).map(t => t && t.id).filter(Boolean)); const no = new Set(x.threadSuggestNo || []);
  const rooms = [...new Set([x.home, ...(x.classrooms || []).map(c => c && c.room)].filter(Boolean))];
  const cands = [];
  for (const [tid, tr] of store.recs.threads) { const t = tr && !tr.deleted && tr.doc; if (!t || t.status === 'closed' || t.unfollowed || have.has(tid) || no.has(tid)) continue;
    cands.push({ id: tid, name: String(t.name || '').slice(0, 80), question: String(t.question || '').slice(0, 200), classroom: t.classroom || '', team_notes: String(t.notes || '').trim().slice(0, 400), quotes: (t.evidence || []).slice(-8).map(e => String(e && e.text || '').slice(0, 160)).filter(Boolean) }); }
  const clear = () => { if (x.threadSuggest && x.threadSuggest.length) { delete x.threadSuggest; pr.local = true; noteChange('projects', pid); scheduleSave('projects', pid); } };
  if (!cands.length) { clear(); return { suggest: [], key: 'none' }; }
  const about = { name: String(x.name || '').slice(0, 120), experience: String(x.experience || '').slice(0, 600), underneath: String(x.underneath || '').slice(0, 500), intent: String(x.intent != null ? x.intent : (x.decision && x.decision.why) || '').slice(0, 500), classes: rooms.length ? rooms : 'the whole school',
    evidence: projectNotices(x).slice(0, 12).map(n => String(n.noticed || '').slice(0, 200)) };
  const keyNow = sha(JSON.stringify(about) + '|' + cands.map(c => c.id + ':' + c.quotes.length).join(',')).toString('hex').slice(0, 16);
  if (x.threadSuggestKey === keyNow) return { same: true, key: keyNow, suggest: x.threadSuggest || [] };
  if (!anthropicKey()) return { off: true };
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  if (suggestTimes.length >= SUGGEST_PER_HOUR) return { busy: true }; suggestTimes.push(now);
  const prompt = `Educators at a preschool are following this project. A project is the team's reading of a deeper question children are working on.\n${JSON.stringify(about)}\nThese are threads the team follows that the project does not hold. A thread is a question children keep returning to, with the last words that joined it.\n${JSON.stringify(cands)}\nName only the threads whose children are pursuing what this project is about, so the project would read the thread as part of its question. A shared place or material alone is not enough, and a thread in another class can fit when the question is the same. Answer with JSON only, in the form {"fits":[{"id":"...","why":"one short plain sentence, no colons and no dashes"}]}, and {"fits":[]} when none fit.`;
  let out = null;
  try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 1200 });
    if (res.status !== 200) return { busy: true };
    const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { return { busy: true }; }
  const ok = new Set(cands.map(c => c.id));
  const suggest = (Array.isArray(out && out.fits) ? out.fits : []).filter(f => f && ok.has(f.id)).map(f => ({ id: f.id, why: suggestClean(f.why), at: now }));
  x.threadSuggestKey = keyNow; if (suggest.length) x.threadSuggest = suggest; else delete x.threadSuggest;
  pr.local = true; noteChange('projects', pid); scheduleSave('projects', pid);
  log(`Project ${pid} read against the followed threads, ${suggest.length} of ${cands.length} fit`);
  return { suggest, key: keyNow };
}
// a thread added to the project, or turned down, leaves the waiting list on the project's next save
function tidyThreadSuggest(pid) {
  const pr = store.recs.projects.get(pid); const x = pr && !pr.deleted && pr.doc; if (!x || !Array.isArray(x.threadSuggest)) return;
  const have = new Set((x.threads || []).map(t => t && t.id)); const no = new Set(x.threadSuggestNo || []);
  const keep = x.threadSuggest.filter(s => s && !have.has(s.id) && !no.has(s.id));
  if (keep.length === x.threadSuggest.length) return;
  if (keep.length) x.threadSuggest = keep; else delete x.threadSuggest;
}

/* ---------- a team inquiry gathers observations by the need it names ----------
   An open inquiry names what the child might be trying to get, the needs of the Idea bank, and may have begun from one of
   its behaviors. Each observation of the last eight weeks whose words carry a need's or the behavior's words is matched
   first by those words and then read in one batch by the quick model, which keeps only the ones that show the need.
   They wait with the week's finds on the inquiry, as candidates the director accepts or sets aside, and nobody tags
   anything for it. */
const NEED_WORDS = {
  'Moving things through the air (trajectory schema)': ['throw', 'threw', 'thrown', 'throwing', 'toss', 'tossed', 'tossing', 'drop', 'dropped', 'dropping', 'launch', 'flinging', 'flung', 'kick', 'kicked', 'kicking'],
  'Knocking down and changing things (transformation schema)': ['knock', 'knocked', 'knocking', 'crash', 'crashed', 'smash', 'smashed', 'topple', 'toppled', 'destroy', 'destroyed', 'mix', 'mixed', 'mixing', 'melt', 'melted', 'transform'],
  'Heavy work and strong force (proprioceptive input)': ['push', 'pushed', 'pushing', 'pull', 'pulled', 'pulling', 'carry', 'carried', 'carrying', 'lift', 'lifted', 'lifting', 'drag', 'dragged', 'dragging', 'heavy', 'dig', 'digging', 'dug', 'squeeze', 'squeezed'],
  'Enclosing and hiding (enclosure and enveloping schemas)': ['hide', 'hid', 'hiding', 'hidden', 'cover', 'covered', 'covering', 'wrap', 'wrapped', 'wrapping', 'inside', 'fence', 'fort', 'tent', 'blanket', 'enclose', 'enclosed', 'box'],
  'Carrying and moving things (transporting schema)': ['carry', 'carried', 'carrying', 'wagon', 'bucket', 'buckets', 'basket', 'wheelbarrow', 'transport', 'transported', 'hauled', 'hauling', 'moved', 'moving', 'load', 'loaded', 'loading'],
  'Joining and separating (connecting schema)': ['connect', 'connected', 'connecting', 'join', 'joined', 'joining', 'tie', 'tied', 'tying', 'tape', 'taped', 'glue', 'glued', 'attach', 'attached', 'link', 'linked', 'track', 'tracks', 'chain', 'apart', 'separate', 'separated'],
  'Spinning and rolling (rotation schema)': ['spin', 'spun', 'spinning', 'roll', 'rolled', 'rolling', 'twirl', 'twirled', 'twirling', 'wheel', 'wheels', 'turn', 'turned', 'turning', 'round', 'circle', 'circles'],
  'Lining up and arranging (positioning schema)': ['line up', 'lined up', 'lining up', 'in a line', 'in a row', 'rows', 'arrange', 'arranged', 'arranging', 'sort', 'sorted', 'sorting', 'pattern', 'patterns', 'on top of', 'underneath'],
  'Seeing from new angles (orientation schema)': ['upside down', 'hang', 'hanging', 'hung', 'flip', 'flipped', 'flipping', 'headstand', 'between their legs', 'between his legs', 'between her legs', 'look through', 'looked through', 'lying under', 'lay under', 'look down', 'looked down'],
  'Height and risk (risky play)': ['climb', 'climbed', 'climbing', 'jump', 'jumped', 'jumping', 'high', 'higher', 'tall', 'ladder', 'balance', 'balanced', 'balancing', 'edge', 'swing', 'swung', 'swinging', 'leap', 'leaped', 'risk'],
  'Power and being capable (competence)': ['myself', 'by myself', 'i can', 'i did it', 'strong', 'big kid', 'help', 'helped', 'helping', 'job', 'jobs', 'capable', 'proud', 'try again', 'tried again'],
  'Belonging and having a place (attachment and belonging)': ['friend', 'friends', 'together', 'join', 'belong', 'belongs', 'my turn', 'left out', 'alone', 'lonely', 'miss', 'missed', 'mama', 'mommy', 'daddy', 'papa', 'family', 'welcome', 'included'],
  'Seeking sensation (sensory seeking)': ['loud', 'louder', 'bang', 'banged', 'banging', 'crash', 'spin', 'squish', 'squished', 'squishy', 'mud', 'messy', 'water', 'splash', 'splashed', 'splashing', 'crawl', 'crawled', 'crawling', 'bump', 'bumped', 'bumping'],
  'Avoiding sensation (sensory sensitivity)': ['cover', 'covered', 'ears', 'too loud', 'noisy', 'noise', 'hands over', 'sticky', 'wet', 'itchy', 'scratchy', 'bright', 'quiet', 'quieter', 'away', 'backed', 'flinch', 'flinched', 'overwhelm', 'overwhelmed'],
  'Steadying the body and feelings (self-regulation)': ['calm', 'calmed', 'calming', 'breath', 'breathe', 'breathing', 'cried', 'crying', 'tears', 'upset', 'frustrated', 'frustration', 'angry', 'mad', 'melt', 'meltdown', 'settle', 'settled', 'rock', 'rocked', 'rocking', 'hug', 'hugged', 'cuddle', 'cuddled', 'waited', 'waiting']
};
function inquiryNotices(x) {
  const own = new Set(x.obs || []), ts = new Set(x.threads || []);
  for (const tid of ts) { const t = store.recs.threads.get(tid); for (const e of (t && !t.deleted && t.doc.evidence) || []) if (e && e.planId) own.add(e.planId); }
  const out = []; for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (d && (own.has(id) || (d.threadId && ts.has(d.threadId)))) out.push(d); }
  return out;
}
async function gatherForInquiry(qid) {
  const qr = store.recs.inquiries.get(qid); const x = qr && !qr.deleted && qr.doc; if (!x || (x.status || 'open') !== 'open') return { none: true };
  const needs = (Array.isArray(x.ibNeeds) ? x.ibNeeds : []).filter(n => NEED_WORDS[n]);
  let beh = null; try { beh = x.ibFrom && staff.ideabank.behaviorFor ? staff.ideabank.behaviorFor(x.ibFrom) : null; } catch (e) {}
  const words = new Map(); for (const n of needs) for (const w of NEED_WORDS[n]) words.set(w, n);
  for (const w of (beh && beh.keywords) || []) words.set(String(w).toLowerCase(), beh.label || 'the behavior');
  if (!words.size) return { suggest: [], key: 'none' };
  const have = new Set(inquiryNotices(x).map(n => n.id)); const no = new Set(x.foundNo || []); const waiting = new Set(((x.found && x.found.items) || []).map(i => i && i.id));
  const since = Date.now() - 56 * 864e5, seen = new Set(), cands = [];
  for (const [id, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || (d.at || 0) < since || have.has(id) || no.has(id) || waiting.has(id)) continue;
    if (x.room && d.classroom !== x.room && !(d.classrooms || []).includes(x.room)) continue;
    const key = d.group || id; if (seen.has(key)) continue; seen.add(key);
    const text = [d.noticed, d.wonder].filter(Boolean).join(' '); if (text.split(/\s+/).length < 6) continue;
    const hits = []; for (const [w, n] of words) if (placeWordRe(w).test(text) && !hits.includes(n)) hits.push(n);
    if (hits.length) cands.push({ id, at: d.at || 0, words: text.slice(0, 500), matched: hits }); }
  cands.sort((a, b) => b.at - a.at); const ask = cands.slice(0, 30);
  if (!ask.length) return { suggest: [], key: 'none' };
  const about = { question: String(x.name || '').slice(0, 200), what_the_team_sees: String(x.see || '').slice(0, 600), hypotheses: (x.hyps || []).filter(h => h && !h.setAside).map(h => String(h.text || '').slice(0, 300)), what_to_watch_for: String(x.watch || '').slice(0, 400), needs, behavior: beh ? beh.label : undefined };
  const keyNow = sha(JSON.stringify(about) + '|' + ask.map(c => c.id).join(',')).toString('hex').slice(0, 16);
  if (x.needKey === keyNow) return { same: true, key: keyNow };
  if (!anthropicKey()) return { off: true };
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  if (suggestTimes.length >= SUGGEST_PER_HOUR) return { busy: true }; suggestTimes.push(now);
  const prompt = `Educators at a preschool are thinking through this team inquiry about a child's development and their own practice.\n${JSON.stringify(about)}\nThese observations carry words that may belong to one of the needs or the behavior the inquiry names. Each lists what matched.\n${JSON.stringify(ask.map(c => ({ id: c.id, words: c.words, matched: c.matched })))}\nName only the observations that show a child pursuing one of those needs, or the behavior, or a time it went well. A matching word used another way is not enough. Phrase any reading of a child's idea or behavior as a hypothesis, beginning with words such as Perhaps or It may be. Answer with JSON only, in the form {"fits":[{"id":"...","why":"one short plain sentence, no colons and no dashes"}]}, and {"fits":[]} when none fit.`;
  let out = null;
  try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 1500 });
    if (res.status !== 200) return { busy: true };
    const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { return { busy: true }; }
  const byId = new Map(ask.map(c => [c.id, c]));
  const items = (Array.isArray(out && out.fits) ? out.fits : []).filter(f => f && byId.has(f.id)).map(f => ({ id: f.id, why: suggestClean(f.why), from: 'need', need: byId.get(f.id).matched[0] }));
  x.needKey = keyNow;
  if (items.length) { const cur = (x.found && Array.isArray(x.found.items)) ? x.found.items : []; x.found = { at: Math.max(now, (x.found && x.found.at) || 0), items: [...cur, ...items] }; }
  qr.local = true; noteChange('inquiries', qid); scheduleSave('inquiries', qid);
  log(`Inquiry ${qid} gathered by need, ${items.length} of ${ask.length} fit`);
  return { suggest: items, key: keyNow };
}

/* ---------- the week's findings, kept by week ----------
   What the week's reading found is written over each week on the scans and the projects. A copy of each week's findings
   is kept as reports/<week>-findings.json, the threads found and joined, the patterns, the lens moments, and the
   observations waiting on each project and inquiry, so a Readings page can show this week beside earlier ones. It is
   written again whenever a scan or a waiting list of the current week changes. */
function weekFindings(wk) {
  const inWeek = t => t && mondayFor(laDayOf(t)) === wk;
  const out = { id: wk + '-findings', kind: 'findings', week: wk, threads: [], joined: [], patterns: [], lens: [], seenOnce: [], projects: [], inquiries: [], updatedAt: Date.now() };
  for (const [sid, r] of store.recs.scans) { const s = r && !r.deleted && r.doc; if (!s || !inWeek(s.createdAt) || s.kind === 'compare') continue;
    const room = String(s.room || sid).replace(/^(lens|moments)-/, '').replace(/^[^-]+-/, '') || 'All';
    if (s.kind === 'lens') { for (const m of s.moments || []) if (m && m.planId) out.lens.push({ lens: s.lensName || '', lensId: s.lensId || '', room: s.room, id: m.planId, quote: String(m.quote || '').slice(0, 300), language: m.language || '' }); }
    else if (s.kind === 'moments') { for (const p of s.patterns || []) if (p && p.name) out.patterns.push({ room: String(s.room || '').replace(/^moments-/, ''), name: p.name, why: String(p.why || '').slice(0, 400), ids: p.ids || [], matchId: p.matchId || '' }); }
    else if (Array.isArray(s.threads)) { for (const t of s.threads) if (t && t.name) out.threads.push({ room, name: t.name, question: String(t.question || '').slice(0, 300), trackedId: t.trackedId || '', ids: (t.evidence || []).map(e => e && e.planId).filter(Boolean) });
      for (const j of s.joined || []) if (j && j.id) out.joined.push({ room, id: j.id, name: j.name || '', n: j.n || 0 });
      // single moments that did not yet make a thread, kept so a later week can connect them
      for (const o of s.seenOnce || []) if (o && o.planId) out.seenOnce.push({ room, id: o.planId, idea: String(o.idea || '').slice(0, 240) }); }
  }
  for (const [id, r] of store.recs.projects) { const x = r && !r.deleted && r.doc; if (!x) continue; const items = (x.found && inWeek(x.found.at) ? x.found.items : []) || [];
    if (items.length || (x.threadSuggest || []).length) out.projects.push({ id, name: x.name || '', found: items.map(i => ({ id: i.id, why: i.why || '' })), threads: (x.threadSuggest || []).map(s => ({ id: s.id, why: s.why || '' })) }); }
  for (const [id, r] of store.recs.inquiries) { const x = r && !r.deleted && r.doc; if (!x) continue; const items = (x.found && inWeek(x.found.at) ? x.found.items : []) || [];
    if (items.length) out.inquiries.push({ id, name: x.name || '', found: items.map(i => ({ id: i.id, why: i.why || '', from: i.from || 'reading' })) }); }
  return out;
}
let findingsTimer = null;
let weeklyHold = { device: '', at: 0 };
function keepFindingsSoon() { clearTimeout(findingsTimer); findingsTimer = setTimeout(() => { try { keepFindings(); } catch (e) { log('The week\'s findings could not be kept', e.message); } }, 2000); findingsTimer.unref(); }
function keepFindings() {
  if (!store.ready) return; const wk = mondayFor(laDayOf(Date.now())); const doc = weekFindings(wk); const id = doc.id;
  const cur = store.recs.reports.get(id); const was = cur && !cur.deleted && cur.doc ? cur.doc : null;
  const same = was && JSON.stringify(Object.assign({}, was, { updatedAt: 0 })) === JSON.stringify(Object.assign({}, doc, { updatedAt: 0 })); if (same) return;
  if (!was && !doc.threads.length && !doc.joined.length && !doc.patterns.length && !doc.lens.length && !doc.seenOnce.length && !doc.projects.length && !doc.inquiries.length) return;
  // a week filled in from the records of earlier in the year keeps what was filled in
  if (was && Array.isArray(was.filled)) { doc.filled = was.filled; for (const k of ['threads', 'patterns', 'seenOnce']) doc[k] = [...(was[k] || []).filter(x => x && x.filled), ...doc[k]]; }
  store.recs.reports.set(id, { doc: Object.assign(doc, { updatedByName: 'TREE' }), sha: cur && cur.sha, path: `reports/${id}.json`, local: true });
  noteChange('reports', id); scheduleSave('reports', id);
}

/* ---------- cycle health, for the director's Today ----------
   The current week's gaps in the planning cycle, counted from the records. Educators with no observation that wonders
   this week, followed threads with no plan this week, plans whose reflection is still unwritten after their week, and
   plans with writing that were never sent. Names go with each count. */
function cycleHealth() {
  const mon = mondayFor(laDayOf(Date.now())), sun = addDay(mon, 6), since = addDay(mon, -28);
  const plans = []; for (const [, r] of store.recs.plans) { const p = r && !r.deleted && r.doc; if (p && p.id !== 'example' && !p.blank && PLAN_KINDS.includes(p.type) && /^\d{4}-\d{2}-\d{2}$/.test(p.weekOf || '')) plans.push(p); }
  const names = rosterNames().filter(n => !isFormerEducator(n));
  const wondered = new Set(); for (const [, r] of store.recs.notices) { const d = r && !r.deleted && r.doc; if (!d || !d.at) continue; const day = laDayOf(d.at); if (day >= mon && day <= sun && String(d.wonder || '').trim()) wondered.add(nameKey(d.by)); }
  const noWonder = names.filter(n => !wondered.has(nameKey(n)));
  const noPlan = []; for (const [tid, tr] of store.recs.threads) { const t = tr && !tr.deleted && tr.doc; if (!t || t.status === 'closed' || t.unfollowed) continue;
    const ev = new Set((t.evidence || []).map(e => e && e.planId).filter(Boolean));
    const has = plans.some(p => p.weekOf === mon && !(p.threadOff || []).includes(tid) && (p.threadId === tid || (p.threadLinks || []).some(l => l && l.id === tid) || ev.has(p.id)));
    if (!has) noPlan.push({ id: tid, name: String(t.name || '').slice(0, 80), room: t.classroom || '' }); }
  const label = p => `${p.classroom ? p.classroom + ' ' : ''}${p.type === 'classroom' ? 'Classroom plan' : p.type === 'smallgroup' ? 'Small Group plan' : 'Individual plan'}, week of ${p.weekOf}`;
  const hasWords = p => Object.values(p.fields || {}).some(v => String(v || '').trim());
  const remarks = plans.filter(p => AFTER_KEY[p.type] && p.weekOf < mon && p.weekOf >= addDay(mon, -21) && hasWords(p) && !String((p.fields || {})[AFTER_KEY[p.type][0]] || '').trim()).map(p => ({ id: p.id, label: label(p), by: p.educator || '', week: p.weekOf }));
  const drafts = plans.filter(p => (p.status || 'draft') === 'draft' && !p.byDirector && p.weekOf <= mon && p.weekOf >= since && hasWords(p)).map(p => ({ id: p.id, label: label(p), by: p.educator || '', week: p.weekOf }));
  // a closed week asks for no Wonder and no plan
  if (closedWeeks.week(mon)) { noWonder.length = 0; noPlan.length = 0; }
  return { week: mon, noWonder: { count: noWonder.length, names: noWonder }, threadsNoPlan: { count: noPlan.length, threads: noPlan }, remarksDue: { count: remarks.length, plans: remarks }, draftsNotSent: { count: drafts.length, plans: drafts } };
}
// counted once a minute at most, since every open of TREE asks for it
let cycleCache = null;
function cycleHealthCached() { if (!store.ready) return null; if (!cycleCache || cycleCache.rev !== rev || Date.now() - cycleCache.at > 60000) { try { cycleCache = { rev, at: Date.now(), out: cycleHealth() }; } catch (e) { log('Cycle health could not be counted', e.message); return null; } } return cycleCache.out; }

/* ---------- observations from a project's threads that fit the project ----------
   A thread can follow more than one project, so its observations join a project only when the director adds them. When the
   director opens a project, the quick model reads the observations of its threads that are not in it yet and names the ones
   that clearly fit, each with a short reason. The answer goes back to the director's page as a suggestion only. */
async function suggestForProject(pid, key) {
  const pr = store.recs.projects.get(pid); const x = pr && !pr.deleted && pr.doc; if (!x) return { none: true };
  const tids = new Set((x.threads || []).map(t => t && t.id).filter(Boolean)); if (!tids.size) return { suggest: [], key: 'none' };
  const fromEv = new Map();
  for (const id of tids) { const d = store.recs.threads.get(id); if (d && !d.deleted && d.doc) for (const e of d.doc.evidence || []) if (e && (e.planId || e.id)) fromEv.set(e.planId || e.id, id); }
  const skip = new Set([...(x.evidence || []).map(e => e && (e.planId || e.id)), ...(x.setAside || []).map(a => a && a.id), ...(x.suggestNo || []).map(a => a && a.id), ...(x.foundNo || [])].filter(Boolean));
  const seen = new Set(), cands = [];
  for (const [nid, nr] of store.recs.notices) { const n = nr.doc; if (nr.deleted || !n) continue;
    const tid = n.threadId && tids.has(n.threadId) ? n.threadId : fromEv.get(nid); if (!tid) continue;
    const docs = noticeGroupDocs(n); const lead = docs[0] || n; if (seen.has(lead.id)) continue; seen.add(lead.id);
    if (docs.some(d => d.projectId === x.id || skip.has(d.id))) continue;
    const words = [...new Set(docs.map(d => [d.noticed, d.wonder].filter(Boolean).join('\n').trim()).filter(Boolean))].join('\n').trim();
    if (words.split(/\s+/).filter(Boolean).length < 6) continue;
    cands.push({ id: lead.id, thread: tid, at: lead.at || 0, words: words.slice(0, 400) }); }
  cands.sort((a, b) => b.at - a.at); const ask = cands.slice(0, 40);
  if (!ask.length) return { suggest: [], key: 'none' };
  const about = { name: String(x.name || '').slice(0, 120), experience: String(x.experience || '').slice(0, 500), underneath: String(x.underneath || '').slice(0, 400), intent: String(x.intent != null ? x.intent : (x.decision && x.decision.why) || '').slice(0, 400) };
  const keyNow = sha(JSON.stringify(about) + '|' + ask.map(c => c.id + ':' + c.words.length).join(',')).toString('hex').slice(0, 16);
  if (key && key === keyNow) return { same: true, key: keyNow };
  if (!anthropicKey()) return { off: true };
  const now = Date.now(); while (suggestTimes.length && now - suggestTimes[0] > SUGGEST_WINDOW_MS) suggestTimes.shift();
  if (suggestTimes.length >= SUGGEST_PER_HOUR) return { busy: true }; suggestTimes.push(now);
  const tname = id => { const d = store.recs.threads.get(id); return d && d.doc ? String(d.doc.name || '').slice(0, 80) : ''; };
  // the team's notes on each thread say how the team approaches it, so the reading weighs them
  about.threads = [...tids].map(id => { const d = store.recs.threads.get(id); return d && d.doc ? { name: tname(id), question: String(d.doc.question || '').slice(0, 200), team_notes: String(d.doc.notes || '').trim().slice(0, 600) } : null; }).filter(Boolean);
  const prompt = `Educators at a preschool are following this project.\n${JSON.stringify(about)}\nThese observations were kept in threads the project follows. A thread can follow more than one project, so many of them belong to other work.\n${JSON.stringify(ask.map(c => ({ id: c.id, thread: tname(c.thread), words: c.words })))}\nName only the observations whose words clearly show the children doing, saying or wondering about what this project is about. When in doubt, leave it out. Answer with JSON only, in the form {"fits":[{"id":"...","why":"one short plain sentence"}]}, and {"fits":[]} when none clearly fit.`;
  let out = null;
  try { const res = await askClaude([{ type: 'text', text: prompt }], false, { max_tokens: 1500 });
    if (res.status !== 200) return { busy: true };
    const m = JSON.parse(res.text); const txt = (m.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)); } catch (e) { return { busy: true }; }
  const byId = new Map(ask.map(c => [c.id, c]));
  const clean = v => String(v || '').replace(/\s*[—–]\s*/g, ', ').replace(/:\s*/g, '. ').replace(/\s+/g, ' ').trim().slice(0, 160);
  const suggest = (Array.isArray(out && out.fits) ? out.fits : []).filter(f => f && byId.has(f.id)).map(f => ({ id: f.id, why: clean(f.why), thread: byId.get(f.id).thread, at: now }));
  log(`Project ${pid} read against its threads, ${suggest.length} of ${ask.length} fit`);
  return { suggest, key: keyNow };
}

// sites the newsletter's suggested reading may come from
const READING_SITES = ['developingchild.harvard.edu', 'earlychildhood.stanford.edu', 'reggiochildren.it', 'reggioalliance.org', 'healthychildren.org', 'aap.org', 'zerotothree.org', 'naeyc.org', 'cdc.gov', 'first5california.com', 'cde.ca.gov', 'extension.psu.edu', 'childmind.org', 'pbs.org', 'kidshealth.org', 'eatright.org', 'myplate.gov', 'janetlansbury.com', 'rie.org', 'understood.org'];

/* ---------- HTTP ---------- */
const ALLOWED_ORIGINS = ['https://renee-creator.github.io'].concat(String(process.env.ALLOWED_ORIGINS || '').split(',')).map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
/* The Second Saturday sign up page can be shown inside a page on the school's own website. The website builder puts it in
   a locked frame, and a request from inside a locked frame gives its origin as the word null. Only the three Second
   Saturday addresses below, which are open to the public with no sign in, answer such a request. Every other address
   still turns it away. */
const FRAMED_PUBLIC = new Set(['/public/secondsaturday', '/public/secondsaturday/signup', '/public/secondsaturday/img']);
function framedPublic(req) {
  if (String(req.headers.origin || '').toLowerCase() !== 'null') return false;
  try { return FRAMED_PUBLIC.has(new URL(req.url || '/', 'http://x').pathname); } catch (e) { return false; }
}
function corsFor(req) {
  const o = String(req.headers.origin || '').replace(/\/+$/, '').toLowerCase();
  return ALLOWED_ORIGINS.includes(o) || framedPublic(req) ? { 'Access-Control-Allow-Origin': req.headers.origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' } : {};
}
function send(req, res, status, headers, body) {
  try { if (res.headersSent) { res.end(); return; } res.writeHead(status, Object.assign({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, corsFor(req), headers)); res.end(body); }
  catch (e) { log('Could not send', e.message); }
}
// a large answer, such as the records TREE loads when it opens, is sent compressed when the browser accepts it, about a
// quarter of the size. The compressing runs off the main thread, so many phones opening at once do not hold each other up.
function json(req, res, status, obj) { jsonText(req, res, status, JSON.stringify(obj)); }
// the same, for an answer already written out as JSON
function jsonText(req, res, status, body) {
  if (body.length > 16384 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    zlib.gzip(Buffer.from(body, 'utf8'), { level: 6 }, (e, gz) => {
      if (e) { send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8' }, body); return; }
      send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' }, gz);
    });
    return;
  }
  send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8' }, body);
}
function err(req, res, status, message) {
  // each refusal is counted by the program watch, so the same trouble for many people becomes a plan of correction
  if (status !== 405 && typeof watch !== 'undefined') try { let name = ''; try { const s = readSession(req); name = s ? s.name : ''; } catch (e) {} watch.refused(req.url, status, message, name || who(req), !!req.treeBg); } catch (e) {}
  json(req, res, status, { error: message });
}
// the nightly backup holds every record, so it has its own key, BACKUP_KEY on Render. Until that is set it uses the inbox key.
let backupKeyNoted = false;
// a page's own reports to the program watch, at most twenty a minute for each person, so a page in a loop cannot flood it
const pageReports = new Map();
function pageReportOk(name) { const t = Date.now(), k = String(name || '').toLowerCase(); const r = pageReports.get(k); if (!r || t - r.at > 60000) { pageReports.set(k, { at: t, n: 1 }); return true; } return ++r.n <= 20; }
function backupKey() {
  const own = cleanKey(process.env.BACKUP_KEY); if (own) return own;
  if (!backupKeyNoted) { backupKeyNoted = true; log('The backup uses the inbox key. Set BACKUP_KEY on Render and in the backup script to give it its own.'); }
  return cleanKey(process.env.KAYMBU_INBOX_KEY);
}
// two keys compared in the same time whatever they hold, so a wrong key tells nothing about the right one
function keyMatch(given, key) {
  given = String(given || ''); key = String(key || ''); if (!given || !key) return false;
  const h = x => crypto.createHash('sha256').update(x).digest();
  return crypto.timingSafeEqual(h(given), h(key));
}
/* Who may ask for a backup. Once BACKUP_KEY is set on Render, only the X-Backup-Key header with that key is taken, and a
   key in the address or the body is refused. Until then the inbox key still works the way it did, in a header, the
   address or the body, so the nightly backup keeps running while the new key is set up. */
function backupAllowed(req, url, body) {
  const own = cleanKey(process.env.BACKUP_KEY), header = cleanKey(req.headers['x-backup-key'] || '');
  if (own) return keyMatch(header, own);
  const key = backupKey(); if (!key) return false;
  return keyMatch(header || cleanKey(req.headers['x-tree-key'] || url.searchParams.get('key') || (body && body.key) || ''), key);
}
// the largest backup answer the server builds. The mailbox script can take 50 MB, so this leaves room.
const BACKUP_MAX_BYTES = 40 * 1024 * 1024;
// pictures sent in one answer of the picture backup, counted before compressing. Pictures barely compress and grow a third as text, so this stays under the limit.
const PICTURES_MAX_BYTES = 24 * 1024 * 1024;
// a picture backup waiting for the mailbox script to say it is saved in Drive, by its token
const picturesPending = new Map();
function readBody(req, limit) {
  const max = limit || MAX_BODY_BYTES;
  return new Promise((resolve, reject) => {
    // a body the sender says is too large is refused before any of it is read
    if (Number(req.headers['content-length']) > max) { reject(new Error('too_big')); req.resume(); return; }
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('too_big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(new Error('bad_json')); } });
    req.on('error', reject);
  });
}
let readTimes = []; let readsRunning = 0; let stopping = false;
/* How photos were answered, counted and never named, so a slow day can be read by its parts (December 18, 2026). Each hour
   the counts go to the log and to the program watch's day, with how long photos waited for a turn at Drive, how long Drive
   took, how long resizing took, and the longest pause of the server's own loop. */
const photoStats = { asked: 0, disk: 0, memory: 0, drive: 0, shared: 0, resized: 0, waitMs: 0, driveMs: 0, resizeMs: 0 };
let loopDelay = null; try { loopDelay = require('perf_hooks').monitorEventLoopDelay({ resolution: 20 }); loopDelay.enable(); } catch (e) {}
function photoHour() {
  const p = Object.assign({}, photoStats); for (const k of Object.keys(photoStats)) photoStats[k] = 0;
  const loopMax = loopDelay ? Math.round(loopDelay.max / 1e6) : 0; if (loopDelay) loopDelay.reset();
  if (p.asked || loopMax > 200) log(`Photos in the last hour, ${p.asked} asked, ${p.disk} from a resized copy, ${p.memory} from memory, ${p.drive} from Drive, ${p.shared} sharing another's Drive read` + (p.drive ? `, each waiting ${Math.round(p.waitMs / p.drive)} ms for a turn and ${Math.round(p.driveMs / p.drive)} ms on Drive` : '') + (p.resized ? `, ${p.resized} resized in ${Math.round(p.resizeMs / p.resized)} ms each` : '') + `. Longest pause of the server loop ${loopMax} ms`);
  try { if (typeof watch !== 'undefined' && watch.tally) watch.tally(Object.assign({}, p, { loopMaxMs: loopMax })); } catch (e) {}
}
setInterval(photoHour, 3600e3).unref();
const fileCache = new Map(); let fileCacheBytes = 0; const FILE_CACHE_MAX = 256 * 1024 * 1024;
function cacheFile(id, buf) { if (buf.length > 8 * 1024 * 1024) return; fileCache.set(id, buf); fileCacheBytes += buf.length; for (const [k, v] of fileCache) { if (fileCacheBytes <= FILE_CACHE_MAX) break; fileCache.delete(k); fileCacheBytes -= v.length; } }
/* A photo at a display size. The staff room screen and the lists ask for 1920 or 1200 pixels on the long side, so the
   original, often 4000 pixels across, is made smaller once with sharp, kept on disk under the sizes folder and sent with
   a long cache life. The original is never changed. Without sharp the original is sent as it is. */
const PHOTO_WIDTHS = [1920, 1200];
const SIZES_DIR = process.env.PHOTO_SIZES_DIR || require('path').join(require('os').tmpdir(), 'tree-photo-sizes');
let sharpLib; try { sharpLib = require('sharp'); } catch (e) { sharpLib = null; }
const sizing = new Map();
const sizedFile = (id, w) => require('path').join(SIZES_DIR, w + '-' + id.replace(/[^A-Za-z0-9._-]/g, '_') + '.jpg');
async function sizedOnDisk(id, w) { try { return await require('fs').promises.readFile(sizedFile(id, w)); } catch (e) { return null; } }
async function sizedPhoto(id, buf, w) {
  const fs = require('fs');
  const file = sizedFile(id, w);
  const kept = await sizedOnDisk(id, w); if (kept) return kept;
  if (!sharpLib) throw new Error('sharp is not installed');
  const key = w + '|' + id; if (sizing.has(key)) return sizing.get(key);
  const work = (async () => {
    const out = await sharpLib(buf, { failOn: 'none' }).rotate().resize({ width: w, height: w, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
    try { await fs.promises.mkdir(SIZES_DIR, { recursive: true }); await fs.promises.writeFile(file + '.part', out); await fs.promises.rename(file + '.part', file); } catch (e) { log('Resized photo not kept on disk', e.message); }
    return out;
  })().finally(() => sizing.delete(key));
  sizing.set(key, work); return work;
}
// an observation still being written is a draft. It is kept in the records as the educator types, so it survives a
// change of phone, signing out or closing TREE, and only the educator who started it and the director see it.
// a draft is the educator's own, and so is a clip record, which names the educator its draft is for. The director receives every one.
const draftSeen = (kind, doc, name, director) => !OWN_KINDS.includes(kind) || director || (kind === 'screenings' ? screenSeen(doc, name) : !!doc && (nameKey(doc.by) === nameKey(name) || nameKey(doc.educator) === nameKey(name)));
/* The records TREE loads when it opens, written out as JSON. Everything but the drafts is the same for every sign-in
   of the same shape, director, kitchen or office, so that part is written out once per shape and kept thirty seconds
   while the records do not change, and only the drafts, which each educator sees their own of, are written per name.
   So a school of phones opening together after a restart writes the records out a few times, not once each. */
const snapCache = new Map();
function snapshotText(director, kitchen, office, name) {
  const key = [director ? 'd' : '', kitchen ? 'k' : '', office ? 'o' : ''].join('');
  let c = snapCache.get(key);
  if (!c || c.rev !== rev || Date.now() - c.at > 30000) {
    const out = {}; for (const k of KINDS) { if (OWN_KINDS.includes(k)) continue; out[k] = {}; if (DIRECTOR_KINDS.includes(k) && !director && !(k === 'grant' && office)) continue; if (OFFICE_KINDS.includes(k) && !office) continue; for (const [id, r] of store.recs[k]) if (!r.deleted && !(k === 'kaymbu' && id.startsWith('book')) && (!kitchen || kitchenSees(k, id)) && (director || !directorSetting(k, id))) out[k][id] = forViewer(k, r.doc, director, office); }
    c = { rev, at: Date.now(), text: JSON.stringify(out) }; snapCache.set(key, c);
  }
  const own = {}; for (const k of OWN_KINDS) { own[k] = {}; for (const [id, r] of store.recs[k]) if (!r.deleted && (!kitchen || kitchenSees(k, id)) && draftSeen(k, r.doc, name, director)) own[k][id] = forViewer(k, r.doc, director); }
  return c.text.slice(0, -1) + ',"drafts":' + JSON.stringify(own.drafts) + ',"clips":' + JSON.stringify(own.clips) + ',"screenings":' + JSON.stringify(own.screenings) + '}';
}
// the server's status, in full for the director in Settings, and without any counts on the page anyone can open
function statusLines() {
  const lines = [
    [store.ready, store.ready ? `Records are connected. ${store.recs.plans.size} plans and ${store.recs.threads.size} followed threads are loaded from the private records.` : (store.error || 'Records are still loading.')],
    [!!anthropicKey(), anthropicKey() ? 'The writing help key is saved, so writing help is available.' : 'No writing help key is saved. Add ANTHROPIC_API_KEY under Environment to turn on writing help.'],
    [TEACHERS.length > 0, TEACHERS.length ? `${TEACHERS.length} educator passcodes are set. ${TEACHERS.some(t => isDirector(t.name)) ? 'The director has access.' : 'No director yet, so set DIRECTOR_NAMES.'}` : 'No educator passcodes are set. Add TEACHER_PASSCODES under Environment, like FirstName=a long passcode.'],
  ];
  lines.push(calendar.statusLine());
  lines.push(kaymbuInbox.statusLine());
  lines.push(kaymbuPull.statusLine());
  lines.push(videoClips.statusLine());
  lines.push(feedBin.statusLine());
  lines.push(menuIntake.statusLine());
  { const st = storageNow(); lines.push([true, photosDrive.on() ? `Photos kept in Google Drive, ${st.inDrive}. Still in the records, ${st.photos}.` : 'Photos are kept in the records. Google Drive is not set up.']); }
  if (store.saveError) lines.unshift([false, store.saveError]);
  else if (saveWarn()) lines.unshift([false, saveWarn()]);
  if (SKIPPED_PASSCODES) lines.push([false, `${SKIPPED_PASSCODES} passcode entries were ignored. Each must be a passcode of at least 6 characters, or Name=passcode.`]);
  return lines;
}
// the status page anyone can open names no model, no repository and no counts. Each part says only whether it works.
function statusPage(req, res) {
  const all = statusLines(); const ok = all.every(([x]) => x);
  const lines = [[ok, ok ? 'The TREE server is running, and every part of it is working.' : 'The TREE server is running. A part of it needs attention.'], [true, 'The director sees each part in TREE, in Settings, Server status.']];
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TREE server status</title></head><body style="font-family:system-ui,sans-serif;font-size:18px;line-height:1.5;max-width:680px;margin:32px auto;padding:0 16px"><h1 style="font-size:22px">TREE server</h1><p>The server is running.</p>' +
    lines.map(([ok, t]) => `<p style="font-weight:600;color:${ok ? '#1a7f37' : '#b42318'}">${ok ? 'WORKING.' : 'NEEDS ATTENTION.'} ${t}</p>`).join('') +
'</body></html>';
  send(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8' }, html);
}

/* ---------- Staff room display ----------
   A screen in the staff room shows what is alive in TREE through the day, read only. It opens with its own long key,
   made by the director in Settings, and that key reaches nothing but this one picture of the program. Observations kept
   for a team inquiry stay off it, as they stay off walls, and an inquiry shows only when the director lets it. An inquiry
   whose observations name one child stays off until the director turns it on. */
const displaySeen = { at: 0 };
function displayDoc() { const r = store.recs.settings.get('display'); return r && !r.deleted && r.doc ? r.doc : null; }
function displayKey() { const d = displayDoc(); return d && typeof d.key === 'string' ? d.key : ''; }
function setDisplay(fields, by) {
  const cur = store.recs.settings.get('display');
  store.recs.settings.set('display', { doc: Object.assign({ id: 'display' }, fields, { updatedByName: by, savedAt: Date.now() }), sha: cur && cur.sha, path: 'settings/display.json', local: true });
  noteChange('settings', 'display'); scheduleSave('settings', 'display');
}
function displayView() { const d = displayDoc() || {}; return { key: d.key || '', madeAt: d.madeAt || 0, madeBy: d.madeBy || '', seenAt: displaySeen.at || 0 }; }
// an inquiry's children, read from its own observations and the observations of its threads, the way the inquiry page reads them
function inquiryChildren(x, notices) {
  const own = new Set(x.obs || []), ts = new Set(x.threads || []);
  for (const tid of ts) { const t = store.recs.threads.get(tid); for (const e of (t && !t.deleted && t.doc.evidence) || []) if (e && e.planId) own.add(e.planId); }
  const kids = new Set();
  for (const n of notices) if (own.has(n.id) || (n.threadId && ts.has(n.threadId))) for (const c of n.children || []) kids.add(c);
  return kids;
}
function inquiryShows(x, notices) { if (x.display === true) return true; if (x.display === false) return false; return inquiryChildren(x, notices).size !== 1; }
/* Gatherings, Second Saturday and Play Garden, are participation items marked with the gathering they belong to. The
   director and the office keep them on the Gatherings page. Every educator reads their plans, toolkits and documentation
   there too, with how many signed up for each volunteer job and never which families. */
const GATHERING_KINDS = ['second-saturday', 'play-garden', 'garden-visit', 'work-day'];
/* Gatherings stay hidden from educators until the director releases them, the whole page or one gathering at a time,
   with the switches in Settings, Releases. Families see nothing of a gathering until it is released either. The
   director and the office, who plan them, always see them. */
const gthConfDoc = () => { const r = store.recs.participation.get('gatherings'); return r && !r.deleted && r.doc ? r.doc : {}; };
const gthReleased = (it, conf) => { conf = conf || gthConfDoc(); if (!it) return false; if ((conf.release || {}).page) return true;
  if (it.gathering) return !!it.released;
  if (it.gatheringId) { const g = store.recs.participation.get(it.gatheringId); return !!(g && !g.deleted && g.doc && g.doc.released); } return true; };
const gthSees = name => !!name && (isDirector(name) || isOffice(name));
function gatheringsFor(who) {
  const all = []; for (const [id, r] of store.recs.participation) if (r && !r.deleted && r.doc) all.push(Object.assign({ id }, r.doc));
  const conf = all.find(x => x.id === 'gatherings') || {}; const planner = gthSees(who);
  const jobs = all.filter(x => x.kind === 'item' && x.gatheringId);
  const list = all.filter(x => x.kind === 'item' && GATHERING_KINDS.includes(x.gathering) && (planner || gthReleased(x, conf))).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
    .map(x => ({ id: x.id, gathering: x.gathering, title: x.title || '', date: x.date || '', start: x.start || '', end: x.end || '', gardenDay: !!x.gardenDay, ready: x.open !== false, plan: x.plan || '', toolkit: x.toolkit || '', documentation: x.documentation || '', docLink: x.docLink || '',
      coming: (x.signups || []).length, signedUp: x.gathering === 'second-saturday' ? staff.secondsat.counts(x.id) : null, spots: Number(x.spots) || 0, released: gthReleased(x, conf), jobs: jobs.filter(j => j.gatheringId === x.id).map(j => ({ title: j.title || '', spots: Number(j.spots) || 0, taken: (j.signups || []).length, pointPerson: j.pointPerson || '' })) }));
  return { toolkits: Object.assign({ 'second-saturday': '', 'play-garden': '', 'garden-visit': '', 'work-day': '' }, conf.toolkits || {}), toolkitPages: staff.toolkits(), list, page: !!(conf.release || {}).page, open: planner || !!(conf.release || {}).page || list.length > 0 };
}
async function displayFeed() {
  const live = k => { const out = []; for (const [id, r] of store.recs[k]) if (r && !r.deleted && r.doc) out.push(Object.assign({ id }, r.doc)); return out; };
  const trim = (s, n) => { s = String(s || '').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim(); if (s.length <= n) return s; const cut = s.slice(0, n); const sp = cut.lastIndexOf(' '); return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;.\s]+$/, '') + '…'; };
  const fk = makeFileKey();
  const photoOf = n => (n && n.photo && typeof n.photo.id === 'string' && ID_RE.test(n.photo.id)) ? { src: photoSrc(n.photo.id), w: Number(n.photo.w) || 0, h: Number(n.photo.h) || 0 } : null;
  const kids = new Map(live('children').filter(c => c.status !== 'withdrawn').map(c => [c.id, c]));
  const roomsOf = n => { const r = []; for (const x of [n.classroom, ...(Array.isArray(n.classrooms) ? n.classrooms : [])]) if (x && !r.includes(x)) r.push(x); for (const id of n.children || []) { const c = kids.get(id); if (c && c.classroom && !r.includes(c.classroom)) r.push(c.classroom); } return r; };
  const notices = live('notices');
  const inquiries = live('inquiries');
  const held = new Set(); for (const x of inquiries) for (const id of x.obs || []) held.add(id);
  // a Moment Kaymbu kept for staff only is for educators in TREE, and stays off the staff room display
  const shown = notices.filter(n => !held.has(n.id) && photoOf(n) && !(n.kaymbu && n.kaymbu.internal)).sort((a, b) => (b.at || 0) - (a.at || 0));
  const now = Date.now();
  let recent = shown.filter(n => now - (n.at || 0) < 28 * 864e5);
  if (recent.length < 10) recent = shown.slice(0, 10);
  // photos and observations take turns across the classes, so no one class fills the screen
  const byRoom = list => { const groups = new Map(); for (const n of list) { const r = roomsOf(n)[0] || ''; if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); } const out = []; const gs = [...groups.values()]; for (let i = 0; out.length < list.length; i++) for (const g of gs) if (g[i]) out.push(g[i]); return out; };
  // one photo from each observation, so a post with many photos takes one place, the largest photo of the post
  { const best = new Map(); for (const n of recent) { const k = n.group || n.id; const p = photoOf(n); const size = (p.w || 1) * (p.h || 1);
      const b = best.get(k); if (!b || size > b.size) best.set(k, { n, size }); }
    recent = recent.filter(n => best.get(n.group || n.id).n === n); }
  // the four weeks take turns through the day. The pick changes each hour, the newest week always has a place.
  { const hour = Math.floor(now / 36e5); const mix = id => crypto.createHash('sha1').update(id + '|' + hour).digest().readUInt32BE(0);
    const newest = recent.filter(n => now - (n.at || 0) < 7 * 864e5).slice(0, 12);
    const rest = recent.filter(n => !newest.includes(n)).sort((a, b) => mix(a.id) - mix(b.id)).slice(0, 36 - newest.length);
    recent = [...newest, ...rest].sort((a, b) => (b.at || 0) - (a.at || 0)); }
  recent = byRoom(recent.slice(0, 36));
  const moments = recent.map(n => ({ id: n.id, at: n.at || 0, photo: photoOf(n), noticed: trim(n.noticed, 300), wonder: trim(n.wonder, 200), rooms: roomsOf(n),
    children: (n.children || []).map(id => kids.get(id)).filter(Boolean).map(c => String(c.first || '').trim()).filter(Boolean).slice(0, 6) }));
  const latestPhoto = test => { const n = shown.find(test); return n ? photoOf(n) : null; };
  const firstName = s => String(s || '').trim().split(/\s+/)[0] || '';
  // observations kept in words alone, over the same recent stretch as the photos. One still waiting for its photo stays off.
  // clips take turns with the photos, the last four weeks or else the newest six, each playing through once
  const clipOk = n => n.clip && n.clip.id && /^[a-z0-9]{6,40}$/i.test(String(n.clip.id)) && store.recs.clips.has(n.clip.id) && !held.has(n.id) && !(n.kaymbu && n.kaymbu.internal);
  const vprog = settingDoc('program');
  const clipsAll = vprog.videoClipsOn ? notices.filter(clipOk).sort((a, b) => (b.at || 0) - (a.at || 0)) : [];
  let clipsRecent = clipsAll.filter(n => now - (n.at || 0) < 28 * 864e5); if (clipsRecent.length < 6) clipsRecent = clipsAll.slice(0, 6);
  const clipList = byRoom(clipsRecent.slice(0, 8)).map(n => ({ id: n.id, at: n.at || 0, src: '/clip/' + encodeURIComponent(n.clip.id) + '?t=' + encodeURIComponent(photoKey('clip-' + n.clip.id)),
    cover: n.clip.cover && typeof n.clip.cover.id === 'string' && ID_RE.test(n.clip.cover.id) ? photoSrc(n.clip.cover.id) : '', seconds: Number(n.clip.seconds) || 0, noticed: trim(n.noticed, 300), rooms: roomsOf(n), sound: !!vprog.videoDisplaySound,
    children: (n.children || []).map(id => kids.get(id)).filter(Boolean).map(c => String(c.first || '').trim()).filter(Boolean).slice(0, 6) }));
  const wordsAll = notices.filter(n => !held.has(n.id) && !n.photo && !n.clip && !(n.kaymbu && n.kaymbu.internal) && String(n.noticed || '').trim()).sort((a, b) => (b.at || 0) - (a.at || 0));
  let wordsRecent = wordsAll.filter(n => now - (n.at || 0) < 28 * 864e5);
  if (wordsRecent.length < 4) wordsRecent = wordsAll.slice(0, 4);
  const words = byRoom(wordsRecent.slice(0, 12)).map(n => ({ id: n.id, at: n.at || 0, noticed: trim(n.noticed, 420), wonder: trim(n.wonder, 240), rooms: roomsOf(n), by: firstName(n.kaymbu && n.kaymbu.sentBy ? '' : n.by),
    children: (n.children || []).map(id => kids.get(id)).filter(Boolean).map(c => String(c.first || '').trim()).filter(Boolean).slice(0, 6) }));
  // the reflection educators write once a week has passed, Final remarks on an Individual plan and After the week on a Small Group plan
  const sinceWeek = addDay(mondayFor(laDayOf(now)), -21);
  const AFTER = { individual: ['remarks', 'Final remarks'], smallgroup: ['reflection', 'After the week'] };
  const reflections = live('plans').filter(p => p.id !== 'example' && !p.blank && AFTER[p.type] && /^\d{4}-\d{2}-\d{2}$/.test(p.weekOf || '') && p.weekOf >= sinceWeek && String((p.fields || {})[AFTER[p.type][0]] || '').trim())
    .sort((a, b) => b.weekOf.localeCompare(a.weekOf) || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8)
    .map(p => ({ id: p.id, label: AFTER[p.type][1], text: trim(p.fields[AFTER[p.type][0]], 460), by: firstName(p.educator), room: p.classroom || '', group: p.type === 'smallgroup' ? trim(p.group, 40) : '', week: p.weekOf }));
  // moments the director found through a lens, the plan's or observation's own words, shown only while those words are still there
  const squash = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const PLAN_NAME = { classroom: 'Classroom plan', individual: 'Individual plan', smallgroup: 'Small Group plan' };
  const lensSeen = new Set(); const lensMoments = [];
  for (const sc of live('scans').filter(s => s.kind === 'lens' && Array.isArray(s.moments) && s.moments.length && now - (s.createdAt || 0) < 56 * 864e5).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) {
    for (const m of sc.moments) {
      if (lensMoments.length >= 6) break;
      const q = String(m && m.quote || '').trim(); if (!q || !m.planId || held.has(m.planId) || lensSeen.has(m.planId + '|' + squash(q))) continue;
      const pr = store.recs.plans.get(m.planId), nr = store.recs.notices.get(m.planId);
      const p = pr && !pr.deleted && pr.doc, n = !p && nr && !nr.deleted && nr.doc; if (!p && !n) continue;
      const src = p ? Object.values(p.fields || {}).join(' ') + ' ' + (p.web ? JSON.stringify(p.web) : '') : [n.noticed, n.wonder].join(' ');
      if (!squash(src).includes(squash(q))) continue;
      lensSeen.add(m.planId + '|' + squash(q));
      lensMoments.push({ id: sc.id + '.' + m.planId + '.' + lensMoments.length, lens: trim(sc.lensName, 80), quote: trim(q, 300), language: trim(m.language, 40),
        found: p ? PLAN_NAME[p.type] || 'plan' : 'observation', by: firstName(p ? p.educator : (n.kaymbu && n.kaymbu.sentBy ? '' : n.by)), room: p ? p.classroom || '' : roomsOf(n)[0] || '', week: p ? p.weekOf || '' : n.week || '', at: n ? n.at || 0 : 0 });
    }
  }
  // threads the school is following now, with the last words that joined them
  const threads = live('threads').filter(t => !t.unfollowed && ['emerging', 'growing', 'deepening'].includes(t.status || 'emerging'))
    .sort((a, b) => String(b.lastWeek || '').localeCompare(String(a.lastWeek || '')) || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)).slice(0, 10)
    .map(t => { const ev = (t.evidence || []).filter(e => e && String(e.text || '').trim()); const evIds = new Set(ev.map(e => e.planId));
      // the newest words by their week, then by when they joined, and by their place in the list only when both are the same
      const newest = ev.map((e, i) => [e, i]).sort((a, b) => String(b[0].week || '').localeCompare(String(a[0].week || '')) || (Number(b[0].at) || 0) - (Number(a[0].at) || 0) || b[1] - a[1])[0];
      return { id: t.id, name: trim(t.name, 80), question: trim(t.question, 220), room: t.classroom || '', weeks: (t.weeks || []).length, words: newest ? trim(newest[0].text, 220) : '',
        photo: latestPhoto(n => n.threadId === t.id || evIds.has(n.id)) }; });
  const projects = live('projects').filter(x => x.status !== 'closed').sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)).slice(0, 8)
    .map(x => {
      // a project's photos are its own observations, tagged for it or added to it by the director, as on its page
      const evIds = new Set((x.evidence || []).map(e => e && (e.planId || e.id)).filter(Boolean));
      const out = new Set((x.setAside || []).map(a => a && a.id).filter(Boolean));
      const rooms = [...new Set([x.home, ...(x.classrooms || []).map(c => c && c.room)].filter(Boolean))];
      return { id: x.id, name: trim(x.name, 80), experience: trim(x.experience, 260), underneath: trim(x.underneath, 260), intent: trim(x.intent != null ? x.intent : (x.decision && x.decision.why), 260), rooms,
        threads: (x.threads || []).map(t => { const d = t && store.recs.threads.get(t.id); return d && !d.deleted ? trim(d.doc.name, 60) : ''; }).filter(Boolean).slice(0, 4),
        photo: latestPhoto(n => (n.projectId === x.id || evIds.has(n.id)) && !out.has(n.id)) }; });
  const prog = store.recs.settings.get('program'); const pv = prog && !prog.deleted && prog.doc ? prog.doc : {};
  const lensList = Array.isArray(pv.lenses) && pv.lenses.length ? pv.lenses : pv.lens ? [Object.assign({ year: true }, pv.lens)] : [];
  // a lens shows its whole description beside its questions, with a photo from a moment it found lately when there is one
  const lensPhoto = name => { for (const sc of live('scans').filter(x => x.kind === 'lens' && Array.isArray(x.moments) && squash(x.lensName) === squash(name)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) for (const m of sc.moments) { const n = m && byPhotoId.get(m.planId); if (n) return photoOf(n); } return null; };
  const byPhotoId = new Map(shown.map(n => [n.id, n]));
  const lenses = lensList.filter(l => l && l.year && String(l.name || '').trim()).map(l => ({ name: trim(l.name, 80), description: trim(l.description, 1200), questions: (Array.isArray(l.questions) ? l.questions : []).map(q => trim(q, 160)).filter(Boolean).slice(0, 8), photo: lensPhoto(l.name) }));
  const inq = inquiries.filter(x => x.status !== 'closed' && x.status !== 'resting' && String(x.name || '').trim() && inquiryShows(x, notices))
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)).slice(0, 6)
    .map(x => ({ id: x.id, name: trim(x.name, 120), room: x.room || '', see: trim(x.see, 260), watch: trim(x.watch, 200), lookAgain: /^\d{4}-\d{2}-\d{2}$/.test(x.lookAgain || '') ? x.lookAgain : '',
      tries: (x.tries || []).filter(t => t && String(t.text || '').trim()).slice(-2).map(t => trim(t.text, 160)) }));
  // the week ahead from the school's calendars, with birthdays. Family conferences and meals stay on their own screens.
  const today = laDayOf(now), until = addDay(today, 6);
  let week = [], birthdays = [];
  try { const c = await Promise.race([calendar.today({ director: false }, today, until), new Promise(r => setTimeout(() => r(null), 8000))]);
    if (c && Array.isArray(c.events)) { const names = new Map(((c.settings && c.settings.calendars) || []).map(x => [x.id, x.name]));
      // a staff birthday shows only on its day, as its own slide with the name alone
      birthdays = c.events.filter(e => e && String(e.id || '').startsWith('tbday.staff.') && String(e.start || '').slice(0, 10) === today).map(e => trim(String(e.title || '').replace(/'s birthday$/, ''), 40)).filter(Boolean);
      week = c.events.filter(e => e && !e.conf && e.cal !== 'tconf' && e.cal !== 'tmenu' && !String(e.id || '').startsWith('tbday.staff.')).map(e => ({ title: trim(e.title, 90), start: String(e.start || ''), end: String(e.end || ''), allDay: !!e.allDay, birthday: e.cal === 'tbday', cal: names.get(e.cal) || '' }))
        .sort((a, b) => a.start.localeCompare(b.start)).slice(0, 14); } } catch (e) { log('The display could not read the calendar', e.message); }
  // today's food, from the month's menu, and this week's FEED bin
  let menu = null;
  for (const m of live('menus')) { const d = m.days && m.days[today]; if (d && !d.closed) { const monday = new Date(today + 'T12:00:00Z').getUTCDay() === 1;
    menu = { am: trim(d.am, 120), lunch: trim(d.lunch, 160), pm: monday ? '' : trim(d.pm, 120) }; if (!menu.am && !menu.lunch && !menu.pm) menu = null; break; } }
  const mon = mondayFor(today), sun = addDay(mon, 6);
  const binDoc = live('bins').filter(b => b.date >= mon && b.date <= sun && Array.isArray(b.items) && b.items.length).sort((a, b) => a.date.localeCompare(b.date))[0];
  const bin = binDoc ? { date: binDoc.date, label: trim(binDoc.label, 60), items: binDoc.items.map(i => ({ name: trim(i && i.name, 50), farm: trim(i && Array.isArray(i.farms) ? i.farms[0] : '', 50) })).filter(i => i.name).slice(0, 14) } : null;
  // DRDP in practice. A level an educator reviewed and accepted from an observation, shown with that observation, the
  // measure's official definition and the official wording of the level, so the team sees what a measure looks like in real
  // play. It is always evidence from our documentation, never a DRDP rating. Observations kept for an inquiry stay out.
  const drdp = []; const byId = new Map(notices.map(n => [n.id, n]));
  const lvName = l => DRDP_LV[l] || String(l || '');
  const lvKey = (levels, l) => { if (!levels) return ''; if (levels[l]) return l; const k = Object.keys(DRDP_LV).find(c => DRDP_LV[c] === l); return k && levels[k] ? k : ''; };
  for (const c of kids.values()) {
    for (const x of Object.values((c.drdp && c.drdp.items) || {})) {
      if (!x || (x.status !== 'accepted' && x.status !== 'changed') || !x.level || !x.code || !x.src || x.src.kind !== 'notices') continue;
      const n = byId.get(x.src.id); if (!n || held.has(n.id) || !photoOf(n)) continue;
      const view = x.view === 'it' ? 'it' : 'ptk'; const m = DRDP_DESC && DRDP_DESC[view] && DRDP_DESC[view][x.code];
      const k = m ? lvKey(m.levels, x.level) : '';
      drdp.push({ id: n.id + '.' + x.code + '.' + crypto.createHash('sha1').update(String(c.id)).digest('hex').slice(0, 10), at: x.reviewedAt || 0, code: x.code, measure: m ? trim(m.name, 90) : '', def: m ? trim(m.def, 260) : '',
        level: lvName(x.level), emerging: !!x.emerging, descriptor: k ? trim(m.levels[k], 260) : '', view: view === 'it' ? 'Infant and Toddler View' : 'Preschool Transitional Kindergarten View',
        child: String(c.first || '').trim(), rooms: roomsOf(n), photo: photoOf(n), noticed: trim(n.noticed, 200), seen: n.at || 0, by: String(x.reviewedBy || '').trim() });
    }
  }
  // the most recently reviewed first, one to a measure, so the screens show a range of the instrument
  const codes = new Set(); const drdpShown = drdp.sort((a, b) => b.at - a.at).filter(d => !codes.has(d.code) && codes.add(d.code)).slice(0, 6);
  // stories the team has made to read with children, the cover and the first pages that have a photo
  const byNote = new Map(notices.map(n => [n.id, n]));
  const stories = live('stories').filter(st => st && st.reviewed && !st.offShare && String(st.title || '').trim() && (st.pages || []).some(p => String(p && p.lines || '').trim()))
    .sort((a, b) => (b.updatedAt || b.at || 0) - (a.updatedAt || a.at || 0)).slice(0, 4)
    .map(st => { const cover = photoOf(byNote.get(st.coverPhoto)) || (st.pages || []).map(p => photoOf(byNote.get(p && p.photo))).find(Boolean) || null;
      const pages = (st.pages || []).filter(p => p && String(p.lines || '').trim()).map(p => ({ heading: trim(p.heading, 60), lines: String(p.lines).split('\n').map(l => trim(l, 120)).filter(Boolean).slice(0, 3), photo: photoOf(byNote.get(p.photo)) }))
        .filter(p => p.photo && !(cover && p.photo.src === cover.src)).slice(0, 2);
      return { id: st.id, title: trim(st.title, 90), cover: trim(st.cover, 90), room: st.classroom || '', group: st.group || '', photo: cover, pages }; })
    .filter(st => st.photo);
  // finished Documentation slides, a title, the team's words and a photo, with children's names as the director chose for display
  const allKids = live('children').filter(c => c && c.first);
  const nameMode = (pv.print && pv.print.names) || 'first';
  const docSlides = live('slides').filter(x => String(x.title || '').trim() && String(x.text || '').trim())
    .map(x => { const ph = (x.photos || []).map(id => byNote.get(id)).find(n => n && !held.has(n.id) && photoOf(n)); return ph ? { x, ph } : null; }).filter(Boolean)
    .sort((a, b) => (b.x.updatedAt || b.x.at || 0) - (a.x.updatedAt || a.x.at || 0)).slice(0, 6)
    .map(({ x, ph }) => { const mode = x.names || nameMode; const extra = (x.quotes || []).map(q => (q && q.name || '') + ' - ' + (q && q.words || '')).join('\n');
      const nm = t => namesForDisplay(t, mode, extra, allKids);
      return { id: x.id, title: trim(nm(x.title), 90), text: trim(nm(x.text), 420), photo: photoOf(ph), rooms: roomsOf(ph).length ? roomsOf(ph) : (x.classroom ? [x.classroom] : []), at: ph.at || x.at || 0,
        quotes: (x.quotes || []).filter(q => q && String(q.words || '').trim()).slice(0, 2).map(q => ({ words: trim(nm(q.words), 160), by: nameCredit(q.name, mode, allKids) })) }; });
  // a recent moment of children with food, from the food words, for the food slide
  const FOODW = /\b(cook|cooking|bake|baking|bread|dough|soup|salad|tast(e|ed|ing)|harvest(ed|ing)?|garden|seeds?|chop|peel|wash(ed|ing)? the|fruit|vegetables?|apples?|pumpkins?|squash|kale|lettuce|carrots?|tomato(es)?|eggs?|feed bin|farm bin|snack)\b/i;
  const fm = shown.find(n => now - (n.at || 0) < 21 * 864e5 && FOODW.test(String(n.noticed || '') + ' ' + String(n.wonder || '')));
  const foodMoment = fm ? { id: fm.id, at: fm.at || 0, photo: photoOf(fm), noticed: trim(fm.noticed, 300), wonder: trim(fm.wonder, 200), rooms: roomsOf(fm), children: [] } : null;
  // Proud Moments and Kudos shared with everyone at Fulton
  let proud = []; try { proud = staff.displayMoments(); } catch (e) {}
  // a note the director sends to all staff shows that day, as its own quiet slide. A note to one person never shows.
  const notes = staffNotes().filter(x => x.to === 'all' && x.day === today).map(x => ({ id: x.id, text: trim(x.text, 600), by: firstName(x.by) }));
  // one plant from the children's plant guide each day, as its own quiet slide, once the Garden is ready
  // one Garden entry a day, a plant, an animal, a creature or tracks, as its own quiet slide, once the Garden is ready
  let plant = null; try { const x = staff.garden.ofTheDay(today); if (x) plant = { id: x.id, kind: x.kind, common: x.name, botanical: x.botanical, words: x.words, wonder: x.wonder, eat: x.eat, gather: false, photo: x.photo && x.photo.own && ID_RE.test(x.photo.own) ? { src: photoSrc(x.photo.own) } : x.photo && /^https:\/\/(inaturalist-open-data\.s3\.amazonaws\.com|static\.inaturalist\.org)\//.test(x.photo.url || '') ? { src: x.photo.url, credit: x.photo.credit } : null }; } catch (e) {}
  // the gatherings coming in the next eight weeks, Second Saturday and Play Garden, with the jobs still looking for help
  let gatherings = []; try { const end = addDay(today, 56); gatherings = gatheringsFor('').list.filter(g => g.date && g.date >= today && g.date <= end).slice(0, 4).map(g => ({ id: g.id, title: trim(g.title, 90), date: g.date, start: g.start, gathering: g.gathering, gardenDay: g.gardenDay, ready: g.ready, jobs: g.jobs.map(j => ({ title: trim(j.title, 60), open: j.spots ? Math.max(0, j.spots - j.taken) : null })) })); } catch (e) { gatherings = []; }
  // three quotes a day from the director's list, the same all day
  const QT = require('./quotes-text.js'); let quotes = [];
  try { quotes = QT.forDay(QT.list(staff.wordingDoc('display-quotes')), today, 3).map(([words, by], i) => ({ id: today + '-' + i, words: trim(words, 300), by: trim(by, 80) })); } catch (e) {}
  return { at: now, today, moments, clips: clipList, words, reflections, lensMoments, threads, projects, lenses, inquiries: inq, week, menu, bin, foodMoment, drdp: drdpShown, stories, slides: docSlides, proud, birthdays, notes, plant, gatherings, quotes };
}
// children's names on display documentation, the same rule TREE's slides print with. First names, first name and last
// initial, initials, or no names at all. The educators' words never change otherwise.
function shownKidName(first, last, mode) { if (mode === 'none') return ''; if (mode === 'initials') return first[0] + '.'; if (mode === 'full' && last) return first + ' ' + last[0] + '.'; return first; }
function namesForDisplay(text, mode, extra, kidsList) {
  let t = String(text || ''); if (!mode || mode === 'first') return t;
  const named = new Set(kidsList.map(c => String(c.first || '').trim()).filter(n => /^[A-Za-z][A-Za-z'-]*$/.test(n)));
  for (const line of (t + '\n' + (extra || '')).split('\n')) { const m = line.match(/^([A-Z][a-z]+)(?: \[\?\])? - /); if (m) named.add(m[1]); }
  const names = [...named].sort((a, b) => b.length - a.length);
  const lastOf = n => { const c = kidsList.find(x => x.first === n && x.status !== 'withdrawn') || kidsList.find(x => x.first === n); return c ? c.last || '' : ''; };
  t = t.split('\n').map(line => { const m = line.match(/^([A-Z][a-z]+)( \[\?\])? - (.+)$/); if (m && names.includes(m[1])) return mode === 'none' ? '\u201c' + m[3] + '\u201d' : shownKidName(m[1], lastOf(m[1]), mode) + ' - ' + m[3]; return line; }).join('\n');
  for (const n of names) { const re = new RegExp('\\b' + n + '\\b(?!\\s+[Gg]roup)(?:\\s+[A-Z]\\.)?', 'g'); t = t.replace(re, mode === 'none' ? 'a child' : shownKidName(n, lastOf(n), mode)); }
  if (mode === 'none') t = t.replace(/\ba child and a child\b/g, 'two children').replace(/(^|[.!?]\s+|\n)(a child|two children)/g, (m, p, w) => p + w[0].toUpperCase() + w.slice(1));
  return t;
}
function nameCredit(name, mode, kidsList) { if (!name || mode === 'none') return ''; const n = String(name).replace(/ \[\?\]$/, ''); const c = kidsList.find(x => x.first === n); return shownKidName(n, c ? c.last || '' : '', mode || 'first'); }

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://x'); const path = url.pathname;
  if (req.method === 'OPTIONS') { send(req, res, 204, {}, undefined); return; }
  if (req.method === 'GET' && (path === '/' || path === '/status')) { statusPage(req, res); return; }
  // for Render's health check. 200 once every record, the calendar and the educator records have loaded, 503 before.
  if ((req.method === 'GET' || req.method === 'HEAD') && path === '/ready') { const ok = store.ready && calendar.ready && staff.isReady(); send(req, res, ok ? 200 : 503, { 'Content-Type': 'text/plain; charset=utf-8' }, req.method === 'HEAD' ? undefined : ok ? 'ready' : 'loading'); return; }
  if (req.method === 'GET' && path === '/health') { json(req, res, 200, { ok: true, ready: store.ready, error: store.error || undefined, saveError: store.saveError || undefined, saveWarn: saveWarn() || undefined, bootId: BOOT_ID }); return; }

  // a book's print file, downloaded by Lulu with the key in its address (November 15, 2026)
  if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/lulu-file/')) { lulu.serve(req, res, path, url.searchParams); return; }
  // a clip plays in a video element, which cannot send a header, so its address carries a key for that clip alone, made
  // the way a photo's key is. The video is fetched from the TREE Drive once and sent from this server's disk, in ranges.
  if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/clip/')) {
    const open = { 'Access-Control-Allow-Origin': '*', 'Vary': 'Origin', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Accept-Ranges': 'bytes' };
    let id = ''; try { id = decodeURIComponent(path.slice(6)); } catch (e) {}
    if (!/^[a-z0-9]{6,40}$/i.test(id) || !checkPhotoKey(url.searchParams.get('t') || '', 'clip-' + id)) { send(req, res, 403, Object.assign({ 'Content-Type': 'text/plain' }, open), 'This link has expired. Open it again from TREE.'); return; }
    if (!store.ready) { send(req, res, 503, Object.assign({ 'Content-Type': 'text/plain' }, open), 'TREE is still starting.'); return; }
    let f = null; try { f = await videoClips.fileFor(id); } catch (e) { log('A clip could not be fetched to play', id, e.message); send(req, res, 502, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Could not load the clip from Google Drive.'); return; }
    if (!f) { send(req, res, 404, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Not found'); return; }
    const fs = require('fs'); let size = 0; try { size = fs.statSync(f.file).size; } catch (e) {}
    if (!size) { send(req, res, 404, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Not found'); return; }
    const m = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/); let a = 0, b = size - 1, code = 200;
    if (m && (m[1] || m[2])) { if (m[1]) { a = Number(m[1]); if (m[2]) b = Math.min(size - 1, Number(m[2])); } else { a = Math.max(0, size - Number(m[2])); }
      if (!(a <= b) || a >= size) { send(req, res, 416, Object.assign({ 'Content-Range': 'bytes */' + size }, open), ''); return; } code = 206; }
    const head = Object.assign({ 'Content-Type': f.type, 'Content-Length': b - a + 1, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }, code === 206 ? { 'Content-Range': `bytes ${a}-${b}/${size}` } : {}, open);
    try { res.writeHead(code, head); if (req.method === 'HEAD') { res.end(); return; } const rs = fs.createReadStream(f.file, { start: a, end: b }); rs.on('error', () => { try { res.destroy(); } catch (e) {} }); rs.pipe(res); } catch (e) { log('Could not send a clip', e.message); }
    return;
  }
  // original form files are opened in an img or a new tab, which cannot send a header, so the session rides in the address
  // a photo at a display size, /photo/<id>?w=1920 or ?w=1200, is the same photo made smaller once and kept on disk
  const sized = req.method === 'GET' && path.startsWith('/photo/') ? PHOTO_WIDTHS.includes(Number(url.searchParams.get('w'))) ? Number(url.searchParams.get('w')) : 1920 : 0;
  if (req.method === 'GET' && (path.startsWith('/original/') || sized)) {
    // the key in the address is the permission, so any page of TREE may read the picture, and the answer never depends on who asked
    const open = { 'Access-Control-Allow-Origin': '*', 'Vary': 'Origin', 'Cross-Origin-Resource-Policy': 'cross-origin' };
    let id = ''; try { id = decodeURIComponent(path.slice(sized ? 7 : 10)); } catch (e) {}
    // a photo asked for by work TREE does by itself, a reading or the readable copies, says so in its address. It waits
    // behind photos people are looking at, and a slow one is not counted as slow for people (November 21, 2026).
    if (url.searchParams.get('bg') === '1') req.treeBg = true;
    if (!checkPhotoKey(url.searchParams.get('t') || '', id)) { log('Photo refused, the key has expired or is for another photo'); send(req, res, 403, Object.assign({ 'Content-Type': 'text/plain' }, open), 'This link has expired. Open it again from TREE.'); return; }
    // an educator's certificates and forms open only through their records, for them and the director
    // original PD materials open only through the PD library, for the director and the module's presenters
    if (/^staff-|^pdorig-/.test(id)) { log('Educator record file refused through a photo link'); send(req, res, 403, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Open this from the records page in TREE.'); return; }
    let o = store.originals.get(id);
    // a photo saved while the list of records was being read can be missing from it, so the records are asked directly
    if (!o && ID_RE.test(id) && store.ready) {
      const r = await gh('GET', `/repos/${RECORDS_REPO}/contents/originals/${encodeURIComponent(id)}?ref=${encodeURIComponent(store.branch)}&fresh=${Date.now()}`);
      if (r.status === 200 && r.json && r.json.sha) { o = { path: `originals/${id}`, sha: r.json.sha, size: r.json.size }; store.originals.set(id, o); log('Photo found in the records directly', id.slice(0, 60)); }
    }
    if (!o && (store.unlisted || []).length) listUnlisted();
    if (!o || !ID_RE.test(id)) { log('Photo not found', id.slice(0, 60));
      // a photo another copy of the server kept while this one started is found by reading the records again, at most every five minutes
      if (store.ready && Date.now() - (store.photoRecheckAt || 0) > 5 * 60e3) { store.photoRecheckAt = Date.now(); recheckRecords().catch(e => log('Could not read the records again', e.message)); } send(req, res, 404, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Not found'); return; }
    const ext = id.split('.').pop().toLowerCase();
    const type = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] || 'application/octet-stream';
    // a small copy already made is sent from disk at once, without fetching the original from Drive or GitHub
    if (sized && /^image\/(jpeg|png|webp)$/.test(type)) { const small = await sizedOnDisk(id, sized); if (small) { photoStats.asked++; photoStats.disk++; send(req, res, 200, Object.assign({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' }, open), small); return; } }
    // photos kept with moments are shown on every card, so recent ones are held here rather than fetched from GitHub each time
    let buf = fileCache.get(id);
    photoStats.asked++; if (buf) photoStats.memory++;
    if (!buf && o.drive) {
      try { const po = { low: !!req.treeBg }; buf = await photosDrive.read(o, po); if (!po.shared) cacheFile(id, buf); if (po.shared) photoStats.shared++; else { photoStats.drive++; photoStats.waitMs += po.wait || 0; photoStats.driveMs += po.drive || 0; } req.treePhoto = { wait: po.wait || 0, drive: po.drive || 0 }; }
      catch (e) { log('Photo could not be read from Google Drive', id.slice(0, 60), e.message); send(req, res, 502, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Could not load the photo from Google Drive.'); return; }
    }
    if (!buf) {
      const b = await readPhoto(o.sha);
      if (b.status !== 200) { log('Photo could not be read from GitHub', id.slice(0, 60), b.status); send(req, res, 502, Object.assign({ 'Content-Type': 'text/plain' }, open), 'Could not load the file from GitHub.'); return; }
      buf = b.buf; cacheFile(id, buf);
    } else { fileCache.delete(id); fileCache.set(id, buf); }
    if (sized && /^image\/(jpeg|png|webp)$/.test(type)) {
      try { const r0 = Date.now(); const small = await sizedPhoto(id, buf, sized); photoStats.resized++; photoStats.resizeMs += Date.now() - r0; if (req.treePhoto) req.treePhoto.resize = Date.now() - r0; send(req, res, 200, Object.assign({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' }, open), small); return; }
      catch (e) { log('Photo could not be resized, the original is sent', id.slice(0, 60), e.message); }
    }
    send(req, res, 200, Object.assign({ 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' }, open), buf);
    return;
  }
  // the program watch's findings for the monitoring agent outside TREE, with its own key, WATCH_KEY on Render. Names are taken out.
  if (req.method === 'GET' && path === '/watch/report') {
    const key = cleanKey(process.env.WATCH_KEY), given = cleanKey(req.headers['x-tree-key'] || '');
    if (!key || !given || !sameText(given, key)) { json(req, res, 403, { error: 'Not allowed' }); return; }
    if (!store.ready) await loadAll();
    try { await watchTick(); } catch (e) {}
    json(req, res, 200, Object.assign(watch.view(true), { status: statusLines().map(([ok, text]) => ({ ok: !!ok, text: watchScrub(text) })), bootId: BOOT_ID, up: Math.round(process.uptime()) })); return;
  }
  if (req.method !== 'POST') { err(req, res, 405, 'Not allowed'); return; }
  // the mailbox script's key, when it rides in a header or the address, is checked before a large email is read
  if (path.startsWith('/inbound/') && !path.startsWith('/inbound/backup')) {
    const key = cleanKey(process.env.KAYMBU_INBOX_KEY); const early = cleanKey(req.headers['x-tree-key'] || url.searchParams.get('key') || '');
    // with no key set on Render the inbox is off, so nothing is read at all
    if (!key || (early && !sameText(early, key))) { req.resume(); log('Inbox email refused before reading,', key ? 'the key is not right' : 'the inbox key is not set'); err(req, res, 403, 'Not allowed'); return; }
  }
  // the Kaymbu inbox is called by the school's Apps Script, not a page, so it carries its own key rather than a sign-in
  if (path === '/inbound/kaymbu') {
    let b; try { b = await readBody(req, INBOUND_MAX_BYTES); } catch (e) { err(req, res, 400, 'The email could not be read.'); return; }
    if (!store.ready) await loadAll();
    await kaymbuInbox.handle(req, res, url, b, (status, obj) => json(req, res, status, obj)); return;
  }
  // the nightly backup, asked for by the mailbox script every night. Waiting saves are written first, then every
  // record kind comes back as one gzipped JSON bundle the script keeps in Google Drive. Sign-ins stay out, since they hold passcodes.
  if (path === '/inbound/backup' || path === '/inbound/backup/pictures' || path === '/inbound/backup/saved') {
    let b = {}; try { b = await readBody(req, 64 * 1024); } catch (e) { b = {}; }
    if (!backupAllowed(req, url, b)) { log('Backup refused, the key is missing or wrong' + (cleanKey(process.env.BACKUP_KEY) ? ', and only the X-Backup-Key header is taken' : '')); err(req, res, 403, 'Not allowed'); return; }
    if (!store.ready) await loadAll();
    if (!store.ready) { err(req, res, 503, 'The records could not be loaded, so there is nothing to back up yet.'); return; }
    // the mailbox script says a file is saved in Drive. The card in Settings counts a night only once this arrives.
    if (path === '/inbound/backup/saved') {
      const what = b.kind === 'pictures' ? 'pictures' : 'records', now = Date.now();
      if (what === 'pictures') {
        const p = picturesPending.get(String(b.token || '')); if (!p) { err(req, res, 404, 'That picture backup is not known. Ask for the pictures again.'); return; }
        picturesPending.delete(String(b.token));
        const cur = store.recs.settings.get('backuppics'); const doc = cur && !cur.deleted ? cur.doc : { id: 'backuppics', sent: {} };
        const sent = Object.assign({}, doc.sent || {}); for (const [k, sha] of Object.entries(p.list)) sent[k] = { sha, at: now };
        // a picture no longer in the records is let go from the list
        const still = new Set(staff.imageList().map(x => x[0])); for (const k of Object.keys(sent)) if (!still.has(k)) delete sent[k];
        store.recs.settings.set('backuppics', { doc: Object.assign({}, doc, { id: 'backuppics', sent, lastAt: now, lastFile: String(b.name || '').slice(0, 120), lastCount: Object.keys(p.list).length, updatedByName: 'Nightly backup' }), sha: cur && cur.sha, path: 'settings/backuppics.json', local: true });
        noteChange('settings', 'backuppics'); scheduleSave('settings', 'backuppics');
        { const bc = store.recs.settings.get('backup'); store.recs.settings.set('backup', Object.assign({}, bc || {}, { doc: Object.assign({}, (bc && bc.doc) || { id: 'backup' }, { picsAt: now, picsCount: Object.keys(p.list).length, picsKept: Object.keys(sent).length, updatedByName: 'Nightly backup' }) })); noteChange('settings', 'backup'); scheduleSave('settings', 'backup'); }
        log('Picture backup saved in Drive,', Object.keys(p.list).length, 'pictures');
        json(req, res, 200, { ok: true, kept: Object.keys(sent).length }); return;
      }
      const cur = store.recs.settings.get('backup');
      store.recs.settings.set('backup', Object.assign({}, cur || {}, { doc: Object.assign({}, (cur && cur.doc) || { id: 'backup' }, { savedAt: now, savedBytes: Number(b.bytes) || 0, updatedByName: 'Nightly backup' }) }));
      noteChange('settings', 'backup'); scheduleSave('settings', 'backup');
      log('Backup saved in Drive,', Math.round((Number(b.bytes) || 0) / 1024), 'KB');
      json(req, res, 200, { ok: true }); return;
    }
    // the pictures in the Policies and Procedures, the Family Handbook and the libraries, only those new or changed since
    // the last picture backup the script saved. ?full=1, or the X-Backup-Full header, starts a full set once.
    if (path === '/inbound/backup/pictures') {
      try { await staff.load(); } catch (e) { log('Educator records could not be loaded for the picture backup', e.message); }
      const cur = store.recs.settings.get('backuppics'); let doc = cur && !cur.deleted ? cur.doc : { id: 'backuppics', sent: {} };
      const full = url.searchParams.get('full') === '1' || cleanKey(req.headers['x-backup-full'] || '') === '1' || b.full === true;
      if (full) {
        doc = Object.assign({}, doc, { id: 'backuppics', fullSince: Date.now(), updatedByName: 'Nightly backup' });
        store.recs.settings.set('backuppics', { doc, sha: cur && cur.sha, path: 'settings/backuppics.json', local: true }); noteChange('settings', 'backuppics'); scheduleSave('settings', 'backuppics');
        log('A full picture backup was asked for');
      }
      const sent = doc.sent || {}, since = Number(doc.fullSince) || 0;
      const all = staff.imageList(), want = all.filter(([k, sha]) => !sent[k] || sent[k].sha !== sha || (Number(sent[k].at) || 0) < since);
      const files = {}, list = {}; let raw = 0, skipped = 0;
      for (const [k, sha] of want) {
        let buf; try { buf = await staff.readImageAt(k); } catch (e) { log('A picture could not be added to the picture backup,', k, e.message); continue; }
        if (buf.length > PICTURES_MAX_BYTES) { skipped++; log('Warning. A picture is too large for the picture backup and was left out,', k, Math.round(buf.length / 1048576), 'MB'); continue; }
        if (raw + buf.length > PICTURES_MAX_BYTES) break;
        raw += buf.length; files[k] = { base64: buf.toString('base64') }; list[k] = sha;
      }
      const left = want.length - Object.keys(list).length - skipped;
      const token = crypto.randomBytes(12).toString('hex');
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
      const bundle = { manifest: { kind: 'TREE pictures', date: day, at: new Date().toISOString(), fullSince: since || undefined, token, count: Object.keys(list).length, more: left > 0, left, total: all.length,
        note: 'Pictures new or changed since the last picture backup. To put them back, restore the nightly records file, then every picture file from oldest to newest.' }, files };
      const gz = await new Promise((ok, no) => zlib.gzip(Buffer.from(JSON.stringify(bundle), 'utf8'), { level: 6 }, (e, out) => e ? no(e) : ok(out)));
      if (gz.length > BACKUP_MAX_BYTES) { log('Warning. The picture backup came to', Math.round(gz.length / 1048576), 'MB, over the 40 MB limit, so it was not sent'); err(req, res, 507, 'The picture backup is too large to send.'); return; }
      if (Object.keys(list).length) { picturesPending.set(token, { at: Date.now(), list }); for (const [t, v] of picturesPending) if (Date.now() - v.at > 6 * 3600e3) picturesPending.delete(t); }
      log('Picture backup sent,', Object.keys(list).length, 'pictures,', Math.round(gz.length / 1024), 'KB,', left, 'left for the next request');
      send(req, res, 200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="TREE pictures ${day}.json.gz"`, 'Cache-Control': 'no-store', 'X-Backup-Date': day, 'X-Backup-Count': String(Object.keys(list).length), 'X-Backup-Token': token, 'X-Backup-More': left > 0 ? '1' : '0' }, gz);
      return;
    }
    const t0 = Date.now(); const lap = {}; const mark = k => { lap[k] = Date.now() - t0; };
    mark('load');
    if (!calendar.ready) { try { await calendar.loadAll(); } catch (e) { log('The calendar could not be loaded for the backup', e.message); } }
    // the educator records load after the rest, so a backup that wakes the server waits for them too
    try { await staff.load(); } catch (e) { log('Educator records could not be loaded for the backup', e.message); }
    const saved = (await Promise.all([flushEverything().catch(() => false), calendar.flushEverything().catch(() => false), staff.flushAll().catch(() => false)])).every(Boolean);
    mark('save');
    const bundle = backupBundle(saved);
    // the pictures travel in their own picture backup, so this file holds the records only. The list says what each picture is.
    try { const imgs = staff.imageList(); bundle.manifest.pictures = { total: imgs.length, list: imgs.map(([p, sha]) => ({ path: p, sha })), where: 'In the TREE pictures files beside this one' }; } catch (e) {}
    mark('bundle');
    // compressed off the main thread, so the rest of TREE keeps answering while the backup is made
    const gz = await new Promise((ok, no) => zlib.gzip(Buffer.from(JSON.stringify(bundle), 'utf8'), { level: 6 }, (e, out) => e ? no(e) : ok(out)));
    mark('compress');
    if (gz.length > BACKUP_MAX_BYTES) { log('Warning. The nightly backup came to', Math.round(gz.length / 1048576), 'MB, over the 40 MB limit, so it was not sent. The records need a smaller backup.'); err(req, res, 507, 'The backup is too large to send.'); return; }
    lastBackup = { at: Date.now(), bytes: gz.length, counts: bundle.manifest.counts };
    // the time is kept in the records too, so the director's Settings shows it after the server has slept
    const cur = store.recs.settings.get('backup');
    store.recs.settings.set('backup', Object.assign({}, cur || {}, { doc: Object.assign({}, (cur && cur.doc) || {}, { id: 'backup', lastAt: lastBackup.at, bytes: gz.length, files: bundle.manifest.files, counts: bundle.manifest.counts, updatedByName: 'Nightly backup' }) }));
    noteChange('settings', 'backup'); scheduleSave('settings', 'backup');
    log('Backup sent,', bundle.manifest.files, 'files,', Math.round(gz.length / 1024), 'KB, ms at load', lap.load, 'save', lap.save, 'bundle', lap.bundle, 'compress', lap.compress);
    // the date and counts ride in headers too, so the mailbox script can name and log the file without opening it
    send(req, res, 200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="TREE backup ${bundle.manifest.date}.json.gz"`, 'Cache-Control': 'no-store', 'X-Backup-Date': bundle.manifest.date, 'X-Backup-Files': String(bundle.manifest.files), 'X-Backup-Counts': Object.entries(bundle.manifest.counts || {}).map(([k, v]) => k + ' ' + v).join(', ').slice(0, 1500) }, gz);
    return;
  }
  // a video clip the mailbox script found in the Video folder or the inbox. The script sends its Drive id, never the clip itself.
  if (path === '/inbound/video') {
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { err(req, res, 400, 'The clip notice could not be read.'); return; }
    const key = cleanKey(process.env.KAYMBU_INBOX_KEY);
    if (!key || !sameText(cleanKey(b.key), key)) { log('Clip refused, the key is missing or wrong'); err(req, res, 403, 'Not allowed'); return; }
    if (!store.ready) await loadAll();
    if (!store.ready) { err(req, res, 503, 'Records are still loading. The clip will be tried again.'); return; }
    videoClips.handle(b, (status, obj) => json(req, res, status, obj)); return;
  }
  if (path === '/inbound/feed-order') {
    let b; try { b = await readBody(req, INBOUND_MAX_BYTES); } catch (e) { err(req, res, 400, 'The email could not be read.'); return; }
    const key = cleanKey(process.env.KAYMBU_INBOX_KEY);
    if (!key || !sameText(cleanKey(b.key), key)) { log('Order email refused, the key is missing or wrong'); err(req, res, 403, 'Not allowed'); return; }
    if (!store.ready) await loadAll();
    // an email can carry other emails or PDF invoices forwarded as attachments, and each is read on its own
    const parts = [];
    if (b.html || b.text) parts.push({ name: String(b.subject || 'email'), raw: b.html || b.text, subject: String(b.subject || '') });
    for (const a of Array.isArray(b.parts) ? b.parts.slice(0, 20) : []) if (a && (typeof a.raw === 'string' || typeof a.data === 'string')) parts.push({ name: String(a.name || 'attachment'), raw: a.raw, data: a.data, type: String(a.type || '') });
    log('Order email arrived from the mailbox,', String(b.subject || '').slice(0, 100) + ',', parts.length, 'part' + (parts.length === 1 ? '' : 's'));
    for (const part of parts) orderQueue.push({ part, by: 'mailbox' });
    runOrders();
    json(req, res, 200, { ok: true, queued: parts.length }); return;
  }
  const origin = String(req.headers.origin || '').replace(/\/+$/, '').toLowerCase();
  if (!ALLOWED_ORIGINS.includes(origin) && !framedPublic(req)) { req.resume(); err(req, res, 403, 'This website is not allowed to use the TREE server. Origin received ' + (origin || 'none') + '.'); return; }

  let body;
  // a request is read only up to what its page needs. The Family page and the public pages send small forms and one photo,
  // and a staff request without a good sign-in is read only a little, since it is refused anyway
  const famOrPublic = path.startsWith('/family/') || path.startsWith('/public/');
  // in the first seconds after a start the sign-ins may not be read yet, so a staff request waits for them, and a
  // sign-in with a good signature is taken as signed in for this limit should the sign-ins still not be read
  if (path.startsWith('/api/') && !accounts.loaded && signedRequest(req)) { try { await loadAll(); } catch (e) {} }
  const signedIn = path.startsWith('/api/') && (accounts.loaded ? !!readSession(req) : signedRequest(req));
  const limit = path === '/login' ? LOGIN_MAX_BYTES : path === '/family/photo' ? FAMILY_PHOTO_MAX_BYTES : famOrPublic ? SMALL_MAX_BYTES : (path.startsWith('/api/') && !signedIn) ? SMALL_MAX_BYTES : MAX_BODY_BYTES;
  try { body = await readBody(req, limit); }
  // a refused upload carries how long the server has been up, so a phone keeps a save refused in the first moments
  // after a start, when the small limit for strangers may still have applied, and sends it again
  catch (e) { log('Request refused', path, e.message); if (e.message === 'too_big') json(req, res, 413, { error: 'That upload is too large. Use fewer or smaller pages.', up: Math.round(process.uptime()) }); else err(req, res, 400, 'The request could not be read.'); return; }

  // the Family page. A family's sign-in never reaches the staff side, and the staff side never takes one
  if (path.startsWith('/family/') || path === '/public/menu' || path === '/public/community' || path === '/public/handbook' || path === '/public/handbook/img' || path === '/public/playgarden' || path === '/public/playgarden/apply' || path === '/public/secondsaturday' || path === '/public/secondsaturday/signup' || path === '/public/secondsaturday/img') {
    if (!store.ready) { await loadAll(); if (!store.ready) { err(req, res, 503, 'The school records are still loading. Try again in a moment.'); return; } }
    const ip = who(req);
    if (path === '/public/menu') { json(req, res, 200, familyPage.publicMenu(body.month)); return; }
    // the museums and the plants on our site, for anyone, once the director turns the public page on. Nothing else.
    if (path === '/public/community') {
      try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The page is still loading. Try again in a moment.'); return; }
      const c = communityOut('public'); if (!c) { err(req, res, 403, 'This page is not open yet.'); return; } json(req, res, 200, c); return;
    }
    // the Family Handbook for prospective families and the website, read only, and only once the director turns it on
    const imgType = p => /\.png$/i.test(p) ? 'image/png' : /\.gif$/i.test(p) ? 'image/gif' : /\.webp$/i.test(p) ? 'image/webp' : 'image/jpeg';
    const hbImage = async isPublic => { try { const buf = await staff.handbook.image(String(body.path || ''), isPublic); send(req, res, 200, { 'Content-Type': imgType(String(body.path || '')), 'Cache-Control': isPublic ? 'public, max-age=86400' : 'private, max-age=86400' }, buf); } catch (e) { err(req, res, 404, 'That picture is not here.'); } };
    if (path.startsWith('/public/handbook')) {
      try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The Family Handbook is still loading. Try again in a moment.'); return; }
      if (path === '/public/handbook/img') { await hbImage(true); return; }
      const hb = staff.handbook.forPublic(); if (!hb) { err(req, res, 403, 'The Family Handbook is not open to the public yet.'); return; }
      json(req, res, 200, hb); return;
    }
    // the Play Garden application, a public page the director turns on and off. Applicants see nothing else of TREE.
    if (path.startsWith('/public/playgarden')) {
      try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The application is still loading. Try again in a moment.'); return; }
      if (path === '/public/playgarden') { json(req, res, 200, staff.playgarden.forPublic()); return; }
      const r = staff.playgarden.apply(body.answers || {}, ip); if (r.error) { err(req, res, 400, r.error); return; } json(req, res, 200, r); return;
    }
    // Second Saturday's public page, the mornings the director marked ready and the sign up, once she turns the page on.
    // A confirmation goes to the address given, and a sign up is kept whether or not the email could be sent. The page is
    // told the email is coming only once a mailbox has taken it, and waits at most 12 seconds to hear.
    if (path.startsWith('/public/secondsaturday')) {
      try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The page is still loading. Try again in a moment.'); return; }
      if (path === '/public/secondsaturday') { json(req, res, 200, staff.secondsat.forPublic()); return; }
      if (path === '/public/secondsaturday/img') { try { const im = await staff.secondsat.image(body.slot); send(req, res, 200, { 'Content-Type': im.type, 'Cache-Control': 'public, max-age=3600' }, im.buf); } catch (e) { err(req, res, 404, 'That picture is not here.'); } return; }
      const r = staff.secondsat.apply(body.signup || {}, ip); if (r.error) { err(req, res, 400, r.error); return; }
      const m = r.mail; delete r.mail;
      if (m) { const sent = mailOut.send('Second Saturday confirmation', m.to, m.subject, m.body).then(() => true, e => { log('Second Saturday confirmation not sent,', e.message); return false; });
        let tm; r.mailed = await Promise.race([sent, new Promise(ok => { tm = setTimeout(() => ok(false), 12000); })]); clearTimeout(tm); }
      json(req, res, 200, r); return;
    }
    if (path === '/family/code') { const r = await familyPage.sendCode(body.email, ip); if (r.error) { err(req, res, 400, r.error); return; } json(req, res, 200, r); return; }
    if (path === '/family/login') { const r = familyPage.signIn(body.email, body.code, ip); if (r.error) { err(req, res, 403, r.error); return; } json(req, res, 200, r); return; }
    const f = familyPage.readFamily(req); if (!f) { err(req, res, 401, 'Please sign in again.'); return; }
    // the director's look at a family's page reads and never saves
    if (f.view && !['/family/data', '/family/contacts', '/family/ideas', '/family/file', '/family/handbook', '/family/handbook/img'].includes(path)) { err(req, res, 403, 'Nothing is saved while you look at the Family page as a family.'); return; }
    let r;
    // the family's questions, checklist and packing list come from the director's wording in the educator records,
    // so the page waits for those records rather than showing an empty list just after TREE starts
    if (path === '/family/data') { try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The page is still loading. Try again in a moment.'); return; } r = familyPage.familyView(f); }
    else if (path === '/family/signup') r = familyPage.signUp(f, String(body.itemId || ''), body.on !== false, { who: body.who, adults: body.adults, children: body.children, answer: body.answer });
    else if (path === '/family/recipe') r = familyPage.shareRecipe(f, body || {});
    else if (path === '/family/gather') r = familyPage.postGathering(f, body || {});
    else if (path === '/family/learned') r = familyPage.learned(f, body || {});
    else if (path === '/family/ungather') r = familyPage.removeGathering(f, String(body.id || ''));
    else if (path === '/family/contactpref') r = familyPage.contactPref(f, !!body.out);
    else if (path === '/family/contacts') { json(req, res, 200, familyPage.contactList(f)); return; }
    else if (path === '/family/log') r = familyPage.addLog(f, body || {});
    else if (path === '/family/unlog') r = familyPage.removeLog(f, String(body.id || ''));
    else if (path === '/family/book') r = familyPage.book(f, String(body.slotId || ''), String(body.childId || ''), body.on !== false);
    else if (path === '/family/reflect') r = familyPage.reflect(f, String(body.childId || ''), body.answers || {});
    else if (path === '/family/strengths') r = familyPage.strengths(f, body.text);
    else if (path === '/family/visit') r = familyPage.offerVisit(f, body || {});
    else if (path === '/family/enroll') r = familyPage.enroll(f, String(body.childId || ''), body.data || {}, !!body.done);
    else if (path === '/family/questionnaire') r = familyPage.questionnaire(f, String(body.childId || ''), Array.isArray(body.answers) ? body.answers : []);
    else if (path === '/family/photo') { r = await familyPage.photo(f, String(body.childId || ''), body.data); if (!r.error) { json(req, res, 200, r); return; } }
    else if (path === '/family/agree') r = familyPage.agreement(f, String(body.childId || ''), body.agreement, !!body.submit);
    else if (path === '/family/check') r = familyPage.check(f, String(body.childId || ''), String(body.key || ''), body.on !== false);
    else if (path === '/family/aboutme') r = familyPage.aboutMe(f, String(body.childId || ''), body.pages, !!body.done);
    // Ideas to try at home, the home side of each Idea bank card and the director's highlights, never the educator side
    else if (path === '/family/ideas') { try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The ideas are still loading. Try again in a moment.'); return; }
      const ib = staff.ideabank.forFamily(); if (!ib) { err(req, res, 503, 'The ideas are still loading. Try again in a moment.'); return; } json(req, res, 200, ib); return; }
    else if (path === '/family/file') { r = familyPage.file(f, String(body.id || '')); if (!r.error) { json(req, res, 200, r); return; } }
    else if (path === '/family/handbook' || path === '/family/handbook/img') {
      try { await staff.handbook.ready(); } catch (e) { err(req, res, 503, 'The Family Handbook is still loading. Try again in a moment.'); return; }
      if (path === '/family/handbook/img') { await hbImage(false); return; }
      const hb = staff.handbook.forFamily(String(body.edition || '')); if (!hb) { err(req, res, 404, 'The Family Handbook is not here yet.'); return; }
      json(req, res, 200, hb); return;
    }
    else { err(req, res, 404, 'Not found'); return; }
    if (r.error) { err(req, res, 400, r.error); return; }
    // the family's children are read again after a change, so the page shows what was just saved
    json(req, res, 200, path === '/family/data' ? r : Object.assign({ ok: true }, familyPage.familyView(familyPage.readFamily(req) || f))); return;
  }
  if (path === '/login') {
    const ip = who(req);
    if (blocked(ip)) { err(req, res, 429, 'Too many wrong passcodes. Wait ten minutes and try again.'); return; }
    const name = cleanName(body.name);
    const NOPE = 'That name and passcode do not match. Check with the director if you have forgotten your passcode.';
    if (name) {
      if (!store.ready) await loadAll();
      if (nameBlocked(name)) { err(req, res, 429, 'Too many wrong passcodes for that name. Wait ' + waitWords(name) + ' and try again, or ask the director.'); return; }
      let a = accountFor(name);
      const given = String(body.passcode || '');
      // two educators can share a first name, so a first name that starts several sign-ins asks for the full name
      if (!a && given.length < 6) {
        const near = accounts.list.filter(x => nameKey(x.name).split(' ')[0] === nameKey(name).split(' ')[0]);
        if (near.length > 1) { err(req, res, 400, 'More than one person is named ' + near[0].name.split(' ')[0] + '. Type ' + near.map(x => x.name).join(' or ') + '.'); return; }
        if (near.length === 1) a = near[0];
      }
      // an educator who has left Fulton gets the same answer as a wrong passcode
      if (a && nameBlocked(a.name)) { err(req, res, 429, 'Too many wrong passcodes for that name. Wait ' + waitWords(a.name) + ' and try again, or ask the director.'); return; }
      if (a && isFormerAccount(a)) { noteWrong(ip); nameWrong(name, a); log('Sign-in refused,', a.name, 'left Fulton', a.leaveOn); err(req, res, 403, NOPE); return; }
      if (a) {
        // a passcode set on Render for this same name still signs in, as a backup to the TREE sign-in
        if (given.length >= 6 && /[^0-9]/.test(given) && !isFormerAccount(a)) { const t0 = matchPasscode(given); if (t0 && nameKey(t0.name) === nameKey(a.name)) { nameTries.delete(nameKey(name)); log('Signed in with the Render passcode', t0.name); json(req, res, 200, { token: makeSession(t0.name), name: t0.name, director: isDirector(t0.name), teachers: teacherNames() }); return; } }
        if (!a.code) {
          // the first sign-in sets the educator's own four numbers with nothing else typed, as the director wants
          // (October 18, and again November 7, 2026). A start code is never asked for.
          if (body.newCode == null) { json(req, res, 200, { setup: true, name: a.name }); return; }
          const c = String(body.newCode || '');
          if (!/^\d{4}$/.test(c)) { err(req, res, 400, 'Choose four numbers for your passcode.'); return; }
          if (String(body.again || '') !== c) { err(req, res, 400, 'The two passcodes are not the same. Type them again.'); return; }
          if (/^(\d)\1{3}$/.test(c) || ['1234', '4321', '0123', '9876'].includes(c)) { err(req, res, 400, 'That passcode is easy to guess. Choose four other numbers.'); return; }
          a.code = c; delete a.start; a.setAt = Date.now(); a.v = (a.v || 0) + 1; a.lastAt = Date.now(); nameTries.delete(nameKey(a.name)); delete a.lock;
          await saveAccounts(a.name);
          log('Passcode set by', a.name);
          json(req, res, 200, { token: makeSession(a.name, a.v), name: a.name, director: isDirector(a.name), teachers: teacherNames() }); return;
        }
        if (!sameText(given, a.code)) { noteWrong(ip); nameWrong(name, a); err(req, res, 403, NOPE); return; }
        a.lastAt = Date.now(); nameTries.delete(nameKey(name)); clearLock(a); log('Signed in', a.name);
        json(req, res, 200, { token: makeSession(a.name, a.v || 0), name: a.name, director: isDirector(a.name), teachers: teacherNames() }); return;
      }
      // a name with no TREE sign-in can still use a passcode set on Render
      if (given.length < 6 || !/[^0-9]/.test(given)) { noteWrong(ip); nameWrong(name); err(req, res, 403, NOPE); return; }
    }
    if (!TEACHERS.length) { err(req, res, 503, 'No educator passcodes are set on the server yet.'); return; }
    const t = matchPasscode(body.passcode);
    if (!t) { noteWrong(ip); if (name) nameWrong(name); err(req, res, 403, 'That name and passcode do not match. Check with the director if you have forgotten your passcode.'); return; }
    log('Signed in', t.name);
    json(req, res, 200, { token: makeSession(t.name), name: t.name, director: isDirector(t.name), teachers: teacherNames() });
    return;
  }

  // the staff room display opens with its own key, never a sign-in, and reads only what the display shows
  if (path === '/display/feed') {
    const ip = who(req);
    if (blocked(ip)) { err(req, res, 429, 'Too many tries. Wait ten minutes.'); return; }
    if (!store.ready) await loadAll();
    if (!store.ready) { err(req, res, 503, 'TREE is still starting.'); return; }
    const key = displayKey(), given = String(body.key || '');
    if (!key || !sameText(given, key)) { noteWrong(ip); log('Display refused,', key ? 'the key is not right' : 'the display is turned off'); err(req, res, 403, key ? 'This display link is no longer in use. Open the new link from TREE Settings.' : 'The staff room display is turned off in TREE Settings.'); return; }
    if (!displaySeen.at || Date.now() - displaySeen.at > 6 * 36e5) log('Staff room display checked in');
    displaySeen.at = Date.now();
    // the rest hours and the nightly reload come from School words, which the director edits in place
    { const w = require('./wording.js').map(staff.wordingDoc('school-words')); const hm = v => /^\d{1,2}:\d{2}$/.test(String(v || '').trim()) ? String(v).trim().padStart(5, '0') : '';
      json(req, res, 200, Object.assign(await displayFeed(), { rest: { from: hm(w['Staff room display rests from']) || '19:00', to: hm(w['Staff room display wakes at']) || '06:00', reload: hm(w['Staff room display reloads at']) || '03:00' } })); } return;
  }
  // sign-ins are read with the records, so a server just woken never mistakes an educator for a stranger
  if (!accounts.loaded) { await loadAll(); if (!accounts.loaded) { err(req, res, 503, store.error || 'TREE is still starting. Try again in a moment.'); return; } }
  const me = readSession(req);
  if (!me) { log('Sign-in refused,', sessionWhy(req), 'on', path); err(req, res, 401, 'Please sign in again.'); return; }
  if (!store.ready) { await loadAll(); if (!store.ready) { err(req, res, 503, store.error || 'Records are still loading. Try again in a moment.'); return; } }

  // Kitchen TREE. A shopper sign-in reaches Kitchen TREE and its own passcode, and nothing else in TREE.
  if (pantry.isShopper(me.name) && !isDirector(me.name) && !path.startsWith('/api/pantry/') && !['/api/me/passcode', '/api/push/key', '/api/push/subscribe', '/api/watch/page', '/api/watch/usage'].includes(path)) { log('Shopper sign-in refused', me.name, path); err(req, res, 403, 'This sign-in opens Kitchen TREE only.'); return; }
  if (path.startsWith('/api/pantry/')) {
    if (staff.isNewHire(me.name)) { err(req, res, 403, 'This opens once the director turns on full access.'); return; }
    if (stopping) { err(req, res, 503, 'The server is restarting. Try again in a minute.'); return; }
    if (store.saveError && path !== '/api/pantry/boot') { err(req, res, 503, store.saveError + ' Your last change was not saved.'); return; }
    await pantry.handle(path.slice('/api/pantry/'.length), body, me.name, req, res, { json, err }); return;
  }
  // Book TREE. The director only, and none of it reaches TREE's own pages.
  if (path.startsWith('/api/booktree/')) {
    if (stopping) { err(req, res, 503, 'The server is restarting. Try again in a minute.'); return; }
    await bookStudio.handle(path.slice('/api/booktree/'.length), body, me.name, req, res, { json, err }); return;
  }
  // a kitchen sign-in reaches only what the Kitchen page needs, and the server refuses the rest
  const kitchenOnly = isKitchen(me.name);
  if (kitchenOnly) {
    const OPEN = ['/api/data', '/api/watch/page', '/api/watch/usage', '/api/file-key', '/api/changes', '/api/write', '/api/saved', '/api/notes', '/api/kitchen-week', '/api/kitchen-diets', '/api/kitchen-serve', '/api/kitchen-month', '/api/me/passcode', '/api/save-now', '/api/original', '/api/read', '/api/view'];
    // the kitchen's own records page goes through /api/staff/, which holds it to that page alone
    const bad = (!OPEN.includes(path) && !path.startsWith('/api/staff/')) || (path === '/api/write' && !kitchenSees(body.kind, body.id)) || (path === '/api/read' && body.purpose !== 'menu');
    if (bad) { log('Kitchen sign-in refused', me.name, path, body.kind || body.purpose || ''); err(req, res, 403, 'A kitchen sign-in reaches the Kitchen page, Today and the calendar.'); return; }
  }
  // a new hire, before the director turns on full access, reaches only the New Educator section. Nothing about children,
  // families or other staff is sent to that sign-in, and every other request is refused here.
  const newHire = staff.isNewHire(me.name);
  if (newHire) {
    const OPEN = ['/api/data', '/api/watch/page', '/api/watch/usage', '/api/file-key', '/api/changes', '/api/me/passcode', '/api/save-now', '/api/push/key', '/api/push/subscribe'];
    if (!OPEN.includes(path) && !path.startsWith('/api/staff/')) { log('New educator sign-in refused', me.name, path); err(req, res, 403, 'This opens once the director turns on full access.'); return; }
    if (path === '/api/data') { json(req, res, 200, { bootId: BOOT_ID, rev, me: me.name, director: false, newHire: true, staff: staff.bootInfo(me.name), data: {} }); return; }
    if (path === '/api/changes') { json(req, res, 200, { bootId: BOOT_ID, rev, changes: {}, newHire: true }); return; }
  }
  if (path.startsWith('/api/staff/')) { await staff.handle(path, body, me.name, req, res, { json, err, send: (q, r, st, h, b) => send(q, r, st, h, b) }); return; }
  // reminders. A phone turns them on once, the director sees who receives them and can send a test
  if (path === '/api/push/key') { const a = accountFor(me.name); json(req, res, 200, { key: reminders.keys() ? reminders.keys().pub : '', phones: ((a && a.push) || []).length }); return; }
  if (path === '/api/push/subscribe') { if (!reminders.subscribe(me.name, body.sub, req.headers['user-agent'])) { err(req, res, 400, 'This phone could not turn reminders on.'); return; } json(req, res, 200, { ok: true }); return; }
  if (path === '/api/family/viewas') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director looks at a family\'s page.'); return; } const r = familyPage.viewToken(String(body.childId || '')); if (r.error) { err(req, res, 400, r.error); return; } log('The director opened a look at a family page'); json(req, res, 200, r); return; }
  if (path === '/api/family/pacwelcome') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sends the welcome.'); return; } const r = await familyPage.pacWelcome(String(body.email || '')); if (r.error) { err(req, res, 400, r.error); return; } json(req, res, 200, r); return; }
  if (path === '/api/server-status') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sees the server status.'); return; } json(req, res, 200, { lines: statusLines().map(([ok, text]) => ({ ok: !!ok, text })) }); return; }
  // the program watch. Any page reports its own errors and the trouble messages it showed, a few each minute at most,
  // and the director reads the findings with their plans of correction and marks one handled once it is done
  if (path === '/api/watch/usage') {
    // Observe TREE is kept small and sends a count alone, so the browser's family and main version are read here from the request
    if (body && body.draft && typeof body.draft === 'object' && !body.draft.browser) body.draft.browser = uaBrowser(req.headers['user-agent']);
    if (pageReportOk(me.name)) watch.usage(body, me.name); json(req, res, 200, { ok: true }); return; }
  if (path === '/api/watch/page') { if (pageReportOk(me.name)) watch.fromPage(body, me.name); json(req, res, 200, { ok: true }); return; }
  // Kaymbu Moments in Settings, the director's only. The hourly look, the look back and what the screener set aside.
  if (path.startsWith('/api/kaymbu/pull')) {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sees Kaymbu Moments.'); return; }
    if (stopping) { err(req, res, 503, 'The server is restarting. Try again in a minute.'); return; }
    const step = path.slice('/api/kaymbu/pull'.length);
    try {
      if (step === '/check') { const r = await kaymbuPull.hourly('asked'); if (!r && kaymbuPull.view().lastError) throw new Error(kaymbuPull.view().lastError); }
      else if (step === '/count') kaymbuPull.startEstimate();
      else if (step === '/bookcount') kaymbuPull.startBookCount();
      else if (step === '/bookbring') kaymbuPull.startBring();
      else if (step === '/bookpause') kaymbuPull.pauseBring();
      else if (step === '/earlystart') kaymbuPull.earlyStart(me.name);
      else if (step === '/earlypause') kaymbuPull.earlyPause(body.on !== false);
      else if (step === '/start') kaymbuPull.approve(me.name);
      else if (step === '/pause') kaymbuPull.pause(body.on !== false);
      else if (step === '/back') { if (typeof body.id !== 'string' || !ID_RE.test(body.id)) throw new Error('That Moment is not valid.'); await kaymbuPull.putBack(body.id); }
      else if (step === '/bringall') kaymbuPull.bringAll(typeof body.room === 'string' ? body.room.slice(0, 40) : '');
      else if (step === '/accept') kaymbuPull.acceptClass(typeof body.room === 'string' ? body.room.slice(0, 40) : '');
      else if (step !== '') { err(req, res, 404, 'Not found'); return; }
    } catch (e) { err(req, res, 400, e.message || 'That did not work. Try again.'); return; }
    json(req, res, 200, kaymbuPull.view()); return;
  }
  /* a child's book. The earlier years' Moments kept for it stay with the director's Kaymbu records, so the page asks here
     for one child's, and gets only what a book page needs, the words, the day, the class, the children and the photo. A
     kitchen sign-in and a new educator never reach this (November 14, 2026). */
  // printing a book with Lulu, for the director alone (November 15, 2026)
  if (path.startsWith('/api/lulu/')) {
    if (!isDirector(me.name)) { err(req, res, 403, 'Printing with Lulu is for the director.'); return; }
    const origin = process.env.PUBLIC_URL || (String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() + '://' + String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim());
    try { json(req, res, 200, await lulu.api(path.slice(10), body || {}, origin)); }
    catch (e) { err(req, res, e.code >= 400 && e.code < 600 ? e.code : 500, e.message || 'Lulu could not be reached. Try again in a moment.'); }
    return;
  }
  if (path === '/api/book/moments') {
    const kid = typeof body.child === 'string' ? body.child : ''; const cr = ID_RE.test(kid) ? store.recs.children.get(kid) : null;
    if (!cr || cr.deleted) { err(req, res, 404, 'That child is not on the roster.'); return; }
    const items = (kaymbuPull.bookDoc(kid).items || []).filter(x => x && x.m && x.at).map(x => ({ m: String(x.m), at: x.at, day: String(x.day || ''), words: String(x.words || '').slice(0, 4000), kids: Array.isArray(x.kids) ? x.kids.slice(0, 40) : [], room: String(x.room || ''), photo: String(x.photo || ''), w: Number(x.w) || 0, h: Number(x.h) || 0, batch: String(x.batch || ''), notice: String(x.notice || ''), shows: String(x.shows || '').slice(0, 600) }));
    json(req, res, 200, { items }); return;
  }
  /* earlier photos read by hand. The readings are kept as a file on the early-reading branch of the records, which TREE
     never loads. The director asks TREE to take one file. Each suggestion waits for the director as any earlier years
     suggestion does, what each photo shows is kept with the photo for the book, and nothing here uses TREE's reader.
     Taking the same file twice adds nothing twice (December 4, 2026). */
  if (path === '/api/drdp/early/take') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director takes in the earlier years readings.'); return; }
    const name = String(body.file || ''); if (!/^[a-z0-9-]{1,40}$/.test(name)) { err(req, res, 400, 'That readings file name is not valid.'); return; }
    let doc = null;
    {
      const r = await gh('GET', `/repos/${RECORDS_REPO}/contents/_early-reading/take/${name}.json?ref=early-reading&fresh=${Date.now()}`);
      if (r.status !== 200 || !r.json || typeof r.json.content !== 'string') { err(req, res, 404, 'That readings file was not found.'); return; }
      try { doc = JSON.parse(Buffer.from(r.json.content, 'base64').toString('utf8')); } catch (e) { err(req, res, 400, 'That readings file could not be read.'); return; }
    }
    const out = earlyTakeItems(doc && doc.items); const kept = kaymbuPull.earlyTake(doc && doc.photos);
    log('Earlier years readings taken from', name, 'by', me.name, out.added, 'suggestions for', out.children, 'children,', out.skipped, 'left out,', kept.notes, 'photo notes,', kept.marked, 'photos marked read');
    json(req, res, 200, Object.assign({ ok: true }, out, kept)); return;
  }
  // the earlier years' photos, read for DRDP evidence on the director's computer, one at a time (November 13, 2026)
  if (path === '/api/drdp/early/next' || path === '/api/drdp/early/done') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director reads the earlier years.'); return; }
    if (path.endsWith('/done')) { if (typeof body.m !== 'string' || !body.m || body.m.length > 80) { err(req, res, 400, 'That photo is not valid.'); return; } kaymbuPull.earlyMark(body.m, body.ok === true, body.found); json(req, res, 200, { ok: true }); return; }
    json(req, res, 200, kaymbuPull.earlyNext()); return;
  }
  if (path === '/api/watch') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sees the program watch.'); return; } try { await watchTick(); } catch (e) {} json(req, res, 200, watch.view(false)); return; }
  if (path === '/api/watch/handled') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director marks a finding handled.'); return; } const k = String(body.key || '').slice(0, 300); if (!k) { err(req, res, 400, 'Choose a finding first.'); return; } if (body.undo) watch.reopen(k); else watch.handle(k, me.name); try { await watch.tick(); } catch (e) {} json(req, res, 200, watch.view(false)); return; }
  if (path === '/api/notify/status') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sees reminders.'); return; } json(req, res, 200, reminders.status()); return; }
  if (path === '/api/notify/test') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sends a test.'); return; }
    const r = await reminders.sendTo(String(body.name || me.name), { title: 'TREE', body: 'Reminders from TREE reach this phone.', url: 'tree.html', tag: 'tree-test' }); json(req, res, 200, r); return; }
  // the official wording of each DRDP level, so an educator reads what a level means before confirming it. Signed-in staff only.
  if (path === '/api/drdp-levels') { await ensureDrdp(); const pick = v => Object.fromEntries(Object.entries((DRDP_DESC && DRDP_DESC[v]) || {}).map(([k, m]) => [k, { def: m.def || '', levels: m.levels || {} }])); json(req, res, 200, { levels: DRDP_DESC ? { ptk: pick('ptk'), it: pick('it') } : null }); return; }
  // a broken photo renews only the photo key, never the whole school's records
  if (path === '/api/file-key') { json(req, res, 200, { fileKey: makeFileKey() }); return; }
  // Observe TREE, the small page only for taking an observation, asks for what its form needs and nothing more: the
  // classes, the small groups, the children's first names with a last initial, and the educator's own drafts with an
  // address for each draft's photos. A kitchen sign-in and a new hire are refused above. A sign-in used here that is
  // more than a week old is handed a fresh one, so a phone in regular use stays signed in. A passcode that was
  // changed or cleared, or an educator who has left, still ends the sign-in, since that is checked before this.
  // Observe TREE asks which of the observations it still holds as drafts are already kept, so a phone lets go of a draft
  // that was finished on another device (December 2, 2026)
  // what TREE has learned. The director's page asks for the card photo lessons to be brought up to date, a corrected
  // work sample adds a lesson, and the page that reads a work sample asks for the lessons to read with.
  if (path === '/api/learned/sync') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sees this.'); return; } let n = 0; try { n = learnFromCards(); } catch (e) {} json(req, res, 200, { ok: true, added: n }); return; }
  if (path === '/api/learned/add') { const place = body.place === 'samples' ? 'samples' : ''; if (!place) { err(req, res, 400, 'That is not a lesson TREE keeps.'); return; }
    json(req, res, 200, { ok: learn(place, 'ws|' + String(body.key || '').toLowerCase().replace(/[^a-z0-9|]+/g, '').slice(0, 80), body.text) }); return; }
  if (path === '/api/learned/for') { json(req, res, 200, { text: body.place === 'samples' ? lessons('samples', 12) : '' }); return; }
  if (path === '/api/observe/kept') { const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 200).map(String);
    json(req, res, 200, { kept: ids.filter(id => { const r = store.recs.notices.get(id); return r && !r.deleted; }) }); return; }
  if (path === '/api/observe/boot') {
    const { classrooms, groups } = oneLists(); const k = nameKey(me.name);
    const ed = (Array.isArray(settingDoc('educators').names) ? settingDoc('educators').names : []).find(x => x && nameKey(x.name) === k);
    const lead = groups.find(g => g.educator && nameKey(g.educator) === k); const acct = accountFor(me.name);
    const mine = isDirector(me.name) ? '' : [lead && lead.room, ed && ed.room, acct && acct.room].map(x => String(x || '')).find(x => x && classrooms.includes(x)) || '';
    const kids = []; for (const [id, r] of store.recs.children) { const c = r && !r.deleted && r.doc; if (!c || !c.first || (c.status || 'active') === 'withdrawn') continue; kids.push({ id, first: String(c.first), last: String(c.last || '').trim().slice(0, 1), classroom: String(c.classroom || ''), group: String(c.group || '') }); }
    kids.sort((a, b) => a.first.localeCompare(b.first));
    const drafts = [], photos = {};
    for (const [id, r] of store.recs.drafts) { const d = r && !r.deleted && r.doc; if (!d || !d.form || nameKey(d.by) !== k) continue; drafts.push(Object.assign({}, d, { id }));
      for (const x of [d.form, ...(Array.isArray(d.form.siblings) ? d.form.siblings : [])]) { const ph = x && x.photo; const pid = ph && (ph.thumb || ph.id); if (pid && ID_RE.test(String(pid))) photos[pid] = (ph.thumb ? '/original/' : '/photo/') + encodeURIComponent(pid) + '?' + (ph.thumb ? '' : 'w=1200&') + 't=' + encodeURIComponent(photoKey(pid)); } }
    drafts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    let token; { const h = String(req.headers.authorization || ''); let s0 = null; try { s0 = JSON.parse(Buffer.from(h.slice(7).trim().split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) {}
      if (s0 && s0.e && s0.e - Date.now() < (SESSION_DAYS - 7) * 864e5) token = makeSession(me.name, s0.v != null ? s0.v : undefined); }
    json(req, res, 200, { me: me.name, director: isDirector(me.name), classrooms, groups, room: mine, children: kids, drafts, full: !store.partial, photos, areas: Array.isArray(settingDoc('program').areas) ? settingDoc('program').areas.map(String).filter(Boolean) : undefined, places: [...new Set(sitePlaces().map(p => p.name))].sort((x, y) => x.localeCompare(y)), sampleMedia: Array.isArray(settingDoc('program').sampleMedia) ? settingDoc('program').sampleMedia.map(String).filter(Boolean) : undefined, clips: !!settingDoc('program').videoClipsOn && photosDrive.on(), saveError: store.saveError || undefined, ...(token ? { token } : {}) }); return;
  }
  if (path === '/api/data') { const head = JSON.stringify({ staff: staff.bootInfo(me.name), wording: kitchenOnly ? { 'food-rule': staff.wordingDoc('food-rule') } : staff.wordingAll(), gardenEducators: kitchenOnly ? undefined : staff.gardenEducators(), myPlans: kitchenOnly ? undefined : (((((store.recs.settings.get('notify') || {}).doc || {}).people || {})[Object.keys((((store.recs.settings.get('notify') || {}).doc || {}).people) || {}).find(n => nameKey(n) === nameKey(me.name)) || ''] || {}).plans || ''), gatherings: kitchenOnly ? undefined : gatheringsFor(me.name), saveError: store.saveError || undefined, saveWarn: saveWarn() || undefined, fileKey: makeFileKey(), token: renewedSession(req, me.name), bootId: BOOT_ID, rev, me: me.name, director: isDirector(me.name), kitchen: kitchenOnly || undefined, drdpOfficial: !!DRDP_DESC, storage: storageNow(), teachers: teacherNames(), office: isOffice(me.name) || undefined, cycleHealth: isDirector(me.name) ? cycleHealthCached() : undefined, photoSizes: sharpLib ? [1200, 1920] : [], clips: isDirector(me.name) ? videoClips.status() : undefined }); jsonText(req, res, 200, head.slice(0, -1) + ',"data":' + snapshotText(isDirector(me.name), kitchenOnly, isOffice(me.name), me.name) + '}'); return; }
  if (path === '/api/changes') {
    if (body.bootId !== BOOT_ID || !(body.since >= 0) || (changeLog.length && body.since < changeLog[0].rev - 1)) { json(req, res, 200, { reload: true }); return; }
    const seeAll = isDirector(me.name); const out = {}; for (const c of changeLog) if (c.rev > body.since && (seeAll || !DIRECTOR_KINDS.includes(c.kind) || (c.kind === 'grant' && isOffice(me.name))) && (!OFFICE_KINDS.includes(c.kind) || isOffice(me.name)) && (!kitchenOnly || kitchenSees(c.kind, c.id)) && (seeAll || !directorSetting(c.kind, c.id))) { if (c.kind === 'kaymbu' && String(c.id).startsWith('book')) continue; const r = store.recs[c.kind].get(c.id); if (OWN_KINDS.includes(c.kind) && r && !r.deleted && !draftSeen(c.kind, r.doc, me.name, seeAll)) continue; out[c.kind] = out[c.kind] || {}; out[c.kind][c.id] = r && !r.deleted ? forViewer(c.kind, r.doc, seeAll, isOffice(me.name)) : null; }
    json(req, res, 200, { bootId: BOOT_ID, rev, changes: out, saveError: store.saveError || undefined, saveWarn: saveWarn() || undefined, fileKey: makeFileKey() }); return;
  }
  if (path === '/api/write') {
    if (store.saveError) { err(req, res, 503, store.saveError + ' Your last change was not saved, so keep a copy of it.'); return; }
    if (stopping) { err(req, res, 503, 'The server is restarting. Your change is kept on this device and sends in a minute.'); return; }
    let { op, kind, id } = body;
    if (!KINDS.includes(kind) || typeof id !== 'string' || !ID_RE.test(id)) { err(req, res, 400, 'That record name is not valid.'); return; }
    if (kind === 'lens') { err(req, res, 403, 'The lens passages are kept by the reading and changed from the Lens page.'); return; }
    if (kind === 'clips') { err(req, res, 403, 'A clip record is written by the server as the clip arrives and is read.'); return; }
    if (kind === 'kaymbu') { err(req, res, 403, 'TREE keeps its Kaymbu records itself. Use Kaymbu Moments in Settings.'); return; }
    // a screening is changed by the director and the educators of the child's class, and every result is kept
    if (kind === 'screenings' && !isDirector(me.name)) {
      const was = store.recs.screenings.get(id); const wd = was && !was.deleted ? was.doc : null;
      const next = op === 'update' ? Object.assign({}, wd || {}, body.patch || {}) : (body.data || null);
      if (op === 'delete') { err(req, res, 403, 'Every screening result is kept. Only the director removes one.'); return; }
      if (kitchenOnly || (wd && !screenSeen(wd, me.name)) || !next || !(nameKey(kidRoom(next.child)) === nameKey(edRoom(me.name)) || (wd && nameKey(wd.createdBy) === nameKey(me.name) && String(wd.child) === String(next.child)))) { log('Screening change refused for', me.name, id); err(req, res, 403, 'A screening is kept by the director and the educators of the child\'s class.'); return; }
      if (wd && (wd.createdBy !== next.createdBy || wd.child !== next.child)) { err(req, res, 403, 'A screening stays with the child and the educator who started it.'); return; }
    }
    /* a child's book is drafted and changed by the director. An educator reads it, leaves a note on a page for the
       director, and marks the book read, so an educator's save may touch only the notes and the reading (November 14, 2026) */
    if (kind === 'books' && !isDirector(me.name)) {
      const was = store.recs.books.get(id); const p = body.patch;
      if (op !== 'update' || !was || was.deleted || !p || typeof p !== 'object' || Array.isArray(p) || !Object.keys(p).every(k => k === 'notes' || k === 'readBy' || k === 'updatedAt')) { log('Book change refused for', me.name, id); err(req, res, 403, 'The director drafts and changes a book. An educator can leave a note on a page.'); return; }
      if (p.readBy && typeof p.readBy === 'object' && !p.readBy.__delete__) p.readBy = { name: me.name, at: Date.now() };
    }
    // a save sent again from a phone, after its answer was lost on the way back, is the same save. It is not made twice.
    const cidKey = typeof body.cid === 'string' && CID_RE.test(body.cid) ? `${nameKey(me.name)}|${kind}/${id}|${body.cid}` : '';
    // every save from a device carries a save id. A save already here is never made twice, and its answer says whether
    // it is written to the records yet, so the device knows when it may let its own copy go.
    const sid = typeof body.sid === 'string' && SID_RE.test(body.sid) ? body.sid : '';
    const fpath = `${kind}/${id}.json`;
    const sidNow = () => { if (!sid) return {}; if (sidsWritten.has(sid)) return { sid, written: true }; if (!sidsWaiting.has(sid)) { if (dirtyPaths.has(fpath) || sidsByPath.has(fpath)) { sidsWaiting.set(sid, fpath); sidsByPath.set(fpath, [...(sidsByPath.get(fpath) || []), sid]); } else sidWritten(sid); } return { sid, written: sidsWritten.has(sid) }; };
    if (sid && (sidsWaiting.has(sid) || sidsWritten.has(sid))) { const r = store.recs[kind].get(id); json(req, res, 200, { ok: true, rev, doc: r && !r.deleted ? r.doc : null, again: true, ...sidNow() }); return; }
    if (cidKey && writeCids.has(cidKey)) { const r = store.recs[kind].get(id); json(req, res, 200, { ok: true, rev, doc: r && !r.deleted ? r.doc : null, again: true, ...sidNow() }); return; }
    // any educator may delete a plan (the page asks twice); removing a followed thread for good stays with the director
    // any educator can keep a child's details current, as they did in Family Conferences. Whether a child is at Fulton,
    // has left, or has moved on is the director's to change, so an educator's save keeps whatever the director last set.
    // a class team can ask families for help. The request waits for the director, so an educator may only start one, never change or open it
    const askOk = kind === 'participation' && /^rq-/.test(id) && (op === 'create' || op === 'set') && !(store.recs.participation.get(id) && !store.recs.participation.get(id).deleted) && body.data && body.data.kind === 'item' && body.data.status === 'requested' && body.data.open === false;
    if (askOk) body.data = Object.assign({}, body.data, { requestedBy: me.name, test: false });
    if (OFFICE_KINDS.includes(kind) && !isOffice(me.name) && !askOk) { log(kind + ' change refused for', me.name, id); err(req, res, 403, 'Only the director and the office keep family participation.'); return; }
    if (DIRECTOR_KINDS.includes(kind) && !isDirector(me.name) && !(kind === 'grant' && isOffice(me.name))) { log(kind + ' change refused for', me.name, id); err(req, res, 403, kind === 'grant' ? 'Only the director and the office keep the grant records.' : kind === 'posts' ? 'Only the director makes posts.' : 'Only the director makes the family newsletter.'); return; }
    // a conference record is removed only by the director
    if (kind === 'conferences' && op === 'delete' && !isDirector(me.name)) { err(req, res, 403, 'Only the director removes a conference record.'); return; }
    const map = store.recs[kind]; const cur = map.get(id);
    // a gathering and its volunteer jobs reach families only when the director marks them ready, so the office's saves
    // keep whether one is open as it was, and anything the office starts for a gathering starts closed
    if (kind === 'participation' && !isDirector(me.name)) {
      const was = cur && !cur.deleted && cur.doc ? cur.doc : null; const isG = d => d && (d.gathering || d.gatheringId);
      // closing is always allowed, and opening is the director's
      const openAs = d => d.open === false ? false : was ? was.open !== false : false;
      if (body.data && typeof body.data === 'object' && (isG(was) || isG(body.data))) body.data = Object.assign({}, body.data, { open: openAs(body.data) });
      if (body.patch && typeof body.patch === 'object' && (isG(was) || isG(body.patch)) && 'open' in body.patch) body.patch = Object.assign({}, body.patch, { open: openAs(body.patch) });
      // releasing a gathering, or the whole page, is the director's
      if (body.data && typeof body.data === 'object') { if (id === 'gatherings') body.data = Object.assign({}, body.data, { release: (was && was.release) || {} }); else if (isG(was) || isG(body.data)) body.data = Object.assign({}, body.data, { released: !!(was && was.released) }); }
      if (body.patch && typeof body.patch === 'object') { delete body.patch.release; delete body.patch.released; }
    }
    const dev = typeof body.dev === 'string' && /^[A-Za-z0-9]{6,32}$/.test(body.dev) ? body.dev : '';
    // conference notes reach a family only when the director or the office shares them, the same check the Family page
    // makes, so an educator's save never shares notes or takes them away
    // conference notes are never shared with families, so nobody's save can mark them shared
    // an observation's place is written by TREE or chosen through Change the place, so no other save changes it
    if (kind === 'notices' && op !== 'delete') { const PL = ['place', 'placeSet'];
      if (body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); for (const k of PL) delete body.patch[k]; }
      if (body.data && typeof body.data === 'object' && cur && !cur.deleted) { body.data = Object.assign({}, body.data); for (const k of PL) { if (cur.doc[k] !== undefined) body.data[k] = cur.doc[k]; else delete body.data[k]; } } }
    if (kind === 'conferences') {
      const SH = ['sharedWithFamily', 'sharedAt'];
      if (body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); for (const k of SH) delete body.patch[k]; }
      if (body.data && typeof body.data === 'object') { body.data = Object.assign({}, body.data); for (const k of SH) { if (cur && !cur.deleted && cur.doc[k] !== undefined) body.data[k] = cur.doc[k]; else delete body.data[k]; } }
    }
    if (kind === 'children' && !isDirector(me.name)) {
      // an educator keeps a child's details current. Adding a child to the roster is the director's.
      if (!cur || cur.deleted) { log('New child refused for', me.name, id); err(req, res, 403, 'Only the director adds a child to the roster.'); return; }
      // a child's class is the director's to change, through Move children, so a save from Conferences or anywhere else keeps it
      const ST = ['status', 'withdrawnAt', 'leftAs', 'leftOn', 'classroom'];
      const keepSt = d => { for (const k of ST) { if (cur && !cur.deleted && cur.doc[k] !== undefined) d[k] = cur.doc[k]; else if (k === 'status') d[k] = 'active'; else delete d[k]; } };
      if (op === 'delete') { err(req, res, 403, 'Only the director can remove a child.'); return; }
      if (body.data && typeof body.data === 'object') { body.data = Object.assign({}, body.data); keepSt(body.data); }
      if (body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); for (const k of ST) delete body.patch[k]; }
      // the allergy and dietary line is confirmed by the office, so an educator's save keeps it as it is
      // and so are the contacts a family typed on the enrollment form, which wait for the office to accept
      // a parent's email is how that parent signs into the Family page, so only the director and office change it
      if (!isOffice(me.name)) {
        const was = (cur && !cur.deleted && Array.isArray(cur.doc.parents)) ? cur.doc.parents : [];
        const keepEmails = list => Array.isArray(list) ? list.map((p, i) => { if (!p || typeof p !== 'object') return p; const q = Object.assign({}, p);
          const same = was.find(w => w && w.name && p.name && String(w.name).trim().toLowerCase() === String(p.name).trim().toLowerCase()) || was[i];
          if (same && same.email !== undefined) q.email = same.email; else delete q.email; return q; }) : list;
        if (body.data && typeof body.data === 'object' && body.data.parents !== undefined) body.data.parents = keepEmails(body.data.parents);
        if (body.patch && typeof body.patch === 'object' && body.patch.parents !== undefined) body.patch.parents = keepEmails(body.patch.parents);
      }
      if (!isOffice(me.name)) for (const k of ['diet', 'contactsOffer']) { if (body.data && typeof body.data === 'object') { if (cur && !cur.deleted && cur.doc[k] !== undefined) body.data[k] = cur.doc[k]; else delete body.data[k]; }
        if (body.patch && typeof body.patch === 'object') delete body.patch[k]; }
      // a transition summary reaches a family only when the director shares it, so an educator's save never shares one or takes one away
      if (body.patch && body.patch.transitionSummary !== undefined) { const ts = body.patch.transitionSummary;
        if (!ts || typeof ts !== 'object' || Array.isArray(ts) || ts.__delete__) delete body.patch.transitionSummary;
        else { const out = {}; for (const [y, v] of Object.entries(ts)) { if (!v || typeof v !== 'object' || Array.isArray(v) || v.__delete__) continue; out[y] = Object.assign({}, v); delete out[y].shared; } body.patch.transitionSummary = out; } }
    }
    // the educators list is the director's, and an educator may only add their own name to it. Whatever else a save from an
    // educator sends, the list stays as it is, so an older copy on a phone never takes a name away.
    if (kind === 'settings' && id === 'educators' && !isDirector(me.name)) {
      const was = cur && !cur.deleted && cur.doc && Array.isArray(cur.doc.names) ? cur.doc.names : [];
      const sent = op !== 'delete' && body.data && Array.isArray(body.data.names) ? body.data.names : [];
      const mine = sent.find(x => x && nameKey(x.name) === nameKey(me.name));
      if (!mine || was.some(x => x && nameKey(x.name) === nameKey(me.name))) { err(req, res, 403, 'Only the director changes the educators list. You can add your own name.'); return; }
      op = 'set'; delete body.patch;
      body.data = Object.assign({}, cur && !cur.deleted && cur.doc ? cur.doc : {}, { names: [...was, { name: String(mine.name).trim().slice(0, 60), room: String((accountFor(me.name) || {}).room || mine.room || '').slice(0, 40) }], updatedAt: Date.now() });
    }
    if (((kind === 'settings' && id !== 'educators' && !(id === 'staples' && (kitchenOnly || isOffice(me.name))) && !(MOTM_ID.test(id) && !kitchenOnly && op !== 'delete')) || ((kind === 'threads' || kind === 'projects' || kind === 'inquiries') && op === 'delete')) && !isDirector(me.name)) { err(req, res, 403, kind === 'settings' ? 'Only the director can change Program settings.' : kind === 'projects' ? 'Only the director can remove a project. Close it instead, and it stays in the record.' : kind === 'inquiries' ? 'Only the director can remove a team inquiry. Close it instead, and it stays in the record.' : 'Only the director can remove a thread permanently. Ask the director if this needs to be removed.'); return; }
    // the monthly snack and lunch menus are the director's to add and change
    if (kind === 'menus' && !isOffice(me.name) && !kitchenOnly) { err(req, res, 403, 'Only the director, the office and the kitchen add the monthly menus.'); return; }
    // an observation is removed by the educator who kept it or by the director, or by anyone who has just combined it into another
    if (kind === 'notices' && op === 'delete' && !isDirector(me.name)) {
      const cur0 = store.recs.notices.get(id); const d0 = cur0 && !cur0.deleted && cur0.doc;
      const mine = d0 && [d0.by, d0.keptBy].some(n => n && nameKey(n) === nameKey(me.name));
      const combined = !!d0 && [...store.recs.notices.values()].some(r => r && !r.deleted && r.doc && Array.isArray(r.doc.combinedFrom) && r.doc.combinedFrom.includes(id));
      if (d0 && !mine && !combined) { log('Observation removal refused for', me.name, id); err(req, res, 403, 'Only the educator who kept this observation or the director can remove it.'); return; }
    }
    if ((kind === 'plans' || kind === 'notices') && op === 'delete') log(kind.slice(0, -1) + ' deleted by', me.name, id);
    // a project is changed by the director. An educator may add a thread to it, which can bring a class in with it.
    // a team inquiry is the director's. Educators add observations and threads to it and write what happened when they tried something.
    if (kind === 'inquiries' && op !== 'delete' && !isDirector(me.name)) {
      /* educators open team inquiries and write every part (November 6, 2026). An educator's new inquiry carries who started it
         and stays with the team, so it waits on the director's Today. Only the director shares an inquiry beyond the team,
         marks it seen or removes it. */
      const next = op === 'set' || op === 'create' ? (body.data || {}) : op === 'update' ? Object.assign({}, (cur && cur.doc) || {}, body.patch || {}) : null;
      const isNew = !cur || cur.deleted;
      if (isNew && next && (next.display !== false || String(next.startedBy || '').toLowerCase() !== String(me.name).toLowerCase())) { log('Inquiry start refused for', me.name, id); err(req, res, 403, 'A team inquiry an educator opens stays with the team until the director has seen it.'); return; }
      if (!isNew && next) { const DIR_ONLY = ['display', 'directorSeen', 'startedBy', 'createdBy', 'createdAt'];
        const bad = DIR_ONLY.filter(k => JSON.stringify(cur.doc[k]) !== JSON.stringify(next[k]));
        if (bad.length) { log('Inquiry change refused for', me.name, id, bad.join(',')); err(req, res, 403, 'Only the director shares a team inquiry beyond the team.'); return; } }
      if (isNew) log('Team inquiry opened by', me.name, id);
    }
    // a story is shared beyond the team only once the director has reviewed it. An educator's save never marks it reviewed,
    // and an educator's change to the words of a reviewed story sends it back to draft for the team to look at again
    if (kind === 'stories' && op !== 'delete' && !isDirector(me.name)) {
      const was = cur && !cur.deleted ? cur.doc : {};
      const WORDS = ['title', 'cover', 'coverPhoto', 'pages', 'care', 'words', 'think', 'practice', 'kind', 'ourwords', 'draw', 'community', 'families', 'about'];
      const fix = d => { if (!d || typeof d !== 'object') return d; d = Object.assign({}, d);
        const merged = op === 'update' ? Object.assign({}, was, d) : d;
        const changed = WORDS.some(k => JSON.stringify(merged[k]) !== JSON.stringify(was[k]));
        if (was.reviewed && !changed) { d.reviewed = true; d.reviewedBy = was.reviewedBy; d.reviewedAt = was.reviewedAt; }
        else { if (d.reviewed || was.reviewed) log('Story sent back to draft or kept as draft for', me.name, id); d.reviewed = false; if (was.reviewed) d.changedAfterReview = true; if (op === 'set') { delete d.reviewedBy; delete d.reviewedAt; } }
        return d; };
      if (body.data) body.data = fix(body.data);
      if (body.patch) body.patch = fix(body.patch);
    }
    if (kind === 'projects' && op !== 'create' && cur && !cur.deleted && !isDirector(me.name)) {
      // the wall is never in an educator's save. It stays as the director left it.
      if (op === 'set' && body.data && typeof body.data === 'object') { body.data = Object.assign({}, body.data); delete body.data.wall; if (cur.doc.wall !== undefined) body.data.wall = cur.doc.wall; }
      if (op === 'update' && body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); delete body.patch.wall; }
      const OPEN = ['threads', 'classrooms', 'updatedAt', 'updatedByName', 'savedAt'];
      const next = op === 'set' ? (body.data || {}) : op === 'update' ? Object.assign({}, cur.doc, body.patch || {}) : null;
      const changed = next ? [...new Set([...Object.keys(cur.doc), ...Object.keys(next)])].filter(k => JSON.stringify(cur.doc[k]) !== JSON.stringify(next[k])) : ['all'];
      const shrank = k => (k === 'threads' || k === 'classrooms') && (next[k] || []).length < (cur.doc[k] || []).length;
      if (changed.some(k => !OPEN.includes(k) || shrank(k))) { log('Project change refused for', me.name, id, changed.join(',')); err(req, res, 403, 'Only the director changes a project. You can add a thread to it and start a plan from its threads.'); return; }
    }
    // director feedback on a plan is written only by the director; an educator's save keeps whatever the director last wrote
    if (kind === 'plans' && !isDirector(me.name)) {
      const keep = d => { for (const k of DIRECTOR_FIELDS) { if (cur && !cur.deleted && cur.doc[k] !== undefined) d[k] = cur.doc[k]; else if (k === 'feedback') d[k] = ''; else delete d[k]; } };
      if (body.data && typeof body.data === 'object') { body.data = Object.assign({}, body.data); keep(body.data); }
      if (body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); for (const k of DIRECTOR_FIELDS) delete body.patch[k]; }
      if (op !== 'delete') {
        const next = op === 'update' ? Object.assign({}, cur && !cur.deleted ? cur.doc : {}, body.patch || {}, { fields: Object.assign({}, cur && !cur.deleted ? cur.doc.fields : {}, (body.patch || {}).fields || {}) }) : (body.data || {});
        const st = planStatusFor(cur, next); const asked = next.status || 'draft';
        if (st !== asked) { log('Plan status kept as', st, 'for', me.name, id, 'asked', asked); if (op === 'update') { body.patch = body.patch || {}; body.patch.status = st; } else if (body.data) body.data.status = st; }
      }
    }
    if (kind === 'plans' && isDirector(me.name) && op !== 'delete') {
      const base = cur && !cur.deleted ? cur.doc : {};
      const next = op === 'update' ? Object.assign({}, base, body.patch || {}, { fields: Object.assign({}, base.fields || {}, (body.patch || {}).fields || {}) }) : (body.data || {});
      if (next.byDirector) {
        const st = directorPlanStatus(next); const asked = next.status || 'draft';
        if (st !== asked) { log('Director plan status kept as', st, id, 'asked', asked); if (op === 'update') { body.patch = body.patch || {}; body.patch.status = st; } else if (body.data) body.data.status = st; }
      }
    }
    // a draft is the educator's own. Only she changes it, and the director may take one away. Its name is always hers.
    if (kind === 'drafts') {
      const owner = cur && !cur.deleted && cur.doc ? String(cur.doc.by || '') : '';
      if (owner && nameKey(owner) !== nameKey(me.name) && !(op === 'delete' && isDirector(me.name))) { log('Draft change refused for', me.name, id); err(req, res, 403, 'A draft belongs to the educator who started it.'); return; }
      if (body.data && typeof body.data === 'object') body.data = Object.assign({}, body.data, { by: owner || me.name });
      if (body.patch && typeof body.patch === 'object') { body.patch = Object.assign({}, body.patch); delete body.patch.by; }
    }
    const recent = (op === 'set' || op === 'update') && cur && !cur.deleted ? recentOf(fpath, cur) : null;
    const wordsBefore = kind === 'notices' ? { noticed: cur && !cur.deleted && cur.doc ? String(cur.doc.noticed || '') : '', wonder: cur && !cur.deleted && cur.doc ? String(cur.doc.wonder || '') : '' } : null;
    const planBefore = kind === 'plans' && cur && !cur.deleted && cur.doc ? { status: cur.doc.status, feedback: cur.doc.feedback || '' } : null;
    // a draft of an observation that is already kept is let go, however late it arrives. A phone that keeps an observation
    // while its last draft save is still on the way, or a second device that still holds the form, would otherwise put the
    // draft back under Your drafts (December 1, 2026)
    if (kind === 'drafts' && (op === 'set' || op === 'create') && body.data && body.data.form && !body.data.editOf) {
      const nid = String(body.data.form.id || ''), k0 = nid && store.recs.notices.get(nid);
      if (k0 && !k0.deleted) { if (cur && !cur.deleted) { cur.deleted = true; cur.local = true; noteChange('drafts', id); scheduleSave('drafts', id); }
        log('A draft of an observation already kept was let go for', me.name, id); json(req, res, 200, { ok: true, rev, doc: null, kept: true, ...sidNow() }); return; }
    }
    if (op === 'create') {   // start a record only if nobody else has, and hand back whichever exists
      if (cur && !cur.deleted) { json(req, res, 200, { ok: true, rev, doc: forViewer(kind, cur.doc, isDirector(me.name), isOffice(me.name)), existed: true, ...sidNow() }); return; }
      if (!body.data || typeof body.data !== 'object') { err(req, res, 400, 'Missing data'); return; }
      map.set(id, { doc: Object.assign({}, body.data, ('id' in body.data) ? { id } : {}, { updatedByName: me.name }), sha: cur && cur.sha, path: `${kind}/${id}.json` });
    }
    else if (op === 'set') { if (!body.data || typeof body.data !== 'object') { err(req, res, 400, 'Missing data'); return; }
      if (recent && cur && !cur.deleted) { body.data = JSON.parse(JSON.stringify(body.data)); const held = guardSet(recent, cur.doc, body.data, dev); if (held.length) log('Newer words kept on', fpath, held.join(', '), 'from an older copy sent by', me.name); }
      if (kind === 'children' && cur && !cur.deleted) { body.data = Object.assign({}, body.data); for (const k of ['drdp', 'portfolio', 'transitionSummary', ...FAMILY_CHILD_FIELDS]) { if (cur.doc[k] !== undefined) body.data[k] = cur.doc[k]; else delete body.data[k]; } } map.set(id, { doc: Object.assign({}, body.data, ('id' in body.data) ? { id } : {}, { updatedByName: me.name, savedAt: Date.now() }), sha: cur && cur.sha, path: `${kind}/${id}.json` }); }
    else if (op === 'update') { if (!cur || cur.deleted) { err(req, res, 404, 'That record no longer exists. It may have been deleted by someone else.'); return; }
      if (recent && body.patch && typeof body.patch === 'object') { body.patch = JSON.parse(JSON.stringify(body.patch)); const held = guardPatch(recent, cur.doc, body.patch, dev); if (held.length) log('Newer words kept on', fpath, held.join(', '), 'from an older copy sent by', me.name); }
      deepMerge(cur.doc, body.patch || {}); if ('id' in cur.doc) cur.doc.id = id; cur.doc.updatedByName = me.name; }
    else if (op === 'delete') { if (cur) cur.deleted = true; else { json(req, res, 200, { ok: true, rev, ...sidNow() }); return; } }
    else { err(req, res, 400, 'Unknown change'); return; }
    { const r0 = map.get(id); if (r0) r0.local = true; if (r0 && !r0.deleted && op !== 'delete') keepRecent(fpath, r0.doc, dev); }
    noteChange(kind, id); scheduleSave(kind, id); if (cidKey) cidSeen(cidKey); wroteBy(me.name, fpath);
    if (sid) { sidsWaiting.set(sid, fpath); sidsByPath.set(fpath, [...(sidsByPath.get(fpath) || []), sid]); }
    if (kind === 'plans' && op !== 'delete' && isDirector(me.name)) { const r1 = map.get(id); if (r1 && !r1.deleted) reminders.planReviewed(id, planBefore, r1.doc); }
    if (kind === 'settings' && (id === 'educators' || id === 'main') && onceDone('educatorList')) syncEducators();
    // turning Video clips on reads the clips that waited while it was off
    if (kind === 'settings' && id === 'program') videoClips.kick();
    // an observation that is kept takes its own draft out of the records, whichever device wrote the draft
    if (kind === 'notices' && (op === 'create' || op === 'set')) draftsOfKept(id);
    // an observation's words, new or changed, are checked against the threads a little later
    // a proofread fixes spelling and punctuation only, so the thread suggestion is not asked again for it
    if (kind === 'notices' && op !== 'delete' && !kitchenOnly) { const p0 = body.patch || body.data || {}; if (op !== 'update' || (('noticed' in p0 || 'wonder' in p0 || 'group' in p0 || 'threadNo' in p0) && !('proofread' in p0))) queueThreadSuggest(id);
      // an offer to sort the noticed box is made for the words as saved, and words that changed are offered again. Typed sentences never move without a tap.
      { const r1 = map.get(id); const d1 = r1 && !r1.deleted && r1.doc; const w0 = wordsBefore;
        if (d1 && w0 && (d1.noticed !== w0.noticed || (d1.wonder || '') !== w0.wonder)) { delete d1.sortOffer; delete d1.sortChecked; delete d1.sortDismissed; if (d1.sorted && !d1.kaymbu) delete d1.sorted; }
        if (d1 && sortEnough(d1) && !d1.sorted && !d1.sortOffer && !d1.sortDismissed && !d1.sortChecked) queueSort(id, 'offer'); }
      // the place is read from the words and what the observation was kept with, whenever those change
      if (op !== 'update' || ['noticed', 'wonder', 'planId', 'smallGroup', 'bin', 'kaymbu', 'classroom'].some(k => k in p0)) placeSoon(id); }
    // a plan's reflection flows into each thread the plan follows or quotes from, through its observations too
    if (kind === 'plans' && op !== 'delete') { try { flowReflection(id); } catch (e) { log('The reflection could not reach its threads', id, e.message); } }
    // a lens's picks are written back on each observation it found, so threads, plans and PD can read them
    if (kind === 'scans' && op !== 'delete') { try { writeLensIds(id); } catch (e) { log('Lens picks could not be written back', id, e.message); } }
    // a thread added to a project or turned down leaves its waiting list, and the week's findings are kept by week
    if (kind === 'projects' && op !== 'delete') tidyThreadSuggest(id);
    if (kind === 'scans' || kind === 'projects' || kind === 'inquiries') keepFindingsSoon();
    const r = map.get(id);
    json(req, res, 200, { ok: true, rev, doc: r && !r.deleted ? forViewer(kind, r.doc, isDirector(me.name), isOffice(me.name)) : null, ...(sid ? { sid, written: false } : {}) }); return;
  }
  // a device asks which of the saves it still holds are written to the records. A save this server does not know, such
  // as one sent before an update, is looked for in the records' own history by its save id. One found nowhere is
  // answered unknown, and the device sends it again.
  // the transition summary's Copy for the next school leaves out other children's names, nicknames and initials the way
  // the family copy does, and holds no photos. The staff copy stays as written.
  // the Family Summary drafted now, for a conference whose draft is wanted before the day before, or drafted again
  if (path === '/api/conf/summary/draft') {
    if (isKitchen(me.name)) { err(req, res, 403, 'This is not open here.'); return; }
    const r = store.recs.conferences.get(String(body.id || '')); const cf = r && !r.deleted && r.doc; const k = cf && store.recs.children.get(cf.childId); const child = k && !k.deleted && k.doc;
    if (!cf || !child) { err(req, res, 404, 'That conference is not here.'); return; }
    if (cf.familySummary && cf.familySummary.readAt && !body.again) { json(req, res, 200, { familySummary: cf.familySummary }); return; }
    cf.familySummary = await draftFamilySummary(cf, Object.assign({ id: cf.childId }, child)); cf.updatedAt = new Date().toISOString(); r.local = true; noteChange('conferences', r.doc.id || String(body.id)); scheduleSave('conferences', String(body.id));
    json(req, res, 200, { familySummary: cf.familySummary }); return;
  }
  // what goes home from a conference, kept on the conference by the server itself, so a draft TREE made a moment ago and
  // the educator's changes to it never cross. The Family Summary's words, the pieces ticked to print, the layout and
  // whether DRDP levels show, and that it was read.
  if (path === '/api/conf/summary/set') {
    if (isKitchen(me.name)) { err(req, res, 403, 'This is not open here.'); return; }
    const id = String(body.id || ''); const r = store.recs.conferences.get(id); const cf = r && !r.deleted && r.doc;
    if (!cf) { err(req, res, 404, 'That conference is not here.'); return; }
    const p = body.patch || {}; const t = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n || 4000);
    if (p.familySummary && typeof p.familySummary === 'object') { const P = p.familySummary.parts || {}; const A = P.areas || {};
      cf.familySummary = Object.assign({}, cf.familySummary || {}, { parts: { returns: t(P.returns), friends: t(P.friends), strengths: t(P.strengths), goals: t(P.goals), nextSteps: t(P.nextSteps), areas: Object.fromEntries(FAM_AREAS.map(([k]) => [k, t(A[k])])) }, editedAt: Date.now(), editedBy: me.name }); }
    // a read mark belongs to the words that were on the screen. When the words changed while the sheet was open, such as the
    // full-sentence version arriving, nothing is marked and the new words come back to be read.
    let changed = false;
    if (p.read === true && cf.familySummary) {
      const same = (a, b) => { const A = (a && typeof a === 'object') ? a : {}, B = (b && typeof b === 'object') ? b : {}; const k = ['returns', 'friends', 'strengths', 'goals', 'nextSteps'];
        return k.every(x => t(A[x]).trim() === t(B[x]).trim()) && FAM_AREAS.every(([x]) => t((A.areas || {})[x]).trim() === t((B.areas || {})[x]).trim()); };
      if (p.readOf && !same(p.readOf, cf.familySummary.parts)) changed = true;
      else cf.familySummary = Object.assign({}, cf.familySummary, { readAt: Date.now(), readBy: me.name });
    }
    if (Array.isArray(p.printPieces)) cf.printPieces = p.printPieces.map(x => t(x, 120)).filter(x => /^(notices|slides|stories)\|[A-Za-z0-9._-]+$/.test(x)).slice(0, 6);
    if (['one', 'two', 'booklet'].includes(p.evidenceLayout)) cf.evidenceLayout = p.evidenceLayout;
    if (typeof p.familyDrdp === 'boolean') cf.familyDrdp = p.familyDrdp;
    cf.updatedAt = new Date().toISOString(); r.local = true; noteChange('conferences', id); scheduleSave('conferences', id);
    json(req, res, 200, Object.assign({ familySummary: cf.familySummary || null, printPieces: cf.printPieces || [], evidenceLayout: cf.evidenceLayout || '', familyDrdp: !!cf.familyDrdp }, changed ? { changed: true } : {})); return;
  }
  if (path === '/api/reports/mine') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const room = isDirector(me.name) ? '' : String((accountFor(me.name) || {}).room || '');
    const list = []; for (const [, r] of store.recs.reports) { const d = r && !r.deleted && r.doc; if (d && (isDirector(me.name) || (room && d.room === room))) list.push(d); }
    list.sort((a, b) => String(b.week || '').localeCompare(String(a.week || ''))); json(req, res, 200, { room, reports: list.slice(0, 26) }); return; }
  if (path === '/api/projects/suggest') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director reads the threads for a project.'); return; }
    json(req, res, 200, await suggestForProject(String(body.id || ''), String(body.key || ''))); return; }
  // the week's project reading also offers followed threads the project may take in, kept on the project as threadSuggest
  if (path === '/api/projects/threads') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director runs the week\'s reading.'); return; }
    const out = await suggestThreadsForProject(String(body.id || '')); keepFindingsSoon(); json(req, res, 200, out); return; }
  // the week's inquiry reading also gathers observations by the needs and behavior the inquiry names
  if (path === '/api/inquiries/gather') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director runs the week\'s reading.'); return; }
    const out = await gatherForInquiry(String(body.id || '')); keepFindingsSoon(); json(req, res, 200, out); return; }
  // the observations a project holds, its own and its threads', the rule every reading and page follows
  if (path === '/api/projects/observations') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const pr = store.recs.projects.get(String(body.id || '')); const x = pr && !pr.deleted && pr.doc; if (!x) { err(req, res, 404, 'That project is not here.'); return; }
    json(req, res, 200, { id: x.id, ids: projectNotices(x).map(n => n.id), place: projectPlace(x) }); return; }
  /* the places an observation can be set to, and setting them by hand. The educator who kept the observation and the
     director choose from the site's places, up to four. Asked with no id, it lists the places. */
  // the director sees what the nightly fill of card photos would consider, with no reading, or runs it now
  if (path === '/api/ideabank/fill') { if (!isDirector(me.name)) { err(req, res, 403, 'The director opens this.'); return; }
    if (body.run) { const r = await ideabankFill.run({ maxLooks: Math.max(1, Math.min(60, Number(body.max) || 20)) }); json(req, res, 200, r || { busy: true }); return; }
    const pl = ideabankFill.plan(); json(req, res, 200, { cards: pl.length, places: pl.reduce((a, x) => a + x.room, 0), list: pl.slice(0, 200).map(x => ({ card: x.card.id, title: x.card.title, room: x.room, matches: x.cand.length })) }); return; }
  if (path === '/api/notices/place') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const names = [...new Set(sitePlaces().map(p => p.name))].sort((a, b) => a.localeCompare(b));
    if (!body.id) { json(req, res, 200, { places: names }); return; }
    const id = String(body.id); const r = store.recs.notices.get(id); const d = r && !r.deleted && r.doc; if (!d) { err(req, res, 404, 'That observation is not here.'); return; }
    if (!isDirector(me.name) && ![d.by, d.keptBy].some(n => n && nameKey(n) === nameKey(me.name))) { err(req, res, 403, 'The educator who kept this observation, or the director, changes its place.'); return; }
    const want = [...new Set((Array.isArray(body.place) ? body.place : []).map(x => tidyPlace(x)).filter(x => names.includes(x)))].slice(0, 4);
    d.place = want; d.placeSet = { by: me.name, at: Date.now() }; noteChange('notices', id); scheduleSave('notices', id); log('Place set by hand for', id, 'by', me.name);
    json(req, res, 200, { id, place: d.place, placeSet: d.placeSet }); return; }
  // where a thread or a project happens, read from its observations
  if (path === '/api/place') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const kind = String(body.kind || ''), id = String(body.id || ''); const r = (kind === 'threads' || kind === 'projects' || kind === 'notices') && store.recs[kind].get(id); const d = r && !r.deleted && r.doc;
    if (!d) { err(req, res, 404, 'That record is not here.'); return; }
    json(req, res, 200, { kind, id, place: kind === 'threads' ? threadPlace(d) : kind === 'projects' ? projectPlace(d) : (Array.isArray(d.place) ? d.place : placeOf(d)) }); return; }
  // the weekly place sheet, what is alive on site this week, as data for the printer
  if (path === '/api/place-sheet') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; } json(req, res, 200, placeSheet(me.name, String(body.week || ''))); return; }
  // the week's findings kept by week, this week's and earlier, for a Readings page
  if (path === '/api/findings') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const room = isDirector(me.name) ? '' : String((accountFor(me.name) || {}).room || '');
    const list = []; for (const [, r] of store.recs.reports) { const d = r && !r.deleted && r.doc; if (d && d.kind === 'findings') list.push(d); }
    list.sort((a, b) => String(b.week || '').localeCompare(String(a.week || '')));
    const forRoom = d => room ? Object.assign({}, d, { threads: d.threads.filter(t => t.room === room || t.room === 'All'), joined: d.joined.filter(t => t.room === room || t.room === 'All'), patterns: d.patterns.filter(p => p.room === room || p.room === 'All'), lens: d.lens.filter(m => new RegExp('(^|-)' + room + '$').test(String(m.room || '')) || /(^|-)All$/.test(String(m.room || ''))), projects: [], inquiries: [] }) : d;
    json(req, res, 200, { room, findings: list.slice(0, 60).map(forRoom).map(d => room ? Object.assign({}, d, { seenOnce: (d.seenOnce || []).filter(o => o.room === room || o.room === 'All') }) : d) }); return; }
  // the year record. A week from earlier in the school year, before the week's reading kept its findings, is filled in once
  // from the records of that week, for the whole school or one class. What is there already for that class stays.
  if (path === '/api/findings/fill') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director fills in the year record.'); return; }
    const wk = String(body.week || ''), room = String(body.room || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(wk) || wk >= mondayFor(laDayOf(Date.now())) || !room) { err(req, res, 400, 'That week cannot be filled in.'); return; }
    const id = wk + '-findings'; const cur = store.recs.reports.get(id); const was = cur && !cur.deleted && cur.doc ? cur.doc : { id, kind: 'findings', week: wk, threads: [], joined: [], patterns: [], lens: [], seenOnce: [], projects: [], inquiries: [] };
    const filled = Array.isArray(was.filled) ? was.filled : [];
    if (filled.includes(room)) { json(req, res, 200, { ok: true, again: true }); return; }
    const arr = (v, n) => (Array.isArray(v) ? v : []).slice(0, n); const str = (v, n) => String(v || '').slice(0, n);
    const doc = Object.assign({}, was, { filled: [...filled, room], updatedAt: Date.now(), updatedByName: 'TREE' });
    doc.threads = [...(was.threads || []), ...arr(body.threads, 8).filter(t => t && t.name).map(t => ({ room, name: str(t.name, 120), question: str(t.question, 300), trackedId: '', ids: arr(t.ids, 12).map(String), weeks: arr(t.weeks, 20).map(String), filled: true }))];
    doc.patterns = [...(was.patterns || []), ...arr(body.patterns, 6).filter(p => p && p.name).map(p => ({ room, name: str(p.name, 60), why: str(p.why, 400), ids: arr(p.ids, 6).map(String), filled: true }))];
    doc.seenOnce = [...(was.seenOnce || []), ...arr(body.seenOnce, 10).filter(o => o && o.id).map(o => ({ room, id: str(o.id, 80), idea: str(o.idea, 240), filled: true }))];
    store.recs.reports.set(id, { doc, sha: cur && cur.sha, path: `reports/${id}.json`, local: true });
    noteChange('reports', id); scheduleSave('reports', id);
    json(req, res, 200, { ok: true }); return;
  }
  // one device at a time runs the week's reading. A device holds it while it works and lets go when it finishes, and a
  // device that has gone quiet for six minutes no longer holds it.
  if (path === '/api/weekly/claim') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director runs the week\'s reading.'); return; }
    const dev = String(body.device || '').slice(0, 80), now = Date.now();
    if (!dev) { err(req, res, 400, 'No device.'); return; }
    if (body.done) { if (weeklyHold.device === dev) weeklyHold = { device: '', at: 0 }; json(req, res, 200, { ok: true }); return; }
    if (weeklyHold.device && weeklyHold.device !== dev && now - weeklyHold.at < 6 * 60e3) { json(req, res, 200, { busy: true }); return; }
    weeklyHold = { device: dev, at: now }; json(req, res, 200, { ok: true }); return;
  }
  // emails TREE could not send, for the director and the office, who write to the person another way and take it off
  if (path === '/api/mail-fails') { if (!isOffice(me.name)) { err(req, res, 403, 'Only the director and the office read this.'); return; } json(req, res, 200, { list: body.done ? mailOut.done(String(body.done)) : mailOut.fails() }); return; }
  // the director runs the nightly pass now, for a check, and reads the cycle's health
  if (path === '/api/nightly') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director runs the nightly pass.'); return; } const r = await nightlyPass(true); json(req, res, 200, r ? { ok: true, counts: r.counts, lens: r.lens, sort: r.sort } : { busy: true }); return; }
  // the director asks for tonight's lens reading now. The answer carries the passages record, so the page shows it at once
  if (path === '/api/lens/read') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director runs the reading.'); return; } const counts = await nightlyLensPass(true); json(req, res, 200, counts ? { ok: true, counts, passages: lensPassages() } : { busy: true }); return; }
  // a director or educator keeps or sets aside one passage by hand, with their own why. The nightly pass never writes over it
  // Yes, No and Put it back on a sorted observation, by the educator who kept it or the director, and the director's Accept all for a class
  if (path === '/api/notices/sort') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const action = String(body.action || ''), id = typeof body.id === 'string' && ID_RE.test(body.id) ? body.id : '';
    if (!['accept', 'dismiss', 'undo', 'acceptAll'].includes(action) || (action !== 'acceptAll' && !id)) { err(req, res, 400, 'Say which observation, and what to do.'); return; }
    const r = sortAction(action, id, me.name, String(body.classroom || '').slice(0, 60));
    if (r.error) { err(req, res, r.status, r.error); return; } json(req, res, 200, r.body); return; }
  if (path === '/api/lens/passage') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const key = typeof body.key === 'string' && /^[a-z0-9][a-z0-9._-]{0,200}$/i.test(body.key) ? body.key : '';
    if (!key || typeof body.keep !== 'boolean') { err(req, res, 400, 'Say which passage, and whether to keep it.'); return; }
    const e = setLensPassageByHand(key, body.keep, body.why, me.name); if (!e) { err(req, res, 404, 'That passage is not in the saved plans now.'); return; }
    json(req, res, 200, { ok: true, key, entry: e, passages: lensPassages() }); return; }
  if (path === '/api/cycle-health') { if (!isDirector(me.name)) { err(req, res, 403, 'Only the director reads the cycle\'s health.'); return; } json(req, res, 200, cycleHealth()); return; }
  // the family's copy of a transition summary, shown to the director before she shares it, with each name taken out listed
  if (path === '/api/transition/familycopy') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director shares a transition summary.'); return; }
    const id = String(body.id || ''), r = store.recs.children.get(id), k = r && !r.deleted && r.doc;
    const ts = k && k.transitionSummary && typeof k.transitionSummary === 'object' ? k.transitionSummary[String(body.year || '')] : null;
    if (!ts || !ts.sections || typeof ts.sections !== 'object') { err(req, res, 404, 'There is no transition summary yet.'); return; }
    const all = [...store.recs.children.entries()].filter(([, x]) => x && !x.deleted && x.doc).map(([cid, x]) => Object.assign({ id: cid }, x.doc));
    const set = (store.recs.settings.get('main') || {}).doc || {}, ed = (store.recs.settings.get('educators') || {}).doc || {};
    const keep = [...accounts.list.map(a => a.name), ...(Array.isArray(ed.names) ? ed.names.map(x => x && x.name) : []), ...(Array.isArray(set.groups) ? set.groups.map(g => g && g.name) : []), ...oneLists().classrooms]
      .flatMap(n => String(n || '').split(/\s+/)).filter(w => /^[A-Z][a-z]{2,}$/.test(w));
    const sections = {}, found = {};
    for (const [key, v] of Object.entries(ts.sections)) { const f = []; sections[key] = familyPage.withoutOthers(String(v || '').trim(), Object.assign({ id }, k), all, { keep, found: f, unknown: true }); if (f.length) found[key] = [...new Set(f)]; }
    json(req, res, 200, { sections, found }); return;
  }
  if (path === '/api/transition/nextschool') {
    const id = String(body.id || ''), r = store.recs.children.get(id), k = r && !r.deleted && r.doc;
    const ts = k && k.transitionSummary && typeof k.transitionSummary === 'object' ? k.transitionSummary[String(body.year || '')] : null;
    if (!ts || !ts.sections || typeof ts.sections !== 'object') { err(req, res, 404, 'There is no transition summary to copy yet.'); return; }
    const all = [...store.recs.children.entries()].filter(([, x]) => x && !x.deleted && x.doc).map(([cid, x]) => Object.assign({ id: cid }, x.doc));
    const sections = {}; for (const [key, v] of Object.entries(ts.sections)) sections[key] = familyPage.withoutOthers(String(v || '').trim(), Object.assign({ id }, k), all);
    json(req, res, 200, { sections }); return;
  }
  if (path === '/api/notes') { json(req, res, 200, { notes: notesFor(me.name), sent: isDirector(me.name) ? staffNotes().filter(x => x.day >= laDayOf(Date.now() - 7 * 864e5)).reverse().slice(0, 20) : undefined }); return; }
  if (path === '/api/notes/send') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sends a note to staff.'); return; }
    const text = String(body.text || '').trim(); if (!text) { err(req, res, 400, 'Write the note first.'); return; }
    const to = body.to === 'all' ? 'all' : String(body.to || ''); if (to !== 'all' && !accountFor(to)) { err(req, res, 400, 'Choose who the note is for.'); return; }
    const n = sendNote(text, to, me.name); log('Note sent by', me.name, 'to', to === 'all' ? 'all staff' : 'one person');
    json(req, res, 200, { ok: true, note: n }); return;
  }
  if (path === '/api/saved') {
    const items = (Array.isArray(body.items) ? body.items : []).filter(x => x && typeof x.sid === 'string' && SID_RE.test(x.sid) && KINDS.includes(x.kind) && typeof x.id === 'string' && ID_RE.test(x.id)).slice(0, 60);
    const out = { written: [], waiting: [], unknown: [] }; const look = new Map();
    for (const x of items) { if (sidsWritten.has(x.sid)) out.written.push(x.sid); else if (sidsWaiting.has(x.sid)) out.waiting.push(x.sid); else { const fp = `${x.kind}/${x.id}.json`; if (!look.has(fp)) look.set(fp, []); look.get(fp).push(x.sid); } }
    // a record this server does not hold was never written, so its saves are sent again without asking GitHub. Each
    // person asks GitHub about at most 20 records a minute. A save older than the last 100 commits of its record is
    // taken as written, so an old copy never goes over newer work.
    const atOf = new Map(items.map(x => [x.sid, Number(x.at) || 0])); const now = Date.now(); const asks = (savedAsks.get(me.name) || []).filter(t => now - t < 60e3);
    // the files are looked up side by side, and the answer goes back within two seconds. A file GitHub has not answered
    // for yet is waiting, its lookup goes on, and the device's next ask finds it kept
    const pending = new Map();
    for (const [fp] of look) {
      const [kind, id] = fp.replace(/\.json$/, '').split('/'); if (!(store.recs[kind] && store.recs[kind].has(id))) continue;
      if (commitCached(fp) !== undefined || commitLooks.has(fp)) { pending.set(fp, lookCommits(fp)); continue; }
      if (asks.length >= 20) continue;
      asks.push(now); pending.set(fp, lookCommits(fp));
    }
    const answered = new Map(); let budget = null;
    await Promise.race([Promise.all([...pending].map(([fp, p]) => p.then(m => { answered.set(fp, m); }))), new Promise(r => { budget = setTimeout(r, 2000); })]); clearTimeout(budget);
    let nWritten = out.written.length;
    for (const [fp, sids] of look) {
      const [kind, id] = fp.replace(/\.json$/, '').split('/'); const held = store.recs[kind] && store.recs[kind].has(id);
      if (!held) { out.unknown.push(...sids); continue; }
      if (!answered.has(fp)) { out.waiting.push(...sids); continue; }
      const msgs = answered.get(fp);
      for (const s0 of sids) { if (msgs === null) out.waiting.push(s0); else if (msgs.some(m => m.includes(s0)) || (msgs.full && atOf.get(s0) && atOf.get(s0) < msgs.oldest)) { sidWritten(s0); out.written.push(s0); } else out.unknown.push(s0); } }
    savedAsks.set(me.name, asks);
    // counts only, so a save that never settles shows in the log without its record
    if (look.size && Date.now() - (savedLogged.get(me.name) || 0) > 60e3) { savedLogged.set(me.name, Date.now()); log('Saves asked about,', out.written.length - nWritten, 'found written,', out.waiting.length, 'waiting,', out.unknown.length, 'to send again'); }
    json(req, res, 200, Object.assign({ bootId: BOOT_ID }, out)); return;
  }
  // the gatherings, read again when an educator opens the Gatherings page
  if (path === '/api/gatherings') { if (isKitchen(me.name)) { err(req, res, 403, 'This is not open here.'); return; } json(req, res, 200, gatheringsFor(me.name)); return; }
  // Send a clip from inside TREE, in pieces, with no Google sign-in or Drive sharing on the phone
  if (path === '/api/clip-send') { if (kitchenOnly) { err(req, res, 403, 'This is not open here.'); return; }
    const r = videoClips.upload(me.name, body); if (r.error) { err(req, res, 400, r.error); return; } json(req, res, 200, r); return; }
  // the director makes, renews or turns off the staff room display's link
  if (path === '/api/display') {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director sets up the staff room display.'); return; }
    if (body.action === 'new') { setDisplay({ key: b64u(crypto.randomBytes(18)), madeAt: Date.now(), madeBy: me.name }, me.name); log('Display link made by', me.name); }
    else if (body.action === 'off') { setDisplay({ key: '', madeAt: 0, madeBy: '' }, me.name); log('Display turned off by', me.name); }
    json(req, res, 200, displayView()); return;
  }
  // the director's TREE sends the week's readable copies, file by file, on to the mailbox script for Google Drive
  if (path === '/api/readable') {
    req.treeBg = true;
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director\'s TREE makes the readable copies.'); return; }
    const r = await readable.handle(body || {}, me.name);
    if (r.error) { err(req, res, r.status || 400, r.error); return; }
    json(req, res, 200, r); return;
  }
  // a phone locking sends on what this sign-in changed, and the rest at most once in thirty seconds
  if (path === '/api/save-now') { const ok = (await Promise.all([flushMine(me.name).catch(() => false), flushOthers()])).every(Boolean); if (ok) json(req, res, 200, { ok: true }); else err(req, res, 502, 'Some changes have not reached GitHub yet. Saving keeps trying.'); return; }
  if (path === '/api/original') {
    const name = String(body.name || 'file').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(-60);
    const ext = (name.match(/\.(pdf|jpe?g|png|webp)$/) || [])[1];
    if (!ext || typeof body.data !== 'string') { err(req, res, 400, 'Only PDF, JPEG, PNG and WebP files can be kept as originals.'); return; }
    const buf = Buffer.from(body.data, 'base64');
    if (buf.length > 15 * 1024 * 1024) { err(req, res, 413, 'That file is larger than 15 MB. Save it smaller or as fewer pages.'); return; }
    // a photo sent again from a phone with the same client id is the photo already kept, never a second copy
    const cid = typeof body.cid === 'string' && CID_RE.test(body.cid) ? body.cid : '';
    const id = (cid ? crypto.createHash('sha256').update(nameKey(me.name) + '|' + cid).digest('hex').slice(0, 12) : crypto.randomBytes(6).toString('hex')) + '-' + name.replace(/^[^a-z0-9]+/, '');
    if (cid && originalsComing.has(id)) await originalsComing.get(id).catch(() => {});
    if (cid && store.originals.has(id)) { json(req, res, 200, { id, sizeBytes: store.originals.get(id).size || buf.length, again: true }); return; }
    let done; if (cid) originalsComing.set(id, new Promise(ok => { done = ok; })); try {
    if (await photosDrive.keep(id, buf, { pdf: 'application/pdf', png: 'image/png', webp: 'image/webp' }[ext] || 'image/jpeg')) { json(req, res, 200, { id, sizeBytes: buf.length }); return; }
    const r = await gh('PUT', `/repos/${RECORDS_REPO}/contents/originals/${id}`, { message: `Add ${/^moment/.test(name) ? 'moment photo' : 'original form'} by ${me.name}`, content: buf.toString('base64'), branch: store.branch });
    if (isRateLimit(r)) { err(req, res, 429, 'GitHub is busy. Wait a minute and try again.'); return; }
    if (r.status === 401 || r.status === 403) { store.saveError = r.status === 401 ? KEY_PROBLEM : KEY_NO_WRITE; err(req, res, 503, store.saveError); return; }
    if (r.status !== 201 && r.status !== 200) { err(req, res, 502, 'GitHub would not store the file. ' + ((r.json && r.json.message) || r.status)); return; }
    store.originals.set(id, { path: `originals/${id}`, sha: r.json.content.sha, size: buf.length }); cacheFile(id, buf);
    json(req, res, 200, { id, sizeBytes: buf.length }); return;
    } finally { if (cid) { originalsComing.delete(id); done(); } }
  }
  if (path === '/api/read') {
    // a reading TREE runs by itself on the director's computer says so, and no one is waiting on it
    if (body && body.bg === true) req.treeBg = true;
    const refuse = (status, message, why) => { log('Claude request refused for', me.name, why || message); err(req, res, status, message); };
    if (body.purpose === 'threads' && !isDirector(me.name)) { refuse(403, 'Only the director can run Find threads.', 'thread search by an educator'); return; }
    if ((body.purpose === 'newsletter' || body.purpose === 'newsletter-reading') && !isDirector(me.name)) { refuse(403, 'Only the director makes the family newsletter.', 'newsletter by an educator'); return; }
    if (body.purpose === 'share' && !isDirector(me.name)) { refuse(403, 'Only the director makes posts.', 'share by an educator'); return; }
    if (body.purpose === 'food' && !isDirector(me.name)) { refuse(403, 'Only the director confirms Farm to School records.', 'food education sorting by someone else'); return; }
    if ((body.purpose === 'project-find' || body.purpose === 'inquiry-find') && !isDirector(me.name)) { refuse(403, 'Only the director runs the week\'s reading.', 'weekly reading by an educator'); return; }
    if (body.purpose === 'lens' && !isDirector(me.name)) { refuse(403, 'Only the director can read through the lens.', 'lens reading by an educator'); return; }
    if (body.purpose === 'pd-examples' && !isDirector(me.name)) { refuse(403, 'The director chooses the examples.', 'PD examples by an educator'); return; }
    if (!anthropicKey()) { refuse(503, 'TREE\'s writing help is not set up yet. The director adds its key on Render.', 'no key'); return; }
    const content = body.content;
    if (!Array.isArray(content) || !content.length || content.length > 12) { refuse(400, 'Nothing to read', 'empty or too many parts'); return; }
    const okBlock = b => b && ((b.type === 'text' && typeof b.text === 'string') || (b.type === 'image' && b.source && b.source.type === 'base64' && /^image\/(jpeg|png|webp|gif)$/.test(b.source.media_type)));
    if (!content.every(okBlock)) { refuse(400, 'That upload could not be read. Try a smaller photo or fewer pages.', 'unreadable part'); return; }
    const now = Date.now(); readTimes = readTimes.filter(t => t.at > now - 36e5);
    if (readTimes.length >= READS_PER_HOUR || (body.careful && readTimes.filter(t => t.careful).length >= CAREFUL_PER_HOUR)) { refuse(429, 'TREE\'s writing help has been asked many times in the last hour. Wait a little and try again.', 'hourly limit'); return; }
    if (readsRunning >= READS_AT_ONCE) { refuse(429, 'TREE\'s writing help is working on several requests right now. Try again in a moment.', readsRunning + ' already running'); return; }
    readTimes.push({ at: now, careful: !!body.careful }); readsRunning++;
    // a DRDP request carries the official definitions and level descriptors for its view
    let drdpUsed;
    if (body.purpose === 'drdp' && body.drdp && (body.drdp.view === 'ptk' || body.drdp.view === 'it')) {
      await ensureDrdp(); const block = drdpBlock(body.drdp.view, body.drdp.codes); drdpUsed = !!block;
      /* The official wording is the same in every DRDP reading, about 18,000 tokens, so it goes first and is marked for
         Anthropic's prompt cache. A reading within five minutes of the last one pays about a tenth for it (November 17,
         2026). The photos follow it, then the rest of the request, as before. */
      const ti = content.findIndex(b => b.type === 'text' && b.text.includes('[[DRDP_DESCRIPTORS]]'));
      if (block && ti >= 0) {
        const [head, ...tail] = content[ti].text.split('[[DRDP_DESCRIPTORS]]');
        const rest = content.filter((b, i) => i !== ti);
        content.length = 0;
        content.push({ type: 'text', text: head + block, cache_control: { type: 'ephemeral' } }, ...rest, { type: 'text', text: tail.join(block).replace(/^\s+/, '') });
      } else for (const b of content) if (b.type === 'text') b.text = b.text.includes('[[DRDP_DESCRIPTORS]]') ? b.text.replace('[[DRDP_DESCRIPTORS]]', block) : b.text;
    }
    const kb = Math.round(JSON.stringify(content).length / 1024);
    try {
      // suggested reading for families is searched for on the web, only on sites families can trust
      const extra = body.purpose === 'newsletter-reading' || body.purpose === 'pd-reading' ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 6, allowed_domains: READING_SITES }] } : null;
      const r = await askClaude(content, !!body.careful || !!extra, extra);
      if (r.status !== 200) { log('Claude answered', r.status, 'for', me.name, kb + ' KB sent', r.text.slice(0, 300)); err(req, res, r.status === 429 || r.status === 529 ? 429 : 502, r.status === 429 || r.status === 529 ? 'TREE\'s writing help is busy. Wait a minute and try again.' : 'TREE\'s writing help could not answer just now. Try again in a minute.'); return; }
      const msg = JSON.parse(r.text);
      const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      log('Claude request for', me.name, msg.model, kb + ' KB sent', msg.usage ? `${msg.usage.input_tokens} in, ${msg.usage.output_tokens} out${msg.usage.cache_read_input_tokens ? `, ${msg.usage.cache_read_input_tokens} from the cache` : ''}${msg.usage.cache_creation_input_tokens ? `, ${msg.usage.cache_creation_input_tokens} put in the cache` : ''}` : '', msg.stop_reason === 'max_tokens' ? 'ANSWER CUT OFF' : '');
      json(req, res, 200, { text, model: msg.model, truncated: msg.stop_reason === 'max_tokens', drdp: drdpUsed, ...(body.purpose === 'drdp' && !drdpUsed && drdpWaiting() ? { drdpWait: true } : {}) });
    } catch (e) { log('Could not reach Claude for', me.name, kb + ' KB sent', e.message); err(req, res, 502, 'TREE\'s writing help could not be reached just now. Check the connection and try again.'); }
    finally { readsRunning--; }
    return;
  }
  // an educator changes their own four numbers, after typing the ones they have now
  if (path === '/api/me/passcode') {
    const a = accountFor(me.name); if (!a || !a.code) { err(req, res, 400, 'This sign-in has no passcode of its own to change.'); return; }
    const old = String(body.current || ''), c = String(body.newCode || '');
    if (!(old.length === a.code.length && crypto.timingSafeEqual(Buffer.from(old), Buffer.from(a.code)))) { nameWrong(a.name); err(req, res, 403, 'The passcode you have now is not right.'); return; }
    if (!/^\d{4}$/.test(c)) { err(req, res, 400, 'Choose four numbers for your new passcode.'); return; }
    if (String(body.again || '') !== c) { err(req, res, 400, 'The two new passcodes are not the same. Type them again.'); return; }
    if (/^(\d)\1{3}$/.test(c) || ['1234', '4321', '0123', '9876'].includes(c)) { err(req, res, 400, 'That passcode is easy to guess. Choose four other numbers.'); return; }
    const was = { code: a.code, v: a.v, setAt: a.setAt };
    a.code = c; a.setAt = Date.now(); a.v = (a.v || 0) + 1;
    if (!(await saveAccounts(a.name))) { Object.assign(a, was); err(req, res, 502, 'The new passcode could not be saved. Try again.'); return; }
    log('Passcode changed by', a.name, 'and other devices signed out'); json(req, res, 200, { ok: true, token: makeSession(a.name, a.v), name: a.name }); return;
  }
  if (path.startsWith('/api/accounts')) {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director can see and change sign-ins.'); return; }
    const list = () => json(req, res, 200, { accounts: accounts.list.map(accountView).sort((a, b) => a.name.localeCompare(b.name)), render: TEACHERS.map(t => t.name) });
    if (path === '/api/accounts') { list(); return; }
    if (path === '/api/accounts/save') {
      const name = cleanName(body.name), was = body.was ? accountFor(body.was) : null;
      if (!okName(name)) { err(req, res, 400, 'Type the educator\'s first name, letters only.'); return; }
      const other = accountFor(name); if (other && other !== was) { err(req, res, 409, name + ' already has a sign-in.'); return; }
      const a = was || { name, addedBy: me.name, addedAt: Date.now(), code: '', v: 0 };
      if (was && a.name !== name) a.v = (a.v || 0) + 1;
      a.name = name; a.room = String(body.room || '').slice(0, 20); a.director = !!body.director; if ('kitchen' in body) a.kitchen = !!body.kitchen && !a.director;
      if (!was) accounts.list.push(a);
      if (!(await saveAccounts(me.name))) { err(req, res, 502, 'The sign-in could not be saved to the records. Try again.'); return; }
      log('Sign-in saved for', a.name, 'by', me.name); list(); return;
    }
    if (path === '/api/accounts/reset') { const a = accountFor(body.name); if (!a) { err(req, res, 404, 'That sign-in is not here.'); return; } a.code = ''; delete a.start; a.v = (a.v || 0) + 1; nameTries.delete(nameKey(a.name)); delete a.lock; await saveAccounts(me.name); log('Passcode cleared for', a.name, 'by', me.name); list(); return; }
    // Remove is only for a sign-in added by mistake. Someone with records leaves Fulton instead, so nothing of theirs is lost.
    if (path === '/api/accounts/remove') { const a = accountFor(body.name); if (!a) { err(req, res, 404, 'That sign-in is not here.'); return; } if (nameKey(a.name) === nameKey(me.name)) { err(req, res, 400, 'You cannot remove your own sign-in.'); return; }
      if (hasRecords(a.name)) { err(req, res, 400, a.name + ' has records here, so choose Leaving our school. Their records are kept.'); return; } accounts.list = accounts.list.filter(x => x !== a); await saveAccounts(me.name); log('Sign-in removed for', a.name, 'by', me.name); list(); return; }
    // the director chooses an educator's last day. Sign-in ends at the end of that day.
    if (path === '/api/accounts/leave') {
      const a = accountFor(body.name); if (!a) { err(req, res, 404, 'That sign-in is not here.'); return; }
      if (nameKey(a.name) === nameKey(me.name) || isDirector(a.name)) { err(req, res, 400, 'A director\'s sign-in stays.'); return; }
      if (isFormerAccount(a)) { err(req, res, 400, a.name + ' has already left our school.'); return; }
      const day = String(body.leaveOn || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { err(req, res, 400, 'Choose their last day.'); return; }
      const was = a.leaveOn; a.leaveOn = day;
      if (!(await saveAccounts(me.name))) { if (was) a.leaveOn = was; else delete a.leaveOn; err(req, res, 502, 'The last day could not be saved. Try again.'); return; }
      staff.markLeft(a.name, day).catch(e => log('The last day could not be kept on the educator record', a.name, e.message));
      log('Leaving Fulton,', a.name, 'last day', day, 'set by', me.name); settleFormer(); list(); return;
    }
    // bringing an educator back keeps all their history. A former educator chooses a new passcode, as for a cleared code.
    if (path === '/api/accounts/return') {
      const a = accountFor(body.name); if (!a || !a.leaveOn) { err(req, res, 404, 'That educator has not left our school.'); return; }
      const former = isFormerAccount(a);
      if (former) { a.code = ''; delete a.start; a.v = (a.v || 0) + 1; nameTries.delete(nameKey(a.name)); restoreFormer(a); }
      delete a.leaveOn; delete a.settled;
      if (!(await saveAccounts(me.name))) { err(req, res, 502, 'The sign-in could not be saved. Try again.'); return; }
      staff.markLeft(a.name, '').catch(e => log('The educator record could not be updated', a.name, e.message));
      log(former ? 'Brought back to Fulton,' : 'Staying at Fulton,', a.name, 'by', me.name); list(); return;
    }
    err(req, res, 404, 'Not found'); return;
  }
  // Keeping records, the director's alone. The server checks the period has passed before anything is removed.
  /* Records to tidy, on the director's Today beside Records past their keeping period. A DRDP item naming a child who
     is not on its observation, a thread pointing to a plan that is gone, and a photo in Google Drive that no record links
     to. Each opens where it can be fixed, with a one tap fix where one is clear. Nothing changes until she chooses, and a
     photo is never deleted here. It can be attached to an observation or marked keep. */
  if (path.startsWith('/api/tidy')) {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director tidies records.'); return; }
    if (path === '/api/tidy') { json(req, res, 200, tidyList()); return; }
    if (path === '/api/tidy/fix') {
      const done = msg => { tidyCache = null; log('Records to tidy,', msg, 'by', me.name); json(req, res, 200, tidyList()); };
      if (body.kind === 'drdp') {
        const r = store.recs.notices.get(String(body.notice || '')); const n = r && !r.deleted && r.doc;
        const it = n && n.drdp && (n.drdp.items || []).find(x => x && x.id === body.item);
        if (!it || (n.children || []).includes(it.childId)) { err(req, res, 404, 'That DRDP item is already in order.'); return; }
        if (body.how === 'add') n.children = [...(n.children || []), it.childId];
        else if (body.how === 'remove') n.drdp = Object.assign({}, n.drdp, { items: n.drdp.items.filter(x => x !== it) });
        else { err(req, res, 400, 'Choose a fix.'); return; }
        n.updatedAt = Date.now(); n.updatedByName = me.name; r.local = true; noteChange('notices', n.id); scheduleSave('notices', n.id);
        done((body.how === 'add' ? 'child added to observation ' : 'DRDP item removed from observation ') + n.id); return;
      }
      if (body.kind === 'thread') {
        const r = store.recs.threads.get(String(body.thread || '')); const t = r && !r.deleted && r.doc; const pid = String(body.planId || '');
        if (!t || !pid || planOrObs(pid) || !(t.evidence || []).some(e => e && e.planId === pid)) { err(req, res, 404, 'That link is already in order.'); return; }
        t.evidence = t.evidence.filter(e => !(e && e.planId === pid)); t.updatedAt = Date.now(); t.updatedByName = me.name;
        r.local = true; noteChange('threads', t.id); scheduleSave('threads', t.id); done('removed link to a plan that is gone from thread ' + t.id); return;
      }
      if (body.kind === 'photo') {
        const id = String(body.id || ''); if (!tidyList().photos.some(p => p.id === id)) { err(req, res, 404, 'That photo is already in order.'); return; }
        if (body.how === 'keep') { const d = settingDoc('tidy'); setSetting('tidy', Object.assign({}, d, { keep: Object.assign({}, d.keep || {}, { [id]: { at: Date.now(), by: me.name } }) })); done('photo marked keep ' + id); return; }
        if (body.how === 'attach') {
          const r = store.recs.notices.get(String(body.notice || '')); const n = r && !r.deleted && r.doc;
          if (!n) { err(req, res, 404, 'That observation is not here.'); return; }
          if (n.photo && n.photo.id) { err(req, res, 409, 'That observation already has a photo.'); return; }
          n.photo = { id }; n.updatedAt = Date.now(); n.updatedByName = me.name; r.local = true; noteChange('notices', n.id); scheduleSave('notices', n.id); done('photo attached to observation ' + n.id); return;
        }
        err(req, res, 400, 'Choose a fix.'); return;
      }
      err(req, res, 400, 'Choose a fix.'); return;
    }
    err(req, res, 404, 'Not found'); return;
  }
  if (path.startsWith('/api/keeping')) {
    if (!isDirector(me.name)) { err(req, res, 403, 'Only the director keeps records.'); return; }
    const d0 = keepDoc();
    const view = () => { const d = keepDoc(); json(req, res, 200, { sources: KEEP_SOURCES, childYears: keepYears('child') || '', staffYears: keepYears('staff') || '', due: keepingDue(), removed: (d.removed || []).slice(-30).reverse() }); };
    if (path === '/api/keeping') { view(); return; }
    if (path === '/api/keeping/set') {
      const fields = {};
      for (const f of ['childYears', 'staffYears']) if (f in body) { const v = body[f]; if (v === '' || v == null) { fields[f] = ''; continue; } const n = Math.round(+v); if (!(n >= 1 && n <= 50)) { err(req, res, 400, 'Choose a number of years from 1 to 50.'); return; } fields[f] = n; }
      setKeep(fields, me.name); log('Keeping records periods set by', me.name, JSON.stringify(fields)); view(); return;
    }
    const it = keepingDue().find(x => x.kind === body.kind && (x.kind === 'staff' ? nameKey(x.id) === nameKey(body.id) : x.id === body.id));
    if (path === '/api/keeping/keep') {
      if (!it) { err(req, res, 404, 'That record is not waiting for a choice.'); return; }
      const n = Math.round(+body.years); if (!(n >= 1 && n <= 10)) { err(req, res, 400, 'Choose how many more years to keep it.'); return; }
      const dec = Object.assign({}, d0.decisions || {}); dec[keepKey(it)] = { until: addYears(laDay(), n), years: n, at: Date.now(), by: me.name };
      setKeep({ decisions: dec }, me.name); log('Records kept longer,', it.kind, it.name, n, 'more years, by', me.name); view(); return;
    }
    if (path === '/api/keeping/remove') {
      if (!it) { err(req, res, 404, 'That record is not waiting for a choice.'); return; }
      if (body.sure !== true) { err(req, res, 400, 'Confirm the removal first.'); return; }
      let n = 0;
      if (it.kind === 'child') {
        n += dropRecord('children', it.id);
        for (const [cid, r] of store.recs.conferences) if (r && !r.deleted && r.doc && r.doc.childId === it.id) n += dropRecord('conferences', cid);
      } else {
        const a = accountFor(it.id);
        try { n += await staff.removeFormer(it.id); } catch (e) { log('Former educator records could not be removed', it.id, e.message); err(req, res, 502, 'The records could not be removed just now. Nothing was lost. Try again in a minute.'); return; }
        if (a) { accounts.list = accounts.list.filter(x => x !== a); await saveAccounts(me.name); n++; }
      }
      const dec = Object.assign({}, d0.decisions || {}); delete dec[keepKey(it)];
      setKeep({ decisions: dec, removed: [...(d0.removed || []), { kind: it.kind, name: it.name, left: it.left, at: Date.now(), by: me.name, files: n }].slice(-200) }, me.name);
      log('Records removed after the keeping period,', it.kind === 'child' ? 'a former child' : 'a former educator', it.name, 'left', it.left, n, 'records, by', me.name, 'after confirming twice'); view(); return;
    }
    err(req, res, 404, 'Not found'); return;
  }
  if (path === '/api/signup-feed') {
    const set = store.recs.settings.get('main'); let link = String(body.link || (set && set.doc && set.doc.signupFeed) || '').trim().replace(/^webcal:\/\//i, 'https://');
    if (!link) { err(req, res, 400, 'Add the SignUpGenius calendar link in Settings first.'); return; }
    try {
      await readSignupFeed(link, !!body.fresh);
      json(req, res, 200, { events: feedCache.data, checkedAt: new Date(feedCache.at).toISOString() });
    } catch (e) {
      // a network failure reads as a plain sentence, and the technical reason stays in the log
      const plain = /^(SignUpGenius|That link)/.test(e.message || '');
      if (!plain) log('SignUpGenius could not be reached,', e.message || e.code || 'no answer');
      err(req, res, 502, plain ? e.message : 'SignUpGenius could not be reached just now. Try again in a few minutes.'); }
    return;
  }
  // what the kitchen ordered for lunch and snack this week and next, for every educator. Only the food, its farm and the
  // day it comes. No prices, totals, order numbers or vendor details, and no FEED bin lines, since the bin has its own page.
  // the allergy and dietary lines the office has confirmed, for the Kitchen page. The kitchen receives no children's
  // records, so this sends only each child's first name and last initial, class and line.
  if (path === '/api/kitchen-diets') {
    const list = []; for (const [, r] of store.recs.children) { const c = r && !r.deleted && r.doc; if (!c || (c.status && c.status !== 'active')) continue;
      const d = c.diet; if (!d || d.none || !String(d.line || '').trim()) continue;
      list.push({ name: [c.first, c.last ? String(c.last)[0] + '.' : ''].filter(Boolean).join(' '), room: String(c.classroom || ''), line: String(d.line).slice(0, 200) }); }
    list.sort((a, b) => a.room.localeCompare(b.room) || a.name.localeCompare(b.name));
    json(req, res, 200, { list }); return; }
  if (path === '/api/kitchen-week') { json(req, res, 200, { weeks: kitchenWeeks() }); return; }
  // the director or the kitchen says how a food is served, a side dish, cooked in, or both. Only that one field changes.
  if (path === '/api/kitchen-serve') {
    if (!isOffice(me.name) && !kitchenOnly) { err(req, res, 403, 'Only the director, the office and the kitchen answer this.'); return; }
    // the food is named the way Produce coming names it, its farm and its week, so no order number is ever sent to a page
    const mon = String(body.monday || ''), name = String(body.name || ''), farm = String(body.farm || '').trim(), field = body.field === 'side' ? 'side' : body.field === 'cooked' ? 'cooked' : body.field === 'dish' ? 'dish' : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(mon) || !name || !farm || !field) { err(req, res, 400, 'That answer could not be read.'); return; }
    let n = 0;
    // a line that joins two kinds of one food answers for both
    const line = kitchenItemsFor(mon).find(it => it.farm === farm && (it.name === name || it.names.includes(name))); const names = line ? line.names : [name];
    for (const [id, r] of store.recs.grant) { const o = r && !r.deleted && r.doc; if (!o || o.kind !== 'order') continue; const day = o.fulfilled || ''; if (day < mon || day > addDay(mon, 6)) continue;
      (o.items || []).forEach(x => { if (String(x.producer || '').trim() !== farm || !names.includes(kitchenName(x.item).name)) return; x.serve = Object.assign({ side: false, cooked: false }, x.serve || {}, { [field]: field === 'dish' ? String(body.value || '').replace(/[\u0000-\u001f<>]/g, '').slice(0, 160) : !!body.value }); n++; });
      if (n) { o.updatedByName = me.name; r.local = true; noteChange('grant', id); scheduleSave('grant', id); } }
    if (!n) { err(req, res, 404, 'That food was not found on this week\'s orders.'); return; }
    log('Served as', field, !!body.value, name, 'by', me.name); json(req, res, 200, { ok: true }); return;
  }
  // the month's food lines for the farm sheets, the food, its farm, the day and how it is served, never prices or order numbers
  if (path === '/api/kitchen-month') {
    const from = String(body.from || ''), to = String(body.to || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) { err(req, res, 400, 'That range is not valid.'); return; }
    const lines = [];
    for (const [, r] of store.recs.grant) { const o = r && !r.deleted && r.doc; if (!o) continue;
      if (o.kind === 'order') { const day = o.fulfilled || o.placed || ''; if (day < from || day > to) continue; (o.items || []).forEach(x => { if (x.use === 'education') return; lines.push({ day, item: String(x.item || ''), producer: String(x.producer || ''), ...(x.serve ? { serve: { side: !!x.serve.side, cooked: !!x.serve.cooked } } : {}) }); }); }
      if (o.id === 'purchases' && o.list) for (const p of Object.values(o.list)) { if (!p || !p.date || p.date < from || p.date > to || p.use === 'education') continue; lines.push({ day: p.date, item: String(p.item || ''), producer: String(p.producer || ''), kind: String(p.kind || ''), manual: true }); } }
    json(req, res, 200, { lines }); return;
  }
  // the state's procurement worksheet for one month, as the Excel file the office uploads. The page sends the lines it shows.
  if (path === '/api/grant/worksheet') {
    if (!isOffice(me.name)) { err(req, res, 403, 'Only the director and the office keep the grant records.'); return; }
    try { const file = f2fWorksheet.fill({ month: String(body.month || ''), org: String(body.org || ''), person: String(body.person || ''), email: String(body.email || ''), phone: String(body.phone || ''), rows: Array.isArray(body.rows) ? body.rows.slice(0, f2fWorksheet.ROWS + 1) : [] });
      log('Procurement worksheet made by', me.name, String(body.month || ''), (body.rows || []).length + ' lines'); json(req, res, 200, { ok: true, data: file.toString('base64') }); }
    catch (e) { err(req, res, 400, (e && e.message) || 'The worksheet could not be made.'); }
    return;
  }
  if (path === '/api/grant/order') {
    if (!isOffice(me.name)) { err(req, res, 403, 'Only the director and the office keep the grant records.'); return; }
    const r = await readOrderPart({ name: String(body.name || 'file'), raw: body.raw, data: body.data, type: String(body.type || '') }, me.name);
    if (r.error) { err(req, res, 400, r.error); return; }
    if (r.skip) { err(req, res, 400, 'This does not look like an order or invoice for food. ' + r.skip); return; }
    log('Order kept by', me.name, r.doc.id); json(req, res, 200, { ok: true, doc: r.doc }); return;
  }
  // the weekly FEED bin, read from FEED's page and kept by week
  if (await feedBin.handle(path, { name: me.name, director: isDirector(me.name) }, body, (status, obj) => json(req, res, status, obj))) return;
  if (await calendar.handle(path, { name: me.name, director: isDirector(me.name), shared: me.name === 'Staff' }, body, (status, obj) => json(req, res, status, obj))) return;
  err(req, res, 404, 'Not found');
}

/* ---------- SignUpGenius, read only, for family conference times ---------- */
const feedCache = { url: '', at: 0, data: null };
async function readSignupFeed(link, fresh) {
  link = String(link || '').trim().replace(/^webcal:\/\//i, 'https://');
      if (!(feedCache.url === link && Date.now() - feedCache.at < 5 * 60000 && !fresh)) {
        const r = await getText(link);
        if (r.status !== 200) throw new Error('SignUpGenius answered ' + r.status + '.');
        if (!/BEGIN:VCALENDAR/.test(r.text)) throw new Error(/does not exist/i.test(r.text) ? 'SignUpGenius says this calendar does not exist. In SignUpGenius, open Tools, then Calendar Subscriptions, check the feed is saved with the conference sign up in it, and copy its link again.' : 'That link did not return a calendar.');
        feedCache.url = link; feedCache.at = Date.now(); feedCache.data = parseIcs(r.text);
      }
  return feedCache.data;
}
function getText(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)signupgenius\.com$/i.test(u.hostname)) { reject(new Error('Only SignUpGenius calendar links can be read.')); return; }
    const req = https.get(u, { headers: { 'User-Agent': 'fulton-tree', 'Accept': 'text/calendar,*/*' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) { res.resume(); resolve(getText(new URL(res.headers.location, u).toString(), hops + 1)); return; }
      const chunks = []; let n = 0;
      res.on('data', c => { n += c.length; if (n > 5e6) { req.destroy(new Error('The calendar is too large.')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(20000, () => req.destroy(new Error('SignUpGenius did not answer in time.')));
    req.on('error', reject);
  });
}
function laParts(d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` };
}
function icsTime(prop) {
  if (!prop) return null;
  const v = prop.value; const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/); if (!m) return null;
  if (!m[4]) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: '' };
  if (m[7]) return laParts(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])));
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
}
function parseIcs(text) {
  const lines = String(text).replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const unesc = s => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  const out = []; let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (line === 'END:VEVENT') { if (ev) out.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const name = line.slice(0, i).split(';')[0].toUpperCase(); ev[name] = { value: line.slice(i + 1) };
  }
  return out.map(e => { const s = icsTime(e.DTSTART), en = icsTime(e.DTEND);
    return { uid: e.UID ? e.UID.value : '', date: s ? s.date : '', time: s ? s.time : '', end: en ? en.time : '',
      summary: unesc(e.SUMMARY ? e.SUMMARY.value : ''), description: unesc(e.DESCRIPTION ? e.DESCRIPTION.value : ''), location: unesc(e.LOCATION ? e.LOCATION.value : '') }; })
    .filter(e => e.date).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

const server = http.createServer((req, res) => { const t0 = Date.now(); res.on('finish', () => { const ms = Date.now() - t0; if (ms > 3000) { log('Slow request', req.method, String(req.url).split('?')[0], ms + ' ms' + (req.treeBg ? ', in the background' : '') + (req.treePhoto ? `, waited ${req.treePhoto.wait} ms for a turn, Drive ${req.treePhoto.drive} ms` + (req.treePhoto.resize != null ? `, resize ${req.treePhoto.resize} ms` : '') : '')); /* work TREE does by itself keeps no one waiting, so it is written to the log and not counted as slow for people */ if (!req.treeBg) try { watch.slow(req.url, ms); } catch (e) {} } }); handle(req, res).catch(e => { log('Request error', e && e.stack); err(req, res, 500, 'Something went wrong on the server. Try again.'); }); });
server.on('clientError', (e, socket) => { try { socket.destroy(); } catch (x) {} });
process.on('uncaughtException', e => log('Unexpected error, server kept running', e && e.stack));
process.on('unhandledRejection', e => log('Unexpected rejection, server kept running', e));
// Render stops the server when it redeploys or restarts. Save anything waiting first.
async function stop(sig) {
  if (stopping) return; stopping = true; ghHurry = true; log('Stopping on', sig, 'saving waiting changes');
  try { server.close(); } catch (e) {}
  // the program watch's counts since its last hourly keep go to the records with everything else
  try { if (watch.isLoaded()) watch.flush(); } catch (e) {}
  const until = Date.now() + 25000;
  while (Date.now() < until) {
    for (const t of timers.values()) clearTimeout(t);
    const ok = await Promise.race([Promise.all([flushEverything().catch(() => false), calendar.flushEverything().catch(() => false), staff.flushAll().catch(() => false), bookStudio.flushAll().catch(() => false)]).then(([a, b, c, d]) => a && b && c && d), new Promise(r => setTimeout(() => r(false), Math.max(1000, until - Date.now())))]);
    if (ok) { log('All changes saved'); break; }
    await new Promise(r => setTimeout(r, 3000));
  }
  if (dirtyPaths.size) log('Stopped with', dirtyPaths.size, 'changes not saved to GitHub');
  process.exit(0);
}
process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));

server.listen(PORT, () => {
  log('TREE server on port', PORT, 'records in', RECORDS_REPO);
  log(TEACHERS.length + ' educator passcodes set');
  log('Sign-ins set on Render for ' + (TEACHERS.map(t => t.name).join(', ') || 'no one'));
  log('Sign-in key ' + (SESSION_SECRET.length >= 24 ? 'fixed by SESSION_SECRET' : 'NOT fixed, it changes with the GitHub key or passcodes'));
  log('GitHub key ' + (githubToken() ? 'saved' : 'MISSING') + ', Anthropic key ' + (anthropicKey() ? 'saved' : 'MISSING'));
  loadAll(); calendar.loadAll().then(() => { if (store.ready) runOnce(); }, () => {});
});
module.exports = { deepMerge, checkSession, makeSession, isFormerEducator };

'use strict';
/* Second Saturday's public page, secondsaturday.html. It is the one sign up link for the public, for social media and
   for current families, and it doubles as the information page the school website points to. The director turns it on
   and off the way the Play Garden application works. It shows the Second Saturdays she has marked ready, each with its
   note for families, and a sign up form beneath. The words on the page are the school's own, kept in the private
   records at staff/wording/second-saturday-page.md and edited in place with their history. Each sign up is kept in the
   private records under staff/secondsat, read only by the director and the office. A visitor sees the page and nothing
   else of TREE. (December 30, 2026) */
const PAGE = 'staff/wording/second-saturday-page.md';
// the words the page starts from, until the director edits them
const startPage = () => ['<!--', 'wording: second saturday page', 'The words on the public Second Saturday page. Change the words under each heading. Keep the headings as they are.', '-->',
  '# Second Saturday', '',
  'On the second Saturday of each month this spring, we open our garden, farm and piazza to children and their families. Come when you can and stay as long as you like.', '',
  '## about', '',
  'There is no schedule to keep. When you arrive, an educator will already be at work with the morning\'s making, just as on a school day. You are welcome to join from the beginning, step in partway through, or enjoy what is already made while the children lead you around the grounds.', '',
  '## good to know', '',
  '- Every child comes with an adult who stays with them through the morning.',
  '- We gather rain or shine, so please dress for the weather and wear closed shoes that can get muddy.',
  '- We are a nut free campus.',
  '- You will find us at 1225 Fulton Road in Santa Rosa.',
  '- Our classrooms are closed on Second Saturdays, and the garden, farm and piazza are open to explore.', '',
  '## helpers', '',
  'Families enrolled with us now are welcome to come as helpers. Helpers arrive at 8:30 to set up and stay through cleanup at 12:30, and the morning counts toward participation hours.', '',
  '## after signing up', '',
  'You are signed up, and we look forward to spending the morning with you.', '',
  '## confirmation email', '',
  'Thank you for signing up for Second Saturday at Fulton Community School. We look forward to spending the morning with you. The mornings you chose are listed below.', '',
  'We gather rain or shine at 1225 Fulton Road in Santa Rosa, so please dress for the weather and wear closed shoes that can get muddy. Every child comes with an adult who stays with them through the morning, and we are a nut free campus.', '',
  'If your plans change, please reply to this email and we will take your name off the list.', ''].join('\n');

module.exports = function secondsat(o) {
  const { S, get, put, log, wordingDoc, parse, items, today, readOriginal } = o;
  const SET = 'staff/secondsat/settings.json';
  const settings = () => Object.assign({ on: false }, get(SET) || {});
  /* The photos on the page, one above the words and one beside each morning, chosen by the director. Each is kept only
     once the face check on her device finds no face, since the page is public and shows hands, materials and places. */
  const photos = () => Object.assign({}, settings().photos || {});
  const PHOTO_ID = /^[a-z0-9]{12}-second-saturday\.(jpe?g|png)$/i;
  const rid = () => 'ss' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const FAMILY = { current: 'A current family', former: 'A former family', new: 'New to our school' };
  // the page's words, the director's once she has edited them and the starting words until then
  function words() {
    const mine = wordingDoc('second-saturday-page'); const doc = (mine.parts || []).length || mine.lead ? mine : parse(startPage());
    const m = {}; for (const p of doc.parts || []) m[p.key.toLowerCase().trim()] = p.text;
    const lines = t => String(t || '').split('\n').map(x => x.trim()).filter(Boolean);
    return { title: doc.title || 'Second Saturday', lead: doc.lead || '', about: m.about || '', know: lines(m['good to know']).map(x => x.replace(/^- /, '')), helpers: m.helpers || '', thanks: m['after signing up'] || '', mail: m['confirmation email'] || '' };
  }
  // every sign up kept, newest first
  const list = () => [...S.files.keys()].filter(p => /^staff\/secondsat\/ss[a-z0-9]+\.json$/.test(p)).map(p => get(p)).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  /* who is coming to one morning. A family that signs up twice for the same morning with the same email counts once,
     as its latest sign up, so a change of plans never counts double. */
  function coming(gid, all) {
    const seen = new Set(), out = [];
    for (const s of all || list()) { const m = (s.mornings || []).find(x => x.id === gid); if (!m) continue; const k = String(s.email || '').toLowerCase(); if (seen.has(k)) continue; seen.add(k); if (m.off) continue; out.push(Object.assign({}, s, { helper: !!m.helper })); }
    return out;
  }
  const people = L => L.reduce((n, s) => n + (Number(s.adults) || 0) + (Number(s.children) || 0), 0);
  // the Second Saturdays the director has marked ready, from today on, each with its helper job spots
  function mornings() {
    const all = items(), day = today(), subs = list();
    return all.filter(x => x.kind === 'item' && x.gathering === 'second-saturday' && x.open !== false && x.date && x.date >= day).sort((a, b) => a.date.localeCompare(b.date)).map(g => {
      const jobs = all.filter(j => j.kind === 'item' && j.gatheringId === g.id && j.open !== false);
      const C = coming(g.id, subs), spots = Number(g.spots) || 0, taken = people(C) + (g.signups || []).length;
      const hSpots = jobs.reduce((n, j) => n + (Number(j.spots) || 0), 0), hTaken = jobs.reduce((n, j) => n + (j.signups || []).length, 0) + C.filter(s => s.helper).length;
      return { id: g.id, title: String(g.title || 'Second Saturday').replace(/^Second Saturday[,.]?\s+(?=\S)/i, ''), date: g.date, start: g.start || '', end: g.end || '', note: g.note || '', gardenDay: !!g.gardenDay, photo: !!photos()[g.id],
        full: spots > 0 && taken >= spots, left: spots > 0 ? Math.max(0, spots - taken) : null, helperLeft: jobs.length ? Math.max(0, hSpots - hTaken) : 0 };
    });
  }
  // what the public page receives
  function forPublic() { const s = settings(); if (!s.on) return { open: false }; const w = words(); return { open: true, photo: !!photos().top, title: w.title, lead: w.lead, about: w.about, know: w.know, helpers: w.helpers, mornings: mornings(), family: FAMILY }; }
  // a photo's bytes for the public page, only while the page is on, and only the top photo or a morning that shows
  async function image(slot) { slot = String(slot || ''); const id = photos()[slot]; if (!settings().on || !id || !PHOTO_ID.test(id)) throw new Error('not here');
    if (slot !== 'top' && !mornings().some(m => m.id === slot)) throw new Error('not here'); if (small.has(id)) return small.get(id);
    // the page gets a copy no wider than 1400 pixels, made once and kept while the server runs, so a phone loads it quickly
    let buf = await readOriginal(id), type = /\.png$/i.test(id) ? 'image/png' : 'image/jpeg';
    try { buf = await require('sharp')(buf).rotate().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer(); type = 'image/jpeg'; } catch (e) { log('Second Saturday photo sent as kept,', e.message); }
    if (small.size > 40) small.clear(); const out = { buf, type }; small.set(id, out); return out; }
  const small = new Map();
  // the counts each gathering card shows to every educator, never the families' names
  function counts(gid) { const C = coming(gid); return { households: C.length, people: people(C), helpers: C.filter(s => s.helper).length }; }
  const fmtDay = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const fmtTime = t => { const m = String(t || '').match(/^(\d{2}):(\d{2})$/); if (!m) return ''; const h = +m[1]; return ((h + 11) % 12 + 1) + ':' + m[2] + (h < 12 ? ' am' : ' pm'); };
  const tries = new Map();
  const okEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(e);
  const str = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, n);
  function apply(b, ip) {
    if (!settings().on) return { error: 'Sign up is not open just now.' };
    b = b || {};
    // a box people never see, left empty by a person and filled in by a form robot, which is answered as if it worked
    if (str(b.website, 200)) return { ok: true, thanks: words().thanks, mornings: [] };
    const now = Date.now(); const t = (tries.get(ip) || []).filter(x => now - x < 3600e3); if (t.length >= 6) return { error: 'Please try again later.' };
    // the tries kept are an hour's, and the sign ups a day are capped, so a flood never fills the records
    if (tries.size > 2000) for (const [k, v] of tries) if (!v.some(x => now - x < 3600e3)) tries.delete(k);
    const subs = list(); if (subs.filter(a => now - Date.parse(a.at) < 864e5).length >= 150) return { error: 'Please try again tomorrow.' };
    const name = str(b.name, 120), email = str(b.email, 200).toLowerCase(), phone = str(b.phone, 40);
    if (!name) return { error: 'Please tell us your name.' };
    if (!okEmail(email)) return { error: 'Please give an email address we can reach you at.' };
    const adults = Math.floor(Number(b.adults)), children = Math.floor(Number(b.children));
    if (!(adults >= 1 && adults <= 10)) return { error: 'Please tell us how many adults are coming. Each child comes with an adult.' };
    if (!(children >= 0 && children <= 12)) return { error: 'Please tell us how many children are coming.' };
    const family = FAMILY[b.family] ? b.family : ''; if (!family) return { error: 'Please tell us whether you are a current family, a former family or new to our school.' };
    const open = mornings(); const want = [...new Set((Array.isArray(b.mornings) ? b.mornings : []).map(String))].map(id => open.find(m => m.id === id)).filter(Boolean);
    if (!want.length) return { error: 'Please choose one morning or more.' };
    // a family already on a morning's list keeps its place when it sends the form again, even once the morning is full
    const mine = m => coming(m.id, subs).find(s => String(s.email).toLowerCase() === email);
    const size = adults + children;
    for (const m of want) { const was = mine(m); const room = m.left == null ? Infinity : m.left + (was ? (Number(was.adults) || 0) + (Number(was.children) || 0) : 0);
      if (size > room) return { error: m.left === 0 && !was ? `${m.title} on ${fmtDay(m.date)} is full. Please choose another morning.` : `${m.title} on ${fmtDay(m.date)} has room for ${room} more. Please choose another morning or come as a smaller group.` }; }
    // a helper is an adult from a currently enrolled family, and a morning with no helper spot left still welcomes them
    const asks = !!b.helper && family === 'current'; const chosen = want.map(m => { const was = mine(m); return { id: m.id, title: m.title, date: m.date, start: m.start, end: m.end, helper: asks && (m.helperLeft > 0 || !!(was && was.helper)) }; });
    t.push(now); tries.set(ip, t);
    const id = rid(); const rec = { id, at: new Date().toISOString(), name, email, phone, adults, children, ages: str(b.ages, 200), notes: str(b.notes, 1000), family, askedHelper: asks, mornings: chosen.map(m => ({ id: m.id, title: m.title, date: m.date, helper: m.helper })), status: 'coming' };
    put(`staff/secondsat/${id}.json`, rec); log('A Second Saturday sign up arrived, for', chosen.length, chosen.length === 1 ? 'morning' : 'mornings');
    const w = words(); const line = m => `${m.title}, ${fmtDay(m.date)}${m.start ? ', ' + fmtTime(m.start) + (m.end ? ' to ' + fmtTime(m.end) : '') : ''}${m.helper ? ', as a helper, arriving at 8:30 am' : ''}`;
    const noSpot = chosen.filter(m => asks && !m.helper);
    const body = [`Hello ${name},`, '', ...(w.mail ? w.mail.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).slice(0, 1) : []), '', ...chosen.map(m => '• ' + line(m)), '',
      `Coming with you, ${adults} ${adults === 1 ? 'adult' : 'adults'} and ${children} ${children === 1 ? 'child' : 'children'}.`, '',
      ...(noSpot.length ? [`The helper spots are full for ${noSpot.map(m => m.title).join(' and ')}, so we have you coming as a family that morning.`, ''] : []),
      ...(w.mail ? w.mail.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).slice(1).flatMap(x => [x, '']) : []),
      'With care,', 'Fulton Community School'].join('\n');
    return { ok: true, thanks: w.thanks, mornings: chosen.map(m => ({ title: m.title, date: m.date, start: m.start, end: m.end, helper: m.helper })), helperFull: noSpot.map(m => m.title), mail: { to: email, subject: 'You are signed up for Second Saturday', body } };
  }
  // what the director and the office read, every sign up with the families' names
  function out() { const all = items(); return { settings: settings(), signups: list(), mornings: all.filter(x => x.kind === 'item' && x.gathering === 'second-saturday').map(g => ({ id: g.id, title: g.title || '', date: g.date || '', spots: Number(g.spots) || 0, ready: g.open !== false })), family: FAMILY }; }
  async function handle(P, body, me, may, dir, req, res, { json, err }) {
    if (!may) { err(req, res, 403, 'Only the director and the office read the Second Saturday sign ups.'); return; }
    if (P === 'secondsat') { json(req, res, 200, out()); return; }
    if (P === 'secondsat/switch') { if (!dir) { err(req, res, 403, 'The director turns the sign up page on and off.'); return; }
      put(SET, Object.assign(settings(), { on: !!body.on, at: Date.now(), by: me })); log('Second Saturday sign up page turned', body.on ? 'on' : 'off', 'by', me); json(req, res, 200, out()); return; }
    // the director chooses, replaces or takes away a photo, for the top of the page or for one Second Saturday
    if (P === 'secondsat/photo') { if (!dir) { err(req, res, 403, 'The director chooses the photos on the page.'); return; }
      const slot = String(body.slot || ''); if (slot !== 'top' && !items().some(x => x.id === slot && x.kind === 'item' && x.gathering === 'second-saturday')) { err(req, res, 404, 'That Second Saturday is not here.'); return; }
      const all = photos();
      if (body.remove) delete all[slot];
      else { const id = String(body.id || ''); if (!PHOTO_ID.test(id) || body.noFace !== true) { err(req, res, 400, 'A photo is kept only once the face check finds no face.'); return; } all[slot] = id; }
      put(SET, Object.assign(settings(), { photos: all })); log('Second Saturday page photo', body.remove ? 'taken away' : 'chosen', 'for', slot, 'by', me); json(req, res, 200, out()); return; }
    // taking a family off one morning, or putting them back, keeps the sign up itself
    if (P === 'secondsat/off') { const id = String(body.id || ''); if (!/^ss[a-z0-9]+$/.test(id)) { err(req, res, 404, 'That sign up is not here.'); return; } const p = `staff/secondsat/${id}.json`; const a = get(p); if (!a) { err(req, res, 404, 'That sign up is not here.'); return; }
      const gid = String(body.morning || ''); put(p, Object.assign({}, a, { mornings: (a.mornings || []).map(m => m.id === gid ? Object.assign({}, m, { off: !!body.off }) : m), by: me, updatedAt: Date.now() })); json(req, res, 200, out()); return; }
    err(req, res, 404, 'Not found');
  }
  return { forPublic, apply, handle, settings, counts, image, PAGE, startPage };
};
module.exports.PAGE = PAGE; module.exports.startPage = startPage;

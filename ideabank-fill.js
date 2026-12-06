'use strict';
/* Photos on the Idea bank cards, filled by TREE each night (December 2, 2026).

   A card holds four photos, each one of our own kept observations. The first matches were made once in November. Since
   then the director added them one at a time. This fills the empty places by itself.

   Each night, for every card with fewer than four photos, TREE finds kept photos that match the card with no reading at
   all. A photo marked as a space or an invitation matches when its kind of area or its place is the card's name. Any
   other observation with a photo matches when its words name the card, such as water or clay. Work samples are left out.
   Space and invitation photos come first, then the newest.

   Only those few are then looked at, once each, by the quick reader. A photo goes on the card when it is sharp, well
   lit, shows the card's material or space in use, and is a photo of the experience and no sign, paper or screenshot.
   What the reader said is remembered for that card and photo, so no photo is ever paid for twice. A photo the director
   took off a card is never put back on it. The night's looks are capped. */
const STOP = new Set(['the', 'our', 'and', 'area', 'areas', 'space', 'spaces', 'center', 'nook', 'table', 'time', 'everywhere', 'at', 'a', 'an', 'of', 'in', 'with', 'for', 'on', 'yard', 'yards', 'to', 'home', 'class', 'shed', 'walks', 'lab']);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const keyWords = title => norm(title).split(' ').filter(w => w.length >= 3 && !STOP.has(w));
const SPACE_GROUPS = new Set(['Indoor spaces', 'Shared spaces', 'Outdoor spaces']);

// how well one kept photo matches one card with no reading. 0 is no match.
function matchScore(card, n) {
  if (!card || !n || !n.photo || !n.photo.id || n.sample) return 0;
  const keys = keyWords(card.title); if (!keys.length) return 0;
  const tags = [...(Array.isArray(n.areas) ? n.areas : []), ...(Array.isArray(n.place) ? n.place : []).map(x => typeof x === 'string' ? x : (x && x.name) || '')].map(norm).filter(Boolean);
  const tagHit = tags.some(t => { const tw = t.split(' '); return keys.some(k => tw.includes(k) || tw.includes(k.replace(/s$/, '')) || tw.includes(k + 's')); });
  const marked = !!(n.space || n.invitation);
  const words = ' ' + norm(String(n.noticed || '') + ' ' + String(n.wonder || '')) + ' ';
  const phrase = norm(card.title);
  // a card named in the words. One word names it outright, and a longer name has to appear whole.
  const wordHit = keys.length === 1 ? new RegExp(' ' + keys[0] + '(s|es)? ').test(words) : words.includes(' ' + phrase + ' ');
  if (tagHit && marked) return 4;
  if (tagHit && SPACE_GROUPS.has(card.group)) return 3;
  if (wordHit && marked) return 2;
  if (wordHit) return 1;
  return 0;
}

const PROMPT = (card, learned) => `This photo is from an early childhood program. We are choosing photos to show beside one idea card for educators.
The card is "${card.title}". ${String(card.summary || '').slice(0, 300)}
Look at the photo and return JSON {"fits": true or false, "quality": a whole number from 0 to 10, "why": a few words}.
"fits" is true only when the photo clearly shows this material or this space in use or set out, as the main subject.
"fits" is false for a sign, a menu, a page of writing, a screenshot, a drawing or painting photographed by itself, a portrait where the material or space cannot be seen, or anything unrelated to the card.
"quality" is about the photo itself. Sharp, well lit and well framed is 8 or more. Blurry, dark, cluttered or cut off is 4 or less.${learned ? '\nThe director has made these choices about card photos before. Judge this photo the way she would.\n' + learned : ''}
Answer with the JSON only.`;

module.exports = function ideabankFill(o) {
  const { cards, photos, save, notices, readOriginal, askClaude, sharp, log } = o;
  const MAX_LOOKS = Number(o.maxLooks) || 40, PASS = Number(o.pass) || 6;
  // when the reader's words hold no JSON, the error says why it stopped and how it began, so the log shows the cause
  const firstJson = (s, stop) => { const m = String(s || '').match(/\{[\s\S]*\}/); if (!m) throw new Error(`no answer, stopped by ${stop || 'unknown'}, began "${String(s || '').replace(/\s+/g, ' ').slice(0, 60)}"`); return JSON.parse(m[0]); };
  // a look that failed is remembered as { failed: n }, and the photo is tried again on a later night, twice at most
  const FAIL_NIGHTS = 2;
  const settled = v => !!v && !v.failed, givenUp = v => !!v && v.failed >= FAIL_NIGHTS;
  async function look(card, n) {
    const id = (n.photo.thumb && String(n.photo.thumb)) || n.photo.id; let buf = await readOriginal(id);
    if (sharp) { try { buf = await sharp(buf, { failOn: 'none' }).rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer(); } catch (e) {} }
    const r = await askClaude([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } }, { type: 'text', text: PROMPT(card, typeof o.lessons === 'function' ? o.lessons(10, '"' + card.title + '"') : '') }], false, { max_tokens: 600 });
    if (r.status !== 200) throw new Error('the reader answered ' + r.status);
    const m = JSON.parse(r.text), a = firstJson((m.content || []).map(x => x.text || '').join(''), m.stop_reason);
    return { ok: a.fits === true && Number(a.quality) >= PASS, q: Math.max(0, Math.min(10, Math.round(Number(a.quality) || 0))), why: String(a.why || '').slice(0, 80) };
  }
  // the cards with room, each with its matching photos, best first. Nothing is read here.
  function plan() {
    const P = photos(), map = P.map || {}, off = new Set((P.off || []).map(x => x.card + '|' + x.obs)), seen = P.looked || {};
    const all = notices().filter(n => n && n.photo && n.photo.id && !n.sample);
    const out = [];
    for (const c of cards()) { const have = (map[c.id] || []); if (have.length >= 4) continue; const on = new Set(have.map(x => x.obs));
      const cand = all.map(n => ({ n, s: matchScore(c, n) })).filter(x => x.s > 0 && !on.has(x.n.id) && !off.has(c.id + '|' + x.n.id) && !(settled(seen[c.id + '|' + x.n.id]) && !seen[c.id + '|' + x.n.id].ok) && !givenUp(seen[c.id + '|' + x.n.id]))
        .sort((a, b) => b.s - a.s || (b.n.at || 0) - (a.n.at || 0));
      if (cand.length) out.push({ card: c, room: 4 - have.length, cand }); }
    return out;
  }
  let running = false;
  async function run(opt) {
    if (running) return null;
    // the nightly run happens once a day, whatever else that night's work does
    if (opt && opt.day && photos().filledDay === opt.day) return null;
    running = true;
    // a look that fails moves on to the next card. Only when 6 fail in a night, or 3 in a row with none working, does
    // the night stop, since then the reader itself is in trouble.
    const max = (opt && opt.maxLooks) || MAX_LOOKS; let looks = 0, added = 0, failed = 0, inRow = 0, stop = false;
    try {
      const P = photos(), map = Object.assign({}, P.map), looked = Object.assign({}, P.looked);
      for (const { card, room, cand } of plan()) {
        if (looks >= max) break;
        // up to three matches are considered for each empty place, and the strongest that pass go on
        const tryThese = cand.slice(0, Math.min(room * 3, 6)), good = [];
        for (const { n } of tryThese) { const k = card.id + '|' + n.id; let v = looked[k];
          if (!settled(v)) { if (looks >= max) break; if (!askClaude) break;
            try { v = await look(card, n); looks++; inRow = 0; looked[k] = Object.assign({ at: Date.now() }, v); }
            catch (e) { failed++; inRow++; looked[k] = { failed: ((v && v.failed) || 0) + 1, at: Date.now() }; log('An Idea bank photo could not be looked at', e.message);
              if (failed >= 6 || (inRow >= 3 && !looks)) stop = true; break; } }
          if (v.ok) good.push({ n, q: v.q }); if (good.length >= room && looks >= max) break; }
        good.sort((a, b) => b.q - a.q);
        const L = (map[card.id] || []).slice();
        for (const g of good.slice(0, room)) { L.push({ obs: g.n.id, by: 'TREE', at: Date.now(), auto: true }); added++; }
        if (L.length) map[card.id] = L;
        if (stop) break;
      }
      // what was looked at is kept, newest 6000, so nothing is paid for twice
      const keys = Object.keys(looked); if (keys.length > 6000) for (const k of keys.sort((a, b) => (looked[a].at || 0) - (looked[b].at || 0)).slice(0, keys.length - 6000)) delete looked[k];
      // the night counts as done when a look worked or none failed, so a night where every look failed is tried again
      const done = !!(opt && opt.day) && (looks > 0 || !failed);
      if (looks || added || failed || done) save(Object.assign({}, photos(), { map, looked, filledAt: Date.now() }, done ? { filledDay: opt.day } : {}));
      if (looks || added || failed) log(`Idea bank photos, ${looks} looked at and ${added} put on cards${failed ? `, ${failed} could not be looked at` : ''}`);
      return { looks, added };
    } finally { running = false; }
  }
  return { run, plan, matchScore };
};
module.exports.matchScore = matchScore;

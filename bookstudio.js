/* Book TREE. The director's own writing desk, book.html, on TREE's server and TREE's sign-in.
   Moved here from the separate Book Studio page on December 17, 2026, as the director asked in chat.

   What it keeps. Every book, its notes, its sections, its photo essays and the idea pile, each as one small file in the
   TREE records under bookstudio/. None of it is sent to TREE's own pages. It is read and written only through here,
   one file at a time, when Book TREE asks, so TREE itself opens no slower.

   Who does what. The director only. Her books are her own writing, kept apart from the children's records.

   Photos. A photo is asked for by its name. One kept with Book TREE is a file here. Any other name is one of TREE's own
   kept photos, read from where TREE already keeps it, so nothing is copied.

   Writing help. The questions, the framework, the vetting and the proofreading are asked of TREE's reader. */
'use strict';

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const DIR = 'bookstudio';
const MAX_DOC = 900 * 1024, FRESH_MS = 30000, WRITE_WAIT_MS = 1500;

module.exports = function bookStudio(o) {
  const { gh, repo, branch, log, readOriginal, askClaude, isDirector } = o;
  const now = o.now || (() => Date.now());
  const wait = o.wait == null ? WRITE_WAIT_MS : o.wait;
  // key -> { doc, sha, at, dirty, gone }
  const cache = new Map(), timers = new Map(), chains = new Map();
  const pathOf = k => `/repos/${repo()}/contents/${DIR}/${k}.json`;
  const b64 = d => Buffer.from(JSON.stringify(d)).toString('base64');

  async function fetchFile(k) {
    const r = await gh('GET', `${pathOf(k)}?ref=${encodeURIComponent(branch())}&fresh=${now()}`);
    if (r.status === 404) return { missing: true };
    if (r.status !== 200 || !r.json) throw new Error('GitHub answered ' + r.status);
    let text = r.json.content ? Buffer.from(r.json.content, 'base64').toString('utf8') : '';
    if (!text && r.json.sha) { // a file over one megabyte comes without its words, so it is read as a blob
      const b = await gh('GET', `/repos/${repo()}/git/blobs/${r.json.sha}`);
      if (b.status !== 200 || !b.json) throw new Error('GitHub answered ' + b.status);
      text = Buffer.from(b.json.content || '', 'base64').toString('utf8');
    }
    return { doc: JSON.parse(text), sha: r.json.sha };
  }

  async function get(k) {
    const c = cache.get(k);
    if (c && (c.dirty || c.fixed || now() - c.at < FRESH_MS)) return c.gone ? null : c.doc;
    const f = await fetchFile(k);
    const again = cache.get(k); if (again && again.dirty) return again.gone ? null : again.doc; // she wrote while it was read
    if (f.missing) {
      if (k.startsWith('photo_')) { const p = await treePhoto(k.slice(6)); if (p) { cache.set(k, { doc: p, at: now(), fixed: true }); return p; } }
      cache.set(k, { doc: null, gone: true, at: now() }); return null;
    }
    cache.set(k, { doc: f.doc, sha: f.sha, at: now(), fixed: k.startsWith('photo_') }); return f.doc;
  }

  // one of TREE's own kept photos, by the name TREE keeps it under
  async function treePhoto(id) {
    // TREE keeps a photo under its name with .jpg at the end, and the books name it without
    for (const name of (/\.[a-z0-9]{2,5}$/i.test(id) ? [id] : [id + '.jpg', id])) {
      try { const buf = await readOriginal(name); if (buf && buf.length) return { data: 'data:image/jpeg;base64,' + buf.toString('base64'), tree: true }; } catch (e) {}
    }
    return null;
  }

  function schedule(k) {
    clearTimeout(timers.get(k));
    timers.set(k, setTimeout(() => { flush(k).catch(() => {}); }, wait));
  }
  function flush(k) {
    clearTimeout(timers.get(k)); timers.delete(k);
    const run = (chains.get(k) || Promise.resolve()).then(() => write(k));
    chains.set(k, run.catch(() => {}));
    return run;
  }
  async function write(k) {
    const c = cache.get(k); if (!c || !c.dirty) return;
    for (let t = 0; t < 4; t++) {
      const snap = c.doc, gone = c.gone; c.dirty = false;
      try {
        if (c.sha === undefined) { const f = await fetchFile(k); c.sha = f.missing ? null : f.sha; }
        let r;
        if (gone) { if (!c.sha) return; r = await gh('DELETE', pathOf(k), { message: 'Book TREE, remove ' + k, sha: c.sha, branch: branch() }); if (r.status === 200 || r.status === 404) { c.sha = null; if (!c.dirty) return; continue; } }
        else { r = await gh('PUT', pathOf(k), Object.assign({ message: 'Book TREE, ' + k, content: b64(snap), branch: branch() }, c.sha ? { sha: c.sha } : {})); if (r.status === 200 || r.status === 201) { c.sha = r.json && r.json.content && r.json.content.sha; c.at = now(); if (!c.dirty) return; continue; } }
        if (r.status === 409 || r.status === 422) { c.sha = undefined; c.dirty = true; continue; } // the file changed underneath, so its mark is read again
        throw new Error('GitHub answered ' + r.status);
      } catch (e) { c.dirty = true; if (t === 3) { log('Book TREE could not save', k, e.message); schedule(k); throw e; } await new Promise(ok => setTimeout(ok, o.wait == null ? 800 * (t + 1) : 0)); }
    }
  }
  function set(k, doc) { const c = cache.get(k) || {}; cache.set(k, { doc, sha: c.sha, at: now(), dirty: true, gone: false }); schedule(k); }
  function del(k) { const c = cache.get(k) || {}; cache.set(k, { doc: null, sha: c.sha, at: now(), dirty: true, gone: true }); schedule(k); }

  // every file whose name begins a certain way, for the few starting notes Book TREE reads as a set
  async function list(prefix) {
    const r = await gh('GET', `/repos/${repo()}/contents/${DIR}?ref=${encodeURIComponent(branch())}&fresh=${now()}`);
    if (r.status === 404) return [];
    if (r.status !== 200 || !Array.isArray(r.json)) throw new Error('GitHub answered ' + r.status);
    const keys = r.json.map(x => String(x.name || '')).filter(n => n.endsWith('.json') && n.startsWith(prefix)).map(n => n.slice(0, -5)).slice(0, 60);
    const out = []; for (const k of keys) { const d = await get(k); if (d) out.push({ id: k.slice(prefix.length), data: d }); }
    return out;
  }

  // the reader's answer as JSON, the way the page asks for it
  async function ask(prompt, tier) {
    const r = await askClaude([{ type: 'text', text: String(prompt).slice(0, 180000) }], tier !== 'quick', { max_tokens: 8000 });
    if (!r || r.status !== 200) throw new Error('The reader answered ' + (r && r.status));
    const m = JSON.parse(r.text), text = (m.content || []).map(x => x.text || '').join('');
    const a = text.indexOf('{'), b = text.lastIndexOf('}'); if (a < 0 || b <= a) throw new Error('The reader gave no answer.');
    return JSON.parse(text.slice(a, b + 1));
  }

  async function flushAll() {
    const keys = [...cache.entries()].filter(([, c]) => c.dirty).map(([k]) => k);
    const r = await Promise.all(keys.map(k => flush(k).then(() => true, () => false)));
    return r.every(Boolean);
  }

  async function handle(path, body, name, req, res, h) {
    if (!isDirector(name)) { h.err(req, res, 403, 'Book TREE is the director\'s own desk.'); return; }
    body = body || {};
    if (path === 'boot') { h.json(req, res, 200, { ok: true, name }); return; }
    if (path === 'ask') {
      if (typeof body.prompt !== 'string' || !body.prompt.trim()) { h.err(req, res, 400, 'There was nothing to ask.'); return; }
      try { h.json(req, res, 200, { value: await ask(body.prompt, body.tier) }); } catch (e) { log('Book TREE writing help', e.message); h.err(req, res, 502, 'Writing help could not answer just now. Try again.'); }
      return;
    }
    if (path === 'list') {
      const p = String(body.prefix || ''); if (!/^[a-z]{1,20}_$/.test(p)) { h.err(req, res, 400, 'That name is not valid.'); return; }
      try { h.json(req, res, 200, { docs: await list(p) }); } catch (e) { h.err(req, res, 502, 'The records could not be read just now.'); }
      return;
    }
    const k = String(body.k || ''); if (!KEY_RE.test(k)) { h.err(req, res, 400, 'That name is not valid.'); return; }
    if (path === 'get') {
      try { const d = await get(k); h.json(req, res, 200, d == null ? { exists: false } : { exists: true, data: d }); }
      catch (e) { log('Book TREE could not read', k, e.message); h.err(req, res, 502, 'The records could not be read just now.'); }
      return;
    }
    if (path === 'set') {
      const d = body.data; if (!d || typeof d !== 'object' || Array.isArray(d)) { h.err(req, res, 400, 'There was nothing to save.'); return; }
      if (JSON.stringify(d).length > MAX_DOC) { h.err(req, res, 413, 'That is too large to keep as one piece.'); return; }
      set(k, d); h.json(req, res, 200, { ok: true }); return;
    }
    if (path === 'del') { del(k); h.json(req, res, 200, { ok: true }); return; }
    h.err(req, res, 404, 'Book TREE does not know that.');
  }

  return { handle, flushAll, get, set, del, list, ask, _cache: cache };
};

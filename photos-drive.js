'use strict';
// Photos kept in the school's Google Drive.
// The TREE mailbox's Apps Script, the one that already reads Kaymbu emails, also answers as a small web app that keeps
// photos in a TREE photos folder in that account's Drive and hands them back. No other service is involved.
// Each photo kept there leaves a small marker in the records, photos/<id>~<drive id>~<size>.ref, so TREE knows where it
// is without asking Drive. Photos already in the records are moved to Drive a few at a time, and a photo is only taken
// out of the records once Drive has it. If Drive cannot be reached, a new photo is kept in the records as before.
const https = require('https');
const http = require('http');

module.exports = function (o) {
  const { store, log, gh, repo, readPhoto, cacheFile } = o;
  const URL_ = () => String(process.env.DRIVE_PHOTOS_URL || '').trim();
  const KEY = () => String(process.env.KAYMBU_INBOX_KEY || '').trim();
  const on = () => !!(URL_() && KEY());
  const REF = /^photos\/([a-z0-9][a-z0-9._-]{0,150})~([A-Za-z0-9_-]{10,})~(\d+)\.ref$/i;

  // Apps Script answers a POST with a redirect to the reply, which is then read with a GET
  function call(body, timeout = 90000) {
    return new Promise((resolve, reject) => {
      const go = (url, method, data, hops) => {
        const u = new URL(url);
        const req = (u.protocol === 'http:' ? http : https).request({ method, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, res => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) { res.resume(); go(new URL(res.headers.location, url).toString(), res.statusCode === 307 || res.statusCode === 308 ? method : 'GET', res.statusCode === 307 || res.statusCode === 308 ? data : null, hops + 1); return; }
          const chunks = []; res.on('data', c => chunks.push(c));
          res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch (e) {}
            if (!j) { const said = t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
              reject(new Error('Drive answered ' + res.statusCode + ' from ' + u.hostname + ' without a reply TREE can read. It said ' + said)); return; }
            if (j.error) { reject(new Error('Drive said ' + j.error)); return; }
            resolve(j); });
          res.on('error', reject);
        });
        req.setTimeout(timeout, () => req.destroy(new Error('Drive did not answer in time')));
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
      };
      go(URL_(), 'POST', JSON.stringify(Object.assign({ key: KEY() }, body)), 0);
    });
  }

  function seen(path) {
    const m = path.match(REF); if (!m) return false;
    const cur = store.originals.get(m[1]);
    // a copy still in the records from a move that did not finish is cleared on the next move
    const leftover = cur && cur.sha ? { path: cur.path, sha: cur.sha } : (cur && cur.leftover);
    store.originals.set(m[1], Object.assign({ drive: m[2], size: Number(m[3]) || 0, ref: path }, leftover ? { leftover } : {}));
    return true;
  }

  // takes the records copy of a photo Drive already holds, trying again when the records are busy
  async function drop(id, path, sha) {
    for (let k = 0; k < 4; k++) {
      if (k) await new Promise(ok => setTimeout(ok, 2000 * k));
      const d = await gh('DELETE', `/repos/${repo}/contents/${path}`, { message: `Photo ${id} moved to Google Drive`, sha, branch: store.branch });
      if (d.status === 200 || d.status === 404) return true;
      if (d.status !== 409 && d.status < 500) break;
    }
    return false;
  }

  async function mark(id, driveId, size) {
    const path = `photos/${id}~${driveId}~${size}.ref`;
    for (let k = 0; k < 4; k++) {
      if (k) await new Promise(ok => setTimeout(ok, 1500 * k));
      const r = await gh('PUT', `/repos/${repo}/contents/${path}`, { message: `Photo ${id} kept in Google Drive`, content: Buffer.from(driveId).toString('base64'), branch: store.branch });
      if (r.status === 201 || r.status === 200) return path;
      if (r.status === 422 && /already exists|sha/i.test((r.json && r.json.message) || '')) return path;
      if (r.status !== 409 && r.status !== 422 && r.status < 500) break;
    }
    throw new Error('the records would not keep the marker for ' + id);
  }

  // keeps a new photo in Drive. Returns false when Drive is not set up or could not take it, so the caller keeps it in the records.
  async function keep(id, buf, type) {
    if (!on()) return false;
    try {
      const j = await call({ op: 'put', name: id, type: type || 'image/jpeg', data: buf.toString('base64') });
      if (!j.id) throw new Error('no file id came back');
      const ref = await mark(id, j.id, buf.length);
      store.originals.set(id, { drive: j.id, size: buf.length, ref }); cacheFile(id, buf);
      return true;
    } catch (e) { log('Photo could not be kept in Google Drive, kept in the records instead', id.slice(0, 60), e.message); return false; }
  }

  // At most 4 photo reads go to Drive at once. A burst of hundreds made each one take up to 100 seconds (issue 34).
  // The rest wait their turn in order. A read that fails frees its place too.
  // A photo someone is waiting to see goes ahead of a photo asked for by work TREE does by itself, a reading or the
  // readable copies. That work holds at most 2 of the 4 places, so a person's photo never waits behind a row of it
  // (November 21, 2026).
  // During school hours, Monday to Friday from 7 am to 4 pm in Santa Rosa, that work holds 2 places. Outside them it may
  // hold all 4, so a large print or export in the evening is not slowed, and a person's photo still goes ahead of every
  // one of them that has not started (December 23, 2026).
  const schoolHours = typeof o.schoolHours === 'function' ? o.schoolHours : () => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date());
    const day = (p.find(x => x.type === 'weekday') || {}).value, hour = Number((p.find(x => x.type === 'hour') || {}).value) % 24;
    return !['Sat', 'Sun'].includes(day) && hour >= 7 && hour < 16;
  };
  const READS = 4, lowReads = () => (schoolHours() ? 2 : READS); let reading = 0, readingLow = 0; const waiting = [], waitingLow = [];
  function nextRead() {
    if (reading >= READS) return false;
    if (waiting.length) { reading++; waiting.shift()(); return true; }
    if (waitingLow.length && readingLow < lowReads()) { reading++; readingLow++; waitingLow.shift()(); return true; }
    return false;
  }
  // times, when given, is told how long the read waited for its turn and how long Drive took, for the program watch.
  // ticket, when given, lets a read still waiting among the background ones be moved ahead (see read below).
  async function oneRead(body, low, times, ticket) {
    const t0 = Date.now();
    await new Promise(ok => { if (ticket) { ticket.ok = ok; ticket.low = !!low; } (low ? waitingLow : waiting).push(ok); while (nextRead()); });
    if (ticket) { ticket.ok = null; low = ticket.low; }
    const t1 = Date.now(); if (times) times.wait = (times.wait || 0) + (t1 - t0);
    try { return await call(body); }
    finally { if (times) times.drive = (times.drive || 0) + (Date.now() - t1); reading--; if (low) readingLow--; while (nextRead()); }
  }
  // a background read still waiting its turn goes to the people's line when a person asks for the same photo
  function moveAhead(ticket) {
    if (!ticket || !ticket.low || !ticket.ok) return;
    const i = waitingLow.indexOf(ticket.ok); if (i < 0) return;
    waitingLow.splice(i, 1); ticket.low = false; waiting.push(ticket.ok); while (nextRead());
  }

  // Google now and then answers a photo request as if it had no body, so a read that fails that way is tried twice more
  async function readOnce(o, low, times, ticket) {
    let last;
    for (let k = 0; k < 3; k++) {
      if (k) await new Promise(ok => setTimeout(ok, 1200 * k));
      try {
        const j = await oneRead({ op: 'get', id: o.drive }, low, times, ticket);
        if (!j.data) throw new Error('Drive sent no photo');
        return Buffer.from(j.data, 'base64');
      } catch (e) { last = e; if (/^Drive said /.test(e.message)) break; }
    }
    throw last;
  }

  // Several screens often ask for the same photo in the same moment. Each used to go to Drive by itself and hold one of
  // the 4 places. Now the first goes, and the others receive its answer (December 23, 2026). Nothing is fetched ahead of
  // being asked for, and nothing is kept here once the answer is given: a later ask reads again unless the server's own
  // short memory of recent photos still has it. A failed read is shared the same way, and the next ask tries afresh.
  const inFlight = new Map(); const shared = { n: 0 };
  async function read(o, opts) {
    const low = !!(opts && opts.low), key = String(o.drive), t0 = Date.now();
    const going = inFlight.get(key);
    if (going) {
      shared.n++; if (!low) moveAhead(going.ticket);
      try { return await going.work; }
      finally { if (opts) { opts.shared = true; opts.wait = (opts.wait || 0) + (Date.now() - t0); } }
    }
    const ticket = {}, times = opts || {};
    const work = readOnce(o, low, times, ticket).finally(() => { if (inFlight.get(key) && inFlight.get(key).work === work) inFlight.delete(key); });
    inFlight.set(key, { work, ticket });
    return work;
  }
  // how many asks were answered by another ask's read since this was last called, for the program watch
  function sharedCount() { const n = shared.n; shared.n = 0; return n; }

  // photos still in the records move to Drive, one at a time, and leave the records once Drive has them
  let moving = false;
  async function moveAll() {
    if (!on() || moving || !store.ready) return; moving = true;
    let n = 0, failed = 0;
    try {
      let cleared = 0;
      for (const [id, o] of [...store.originals.entries()].filter(([, o]) => o.drive && o.leftover)) {
        if (await drop(id, o.leftover.path, o.leftover.sha)) { delete o.leftover; cleared++; }
      }
      if (cleared) log(`${cleared} photos already in Google Drive were cleared from the records`);
      const left = [...store.originals.entries()].filter(([, o]) => o.sha && !o.drive);
      if (left.length) log(`Moving ${left.length} photos from the records to Google Drive`);
      for (const [id, o] of left) {
        try {
          const b = await readPhoto(o.sha); if (b.status !== 200) throw new Error('the records answered ' + b.status);
          const ext = id.split('.').pop().toLowerCase();
          const type = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }[ext] || 'application/octet-stream';
          const j = await call({ op: 'put', name: id, type, data: b.buf.toString('base64') });
          if (!j.id) throw new Error('no file id came back');
          const ref = await mark(id, j.id, b.buf.length);
          store.originals.set(id, { drive: j.id, size: b.buf.length, ref });
          // only now that Drive holds it and the marker is saved does the photo leave the records
          if (!(await drop(id, o.path, o.sha))) { store.originals.get(id).leftover = { path: o.path, sha: o.sha }; log('A moved photo also stays in the records until the next move', id.slice(0, 60)); }
          n++;
        } catch (e) { failed++; log('A photo could not move to Google Drive yet', id.slice(0, 60), e.message); if (failed > 5) break; }
      }
      if (n || failed) log(`${n} photos moved to Google Drive${failed ? `, ${failed} wait for the next try` : ''}`);
    } finally { moving = false; }
    if (failed) setTimeout(moveAll, 30 * 60e3).unref();
  }

  async function ping() { if (!on()) return 'Google Drive photos are not set up'; try { const j = await call({ op: 'ping' }, 30000); return 'Google Drive photos answer, folder ' + (j.folder || ''); } catch (e) { return 'Google Drive photos did not answer. ' + e.message; } }

  // any other request to the same mailbox script, such as the weekly readable copies
  const ask = (body, timeout) => call(body, timeout);

  return { on, seen, keep, read, moveAll, ping, ask, sharedCount };
};

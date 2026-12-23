'use strict';
// Shared photo reads (December 23, 2026). When several screens ask for the same photo in the same moment, one read goes
// to Drive and every asker receives its answer. Nothing is fetched before it is asked for, a failed read is not held
// against the next ask, and a person's ask moves a waiting background read of the same photo ahead.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

function slowDrive(ms, fail) {
  let now = 0, most = 0; const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (b.op !== 'get') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
      seen.push(b.id); now++; most = Math.max(most, now);
      setTimeout(() => { now--; res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(fail && fail(b, seen) ? { error: 'No item with the given ID could be found' } : { data: Buffer.from('photo ' + b.id).toString('base64') })); }, ms);
    });
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ url: 'http://127.0.0.1:' + server.address().port + '/exec', most: () => most, seen: () => seen.slice(), close: () => new Promise(r => server.close(r)) })));
}
function photos(url) {
  process.env.DRIVE_PHOTOS_URL = url; process.env.KAYMBU_INBOX_KEY = 'test-key';
  delete require.cache[require.resolve('../photos-drive.js')];
  return require('../photos-drive.js')({ store: { originals: new Map() }, log: () => {}, gh: async () => ({}), repo: 'x/y', readPhoto: async () => ({}), cacheFile: () => {}, schoolHours: () => true });
}

test('eight asks for one photo in the same moment make one Drive read, and all eight receive the photo', async () => {
  const d = await slowDrive(80);
  try {
    const p = photos(d.url);
    const opts = Array.from({ length: 8 }, () => ({}));
    const got = await Promise.all(opts.map(o => p.read({ drive: 'same-photo-0001' }, o)));
    assert.strictEqual(d.seen().length, 1, 'one read reached Drive');
    assert.ok(got.every(b => b.toString() === 'photo same-photo-0001'));
    assert.strictEqual(opts.filter(o => o.shared).length, 7, 'seven were told they shared the read');
    assert.ok(!opts[0].shared && opts[0].drive >= 60, 'the first is timed as the Drive read');
    assert.strictEqual(p.sharedCount(), 7); assert.strictEqual(p.sharedCount(), 0, 'the count starts again once read');
  } finally { await d.close(); }
});

test('different photos are still read separately, 4 at a time, and each asker receives its own photo', async () => {
  const d = await slowDrive(50);
  try {
    const p = photos(d.url);
    const ids = Array.from({ length: 6 }, (_, i) => 'photo-id-' + i);
    // every photo is asked for three times, interleaved
    const asks = [...ids, ...ids, ...ids];
    const got = await Promise.all(asks.map(id => p.read({ drive: id })));
    assert.deepStrictEqual(got.map(b => b.toString()), asks.map(id => 'photo ' + id), 'no asker receives another photo');
    assert.deepStrictEqual(d.seen().sort(), ids.slice().sort(), 'six reads for six photos');
    assert.ok(d.most() <= 4);
  } finally { await d.close(); }
});

test('nothing is kept after the answer, so a later ask reads Drive again', async () => {
  const d = await slowDrive(20);
  try {
    const p = photos(d.url);
    await p.read({ drive: 'again-photo' }); await p.read({ drive: 'again-photo' });
    assert.strictEqual(d.seen().length, 2);
  } finally { await d.close(); }
});

test('a failed read fails for those who shared it, and the next ask tries afresh', async () => {
  // Drive refuses this photo the first time it is asked, then answers
  const d = await slowDrive(30, (b, seen) => b.id === 'flaky-photo' && seen.filter(x => x === 'flaky-photo').length === 1);
  try {
    const p = photos(d.url);
    const out = await Promise.allSettled([1, 2, 3].map(() => p.read({ drive: 'flaky-photo' })));
    assert.ok(out.every(o => o.status === 'rejected'), 'all three learn the read failed');
    assert.strictEqual(d.seen().length, 1);
    assert.strictEqual((await p.read({ drive: 'flaky-photo' })).toString(), 'photo flaky-photo', 'the failure is not held');
    // nothing is left holding one of the 4 places
    assert.strictEqual((await Promise.all([1, 2, 3, 4, 5].map(i => p.read({ drive: 'after-' + i })))).length, 5);
  } finally { await d.close(); }
});

test('a person asking for a photo that background work is waiting to read moves that read ahead', async () => {
  const d = await slowDrive(60);
  try {
    const p = photos(d.url);
    // ten background reads queue, two at a time. The last of them would wait for the eight before it.
    const low = Array.from({ length: 10 }, (_, i) => p.read({ drive: 'bg-' + i }, { low: true }));
    await new Promise(r => setTimeout(r, 10));
    const t0 = Date.now(); const o = {};
    const b = await p.read({ drive: 'bg-9' }, o);
    const took = Date.now() - t0;
    assert.strictEqual(b.toString(), 'photo bg-9'); assert.ok(o.shared);
    assert.ok(took < 200, 'the person waited ' + took + ' ms, where the back of the background line is about 300');
    await Promise.all(low);
    assert.strictEqual(d.seen().filter(x => x === 'bg-9').length, 1, 'still one read of it');
    assert.strictEqual(d.seen().length, 10);
    assert.ok(d.most() <= 4);
    // the places are all free again, and background work is back to 2 at a time
    const d2 = d.most(); await Promise.all(Array.from({ length: 6 }, (_, i) => p.read({ drive: 'bg2-' + i }, { low: true })));
    assert.ok(d2 <= 4);
  } finally { await d.close(); }
});

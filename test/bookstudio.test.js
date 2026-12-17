'use strict';
// Book TREE keeps the director's books as small files under bookstudio/ in the records, read and written one at a time.
// Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const make = require('../bookstudio.js');

function fakeGitHub() {
  const files = new Map(); let n = 0; const calls = [];
  const gh = async (method, path, body) => {
    calls.push(method + ' ' + path.split('?')[0]);
    const m = path.split('?')[0].match(/\/contents\/(.+)$/);
    if (method === 'GET' && m && !m[1].includes('/')) { const list = [...files.keys()].filter(p => p.startsWith(m[1] + '/')).map(p => ({ name: p.slice(m[1].length + 1) })); return list.length ? { status: 200, json: list } : { status: 404, json: {} }; }
    if (method === 'GET' && m) { const f = files.get(m[1]); return f ? { status: 200, json: { content: f.content, sha: f.sha } } : { status: 404, json: {} }; }
    if (method === 'PUT' && m) { const f = files.get(m[1]); if (f && body.sha !== f.sha) return { status: 409, json: {} }; if (!f && body.sha) return { status: 422, json: {} }; const sha = 's' + (++n); files.set(m[1], { content: body.content, sha }); return { status: f ? 200 : 201, json: { content: { sha } } }; }
    if (method === 'DELETE' && m) { const f = files.get(m[1]); if (!f) return { status: 404, json: {} }; if (body.sha !== f.sha) return { status: 409, json: {} }; files.delete(m[1]); return { status: 200, json: {} }; }
    return { status: 500, json: {} };
  };
  const read = p => { const f = files.get(p); return f ? JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')) : null; };
  const put = (p, d) => files.set(p, { content: Buffer.from(JSON.stringify(d)).toString('base64'), sha: 's' + (++n) });
  return { gh, files, read, put, calls };
}
function desk(o = {}) {
  const g = fakeGitHub(); let t = 1000;
  const b = make(Object.assign({ gh: g.gh, repo: () => 'someone/records', branch: () => 'main', log: () => {}, wait: 0, now: () => t,
    readOriginal: async id => { if (id === 'abc-thumb.jpg') return Buffer.from('picture'); throw new Error('It is not in the records.'); },
    askClaude: async () => ({ status: 200, text: JSON.stringify({ content: [{ text: 'Here it is. {"text": "A fixed line."}' }] }) }),
    isDirector: n => n === 'Wren' }, o));
  const call = async (path, body, name) => { let out = null; await b.handle(path, body, name || 'Wren', {}, {}, { json: (q, r, st, j) => { out = { st, j }; }, err: (q, r, st, m) => { out = { st, error: m }; } }); return out; };
  return { g, b, call, tick: ms => { t += ms; } };
}

test('only the director opens Book TREE', async () => {
  const d = desk();
  assert.strictEqual((await d.call('get', { k: 'index' }, 'Robin')).st, 403);
  assert.strictEqual((await d.call('boot', {})).st, 200);
});

test('a piece that was never written reads as not there, and a written one reads back and reaches the records', async () => {
  const d = desk();
  assert.deepStrictEqual((await d.call('get', { k: 'index' })).j, { exists: false });
  assert.strictEqual((await d.call('set', { k: 'index', data: { books: [{ id: 'b1', title: 'A first book' }] } })).st, 200);
  assert.strictEqual((await d.call('get', { k: 'index' })).j.data.books[0].title, 'A first book');
  assert.ok(await d.b.flushAll());
  assert.strictEqual(d.g.read('bookstudio/index.json').books[0].id, 'b1');
});

test('writing again saves over the same file, and the newest words win', async () => {
  const d = desk();
  await d.call('set', { k: 'sec_b1_s1', data: { text: 'one' } }); await d.b.flushAll();
  await d.call('set', { k: 'sec_b1_s1', data: { text: 'two' } }); await d.call('set', { k: 'sec_b1_s1', data: { text: 'three' } }); await d.b.flushAll();
  assert.strictEqual(d.g.read('bookstudio/sec_b1_s1.json').text, 'three');
  assert.strictEqual(d.g.files.size, 1);
});

test('a file changed in the records underneath is saved over after its mark is read again', async () => {
  const d = desk();
  await d.call('set', { k: 'notes_b1', data: { notes: [1] } }); await d.b.flushAll();
  d.g.put('bookstudio/notes_b1.json', { notes: [1, 2] });
  await d.call('set', { k: 'notes_b1', data: { notes: [1, 2, 3] } }); assert.ok(await d.b.flushAll());
  assert.deepStrictEqual(d.g.read('bookstudio/notes_b1.json').notes, [1, 2, 3]);
});

test('a change made in the records is read once the short memory has passed', async () => {
  const d = desk();
  d.g.put('bookstudio/book_b1.json', { title: 'Before' });
  assert.strictEqual((await d.call('get', { k: 'book_b1' })).j.data.title, 'Before');
  d.g.put('bookstudio/book_b1.json', { title: 'After' });
  assert.strictEqual((await d.call('get', { k: 'book_b1' })).j.data.title, 'Before');
  d.tick(31000);
  assert.strictEqual((await d.call('get', { k: 'book_b1' })).j.data.title, 'After');
});

test('removing a piece removes its file', async () => {
  const d = desk();
  await d.call('set', { k: 'sec_b1_s2', data: { text: 'x' } }); await d.b.flushAll();
  await d.call('del', { k: 'sec_b1_s2' }); assert.ok(await d.b.flushAll());
  assert.strictEqual(d.g.files.size, 0);
  assert.deepStrictEqual((await d.call('get', { k: 'sec_b1_s2' })).j, { exists: false });
});

test('a photo kept with Book TREE is its own file, and any other name is one of TREE\'s kept photos', async () => {
  const d = desk();
  d.g.put('bookstudio/photo_mine.json', { data: 'data:image/jpeg;base64,AAAA', w: 400, h: 400 });
  assert.strictEqual((await d.call('get', { k: 'photo_mine' })).j.data.w, 400);
  const p = (await d.call('get', { k: 'photo_abc-thumb' })).j;
  assert.ok(p.exists && p.data.tree && p.data.data.startsWith('data:image/jpeg;base64,'));
  assert.deepStrictEqual((await d.call('get', { k: 'photo_nowhere' })).j, { exists: false });
  assert.ok(!d.g.calls.some(c => c.startsWith('PUT')), 'reading a TREE photo copies nothing');
});

test('the starting notes are read as a set by the way their names begin', async () => {
  const d = desk();
  d.g.put('bookstudio/starters_voice.json', { voice: 'Plain and warm.' }); d.g.put('bookstudio/index.json', { books: [] });
  const r = (await d.call('list', { prefix: 'starters_' })).j.docs;
  assert.deepStrictEqual(r, [{ id: 'voice', data: { voice: 'Plain and warm.' } }]);
  assert.strictEqual((await d.call('list', { prefix: '../x' })).st, 400);
});

test('names that could reach outside the folder, and pieces that are too large or empty, are refused', async () => {
  const d = desk();
  assert.strictEqual((await d.call('get', { k: '../settings/accounts' })).st, 400);
  assert.strictEqual((await d.call('set', { k: 'a/b', data: { x: 1 } })).st, 400);
  assert.strictEqual((await d.call('set', { k: 'big', data: { x: 'y'.repeat(950 * 1024) } })).st, 413);
  assert.strictEqual((await d.call('set', { k: 'none', data: null })).st, 400);
});

test('writing help returns the reader\'s answer as it was asked for, and a failed read says so plainly', async () => {
  const d = desk();
  assert.deepStrictEqual((await d.call('ask', { prompt: 'Proofread this.', tier: 'quick' })).j, { value: { text: 'A fixed line.' } });
  const e = desk({ askClaude: async () => ({ status: 529, text: '' }) });
  assert.strictEqual((await e.call('ask', { prompt: 'Proofread this.' })).st, 502);
  assert.strictEqual((await d.call('ask', { prompt: '  ' })).st, 400);
});

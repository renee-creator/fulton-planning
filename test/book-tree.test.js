'use strict';
// Book TREE, the director's own writing desk on book.html, and the photo buttons on an Idea bank card.
// Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');
const wait = ms => new Promise(r => setTimeout(r, ms));

const more = put => {
  put('bookstudio/index.json', { books: [{ id: 'b1', title: 'A Book of Small Things', type: 'photo', updatedAt: 1, words: 3 }] });
  put('bookstudio/book_b1.json', { id: 'b1', title: 'A Book of Small Things', subtitle: '', type: 'photo', argument: '', reader: '', promise: '', format: '', rules: 'school', facts: [], ledger: { arranged: [], brought: [], edits: [] }, createdAt: 1, updatedAt: 1,
    sections: [{ id: 's1', title: 'Opening', purpose: 'A welcome.', questions: ['Why this book?'] }] });
  put('bookstudio/sec_b1_s1.json', { text: 'Three small words.', answers: [] });
  put('bookstudio/notes_b1.json', { notes: [{ id: 'n1', text: 'A first note.', by: 'me', kind: 'dump', at: 1, from: '' }] });
};
const open = async (fx, br, name, passcode) => {
  const j = await fx.login(name, passcode);
  const ctx = await br.newContext({ viewport: { width: 1280, height: 800 } }); const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  await p.addInitScript(([t, n]) => { localStorage.setItem('fp-token', t); localStorage.setItem('fp-name', n); }, [j.token, j.name]);
  await p.goto(`http://localhost:${fx.web}/book.html?server=${fx.api}`); await wait(2500);
  return { p, errors, token: j.token, close: () => ctx.close() };
};

test('Book TREE', async t => {
  const br = await browser(); if (!br) { t.skip('Playwright is not installed here'); return; }
  const fx = await start({ more }); await fx.ready(); const b = await br.launch();
  t.after(async () => { await b.close(); await fx.stop(); });

  await t.test('the director opens her shelf, and her books are read from TREE\'s records', async () => {
    const s = await open(fx, b, 'Dee', 'director-pass-1');
    const text = await s.p.evaluate(() => document.body.innerText);
    assert.match(text, /Book TREE/); assert.match(text, /A Book of Small Things/);
    assert.doesNotMatch(text, /on this device only/, 'it is kept in the records');
    assert.deepStrictEqual(s.errors, []);
    await s.close();
  });

  await t.test('what she writes is kept in the records, under bookstudio', async () => {
    const s = await open(fx, b, 'Dee', 'director-pass-1');
    assert.strictEqual((await fx.as(s.token, '/api/booktree/set', { k: 'sec_b1_s1', data: { text: 'Four small words now.', answers: [] } })).status, 200);
    assert.strictEqual((await fx.as(s.token, '/api/booktree/get', { k: 'sec_b1_s1' })).body.data.text, 'Four small words now.');
    let kept = ''; for (let i = 0; i < 40 && !/Four small/.test(kept); i++) { await wait(250); try { kept = fs.readFileSync(path.join(fx.dir, 'bookstudio/sec_b1_s1.json'), 'utf8'); } catch (e) {} }
    assert.match(kept, /Four small words now/);
    await s.close();
  });

  await t.test('an educator does not reach it, on the page or through the server', async () => {
    const s = await open(fx, b, 'Ann', '1357');
    assert.match(await s.p.evaluate(() => document.body.innerText), /the director's own desk/);
    assert.strictEqual((await fx.as(s.token, '/api/booktree/get', { k: 'index' })).status, 403);
    await s.close();
  });

  await t.test('none of it is sent to TREE\'s own pages', async () => {
    const j = await fx.login('Dee', 'director-pass-1');
    const all = JSON.stringify((await fx.as(j.token, '/api/data', {})).body);
    assert.doesNotMatch(all, /A Book of Small Things|Three small words/);
  });
  await t.test('on an Idea bank card, Add a photo opens the finder for the director', async () => {
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
    await s.p.evaluate(() => goView('ideabank')); await s.p.waitForFunction(() => typeof ib !== 'undefined' && ib && ib.cards && ib.cards.length, null, { timeout: 15000 });
    await s.p.evaluate(() => { const c = ib.cards.find(x => ((ib.photos || {})[x.id] || []).length < 4); ibOpen(c.id, 'edu'); renderMain(); }); await wait(400);
    assert.ok(await s.p.evaluate(() => !!document.querySelector('[data-ibphpick]')), 'the card offers Add a photo');
    await s.p.click('[data-ibphpick]'); await wait(400);
    assert.ok(await s.p.evaluate(() => !!document.querySelector('#ib-phq')), 'the finder opens');
    await s.p.fill('#ib-phq', 'clay'); await s.p.click('[data-ibphfind]'); await wait(400);
    assert.match(await s.p.evaluate(() => document.querySelector('.ibphwrap').innerText), /No observation with a photo has that word|Tap a photo to add it/);
    await s.close();
  });
  await t.test('TREE shows Book TREE to the director only, and it opens the desk', async () => {
    const e = await signedIn(fx, b, 'Ann', '1357', 1280);
    assert.strictEqual(await e.p.evaluate(() => document.querySelector('#tbooktree').hidden), true); await e.close();
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
    assert.strictEqual(await s.p.evaluate(() => document.querySelector('#tbooktree').hidden), false);
    await s.p.click('#tbooktree'); await s.p.waitForURL(/book\.html/, { timeout: 10000 }); await wait(2500);
    assert.match(await s.p.evaluate(() => document.body.innerText), /A Book of Small Things/);
    await s.close();
  });
});

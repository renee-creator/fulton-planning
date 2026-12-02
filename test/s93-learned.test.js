'use strict';
// December 2, 2026. What TREE has learned. The director's choices become lessons, kept for her alone, given to each
// reading, and hers to change or remove in Settings. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');

test('What TREE has learned', async t => {
  const fx = await start({ more: put => {
    put('notices/n-water-1.json', { id: 'n-water-1', at: Date.now() - 5e6, classroom: 'West', by: 'Ann', noticed: 'Lark poured water down the long gutter.', wonder: '', photo: { id: 'p1', w: 800, h: 600 } });
    put('notices/n-water-2.json', { id: 'n-water-2', at: Date.now() - 6e6, classroom: 'West', by: 'Ann', noticed: 'A sign about the water table rules.', wonder: '', photo: { id: 'p2', w: 800, h: 600 } });
  } });
  t.after(() => fx.stop());
  const dee = (await fx.login('Dee', 'director-pass-1')).token, ann = (await fx.login('Ann', '1357')).token;
  const ib = (tok, p, b) => fx.as(tok, '/api/staff/ideabank/' + p, b || {});
  const learned = () => { try { return JSON.parse(fs.readFileSync(path.join(fx.dir, 'settings/learned.json'), 'utf8')); } catch (e) { return null; } };
  const until = async fn => { for (let i = 0; i < 60; i++) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 250)); } return null; };
  let boot; for (let i = 0; i < 40; i++) { boot = (await fx.as(dee, '/api/staff/ideabank', {})).body; if (boot && boot.cards && boot.cards.length) break; await new Promise(r => setTimeout(r, 300)); }
  let card = null; for (const c of boot.cards) { const r = await ib(dee, 'photo', { do: 'add', card: c.id, obs: 'n-water-2' }); if (r.status === 200) { card = c; break; } }
  assert.ok(card, 'a card with room for a photo');

  await t.test('a photo taken off with a reason, and one chosen, become lessons', async () => {
    assert.strictEqual((await ib(dee, 'photo', { do: 'remove', card: card.id, obs: 'n-water-2', why: 'Does not show the idea' })).status, 200);
    assert.strictEqual((await ib(dee, 'photo', { do: 'add', card: card.id, obs: 'n-water-1' })).status, 200);
    assert.strictEqual((await fx.as(ann, '/api/learned/sync', {})).status, 403, 'only the director');
    const r = await fx.as(dee, '/api/learned/sync', {}); assert.strictEqual(r.status, 200); assert.ok(r.body.added >= 2);
    const d = await until(() => { const x = learned(); return x && x.lines && x.lines.cards.length >= 2 ? x : null; });
    const texts = d.lines.cards.map(x => x.text).join('\n');
    assert.match(texts, new RegExp('A photo was taken off the card "' + card.title + '"\\. The reason was does not show the idea\\. The photo came with the words "A sign about the water table rules\\."'));
    assert.match(texts, new RegExp('The director chose a photo for the card "' + card.title + '"\\. The photo came with the words "Lark poured water'));
    assert.strictEqual((await fx.as(dee, '/api/learned/sync', {})).body.added, 0, 'nothing is written twice');
  });

  await t.test('a corrected work sample name becomes a lesson that any educator reads with', async () => {
    assert.strictEqual((await fx.as(ann, '/api/learned/add', { place: 'cards', key: 'x', text: 'x' })).status, 400);
    assert.strictEqual((await fx.as(ann, '/api/learned/add', { place: 'samples', key: 'Lrk?|Lark', text: 'A name read on the page as "Lrk?" was Lark.' })).body.ok, true);
    assert.match((await fx.as(ann, '/api/learned/for', { place: 'samples' })).body.text, /- A name read on the page as "Lrk\?" was Lark\./);
    assert.strictEqual((await fx.as(ann, '/api/learned/for', { place: 'cards' })).body.text, '');
  });

  await t.test('the director reads, changes and removes lessons in Settings, and a removed one stays gone', async () => {
    const chromium = await browser(); if (!chromium) return;
    const b = await chromium.launch(); t.after(() => b.close());
    const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1200); const p = s.p;
    await p.evaluate(() => goView('settings')); await p.waitForSelector('#lr-card', { timeout: 15000 });
    await p.waitForFunction(() => document.querySelectorAll('#lr-card [data-lredit]').length >= 3, null, { timeout: 15000 });
    assert.match(await p.textContent('#lr-card'), /What TREE has learned/);
    await p.evaluate(() => document.querySelectorAll('#lr-card details').forEach(d => { d.open = true; }));
    await p.fill('#lr-new-food', 'Feeding the goats is never food education.'); await p.click('[data-lradd="food"]');
    await until(() => { const x = learned(); return x && x.lines.food.length === 1; });
    assert.strictEqual(learned().lines.food[0].text, 'Feeding the goats is never food education.');
    const off = learned().lines.cards.find(x => /taken off/.test(x.text));
    await p.evaluate(id => document.querySelector('[data-lrrm="cards|' + id + '"]').click(), off.id);
    await until(() => { const x = learned(); return x && !x.lines.cards.some(z => z.id === off.id) && x.gone.includes(off.key); });
    assert.ok(learned().gone.includes(off.key));
    assert.strictEqual((await fx.as(dee, '/api/learned/sync', {})).body.added, 0, 'the removed lesson is not written again');
    // an educator's page never receives the lessons
    const e = await signedIn(fx, b, 'Ann', '1357', 1200);
    assert.strictEqual(await e.p.evaluate(() => learnedRec), null);
    assert.deepStrictEqual(s.errors, []); await e.close(); await s.close();
  });
});

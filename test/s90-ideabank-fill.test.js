'use strict';
// December 2, 2026. The nightly fill of photos on the Idea bank cards. Matches are found with no reading, each match is
// looked at once before it goes on a card, and a photo the director took off is never put back. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const make = require('../ideabank-fill.js');

const card = (id, title, group, o) => Object.assign({ id, title, group: group || 'Elements and mixing', summary: 'About ' + title }, o);
const obs = (id, o) => Object.assign({ id, at: 1764000000000 + Number(id.replace(/\D/g, '')) * 1000, noticed: '', photo: { id: 'p-' + id } }, o);

test('a photo matches a card by its area, its place or its words, with no reading', () => {
  const m = make.matchScore;
  assert.strictEqual(m(card('b', 'Block area', 'Indoor spaces'), obs('n1', { space: true, areas: ['Block area'] })), 4);
  assert.strictEqual(m(card('p', 'The piazza, our culinary atelier', 'Shared spaces'), obs('n2', { invitation: true, place: ['Piazza'] })), 4);
  assert.strictEqual(m(card('d', 'Home and dramatic play area', 'Indoor spaces'), obs('n3', { areas: ['Dramatic play'] })), 3, 'tagged, and not marked as a space');
  assert.strictEqual(m(card('w', 'Water'), obs('n4', { invitation: true, noticed: 'Funnels and water set out on the low table.' })), 2);
  assert.strictEqual(m(card('w', 'Water'), obs('n5', { noticed: 'Wren poured water into the channel.' })), 1);
  assert.strictEqual(m(card('w', 'Water'), obs('n6', { noticed: 'She chose the watercolor pans.' })), 0, 'a word inside another word is no match');
  assert.strictEqual(m(card('c', 'Color mixing', 'Color and print'), obs('n7', { noticed: 'Two colors met on the page.' })), 0, 'a longer name has to appear whole');
  assert.strictEqual(m(card('c', 'Color mixing', 'Color and print'), obs('n8', { noticed: 'Color mixing with droppers.' })), 1);
  assert.strictEqual(m(card('w', 'Water'), obs('n9', { noticed: 'Water', sample: { medium: 'Watercolor' } })), 0, 'a work sample is left out');
  assert.strictEqual(m(card('w', 'Water'), { id: 'n10', noticed: 'Water' }), 0, 'no photo, no match');
});

test('the fill looks at each match once, puts the best on, and leaves alone what the director took off', async () => {
  let P = { map: { water: [{ obs: 'n1' }, { obs: 'n2' }], full: [{ obs: 'a' }, { obs: 'b' }, { obs: 'c' }, { obs: 'd' }] }, flags: [], off: [{ card: 'water', obs: 'n3' }] };
  const notices = [obs('n1', { noticed: 'water' }), obs('n2', { noticed: 'water' }), obs('n3', { noticed: 'water taken off before' }), obs('n4', { noticed: 'blurry water' }), obs('n5', { noticed: 'clear water in the channel' }), obs('n6', { invitation: true, noticed: 'water and funnels set out' }), obs('n7', { noticed: 'water again' }), obs('n8', { noticed: 'nothing to do with it' })];
  const asked = [];
  const askClaude = async content => { const img = content.find(c => c.type === 'image').source.data, id = Buffer.from(img, 'base64').toString(); asked.push(id);
    const a = id === 'p-n4' ? { fits: true, quality: 3, why: 'blurry' } : id === 'p-n7' ? { fits: false, quality: 9, why: 'a sign' } : { fits: true, quality: id === 'p-n6' ? 9 : 7, why: 'water in use' };
    return { status: 200, text: JSON.stringify({ content: [{ text: JSON.stringify(a) }] }) }; };
  const f = make({ cards: () => [card('water', 'Water'), card('full', 'Water')], photos: () => JSON.parse(JSON.stringify(P)), save: d => { P = d; }, notices: () => notices, readOriginal: async id => Buffer.from(id), askClaude, sharp: null, log: () => {} });
  const plan = f.plan(); assert.strictEqual(plan.length, 1, 'a full card is not considered'); assert.strictEqual(plan[0].room, 2);
  assert.deepStrictEqual(plan[0].cand.map(x => x.n.id), ['n6', 'n7', 'n5', 'n4'], 'the invitation first, then the newest, and never the one taken off');
  const r = await f.run({ day: '2026-12-02' });
  assert.deepStrictEqual(r, { looks: 4, added: 2 });
  assert.deepStrictEqual(P.map.water.map(x => x.obs), ['n1', 'n2', 'n6', 'n5'], 'the strongest that fit go on');
  assert.ok(P.map.water[2].auto && P.map.water[2].by === 'TREE');
  assert.strictEqual(P.looked['water|n4'].ok, false); assert.strictEqual(P.looked['water|n7'].ok, false);
  // the same night does not run twice, and another night pays for nothing it already looked at
  assert.strictEqual(await f.run({ day: '2026-12-02' }), null);
  P.map.water.pop(); P.off.push({ card: 'water', obs: 'n5' });
  const again = await f.run({ day: '2026-12-03' });
  assert.deepStrictEqual(again, { looks: 0, added: 0 }); assert.strictEqual(asked.length, 4, 'no photo is looked at twice');
  assert.deepStrictEqual(P.map.water.map(x => x.obs), ['n1', 'n2', 'n6'], 'what the director took off stays off');
});

test('the looks in one night are capped', async () => {
  let P = { map: {}, flags: [] }; let n = 0;
  const cards = Array.from({ length: 30 }, (_, i) => card('c' + i, 'Water'));
  const notices = Array.from({ length: 10 }, (_, i) => obs('n' + (i + 1), { noticed: 'water' }));
  const f = make({ cards: () => cards, photos: () => JSON.parse(JSON.stringify(P)), save: d => { P = d; }, notices: () => notices, readOriginal: async id => Buffer.from(id), sharp: null, log: () => {}, maxLooks: 12,
    askClaude: async () => { n++; return { status: 200, text: JSON.stringify({ content: [{ text: '{"fits":true,"quality":8,"why":"ok"}' }] }) }; } });
  const r = await f.run(); assert.strictEqual(r.looks, 12); assert.strictEqual(n, 12);
});

// December 6, 2026. The fill stopped the whole night after 3 answers with no JSON, and then did not try again for a
// day. A failed look now moves on to the next card, is tried again the next night, and is let go after two nights.
test('a look with no JSON moves on to the next card, and is tried again the next night', async () => {
  let P = { map: {}, flags: [] }; const asked = [], logs = [];
  const cards = [card('a', 'Water'), card('b', 'Clay')];
  const notices = [obs('n1', { noticed: 'water play' }), obs('n2', { noticed: 'clay coils' })];
  const askClaude = async content => { const id = Buffer.from(content.find(c => c.type === 'image').source.data, 'base64').toString(); asked.push(id);
    const text = id === 'p-n1' ? 'This photo shows children pouring water at the table, and' : '{"fits":true,"quality":8,"why":"clay in use"}';
    return { status: 200, text: JSON.stringify({ content: [{ text }], stop_reason: id === 'p-n1' ? 'max_tokens' : 'end_turn' }) }; };
  const f = make({ cards: () => cards, photos: () => JSON.parse(JSON.stringify(P)), save: d => { P = d; }, notices: () => notices, readOriginal: async id => Buffer.from(id), askClaude, sharp: null, log: (...a) => logs.push(a.join(' ')) });
  const r = await f.run({ day: '2026-12-06' });
  assert.deepStrictEqual(r, { looks: 1, added: 1 }, 'the clay card is still filled');
  assert.deepStrictEqual(P.map.b.map(x => x.obs), ['n2']);
  assert.strictEqual(P.looked['a|n1'].failed, 1);
  assert.ok(logs.some(l => /stopped by max_tokens, began "This photo shows/.test(l)), 'the log says why');
  assert.strictEqual(P.filledDay, '2026-12-06', 'a night where a look worked counts as done');
  await f.run({ day: '2026-12-07' });
  assert.strictEqual(P.looked['a|n1'].failed, 2, 'tried again the next night');
  await f.run({ day: '2026-12-08' });
  assert.deepStrictEqual(asked, ['p-n1', 'p-n2', 'p-n1'], 'let go after two failed nights, and the clay photo is never paid for twice');
});

test('a night where every look fails is not counted as done, and stops when the reader is in trouble', async () => {
  let P = { map: {}, flags: [] }; let n = 0;
  const cards = Array.from({ length: 10 }, (_, i) => card('c' + i, 'Water'));
  const notices = Array.from({ length: 3 }, (_, i) => obs('n' + (i + 1), { noticed: 'water' }));
  const f = make({ cards: () => cards, photos: () => JSON.parse(JSON.stringify(P)), save: d => { P = d; }, notices: () => notices, readOriginal: async id => Buffer.from(id), sharp: null, log: () => {},
    askClaude: async () => { n++; return { status: 200, text: JSON.stringify({ content: [{ text: 'I cannot say.' }] }) }; } });
  await f.run({ day: '2026-12-06' });
  assert.strictEqual(n, 3, 'three failures in a row with none working stop the night');
  assert.notStrictEqual(P.filledDay, '2026-12-06');
});

'use strict';
// December 2, 2026. A tighter filter for Farm to School food education. Food words in play find nothing, the garden as
// a place finds nothing, TREE sets the plain misses aside where the director can bring them back, and her own choices
// go with each reading as examples. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs'), path = require('path');
const { start, browser, signedIn } = require('./fixture.js');

function writingHelp() {
  const asked = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c); q.on('end', () => {
    const text = JSON.parse(b).messages[0].content.map(c => c.text || '').join(''); asked.push(text);
    const items = []; const re = /^(\d+)\. (Observation|Plan)\. (.*)$/gm; let m;
    while ((m = re.exec(text))) items.push({ n: +m[1], likely: /washed/i.test(m[3]), plain_no: /drew/i.test(m[3]), objectives: [5], quote: m[3].split(' ').slice(0, 5).join(' ') });
    r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ model: 'test', content: [{ type: 'text', text: JSON.stringify({ items }) }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' }));
  }); });
  return new Promise(res => srv.listen(0, () => res({ port: srv.address().port, asked, close: () => srv.close() })));
}

test('Farm to School finds less play, sets plain misses aside, and learns from the director', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const ai = await writingHelp();
  const at = Date.now() - 10 * 864e5;
  const o = (id, noticed, k) => ({ id, at: at - k * 1000, classroom: 'West', by: 'Ann', noticed, wonder: '' });
  const fx = await start({ env: { ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_API_BASE: 'http://127.0.0.1:' + ai.port }, more: put => {
    put('notices/a1.json', o('a1', 'The children washed apples and carried them to the table.', 1));
    put('notices/a2.json', o('a2', 'Lark drew an apple with the red crayon.', 2));
    put('notices/a3.json', o('a3', 'Wren peeled a tangerine and shared it.', 3));
    put('notices/p1.json', o('p1', 'Wren rolled the playdough flat and cut it into pieces.', 4));
    put('notices/p2.json', o('p2', 'In the mud kitchen the children made mud soup for everyone.', 5));
    put('notices/p3.json', o('p3', 'Lark was pretending to cook pancakes for the dolls. Then she ran outside.', 6));
    put('notices/p4.json', o('p4', 'The children ran races in the garden all morning.', 7));
    put('notices/g1.json', o('g1', 'In the garden the children picked the last tomatoes.', 8));
    put('notices/n1.json', o('n1', 'We read a book about a farm and sang about corn.', 9));
    put('notices/y1.json', o('y1', 'The small group chopped carrots for the soup.', 10));
    put('grant/settings.json', { id: 'settings', start: '2026-07-01', end: '2027-06-30' });
    put('grant/education.json', { id: 'education', list: { '7|o|n1': { v: false, by: 'Dee', at: 5 }, '6|o|y1': { v: true, by: 'Dee', at: 6 }, '7|o|y1': { v: false, by: 'Dee', at: 6 } } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); ai.close(); });
  const read = () => JSON.parse(fs.readFileSync(path.join(fx.dir, 'grant/education.json'), 'utf8'));
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1100); const p = s.p;
  const pend = () => p.evaluate(() => { const { from, to } = periodRange('all'); return gEduPending(from, to).map(it => it.key).sort(); });
  await p.waitForFunction(() => grantLoaded && notices.size >= 10, null, { timeout: 15000 });

  // play and the garden as a place find nothing, and growing food in the garden is still found
  const found = await p.evaluate(() => { const { from, to } = periodRange('all'); return gEduItems(from, to).map(it => it.key).sort(); });
  assert.deepStrictEqual(found, ['o|a1', 'o|a2', 'o|a3', 'o|g1', 'o|n1', 'o|y1']);

  // the reading sets the plain miss aside, with the director's own choices as examples
  await p.evaluate(() => { gQuarter = 'all'; goView('grant'); });
  for (let i = 0; i < 60 && !read().sort; i++) await new Promise(r => setTimeout(r, 250));
  assert.strictEqual(read().sort['o|a2'].not, true); assert.strictEqual(read().sort['o|a1'].not, false); assert.strictEqual(read().sort['o|a3'].not, false);
  assert.match(ai.asked[0], /She marked these Does not count\.\n- We read a book about a farm/);
  assert.match(ai.asked[0], /She marked these Counts\.\n- The small group chopped carrots/);
  await p.waitForFunction(() => /Set aside by TREE, 1/.test(document.querySelector('#main').textContent), null, { timeout: 15000 });
  assert.deepStrictEqual(await pend(), ['o|a1', 'o|a3', 'o|g1'], 'the drawing of an apple no longer waits for the director');
  const main = await p.textContent('#main'); assert.match(main, /Likely counts, 1/); assert.match(main, /Check these, 2/);

  // she brings it back, and it waits in Check these again
  await p.evaluate(() => document.querySelector('[data-gedback="o|a2"]').click());
  await p.waitForFunction(() => /Check these, 3/.test(document.querySelector('#main').textContent), null, { timeout: 15000 });
  for (let i = 0; i < 40 && read().sort['o|a2'].not !== false; i++) await new Promise(r => setTimeout(r, 250));
  assert.strictEqual(read().sort['o|a2'].not, false);
  assert.deepStrictEqual(await pend(), ['o|a1', 'o|a2', 'o|a3', 'o|g1']);
  assert.deepStrictEqual(s.errors, []);
});

// The monthly newsletter's reasons (December 30, 2026). TREE kept giving "holding a pencil" as why a topic matters,
// because its own instructions offered pencil as the first example. The example is gone, the reason comes from the
// observations, and the reasons earlier newsletters gave this school year are handed over so no month repeats another.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'tree-newsletter.js'), 'utf8');

test('the topic instructions no longer offer pencil as the example', () => {
  const i = SRC.indexOf('async function nlUseTopic'), part = SRC.slice(i, i + 3000);
  assert.ok(!/such as hand and shoulder strength/.test(part));
  assert.match(part, /Take the reason from what the educators observed for this topic/);
  assert.match(part, /Name holding a pencil or writing only when the observations are about drawing or writing/);
  assert.match(part, /\$\{nlPastWhy\(x\)\}/);
});

test('earlier months of the same school year are handed over, newest first, and nothing else', () => {
  const m = SRC.match(/function nlPastWhy\(x\)\{[\s\S]*?\n  return said\.length[^\n]*\n/);
  assert.ok(m, 'nlPastWhy is in the newsletter file');
  const ctx = { newsletters: new Map(), nlSchoolYear: k => { const [y, mo] = k.split('-').map(Number); return mo >= 8 ? y : y - 1; }, nlIsMid: x => !!x && x.kind === 'mid' };
  vm.createContext(ctx); vm.runInContext(m[0] + ';this.nlPastWhy=nlPastWhy', ctx);
  assert.strictEqual(ctx.nlPastWhy({ id: 'a', month: '2026-12' }), '');
  ctx.newsletters.set('o', { id: 'o', month: '2026-10', topics: [{ why: 'October reason.', bonus: 'October skill.' }] });
  ctx.newsletters.set('n', { id: 'n', month: '2026-11', topics: [{ why: 'November reason.', bonus: 'November skill.' }] });
  ctx.newsletters.set('m', { id: 'm', month: '2026-11', kind: 'mid', topics: [{ why: 'Mid month reason.' }] });
  ctx.newsletters.set('last', { id: 'last', month: '2026-05', topics: [{ why: 'Last school year reason.' }] });
  ctx.newsletters.set('next', { id: 'next', month: '2027-01', topics: [{ why: 'January reason.' }] });
  ctx.newsletters.set('a', { id: 'a', month: '2026-12', topics: [{ why: 'The other topic this month.', bonus: '' }] });
  const out = ctx.nlPastWhy({ id: 'a', month: '2026-12' });
  assert.match(out, /Give a different reason and a different school skill this time/);
  for (const w of ['October reason.', 'October skill.', 'November reason.', 'November skill.', 'The other topic this month.']) assert.ok(out.includes('- ' + w), w);
  for (const w of ['Mid month reason.', 'Last school year reason.', 'January reason.']) assert.ok(!out.includes(w), w);
  assert.ok(out.indexOf('The other topic this month.') < out.indexOf('November reason.') && out.indexOf('November reason.') < out.indexOf('October reason.'));
});

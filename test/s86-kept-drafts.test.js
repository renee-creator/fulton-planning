'use strict';
// December 1, 2026. A draft whose observation is already kept is let go, whichever device wrote it and however late it
// arrives, so a computer does not go on showing a draft that was finished on a phone. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const { start } = require('./fixture.js');

test('A draft of a kept observation is let go, and other drafts stay', async t => {
  const fx = await start({ more: put => {
    // left from before the change. Its observation was kept on a phone
    put('drafts/dold1.json', { id: 'dold1', by: 'Ann', startedAt: 1, updatedAt: 1, queue: [], form: { id: 'nold1', noticed: 'An older copy of the words.', wonder: '', by: 'Ann' } });
    put('notices/nold1.json', { id: 'nold1', noticed: 'Wren carried water to the bean house and poured it slowly.', wonder: '', by: 'Ann', at: 1764500000000, week: '2026-11-30', classroom: 'West' });
    // written fresh on a phone, with the same words still waiting in a draft begun on a computer
    put('drafts/dold2.json', { id: 'dold2', by: 'Ann', startedAt: 1, updatedAt: 1, queue: [], form: { id: 'nx2', noticed: 'Lark  sorted the acorns by size on the long table.', wonder: '', by: 'Ann' } });
    put('notices/ny2.json', { id: 'ny2', noticed: 'Lark sorted the acorns by size on the long table.', wonder: '', by: 'Ann', at: 1764500000001, week: '2026-11-30', classroom: 'West' });
    // an unfinished one, and changes waiting on a kept observation, both stay
    put('drafts/dopen.json', { id: 'dopen', by: 'Ann', startedAt: 1, updatedAt: 1, queue: [], form: { id: 'nopen', noticed: 'Still being written by the educator.', wonder: '', by: 'Ann' } });
    put('drafts/dedit.json', { id: 'dedit', by: 'Ann', editOf: 'nold1', startedAt: 1, updatedAt: 1, queue: [], form: { id: 'nold1', noticed: 'Wren carried water to the bean house. More to add.', wonder: '', by: 'Ann' } }); } });
  t.after(() => fx.stop());
  const ann = (await fx.login('Ann', '1357')).token;
  const mine = async () => ((await fx.as(ann, "/api/observe/boot", {})).body.drafts || []).map(d => d.id).sort();
  let ids = await mine();
  assert.ok(!ids.includes('dold1'), 'the draft with the kept observation id is gone');
  assert.ok(!ids.includes('dold2'), 'the draft with the kept words is gone');
  assert.ok(ids.includes('dopen') && ids.includes('dedit'), 'an unfinished draft and waiting changes stay');
  // a second device keeps the observation while the draft is still on the first
  await fx.as(ann, '/api/write', { op: 'set', kind: 'drafts', id: 'dnew', data: { id: 'dnew', startedAt: 2, updatedAt: 2, queue: [], form: { id: 'nnew', noticed: 'Half of the words', wonder: '', by: 'Ann' } } });
  assert.ok((await mine()).includes('dnew'));
  await fx.as(ann, '/api/write', { op: 'create', kind: 'notices', id: 'nnew', data: { id: 'nnew', noticed: 'Half of the words, and the rest of them.', wonder: '', by: 'Ann', at: Date.now(), week: '2026-11-30', classroom: 'West' } });
  assert.ok(!(await mine()).includes('dnew'), 'keeping the observation lets its draft go');
  // the first device, still holding the form, sends its draft late. It does not come back
  const late = (await fx.as(ann, '/api/write', { op: 'set', kind: 'drafts', id: 'dnew', data: { id: 'dnew', startedAt: 2, updatedAt: 3, queue: [], form: { id: 'nnew', noticed: 'Half of the words', wonder: '', by: 'Ann' } } })).body;
  assert.strictEqual(late.kept, true);
  ids = await mine();
  assert.ok(!ids.includes('dnew') && ids.includes('dopen'), 'a late draft save of a kept observation is let go');
});

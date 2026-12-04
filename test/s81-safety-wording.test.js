'use strict';
/* December 4, 2026. Safety, licensing and money wording from the full check. The list swaps a passage from one marker
   through the next (until), so a door code is taken out without ever being written in the list. Made-up words only. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { make } = require('./harness.js');
const LIST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'once', 's81-safety-wording.json'), 'utf8'));

test('the list is well formed and never holds a code or a password', () => {
  assert.strictEqual(LIST.name, 's81SafetyWording');
  assert.ok(LIST.changes.length >= 30);
  for (const c of LIST.changes) {
    assert.match(c.path, /^(staff|family\/handbook)\/[a-z0-9/_.-]+\.(md|json)$/);
    assert.ok((typeof c.from === 'string' && c.from && typeof c.to === 'string') || (c.set === 'body' && typeof c.value === 'string'), c.path);
    assert.ok(!/\d{4}, ENTER|password is|Password:/i.test(JSON.stringify(c)), 'no code or password in ' + c.path);
    assert.ok(!/[—:](?!\/\/)(?![0-9])/.test(String(c.to || c.value || '').replace(/https?:[^\s)]*/g, '').replace(/mailto:[^\s)]*/g, '').replace(/^(produce|source): /gm, '')), 'our writing rules hold in ' + c.path);
  }
});

test('a passage from one marker through the next is swapped whole, once', async () => {
  const h = make([{ name: 'Dir', director: true }]);
  h.files.set('staff/policies/teacher.json', { doc: { title: 'Policies and Procedures', parts: [{ id: 'care', title: 'Care', sections: [{ id: 'early-late-care' }, { id: 'login-info-and-passwords' }] }] }, sha: 'x' });
  h.files.set('staff/policies/teacher/early-late-care.json', { doc: { id: 'early-late-care', title: 'Early and Late Care', body: '- Disarm the alarm system. Press 4321, ENTER\n- Set the alarm (then Press ENTER, ARM, \\*4321\\*, ENTER) and leave\n- Email ([Dir@oakvale.test](mailto:jenny@childfamilycommunity.com), DATE)' }, sha: 'x' });
  h.files.set('staff/policies/teacher/login-info-and-passwords.json', { doc: { id: 'login-info-and-passwords', title: 'Logins', body: 'made up secret words', directorOnly: true }, sha: 'x' });
  await h.staff.load();
  await h.staff.once.edits('s81SafetyWording', () => false);
  const d = h.staff.dump();
  const care = d['staff/policies/teacher/early-late-care.json'].body;
  assert.ok(!care.includes('4321'), 'the code is gone');
  assert.match(care, /The director gives the alarm code in person\./);
  assert.match(care, /then press ENTER, ARM, the alarm code, ENTER\)/);
  assert.match(care, /mailto:Renee@childfamilycommunity\.com/);
  assert.ok(!d['staff/policies/teacher/login-info-and-passwords.json'].body.includes('secret'));
  const again = JSON.stringify(h.staff.dump()); await h.staff.once.edits('s81SafetyWording', () => false);
  assert.strictEqual(JSON.stringify(h.staff.dump()), again, 'running it again changes nothing');
});

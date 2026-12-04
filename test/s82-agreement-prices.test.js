'use strict';
/* December 4, 2026. The three morning and two morning prices in the Admission Agreement were swapped. */
const test = require('node:test');
const assert = require('node:assert');
const { make } = require('./harness.js');
test('three mornings cost more than two, and running it again changes nothing', async () => {
  const h = make([{ name: 'Dir', director: true }]);
  h.files.set('staff/wording/agreement.md', { text: '## program mwf\n\nMorning Program 8:30-12:30 MWF, $9,500 per school year, or 10 monthly payments of $950\n\n## program tth\n\nMorning Program 8:30-12:30 T TH, $11,500 per school year, or 10 monthly payments of $1150\n', sha: 'x' });
  await h.staff.load();
  await h.staff.once.edits('s82AgreementPrices', () => false);
  const t = h.staff.dump()['staff/wording/agreement.md'];
  assert.match(t, /MWF, \$11,500 per school year, or 10 monthly payments of \$1150/);
  assert.match(t, /T TH, \$9,500 per school year, or 10 monthly payments of \$950/);
  await h.staff.once.edits('s82AgreementPrices', () => false);
  assert.strictEqual(h.staff.dump()['staff/wording/agreement.md'], t);
});

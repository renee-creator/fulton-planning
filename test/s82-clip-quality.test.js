'use strict';
// November 30, 2026. A clip's kept copy is the sharpest one that fits in one request to the mailbox script. A short clip
// keeps full HD, a clip up to about two minutes keeps 720 lines, and a longer one stays at 480 lines with more data.
const test = require('node:test'); const assert = require('node:assert');
const V = require('../video.js')({ store: { recs: {} }, log: () => {}, drive: {}, keepOriginal: async () => {}, noteChange: () => {}, scheduleSave: () => {}, accountFor: () => null });
test('the copy plan follows the length of the clip and always fits', () => {
  assert.strictEqual(V.copyPlan(20).height, 1080); assert.strictEqual(V.copyPlan(50).height, 1080);
  assert.strictEqual(V.copyPlan(60).height, 720); assert.strictEqual(V.copyPlan(110).height, 720);
  assert.strictEqual(V.copyPlan(130).height, 480); assert.strictEqual(V.copyPlan(180).height, 480);
  assert.ok(V.copyPlan(180).rate > 900, 'a three minute clip gets more data than the 700 it had');
  assert.deepStrictEqual(V.copyPlan(0), V.copyPlan(180), 'a clip whose length is not known is planned as the longest');
  assert.deepStrictEqual(V.copyPlan(900), V.copyPlan(180), 'only the first three minutes are kept');
  // with the sound and the encoder's allowance, every plan stays under the 30 MB the script takes in one request
  for (let t = 5; t <= 180; t += 5) { const p = V.copyPlan(t); const mb = (p.rate * 1.15 + 96) * t / 8192; assert.ok(mb < 29, t + ' seconds would be ' + mb.toFixed(1) + ' MB'); }
});

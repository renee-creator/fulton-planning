'use strict';
// December 1, 2026. Safari before 16.4 cannot read a regular expression with a lookbehind, and stops reading the whole
// script when it meets one, so only the page's heading shows and no one can sign in. No file a browser loads may hold one.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
test('no page or script a browser loads holds a lookbehind', () => {
  const served = fs.readdirSync(root).filter(f => /\.html$/.test(f) || /^tree-.*\.js$/.test(f) || ['community.js', 'policy-md.js', 'print-kit.js', 'sw.js'].includes(f));
  assert.ok(served.includes('index.html') && served.includes('family.html') && served.length > 12);
  for (const f of served) { const s = fs.readFileSync(path.join(root, f), 'utf8'); const at = s.search(/\(\?<[=!]/); assert.strictEqual(at, -1, f + ' holds a lookbehind near: ' + s.slice(Math.max(0, at - 40), at + 40)); }
});

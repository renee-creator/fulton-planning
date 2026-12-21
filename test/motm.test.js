'use strict';
// Moments of the month, a gathering page in Documentation (December 20, 2026). It picks, for each child, a photo that tags
// the child alone, with one face first, leaves out photos with more than one face, flags a child with no photo alone,
// keeps an educator's choice of another moment for the team, and prints the ticked children. Made-up names only.
const test = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');
const { start, browser, signedIn } = require('./fixture.js');

const jpg = async (w, h) => 'data:image/jpeg;base64,' + (await sharp({ create: { width: w, height: h, channels: 3, background: { r: 120, g: 160, b: 130 } } }).jpeg().toBuffer()).toString('base64');

test('Moments of the month picks, flags, keeps a choice and prints', async t => {
  const chromium = await browser(); if (!chromium) { t.skip('Playwright is not installed here'); return; }
  const now = new Date(), last = new Date(now.getFullYear(), now.getMonth() - 1, 10, 10).getTime();
  const ym = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString('en-CA').slice(0, 7);
  const p400 = await jpg(400, 300), p800 = await jpg(800, 600), p600 = await jpg(600, 600), p500 = await jpg(500, 500);
  const fx = await start({ more: put => {
    put('children/k1.json', { id: 'k1', first: 'Ava', last: 'Lund', classroom: 'South' });
    put('children/k2.json', { id: 'k2', first: 'Ben', last: 'Moss', classroom: 'South' });
    put('children/k3.json', { id: 'k3', first: 'Cal', last: 'Reed', classroom: 'South' });
    // Ava alone twice, the second with one face; Ava and Ben together; Ben alone with two faces in the photo
    put('notices/m1.json', { id: 'm1', at: last, classroom: 'South', by: 'Ann', children: ['k1'], noticed: 'Ava stacked the stones by the creek.', photo: { data: p400, w: 400, h: 300 } });
    put('notices/m2.json', { id: 'm2', at: last + 1000, classroom: 'South', by: 'Ann', children: ['k1'], noticed: 'Ava watered the beans.\nAva - "They are thirsty"', photo: { data: p800, w: 800, h: 600 } });
    put('notices/m3.json', { id: 'm3', at: last + 2000, classroom: 'South', by: 'Ann', children: ['k1', 'k2'], noticed: 'Ava and Ben built a bridge.', photo: { data: p500, w: 500, h: 500 } });
    // a work sample of Ava's, the largest photo, is never picked
    put('notices/m5.json', { id: 'm5', at: last + 4000, classroom: 'South', by: 'Ann', children: ['k1'], noticed: 'Drawing', sample: { medium: 'Drawing' }, photo: { data: p800, w: 800, h: 600 } });
    put('notices/m4.json', { id: 'm4', at: last + 3000, classroom: 'South', by: 'Ann', children: ['k2'], noticed: 'Ben fed the goats.', photo: { data: p600, w: 600, h: 600 } });
  } });
  const b = await chromium.launch();
  t.after(async () => { await b.close(); await fx.stop(); });
  const stub = () => { window.shFaceModel = async () => ({}); window.shFindFaces = async im => im.width === 800 ? [{ x: 0.5, y: 0.4, r: 0.1 }] : im.width === 600 ? [{ x: 0.3, y: 0.4, r: 0.1 }, { x: 0.7, y: 0.4, r: 0.1 }] : []; };
  const s = await signedIn(fx, b, 'Dee', 'director-pass-1', 1280);
  await s.p.evaluate(stub);
  await s.p.evaluate(() => goView('motm'));
  await s.p.waitForFunction(() => document.querySelector('[data-motmtick="k1"]') && !/Checking photos/.test(document.body.innerText), null, { timeout: 20000 });
  const seen = await s.p.evaluate(ym => ({ ava: motmPick(children.get('k1'), ym)?.id, ben: motmPick(children.get('k2'), ym)?.id || null, text: document.querySelector('#main').innerText, line: motmLine(children.get('k1'), notices.get('m2')) }), ym);
  assert.strictEqual(seen.ava, 'm2', 'the photo with one face comes first, and a work sample is never picked');
  assert.strictEqual(seen.ben, null, 'a photo with two faces is left out, and a photo with two children tagged is never used');
  assert.match(seen.text, /No photo alone in/); assert.match(seen.text, /Ben, Cal/);
  assert.match(seen.line, /They are thirsty/, 'the child\'s own words are the line');
  assert.match(await s.p.evaluate(() => [...document.querySelectorAll('.subnav a,.subnav button,nav button,nav a')].map(x => x.textContent).join('|') + document.body.innerHTML.includes('data-sub="motm"')), /Moments of the month|true/);
  // the photo checks are kept for the team
  await s.p.waitForTimeout(1500);
  const kept = (await fx.as((await fx.login('Dee', 'director-pass-1')).token, '/api/data', {})).body.data.settings['motm-' + ym];
  assert.ok(kept && kept.faces && kept.faces.m2 && kept.faces.m2.n === 1 && kept.faces.m4.n === 2, 'the face checks are saved');
  // printing the ticked children makes one file, here a half sheet, and the 4 by 6 card is gone
  const out = await s.p.evaluate(async ym => { let got = null; window.saveFile = async (blob, name) => { got = { name, size: blob.size, text: await blob.text() }; };
    motmTick = new Set(['k1']); motmSize = 'half'; motmLand = false; await motmPrint(ym, ['k1']); return got; }, ym);
  assert.ok(out && out.size > 2000, 'a PDF was made'); assert.match(out.name, /^Moments of the month .* Half sheet, child height\.pdf$/); assert.ok(!(await s.p.evaluate(() => MOTM_SIZES.some(x => x[0] === 'card'))));
  assert.doesNotMatch(out.text, /Ann/, 'no educator name is printed');
  for (const [size, land] of [['half', true], ['letter', false], ['class', true], ['poster', false], ['poster', true]]) {
    const o = await s.p.evaluate(async ([ym, size, land]) => { let got = null; window.saveFile = async (blob, name) => { got = { name, size: blob.size }; }; motmSize = size; motmLand = land; await motmPrint(ym, ['k1']); return got; }, [ym, size, land]);
    assert.ok(o && o.size > 2000, size + ' prints');
  }
  assert.deepStrictEqual(s.errors, []);
  await s.close();
  // an educator chooses another of Ava's moments, and it is kept for everyone
  const e = await signedIn(fx, b, 'Ann', '1357', 1280);
  await e.p.evaluate(stub);
  await e.p.evaluate(() => goView('motm'));
  await e.p.waitForSelector('[data-motmopen="k1"]', { timeout: 20000 });
  await e.p.click('[data-motmopen="k1"]'); await e.p.click('[data-motmpick="k1|m1"]');
  await e.p.waitForTimeout(2500);
  const dee = (await fx.login('Dee', 'director-pass-1')).token;
  assert.strictEqual((await fx.as(dee, '/api/data', {})).body.data.settings['motm-' + ym].picks.k1, 'm1', 'the educator\'s choice is saved');
  assert.deepStrictEqual(e.errors, []);
  await e.close();
  // the kitchen account cannot change it
  const kit = (await fx.login('Kit', '1357')).token;
  const r = await fx.as(kit, '/api/write', { op: 'set', kind: 'settings', id: 'motm-' + ym, data: { id: 'motm-' + ym, picks: {}, faces: {} } });
  assert.notStrictEqual(r.status, 200);
});

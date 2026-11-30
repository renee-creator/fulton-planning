'use strict';
/* November 30, 2026. Everything to buy. Kitchen TREE gathers the whole list in one view, each store with its items by
   group, what joins when the list closes, what still needs a store and what is ordered online, and emails it to the
   shopper when the director or the kitchen asks. Stand-ins for the server and made-up people, as in pantry.test.js. */
const test = require('node:test'); const assert = require('node:assert');
function make(menu) {
  const recs = new Map(); const mails = [];
  const accounts = { list: [{ name: 'Dee', director: true }, { name: 'Cook', kitchen: true }, { name: 'Ed' }] };
  const nameKey = n => String(n || '').trim().toLowerCase();
  const accountFor = n => accounts.list.find(a => nameKey(a.name) === nameKey(n)) || null;
  const isDirector = n => !!(accountFor(n) || {}).director;
  const P = require('../pantry.js')({ store: { ready: true }, log: () => {}, setSetting: (id, doc) => recs.set(id, JSON.parse(JSON.stringify(doc))), settingDoc: id => JSON.parse(JSON.stringify(recs.get(id) || {})),
    isDirector, isKitchen: n => !isDirector(n) && !!(accountFor(n) || {}).kitchen, accountFor, accounts, saveAccounts: async () => true, nameKey, cleanName: n => String(n || '').trim(), okName: n => /^[A-Za-z]+$/.test(n),
    mailText: async (to, s, b) => { mails.push({ to, s, b }); }, pushTo: async () => {}, keepOriginal: async () => {}, photoSrc: id => '/original/' + id, menuDays: d => (menu || {})[d] || null, feedOrders: () => [] });
  const call = async (me, path, body) => { let out; await P.handle(path, body || {}, me, {}, {}, { json: (q, r, s, o) => { out = { status: s, body: o }; }, err: (q, r, s, m) => { out = { status: s, body: { error: m } }; } }); return out; };
  return { call, mails };
}
const nextMonday = () => { const la = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()); const x = new Date(la + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7) + 8); return x.toISOString().slice(0, 10); };
const names = gs => gs.flatMap(g => g.rows.map(r => r.name));

test('the whole list shows each store, what joins at the close, what needs a store and what is ordered online', async () => {
  const h = make({ [nextMonday()]: { am: 'Rice cakes with cream cheese', lunch: 'Teriyaki tofu and brown rice' } });
  let r = await h.call('Ed', 'boot'); const salt = r.body.items.find(i => i.name === 'Salt' && i.section === 'sensory'), cheese = r.body.items.find(i => i.name === 'Cheese');
  await h.call('Ed', 'mark', { id: salt.id, status: 'low' });
  await h.call('Ed', 'request', { name: 'Clothespins', section: 'other' });
  r = await h.call('Cook', 'mark', { id: cheese.id, status: 'out' });
  const W = r.body.whole; assert.ok(W && !W.on);
  const cc = W.stores.find(s => s.id === 'cashcarry'); assert.ok(cc, 'the store with the salt is listed');
  assert.ok(names(cc.groups).includes('Salt')); const row = cc.groups.flatMap(g => g.rows).find(x => x.name === 'Salt'); assert.equal(row.why, 'Running low'); assert.equal(row.by, 'Ed');
  assert.deepEqual(W.noStore.map(x => x.name), ['Clothespins']);
  assert.ok(W.online.some(x => x.name === 'Cheese'), 'what is ordered direct is named apart from the trip');
  // before the close, the menu's items and the weekly items are shown under their stores as joining
  const joining = W.stores.flatMap(s => names(s.joining)); for (const n of ['Cream cheese', 'Rice cakes', 'Tofu']) assert.ok(joining.includes(n), n + ' is shown as joining');
  assert.equal(W.joinCount, joining.length); assert.ok(W.joinCount > 3, 'the weekly items join too');
  assert.equal(W.toBuy, W.stores.reduce((t, s) => t + s.count, 0)); assert.ok(W.week.from < W.week.to);
  // an educator receives the same view
  assert.equal((await h.call('Ed', 'boot')).body.whole.noStore.length, 1);

  // once the list closes, nothing is left joining, and the same items are on the trip
  await h.call('Dee', 'settings', { costcoDelivery: false });
  r = await h.call('Dee', 'close', { part: 'week' }); const W2 = (await h.call('Dee', 'boot')).body.whole;
  assert.ok(W2.on); assert.equal(W2.joinCount, 0);
  const onTrip = W2.stores.flatMap(s => names(s.groups)); for (const n of ['Cream cheese', 'Rice cakes', 'Tofu', 'Salt']) assert.ok(onTrip.includes(n), n + ' is on the trip');
  assert.equal(W2.toBuy, onTrip.length);
});

test('the list is emailed to the shopper with a greeting, each store and a closing, only by the kitchen or the director', async () => {
  const h = make(); let r = await h.call('Ed', 'boot'); const salt = r.body.items.find(i => i.name === 'Salt' && i.section === 'sensory');
  await h.call('Ed', 'mark', { id: salt.id, status: 'low' });
  assert.equal((await h.call('Cook', 'sendlist')).status, 400, 'no email is kept yet');
  await h.call('Dee', 'shopper', { name: 'Kai' }); await h.call('Dee', 'settings', { shopperEmail: 'kai@example.org' });
  assert.equal((await h.call('Ed', 'sendlist')).status, 403);
  r = await h.call('Cook', 'sendlist'); assert.equal(r.status, 200); assert.equal(r.body.sent, true);
  assert.equal(h.mails.length, 1); const m = h.mails[0]; assert.equal(m.to, 'kai@example.org');
  assert.match(m.s, /^This week's shopping list, \d+ items?$/);
  assert.match(m.b, /^Hello Kai,\n\nHere is this week's shopping list/); assert.match(m.b, /\[ \] Salt/); assert.match(m.b, /Thank you,\nFulton Community School$/);
  assert.ok(!/—/.test(m.b) && !/Claude/.test(m.b));
});

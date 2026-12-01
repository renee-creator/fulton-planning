'use strict';
// November 30, 2026. A week the school is closed asks for nothing. The closed weeks come from the calendar's all-day
// closures and the menus' No school days, a week counts only when all five weekdays are closed, reminders stay quiet
// through it, and Final remarks due the week after wait until the next school week. Made-up names only.
const test = require('node:test'); const assert = require('node:assert');
const CW = require('../closed-weeks.js');

test('a week is closed only when Monday to Friday are all closed', () => {
  const ev = [{ allDay: true, title: 'Thanksgiving Break', start: '2026-11-23', end: '2026-11-27' }, { allDay: true, title: 'Veterans Day, school closed', start: '2026-11-11', end: '2026-11-11' },
    { allDay: true, title: 'Holiday party', start: '2026-12-14', end: '2026-12-18' }, { allDay: false, title: 'School closed for a meeting', start: '2026-12-07T15:00', end: '2026-12-11T16:00' }];
  const days = CW.closedDays(ev, [{ days: { '2026-12-21': { closed: true }, '2026-12-22': { closed: true }, '2026-12-23': { closed: true }, '2026-12-24': { closed: true }, '2026-12-25': { closed: true }, '2026-12-28': { closed: true } } }]);
  assert.ok(days.has('2026-11-11')); assert.ok(!days.has('2026-12-14'), 'a holiday party is no closure'); assert.ok(!days.has('2026-12-07'), 'only all-day entries close a day');
  assert.deepStrictEqual(CW.closedWeeks(days, '2026-11-01', '2026-12-31'), ['2026-11-23', '2026-12-21'], 'the break by the calendar and the week the menu marks, never the week with one holiday');
});

test('the kept list is read each hour, saved only when it changes, and survives a feed that cannot be read', async () => {
  const saved = []; let kept = {}, events = [{ allDay: true, title: 'Thanksgiving Break', start: '2026-11-23', end: '2026-11-27' }, { allDay: true, title: 'Picture day', start: '2026-11-18', end: '2026-11-18' }];
  const k = CW({ calendarEvents: async () => ({ events }), menus: () => [], today: () => '2026-11-30', settingDoc: () => kept, setSetting: (id, d) => { kept = d; saved.push(id); }, log: () => {} });
  assert.strictEqual(k.week('2026-11-23'), false);
  await k.refresh(); assert.deepStrictEqual(kept.weeks, ['2026-11-23']); assert.ok(k.week('2026-11-23')); assert.ok(k.day('2026-11-26')); assert.ok(!k.day('2026-11-30'));
  assert.strictEqual(k.weekBefore('2026-11-30'), '2026-11-16', 'the school week before this one skips the break'); assert.strictEqual(k.weekBefore('2026-11-16'), '2026-11-09');
  await k.refresh(); assert.strictEqual(saved.length, 1, 'nothing is saved again when nothing changed');
  events = []; await k.refresh(); assert.ok(k.week('2026-11-23'), 'an empty answer from the feed leaves the list as it was'); assert.strictEqual(saved.length, 1);
});

test('reminders stay quiet through a closed week, and Final remarks wait for the next school week', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T17:00:00Z').getTime() });   // Monday November 30, 9 in the morning in California
  const rec = doc => ({ doc });
  const store = { ready: true, recs: { settings: new Map([['notify', rec({ start: '2026-10-05' })], ['educators', rec({ names: [{ name: 'Ann', room: 'West' }] })]]), plans: new Map(), notices: new Map(), children: new Map(), conferences: new Map() } };
  const full = { area: 'a', dates: 'd', observation: 'o', intent: 'i', materials: 'm', questions: 'q' };
  store.recs.plans.set('p1', rec({ id: 'p1', type: 'individual', educator: 'Ann', classroom: 'West', weekOf: '2026-11-16', status: 'reviewed', fields: full }));
  const closedOn = { week: m => m === '2026-11-23', day: d => d >= '2026-11-23' && d <= '2026-11-27', weekBefore: m => m === '2026-11-30' ? '2026-11-16' : CW({ calendarEvents: async () => [], menus: () => [], today: () => '', settingDoc: () => ({}), setSetting: () => {}, log: () => {} }).weekBefore(m) };
  const mk = closed => require('../reminders.js')({ closed, store, accounts: { list: [{ name: 'Ann' }], loaded: true }, accountFor: () => ({ name: 'Ann' }), saveAccounts: async () => {}, isDirector: () => false, isKitchen: () => false, log: () => {}, noteChange: () => {}, scheduleSave: () => {} });
  const open = R => R.status().educators[0].open;
  // the Monday after the break. The plan from before the break still wants its Final remarks, where it was missed before
  assert.ok(open(mk(closedOn)).some(x => /^Final remarks on your last plan/.test(x)), JSON.stringify(open(mk(closedOn))));
  assert.ok(!open(mk(undefined)).some(x => /Final remarks/.test(x)), 'without the closed week the plan from two weeks back was never asked about');
  // during the break itself nothing is open
  t.mock.timers.setTime(new Date('2026-11-24T17:00:00Z').getTime());
  assert.deepStrictEqual(open(mk(closedOn)), []);
  assert.ok(open(mk(undefined)).length > 0, 'the same Tuesday in a school week asks for the plans');
});

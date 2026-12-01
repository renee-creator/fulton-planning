'use strict';
// The days and weeks the school is closed, for everything in TREE that asks educators for a week's work. A day is closed
// when the school calendar has an all-day closure, break or holiday on it, or the monthly menu marks it No school. A week
// is closed when every day from Monday to Friday is. For a closed week TREE sends no reminders, asks for no plan, Wonder
// or Final remarks, and counts no observations. A week with only some days closed is still a school week.
// The closed weeks are kept in settings/closedweeks so each page reads the same list. Nothing here is written by Claude.

const CLOSED_RE = /no school|\bclosed\b|closure|\bbreak\b|\bholidays?\b(?!\s*(party|parties|celebration|potluck|lunch|program|show|concert|sing|craft))|thanksgiving(?!\s*(lunch|feast|potluck|meal))/i;
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const mondayOf = d => { const x = new Date(d + 'T12:00:00Z'); return addDays(d, -((x.getUTCDay() + 6) % 7)); };

// the closed days named by a list of calendar events and the menus' days
function closedDays(events, menus) {
  const days = new Set();
  for (const e of events || []) {
    if (!e || !e.allDay || !CLOSED_RE.test(String(e.title || ''))) continue;
    const a = String(e.start || '').slice(0, 10), b = String(e.end || e.start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) continue;
    for (let d = a, n = 0; d <= b && n < 120; d = addDays(d, 1), n++) days.add(d);
  }
  for (const m of menus || []) for (const [d, x] of Object.entries((m && m.days) || {})) if (x && x.closed && /^\d{4}-\d{2}-\d{2}$/.test(d)) days.add(d);
  return days;
}
// the Mondays of the weeks whose five weekdays are all closed
function closedWeeks(days, from, to) {
  const out = [];
  for (let m = mondayOf(from); m <= to; m = addDays(m, 7)) if ([0, 1, 2, 3, 4].every(i => days.has(addDays(m, i)))) out.push(m);
  return out;
}

module.exports = function closedWeeksKeeper(o) {
  const { calendarEvents, menus, today, settingDoc, setSetting, log } = o;
  let days = new Set(), weeks = new Set((((settingDoc && settingDoc('closedweeks')) || {}).weeks) || []), at = 0, busy = false;
  // read again each hour, and keep the list in the records only when it changes
  async function refresh() {
    if (busy) return; busy = true;
    try {
      const t = today(), from = addDays(t, -120), to = addDays(t, 60);
      let events = []; try { events = await calendarEvents(from, to); } catch (e) { log('Closed weeks, the calendar could not be read', e.message); if (!at) { const kept = (settingDoc('closedweeks') || {}); weeks = new Set(kept.weeks || []); days = new Set(kept.days || []); } return; }
      events = Array.isArray(events) ? events : (events && events.events) || [];
      // a feed that answers with nothing at all is a feed that could not be read, so the list kept before stays
      if (!events.length) { if (!at) kept(); return; }
      days = closedDays(events, menus());
      const list = closedWeeks(days, from, to); weeks = new Set(list); if (!at) log('Closed weeks read,', days.size, 'closed days,', list.length ? 'weeks of ' + list.join(', ') : 'no whole week closed'); at = Date.now();
      const near = [...days].filter(d => d >= from && d <= to).sort();
      const was = settingDoc('closedweeks') || {};
      if (JSON.stringify(was.weeks || []) !== JSON.stringify(list) || JSON.stringify(was.days || []) !== JSON.stringify(near)) { setSetting('closedweeks', { weeks: list, days: near }); log('Closed weeks kept,', list.length ? list.join(', ') : 'none'); }
    } finally { busy = false; }
  }
  const kept = () => { if (!at && settingDoc) { const k = settingDoc('closedweeks') || {}; if (k.weeks) { weeks = new Set(k.weeks); days = new Set(k.days || []); } } };
  const week = monday => { kept(); return weeks.has(monday); };
  const day = d => { kept(); return days.has(d) || weeks.has(mondayOf(d)); };
  // the last school week before a week, skipping closed ones, so work due "the week after" waits through a break
  const weekBefore = monday => { let m = addDays(monday, -7); for (let i = 0; i < 8 && week(m); i++) m = addDays(m, -7); return m; };
  return { refresh, week, day, weekBefore };
};
module.exports.closedDays = closedDays; module.exports.closedWeeks = closedWeeks; module.exports.CLOSED_RE = CLOSED_RE;

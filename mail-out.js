'use strict';
/* Single emails TREE sends by itself (January 2027). The Second Saturday confirmation, the shopper's list, a facilities
   request, the Parent Advisory Council welcome and a Family page sign-in code each go out through the TREE mailbox, the
   one the newsletter uses (news-mail.js). When that mailbox is off or does not send it, the older mailbox script, set as
   FAMILY_MAIL_URL and FAMILY_MAIL_KEY, is tried. When neither sends it, the email is kept on a short list the director
   and the office read on Today, so someone can write to the person another way. The list holds the kind of email, the
   address and the day, never the words or a code. An address is never written to the log. */
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// the plain words as simple paragraphs, with a web address made into a link
const asHtml = text => String(text || '').split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
  .map(p => '<p>' + esc(p).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>') + '</p>').join('\n');
const KEEP = 40, LIMIT_MS = 45000;
module.exports = function mailOut({ drive, older, settingDoc, setSetting, log }) {
  const list = () => (Array.isArray(settingDoc('mailfails').list) ? settingDoc('mailfails').list : []);
  const same = (x, kind, to) => x.kind === kind && x.to === to;
  const canSend = () => drive.on() || older.on();
  async function viaTree(to, subject, body) {
    const r = await drive.ask({ op: 'mail', to: [to], subject, html: asHtml(body), text: body, images: [], name: 'Fulton Community School', replyTo: '' }, LIMIT_MS);
    if (!r || !(Number(r.sent) > 0)) throw new Error('the TREE mailbox did not send it');
  }
  // sends one email, or throws when neither mailbox sent it, after noting it for the office
  async function send(kind, to, subject, body) {
    to = String(to || '').trim(); let why = '';
    if (drive.on()) { try { await viaTree(to, subject, body); cleared(kind, to); return; } catch (e) { why = e.message; } }
    if (older.on()) { try { await older.send(to, subject, body); if (why) log(kind, 'sent through the older mailbox script, since', why); cleared(kind, to); return; } catch (e) { why = [why, e.message].filter(Boolean).join('. '); } }
    note(kind, to); throw new Error(why || 'Email is not set up yet');
  }
  function note(kind, to) {
    const rest = list().filter(x => !same(x, kind, to));
    setSetting('mailfails', { list: [...rest, { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, to, at: Date.now() }].slice(-KEEP) });
  }
  // the same kind of email reached the same address later, so it comes off the list
  function cleared(kind, to) { const L = list(); if (L.some(x => same(x, kind, to))) setSetting('mailfails', { list: L.filter(x => !same(x, kind, to)) }); }
  const fails = () => list().slice().reverse();
  function done(id) { const L = list(); if (L.some(x => x.id === id)) setSetting('mailfails', { list: L.filter(x => x.id !== id) }); return fails(); }
  return { send, canSend, fails, done };
};
module.exports.asHtml = asHtml;

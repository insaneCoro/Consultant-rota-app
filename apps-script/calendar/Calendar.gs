/**
 * CTU Rota Calendars: one Google calendar per consultant, corrected once an hour.
 * A separate project from the rota backend. It only reads the public rota, and only
 * writes to calendars it made itself (the calendar.app.created permission allows no others).
 *
 * Run "setup" once. To stop, run "stopUpdates": the calendars stay as they are.
 */
const ROTA_URL = 'https://script.google.com/macros/s/AKfycbzqRHxOZDJDrUXHm7KoZonSQ4MNoGS7dNBkz_-SrkDxBzaO_zm2p1LMuR6b9Lr7fcA/exec';
const API_ = 'https://www.googleapis.com/calendar/v3/calendars';
const ZONE_ = 'Asia/Riyadh';
const RUN_MS_ = 4 * 60 * 1000;          // Google stops a run at 6 minutes; the next run continues
const FULL_CHECK_MS_ = 24 * 3600 * 1000; // once a day the entries are compared even if the rota is the same

// ---------- to run by hand ----------
function setup() {
  stopUpdates();
  ScriptApp.newTrigger('hourlyUpdate').timeBased().everyHours(1).create();
  PropertiesService.getScriptProperties().deleteProperty('done');
  const r = update_();
  Logger.log(r.finished ? 'Ready. ' + r.calendars + ' calendars are up to date.' : 'Started. The rest follows within the next hours. ' + (r.why || ''));
}
function stopUpdates() {
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'hourlyUpdate') ScriptApp.deleteTrigger(t); });
}
// A single missed hour is normal and is tried again. A whole day without success is reported by Google.
function hourlyUpdate() {
  try { update_(); }
  catch (e) {
    const last = Number(PropertiesService.getScriptProperties().getProperty('checkedAt') || 0);
    if (Date.now() - last > FULL_CHECK_MS_) throw e;
    Logger.log('Tried, will try again in an hour: ' + e.message);
  }
}

// ---------- the update ----------
function update_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { finished: false, why: 'Another update is running.' };
  try {
    const started = Date.now(), props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), ZONE_, 'yyyy-MM-dd');
    const plan = plan_(readRota_(), today), print = fingerprint_(plan);
    const done = JSON.parse(props.getProperty('done') || '{}'), saved = calendars_();
    if (done.print === print && started - done.at < FULL_CHECK_MS_) {
      props.setProperty('checkedAt', String(started));
      return { finished: true, unchanged: true, calendars: Object.keys(saved).length };
    }
    // Consultants with a calendar but no duties left still need their old entries removed.
    const ids = Object.keys(Object.assign({}, saved, plan.people)), late = () => Date.now() - started > RUN_MS_;
    for (const id of ids) {
      if (late()) return { finished: false };
      const person = plan.people[id] || { name: '', weeks: {} };
      if (!saved[id] && !Object.keys(person.weeks).length) continue;
      try { if (!updateCalendar_(id, person, plan, late)) return { finished: false }; }
      catch (e) { if (!e.busy) throw e; Logger.log(e.message); return { finished: false, why: e.message }; }
    }
    props.setProperties({ done: JSON.stringify({ print: print, at: started }), checkedAt: String(started) });
    return { finished: true, calendars: Object.keys(calendars_()).length };
  } finally { lock.releaseLock(); }
}

function readRota_() {
  const r = UrlFetchApp.fetch(ROTA_URL, { method: 'post', contentType: 'text/plain', payload: JSON.stringify({ fn: 'getLatestRotaView', args: [] }), muteHttpExceptions: true });
  let j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) { /* refused below */ }
  const rota = j.ok && j.result;
  // An empty or broken answer must never empty the calendars.
  if (!rota || !rota.meta || !/^\d{4}-\d\d-\d\d$/.test(rota.meta.StartDate || '') || !(rota.weeks || []).length) throw new Error('The rota could not be read (' + r.getResponseCode() + ').');
  return rota;
}

function addDays_(iso, days) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }

// What each calendar should hold: people[id].weeks[weekStart] = title.
// from: earlier entries stay untouched, both finished weeks and weeks of the rota before this one.
function plan_(rota, today) {
  const start = rota.meta.StartDate, people = {};
  let from = start;
  while (addDays_(from, 6) < today) from = addDays_(from, 7);
  rota.weeks.forEach(w => {
    const week = addDays_(start, 7 * (Number(w.weekNo) - 1));
    (w.teams || []).forEach(t => Array.from(new Set(['Team'].concat(t.subTeamNames || [], ['OPD', 'Off-duty', 'Reserve', 'Leave']))).forEach(place => (t[place] || []).forEach(p => {
      if (!p.id) return; // someone from outside, typed by hand
      const person = people[p.id] = people[p.id] || { name: p.name, weeks: {} };
      if (week < from) return;
      const label = place === 'Team' ? 'Inpatient' : place, title = place === 'Leave' ? 'Leave' : label + (t.teamName && t.teamName !== label ? ' – ' + t.teamName : '');
      const now = person.weeks[week] ? person.weeks[week].split(' + ') : [];
      if (now.indexOf(title) < 0) person.weeks[week] = now.concat(title).join(' + ');
    })));
  });
  return { from: from, people: people };
}
function fingerprint_(plan) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(plan), Utilities.Charset.UTF_8));
}

// ---------- one calendar ----------
function calendars_() {
  const all = PropertiesService.getScriptProperties().getProperties(), out = {};
  Object.keys(all).forEach(k => { if (k.indexOf('cal_') === 0) out[k.slice(4)] = JSON.parse(all[k]); });
  return out;
}
function saveCalendar_(id, cal) { PropertiesService.getScriptProperties().setProperty('cal_' + id, JSON.stringify(cal)); }

// Returns false when the time is up.
function updateCalendar_(id, person, plan, late) {
  let cal = calendars_()[id], entries = cal && entries_(cal.id, plan.from);
  if (!entries) { // new, or the calendar was deleted by hand
    if (!Object.keys(person.weeks).length) { PropertiesService.getScriptProperties().deleteProperty('cal_' + id); return true; }
    cal = { id: google_('post', '', { summary: 'CTU Rota – ' + person.name, timeZone: ZONE_ }).id, name: person.name, open: false };
    saveCalendar_(id, cal); entries = [];
  }
  if (!cal.open) { google_('post', '/' + encodeURIComponent(cal.id) + '/acl', { role: 'reader', scope: { type: 'default' } }); cal.open = true; saveCalendar_(id, cal); }
  if (person.name && person.name !== cal.name) { google_('patch', '/' + encodeURIComponent(cal.id), { summary: 'CTU Rota – ' + person.name }); cal.name = person.name; saveCalendar_(id, cal); }

  const base = '/' + encodeURIComponent(cal.id) + '/events', kept = {};
  for (const e of entries) {
    const week = e.start && e.start.date, right = person.weeks[week];
    if (week && week < plan.from) continue;
    if (late()) return false;
    if (!right || kept[week]) { google_('delete', base + '/' + encodeURIComponent(e.id)); continue; }
    kept[week] = true;
    if (e.summary !== right || !e.end || e.end.date !== addDays_(week, 7)) google_('put', base + '/' + encodeURIComponent(e.id), entry_(week, right));
  }
  for (const week of Object.keys(person.weeks).sort()) {
    if (kept[week]) continue;
    if (late()) return false;
    google_('post', base, entry_(week, person.weeks[week]));
  }
  return true;
}
function entry_(week, title) {
  return { summary: title, start: { date: week }, end: { date: addDays_(week, 7) }, transparency: 'transparent', reminders: { useDefault: false, overrides: [] } };
}
// All entries from this week on, or null when the calendar no longer exists.
function entries_(calendarId, from) {
  const out = []; let page = '';
  do {
    const r = google_('get', '/' + encodeURIComponent(calendarId) + '/events?maxResults=2500&singleEvents=true&timeMin=' + encodeURIComponent(from + 'T00:00:00+03:00') + (page ? '&pageToken=' + encodeURIComponent(page) : ''), null, true);
    if (!r) return null;
    out.push.apply(out, r.items || []); page = r.nextPageToken || '';
  } while (page);
  return out;
}
function google_(method, path, body, missingIsNull) {
  const options = { method: method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (body) { options.contentType = 'application/json'; options.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch(API_ + path, options), code = r.getResponseCode(), text = r.getContentText();
  if (code >= 200 && code < 300) return text ? JSON.parse(text) : {};
  if (code === 404 || code === 410) { if (missingIsNull) return null; if (method === 'delete') return {}; }
  let error = {}; try { error = JSON.parse(text).error || {}; } catch (e) { /* no details */ }
  const reason = ((error.errors || [])[0] || {}).reason || '', e = new Error('Google Calendar answered ' + code + ': ' + (error.message || reason));
  e.busy = code === 429 || code >= 500 || /rateLimit|quota|limitExceeded/i.test(reason); // finished on the next run
  throw e;
}

// ---------- links ----------
// ?format=json is read by the rota website. Without it: a page to try the links on a phone.
function doGet(e) {
  const saved = calendars_(), ready = {};
  Object.keys(saved).forEach(id => { if (saved[id].open) ready[id] = saved[id]; });
  if (e && e.parameter && e.parameter.format === 'json') {
    const ids = {}; Object.keys(ready).forEach(id => { ids[id] = ready[id].id; });
    return ContentService.createTextOutput(JSON.stringify({ ok: true, calendars: ids })).setMimeType(ContentService.MimeType.JSON);
  }
  const safe = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const at = Number(PropertiesService.getScriptProperties().getProperty('checkedAt') || 0);
  const rows = Object.keys(ready).map(id => { const l = links_(ready[id].id); return '<h3>' + safe(ready[id].name) + '</h3><p><a target="_top" href="' + safe(l.iphone) + '">iPhone</a> <a target="_top" href="' + safe(l.android) + '">Android or computer</a></p>'; }).join('');
  return HtmlService.createHtmlOutput('<style>body{font:17px system-ui;margin:20px}a{display:inline-block;padding:12px 16px;margin:0 8px 8px 0;border:1px solid #999;border-radius:10px}</style><h2>CTU Rota calendars</h2><p>Last checked: ' + (at ? Utilities.formatDate(new Date(at), ZONE_, 'd MMM yyyy, HH:mm') : 'never') + '</p>' + (rows || '<p>No calendars yet.</p>'))
    .setTitle('CTU Rota calendars').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
function links_(calendarId) {
  return {
    iphone: 'webcal://calendar.google.com/calendar/ical/' + encodeURIComponent(calendarId) + '/public/basic.ics',
    android: 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(calendarId)
  };
}

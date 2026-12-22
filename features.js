// CTU ROTA 3.13 screens: fairness, leave map, holidays, swaps, draft banner and
// comparison, my schedule, calendar file, sharing and backups.
// Loaded after the main script in index.html and builds on its helpers.
// Nothing here assigns weeks; the scheduling engine lives only in the backend.
'use strict';

let insightsSection = 'fairness';
let fullRotaCache = null;          // { versionId, weeks, meta }
let fullRotaPromise = null;
let fairnessView = { team: '', range: 'all', from: '' };
let holidayState = { list: null, loading: false };
let swapState = { list: null, loading: false, preview: {} };
let backupState = { info: null, loading: false, failed: false };
let insightsFailed = '';          // section that could not be loaded
let myScheduleId = safeLocalGet('rotaMyConsultant') || '';
let myScheduleOpen = false;
let swapForm = { a: '', b: '', weekA: '', weekB: '', note: '' };

// ---------- shared helpers ----------
const DAY_MS = 86400000;
function isoUTC_(d) { return d.toISOString().slice(0, 10); }
function addDaysISO_(iso, n) { return isoUTC_(new Date(Date.parse(String(iso).slice(0, 10) + 'T12:00:00Z') + n * DAY_MS)); }
function shortDate_(iso) {
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function rotaWeekStart_(meta, weekNo) { return addDaysISO_(meta.StartDate, 7 * (Number(weekNo) - 1)); }
function weekLabel_(meta, weekNo) {
  const start = rotaWeekStart_(meta, weekNo);
  return 'Week ' + weekNo + ' · ' + shortDate_(start) + ' – ' + shortDate_(addDaysISO_(start, 6));
}
function isUnknownFunction_(err) { return /unknown|not allowed|whitelist|not a (valid|known) function/i.test((err && err.message) || ''); }
function backendHas313_() {
  const v = String((state.app || {}).version || '');
  const m = v.match(/^(\d+)\.(\d+)/);
  return !m || Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 13);
}
function upgradeNotice_() {
  return '<div class="viewNotice dangerText">This needs the 3.13 backend. Paste the new Code.gs into Apps Script and deploy a new version, then reload.</div>';
}

// The whole period, loaded once per official version. Same public data as "View Full 52-Week Rota".
async function loadFullRota_() {
  const id = state.latestVersion && state.latestVersion.VersionID;
  if (!id) return null;
  if (currentFullRota_()) return fullRotaCache;
  if (!fullRotaPromise) {
    fullRotaPromise = call('getLatestRotaView').then(async r => {
      const serverId = (r.meta || {}).VersionID || '';
      fullRotaCache = { versionId: serverId, meta: r.meta, weeks: r.weeks || [] };
      if (serverId !== id) await catchUpWithServer_(r.meta || null);
      return fullRotaCache;
    }).finally(() => { fullRotaPromise = null; });
  }
  return fullRotaPromise;
}
// The rota changed while this page was open: refresh the rest of the page to match.
async function catchUpWithServer_(meta) {
  try { applyStartupPayload_(await callQuiet('getStartupPayload')); saveCurrentStartupCache_(); }
  catch (e) { /* the version below still keeps the screens consistent */ }
  if (((state.latestVersion || {}).VersionID || '') !== ((meta || {}).VersionID || '')) {
    state.latestVersion = meta;
    state.latestRota = { meta: meta, weeks: [], notLoaded: !!meta, viewMode: 'empty' };
  }
  updateVersionLine();
}
// The loaded full rota, only while it matches the official version on screen.
function currentFullRota_() {
  return fullRotaCache && state.latestVersion && fullRotaCache.versionId === state.latestVersion.VersionID ? fullRotaCache : null;
}

// One entry per consultant per week: { weekNo, weekStart, teamId, teamName, id, name, place, manualCover }
function dutyList_(rota) {
  const out = [];
  (rota.weeks || []).forEach(w => (w.teams || []).forEach(t => {
    const places = ['Team'].concat(t.subTeamNames || [], ['OPD', 'Off-duty', 'Reserve', 'Leave']);
    Array.from(new Set(places)).forEach(place => (t[place] || []).forEach(p => out.push({
      weekNo: Number(w.weekNo), weekStart: rotaWeekStart_(rota.meta, w.weekNo), teamId: t.teamId, teamName: t.teamName,
      id: p.id, name: p.name, place: place, manualCover: !!p.manualCover
    })));
  }));
  return out;
}
function isInpatient_(place) { return ['OPD', 'Off-duty', 'Reserve', 'Leave'].indexOf(place) === -1; }
function dutyLabel_(place) { return place === 'Team' ? 'Inpatient' : place; }

// ---------- errors that stay until closed ----------
function showError(message) {
  const old = qs('#errorBox'); if (old) old.remove();
  const box = document.createElement('div');
  box.id = 'errorBox'; box.className = 'errorBox'; box.setAttribute('role', 'alert');
  const draftRelated = /draft/i.test(message) && adminUnlocked && isMainAdmin();
  box.innerHTML = `<p>${esc(message)}</p><div class="btns">${draftRelated ? '<button class="btn" data-act="drafts">Open drafts</button>' : ''}<button class="btn secondary" data-act="close">Close</button></div>`;
  box.addEventListener('click', e => {
    const act = e.target.getAttribute('data-act');
    if (!act) return;
    box.remove();
    if (act === 'drafts') openDrafts();
  });
  document.body.appendChild(box);
}
async function openDrafts() {
  await showTab('admin');
  const panel = qsa('#tab-admin details.adminPanel').find(d => /Versions/.test(d.querySelector('summary').textContent));
  if (panel) { panel.open = true; panel.scrollIntoView({ block: 'start' }); }
}

// ---------- pending draft banner ----------
function renderDraftBanner() {
  const el = qs('#draftBanner'); if (!el) return;
  const drafts = (adminUnlocked && isMainAdmin() ? state.rotaVersions || [] : []).filter(v => v.Status === 'Draft');
  el.classList.toggle('hide', !drafts.length);
  if (!drafts.length) { el.innerHTML = ''; return; }
  el.innerHTML = drafts.slice(0, 3).map(v => `<div class="draftRow"><div><b>Draft ${esc(v.AmendmentNo)} is waiting</b><div class="small">${esc(v.Type || 'Draft')} · not live until you publish it. It can block staffing changes.</div></div><div class="btns"><button class="btn" onclick="compareDraft('${esc(v.VersionID)}')">See changes</button><button class="btn secondary" onclick="openDrafts()">Publish or delete</button></div></div>`).join('');
}

// ---------- draft comparison ----------
async function compareDraft(versionId) {
  if (!backendHas313_()) { showError('Draft comparison needs the 3.13 backend. Deploy the new Code.gs first.'); return; }
  const r = await adminCall('getDraftComparison', versionId);
  let body;
  if (!r.comparable) body = `<p>${esc(r.message)}</p>`;
  else if (!r.changes.length) body = '<p>This draft is identical to the official rota.</p>';
  else {
    const byWeek = {};
    r.changes.forEach(c => (byWeek[c.weekNo] = byWeek[c.weekNo] || []).push(c));
    body = `<p><b>${r.weeksChanged}</b> week(s) change.</p>${r.outdated ? '<p class="dangerText">This draft is outdated and cannot be published. Delete it and create a new one.</p>' : ''}<div class="modalScroll">${Object.keys(byWeek).map(Number).sort((a, b) => a - b).map(w => `<div class="teamblock"><b>Week ${w} · ${esc(shortDate_(byWeek[w][0].weekStart))}</b>${byWeek[w].map(c => `<div class="small">${esc(c.consultant)}: ${esc(dutyLabel_(c.from))} → <b>${esc(dutyLabel_(c.to))}</b></div>`).join('')}</div>`).join('')}</div>`;
  }
  const overlay = openModal_(`<h3>Draft ${esc(r.amendmentNo)} compared with the official rota</h3>${body}<div class="modalActions"><button class="btn secondary" data-act="close">Close</button></div>`);
  overlay.addEventListener('click', e => { if (e.target === overlay || e.target.getAttribute('data-act') === 'close') overlay.remove(); });
}

// ---------- Fairness tab (main admin) ----------
function renderInsights() {
  const el = qs('#tab-insights'); if (!el) return;
  if (!adminUnlocked || !isMainAdmin()) { el.innerHTML = '<div class="card"><h2>Fairness</h2><p class="sub">Sign in as the main admin to see this.</p></div>'; return; }
  const chips = [['fairness', 'Fairness'], ['map', 'Leave map'], ['holidays', 'Holidays'], ['swaps', 'Swaps']]
    .map(([k, label]) => `<button class="btn ${insightsSection === k ? '' : 'secondary'}" onclick="openInsights('${k}')">${label}</button>`).join('');
  const body = insightsFailed === insightsSection ? retryHtml_(`openInsights('${insightsSection}')`) : insightsSection === 'fairness' ? fairnessHtml_() : insightsSection === 'map' ? leaveMapHtml_() : insightsSection === 'holidays' ? holidaysHtml_() : swapsAdminHtml_();
  el.innerHTML = `<div class="card"><div class="btns">${chips}</div></div>${body}`;
}
function retryHtml_(action) {
  return `<div class="card"><p class="muted">This could not be loaded.</p><div class="btns"><button class="btn" onclick="${action}">Try again</button></div></div>`;
}
async function openInsights(section) {
  insightsSection = section; insightsFailed = '';
  renderInsights();
  try {
    if (!state.latestVersion) return;
    if (section === 'fairness' || section === 'holidays' || section === 'map') await loadFullRota_();
    if (section === 'map') await ensureLeaveApprovalDataLoaded();
    if (section === 'holidays' && holidayState.list === null && backendHas313_()) {
      holidayState.list = await adminCall('getHolidays');
    }
    if (section === 'swaps' && backendHas313_()) swapState.list = await adminCall('getSwapRequests');
  } catch (e) { insightsFailed = section; /* the request already showed its own error */ }
  if (currentTab === 'insights' && insightsSection === section) renderInsights();
}

// Counts for one team. duties: from dutyList_. opts: {range:'done'|'planned'|'all', from, today}
function fairnessStats_(duties, teamId, opts) {
  const today = opts.today;
  const rows = duties.filter(d => d.teamId === teamId && !d.manualCover &&
    (!opts.from || d.weekStart >= opts.from) &&
    (opts.range === 'done' ? d.weekStart <= today : opts.range === 'planned' ? d.weekStart > today : true));
  const roles = [], people = {};
  rows.forEach(d => {
    if (isInpatient_(d.place) && roles.indexOf(d.place) === -1) roles.push(d.place);
    const p = people[d.id] || (people[d.id] = { id: d.id, name: d.name, counts: {}, inpatientWeeks: {}, firstWeek: {} });
    p.counts[d.place] = (p.counts[d.place] || 0) + 1;
    if (isInpatient_(d.place)) p.inpatientWeeks[d.weekNo] = d.weekStart;
  });
  const list = Object.keys(people).map(id => {
    const p = people[id];
    const inpatient = roles.reduce((n, r) => n + (p.counts[r] || 0), 0);
    const opd = p.counts.OPD || 0, off = p.counts['Off-duty'] || 0, reserve = p.counts.Reserve || 0, leave = p.counts.Leave || 0;
    const available = inpatient + opd + off + reserve;
    let backToBack = 0, streak = 0, longest = 0, longestFrom = 0;
    Object.keys(p.inpatientWeeks).map(Number).sort((a, b) => a - b).forEach(w => {
      if (p.inpatientWeeks[w - 1]) { backToBack++; streak++; } else streak = 1;
      if (streak > longest) { longest = streak; longestFrom = w - streak + 1; }
    });
    return { id: id, name: p.name, counts: p.counts, inpatient: inpatient, opd: opd, off: off, leave: leave, available: available,
      share: available ? Math.round(100 * inpatient / available) : 0, backToBack: backToBack, longest: longest, longestFrom: longestFrom };
  }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { roles: roles, people: list };
}

function setFairness(key, value) { fairnessView[key] = value; renderInsights(); }
function fairnessHtml_() {
  if (!state.latestVersion) return '<div class="card"><p class="muted">No official rota yet.</p></div>';
  if (!currentFullRota_()) return '<div class="card"><p class="muted">Loading the rota…</p></div>';
  const duties = dutyList_(fullRotaCache), teams = activeTeams().filter(t => duties.some(d => d.teamId === t.TeamID));
  if (!teams.length) return '<div class="card"><p class="muted">No assignments to count.</p></div>';
  if (!teams.some(t => t.TeamID === fairnessView.team)) fairnessView.team = teams[0].TeamID;
  const s = fairnessStats_(duties, fairnessView.team, { range: fairnessView.range, from: fairnessView.from, today: todaySaudiISO_() });
  const head = ['Consultant'].concat(s.roles.map(dutyLabel_), ['OPD', 'Off', 'Leave', 'Inpatient %', 'Back-to-back', 'Longest run']);
  const rows = s.people.map(p => `<tr><td data-label="Consultant"><b>${esc(p.name)}</b></td>${s.roles.map(r => `<td data-label="${esc(dutyLabel_(r))}">${p.counts[r] || 0}</td>`).join('')}<td data-label="OPD">${p.opd}</td><td data-label="Off">${p.off}</td><td data-label="Leave">${p.leave}</td><td data-label="Inpatient share">${p.available ? p.share + '%' : '-'}</td><td data-label="Back-to-back">${p.backToBack}</td><td data-label="Longest run">${p.longest}</td></tr>`).join('');
  const warnings = s.people.filter(p => p.longest >= 3).map(p => `<div class="viewNotice dangerText">${esc(p.name)} has ${p.longest} inpatient weeks in a row from ${esc(weekLabel_(fullRotaCache.meta, p.longestFrom))}.</div>`).join('');
  const opt = (v, label, cur) => `<option value="${esc(v)}"${selAttr(v, cur)}>${esc(label)}</option>`;
  return `<div class="card"><h2>Fairness</h2>
    <div class="row"><div><label>Team</label><select onchange="setFairness('team',this.value)">${teams.map(t => opt(t.TeamID, t.TeamName, fairnessView.team)).join('')}</select></div>
    <div><label>Weeks</label><select onchange="setFairness('range',this.value)">${opt('all', 'Whole period', fairnessView.range)}${opt('done', 'Done so far', fairnessView.range)}${opt('planned', 'Planned ahead', fairnessView.range)}</select></div></div>
    <label>Count from <span class="muted">(optional, for example the date the team changed)</span></label><input type="date" value="${esc(fairnessView.from)}" onchange="setFairness('from',this.value)">
    ${rows ? `<div class="compactWrap"><table class="compactTable"><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${rows}</table></div>` : '<p class="muted">No weeks match this filter.</p>'}
    ${warnings}
    <p class="small muted">Inpatient % is inpatient weeks divided by the weeks the person was available, so leave does not count against anyone. These counts are for review only and do not change how the rota is built.</p></div>`;
}

// ---------- Year leave map ----------
function subTeamActiveOn_(t, iso) {
  const d = v => String(v || '').slice(0, 10);
  return t.TeamType === 'SubTeam' && (!t.SubTeamFrom || iso >= d(t.SubTeamFrom)) &&
    (!t.SubTeamUntil || iso < d(t.SubTeamUntil) || (!!t.SubTeamResumeFrom && iso >= d(t.SubTeamResumeFrom)));
}
function leaveMap_(team, consultants, leaves, meta) {
  const weeks = [];
  for (let n = 1; n <= Number(meta.Weeks || 52); n++) {
    const start = rotaWeekStart_(meta, n), end = addDaysISO_(start, 6);
    const members = consultants.filter(c => c.TeamID === team.TeamID &&
      (!c.ActiveFrom || String(c.ActiveFrom).slice(0, 10) <= end) &&
      (c.InactiveFrom ? String(c.InactiveFrom).slice(0, 10) > end : c.CurrentStatus !== 'Inactive'));
    const off = status => members.filter(c => leaves.some(l => l.ConsultantID === c.ConsultantID && l.Status === status &&
      String(l.StartDate).slice(0, 10) <= end && String(l.EndDate).slice(0, 10) >= start));
    const approved = off('Approved');
    const pending = off('Pending').filter(c => approved.indexOf(c) === -1);
    const needed = subTeamActiveOn_(team, start) ? 2 : 1;
    const available = members.length - approved.length;
    const level = available < needed ? 'critical' : available === needed ? 'red' : available === needed + 1 ? 'amber' : 'green';
    weeks.push({ weekNo: n, start: start, available: available, needed: needed, level: level,
      away: approved.map(c => c.Name), pending: pending.map(c => c.Name) });
  }
  return weeks;
}
function leaveMapHtml_() {
  const meta = state.latestVersion;
  if (!meta) return '<div class="card"><p class="muted">No official rota yet.</p></div>';
  if (!leaveApprovalDataLoaded) return '<div class="card"><p class="muted">Loading leave requests…</p></div>';
  const today = todaySaudiISO_();
  return activeTeams().map(t => {
    const weeks = leaveMap_(t, state.consultants || [], state.adminLeaveRequests || [], meta).filter(w => addDaysISO_(w.start, 6) >= today);
    if (!weeks.length) return '';
    const tight = weeks.filter(w => w.level === 'red' || w.level === 'critical');
    return `<div class="card"><h2>${esc(t.TeamName)} · weeks ahead</h2>
      <div class="leaveMap">${weeks.map(w => `<button class="mapCell ${w.level}${w.pending.length ? ' pending' : ''}" title="${esc(weekLabel_(meta, w.weekNo))}" onclick="showMapWeek('${esc(t.TeamID)}',${w.weekNo})"><b>${w.available}</b><span>${esc(shortDate_(w.start))}</span></button>`).join('')}</div>
      <p class="small muted">The number is how many consultants are available. Green: two or more spare. Amber: one spare. Red: only enough for inpatient. Dark red: inpatient cannot be fully covered. A dashed border means a request is still pending.</p>
      ${tight.length ? `<div class="viewNotice">Tight weeks: ${tight.slice(0, 12).map(w => 'W' + w.weekNo + ' (' + esc(shortDate_(w.start)) + ')').join(', ')}${tight.length > 12 ? '…' : ''}</div>` : '<div class="viewNotice">No week is down to inpatient cover only.</div>'}</div>`;
  }).join('') || '<div class="card"><p class="muted">No upcoming weeks.</p></div>';
}
function showMapWeek(teamId, weekNo) {
  const t = activeTeams().find(x => x.TeamID === teamId);
  const w = leaveMap_(t, state.consultants || [], state.adminLeaveRequests || [], state.latestVersion)[weekNo - 1];
  alertModal(`${weekLabel_(state.latestVersion, weekNo)}\nAvailable: ${w.available} (inpatient needs ${w.needed})\nOn leave: ${w.away.join(', ') || 'none'}\nPending request: ${w.pending.join(', ') || 'none'}`);
}

// ---------- Holidays ----------
function defaultHolidays_(meta) {
  const out = [];
  [['Founding Day', '02-22'], ['Saudi National Day', '09-23']].forEach(([name, md]) => {
    for (let y = Number(String(meta.StartDate).slice(0, 4)); y <= Number(String(meta.EndDate).slice(0, 4)); y++) {
      const date = y + '-' + md;
      if (date >= String(meta.StartDate).slice(0, 10) && date <= String(meta.EndDate).slice(0, 10)) out.push({ name: name, date: date });
    }
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
// For each holiday, who is working that week (inpatient or OPD).
function holidayCoverage_(holidays, duties) {
  const tally = {};
  const rows = holidays.map(h => {
    const inWeek = duties.filter(d => !d.manualCover && d.weekStart <= h.date && addDaysISO_(d.weekStart, 6) >= h.date);
    const working = inWeek.filter(d => isInpatient_(d.place) || d.place === 'OPD');
    inWeek.forEach(d => { tally[d.id] = tally[d.id] || { name: d.name, working: 0, inpatient: 0 }; });
    working.forEach(d => { tally[d.id].working++; if (isInpatient_(d.place)) tally[d.id].inpatient++; });
    return { name: h.name, date: h.date, working: working };
  });
  return { rows: rows, totals: Object.keys(tally).map(id => tally[id]).sort((a, b) => b.inpatient - a.inpatient || String(a.name).localeCompare(String(b.name))) };
}
function holidaysHtml_() {
  if (!backendHas313_()) return `<div class="card"><h2>Holidays</h2>${upgradeNotice_()}</div>`;
  if (!state.latestVersion) return '<div class="card"><p class="muted">No official rota yet.</p></div>';
  if (holidayState.list === null || !currentFullRota_()) return '<div class="card"><p class="muted">Loading holidays…</p></div>';
  const cov = holidayCoverage_(holidayState.list, dutyList_(fullRotaCache));
  return `<div class="card"><h2>Holiday cover</h2>
    ${cov.totals.length ? `<div class="scroll adminTable"><table><tr><th>Consultant</th><th>Holiday weeks on inpatient</th><th>Holiday weeks working</th></tr>${cov.totals.map(t => `<tr><td data-label="Consultant"><b>${esc(t.name)}</b></td><td data-label="Holiday weeks on inpatient">${t.inpatient}</td><td data-label="Holiday weeks working">${t.working}</td></tr>`).join('')}</table></div>` : ''}
    ${cov.rows.map((h, i) => `<div class="teamblock"><b>${esc(h.name)}</b> <span class="small muted">${esc(h.date)}</span><div class="small">${h.working.length ? h.working.map(d => esc(d.name) + ' (' + esc(dutyLabel_(d.place)) + ')').join(', ') : 'No rota week for this date.'}</div><button class="btn secondary" onclick="removeHoliday(${i})">Remove</button></div>`).join('') || '<p class="muted">No holidays saved yet.</p>'}
    <h3>Add a holiday</h3>
    <div class="row"><div><label>Name</label><input id="holidayName" maxlength="60" placeholder="Eid al-Fitr"></div><div><label>Date</label><input type="date" id="holidayDate"></div></div>
    <div class="btns"><button class="btn" onclick="addHoliday()">Add holiday</button><button class="btn secondary" onclick="addNationalHolidays()">Add National and Founding Day</button></div>
    <p class="small muted">Eid dates move each year, so add them yourself. A multi-week holiday needs one entry per week.</p></div>`;
}
async function persistHolidays_(list) {
  const r = await adminCall('saveHolidays', list, holidayState.list);
  holidayState.list = r.holidays; toast(r.message); renderInsights();
}
function addHoliday() {
  const name = (qs('#holidayName').value || '').trim(), date = qs('#holidayDate').value;
  if (!name || !date) { toast('Enter a name and a date.'); return; }
  return persistHolidays_(holidayState.list.concat([{ name: name, date: date }]));
}
function addNationalHolidays() {
  const have = new Set(holidayState.list.map(h => h.date));
  return persistHolidays_(holidayState.list.concat(defaultHolidays_(state.latestVersion).filter(h => !have.has(h.date))));
}
async function removeHoliday(index) {
  const h = holidayState.list[index];
  if (!(await confirmModal(`Remove ${h.name} (${h.date}) from the holiday list?`, 'Remove'))) return;
  return persistHolidays_(holidayState.list.filter((_, i) => i !== index));
}

// ---------- Swaps (admin side) ----------
function swapsAdminHtml_() {
  if (!backendHas313_()) return `<div class="card"><h2>Swaps</h2>${upgradeNotice_()}</div>`;
  if (!state.latestVersion) return '<div class="card"><p class="muted">No official rota yet.</p></div>';
  if (swapState.list === null) return '<div class="card"><p class="muted">Loading swap requests…</p></div>';
  const card = s => {
    const p = swapState.preview[s.SwapID];
    const weeks = 'Week ' + s.WeekA + (s.WeekB ? ' and Week ' + s.WeekB : '');
    return `<div class="teamblock"><b>${esc(s.ConsultantAName)} ⇄ ${esc(s.ConsultantBName)}</b> ${statusPill(s.Status)}<div class="small muted">${esc(weeks)} · sent ${esc(s.SubmittedAt)}</div>${s.Note ? `<div class="small">${esc(s.Note)}</div>` : ''}${s.Status === 'Overwritten' ? '<div class="small dangerText">A later rota change removed this swap. Request it again if it is still needed.</div>' : ''}
      ${p ? `<div class="previewBox">${p.steps.map(x => `<div class="small"><b>Week ${x.weekNo}</b> · ${esc(x.a)}: ${esc(dutyLabel_(x.aFrom))} → ${esc(dutyLabel_(x.aTo))} · ${esc(x.b)}: ${esc(dutyLabel_(x.bFrom))} → ${esc(dutyLabel_(x.bTo))}</div>`).join('')}${p.counts.map(c => `<div class="small">${esc(c.name)}: inpatient weeks ${c.inpatientBefore} → ${c.inpatientAfter}, back-to-back ${c.backToBackBefore} → ${c.backToBackAfter}</div>`).join('')}</div>` : ''}
      ${s.Status === 'Pending' ? `<div class="btns"><button class="btn secondary" onclick="previewSwapReq('${esc(s.SwapID)}')">Preview effect</button><button class="btn ok" onclick="draftSwapReq('${esc(s.SwapID)}')">Approve as draft</button><button class="btn warn" onclick="rejectSwapReq('${esc(s.SwapID)}')">Reject</button></div>` : ''}</div>`;
  };
  return `<div class="card"><h2>Swap requests</h2><p class="sub">Approving creates a draft that changes only the listed week(s). It goes live when you publish it.</p>${swapState.list.map(card).join('') || '<p class="muted">No swap requests.</p>'}</div>
    <div class="card"><h2>New swap</h2>${swapFormHtml_('Create swap request')}</div>`;
}
async function previewSwapReq(id) { swapState.preview[id] = await adminCall('previewSwap', id); renderInsights(); }
async function draftSwapReq(id) {
  if (!(await confirmModal('Create a draft for this swap? Nothing is live until you publish the draft.', 'Create draft'))) return;
  const r = await adminCall('createSwapDraft', id);
  toast(r.message);
  swapState.preview = {};
  await refreshAdminState({ rotaChanged: true, auditChanged: true });
  await openInsights('swaps');
}
async function rejectSwapReq(id) {
  if (!(await confirmModal('Reject this swap request? The rota stays as it is.', 'Reject'))) return;
  toast((await adminCall('rejectSwap', id)).message);
  await openInsights('swaps');
}

// ---------- Swap form (used by consultants and admin) ----------
function swapWeekOptions_(selected) {
  if (!currentFullRota_()) return '';
  const today = todaySaudiISO_();
  return (fullRotaCache.weeks || []).filter(w => rotaWeekStart_(fullRotaCache.meta, w.weekNo) > today)
    .map(w => `<option value="${esc(w.weekNo)}"${selAttr(w.weekNo, selected)}>${esc(weekLabel_(fullRotaCache.meta, w.weekNo))}</option>`).join('');
}
function swapFormHtml_(buttonLabel) {
  if (!currentFullRota_()) return '<div class="btns"><button class="btn secondary" onclick="loadSwapForm()">Choose weeks and consultants</button></div>';
  const people = (state.consultants || []).filter(c => c.CurrentStatus !== 'Inactive');
  const names = sel => '<option value="">—</option>' + people.map(c => `<option value="${esc(c.ConsultantID)}"${selAttr(c.ConsultantID, sel)}>${esc(c.Name)}</option>`).join('');
  return `<div class="row"><div><label>First consultant</label><select onchange="swapForm.a=this.value">${names(swapForm.a)}</select></div><div><label>Second consultant</label><select onchange="swapForm.b=this.value">${names(swapForm.b)}</select></div></div>
    <div class="row"><div><label>Week to swap</label><select onchange="swapForm.weekA=this.value"><option value="">—</option>${swapWeekOptions_(swapForm.weekA)}</select></div><div><label>Second week (optional)</label><select onchange="swapForm.weekB=this.value"><option value="">None</option>${swapWeekOptions_(swapForm.weekB)}</select></div></div>
    <label>Note (optional)</label><input maxlength="300" value="${esc(swapForm.note)}" oninput="swapForm.note=this.value">
    <p class="small muted">The two consultants exchange their duties in each week chosen. To trade weeks, choose both.</p>
    <div class="btns"><button class="btn" onclick="submitSwap()">${esc(buttonLabel)}</button></div>`;
}
async function loadSwapForm() { await loadFullRota_(); renderActiveTab(); }
async function submitSwap() {
  if (!swapForm.a || !swapForm.b || !swapForm.weekA) { toast('Choose both consultants and a week.'); return; }
  const r = await call('submitSwapRequest', { ConsultantAID: swapForm.a, ConsultantBID: swapForm.b, WeekA: swapForm.weekA, WeekB: swapForm.weekB, Note: swapForm.note });
  toast(r.message);
  swapForm = { a: '', b: '', weekA: '', weekB: '', note: '' };
  if (currentTab === 'insights') await openInsights('swaps'); else renderActiveTab();
}

// ---------- My schedule, calendar file, sharing ----------
function mySchedule_(duties, consultantId, today) {
  return duties.filter(d => d.id === consultantId && addDaysISO_(d.weekStart, 6) >= today).sort((a, b) => a.weekNo - b.weekNo);
}
function icsText_(value) { return String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n'); }
function buildIcs_(name, entries, stamp) {
  const day = iso => iso.replace(/-/g, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CTU ROTA//EN', 'CALSCALE:GREGORIAN'];
  entries.forEach(e => lines.push('BEGIN:VEVENT',
    'UID:' + day(e.weekStart) + '-' + e.id + '@ctu-rota',
    'DTSTAMP:' + stamp,
    'DTSTART;VALUE=DATE:' + day(e.weekStart),
    'DTEND;VALUE=DATE:' + day(addDaysISO_(e.weekStart, 7)),
    'SUMMARY:' + icsText_(dutyLabel_(e.place) + ' – ' + e.teamName),
    'DESCRIPTION:' + icsText_(name + ', week ' + e.weekNo),
    'TRANSP:TRANSPARENT', 'END:VEVENT'));
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
function myEntries_() { return mySchedule_(dutyList_(fullRotaCache), myScheduleId, todaySaudiISO_()); }
function myName_() { return ((state.consultants || []).find(c => c.ConsultantID === myScheduleId) || {}).Name || ''; }
function downloadMyCalendar() {
  const entries = myEntries_().filter(e => e.place !== 'Leave');
  if (!entries.length) { toast('No upcoming duties to add.'); return; }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const url = URL.createObjectURL(new Blob([buildIcs_(myName_(), entries, stamp)], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'ctu-rota-' + myName_().replace(/\W+/g, '-').toLowerCase() + '.ics';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function shareText_(text) {
  if (navigator.share) {
    try { await navigator.share({ text: text }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const overlay = openModal_(`<h3>Share</h3><textarea class="shareText" readonly rows="10">${esc(text)}</textarea><div class="modalActions"><button class="btn secondary" data-act="close">Close</button><button class="btn secondary" data-act="copy">Copy</button><a class="btn ok" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(text)}">WhatsApp</a></div>`);
  overlay.addEventListener('click', async e => {
    const act = e.target.getAttribute('data-act');
    if (act === 'copy') {
      try { await navigator.clipboard.writeText(text); toast('Copied.'); }
      catch (_) { overlay.querySelector('textarea').select(); toast('Press and hold the text to copy it.'); }
    }
    if (act === 'close' || e.target === overlay) overlay.remove();
  });
}
function weekShareText_(week, meta) {
  const lines = ['CTU ROTA · ' + weekLabel_(meta, week.weekNo) + (meta.AmendmentNo ? ' · Amendment ' + meta.AmendmentNo : '')];
  (week.teams || []).forEach(t => {
    lines.push('', t.teamName);
    const posts = inpatientPosts_(t);
    Array.from(new Set(posts.concat(['Team', 'OPD', 'Off-duty', 'Reserve', 'Leave']))).forEach(place => {
      if (posts.indexOf(place) !== -1 && !(t[place] || []).length) lines.push(dutyLabel_(place) + ': UNCOVERED');
      if ((t[place] || []).length) lines.push(dutyLabel_(place) + ': ' + t[place].map(p => p.name).join(', '));
    });
  });
  return lines.join('\n');
}
// The inpatient posts a team must fill that week.
function inpatientPosts_(team) { return (team.subTeamNames || []).length ? team.subTeamNames.slice() : ['Team']; }
function thisWeek_() {
  const rota = state.latestRota || {}, meta = rota.meta || state.latestVersion, today = todaySaudiISO_();
  const week = meta && (rota.weeks || []).find(w => rotaWeekStart_(meta, w.weekNo) <= today && addDaysISO_(rotaWeekStart_(meta, w.weekNo), 6) >= today);
  return week ? { week: sanitizePublicRotaWeek_(week), meta: meta } : null;
}
// First thing on the page: who is on inpatient now, and what the chosen consultant is doing.
function todayHtml_() {
  const now = thisWeek_(); if (!now) return '';
  const start = rotaWeekStart_(now.meta, now.week.weekNo);
  let mine = '';
  if (myScheduleId) {
    const duties = mySchedule_(dutyList_(state.latestRota), myScheduleId, todaySaudiISO_());
    const current = duties.find(d => d.weekNo === Number(now.week.weekNo)), next = duties.find(d => d.weekNo > Number(now.week.weekNo) && isInpatient_(d.place));
    if (current) mine = `<div class="todayMine"><b>${esc(myName_())}</b>: ${esc(dutyLabel_(current.place))} this week${next ? ` · next inpatient ${esc(shortDate_(next.weekStart))} (${esc(dutyLabel_(next.place))})` : ''}</div>`;
  }
  return `<div class="card" id="todayCard"><h2>This week</h2><p class="sub">${esc(shortDate_(start))} – ${esc(shortDate_(addDaysISO_(start, 6)))} · on inpatient</p>${mine}
    ${(now.week.teams || []).map(t => `<div class="todayTeam"><b>${esc(t.teamName)}</b><br>${inpatientPosts_(t).map(p => `${p === 'Team' ? '' : esc(p) + ': '}${(t[p] || []).length ? t[p].map(x => esc(x.name)).join(', ') : '<span class="pill bad">Uncovered</span>'}`).join(' · ')}</div>`).join('')}
    <div class="btns"><button class="btn secondary" onclick="shareThisWeek()">Share this week</button></div></div>`;
}
function shareThisWeek() {
  const now = thisWeek_();
  if (!now) { toast('The current week is not loaded. Press Refresh Current Weeks.'); return; }
  return shareText_(weekShareText_(now.week, now.meta) + (startupCacheUsed ? '\n\nFrom a saved copy. It may be out of date.' : ''));
}
function shareMySchedule() {
  const entries = myEntries_().slice(0, 12);
  return shareText_(['My CTU rota · ' + myName_()].concat(entries.map(e => shortDate_(e.weekStart) + ': ' + dutyLabel_(e.place))).join('\n'));
}
async function chooseMySchedule(id) {
  myScheduleId = id; safeLocalSet('rotaMyConsultant', id); myScheduleOpen = !!id;
  if (id) await loadFullRota_();
  renderRota();
}
async function openMySchedule() { myScheduleOpen = true; await loadFullRota_(); renderRota(); }
function myScheduleHtml_() {
  const people = (state.consultants || []).filter(c => c.CurrentStatus !== 'Inactive');
  if (!state.latestVersion || !people.length) return '';
  const current = currentFullRota_();
  let body = '';
  if (myScheduleId && myScheduleOpen && current) {
    const entries = myEntries_();
    body = entries.length
      ? `<div class="btns"><button class="btn blue" onclick="downloadMyCalendar()">Add to phone calendar</button><button class="btn secondary" onclick="shareMySchedule()">Share</button></div><div class="myList">${entries.map(e => `<div class="myRow"><span>${esc(shortDate_(e.weekStart))} – ${esc(shortDate_(addDaysISO_(e.weekStart, 6)))}</span><b>${esc(dutyLabel_(e.place))}</b></div>`).join('')}</div><p class="small muted">The calendar file is a copy. Download it again after the rota changes.</p>`
      : '<p class="muted">No upcoming duties.</p>';
  }
  return `<div class="card" id="myScheduleCard"><h2>My schedule</h2><label>Your name</label><select onchange="chooseMySchedule(this.value)"><option value="">—</option>${people.map(c => `<option value="${esc(c.ConsultantID)}"${selAttr(c.ConsultantID, myScheduleId)}>${esc(c.Name)}</option>`).join('')}</select>
    <div class="btns">${myScheduleId && !(myScheduleOpen && current) ? '<button class="btn" onclick="openMySchedule()">Show my weeks</button>' : ''}</div>${body}</div>`;
}

// ---------- Backups (Setup tab) ----------
function backupHtml_() {
  if (!backendHas313_()) return `<div class="card"><h2>Backups</h2>${upgradeNotice_()}</div>`;
  if (backupState.failed) return `<div class="card"><h2>Backups</h2>${retryHtml_('loadBackupStatus_()')}</div>`;
  const b = backupState.info;
  return `<div class="card"><h2>Backups</h2>${b ? `<p class="sub">Last backup: <b>${esc(b.lastBackupAt || 'none yet')}</b> · Weekly backup: <b>${b.weekly ? 'on' : 'off'}</b></p>${b.overdue ? '<div class="viewNotice dangerText">The weekly backup is overdue. Press Back up now, then run installWeeklyBackup again in the Apps Script editor.</div>' : ''}${b.problem ? `<div class="viewNotice dangerText">Last backup problem: ${esc(b.problem)}</div>` : ''}<p class="small muted">Copies go to the "${esc(b.folder)}" folder in your Google Drive. Copies from the newest ${esc(b.keep)} backup days are kept.${b.weekly ? '' : ' To switch weekly backups on, run installWeeklyBackup once in the Apps Script editor.'}</p>` : '<p class="muted">Loading backup status…</p>'}<div class="btns"><button class="btn" onclick="backupNow()">Back up now</button></div></div>`;
}
async function loadBackupStatus_() {
  if (backupState.loading || !backendHas313_()) return;
  backupState.loading = true; backupState.failed = false;
  try { backupState.info = await adminCall('getBackupStatus'); }
  catch (e) { backupState.failed = true; /* error already shown */ }
  finally { backupState.loading = false; }
  if (currentTab === 'settings') renderSettings();
}
async function backupNow() {
  try { toast((await adminCall('createBackupNow')).message); } catch (e) { /* shown; the reason also appears below */ }
  backupState.info = null; renderSettings();
}

// ---------- labels for screen readers ----------
// Screens are plain HTML strings with "<label>Text</label><input>". Link each pair, and
// name fields in tables after their column.
let fieldSeq = 0;
function linkLabels_(root) {
  root.querySelectorAll('label:not([for])').forEach(label => {
    const field = label.nextElementSibling;
    if (!field || !field.matches('input,select,textarea')) return;
    if (!field.id) field.id = 'field' + (++fieldSeq);
    label.htmlFor = field.id;
  });
  root.querySelectorAll('td[data-label]').forEach(cell => cell.querySelectorAll('input,select,textarea').forEach(field => {
    if (!field.getAttribute('aria-label') && !(field.labels || []).length) field.setAttribute('aria-label', cell.getAttribute('data-label'));
  }));
}

// ---------- hook into the existing screens ----------
(function () {
  const baseActive = renderActiveTab, baseRota = renderRota, baseLeave = renderLeave, baseSettings = renderSettings, baseNav = refreshNav, baseAdmin = renderAdmin;
  renderActiveTab = function () { if (currentTab === 'insights') renderInsights(); else baseActive(); renderDraftBanner(); };
  renderRota = function () {
    baseRota();
    const first = qs('#tab-rota .card');
    if (first) { first.insertAdjacentHTML('beforebegin', todayHtml_()); first.insertAdjacentHTML('beforebegin', myScheduleHtml_()); }
  };
  renderLeave = function () {
    baseLeave();
    if (state.latestVersion && backendHas313_()) qs('#tab-leave').insertAdjacentHTML('beforeend', `<div class="card"><h2>Request a swap</h2><p class="sub">The administrator approves swaps before anything changes.</p>${swapFormHtml_('Send swap request')}</div>`);
  };
  renderAdmin = function () { baseAdmin(); renderDraftBanner(); };
  renderSettings = function () {
    baseSettings();
    if (!adminUnlocked || !isMainAdmin()) return;
    qs('#tab-settings').insertAdjacentHTML('beforeend', backupHtml_());
    if (!backupState.info && !backupState.failed) loadBackupStatus_();
  };
  refreshNav = function () {
    baseNav();
    const btn = document.querySelector('nav button[data-tab="insights"]');
    const allowed = adminUnlocked && !!(state.adminSession || {}).isMainAdmin;
    if (btn) btn.classList.toggle('hide', !allowed);
    if (!allowed) { swapState = { list: null, loading: false, preview: {} }; holidayState = { list: null, loading: false }; backupState = { info: null, loading: false, failed: false }; renderDraftBanner(); }
  };
  const app = qs('#app');
  if (app && window.MutationObserver) {
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; linkLabels_(app); }, 50);
    }).observe(app, { childList: true, subtree: true });
  }
  refreshNav();
  render();
})();

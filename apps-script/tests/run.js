// Offline regression tests for storage safety and the leave-amendment path.
// Usage: TZ=Asia/Riyadh node apps-script/tests/run.js        (all tests)
//        TZ=Asia/Riyadh node apps-script/tests/run.js 1/4    (one of four parts, to run side by side)
'use strict';
const assert = require('assert');
const { createEnv, seed } = require('./harness');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const SA = 'RotaAssignments';

function liveRows(env) {
  const sh = env.__db.getSheetByName(SA);
  const [h, ...rows] = sh.data;
  return rows.filter(r => r.some(v => v !== '' && v !== undefined)).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}
function assignment(versionId, weekNo, place, id) {
  return { VersionID: versionId, WeekNo: weekNo, WeekStart: '2026-07-05', WeekEnd: '2026-07-11', TeamID: 'T1',
    AssignmentPlace: place, ConsultantID: id, Source: 'Auto', Notes: '', PeriodID: 'P1' };
}
function baseEnv() {
  const env = createEnv();
  seed(env, 'Teams', [{ TeamID: 'T1', TeamName: 'Medicine', Active: 'Yes', TeamType: 'SubTeam', SubTeamConfig: 'TCU,EMCU', SubTeamFrom: '' }]);
  seed(env, 'Consultants', ['A', 'B', 'C', 'D'].map(x => ({ ConsultantID: x, Name: x, TeamID: 'T1', CanOffDuty: 'Yes',
    ConsultantType: 'Regular', CurrentStatus: 'Active', ActiveFrom: '2026-01-01', SubTeamAssignment: 'Any' })));
  ['Settings', 'EligibilityHistory', 'LeaveRequests', 'ConflictLog', 'OverrideLog', 'AuditLog', 'AdminUsers'].forEach(n => seed(env, n, []));
  seed(env, 'RotaPeriods', [{ PeriodID: 'P1', PeriodName: '2026/27', Status: 'Active', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 }]);
  seed(env, 'RotaVersions', [
    { VersionID: 'V1', AmendmentNo: 1, Status: 'Archived', PeriodID: 'P1', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 },
    { VersionID: 'V2', AmendmentNo: 2, Status: 'Official', PeriodID: 'P1', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 }]);
  return env;
}

test('U1: removing a version deletes only its rows, even when interleaved with blank spacer rows', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V2', 1, 'TCU', 'B'), assignment('V1', 2, 'OPD', 'C'),
    {}, assignment('V2', 2, 'EMCU', 'D'), assignment('V1', 3, 'Off-duty', 'D')]);
  const removed = env.removeVersionAssignmentsFromLive_('V1');
  assert.strictEqual(removed, 3);
  const rows = liveRows(env);
  assert.deepStrictEqual(rows.map(r => r.VersionID + r.ConsultantID), ['V2B', 'V2D']);
});

test('U1: a Sheets failure part-way never removes rows of other versions', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V2', 1, 'TCU', 'B'), assignment('V1', 2, 'OPD', 'C'),
    assignment('V2', 2, 'EMCU', 'D'), assignment('V1', 3, 'OPD', 'D')]);
  env.__db.writeBudget = 1; // first block delete succeeds, second fails
  assert.throws(() => env.removeVersionAssignmentsFromLive_('V1'), /Simulated/);
  const v2 = liveRows(env).filter(r => r.VersionID === 'V2');
  assert.strictEqual(v2.length, 2, 'official rows must survive');
});

test('U2: an unreadable archive file stops archiving and keeps the stored archive link', () => {
  const env = baseEnv();
  env.__files.OLDARCH = { getId: () => 'OLDARCH' };
  seed(env, 'RotaPeriods', [{ PeriodID: 'P1', PeriodName: '2026/27', Status: 'Active', StartDate: '2026-07-05',
    EndDate: '2027-07-03', Weeks: 52, ArchiveSpreadsheetID: 'OLDARCH', ArchiveSpreadsheetURL: 'u' }]);
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V2', 1, 'TCU', 'B')]);
  env.__openFails = true;
  assert.throws(() => env.archiveVersionAssignments_('V1'), /could not be opened/);
  const period = env.readObjects_('RotaPeriods')[0];
  assert.strictEqual(period.ArchiveSpreadsheetID, 'OLDARCH');
  assert.strictEqual(liveRows(env).length, 2, 'live rows untouched');
  assert.strictEqual(Object.keys(env.__files).filter(k => k.startsWith('ARCH')).length, 0, 'no replacement archive created');
});

test('U2: a period without an archive still gets one created and linked', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V2', 1, 'TCU', 'B')]);
  const r = env.archiveVersionAssignments_('V1');
  assert.strictEqual(r.archived, true);
  assert.ok(env.readObjects_('RotaPeriods')[0].ArchiveSpreadsheetID.startsWith('ARCH'));
  assert.deepStrictEqual(liveRows(env).map(x => x.VersionID), ['V2']);
});

test('Restore: a partially moved version is rebuilt from its complete archive copy', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V1', 2, 'OPD', 'C'), assignment('V2', 1, 'TCU', 'B'), assignment('V1', 3, 'OPD', 'D')]);
  // Simulate: archive written, then deletion interrupted after the bottom block.
  const archive = env.getOrCreatePeriodArchive_('P1');
  const version = env.readObjects_('RotaVersions')[0];
  env.writeArchiveSheet_(archive, env.assignmentArchiveSheetName_(version), liveRows(env).filter(r => r.VersionID === 'V1'));
  env.__db.writeBudget = 1;
  assert.throws(() => env.removeVersionAssignmentsFromLive_('V1'));
  env.__db.writeBudget = Infinity;
  assert.strictEqual(liveRows(env).filter(r => r.VersionID === 'V1').length, 2, 'partial state reproduced');
  const restored = env.restoreVersionAssignmentsToLive_('V1');
  assert.strictEqual(restored.length, 3);
  const v1 = liveRows(env).filter(r => r.VersionID === 'V1').map(r => r.WeekNo).sort();
  assert.deepStrictEqual(v1, [1, 2, 3], 'complete, without duplicates');
  assert.strictEqual(liveRows(env).filter(r => r.VersionID === 'V2').length, 1);
});

test('Migration: archiving history keeps Official/Draft rows exactly and removes only archived versions', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V1', 1, 'TCU', 'A'), assignment('V2', 1, 'TCU', 'B'), assignment('V1', 2, 'OPD', 'C'), assignment('V2', 2, 'OPD', 'D')]);
  const r = env.migrateAssignmentStorage_();
  assert.strictEqual(r.archivedVersions, 1);
  assert.deepStrictEqual(liveRows(env).map(x => x.VersionID + x.ConsultantID), ['V2B', 'V2D']);
});


test('U3: the app has no way to clear the rota history', () => {
  const env = baseEnv();
  seed(env, SA, [assignment('V2', 1, 'TCU', 'B')]);
  env.PropertiesService.getScriptProperties().setProperty('ALLOW_ROTA_RESET', 'YES'); // the old switch does nothing now
  assert.strictEqual(typeof env.resetRotaData, 'undefined');
  const out = JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn: 'resetRotaData', args: ['t', 'RESET ROTA'] }) } }));
  assert.strictEqual(out.ok, false);
  assert.strictEqual(liveRows(env).length, 1);
});

test('End-to-end: approved leave amendment archives the old official, preserves past weeks, recalculates future', () => {
  const env = baseEnv();
  seed(env, 'RotaVersions', [{ VersionID: 'V2', AmendmentNo: 1, Status: 'Official', PeriodID: 'P1', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 }]);
  const base = env.buildRotaRows_({ versionId: 'V2', startDate: env.toDate_('2026-07-05'), weeks: 52, fromWeekNo: 1, previousRows: [], teamIds: ['T1'] });
  seed(env, SA, base.rows.map(r => Object.assign(r, { PeriodID: 'P1' })));
  seed(env, 'LeaveRequests', [{ LeaveID: 'L1', ConsultantID: 'A', TeamID: 'T1', StartDate: '2027-02-07', EndDate: '2027-02-20', Status: 'Approved' }]);
  const result = env.createAmendmentFromDate_('2027-02-07', 'Leave amendment', 'test', null, ['T1'], '2027-02-20');
  assert.strictEqual(result.amendmentCreated, true);
  const versions = env.readObjects_('RotaVersions');
  assert.strictEqual(versions.find(v => v.VersionID === 'V2').Status, 'Archived');
  const newId = result.version.VersionID;
  const live = liveRows(env);
  assert.ok(live.every(r => r.VersionID === newId), 'live sheet holds only the new official version');
  const cutoff = env.getWeekNoForDate_(env.toDate_('2026-07-05'), env.toDate_('2027-02-07'), 52);
  const sig = rows => rows.filter(r => Number(r.WeekNo) < cutoff).map(r => [r.WeekNo, r.AssignmentPlace, r.ConsultantID].join('|')).sort().join(';');
  assert.strictEqual(sig(live), sig(base.rows), 'weeks before the effective week are unchanged');
  const leaveWeeks = live.filter(r => r.ConsultantID === 'A' && Number(r.WeekNo) >= cutoff && Number(r.WeekNo) <= cutoff + 1);
  assert.ok(leaveWeeks.every(r => r.AssignmentPlace === 'Leave'), 'consultant on leave is not rostered');
  for (let w = cutoff; w <= 52; w++) ['TCU', 'EMCU'].forEach(role =>
    assert.ok(live.some(r => Number(r.WeekNo) === w && r.AssignmentPlace === role), `week ${w} ${role} covered`));
  const archived = env.readArchivedAssignments_(env.readObjects_('RotaVersions').find(v => v.VersionID === 'V2'));
  assert.strictEqual(archived.length, base.rows.length, 'old official fully archived');
});

// ---- What-if leave check ----
function whatIfEnv(realAuth) {
  const env = baseEnv();
  if (!realAuth) env.requireLeaveAdmin_ = () => ({ isMainAdmin: true });
  seed(env, 'RotaVersions', [{ VersionID: 'V2', AmendmentNo: 1, Status: 'Official', PeriodID: 'P1', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 }]);
  const base = env.buildRotaRows_({ versionId: 'V2', startDate: env.toDate_('2026-07-05'), weeks: 52, fromWeekNo: 1, previousRows: [], teamIds: ['T1'] });
  seed(env, SA, base.rows.map(r => Object.assign(r, { PeriodID: 'P1' })));
  return env;
}
const snapshot = env => JSON.stringify(Object.keys(env.__db.sheets).sort().map(k => [k, env.__db.sheets[k].data]));

test('What-if: one consultant away -> 3 available, posts covered, nothing written', () => {
  const env = whatIfEnv();
  const before = snapshot(env);
  const r = env.previewLeaveWhatIf('t', { ConsultantID: 'A', StartDate: '2027-02-07', EndDate: '2027-02-20' });
  assert.strictEqual(snapshot(env), before, 'no sheet may change');
  assert.strictEqual(r.whatIf, true);
  const away = r.outlook.weeks.filter(w => w.onLeave.includes('A'));
  assert.strictEqual(away.length, 2);
  assert.ok(away.every(w => w.available === 3 && w.inpatient.length === 2 && !w.uncovered.length));
  assert.ok(r.outlook.lines.some(l => /3 consultants available/.test(l.text)));
  assert.ok(r.outlook.lines.some(l => /A returns in week/.test(l.text)));
  assert.ok(r.preview.length === r.outlook.weeks.length && r.preview.length >= 3, 'preview runs through the return week');
});

test('What-if: second overlapping leave -> only 2 left is called out', () => {
  const env = whatIfEnv();
  seed(env, 'LeaveRequests', [{ LeaveID: 'L1', ConsultantID: 'B', TeamID: 'T1', StartDate: '2027-02-07', EndDate: '2027-02-20', Status: 'Approved' }]);
  const r = env.previewLeaveWhatIf('t', { ConsultantID: 'A', StartDate: '2027-02-07', EndDate: '2027-02-13' });
  const line = r.outlook.lines.find(l => l.tone === 'bad');
  assert.ok(line && /only 2 consultant/.test(line.text), 'two-left warning present');
  assert.ok(r.outlook.lines.some(l => /Back-to-back inpatient/.test(l.text)));
});

test('What-if: dates in already-started weeks or outside the rota change nothing and say so', () => {
  const env = whatIfEnv();
  const past = env.previewLeaveWhatIf('t', { ConsultantID: 'A', StartDate: '2026-07-06', EndDate: '2026-07-08' });
  assert.strictEqual(past.outlook, null); assert.match(past.summary, /already started/);
  const later = env.previewLeaveWhatIf('t', { ConsultantID: 'A', StartDate: '2027-09-01', EndDate: '2027-09-05' });
  assert.strictEqual(later.outlook, null); assert.match(later.summary, /after the current rota/);
  assert.throws(() => env.previewLeaveWhatIf('t', { ConsultantID: 'A', StartDate: '2027-02-10', EndDate: '2027-02-01' }), /before start/);
  assert.throws(() => env.previewLeaveWhatIf('t', { ConsultantID: 'ZZ', StartDate: '2027-02-01', EndDate: '2027-02-02' }), /Select a consultant/);
});

test('What-if result equals what a real approval then publishes', () => {
  const env = whatIfEnv();
  const w = env.previewLeaveWhatIf('t', { ConsultantID: 'C', StartDate: '2027-03-07', EndDate: '2027-03-20' });
  seed(env, 'LeaveRequests', [{ LeaveID: 'L9', ConsultantID: 'C', TeamID: 'T1', StartDate: '2027-03-07', EndDate: '2027-03-20', Status: 'Approved' }]);
  env.createAmendmentFromDate_('2027-03-07', 'Leave amendment', 'test', null, ['T1'], '2027-03-20');
  const live = liveRows(env);
  w.preview.forEach(p => ['TCU', 'EMCU', 'OPD', 'Off-duty', 'Leave'].forEach(place => {
    const real = live.filter(r => Number(r.WeekNo) === p.weekNo && r.AssignmentPlace === place).map(r => r.ConsultantID).sort().join(',');
    assert.strictEqual((p[place] || []).map(x => x.id).sort().join(','), real, `week ${p.weekNo} ${place}`);
  }));
});

test('Leave preview for a real request now carries the same outlook', () => {
  const env = whatIfEnv();
  seed(env, 'LeaveRequests', [{ LeaveID: 'L5', ConsultantID: 'D', TeamID: 'T1', StartDate: '2027-04-04', EndDate: '2027-04-10', Status: 'Pending' }]);
  const r = env.previewLeaveImpact('t', 'L5');
  assert.ok(r.outlook && r.outlook.weeks.some(w => w.onLeave.includes('D')));
  assert.ok(Array.isArray(r.preview) && r.preview.length > 0, 'existing preview field kept');
});

test('API: previewLeaveWhatIf is reachable through doPost and rejects a missing session', () => {
  const env = baseEnv();
  const out = JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn: 'previewLeaveWhatIf', args: ['', { ConsultantID: 'A', StartDate: '2027-02-07', EndDate: '2027-02-08' }] }) } }));
  assert.strictEqual(out.ok, false); assert.match(out.error, /sign in again/i);
});

// ---- Request-scoped read memo (performance) ----
const vm = require('vm');
const fs = require('fs');
const CODE = fs.readFileSync(require('path').join(__dirname, '..', 'Code.gs'), 'utf8');

function apiEnv(memoOn) {
  const env = whatIfEnv(true); // real permission checks through the API
  env.READ_MEMO_ENABLED_ = memoOn;
  seed(env, 'AdminUsers', [{ UserID: 'ADM1', Username: 'tester', Name: 'Admin', PINHash: env.hashPin_('246810', 'salt'), PINSalt: 'salt', AuthVersion: 1, Role: 'MainAdmin', TeamID: 'ALL', Active: 'Yes' }]);
  return env;
}
function apiSequence(env) {
  const log = [];
  const api = (fn, args) => { const out = JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn, args }) } })); log.push([fn, out]); return out.result || {}; };
  api('getStartupPayload', []);
  const t = api('loginAdmin', ['tester', '246810']).sessionToken;
  api('getAdminData', [t, 'full']); api('getAdminLeaveData', [t]); api('getRotaWeekTeamView', [t, 40, 'T1']);
  const l1 = api('submitLeaveRequest', [{ ConsultantID: 'A', StartDate: '2027-02-07', EndDate: '2027-02-20', Note: '' }]).leave.LeaveID;
  api('previewLeaveImpact', [t, l1]); api('approveLeave', [t, l1, '']);
  api('previewLeaveWhatIf', [t, { ConsultantID: 'B', StartDate: '2027-03-07', EndDate: '2027-03-13' }]);
  const approved = env.readObjects_('LeaveRequests').find(l => l.Status === 'Approved');
  api('amendApprovedLeave', [t, approved.LeaveID, '2027-02-07', '2027-02-27', 'extended']);
  const current = env.readObjects_('LeaveRequests').find(l => l.Status === 'Approved');
  api('cancelApprovedLeave', [t, current.LeaveID, 'cancelled']);
  api('rearrangeTeamRota', [t, { teamId: 'T1', weekNo: 45 }]);
  const draft = env.readObjects_('RotaVersions').find(v => v.Status === 'Draft');
  api('publishDraftRota', [t, draft.VersionID]);
  api('getStartupPayload', []); api('getAdminData', [t, 'full']);
  return { log, t };
}
const normalise = x => JSON.stringify(x).replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/g, 'TS');
const dbSnapshot = env => normalise(Object.keys(env.__db.sheets).sort().map(k => [k, env.__db.sheets[k].data]));

test('Read memo: every API response and the final database are identical with the memo on and off', () => {
  const on = apiEnv(true), off = apiEnv(false);
  const a = apiSequence(on), b = apiSequence(off);
  assert.ok(a.log.every(([fn, out]) => out.ok), 'sequence runs without errors: ' + a.log.filter(x => !x[1].ok).map(x => x[0] + ': ' + x[1].error).join('; '));
  a.log.forEach((x, i) => assert.strictEqual(normalise(x), normalise(b.log[i]), 'response differs for ' + x[0]));
  assert.strictEqual(dbSnapshot(on), dbSnapshot(off));
  assert.strictEqual(on.readObjects_('RotaVersions').filter(v => v.Status === 'Official').length, 1, 'exactly one official rota');
});

test('Read memo: fewer Sheets reads for the same work', () => {
  const count = memoOn => {
    const env = apiEnv(memoOn); let reads = 0;
    Object.values(env.__db.sheets).forEach(sh => { const orig = sh.getDataRange.bind(sh); sh.getDataRange = () => { reads++; return orig(); }; });
    apiSequence(env); return reads;
  };
  const withMemo = count(true), without = count(false);
  assert.ok(withMemo < without * 0.8, `expected a clear reduction, got ${withMemo} vs ${without}`);
});

test('Read memo: data read before the lock is never reused after the lock is taken', () => {
  const sites = CODE.match(/\.waitLock\([^)]*\);[^\n]*/g) || [];
  assert.ok(sites.length >= 20);
  sites.forEach(line => assert.ok(/resetReadMemo_\(\);/.test(line), 'lock without memo reset: ' + line));
  const env = baseEnv();
  const out = vm.runInContext(`(function () {
    ADMIN_READ_MEMO_ = Object.create(null);
    const before = readObjects_('Teams')[0].TeamName;
    __db.getSheetByName('Teams').data[1][1] = 'Renamed elsewhere';        // another request wrote meanwhile
    const cached = readObjects_('Teams')[0].TeamName;
    resetReadMemo_();                                                      // what happens on waitLock
    const fresh = readObjects_('Teams')[0].TeamName;
    const rows = readObjects_('Teams'); rows[0].TeamName = 'mutated by caller';
    const untouched = readObjects_('Teams')[0].TeamName;
    ADMIN_READ_MEMO_ = null;
    return { before, cached, fresh, untouched };
  })()`, env);
  assert.strictEqual(JSON.stringify(out), JSON.stringify({ before: 'Medicine', cached: 'Medicine', fresh: 'Renamed elsewhere', untouched: 'Renamed elsewhere' }));
});

test('Schema check: skipped while the setup flag is valid, forced again by Safe Repair', () => {
  const env = apiEnv(true);
  const { t } = apiSequence(env);
  // Remove a column behind the app's back; a normal request trusts the flag...
  const sh = env.__db.getSheetByName('Teams'); const col = sh.data[0].indexOf('OneConsultantPriority');
  sh.data.forEach(r => r.splice(col, 1));
  const normal = JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn: 'getAdminData', args: [t, 'dashboard'] }) } }));
  assert.strictEqual(normal.ok, true);
  assert.strictEqual(sh.data[0].indexOf('OneConsultantPriority'), -1, 'no repair during a normal request');
  // ...and Safe Repair restores it.
  const repair = JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn: 'setupDatabaseAdmin', args: [t] }) } }));
  assert.strictEqual(repair.ok, true, repair.error);
  assert.notStrictEqual(sh.data[0].indexOf('OneConsultantPriority'), -1, 'Safe Repair adds the missing column back');
});

// ---- 3.13: swaps, draft comparison, holidays, PIN, backups, public payload ----
function api(env, fn, args) { return JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn, args }) } })); }
function signedIn() {
  const env = apiEnv(true);
  const token = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken;
  return { env, t: token };
}
function findSwap(env, weekNo) {
  const rows = liveRows(env).filter(r => Number(r.WeekNo) === weekNo);
  const a = rows.find(r => r.AssignmentPlace === 'TCU'), b = rows.find(r => r.AssignmentPlace === 'OPD');
  return { ConsultantAID: a.ConsultantID, ConsultantBID: b.ConsultantID, WeekA: weekNo };
}
const placeMap = (rows) => rows.map(r => [r.WeekNo, r.AssignmentPlace, r.ConsultantID].join('|')).sort();

test('Swap: request -> preview -> draft changes only the two cells -> publish', () => {
  const { env, t } = signedIn();
  const before = liveRows(env).filter(r => r.VersionID === 'V2');
  assert.strictEqual(api(env, 'submitSwapRequest', [findSwap(env, 40)]).ok, true);
  const swap = api(env, 'getSwapRequests', [t]).result[0];
  assert.strictEqual(swap.Status, 'Pending');
  const preview = api(env, 'previewSwap', [t, swap.SwapID]).result;
  assert.strictEqual(preview.steps[0].aFrom, 'TCU'); assert.strictEqual(preview.steps[0].aTo, 'OPD');
  assert.strictEqual(env.readObjects_('RotaVersions').length, 1, 'preview writes nothing');
  const made = api(env, 'createSwapDraft', [t, swap.SwapID]);
  assert.strictEqual(made.ok, true, made.error);
  assert.deepStrictEqual(placeMap(liveRows(env).filter(r => r.VersionID === 'V2')), placeMap(before), 'official untouched');
  const draft = liveRows(env).filter(r => r.VersionID === made.result.versionId);
  assert.strictEqual(draft.length, before.length);
  const diff = api(env, 'getDraftComparison', [t, made.result.versionId]).result;
  assert.strictEqual(diff.changes.length, 2); assert.strictEqual(diff.weeksChanged, 1);
  assert.strictEqual(api(env, 'getSwapRequests', [t]).result[0].Status, 'Drafted');
  assert.strictEqual(api(env, 'publishDraftRota', [t, made.result.versionId]).ok, true);
  assert.strictEqual(api(env, 'getSwapRequests', [t]).result[0].Status, 'Published');
});

test('Swap: a deleted draft returns the request to Pending; a second draft is refused', () => {
  const { env, t } = signedIn();
  api(env, 'submitSwapRequest', [findSwap(env, 40)]);
  api(env, 'submitSwapRequest', [findSwap(env, 41)]);
  const [x, y] = api(env, 'getSwapRequests', [t]).result;
  const made = api(env, 'createSwapDraft', [t, x.SwapID]).result;
  assert.match(api(env, 'createSwapDraft', [t, y.SwapID]).error, /draft is already waiting/);
  api(env, 'deleteDraftRota', [t, made.versionId]);
  assert.ok(api(env, 'getSwapRequests', [t]).result.every(s => s.Status === 'Pending'));
  assert.strictEqual(api(env, 'rejectSwap', [t, y.SwapID]).ok, true);
  assert.match(api(env, 'createSwapDraft', [t, y.SwapID]).error, /already Rejected/);
});

test('Swap: past weeks, leave, sub-team restriction and missing sign-in are refused', () => {
  const { env, t } = signedIn();
  assert.match(api(env, 'submitSwapRequest', [findSwap(env, 3)]).error, /already started/);
  const req = findSwap(env, 40);
  const start = env.iso_(env.addDays_(env.toDate_('2026-07-05'), 39 * 7));
  env.appendObject_('LeaveRequests', { LeaveID: 'L9', ConsultantID: req.ConsultantBID, TeamID: 'T1', StartDate: start, EndDate: start, Status: 'Approved' });
  assert.match(api(env, 'submitSwapRequest', [req]).error, /on leave/);
  const other = findSwap(env, 42); // B takes TCU, but B may only cover EMCU
  env.updateRow_('Consultants', 'ConsultantID', other.ConsultantBID, { SubTeamAssignment: 'SubTeam2' });
  assert.match(api(env, 'submitSwapRequest', [other]).error, /not assigned to cover TCU/);
  assert.strictEqual(env.__db.getSheetByName('SwapRequests') ? env.readObjects_('SwapRequests').length : 0, 0);
  ['getSwapRequests', 'getHolidays', 'saveHolidays', 'createBackupNow', 'getBackupStatus', 'getDraftComparison', 'previewSwap', 'createSwapDraft', 'rejectSwap']
    .forEach(fn => assert.match(api(env, fn, ['', 'x']).error, /sign in again/i, fn + ' must require sign-in'));
  assert.strictEqual(api(env, 'runWeeklyBackup', []).ok, false, 'trigger function is not public');
  assert.strictEqual(api(env, 'installWeeklyBackup', []).ok, false);
});

function publishSwap(env, t, req) {
  const sent = api(env, 'submitSwapRequest', [req]); assert.strictEqual(sent.ok, true, sent.error);
  const swap = api(env, 'getSwapRequests', [t]).result.find(s => s.Status === 'Pending');
  const made = api(env, 'createSwapDraft', [t, swap.SwapID]); assert.strictEqual(made.ok, true, made.error);
  const done = api(env, 'publishDraftRota', [t, made.result.versionId]); assert.strictEqual(done.ok, true, done.error);
  return { swapId: swap.SwapID, versionId: made.result.versionId, result: done.result };
}
const swapStatus = (env, t, id) => api(env, 'getSwapRequests', [t]).result.find(s => s.SwapID === id).Status;
const weekISO = (env, weekNo) => env.iso_(env.addDays_(env.toDate_('2026-07-05'), (weekNo - 1) * 7));
function approveLeaveIn(env, t, id, weekNo) {
  const day = weekISO(env, weekNo), sent = api(env, 'submitLeaveRequest', [{ ConsultantID: id, StartDate: day, EndDate: day }]);
  assert.strictEqual(sent.ok, true, sent.error);
  const out = api(env, 'approveLeave', [t, sent.result.leave.LeaveID, '']); assert.strictEqual(out.ok, true, out.error);
  return out.result;
}

test('Swap: a duplicate open request is refused, in either order', () => {
  const { env, t } = signedIn(), req = findSwap(env, 40);
  assert.strictEqual(api(env, 'submitSwapRequest', [req]).ok, true);
  const flipped = { ConsultantAID: req.ConsultantBID, ConsultantBID: req.ConsultantAID, WeekA: 41, WeekB: 40 };
  assert.match(api(env, 'submitSwapRequest', [req]).error, /already waiting/);
  const rows = liveRows(env), place = id => rows.find(r => Number(r.WeekNo) === 41 && r.ConsultantID === id).AssignmentPlace;
  if (place(req.ConsultantAID) !== place(req.ConsultantBID)) assert.ok(api(env, 'submitSwapRequest', [flipped]).error);
  assert.match(api(env, 'submitSwapRequest', [Object.assign({}, flipped, { WeekA: 40, WeekB: '' })]).error, /already waiting/);
  api(env, 'createSwapDraft', [t, api(env, 'getSwapRequests', [t]).result[0].SwapID]);
  assert.match(api(env, 'submitSwapRequest', [req]).error, /already waiting/);
});

test('Swap: a request is refused at preview and approval once the duties have changed', () => {
  const { env, t } = signedIn(), rows = liveRows(env).filter(r => Number(r.WeekNo) === 40);
  const at = place => rows.find(r => r.AssignmentPlace === place).ConsultantID;
  publishSwap(env, t, { ConsultantAID: at('TCU'), ConsultantBID: at('EMCU'), WeekA: 40 }); // changes both
  const stale = findSwap(env, 40); // TCU <-> OPD
  assert.strictEqual(api(env, 'submitSwapRequest', [stale]).ok, true);
  const staleId = api(env, 'getSwapRequests', [t]).result.find(s => s.Status === 'Pending').SwapID;
  const emcu = liveRows(env).filter(r => Number(r.WeekNo) === 40).find(r => r.AssignmentPlace === 'EMCU' && r.VersionID === env.getLatestVersion_().VersionID).ConsultantID;
  assert.strictEqual(api(env, 'submitSwapRequest', [{ ConsultantAID: stale.ConsultantAID, ConsultantBID: emcu, WeekA: 40 }]).ok, true);
  const other = api(env, 'getSwapRequests', [t]).result.find(s => s.Status === 'Pending' && s.SwapID !== staleId);
  const made = api(env, 'createSwapDraft', [t, other.SwapID]); assert.strictEqual(made.ok, true, made.error);
  assert.strictEqual(api(env, 'publishDraftRota', [t, made.result.versionId]).ok, true);
  assert.match(api(env, 'previewSwap', [t, staleId]).error, /rota changed after/);
  assert.match(api(env, 'createSwapDraft', [t, staleId]).error, /rota changed after/);
});

test('Swap: Off-duty rules match Manual Edit, and inactive consultants are refused', () => {
  const { env, t } = signedIn();
  const base = liveRows(env).filter(r => r.VersionID === 'V2');
  const offIn = w => (base.find(r => Number(r.WeekNo) === w && r.AssignmentPlace === 'Off-duty') || {}).ConsultantID;
  let gap = 0, fair = null;
  for (let w = 28; w <= 50; w++) {
    if (!offIn(w)) continue;
    base.filter(r => Number(r.WeekNo) === w && r.AssignmentPlace === 'OPD').forEach(r => {
      const req = { ConsultantAID: offIn(w), ConsultantBID: r.ConsultantID, WeekA: w };
      const near = [w - 2, w - 1, w + 1, w + 2].some(x => offIn(x) === r.ConsultantID);
      if (near) { gap++; assert.match(api(env, 'submitSwapRequest', [req]).error, /three weeks between/); }
      else fair = req;
    });
  }
  assert.ok(gap > 0, 'seed rota must contain a too-close case');
  // First week back from leave, eligibility and inactivity, on a pair checked directly.
  const person = { Name: 'X', ConsultantID: 'X', CanOffDuty: 'Yes' }, row = (w, p) => ({ ConsultantID: 'X', WeekNo: w, AssignmentPlace: p });
  assert.throws(() => env.assertSwapOffDutyAllowed_([row(9, 'Leave'), row(10, 'Off-duty')], person, 10, '2026-09-06'), /returns from leave in Week 37/);
  assert.throws(() => env.assertSwapOffDutyAllowed_([row(10, 'Off-duty')], Object.assign({}, person, { CanOffDuty: 'No' }), 10, '2026-09-06'), /not eligible/);
  env.assertSwapOffDutyAllowed_([row(7, 'Off-duty'), row(10, 'Off-duty'), row(13, 'Off-duty')], person, 10, '2026-09-06'); // exactly three weeks is fine
  if (fair) assert.strictEqual(api(env, 'submitSwapRequest', [fair]).ok, true);
  const req = findSwap(env, 44);
  env.updateRow_('Consultants', 'ConsultantID', req.ConsultantBID, { InactiveFrom: weekISO(env, 42) });
  assert.match(api(env, 'submitSwapRequest', [req]).error, /not active/);
  assert.ok(t);
});

test('Swap: a later leave approval names the swap it removed and marks it Overwritten', () => {
  let lost = 0, kept = 0;
  for (let week = 30; week <= 38; week += 2) ['A', 'B', 'C', 'D'].forEach(id => {
    const { env, t } = signedIn(), req = findSwap(env, 40), done = publishSwap(env, t, req);
    assert.strictEqual(done.result.swapWarning, '');
    assert.strictEqual(swapStatus(env, t, done.swapId), 'Published');
    const out = approveLeaveIn(env, t, id, week), latest = env.getLatestVersion_().VersionID;
    const place = who => liveRows(env).find(r => r.VersionID === latest && Number(r.WeekNo) === 40 && r.ConsultantID === who).AssignmentPlace;
    if (place(req.ConsultantAID) === 'OPD' && place(req.ConsultantBID) === 'TCU') {
      kept++; assert.strictEqual(out.swapWarning, ''); assert.strictEqual(swapStatus(env, t, done.swapId), 'Published');
    } else {
      lost++; assert.match(out.swapWarning, /Week 15.*Overwritten/); assert.strictEqual(swapStatus(env, t, done.swapId), 'Overwritten');
    }
  });
  assert.ok(lost > 0, 'at least one case must actually lose the swap');
});
test('Swap: leave after the swapped week leaves the swap alone, with no warning', () => {
  const { env, t } = signedIn(), done = publishSwap(env, t, findSwap(env, 40));
  assert.strictEqual(approveLeaveIn(env, t, 'A', 45).swapWarning, '');
  assert.strictEqual(swapStatus(env, t, done.swapId), 'Published');
});

test('Swap: restoring the earlier version marks the swap Overwritten', () => {
  const { env, t } = signedIn(), done = publishSwap(env, t, findSwap(env, 40));
  const back = api(env, 'restoreRotaVersion', [t, 'V2', 'test']); assert.strictEqual(back.ok, true, back.error);
  assert.strictEqual(swapStatus(env, t, done.swapId), 'Overwritten');
});

test('Swap: a draft whose week has started cannot be published', () => {
  let { env, t } = signedIn(); const before = placeMap(liveRows(env).filter(r => r.VersionID === 'V2'));
  api(env, 'submitSwapRequest', [findSwap(env, 40)]);
  const made = api(env, 'createSwapDraft', [t, api(env, 'getSwapRequests', [t]).result[0].SwapID]).result;
  env.__setNow(weekISO(env, 40) + 'T09:00:00+03:00');
  t = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken;
  assert.match(api(env, 'publishDraftRota', [t, made.versionId]).error, /already started/);
  assert.strictEqual(env.getLatestVersion_().VersionID, 'V2');
  assert.deepStrictEqual(placeMap(liveRows(env).filter(r => r.VersionID === 'V2')), before);
});

test('Swap: existing rota warnings are carried to the swap version', () => {
  const { env, t } = signedIn();
  env.appendConflicts_('V2', [{ WeekNo: 33, WeekStart: weekISO(env, 33), TeamID: 'T1', Level: 'Red', Rule: 'TEST_RULE', Message: 'uncovered' }]);
  const done = publishSwap(env, t, findSwap(env, 40));
  assert.strictEqual(env.readObjects_('ConflictLog').filter(c => c.VersionID === done.versionId && c.Rule === 'TEST_RULE').length, 1);
});

test('Swap: a failed approval leaves no draft, and the request stays Pending', () => {
  const { env, t } = signedIn();
  api(env, 'submitSwapRequest', [findSwap(env, 40)]);
  const id = api(env, 'getSwapRequests', [t]).result[0].SwapID, real = env.appendConflicts_;
  env.appendConflicts_ = () => { throw new Error('Simulated failure'); };
  assert.match(api(env, 'createSwapDraft', [t, id]).error, /Simulated failure/);
  env.appendConflicts_ = real;
  assert.ok(env.readObjects_('RotaVersions').every(v => v.Status !== 'Draft'));
  assert.strictEqual(swapStatus(env, t, id), 'Pending');
  assert.strictEqual(api(env, 'createSwapDraft', [t, id]).ok, true);
});

test('Notes: text that looks like a formula stays text, also after later updates and in archives', () => {
  const env = signedIn().env, note = '=JOIN(",",AdminUsers!A1:Z9)';
  const send = (fn, args) => JSON.parse(env.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }));
  ['=1+1', '+1+1', '-1+1', '@x', note, 'ordinary note'].forEach((text, i) => {
    const day = '2027-0' + (i + 1) + '-10';
    const sent = send('submitLeaveRequest', [{ ConsultantID: 'A', StartDate: '2028' + day.slice(4), EndDate: '2028' + day.slice(4), Note: text }]);
    assert.strictEqual(sent.ok, true, sent.error);
    const id = sent.result.leave.LeaveID;
    env.updateRow_('LeaveRequests', 'LeaveID', id, { AdminNote: text }); // rewrites the whole row
    const row = env.readObjects_('LeaveRequests').find(l => l.LeaveID === id);
    assert.deepStrictEqual([row.UserNote, row.AdminNote], [text, text]);
  });
  const archive = env.SpreadsheetApp.create('x');
  env.writeArchiveSheet_(archive, 'S', [{ VersionID: 'V1', Notes: note }]);
  assert.ok(archive.getSheetByName('S').data[1].includes(note));
});

test('Swap: a formula-like public note stays text', () => {
  const { env, t } = signedIn();
  api(env, 'submitSwapRequest', [Object.assign(findSwap(env, 40), { Note: '=1+1' })]);
  assert.strictEqual(api(env, 'getSwapRequests', [t]).result[0].Note, '=1+1');
});

test('Website: every offline file exists and is requested with the same version', () => {
  const root = require('path').join(__dirname, '..', '..'), read = f => fs.readFileSync(require('path').join(root, f), 'utf8');
  const shell = [...read('sw.js').matchAll(/^  '\.\/([^']+)'/gm)].map(m => m[1]), page = read('index.html');
  assert.ok(shell.length >= 5);
  shell.forEach(f => { assert.ok(fs.statSync(require('path').join(root, f.split('?')[0])).size < 200000, f + ' is too large'); assert.ok(page.includes(f), f); });
});

test('Website: shared week text says when inpatient is uncovered', () => {
  const f = featureFns(), p = n => [{ id: n, name: n }];
  const text = f.weekShareText_({ weekNo: 1, teams: [{ teamName: 'M', subTeamNames: ['TCU', 'EMCU'], TCU: p('A'), EMCU: [], OPD: p('B'), Reserve: p('C') }, { teamName: 'S', Team: [] }] }, { StartDate: '2026-07-05', AmendmentNo: 4 });
  ['TCU: A', 'EMCU: UNCOVERED', 'Reserve: C', 'Inpatient: UNCOVERED', 'Amendment 4'].forEach(x => assert.ok(text.includes(x), x));
});

test('Staging: refuses a spreadsheet not named STAGING, and drops links to live files before any write', () => {
  const path = require('path'), dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'staging-'));
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'tools', 'make-staging.js'), dir]);
  const env = createEnv(path.join(dir, 'Code-staging.gs')), source = apiEnv(true);
  Object.keys(source.__db.sheets).forEach(name => { env.__db.insertSheet(name).data = JSON.parse(JSON.stringify(source.__db.sheets[name].data)); });
  const live = { getId: () => 'LIVEARCH', getSheetByName() { throw new Error('live archive touched'); }, insertSheet() { throw new Error('live archive touched'); } };
  env.__files.LIVEARCH = live;
  env.updateRow_('RotaPeriods', 'PeriodID', 'P1', { ArchiveSpreadsheetID: 'LIVEARCH', ArchiveSpreadsheetURL: 'u' });
  env.updateSetting_('CurrentExportDocId', 'LIVEDOC');
  const before = snapshot(env);
  assert.match(api(env, 'getStartupPayload', []).error, /not named STAGING/);
  assert.throws(() => env.runWeeklyBackup(), /not named STAGING/);
  assert.throws(() => env.makeBackup_(), /not named STAGING/);
  assert.strictEqual(snapshot(env), before);
  env.__db.name = 'CTU ROTA STAGING';
  const t = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken;
  assert.strictEqual(env.getSetting_('CurrentExportDocId', ''), '');
  publishSwap(env, t, findSwap(env, 40)); // archives the old version
  const archive = env.readObjects_('RotaPeriods')[0].ArchiveSpreadsheetID;
  assert.ok(archive && archive !== 'LIVEARCH');
  assert.match(env.__files[archive].name, /STAGING/);
  assert.strictEqual(api(env, 'createBackupNow', [t]).ok, true);
  assert.deepStrictEqual(Object.keys(env.__folders), ['CTU ROTA STAGING Backups']);
  fs.rmSync(dir, { recursive: true });
});

test('Website: index.html and features.js never declare the same function', () => {
  const read = f => fs.readFileSync(require('path').join(__dirname, '..', '..', f), 'utf8');
  const names = f => new Set([...read(f).matchAll(/^(?:async )?function (\w+)/gm)].map(m => m[1]));
  const page = names('index.html');
  assert.ok(page.size > 50);
  assert.deepStrictEqual([...names('features.js')].filter(n => page.has(n)), []);
});

test('Website: closing a reason box never carries on with the action', () => {
  const page = fs.readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.ok(!/await promptModal\([^\n]*?\)\)\s*\|\|\s*''/.test(page), 'Cancel must not be read as an empty reason');
});

test('Holidays: saved, sorted, validated', () => {
  const { env, t } = signedIn();
  assert.strictEqual(api(env, 'saveHolidays', [t, [{ name: 'National Day', date: '2027-09-23' }, { name: 'Founding', date: '2027-02-22' }]]).ok, true);
  assert.deepStrictEqual(api(env, 'getHolidays', [t]).result.map(h => h.date), ['2027-02-22', '2027-09-23']);
  assert.match(api(env, 'saveHolidays', [t, [{ name: '', date: 'x' }]]).error, /name and a valid date/);
});

test('PIN: weak new PINs are refused, the existing PIN still signs in', () => {
  const { env, t } = signedIn();
  ['1234', '111111', '123456', '987654'].forEach(pin => assert.strictEqual(api(env, 'updateAdminPin', [t, pin]).ok, false, pin));
  assert.strictEqual(api(env, 'loginAdmin', ['tester', '246810']).ok, true);
  assert.strictEqual(api(env, 'updateAdminPin', [t, '582914']).ok, true);
});

test('Backup: 8 backup days are kept, and repeated backups in one day never push out older days', () => {
  const { env, t } = signedIn(), day = n => '2026-12-' + String(n).padStart(2, '0');
  for (let d = 1; d <= 10; d++) { env.__setNow(day(d) + 'T03:00:00+03:00'); env.makeBackup_(); }
  const folder = env.__folders['CTU ROTA Backups'], left = () => folder.files.filter(f => !f.trashed).map(f => f.name.slice(21));
  assert.deepStrictEqual(left().map(n => n.slice(0, 10)), [3, 4, 5, 6, 7, 8, 9, 10].map(day));
  for (let m = 10; m < 30; m++) { env.__setNow(day(10) + 'T04:' + m + ':00+03:00'); env.makeBackup_(); }
  assert.strictEqual(left().length, 9, 'first and last copy of the day, plus seven older days');
  assert.ok(left().includes('2026-12-10 03:00') && left().includes('2026-12-10 04:29') && left().some(n => n.startsWith(day(3))));
  assert.ok(t);
});

test('Backup: a failure is reported in Setup, a partial one still counts the database copy', () => {
  const { env, t } = signedIn(), status = () => api(env, 'getBackupStatus', [t]).result;
  env.updateRow_('RotaPeriods', 'PeriodID', 'P1', { ArchiveSpreadsheetID: 'ARCH' });
  env.__copyFails = 'ARCH';
  assert.strictEqual(api(env, 'createBackupNow', [t]).ok, true);
  assert.match(status().problem, /archive was not copied/); assert.strictEqual(status().lastBackupAt, '2026-12-22 12:00');
  env.__copyFails = 'DB';
  assert.strictEqual(api(env, 'createBackupNow', [t]).ok, false);
  assert.match(status().problem, /No backup was made/);
  env.__copyFails = '';
  assert.strictEqual(api(env, 'createBackupNow', [t]).ok, true);
  assert.strictEqual(status().problem, '');
  env.PropertiesService.getScriptProperties().setProperty('WEEKLY_BACKUP', 'on');
  env.PropertiesService.getScriptProperties().setProperty('LAST_BACKUP_AT', '2026-11-16 03:00');
  assert.strictEqual(status().overdue, false);
  env.PropertiesService.getScriptProperties().setProperty('LAST_BACKUP_AT', '2026-11-13 03:00');
  assert.strictEqual(status().overdue, true);
});

test('Backup: a folder in the Drive bin is not reused', () => {
  const { env } = signedIn();
  env.makeBackup_(); const old = env.__folders['CTU ROTA Backups']; old.trashed = true;
  env.makeBackup_();
  assert.notStrictEqual(env.__folders['CTU ROTA Backups'], old);
  assert.strictEqual(old.files.length, 1);
});

test('Backup: the Friday trigger makes one copy a month and tries again after a failure', () => {
  const { env, t } = signedIn(), props = env.PropertiesService.getScriptProperties(), made = [], late = [];
  props.setProperty('WEEKLY_BACKUP', 'on'); props.setProperty('LAST_BACKUP_AT', '2026-12-22 12:00');
  const friday = d => { env.__setNow(d + 'T03:20:00+03:00'); const was = props.getProperty('LAST_BACKUP_AT');
    if (api(env, 'getBackupStatus', [env.__token]).result && api(env, 'getBackupStatus', [env.__token]).result.overdue) late.push(d);
    try { env.runWeeklyBackup(); } catch (_) {} if (props.getProperty('LAST_BACKUP_AT') !== was) made.push(d); };
  for (let x = Date.UTC(2026, 11, 25); x < Date.UTC(2027, 11, 31); x += 7 * 86400000) {
    const d = new Date(x).toISOString().slice(0, 10);
    env.__copyFails = d === '2027-03-05' ? 'DB' : '';
    env.__setNow(d + 'T03:00:00+03:00'); env.__token = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken;
    friday(d);
  }
  assert.deepStrictEqual(made, ['2027-01-01', '2027-02-05', '2027-03-12', '2027-04-02', '2027-05-07', '2027-06-04', '2027-07-02', '2027-08-06', '2027-09-03', '2027-10-01', '2027-11-05', '2027-12-03']);
  assert.deepStrictEqual(late.filter(d => d !== '2027-03-12'), []);
  assert.ok(t);
});

test('Holidays: damaged, oversized, impossible or outdated lists never overwrite the saved one', () => {
  const { env, t } = signedIn(), one = [{ name: 'Eid', date: '2027-03-10' }];
  assert.strictEqual(api(env, 'saveHolidays', [t, one, []]).ok, true);
  const two = one.concat([{ name: 'X', date: '2027-05-01' }]);
  assert.match(api(env, 'saveHolidays', [t, two, []]).error, /another screen/);
  assert.match(api(env, 'saveHolidays', [t, 'x']).error, /not received/);
  assert.match(api(env, 'saveHolidays', [t, [{ name: 'X', date: '2027-02-31' }]]).error, /valid date/);
  assert.match(api(env, 'saveHolidays', [t, Array(61).fill(one[0])]).error, /At most 60/);
  assert.deepStrictEqual(api(env, 'getHolidays', [t]).result, one);
  env.updateSetting_('Holidays', '[broken');
  assert.match(api(env, 'getHolidays', [t]).error, /cannot be read/);
  assert.match(api(env, 'saveHolidays', [t, two, one]).error, /cannot be read/);
  assert.strictEqual(env.getSetting_('Holidays', ''), '[broken');
});

test('Publish: no draft of any type can rewrite a finished week', () => {
  const { env, t } = signedIn();
  env.updateRow_('Consultants', 'ConsultantID', 'D', { InactiveFrom: '2027-01-10' });
  env.createStaffingDraftFromDate_('2027-01-10', ['T1'], 'Staffing', 'test');
  const draft = env.readObjects_('RotaVersions').find(v => v.Status === 'Draft');
  env.__setNow('2027-02-03T12:00:00+03:00');
  const later = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken;
  assert.match(api(env, 'publishDraftRota', [later, draft.VersionID]).error, /already finished/);
  assert.strictEqual(env.getLatestVersion_().VersionID, 'V2');
  env.__setNow('2026-12-22T13:00:00+03:00');
  assert.strictEqual(api(env, 'publishDraftRota', [t, draft.VersionID]).ok, true, 'in time it publishes normally');
});

// ---- 3.14 ----
test('Leave: the warning before approving, amending or cancelling matches what then happens', () => {
  let lost = 0, kept = 0;
  const check = (env, t, id, change, act) => {
    const before = snapshot(env), said = api(env, 'getLeaveSwapImpact', [t, id, change]);
    assert.strictEqual(said.ok, true, said.error); assert.strictEqual(snapshot(env), before, 'the check writes nothing');
    const out = act(); assert.strictEqual(out.ok, true, out.error);
    assert.strictEqual(out.result.swapWarning ? 1 : 0, said.result.swaps.length, change.action);
    if (said.result.swaps.length) { lost++; assert.ok(out.result.swapWarning.includes(said.result.swaps[0])); } else kept++;
  };
  const send = (env, id, week) => api(env, 'submitLeaveRequest', [{ ConsultantID: id, StartDate: weekISO(env, week), EndDate: weekISO(env, week) }]).result.leave.LeaveID;
  ['A', 'B', 'C', 'D'].forEach(id => [31, 36, 45].forEach(week => {
    const { env, t } = signedIn();
    publishSwap(env, t, findSwap(env, 40));
    const leave = send(env, id, week);
    check(env, t, leave, { action: 'approve' }, () => api(env, 'approveLeave', [t, leave, '']));
  }));
  ['A', 'B', 'C', 'D'].forEach(id => ['cancel', 'amend'].forEach(action => {
    const { env, t } = signedIn(), leave = send(env, id, 32);
    assert.strictEqual(api(env, 'approveLeave', [t, leave, '']).ok, true);
    const latest = env.getLatestVersion_().VersionID, rows = liveRows(env).filter(r => r.VersionID === latest && Number(r.WeekNo) === 40);
    const at = p => rows.find(r => r.AssignmentPlace === p).ConsultantID;
    publishSwap(env, t, { ConsultantAID: at('TCU'), ConsultantBID: at('OPD'), WeekA: 40 });
    const start = weekISO(env, 32), end = weekISO(env, 34);
    check(env, t, leave, { action, StartDate: start, EndDate: end }, () => action === 'cancel' ? api(env, 'cancelApprovedLeave', [t, leave, '']) : api(env, 'amendApprovedLeave', [t, leave, start, end, 'longer']));
  }));
  assert.ok(lost > 2 && kept > 2, 'both outcomes are covered: ' + lost + '/' + kept);
  const { env } = signedIn();
  assert.strictEqual(api(env, 'getLeaveSwapImpact', ['', send(env, 'A', 31), {}]).ok, false, 'needs a sign-in');
});

test('Swap status: a consultant sees only their own requests, without notes or admin names', () => {
  const { env, t } = signedIn(), req = Object.assign(findSwap(env, 40), { Note: 'private reason' });
  const mine = id => api(env, 'getMySwaps', [id]).result, other = ['A', 'B', 'C', 'D'].find(x => x !== req.ConsultantAID && x !== req.ConsultantBID);
  assert.deepStrictEqual(mine(req.ConsultantAID), []);
  api(env, 'submitSwapRequest', [req]);
  assert.strictEqual(mine(req.ConsultantAID)[0].status, 'Pending');
  assert.deepStrictEqual(mine(req.ConsultantAID)[0].weeks, [{ weekNo: 40, from: 'TCU', to: 'OPD' }]);
  assert.deepStrictEqual(mine(req.ConsultantBID)[0].weeks, [{ weekNo: 40, from: 'OPD', to: 'TCU' }]);
  assert.deepStrictEqual(mine(other), []);
  const made = api(env, 'createSwapDraft', [t, api(env, 'getSwapRequests', [t]).result[0].SwapID]).result;
  assert.strictEqual(mine(req.ConsultantAID)[0].status, 'Drafted');
  api(env, 'publishDraftRota', [t, made.versionId]);
  assert.strictEqual(mine(req.ConsultantAID)[0].status, 'Published');
  assert.ok(!/private reason|Admin/.test(JSON.stringify(mine(req.ConsultantAID))));
  assert.strictEqual(api(env, 'getMySwaps', ['nobody']).ok, false);
});

test('To-do: counts what is waiting, for the main admin only', () => {
  const { env, t } = signedIn(), todo = () => api(env, 'getAdminTodo', [t]).result;
  assert.deepStrictEqual([todo().pendingLeave, todo().pendingSwaps], [0, 0]);
  api(env, 'submitLeaveRequest', [{ ConsultantID: 'A', StartDate: weekISO(env, 45), EndDate: weekISO(env, 45) }]);
  api(env, 'submitSwapRequest', [findSwap(env, 40)]);
  assert.deepStrictEqual([todo().pendingLeave, todo().pendingSwaps], [1, 1]);
  const made = api(env, 'createSwapDraft', [t, api(env, 'getSwapRequests', [t]).result[0].SwapID]).result;
  assert.strictEqual(todo().pendingSwaps, 0);
  api(env, 'deleteDraftRota', [t, made.versionId]);
  assert.strictEqual(todo().pendingSwaps, 1, 'a deleted draft puts the request back');
  ['getAdminTodo', 'runHealthCheck', 'checkLatestBackup', 'getVersionChanges'].forEach(fn => assert.strictEqual(api(env, fn, ['']).ok, false, fn));
});

test('Health check: a normal rota passes, and each kind of damage is found without changing anything', () => {
  const failing = env => { const t = api(env, 'loginAdmin', ['tester', '246810']).result.sessionToken, before = snapshot(env), out = api(env, 'runHealthCheck', [t]);
    assert.strictEqual(out.ok, true, out.error); assert.strictEqual(snapshot(env), before);
    return out.result.checks.filter(c => !c.ok && c.name !== 'Backups').map(c => c.name); };
  const rows = (env, fn) => { const sh = env.__db.getSheetByName(SA), h = sh.data[0]; sh.data = [h].concat(sh.data.slice(1).filter(line => fn(line, k => h.indexOf(k)) !== false)); };
  const week = (line, at) => Number(line[at('WeekNo')]);
  assert.deepStrictEqual(failing(signedIn().env), []);
  let { env } = signedIn(); rows(env, (l, at) => week(l, at) !== 44); assert.deepStrictEqual(failing(env), ['Every week has assignments']);
  env = signedIn().env; rows(env, (l, at) => !(week(l, at) === 44 && l[at('AssignmentPlace')] === 'TCU'));
  assert.deepStrictEqual(failing(env), ['Inpatient is covered', 'Every active consultant is in the rota']);
  env = signedIn().env; let first = ''; rows(env, (l, at) => { if (week(l, at) === 44) { if (!first) first = l[at('ConsultantID')]; else if (l[at('AssignmentPlace')] === 'OPD') l[at('ConsultantID')] = first; } });
  assert.ok(failing(env).includes('Nobody has two duties in one week'));
  env = signedIn().env; const day = weekISO(env, 44); env.appendRows_('LeaveRequests', [{ LeaveID: 'LX', ConsultantID: 'A', TeamID: 'T1', StartDate: day, EndDate: day, Status: 'Approved' }]);
  assert.deepStrictEqual(failing(env), ['Leave matches the rota']);
  env = signedIn().env; ['B', 'C', 'D'].forEach(id => env.updateRow_('Consultants', 'ConsultantID', id, { SubTeamAssignment: 'SubTeam2' }));
  assert.deepStrictEqual(failing(env), ['At least two people can cover each sub-team']);
  env = signedIn().env; env.appendRows_('RotaVersions', [{ VersionID: 'V1', AmendmentNo: 0, Status: 'Official', PeriodID: 'P1', StartDate: '2026-07-05', EndDate: '2027-07-03', Weeks: 52 }]); assert.ok(failing(env).includes('One official rota'));
});

test('Backup test: opens the newest copy, reports damage, never changes the live data', () => {
  const { env, t } = signedIn(), run = () => api(env, 'checkLatestBackup', [t]);
  assert.match(run().error, /no backup to test/i);
  api(env, 'createBackupNow', [t]);
  let out = run().result;
  assert.strictEqual(out.ok, true, out.problems.join()); assert.deepStrictEqual([out.official.weeksFound, out.official.weeks], [52, 52]);
  assert.match(api(env, 'getBackupStatus', [t]).result.lastCheck, /complete/);
  const copy = env.__files[env.__folders['CTU ROTA Backups'].files[0].id], sh = copy.getSheetByName(SA), at = sh.data[0].indexOf('WeekNo');
  sh.data = sh.data.filter((l, i) => !i || Number(l[at]) < 50); delete copy.sheets.Teams;
  const live = liveRows(env).length; out = run().result;
  assert.strictEqual(out.ok, false); assert.match(out.problems.join(' '), /Teams.*missing.*49 of 52 weeks/); assert.strictEqual(liveRows(env).length, live);
});

test('History: a version lists what it changed, also after it was archived', () => {
  const { env, t } = signedIn(), req = findSwap(env, 40), done = publishSwap(env, t, req);
  approveLeaveIn(env, t, 'A', 45);
  const out = api(env, 'getVersionChanges', [t, done.versionId]).result;
  assert.strictEqual(out.comparable, true); assert.match(out.reason, /^Swap:/);
  assert.deepStrictEqual(out.changes.map(c => [c.weekNo, c.from, c.to]).sort(), [[40, 'OPD', 'TCU'], [40, 'TCU', 'OPD']]);
  assert.strictEqual(api(env, 'getVersionChanges', [t, 'V2']).result.comparable, false);
});

test('Deploy: a saved start page from an older version is not served', () => {
  const { env } = signedIn(), old = env.buildPublicViews_().startup;
  old.app.version = '3.13.0-rc1';
  env.putCachedJsonChunks_('publicStartupPayload_v3_13', old, 600, env.publicDataStamp_()); // the key 3.13 used
  assert.notStrictEqual(api(env, 'getStartupPayload', []).result.app.version, '3.13.0-rc1');
});

test('Whole rota: opening the app prepares it, a change drops it, and it never lags behind', () => {
  const { env, t } = signedIn(), view = () => api(env, 'getLatestRotaView', []).result, fresh = () => plain(env.getLatestRotaView_());
  api(env, 'getStartupPayload', []);
  const read = env.readObjectsNoRepair_; let reads = 0;
  env.readObjectsNoRepair_ = name => { reads++; return read(name); };
  assert.deepStrictEqual(view(), fresh()); assert.strictEqual(reads, 0, 'served from the prepared copy');
  const before = view().meta.VersionID;
  publishSwap(env, t, findSwap(env, 40));
  assert.deepStrictEqual(view(), fresh()); assert.ok(reads > 0); assert.notStrictEqual(view().meta.VersionID, before);
  env.updateRow_('Consultants', 'ConsultantID', 'A', { Name: 'New name' });
  assert.ok(JSON.stringify(view()).includes('New name'));
});

test('Whole rota: a copy built while somebody saves is never served', () => {
  const { env } = signedIn(), build = env.buildPublicViews_;
  env.buildPublicViews_ = () => { const old = build(); env.updateRow_('Consultants', 'ConsultantID', 'A', { Name: 'Saved meanwhile' }); env.buildPublicViews_ = build; return old; };
  api(env, 'getLatestRotaView', []);
  assert.ok(JSON.stringify(api(env, 'getLatestRotaView', []).result).includes('Saved meanwhile'));
  assert.ok(JSON.stringify(api(env, 'getStartupPayload', []).result).includes('Saved meanwhile'));
});

test('Old address: only a text note, never a page that could call the script', () => {
  const { env } = signedIn();
  env.HtmlService = new Proxy({}, { get: () => { throw new Error('No HTML may be served'); } });
  assert.ok(env.doGet({ parameter: {} }));
});


test('Deploy tool: reads both sign-in formats, replaces only the Code file, needs the web app settings', () => {
  const d = require('../../tools/deploy-backend.js'), want = { client_id: 'i', client_secret: 's', refresh_token: 'r' };
  assert.deepStrictEqual(d.readSignIn(JSON.stringify({ tokens: { default: want } })), want);
  assert.deepStrictEqual(d.readSignIn(JSON.stringify({ token: { refresh_token: 'r' }, oauth2ClientSettings: { clientId: 'i', clientSecret: 's' } })), want);
  const wrapped = '\n\n$ cat ~/.clasprc.json\n' + JSON.stringify({ tokens: { default: Object.assign({}, want, { refresh_token: '1//abc-DEF_9' }) } }, null, 2).replace('abc-', 'ab\nc-') + '\nme@cloudshell:~$';
  assert.strictEqual(d.readSignIn(wrapped).refresh_token, '1//abc-DEF_9', 'copied from a narrow terminal');
  assert.throws(() => d.readSignIn('{"tokens"'), /no client_id, client_secret, refresh_token/);
  const files = [{ name: 'appsscript', type: 'JSON', source: '{"webapp":{"access":"ANYONE_ANONYMOUS","executeAs":"USER_DEPLOYING"}}' }, { name: 'Code', type: 'SERVER_JS', source: 'old' }, { name: 'Index', type: 'HTML', source: 'x' }];
  assert.deepStrictEqual(d.withNewCode(files, 'new').map(f => f.source), [files[0].source, 'new', 'x']);
  assert.throws(() => d.withNewCode([files[0]], 'new'), /one script file named Code/);
  d.checkManifest(files);
  assert.throws(() => d.checkManifest([{ name: 'appsscript', source: '{}' }]), /Nothing was changed/);
});

test('Public payload carries no consultant notes', () => {
  const env = apiEnv(true);
  env.updateRow_('Consultants', 'ConsultantID', 'A', { Notes: 'private remark' });
  const out = api(env, 'getStartupPayload', []);
  assert.strictEqual(out.ok, true);
  assert.ok(!JSON.stringify(out).includes('private remark'));
  assert.ok(out.result.consultants.every(c => c.Name && !('Notes' in c)));
});

// ---- 3.13: the calculations behind the new screens (features.js) ----
function featureFns() {
  const ctx = { esc: String, safeLocalGet: () => '', qs: () => null, window: {}, console };
  const noop = () => {};
  ['renderActiveTab', 'renderRota', 'renderLeave', 'renderSettings', 'refreshNav', 'renderAdmin', 'render', 'chip', 'renderAuditLog'].forEach(n => ctx[n] = noop);
  Object.assign(ctx, { adminUnlocked: false, state: {}, document: { querySelector: () => null, addEventListener: noop } });
  vm.createContext(ctx);
  const page = fs.readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8');
  ['calendarWeekNo_', 'weekNum_', 'conflictText_', 'weekStartISO_', 'dmy_', 'reasonText_', 'niceDate_', 'niceRange_', 'gone_', 'todaySaudiISO_', 'daysText_', 'rotaJoin_'].forEach(n => vm.runInContext(page.match(new RegExp('^function ' + n + '\\(.*?(?:^}|\\}$)', 'ms'))[0], ctx));
  vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', '..', 'features.js'), 'utf8'), ctx);
  return ctx;
}
const plain = x => JSON.parse(JSON.stringify(x));

test('Week numbers: week 1 holds 1 January, on the screens and in the backend alike', () => {
  const { env } = signedIn(), f = featureFns();
  [['2026-07-05', 28], ['2026-12-20', 52], ['2026-12-27', 1], ['2027-01-03', 2], ['2027-06-27', 27], ['2022-12-25', 53], ['2023-01-01', 1], ['2028-12-24', 53], ['2028-12-31', 1]]
    .forEach(([day, n]) => assert.deepStrictEqual([day, env.calendarWeekNo_(day), f.calendarWeekNo_(day, 1)], [day, n, n]));
  let day = Date.UTC(2020, 0, 5, 12);
  for (let i = 0, last = 1; i < 1600; i++, day += 7 * 86400000) {
    const iso = new Date(day).toISOString().slice(0, 10), n = f.calendarWeekNo_(iso, 1);
    assert.strictEqual(env.calendarWeekNo_(iso), n); assert.ok(n === last + 1 || (n === 1 && last >= 52), iso); last = n;
    assert.strictEqual(f.calendarWeekNo_('2020-01-05', i + 1), n);
  }
});

test('Week numbers: shown and saved text uses them, the data keeps the rota count', () => {
  const { env, t } = signedIn(), f = featureFns(), req = findSwap(env, 40);
  publishSwap(env, t, req);
  const latest = env.getLatestVersion_(), log = env.readObjects_('AuditLog').find(x => x.Action === 'SWAP_SUBMITTED');
  assert.match(latest.Reason, /in Week 15 \(04 Apr 2027\)/);
  assert.strictEqual(Number(env.readObjects_('SwapRequests')[0].WeekA), 40);
  assert.strictEqual(Math.max(...env.getVersionAssignments_(latest.VersionID).map(r => Number(r.WeekNo))), 52);
  f.consultantName = id => id;
  assert.match(f.auditSentence_(log).text, /a swap for Week 15 \(4 Apr\)/);
  assert.match(f.auditSentence_({ Action: 'SWAP_SUBMITTED', Details: '{"weekA":40}' }).text, /Week 40 of the rota/);
  f.state.latestVersion = { StartDate: '2026-07-05' };
  assert.strictEqual(f.conflictText_({ WeekNo: 26, Message: 'Dr A assigned inpatient in consecutive Weeks 25 and 26.' }), 'Dr A assigned inpatient in consecutive Weeks 52 and 1.');
  assert.strictEqual(f.conflictText_({ WeekNo: 26, Message: 'Dr A assigned inpatient in consecutive Weeks 52 and 1.' }), 'Dr A assigned inpatient in consecutive Weeks 52 and 1.');
});

test('Week numbers: old history shows the calendar number, saved text is untouched', () => {
  const f = featureFns(), r = x => f.reasonText_(x, '2026-07-05');
  f.consultantName = id => id;
  assert.strictEqual(r('Swap: Dr A / Dr B in Week 40 and 42 | PUBLISHED: x'), 'Swap: Dr A / Dr B in Week 15 (04 Apr 2027) and Week 17 (18 Apr 2027) | PUBLISHED: x');
  assert.strictEqual(r('Draft generated for Med from Week 26; other teams unchanged'), 'Draft generated for Med from Week 1 (27 Dec 2026); other teams unchanged');
  assert.strictEqual(r('Manual week 25 rota edit with subsequent rota recalculation'), 'Manual edit of Week 52 (20 Dec 2026) with subsequent rota recalculation');
  ['Swap: Dr A / Dr B in Week 15 (04 Apr 2027)', 'Draft generated for Med from Week 1 (27 Dec 2026); other teams unchanged', 'Cover needed in Week 30'].forEach(x => assert.strictEqual(r(x), x));
  assert.strictEqual(f.reasonText_('Swap: A / B in Week 40', ''), 'Swap: A / B in Week 40');
  const v = (id, day, start) => ({ VersionID: id, CreatedAt: day, StartDate: start });
  f.state.rotaVersions = [v('V9', '2027-07-01', '2027-07-04'), v('V2', '2026-07-01', '2026-07-05')];
  const say = (Action, d, more) => f.auditSentence_(Object.assign({ Action, Details: JSON.stringify(d), Timestamp: '2026-12-01 10:00:00' }, more)).text;
  assert.strictEqual(say('SWAP_SUBMITTED', { weekA: 40, weekB: 42 }), 'asked for a swap for Week 15 (4 Apr) and Week 17 (18 Apr)');
  assert.strictEqual(say('ADMIN_LOGIN', {}), 'signed in');
  assert.match(say('MANUAL_ROTA_PUBLISHED', { weekNo: 1 }, { TargetID: 'V9', Timestamp: '2027-08-01' }), /Week 28 \(4 Jul\)/);
  assert.match(say('SWAP_SUBMITTED', { weekA: 40 }, { Timestamp: '2027-08-01' }), /Week 40 of the rota/, 'two rotas are possible, so no guess');
});

test('Screens: fairness counts share over available weeks and finds runs', () => {
  const f = featureFns();
  const d = (weekNo, id, place) => ({ weekNo, weekStart: '2027-01-' + String(weekNo).padStart(2, '0'), teamId: 'T', id, name: id, place });
  const duties = [d(1, 'A', 'TCU'), d(2, 'A', 'EMCU'), d(3, 'A', 'TCU'), d(4, 'A', 'Leave'), d(5, 'A', 'OPD'), d(1, 'B', 'OPD')];
  const s = plain(f.fairnessStats_(duties, 'T', { range: 'all', from: '', today: '2027-01-02' }));
  const a = s.people.find(p => p.id === 'A');
  assert.deepStrictEqual([a.inpatient, a.available, a.share, a.backToBack, a.longest, a.longestFrom, a.leave], [3, 4, 75, 2, 3, 1, 1]);
  assert.strictEqual(plain(f.fairnessStats_(duties, 'T', { range: 'done', from: '', today: '2027-01-02' })).people.find(p => p.id === 'A').inpatient, 2);
});

test('Screens: leave map flags the weeks with no spare consultant', () => {
  const f = featureFns();
  const team = { TeamID: 'T', TeamType: 'SubTeam', SubTeamFrom: '2027-01-01' };
  const people = ['A', 'B', 'C', 'D'].map(x => ({ ConsultantID: x, Name: x, TeamID: 'T', CurrentStatus: 'Active' }));
  const leave = (id, status) => ({ ConsultantID: id, Status: status, StartDate: '2027-01-03', EndDate: '2027-01-09' });
  const meta = { StartDate: '2027-01-03', Weeks: 2 };
  let w = plain(f.leaveMap_(team, people, [leave('A', 'Approved'), leave('B', 'Approved'), leave('C', 'Pending')], meta));
  assert.deepStrictEqual([w[0].level, w[0].available, w[0].pending, w[1].level], ['red', 2, ['C'], 'green']);
  w = plain(f.leaveMap_(team, people, ['A', 'B', 'C'].map(x => leave(x, 'Approved')), meta));
  assert.strictEqual(w[0].level, 'critical');
});

test('Screens: calendar file has one all-day week per duty', () => {
  const f = featureFns();
  const ics = f.buildIcs_('Dr A', [{ weekStart: '2027-01-03', weekNo: 27, id: 'A', place: 'TCU', teamName: 'Med; TCU' }], '20261222T000000Z');
  assert.match(ics, /DTSTART;VALUE=DATE:20270103\r\nDTEND;VALUE=DATE:20270110/);
  assert.match(ics, /SUMMARY:TCU – Med\\; TCU/);
});

test('Screens: "your rota changed" lists only upcoming weeks that differ', () => {
  const f = featureFns(), meta = { StartDate: '2027-01-03' };
  assert.deepStrictEqual(plain(f.dutyChanges_({ 1: 'TCU', 2: 'OPD', 3: 'OPD', 4: 'EMCU' }, { 1: 'OPD', 2: 'OPD', 3: 'TCU', 5: 'OPD' }, meta, '2027-01-12')),
    [{ weekNo: 3, from: 'OPD', to: 'TCU' }, { weekNo: 4, from: 'EMCU', to: '' }, { weekNo: 5, from: '', to: 'OPD' }]);
});

test('Screens: a sub-team left to one consultant is flagged', () => {
  const f = featureFns(), team = { TeamID: 'T', TeamName: 'Med', TeamType: 'SubTeam', SubTeamConfig: 'TCU,EMCU', Active: 'Yes' };
  const risks = settings => plain(f.subTeamRisks_([team], settings.map((s, i) => ({ ConsultantID: 'c' + i, Name: 'Dr ' + i, TeamID: 'T', CurrentStatus: 'Active', SubTeamAssignment: s })))).map(x => [x.role, x.name]);
  assert.deepStrictEqual(risks(['SubTeam1', 'SubTeam2', 'SubTeam2', 'SubTeam2']), [['TCU', 'Dr 0']]);
  assert.deepStrictEqual(risks(['SubTeam2', 'SubTeam2', 'SubTeam2']), [['TCU', '']]);
  [['Any', 'Any', 'Any', 'Any'], ['SubTeam1', 'SubTeam1', 'SubTeam2', 'SubTeam2'], ['SubTeam1', 'Any', 'SubTeam2', 'SubTeam2'], ['SubTeam1', 'SubTeam2']].forEach(x => assert.deepStrictEqual(risks(x), [], x.join()));
});

test('Screens: the to-do list shows what is waiting and stays empty otherwise', () => {
  const f = featureFns(), meta = { StartDate: '2027-01-03' }, fine = { lastBackupAt: 'x', weekly: true };
  const items = (info, versions, conflicts) => plain(f.todoItems_(info, versions, conflicts, meta, '2027-01-12')).map(x => x.text);
  assert.deepStrictEqual(items({ pendingLeave: 0, pendingSwaps: 0, backup: fine }, [{ Status: 'Official' }], [{ Rule: 'SUBTEAM_UNCOVERED', WeekNo: 1 }]), []);
  assert.deepStrictEqual(items({ pendingLeave: 1, pendingSwaps: 2, backup: Object.assign({}, fine, { overdue: true }) }, [{ Status: 'Draft' }], [{ Rule: 'SUBTEAM_UNCOVERED', WeekNo: 3 }]),
    ['1 leave request is waiting', '2 swap requests are waiting', '1 draft is not published', 'Inpatient is not fully covered in Week 4', 'The monthly backup is overdue']);
});

// ---------- 3.15: leave requests ----------
const ask = (env, id, from, to, note) => api(env, 'submitLeaveRequest', [{ ConsultantID: id, StartDate: from, EndDate: to, Note: note || '' }]);
const leaveRow = (env, id) => env.readObjects_('LeaveRequests').find(l => l.LeaveID === id);

test('Leave: the same dates cannot be asked for twice, and a typing mistake of years is refused', () => {
  const { env, t } = signedIn(), first = ask(env, 'A', '2027-02-07', '2027-02-13');
  assert.strictEqual(first.ok, true, first.error);
  assert.match(ask(env, 'A', '2027-02-13', '2027-02-20').error, /already a waiting request/);
  assert.strictEqual(ask(env, 'A', '2027-02-14', '2027-02-20').ok, true, 'the day after is fine');
  assert.strictEqual(ask(env, 'B', '2027-02-07', '2027-02-13').ok, true, 'someone else is fine');
  assert.match(ask(env, 'C', '2027-02-07', '2029-02-07').error, /longer than a year/);
  assert.match(ask(env, 'C', '2027-02-07', '2027-02-01').error, /before start/);
  const id = first.result.leave.LeaveID;
  assert.strictEqual(api(env, 'updateLeaveRequest', [{ LeaveID: id, ConsultantID: 'A', StartDate: '2027-02-06', EndDate: '2027-02-12' }]).ok, true, 'its own old dates do not count');
  assert.match(api(env, 'updateLeaveRequest', [{ LeaveID: id, ConsultantID: 'A', StartDate: '2027-02-06', EndDate: '2027-02-15' }]).error, /already a waiting request/);
  assert.strictEqual(api(env, 'approveLeave', [t, id, '']).ok, true);
  assert.match(ask(env, 'A', '2027-02-10', '2027-02-10').error, /already approved leave/);
});

test('Leave: a rejected or withdrawn request does not block a new one, and floods are stopped', () => {
  const { env, t } = signedIn(), one = ask(env, 'A', '2027-02-07', '2027-02-13').result.leave.LeaveID;
  api(env, 'rejectLeave', [t, one, 'Too many away']);
  const two = ask(env, 'A', '2027-02-07', '2027-02-13').result.leave.LeaveID;
  assert.strictEqual(api(env, 'withdrawLeaveRequest', ['A', two]).ok, true);
  assert.strictEqual(ask(env, 'A', '2027-02-07', '2027-02-13').ok, true);
  let sent = 1, r;
  while ((r = ask(env, 'B', '2028-01-01', '2028-01-01')).ok && sent < 80) { env.updateRow_('LeaveRequests', 'LeaveID', r.result.leave.LeaveID, { ConsultantID: 'X' }); sent++; }
  assert.deepStrictEqual([sent, /Too many leave requests/.test(r.error)], [50, true]);
});

test('Leave: notes stay with the administrator, and an empty note keeps the stored one', () => {
  const { env, t } = signedIn(), id = ask(env, 'A', '2027-02-07', '2027-02-13', 'private words').result.leave.LeaveID;
  const seen = () => api(env, 'getLeaveRequestsForConsultant', ['A']);
  assert.ok(!JSON.stringify(seen()).includes('private words')); assert.strictEqual(seen().result[0].HasNote, true);
  api(env, 'updateLeaveRequest', [{ LeaveID: id, ConsultantID: 'A', StartDate: '2027-02-07', EndDate: '2027-02-14', Note: '' }]);
  assert.strictEqual(leaveRow(env, id).UserNote, 'private words');
  assert.ok(JSON.stringify(api(env, 'getAdminLeaveData', [t])).includes('private words'));
  api(env, 'approveLeave', [t, id, 'admin only']);
  assert.ok(!JSON.stringify(seen()).includes('admin only'));
  const no = ask(env, 'B', '2027-03-07', '2027-03-13').result.leave.LeaveID;
  api(env, 'rejectLeave', [t, no, 'Two are away already']);
  assert.strictEqual(api(env, 'getLeaveRequestsForConsultant', ['B']).result[0].AdminNote, 'Two are away already');
});

test('Leave: the administrator sees the first dates, and cannot approve dates that changed meanwhile', () => {
  const { env, t } = signedIn(), id = ask(env, 'A', '2027-02-07', '2027-02-13').result.leave.LeaveID;
  const change = (from, to) => { const r = api(env, 'updateLeaveRequest', [{ LeaveID: id, ConsultantID: 'A', StartDate: from, EndDate: to }]); assert.strictEqual(r.ok, true, r.error); return leaveRow(env, id).ChangedFrom; };
  assert.strictEqual(change('2027-02-07', '2027-02-20'), '2027-02-07 to 2027-02-13');
  assert.strictEqual(change('2027-02-07', '2027-02-27'), '2027-02-07 to 2027-02-13', 'the first dates are kept');
  assert.match(api(env, 'approveLeave', [t, id, '', { StartDate: '2027-02-07', EndDate: '2027-02-13' }]).error, /changed the dates/);
  assert.strictEqual(leaveRow(env, id).Status, 'Pending');
  assert.strictEqual(change('2027-02-07', '2027-02-13'), '', 'back to the first dates');
  assert.strictEqual(api(env, 'approveLeave', [t, id, '', { StartDate: '2027-02-07', EndDate: '2027-02-13' }]).ok, true);
});

test('Withdraw: only the person, only while waiting, and the record stays', () => {
  const { env, t } = signedIn(), id = ask(env, 'A', '2027-02-07', '2027-02-13').result.leave.LeaveID;
  assert.match(api(env, 'withdrawLeaveRequest', ['B', id]).error, /not found/);
  const versions = env.readObjects_('RotaVersions').length;
  assert.strictEqual(api(env, 'withdrawLeaveRequest', ['A', id]).ok, true);
  assert.strictEqual(leaveRow(env, id).Status, 'Withdrawn'); assert.strictEqual(env.readObjects_('RotaVersions').length, versions);
  assert.match(api(env, 'withdrawLeaveRequest', ['A', id]).error, /no longer waiting/);
  assert.match(api(env, 'approveLeave', [t, id, '']).error, /no longer waiting/);
  assert.match(api(env, 'rejectLeave', [t, id, '']).error, /no longer waiting/);
  assert.deepStrictEqual(plain(api(env, 'checkLeaveAvailability', [{ ConsultantID: 'B', StartDate: '2027-02-07', EndDate: '2027-02-13' }]).result.overlaps.overlaps), []);
  const pair = findSwap(env, 40); api(env, 'submitSwapRequest', [pair]);
  const swap = api(env, 'getMySwaps', [pair.ConsultantAID]).result[0].id, other = ['A', 'B', 'C', 'D'].find(x => x !== pair.ConsultantAID && x !== pair.ConsultantBID);
  assert.match(api(env, 'withdrawSwapRequest', [other, swap]).error, /not found/);
  assert.strictEqual(api(env, 'withdrawSwapRequest', [pair.ConsultantBID, swap]).ok, true);
  assert.match(api(env, 'createSwapDraft', [t, swap]).error, /Withdrawn/);
  const audit = env.readObjects_('AuditLog').map(x => x.Action);
  assert.ok(audit.includes('LEAVE_WITHDRAWN') && audit.includes('SWAP_WITHDRAWN'));
});

test('Leave: an older sheet gets the new column and keeps its rows', () => {
  const { env } = signedIn(), id = ask(env, 'A', '2027-02-07', '2027-02-13', 'n').result.leave.LeaveID;
  const sheet = env.getDb_().getSheetByName('LeaveRequests'), at = sheet.data[0].indexOf('ChangedFrom');
  assert.ok(at > 0); sheet.data.forEach(r => r.splice(at, 1));
  const before = JSON.stringify(sheet.data);
  env.CacheService.getScriptCache().remove(vm.runInContext('DB_READY_CACHE_KEY_', env));
  api(env, 'getLeaveRequestsForConsultant', ['A']);
  assert.strictEqual(sheet.data[0][at], 'ChangedFrom');
  assert.strictEqual(JSON.stringify(sheet.data.map(r => r.slice(0, at))), before);
  assert.strictEqual(leaveRow(env, id).UserNote, 'n');
});

test('Screens: dates read naturally, and a request shows how many would be left', () => {
  const f = featureFns();
  assert.deepStrictEqual([['2027-02-07', '2027-02-07'], ['2027-02-07', '2027-02-20'], ['2027-02-28', '2027-03-06'], ['2026-12-27', '2027-01-02']].map(x => f.niceRange_(x[0], x[1])),
    ['7 Feb 2027', '7 – 20 Feb 2027', '28 Feb – 6 Mar 2027', '27 Dec 2026 – 2 Jan 2027']);
  const people = ['A', 'B', 'C', 'D'].map(x => ({ ConsultantID: x, Name: 'Dr ' + x, TeamID: 'T', CurrentStatus: 'Active' })), team = { TeamID: 'T', TeamType: 'SubTeam' }, meta = { StartDate: '2027-01-03', Weeks: 10 };
  const leaves = [{ ConsultantID: 'B', Status: 'Approved', StartDate: '2027-01-12', EndDate: '2027-01-12' }, { ConsultantID: 'C', Status: 'Pending', StartDate: '2027-01-03', EndDate: '2027-01-30' }];
  const room = f.leaveRoom_({ ConsultantID: 'A', Status: 'Pending', StartDate: '2027-01-05', EndDate: '2027-01-20' }, team, people, leaves, meta);
  assert.deepStrictEqual([room.start, room.available, room.needed, plain(room.pending)], ['2027-01-10', 2, 2, ['Dr C']]);
  assert.strictEqual(f.leaveRoom_({ ConsultantID: 'A', StartDate: '2028-01-05', EndDate: '2028-01-20' }, team, people, leaves, meta), null);
});

test('Screens: the to-do list warns before the rota ends and about leave that starts soon', () => {
  const f = featureFns(), meta = { StartDate: '2026-07-05', EndDate: '2027-07-03' }, info = { pendingLeave: 3, pendingLeaveSoon: 1, backup: { lastBackupAt: 'x', weekly: true } };
  const items = (day, versions) => plain(f.todoItems_(info, versions || [], [], meta, day)).map(x => x.text);
  assert.deepStrictEqual(items('2027-05-07'), ['3 leave requests are waiting, 1 starting within two weeks']);
  assert.strictEqual(items('2027-05-08')[1], 'The rota ends on 3 Jul 2027, and the next one is not made yet');
  assert.ok(!items('2027-05-08', [{ Status: 'Draft', EndDate: '2028-07-01' }]).some(x => /rota ends/.test(x)));
});

test('Remove: finished weeks and the current one keep the name, coming weeks are shared out in a draft', () => {
  const { env, t } = signedIn(), rows = () => env.getVersionAssignments_(env.getLatestVersion_().VersionID).map(r => [r.WeekStart, r.AssignmentPlace, r.ConsultantID].join()).sort();
  const from = vm.runInContext('iso_(addDays_(startOfWeekSunday_(new Date()),7))', env), was = rows();
  const r = api(env, 'confirmInactivity', [t, { ConsultantID: 'D', InactiveFrom: from }]); assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(rows(), was, 'nothing official changes before publishing');
  assert.strictEqual(api(env, 'publishDraftRota', [t, r.result.version.VersionID]).ok, true);
  const now = rows(), early = x => x.slice(0, 10) < from;
  assert.deepStrictEqual(now.filter(early), was.filter(early));
  assert.ok(now.filter(x => !early(x) && /,D$/.test(x)).every(x => /,Inactive,/.test(x)));
  const weeks = api(env, 'getLatestRotaView', []).result.weeks, name = env.readObjects_('Consultants').find(c => c.ConsultantID === 'D').Name, named = w => JSON.stringify(w.teams).includes(JSON.stringify(name));
  assert.deepStrictEqual(weeks.map(named), Array.from(new Set(was.map(x => x.slice(0, 10)))).sort().map(d => d < from));
});

test('Screens: the to-do list says when someone who left still has duties, unless a draft is waiting', () => {
  const f = featureFns(), meta = { StartDate: '2027-01-03' }, info = { pendingLeave: 0, pendingSwaps: 0, backup: { lastBackupAt: 'x', weekly: true } };
  const weeks = [1, 2, 3, 4].map(n => ({ weekNo: n, teams: [{ teamId: 'T', hasHiddenInactiveAssignments: n !== 4 }] })), left = f.leftDuties_(weeks, meta, '2027-01-12');
  assert.deepStrictEqual(plain(left).map(x => x.weekNo), [2, 3], 'finished weeks do not count');
  const item = plain(f.todoItems_(info, [], [], meta, '2027-01-12', left));
  assert.strictEqual(item.length, 1); assert.match(item[0].text, /still has duties from Week 4/); assert.strictEqual(item[0].action, "openRearrange_('T',3)");
  assert.ok(!plain(f.todoItems_(info, [{ Status: 'Draft' }], [], meta, '2027-01-12', left)).some(x => /left/.test(x.text)));
});

test('Website: search engines are asked not to list it', () => {
  const page = fs.readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8');
  assert.match(page.slice(0, page.indexOf('</head>')), /<meta name="robots" content="noindex, nofollow">/);
});

test('Screens: a new rota shows its dates and any gap or overlap with the current one', () => {
  const f = featureFns(), j = (start, weeks, end) => plain(f.rotaJoin_(start, weeks, end));
  assert.deepStrictEqual(j('2027-07-04', 52, '2027-07-03'), { text: '4 Jul 2027 – 1 Jul 2028. It starts right after the current rota.', ok: true });
  assert.deepStrictEqual(j('2027-07-07', 52, '2027-07-03'), j('2027-07-04', 52, '2027-07-03'), 'any day of the week means its Sunday, as in the backend');
  assert.match(j('2027-07-18', 52, '2027-07-03').text, /14 days between the two rotas would have no rota/);
  assert.match(j('2027-06-27', 52, '2027-07-03').text, /ends on 3 Jul 2027. Publishing this one replaces/);
  assert.strictEqual(j('', 52, '2027-07-03').text, ''); assert.strictEqual(j('2027-07-04', 52, '').ok, true);
});

test('Screens: someone leaves the lists on the date, not before', () => {
  const f = featureFns(), day = n => f.addDaysISO_(f.todaySaudiISO_(), n), gone = (from, status) => f.gone_({ InactiveFrom: from, CurrentStatus: status });
  assert.deepStrictEqual([gone('', 'Active'), gone(day(1), 'Inactive'), gone(day(0), 'Active'), gone('2026-11-01', 'Active'), gone('', 'Inactive')], [false, false, true, true, true]);
});

// ---------- calendar helper (its own Apps Script project) ----------
function calendarWorld(rota, today) {
  const w = { rota, now: Date.parse(today + 'T09:00:00+03:00'), cals: {}, props: {}, triggers: [], writes: [], fail: null, slow: 0, n: 0, reads: 0 };
  const answer = (code, body) => ({ getResponseCode: () => code, getContentText: () => body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  const google = (url, o) => {
    const u = new URL(url), [id, kind, event] = u.pathname.split('/calendars')[1].split('/').slice(1).map(decodeURIComponent), body = o.payload && JSON.parse(o.payload), m = o.method;
    w.now += w.slow;
    const bad = w.fail && w.fail(m, kind); if (bad) return answer(bad[0], { error: { message: bad[1], errors: [{ reason: bad[1] }] } });
    if (m !== 'get') w.writes.push([m, id ? (w.cals[id] || {}).summary : 'calendar', kind || '', event || (body && body.start && body.start.date) || ''].join(' ').trim());
    if (!id) { const c = 'c' + (++w.n) + '@group.calendar.google.com'; w.cals[c] = { summary: body.summary, events: {}, acl: [] }; return answer(200, { id: c }); }
    const cal = w.cals[id]; if (!cal) return answer(404, { error: { message: 'Not Found' } });
    if (!kind) { Object.assign(cal, body); return answer(200, {}); }
    if (kind === 'acl') { cal.acl.push(body); return answer(200, {}); }
    if (m === 'get') {
      const from = Date.parse(u.searchParams.get('timeMin')), all = Object.values(cal.events).filter(e => Date.parse(e.end.date + 'T00:00:00+03:00') > from), at = Number(u.searchParams.get('pageToken') || 0);
      return answer(200, { items: all.slice(at, at + 20), nextPageToken: all.length > at + 20 ? String(at + 20) : undefined });
    }
    if (m === 'delete') { if (!cal.events[event]) return answer(410, {}); delete cal.events[event]; return answer(204); }
    const e = event || 'e' + (++w.n); cal.events[e] = Object.assign({ id: e }, body); return answer(200, { id: e });
  };
  const ctx = {
    console, Logger: { log: x => { w.log = x; } }, JSON, Object, Array,
    Date: class extends Date { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now; } },
    ScriptApp: { getOAuthToken: () => 't', getProjectTriggers: () => w.triggers.slice(), deleteTrigger: t => w.triggers.splice(w.triggers.indexOf(t), 1),
      newTrigger: f => ({ timeBased: () => ({ everyHours: () => ({ create: () => w.triggers.push({ getHandlerFunction: () => f }) }) }) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k in w.props ? w.props[k] : null, getProperties: () => Object.assign({}, w.props), setProperty: (k, v) => { w.props[k] = v; }, setProperties: o => Object.assign(w.props, o), deleteProperty: k => { delete w.props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { formatDate: (d, z, f) => f === 'yyyy-MM-dd' ? new Date(d.getTime() + 3 * 3600e3).toISOString().slice(0, 10) : 'time', computeDigest: (a, t) => t, base64Encode: t => require('crypto').createHash('sha256').update(t).digest('base64'), DigestAlgorithm: {}, Charset: {} },
    ContentService: { MimeType: {}, createTextOutput: t => ({ setMimeType: () => t }) },
    HtmlService: { createHtmlOutput: t => ({ setTitle: () => ({ addMetaTag: () => t }) }) },
    UrlFetchApp: { fetch: (url, o) => { if (url.includes('script.google.com')) { w.reads++; return answer(w.rota ? 200 : 500, w.rota ? { ok: true, result: w.rota } : '<html>'); } return google(url, o); } }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', 'calendar', 'Calendar.gs'), 'utf8'), ctx);
  w.run = () => { w.writes = []; return ctx.update_(); }; w.ctx = ctx;
  w.show = name => { const c = Object.values(w.cals).find(x => x.summary === 'CTU Rota – Dr ' + name); if (!c) throw new Error('No calendar for ' + name); return Object.values(c.events).map(e => e.start.date + ' ' + e.summary).sort(); };
  return w;
}
// Four weeks, three people; the letters say who is on Team, OPD and Leave.
const smallRota = (weeks, start) => ({ meta: { StartDate: start || '2027-01-03' }, weeks: weeks.map((x, i) => {
  const p = l => l.split('').map(c => ({ id: c, name: 'Dr ' + c }));
  return { weekNo: i + 1, teams: [{ teamName: 'Med', subTeamNames: [], Team: p(x[0]), OPD: p(x[1]), 'Off-duty': [], Reserve: [], Leave: p(x[2] || '') }] };
}) });

test('Calendar: leave approved later replaces only the weeks that moved', () => {
  const w = calendarWorld(smallRota([['AB', 'C'], ['BC', 'A'], ['AC', 'B'], ['AB', 'C']]), '2027-01-12');
  assert.strictEqual(w.run().finished, true);
  assert.deepStrictEqual(w.show('A'), ['2027-01-10 OPD', '2027-01-17 Inpatient', '2027-01-24 Inpatient'], 'the finished week is not added');
  assert.strictEqual(Object.values(w.cals).length, 3);
  Object.values(w.cals).forEach(c => assert.deepStrictEqual(plain(c.acl), [{ role: 'reader', scope: { type: 'default' } }]));
  const e = Object.values(Object.values(w.cals)[0].events)[0];
  assert.deepStrictEqual([e.end.date, e.transparency, plain(e.reminders.overrides)], ['2027-01-17', 'transparent', []]);
  assert.strictEqual(w.run().unchanged, true); assert.deepStrictEqual(w.writes, []);
  w.rota = smallRota([['AB', 'C'], ['BC', 'A'], ['BC', '', 'A'], ['AB', 'C']]);
  w.run();
  assert.deepStrictEqual(w.show('A'), ['2027-01-10 OPD', '2027-01-17 Leave', '2027-01-24 Inpatient']);
  assert.deepStrictEqual(w.show('B')[1], '2027-01-17 Inpatient');
  assert.strictEqual(w.writes.length, 2, 'A and B only: ' + w.writes);
});

test('Calendar: finished weeks stay, a new rota does not remove the end of the old one', () => {
  const w = calendarWorld(smallRota([['AB', 'C'], ['BC', 'A'], ['AC', 'B']]), '2027-01-04'); w.run();
  w.now = Date.parse('2027-01-19T09:00:00+03:00'); w.rota = smallRota([['A', 'B', 'C'], ['B', 'C', 'A']], '2027-01-24'); w.run();
  assert.deepStrictEqual(w.show('A'), ['2027-01-03 Inpatient', '2027-01-10 OPD', '2027-01-17 Inpatient', '2027-01-24 Inpatient', '2027-01-31 Leave']);
  w.rota = smallRota([['B', 'C']], '2027-01-24'); w.run();
  assert.strictEqual(w.show('A').length, 3, 'someone who left loses only the coming weeks');
});

test('Calendar: a broken answer changes nothing, and only a day of failures is reported', () => {
  const w = calendarWorld(smallRota([['AB', 'C'], ['BC', 'A']]), '2027-01-04'); w.ctx.setup();
  assert.strictEqual(w.triggers.length, 1); w.ctx.setup(); assert.strictEqual(w.triggers.length, 1, 'one hourly run, however often setup is used');
  const before = JSON.stringify(w.cals);
  w.rota = null; w.now += 3600e3; w.ctx.hourlyUpdate();
  w.rota = { meta: { StartDate: '2027-01-03' }, weeks: [] }; w.ctx.hourlyUpdate();
  assert.strictEqual(JSON.stringify(w.cals), before);
  w.now += 25 * 3600e3; assert.throws(() => w.ctx.hourlyUpdate(), /could not be read/);
});

test('Calendar: limits, slow runs, hand edits and deleted calendars are put right by later runs', () => {
  const rota = smallRota(Array.from({ length: 30 }, (x, i) => i % 2 ? ['AB', 'C'] : ['BC', 'A'])), want = calendarWorld(rota, '2027-01-04'); want.run();
  const same = w => ['A', 'B', 'C'].forEach(x => assert.deepStrictEqual(w.show(x), want.show(x), x));
  const w = calendarWorld(rota, '2027-01-04'); let calls = 0, runs = 0;
  w.fail = m => m === 'post' && ++calls % 25 === 0 ? [403, 'rateLimitExceeded'] : null;
  while (!w.run().finished && runs < 20) runs++;
  assert.ok(runs > 1 && runs < 20); same(w); assert.strictEqual(Object.keys(w.cals).length, 3);
  const s = calendarWorld(rota, '2027-01-04'); s.slow = 10000; runs = 0;
  while (!s.run().finished && runs < 20) { runs++; assert.ok(s.writes.length <= 26); }
  assert.ok(runs > 1 && runs < 20); same(s); s.slow = 0;
  const ids = Object.keys(s.cals), events = s.cals[ids[0]].events, first = Object.keys(events);
  events.copy = Object.assign({}, events[first[0]], { id: 'copy' }); events[first[1]].summary = 'typed over'; delete events[first[2]]; delete s.cals[ids[1]];
  assert.strictEqual(s.run().unchanged, true); s.now += 24 * 3600e3; s.run(); same(s);
  s.fail = () => [403, 'forbidden']; s.now += 24 * 3600e3; assert.throws(() => s.run(), /403/);
});

test('Calendar: links name each consultant once, and names cannot break the page', () => {
  const rota = smallRota([['AB', 'C']]); rota.weeks[0].teams[0].Team[0].name = 'Dr <b>"A"'; rota.weeks[0].teams[0].OPD.push({ id: '', name: 'Outside' });
  const w = calendarWorld(rota, '2027-01-04'); w.run();
  const json = JSON.parse(w.ctx.doGet({ parameter: { format: 'json' } })), page = w.ctx.doGet({ parameter: {} }), f = featureFns();
  assert.deepStrictEqual(Object.keys(json.calendars).sort(), ['A', 'B', 'C']);
  assert.ok(!page.includes('<b>')); assert.ok(!page.includes('Outside'));
  const links = w.ctx.links_(json.calendars.B);
  assert.deepStrictEqual([links.iphone, links.android], [f.calendarLink_(json.calendars.B, true), f.calendarLink_(json.calendars.B, false)]);
  const live = fs.readFileSync(require('path').join(__dirname, '..', '..', 'index.html'), 'utf8').match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)[0];
  assert.strictEqual(vm.runInContext('ROTA_URL', w.ctx), live);
});

// Optional "1/4": every fourth test, so four processes together run them all exactly once.
const part = (process.argv[2] || '1/1').split('/').map(Number);
if (!(part[0] >= 1 && part[0] <= part[1])) throw new Error('Use a part such as 1/4');
tests.splice(0, tests.length, ...tests.filter((t, i) => i % part[1] === part[0] - 1));
let failed = 0;
tests.forEach(t => {
  try { t.fn(); console.log('PASS ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
});
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);

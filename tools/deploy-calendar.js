// Creates or updates the separate "CTU Rota Calendars" Apps Script project. Runs in GitHub Actions
// ("Backend" workflow, action "calendar"). It never touches the rota backend or its spreadsheet.
// The first run creates the project and prints its IDs; they belong in apps-script/calendar/project.json.
'use strict';
const fs = require('fs'), path = require('path');
const { readSignIn } = require('./deploy-backend.js');
const DIR = path.join(__dirname, '..', 'apps-script', 'calendar'), API = 'https://script.googleapis.com/v1/projects';

async function main(env, fetchFn, log, project) {
  const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
  const files = [{ name: 'appsscript', type: 'JSON', source: read('appsscript.json') }, { name: 'Calendar', type: 'SERVER_JS', source: read('Calendar.gs') }];
  const auth = await fetchFn('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(Object.assign({ grant_type: 'refresh_token' }, readSignIn(env.CLASPRC_JSON))) });
  const token = (await auth.json()).access_token;
  if (!token) throw new Error('Google did not accept the saved sign-in. Make a new CLASPRC_JSON.');
  const call = async (method, where, body) => {
    const r = await fetchFn(API + where, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error('Google refused ' + method + ': ' + ((j.error || {}).message || r.status));
    return j;
  };
  const isNew = !project;
  const id = isNew ? (await call('POST', '', { title: 'CTU Rota Calendars' })).scriptId : project.scriptId;
  log('Project: ' + id + (isNew ? ' (new)' : ''));
  await call('PUT', '/' + id + '/content', { files });
  const versionNumber = (await call('POST', '/' + id + '/versions', { description: 'Calendar helper' })).versionNumber;
  const config = { versionNumber, manifestFileName: 'appsscript', description: 'Calendar helper' };
  const made = isNew ? await call('POST', '/' + id + '/deployments', config)
    : await call('PUT', '/' + id + '/deployments/' + project.deploymentId, { deploymentConfig: Object.assign({ scriptId: id }, config) });
  log('Deployment: ' + made.deploymentId + ', version ' + versionNumber);
  return { scriptId: id, deploymentId: made.deploymentId };
}
module.exports = { main };
if (require.main === module) {
  const file = path.join(DIR, 'project.json');
  main(process.env, fetch, console.log, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null).catch(e => { console.error('STOPPED: ' + e.message); process.exit(1); });
}

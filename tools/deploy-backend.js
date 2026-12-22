// Checks or deploys apps-script/Code.gs to the live Apps Script project. Runs in GitHub Actions
// ("Backend" workflow, started by hand). Usage: node tools/deploy-backend.js check|deploy
// Needs two repository secrets: CLASPRC_JSON (made by "clasp login") and SCRIPT_ID.
// It replaces only the Code file. It never touches the spreadsheet, other files or the settings.
'use strict';
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), FILE = 'apps-script/Code.gs';
const API = 'https://script.googleapis.com/v1/projects/';

const tidy = s => String(s || '').replace(/\r\n/g, '\n').trim();
const versionOf = source => (String(source).match(/version: '([^']+)'/) || [])[1] || '';
// Accepts the files written by clasp 2 and clasp 3, also when copying from a terminal added line
// breaks, curly quotes or text around them. The values themselves never contain spaces.
function readSignIn(text) {
  const flat = String(text || '').replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, '');
  const pick = (...names) => { for (const n of names) { const m = flat.match(new RegExp('"' + n + '":"([^"]+)"')); if (m) return m[1]; } return ''; };
  const out = { client_id: pick('client_id', 'clientId'), client_secret: pick('client_secret', 'clientSecret'), refresh_token: pick('refresh_token') };
  const missing = Object.keys(out).filter(k => !out[k]);
  if (missing.length) throw new Error('CLASPRC_JSON has ' + flat.length + ' characters but no ' + missing.join(', ') + '. Run "cat ~/.clasprc.json" again and copy all of it.');
  return out;
}
// The live project with only its Code file replaced.
function withNewCode(files, source) {
  const code = files.filter(f => f.type === 'SERVER_JS' && f.name === 'Code');
  if (code.length !== 1) throw new Error('Expected one script file named Code, found: ' + files.map(f => f.name).join(', '));
  return files.map(f => ({ name: f.name, type: f.type, source: f === code[0] ? source : f.source }));
}
// An API deployment takes the web app settings from appsscript.json. Without them the site would lose its backend.
function checkManifest(files) {
  const file = files.find(f => f.name === 'appsscript'), web = file && JSON.parse(file.source).webapp;
  if (!web || web.access !== 'ANYONE_ANONYMOUS' || web.executeAs !== 'USER_DEPLOYING')
    throw new Error('appsscript.json does not say that the web app runs as you and is open to anyone (webapp: ' + JSON.stringify(web || null) + '). Nothing was changed.');
}

async function main(mode, env, fetchFn, log) {
  if (mode !== 'check' && mode !== 'deploy') throw new Error('Use check or deploy.');
  const signIn = readSignIn(env.CLASPRC_JSON), id = String(env.SCRIPT_ID || '').trim();
  if (!/^[\w-]{30,}$/.test(id)) throw new Error('SCRIPT_ID is missing or is not a script ID.');
  const url = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec/);
  const deploymentId = url[1], source = fs.readFileSync(path.join(ROOT, FILE), 'utf8'), target = versionOf(source);
  const auth = await fetchFn('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(Object.assign({ grant_type: 'refresh_token' }, signIn)) });
  const token = (await auth.json()).access_token;
  if (!token) throw new Error('Google did not accept the saved sign-in. Make a new CLASPRC_JSON.');
  const call = async (method, where, body) => {
    const r = await fetchFn(API + id + where, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error('Google refused ' + method + ' ' + (where || '/') + ': ' + ((j.error || {}).message || r.status));
    return j;
  };
  const point = (versionNumber, description) => call('PUT', '/deployments/' + deploymentId, { deploymentConfig: { scriptId: id, versionNumber, manifestFileName: 'appsscript', description } });
  // Asks the live app itself. The call without a sign-in is refused, which is enough to see that it runs.
  const answers = async () => {
    const r = await fetchFn(url[0], { method: 'POST', body: JSON.stringify({ fn: 'getStartupPayload', args: [] }), headers: { 'Content-Type': 'text/plain' } });
    try { const j = JSON.parse(await r.text()); return j.ok ? j.result.app.version : ''; } catch (e) { return ''; }
  };

  const content = await call('GET', '/content'), deployment = await call('GET', '/deployments/' + deploymentId);
  const before = deployment.deploymentConfig.versionNumber, live = await call('GET', '/content?versionNumber=' + before);
  const codeOf = c => (c.files.find(f => f.name === 'Code' && f.type === 'SERVER_JS') || {}).source;
  const files = withNewCode(content.files, source);
  log('Files in the project: ' + content.files.map(f => f.name).join(', '));
  log('Live: deployment version ' + before + ', code ' + versionOf(codeOf(live)));
  log('In the editor: code ' + versionOf(codeOf(content)));
  log('In this repository: code ' + target);
  log('Live code equals this repository: ' + (tidy(codeOf(live)) === tidy(source) ? 'yes' : 'no'));
  checkManifest(content.files);
  log('Web app settings: OK');
  // Never overwrite something typed straight into the editor.
  const known = execFileSync('git', ['log', '--all', '--format=%H', '--', FILE], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    .some(sha => { try { return tidy(execFileSync('git', ['show', sha + ':' + FILE], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 })) === tidy(codeOf(content)); } catch (e) { return false; } });
  log('Code in the editor is known to this repository: ' + (known ? 'yes' : 'no'));
  if (mode === 'check') return { before, known };
  if (!known) throw new Error('The editor holds code that is not in this repository. Nothing was changed.');
  if (tidy(codeOf(live)) === tidy(source)) { log('Already live. Nothing to do.'); return { before, after: before }; }

  await call('PUT', '/content', { files });
  const made = await call('POST', '/versions', { description: target });
  await point(made.versionNumber, target);
  let seen = '';
  for (let i = 0; i < 6 && seen !== target; i++) { if (i) await new Promise(r => setTimeout(r, env.WAIT_MS || 5000)); seen = await answers(); }
  if (seen !== target) {
    await point(before, 'Back to version ' + before);
    throw new Error('The live app answered "' + seen + '" instead of ' + target + '. Went back to deployment version ' + before + '.');
  }
  log('Deployed ' + target + ' as version ' + made.versionNumber + '. To go back, choose version ' + before + '.');
  return { before, after: made.versionNumber };
}
module.exports = { readSignIn, withNewCode, checkManifest, main };
if (require.main === module) main(process.argv[2], process.env, fetch, console.log).catch(e => { console.error('STOPPED: ' + e.message); process.exit(1); });

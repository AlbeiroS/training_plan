#!/usr/bin/env node
/* One-time Strava authorisation. Run it yourself in a terminal:

     node scripts/strava-auth.mjs

   It asks for your Strava API app's Client ID and Client Secret, opens Strava's
   "Authorize" page, catches the redirect on localhost, and stores three secrets
   on the GitHub repo with `gh secret set`:
     STRAVA_CLIENT_ID · STRAVA_CLIENT_SECRET · STRAVA_REFRESH_TOKEN
   Nothing is printed or written to disk. Needs `gh` logged in.

   In the Strava app settings (strava.com/settings/api) the
   "Authorization Callback Domain" must be:  localhost */

import http from 'node:http';
import readline from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';

const PORT = 8723;
const REDIRECT = 'http://localhost:' + PORT + '/callback';
const SCOPE = 'read,activity:read_all,profile:read_all';   // profile:read_all = HR zones + shoes
const REPO = 'AlbeiroS/training_plan';

function setSecret(name, value) {
  const r = spawnSync('gh', ['secret', 'set', name, '--repo', REPO], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error('gh secret set ' + name + ' failed');
}
function openBrowser(url) {
  /* Not `cmd /c start`: cmd treats every & in the URL as a command separator and
     Strava receives only client_id. rundll32 takes the URL as one argument. */
  const cmd = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
            : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const clientId = (await rl.question('Strava Client ID: ')).trim();
const clientSecret = (await rl.question('Strava Client Secret: ')).trim();
rl.close();

const auth = 'https://www.strava.com/oauth/authorize?' + new URLSearchParams({
  client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', approval_prompt: 'force', scope: SCOPE
});

const code = await new Promise((resolve, reject) => {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, REDIRECT);
    if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
    const c = u.searchParams.get('code'), err = u.searchParams.get('error');
    const granted = (u.searchParams.get('scope') || '').split(',');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (err || !c) { res.end('<h2>Strava said: ' + (err || 'no code') + '</h2>'); srv.close(); reject(new Error(err || 'no code')); return; }
    if (!granted.includes('activity:read_all') || !granted.includes('profile:read_all')) {
      res.end('<h2>Please tick every permission box and run the script again.</h2>');
      srv.close(); reject(new Error('missing scopes: got ' + granted.join(','))); return;
    }
    res.end('<h2>Done — you can close this tab and go back to the terminal.</h2>');
    srv.close(); resolve(c);
  }).listen(PORT, () => {
    console.log('\nOpening Strava in your browser. If it does not open, paste this:\n' + auth + '\n');
    openBrowser(auth);
  });
});

const r = await fetch('https://www.strava.com/oauth/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code' })
});
const d = await r.json();
if (!d.refresh_token) { console.error('Token exchange failed: HTTP ' + r.status + ' ' + (d.message || '')); process.exit(1); }

setSecret('STRAVA_CLIENT_ID', clientId);
setSecret('STRAVA_CLIENT_SECRET', clientSecret);
setSecret('STRAVA_REFRESH_TOKEN', d.refresh_token);
console.log('\nSaved STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET and STRAVA_REFRESH_TOKEN on ' + REPO + '.' +
            (d.athlete ? ' Authorised as ' + d.athlete.firstname + '.' : ''));

#!/usr/bin/env node
/* Strava → plan sync. Run by .github/workflows/strava-sync.yml; also runs locally.

     node scripts/strava-sync.mjs                    live: Strava API + Google Sheet
     node scripts/strava-sync.mjs --no-sheet         live, but leave the Sheet alone
     node scripts/strava-sync.mjs --fixture f.json   offline: normalised activities from a file

   Live mode needs STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_REFRESH_TOKEN.
   If Strava rotates the refresh token, the new one is written to the file named
   by NEW_REFRESH_TOKEN_FILE (the workflow stores it back into the repo secret).

   Output: plans/<plan>.strava.js (window.PLAN_ACTUALS), read by the page. It
   doubles as the cache — laps and HR-stream numbers are fetched once per run
   and kept there, so a normal sync costs a handful of API calls. */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build, clock, parseDay } from './strava/build.mjs';
import { refreshToken, client, fromSummary, fromDetail, fromStreams, hrZonesOf, feelOf, RateLimited } from './strava/api.mjs';
import { blockScore } from './strava/score.mjs';
import { buildContext, coachState, runCoach } from './coach/coach.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAN_ID = 'road-to-boston-2027';
const PLAN_FILE = path.join(ROOT, 'plans', PLAN_ID + '.js');
const OUT_FILE = path.join(ROOT, 'plans', PLAN_ID + '.strava.js');
const PAGES = [path.join(ROOT, PLAN_ID + '.html')];
const DETAIL_BUDGET = 40;          // new activities fetched per run (2 calls each; Strava allows 100 / 15 min)
const LOOKBACK_DAYS = 35;          // before the plan start, so the 28-day load ratio has history
const FEEL_DAYS = 28;              // the coach reads a whole block of notes; they are never cached (the snapshot is public), so re-read each sync

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

function loadGlobal(file, name) {
  if (!fs.existsSync(file)) return null;
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  return ctx.window[name] || null;
}
function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
}
const log = (...a) => console.log(...a);

/* ---------- gather activities ---------- */
async function fromStrava(plan, cache) {
  const env = process.env;
  for (const k of ['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'STRAVA_REFRESH_TOKEN']) {
    if (!env[k]) throw new Error(k + ' is not set');
  }
  const tok = await refreshToken({ clientId: env.STRAVA_CLIENT_ID, clientSecret: env.STRAVA_CLIENT_SECRET, refresh: env.STRAVA_REFRESH_TOKEN });
  if (tok.refresh && tok.refresh !== env.STRAVA_REFRESH_TOKEN) {
    if (env.NEW_REFRESH_TOKEN_FILE) fs.writeFileSync(env.NEW_REFRESH_TOKEN_FILE, tok.refresh);
    log('Strava issued a new refresh token' + (env.NEW_REFRESH_TOKEN_FILE ? ' (saved for the workflow)' : ' — NOT saved, set NEW_REFRESH_TOKEN_FILE'));
  }
  const api = client(tok.access);

  const after = Math.floor(parseDay(plan.start) / 1000) - LOOKBACK_DAYS * 86400;
  const summaries = await api.list(after);
  const hrZones = hrZonesOf(await api.zones().catch(() => null)) || cache.hrZones || null;

  const prev = Object.fromEntries((cache.activities || []).map((a) => [a.id, a]));
  const planStart = parseDay(plan.start);
  /* Time-in-zone is computed from the HR stream when an activity is first fetched.
     If the zones change in Strava (Settings → My Performance), every cached activity
     was split on the old zones — refetch just its stream and split it again. */
  const zk = JSON.stringify(hrZones);
  let fetched = 0, rezoned = 0, deferred = 0, felt = 0;
  const recent = Date.now() - FEEL_DAYS * 86400000;
  const acts = [];
  for (const s of summaries) {
    const a = fromSummary(s);
    const old = prev[a.id];
    if (old && old.detail) {
      Object.assign(a, { detail: true, laps: old.laps, best: old.best, zones: old.zones, drift: old.drift, zk: old.zk });
      if (new Date(s.start_date).getTime() >= recent) {
        try { a._feel = feelOf(await api.detail(a.id)); felt++; }
        catch (e) { if (!(e instanceof RateLimited)) throw e; }
      }
      if (a.zk !== zk && a.hr) {
        if (fetched + rezoned < DETAIL_BUDGET) {
          try {
            const st = await api.streams(a.id);
            const z = fromStreams(st, hrZones);
            Object.assign(a, { zones: z.zones, drift: z.drift, zk });
            rezoned++;
          } catch (e) {
            if (e instanceof RateLimited) deferred++; else throw e;
          }
        } else deferred++;
      }
    } else if (parseDay(a.start) >= planStart) {
      if (fetched < DETAIL_BUDGET) {
        try {
          const [d, st] = await Promise.all([api.detail(a.id), api.streams(a.id).catch(() => null)]);
          Object.assign(a, fromDetail(d, st, hrZones), { zk, _feel: feelOf(d) });
          fetched++;
        } catch (e) {
          if (e instanceof RateLimited) { deferred++; } else throw e;
        }
      } else deferred++;
    }
    acts.push(a);
  }
  log('Strava: ' + summaries.length + ' runs, ' + fetched + ' fetched in detail' +
      (rezoned ? ', ' + rezoned + ' re-split on new HR zones' : '') +
      (felt ? ', notes re-read on ' + felt + ' recent' : '') +
      (deferred ? ', ' + deferred + ' left for the next run' : '') + ', ' + api.calls() + ' API calls');

  /* shoes: mileage from /athlete, brand/model/description from /gear once */
  const me = await api.athlete();
  const oldShoes = Object.fromEntries((cache.shoes || []).map((s) => [s.id, s]));
  const shoes = [];
  for (const g of me.shoes || []) {
    let info = oldShoes[g.id];
    if (!info || info.desc == null) {
      const d = await api.gear(g.id).catch(() => ({}));
      info = { desc: d.description || '', model: [d.brand_name, d.model_name].filter(Boolean).join(' ') };
    }
    shoes.push({
      id: g.id, name: g.name || g.nickname || info.model || g.id, model: info.model, desc: info.desc,
      miles: g.distance / 1609.344, retired: !!g.retired,
      raceOnly: /race/i.test(info.desc || '')
    });
  }
  return { acts, hrZones, shoes };
}

/* ---------- Google Sheet (same endpoint the page used to write) ---------- */
async function sheetPull(cfg) {
  const u = cfg.url + '?plan=' + encodeURIComponent(PLAN_ID) + '&token=' + encodeURIComponent(cfg.token) + '&t=' + Date.now();
  const d = await (await fetch(u)).json();
  if (!d.ok) throw new Error('Sheet refused: ' + d.error);
  return d.logged || {};
}
async function sheetPush(cfg, changes) {
  const r = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // simple request; see CLAUDE.md
    body: JSON.stringify({ plan: PLAN_ID, token: cfg.token, changes })
  });
  const d = await r.json();
  if (!d.ok) throw new Error('Sheet refused: ' + d.error);
  return d.written;
}

/* Strava fills miles and time; a note typed by hand is kept.

   Hand-logged rows from before the sync can disagree with Strava on WHICH session a
   run belongs to (week 5: the Tuesday easy run was logged by hand under Tuesday's
   intervals; Strava files it under Wednesday's Z2). Showing both would count one run
   twice, so in any week Strava has runs for, a hand-logged row Strava did not match
   is dropped from the page — and its note moves onto the Strava run from that day.
   Weeks with no Strava runs at all keep their hand-logged rows. The Sheet rows are
   left alone either way. */
function merge(plan, strava, sheet, extras) {
  const out = {}, changes = [], noteFor = {};
  const weeksWithRuns = new Set(Object.keys(strava).map((k) => k.split('-')[0]).concat(Object.keys(extras || {})));
  const isManual = (n) => n && !/^Strava/.test(n);
  Object.keys(sheet).forEach((k) => {
    const v = sheet[k];
    if (!(+v.mi > 0) || strava[k]) return;
    const [w, i] = k.split('-').map(Number);
    if (!weeksWithRuns.has(String(w))) {
      out[k] = { mi: +v.mi, time: v.time || '', note: v.note || '', src: 'manual' };
      return;
    }
    const day = plan.weeks[w - 1].s[i].day;
    const home = Object.keys(strava).find((sk) => sk.split('-')[0] === String(w) && strava[sk].day === day);
    if (home && isManual(v.note) && !(sheet[home] && isManual(sheet[home].note))) noteFor[home] = v.note;
  });
  Object.keys(strava).forEach((k) => {
    const L = strava[k], old = sheet[k];
    const manualNote = old && isManual(old.note) ? old.note : noteFor[k] || '';
    const note = manualNote || L.note;
    out[k] = { ...L, note, auto: L.note, src: 'strava' };
    if (!old || +old.mi !== L.mi || (old.time || '') !== L.time || (old.note || '') !== note) {
      const [w, i] = k.split('-').map(Number);
      const s = plan.weeks[w - 1].s[i];
      changes.push({
        key: k, week: w, session: i, day: s.day, type: s.type, planned: s.mi,
        mi: L.mi, time: L.time, pace: clock(L.mi ? toSec(L.time) / L.mi : 0) + '/mi', note, done: true
      });
    }
  });
  return { logged: out, changes };
}
function toSec(t) { return String(t).split(':').map(Number).reduce((a, b) => a * 60 + b, 0); }

/* ---------- write + cache-bust ---------- */
function writeSnapshot(snap) {
  const body = JSON.stringify(snap, null, 1);
  const prev = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : '';
  const strip = (s) => s.replace(/"updated": "[^"]*",?/, '');
  const next = '/* Generated by scripts/strava-sync.mjs from Strava. Do not edit by hand. */\n' +
               'window.PLAN_ACTUALS = ' + body + ';\n';
  if (strip(prev) === strip(next)) return false;
  fs.writeFileSync(OUT_FILE, next);
  /* the data file has its own ?v= so a sync never has to touch the code links */
  const v = snap.updated.replace(/[^0-9]/g, '').slice(0, 12);
  PAGES.forEach((p) => {
    if (!fs.existsSync(p)) return;
    const html = fs.readFileSync(p, 'utf8');
    const out = html.replace(/(plans\/[\w-]+\.strava\.js)\?v=[\w.-]+/, '$1?v=' + v);
    if (out !== html) fs.writeFileSync(p, out);
  });
  return true;
}

/* ---------- coach ---------- */
/* Asks Claude only when there is a new run, a new note or a review due (coachState).
   --coach-dry prints what would be sent; --no-coach skips the call. */
async function coachStep(plan, metrics, logged, acts, today, previous) {
  const ctx = buildContext({ plan, metrics, logged, acts, today, score: metrics.score, previous });
  if (!ctx) return previous;
  const { key, seen, why } = coachState(ctx, previous);
  if (flag('--coach-dry')) { log(JSON.stringify(ctx, null, 1)); log('Coach key ' + key + (why ? ' (would call: ' + why + ')' : ' (unchanged)')); return previous; }
  if (flag('--no-coach')) return previous;
  if (!why) { log('Coach: nothing new since ' + previous.run.date); return previous; }
  if (!process.env.ANTHROPIC_API_KEY) { log('Coach: ANTHROPIC_API_KEY not set — skipped'); return previous; }
  log('Coach: called for a ' + why);
  const next = await runCoach(ctx, metrics.caps, log);
  /* a review stays on the page until the next one replaces it */
  return next ? { review: (previous && previous.review) || null, ...next, key, seen } : previous;
}

/* ---------- main ---------- */
async function main() {
  const plan = loadGlobal(PLAN_FILE, 'PLAN_DATA');
  const cache = loadGlobal(OUT_FILE, 'PLAN_ACTUALS') || {};
  const cfg = loadGlobal(path.join(ROOT, 'assets', 'sync-config.js'), 'SYNC');

  let src;
  if (opt('--fixture')) {
    src = JSON.parse(fs.readFileSync(opt('--fixture'), 'utf8'));
    log('Fixture: ' + src.acts.length + ' activities');
  } else {
    src = await fromStrava(plan, cache);
  }
  const today = opt('--today') || src.today || localToday();

  const { logged: stravaLogged, metrics } = build(plan, src.acts, { today, hrZones: src.hrZones, shoes: src.shoes });

  let sheet = {};
  const useSheet = !flag('--no-sheet') && !opt('--fixture') && cfg && cfg.url && cfg.token;
  if (useSheet) {
    try { sheet = await sheetPull(cfg); }
    catch (e) { log('Sheet read failed (' + e.message + ') — not writing to it this run'); }
  }
  const { logged, changes } = merge(plan, stravaLogged, sheet, metrics.extras);
  if (useSheet && changes.length) log('Sheet: ' + (await sheetPush(cfg, changes)) + ' rows written');
  else if (useSheet) log('Sheet: already up to date');

  /* the weighted block score (code) and the coach's read (Claude) */
  metrics.score = blockScore(plan, metrics, logged, today);
  const coach = await coachStep(plan, metrics, logged, src.acts, today, cache.coach || null);

  const keep = parseDay(plan.start) - LOOKBACK_DAYS * 86400000;
  const snap = {
    plan: PLAN_ID,
    updated: new Date().toISOString(),
    today,
    logged,
    metrics,
    coach,
    shoes: src.shoes || [],
    hrZones: src.hrZones || null,
    activities: src.acts.filter((a) => parseDay(a.start) >= keep)
      .sort((a, b) => (a.start < b.start ? -1 : 1))
      .map(({ _feel, ...a }) => ({ ...a, mi: Math.round(a.mi * 1000) / 1000 }))   // notes never reach the public file
  };
  log(writeSnapshot(snap) ? 'Wrote ' + path.relative(ROOT, OUT_FILE) : 'No change');
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });

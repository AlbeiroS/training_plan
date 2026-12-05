/* The coach: after a new run (or a new note about how a run felt), ask Claude for
   a read on that run, a read on the block, and — only when the data or the
   athlete's own notes call for it — concrete changes to the coming sessions.

   Runs inside the Strava sync. Needs ANTHROPIC_API_KEY; without it the sync
   carries on and the page shows the block score alone. One API call per new run
   or changed note; nothing is called when nothing changed.

   Privacy: Strava private notes and descriptions go to the API and nowhere else.
   The snapshot (a public file) keeps only Claude's answer and a hash of what was
   asked. Claude's answer can paraphrase a note ("left foot sore"), and that text
   IS public — the system prompt asks it to keep such mentions brief. */

import crypto from 'node:crypto';
import { clock, parseDay } from '../strava/build.mjs';

export const MODEL = 'claude-opus-5-5';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_MS = 86400000;
const M_PER_MI = 1609.344;
const NOTE_DAYS = 14;

const ATHLETE = [
  'Marathon PR 3:14:42. Eight-time Houston Marathon starter; qualified for Boston 2027.',
  'Runs five days a week: Mon Z1 recovery, Tue intervals, Wed Z2 easy, Thu tempo inside an easy run, Sat long run. Fri and Sun are rest days.',
  'Hard caps, not targets: 55 mi per week, 21 mi for the longest run.',
  'His heart rate runs high for the effort — long-standing and known, not a concern in itself. Since Dec 5 2026 his HR zones are set from a lactate-threshold HR of about 176, estimated from his races (10K avg 177, half avg 167), on the Friel scale: Z1 under 150, Z2 150–157, Z3 158–165, Z4 166–174, Z5 175+. Strava\'s defaults (Z2 131–144) were 10–13 bpm too low. Fresh, his easy Z2 pace is about 9:00–9:35/mi (HR ~150–157), which matches how easy feels to him; long runs at HR 158–162 have held under 3% decoupling. Fatigue shows as a higher HR at the same pace, so on easy days the HR cap (157) matters more than the pace. The zones are not lab-confirmed yet (a VO2max test is planned).',
  'The plan is his own design, derived from a 24-week framework (base, stride, cadence, taper). Respect it: suggest the smallest change that fixes a real problem.'
].join('\n');

const SYSTEM = `You are an experienced marathon coach reviewing one athlete's training after each run. You receive his plan, his recent training data from Strava, a block score computed in code, and his own notes about how runs felt.

Athlete:
${ATHLETE}

Write three things:
1. run — the most recent run. score 1-10 for how well it served its purpose in the plan (an easy day run easy scores high; a workout that hit its paces scores high; a run that ignored its purpose scores low). headline: one line, under 70 characters. summary: 2-3 short sentences with the numbers that matter.
2. block — the last four weeks as a whole. The numeric score is already computed; do not invent another. trend: up, steady or down. headline under 70 characters. summary: 2-3 sentences: what is working, what is the biggest risk, what to focus on next.
3. adjustments — changes to specific upcoming sessions (from "upcoming"), only when the data or his notes justify them. An empty list is the right answer when the plan is fine; do not suggest changes for the sake of it. At most three. Each names the plan week and day, the change in concrete terms (miles, pace, session type), the reason, and an urgency: now (before the next session), this_week, or consider.

Rules:
- How he feels outweighs good numbers. Pain, a niggle, unusual fatigue or poor sleep in his notes must shape the adjustments even when every metric looks fine: cut or swap the affected sessions first. For pain that persists, worsens, or changes how he runs, tell him to have it checked by a sports doctor or physiotherapist. Do not diagnose.
- Never propose anything over 55 mi in a week or 21 mi in one run, or more than about 10% above the previous week's volume. Never move the races.
- Ground every statement in the numbers or notes you were given. If data is missing, say so rather than guess.
- Paces are per mile. Be direct and brief; no greetings, no filler, no motivational slogans.
- Your text is shown on a public web page. Mention health details from his notes only as briefly as the advice needs ("sore left foot"), never more.
- Write in English.`;

const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['run', 'block', 'adjustments'],
  properties: {
    run: {
      type: 'object', additionalProperties: false, required: ['score', 'headline', 'summary'],
      properties: { score: { type: 'integer' }, headline: { type: 'string' }, summary: { type: 'string' } }
    },
    block: {
      type: 'object', additionalProperties: false, required: ['trend', 'headline', 'summary'],
      properties: { trend: { type: 'string', enum: ['up', 'steady', 'down'] }, headline: { type: 'string' }, summary: { type: 'string' } }
    },
    adjustments: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['week', 'day', 'urgency', 'change', 'reason'],
        properties: {
          week: { type: 'integer' },
          day: { type: 'string', enum: DAYS.concat('Any') },
          urgency: { type: 'string', enum: ['now', 'this_week', 'consider'] },
          change: { type: 'string' },
          reason: { type: 'string' }
        }
      }
    }
  }
};

/* ---------- what Claude sees ---------- */
const pace = (sec, mi) => (mi > 0 ? clock(sec / mi) + '/mi' : null);
const sessionDate = (plan, w, day) => parseDay(plan.start) + ((w - 1) * 7 + DAYS.indexOf(day)) * DAY_MS;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

function sessionOf(plan, w, i) {
  const s = plan.weeks[w - 1].s[i];
  return { week: w, day: s.day, type: s.type, planned_mi: s.mi, details: s.det, intent: s.feel };
}

export function buildContext({ plan, metrics, logged, acts, today, score, previous }) {
  const start = parseDay(plan.start), now = metrics.nowIdx;
  const runs = acts.filter((a) => a.mi >= 0.3 && parseDay(a.start) >= start).sort((a, b) => (a.start < b.start ? -1 : 1));
  const last = runs[runs.length - 1];
  if (!last) return null;

  /* which session the latest run was matched to */
  const key = Object.keys(logged).find((k) => logged[k].act === last.id);
  let matched = 'extra run, not matched to a planned session';
  if (key) { const [w, i] = key.split('-').map(Number); matched = sessionOf(plan, w, i); }

  const run = {
    date: last.start.slice(0, 10), weekday: DAYS[(new Date(last.start.slice(0, 10) + 'T12:00:00Z').getUTCDay() + 6) % 7],
    name: last.name, miles: Math.round(last.mi * 100) / 100, moving: clock(last.moving), pace: pace(last.moving, last.mi),
    avg_hr: last.hr ? Math.round(last.hr) : null, max_hr: last.hrMax || null, cadence_spm: last.cad || null,
    strava_relative_effort: last.re, marked_as_race: !!last.race, matched_session: matched,
    laps: (last.laps || []).map(([m, s, hr]) => ({ metres: m, pace: pace(s, m / M_PER_MI), hr: hr || null })),
    minutes_in_hr_zones_1_to_5: last.zones ? last.zones.map((s) => Math.round(s / 60)) : null,
    aerobic_decoupling_pct: last.drift,
    best_efforts: last.best ? Object.fromEntries(Object.entries(last.best).map(([k, s]) => [k, clock(s)])) : null
  };

  /* his own words: Strava notes on recent runs, notes typed in the Sheet */
  const notes = [];
  runs.filter((a) => a._feel).forEach((a) => {
    const f = a._feel;
    notes.push({ date: a.start.slice(0, 10), source: 'Strava', run: a.name,
                 note: [f.note, f.desc].filter(Boolean).join(' / ') || null, perceived_exertion_1_10: f.rpe });
  });
  const since = parseDay(today) - NOTE_DAYS * DAY_MS;
  Object.keys(logged).forEach((k) => {
    const L = logged[k];
    if (!L.note || /^Strava/.test(L.note)) return;
    const [w, i] = k.split('-').map(Number);
    const d = sessionDate(plan, w, plan.weeks[w - 1].s[i].day);
    if (d >= since) notes.push({ date: iso(d), source: 'Sheet', session: plan.weeks[w - 1].s[i].day + ' ' + plan.weeks[w - 1].s[i].type, note: L.note });
  });
  notes.sort((a, b) => (a.date < b.date ? -1 : 1));

  const first = Math.max(0, now - 3);
  const weeks = metrics.weeks.slice(first, now + 1).map((w) => {
    const z = w.zones, tot = z ? z.reduce((a, b) => a + b, 0) : 0;
    return {
      week: w.n, phase: plan.weeks[w.n - 1].phase, title: plan.weeks[w.n - 1].title,
      planned_mi: w.planned, run_mi: w.actual, runs: w.runs, longest_mi: w.longest,
      long_run: w.long ? { planned_mi: w.long.planned, run_mi: w.long.mi, pace: clock(w.long.pace) + '/mi', hr: w.long.hr, decoupling_pct: w.long.drift } : null,
      easy_share_of_hr_time: tot ? Math.round((z[0] + z[1]) / tot * 100) / 100 : null,
      strava_relative_effort: w.re
    };
  });

  /* the sessions an adjustment can touch: rest of this week + the next two */
  const dayIdx = Math.floor((parseDay(today) - start) / DAY_MS) % 7;
  const upcoming = [];
  for (let w = now; w <= now + 2 && w < plan.weeks.length; w++) {
    const W = plan.weeks[w];
    upcoming.push({
      week: W.n, phase: W.phase, title: W.title, dates: W.dates, total_mi: W.total, note: W.note,
      sessions: W.s.filter((s) => w > now || DAYS.indexOf(s.day) >= dayIdx).map((s) => ({ day: s.day, type: s.type, mi: s.mi, details: s.det }))
    });
  }

  return {
    today,
    plan: {
      title: plan.title, start: plan.start, current_week: now + 1, total_weeks: plan.weeks.length,
      races: plan.races.map((r) => ({ name: r.name, date: r.date, plan_week: r.week, goal: r.goal })),
      paces: plan.paces.map((p) => ({ zone: p.label, pace: p.pace })),
      phases: Object.fromEntries(Object.entries(plan.phases).map(([k, p]) => [k, { weeks: p.weeks, objective: p.objective }]))
    },
    latest_run: run,
    his_notes: notes,
    last_four_weeks: weeks,
    upcoming,
    indicators: {
      acute_chronic_load_ratio: metrics.acwr,
      easy_run_efficiency_trend: metrics.efficiency.slice(-6).map((e) => ({ date: e.date, metres_per_beat: e.ef, pace: clock(e.pace) + '/mi', hr: e.hr })),
      interval_sessions: metrics.intervals.slice(-3).map((x) => ({ date: x.date, reps: x.reps.map((r) => clock(r.pace) + '/mi @ ' + r.hr)})),
      marathon_estimate: metrics.predictor ? { time: clock(metrics.predictor.predicted), from: metrics.predictor.from + ' in ' + metrics.predictor.name + ' on ' + metrics.predictor.date } : null,
      alerts: metrics.alerts.map((a) => a.level + ': ' + a.title + ' — ' + a.detail),
      shoes_mi: metrics.shoes.map((s) => s.name + ' ' + s.miles)
    },
    block_score: score,
    previous_read: previous ? { for_run: previous.run && previous.run.date, run: previous.run && previous.run.headline,
                                block: previous.block && previous.block.headline, adjustments: previous.adjustments } : null
  };
}

/* Changes when there is a new run or a new/edited note — not on every sync. */
export function coachKey(ctx) {
  const basis = JSON.stringify({ run: ctx.latest_run.date + ctx.latest_run.name + ctx.latest_run.miles, notes: ctx.his_notes });
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

/* ---------- the call ---------- */
const cut = (s, n) => String(s || '').trim().slice(0, n);

function clean(out, ctx) {
  const weeks = new Set(ctx.upcoming.map((w) => w.week));
  return {
    run: { score: Math.max(1, Math.min(10, Math.round(+out.run.score || 0))), headline: cut(out.run.headline, 90), summary: cut(out.run.summary, 600) },
    block: { trend: out.block.trend, headline: cut(out.block.headline, 90), summary: cut(out.block.summary, 600) },
    adjustments: (out.adjustments || []).filter((a) => weeks.has(a.week)).slice(0, 3).map((a) => ({
      week: a.week, day: a.day, urgency: a.urgency, change: cut(a.change, 240), reason: cut(a.reason, 300)
    }))
  };
}

/* Returns the new coach object, or null when it could not be produced (the
   caller keeps the previous one). Never throws: a coach failure must not fail
   the sync. */
export async function runCoach(ctx, log) {
  /* loaded here, not at the top, so syncs without the coach need no npm install */
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // a safety-classifier false positive re-runs on another model instead of failing
      output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: 'Training data:\n' + JSON.stringify(ctx, null, 1) }]
    });
    if (res.stop_reason === 'refusal') { log('Coach: declined (' + ((res.stop_details && res.stop_details.category) || 'no category') + ') — keeping the previous read'); return null; }
    if (res.stop_reason === 'max_tokens') { log('Coach: answer cut off — keeping the previous read'); return null; }
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const out = clean(JSON.parse(text), ctx);
    log('Coach: ' + res.model + ', ' + res.usage.input_tokens + ' in / ' + res.usage.output_tokens + ' out tokens, ' + out.adjustments.length + ' adjustment(s)');
    return { at: new Date().toISOString(), model: res.model, run: { date: ctx.latest_run.date, ...out.run }, block: out.block, adjustments: out.adjustments };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) log('Coach: ANTHROPIC_API_KEY was rejected — keeping the previous read');
    else if (e instanceof Anthropic.RateLimitError) log('Coach: rate limited — will try again next sync');
    else if (e instanceof Anthropic.APIError) log('Coach: API error ' + e.status + ' — keeping the previous read');
    else log('Coach: failed (' + (e.message || e) + ') — keeping the previous read');
    return null;
  }
}

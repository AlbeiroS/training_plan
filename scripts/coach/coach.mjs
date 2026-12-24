/* The coach: after a new run (or a new note about how a run felt), ask Claude for
   a read on that run, a read on the block, how the athlete is feeling, and concrete
   changes to the coming sessions. At the end of each week it also reviews the week,
   and at the end of a hard block (before the down week) the whole plan.

   Whether the plan may go up, stay, or come down is decided in decide.mjs, not by
   Claude: Claude reads the feel out of the notes, code crosses it with the numbers.

   Runs inside the Strava sync. Needs ANTHROPIC_API_KEY; without it the sync
   carries on and the page shows the block score alone. One API call per new run
   or changed note; nothing is called when nothing changed.

   Privacy: Strava private notes and descriptions go to the API and nowhere else.
   The snapshot (a public file) keeps only Claude's answer and a hash of what was
   asked. Claude's answer can paraphrase a note ("left foot sore"), and that text
   IS public — the system prompt asks it to keep such mentions brief. */

import crypto from 'node:crypto';
import { clock, parseDay } from '../strava/build.mjs';
import { VERDICTS, allowed, endsBlock, idOf, readNumbers, reviewDue, verdictFor } from './decide.mjs';

export const MODEL = 'claude-opus-5-5';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_MS = 86400000;
const M_PER_MI = 1609.344;
const NOTE_DAYS = 28;              // one block: three building weeks and a down week
const VERSION = 3;                 // bump when the prompt or rules change, to get a fresh read

const ATHLETE = [
  'Marathon PR 3:14:42. Eight-time Houston Marathon starter; qualified for Boston 2027.',
  'Runs five days a week: Mon Z1 recovery, Tue intervals, Wed Z2 easy, Thu tempo inside an easy run, Sat long run. Fri and Sun are rest days.',
  'Hard caps, not targets: 55 mi per week, 21 mi for the longest run.',
  'His heart rate runs high for the effort — long-standing and known, not a concern in itself. Since Dec 5 2026 his HR zones are set from a lactate-threshold HR of about 176, estimated from his races (10K avg 177, half avg 167), on the Friel scale: Z1 under 150, Z2 150–157, Z3 158–165, Z4 166–174, Z5 175+. Strava\'s defaults (Z2 131–144) were 10–13 bpm too low. Fresh, his easy Z2 pace is about 9:00–9:35/mi (HR ~150–157), which matches how easy feels to him; long runs at HR 158–162 have held under 3% decoupling. Fatigue shows as a higher HR at the same pace, so on easy days the HR cap (157) matters more than the pace. The zones are not lab-confirmed yet (a VO2max test is planned).',
  'The plan is his own design, derived from a 24-week framework (base, stride, cadence, taper). Treat it as a strong starting point that should adapt to him, not as a fixed target.'
].join('\n');

const SYSTEM = `You are an experienced marathon coach reviewing one athlete's training after each run. You receive his plan, his recent training data from Strava, a block score and a decision table computed in code, and his own notes about how runs felt.

He wants a training plan that adapts: when the numbers AND how he feels are both good, ask more of him; when he is worn down or hurt, protect his recovery. Judge the training he is actually absorbing, not only whether he followed the plan.

Athlete:
${ATHLETE}

Write:
1. feel — how he is doing as a person, read ONLY from his_notes (words and perceived exertion). Weigh the last 14 days most. state: good (notes sound comfortable, strong or positive), tired (heavy legs, poor sleep, struggling, runs feeling harder than they should), pain (pain, a niggle, illness or injury that is current or not clearly gone), unknown (no notes, or notes that only describe the run without saying how it felt). When notes conflict, the latest wins, but do not dismiss a repeated complaint. One hard workout that felt hard is normal, not tired. pain_last_14_days: true if any note in that time mentions pain, injury or illness, even if resolved. summary: one or two sentences saying what in the notes led you there; say plainly when he has not told you enough.
2. verdict — headline (under 80 characters) and reason (2-3 sentences). The verdict word itself is not yours: look it up in decision.verdict_by_feel using your feel state, and explain that one. (push becomes hold when pain_last_14_days is true.) Name the numbers and the feel that lead to it. When it is hold, say what would have to be true to push, using decision.room_to_push.
3. run — the most recent run. score 1-10 for how well it served its purpose (an easy day run easy scores high; a run that ignored its purpose scores low). headline: one line, under 80 characters. summary: 2-3 short sentences with the numbers that matter. Reps or tempo faster than planned at the same or lower heart rate are a sign of fitness; the same speed bought with a rising heart rate is not. Say which one it was.
4. block — the last four weeks as a whole. The block score is already computed and measures how closely he followed the plan, not how fit he is; do not invent another. trend: up, steady or down. headline under 80 characters. summary: 2-3 sentences: what is working, what is the biggest risk, what to focus on next.
5. adjustments — changes to specific sessions in "upcoming". At most three. An empty list is right when nothing should change.
6. review — only when "review_due" is present; see below.

What each verdict allows:
- push: propose exactly one step up (direction push): one lever, not several. Prefer pace or quality over miles when weekly mileage is already near the cap. Be specific, e.g. a pace range 5 s/mi quicker, one more rep, one more mile at marathon pace. Never in a down week, taper, recovery or race week.
- hold: no change that makes training harder. You may still suggest small easier or clarifying changes. If he is tired while the numbers are fine, trimming one session is reasonable.
- ease: cut real load in the next 7-10 days: shorten or swap the hardest session first, then volume.
- recover: replace running that could aggravate it with rest or easy running, now. For pain that persists, worsens, or changes how he runs, tell him to have it checked by a sports doctor or physiotherapist. Do not diagnose.

Each adjustment names the plan week, the day ("Any" for a change that covers a whole week or phase), direction (push = harder, ease = easier, same = clarifies or swaps at equal load), new_mi (the session's new total miles, or null when miles do not change), the change in concrete terms, the reason, and an urgency: now (before the next session), this_week, or consider. He approves every change himself; write them as proposals.

Reviews:
- review_due.kind "week": look back at the week just finished and at the next two. summary: 2-3 sentences. adjustments: usually none, at most two.
- review_due.kind "block": the last hard week before a down week. This is the moment to rethink the plan. Look at every week so far, all his notes, the fitness trend, and every remaining week up to the goal race. In summary (4-6 sentences) answer: is he adapting, how much load has he really absorbed, are the training paces still right for his current fitness, and should the rest of the plan stay, go up or come down. adjustments: up to five, on any remaining week, including changes to training paces (day "Any", first week it applies). They still obey the verdict.
- Items in the review must not repeat items in "adjustments"; when a review is due, put session changes in the review and leave "adjustments" for anything needed before the next session.

Rules:
- How he feels outweighs good numbers.
- Never propose anything over 55 mi in a week or 21 mi in one run, or a non-down week more than about 10% above the last hard week. Never move the races.
- "decisions" lists changes he already approved or declined. Do not propose a declined change again unless something new justifies it, and judge whether approved ones are working.
- A low load ratio right after a down week, or in a week that is not finished, is expected; it is not by itself a reason to add training.
- Ground every statement in the numbers or notes you were given. If data is missing, say so rather than guess.
- Paces are per mile. Be direct and brief; no greetings, no filler, no motivational slogans.
- Your text is shown on a public web page. Never quote his notes. Mention health details only as briefly as the advice needs ("sore left foot"), never more, and leave out anything personal that is not about training.
- Write every text field in Spanish: clear, everyday Latin American Spanish, speaking to him directly as "tú" (never "usted", never about him as "él"). Keep the JSON keys and enum values in English. Day and month names in Spanish (sábado, 17 de enero). Paces, distances and session shorthand stay as they are (7:30–7:40/mi, mi, 4 × 1200 m, tempo, Z2). Say "ritmo de maratón" for MP, "pulso" for heart rate, "repeticiones" for reps, "semana de descarga" for a down week, and explain decoupling in plain words ("cuánto cae tu ritmo por latido en la segunda mitad"), not as a loan word. In the verdict, call the four answers exigir más, mantener, bajar, recuperar, and do not mention "the decision table".`;

const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const CHANGES = {
  type: 'array',
  items: obj({
    week: { type: 'integer' }, day: { type: 'string', enum: DAYS.concat('Any') },
    direction: { type: 'string', enum: ['push', 'ease', 'same'] },
    new_mi: { anyOf: [{ type: 'number' }, { type: 'null' }] },
    urgency: { type: 'string', enum: ['now', 'this_week', 'consider'] },
    change: str, reason: str
  })
};
/* feel comes first: the verdict is explained after the notes are read, not before */
export const schemaFor = (ctx) => obj({
  feel: obj({ state: { type: 'string', enum: ['good', 'tired', 'pain', 'unknown'] }, pain_last_14_days: { type: 'boolean' }, summary: str }),
  verdict: obj({ headline: str, reason: str }),
  run: obj({ score: { type: 'integer' }, headline: str, summary: str }),
  block: obj({ trend: { type: 'string', enum: ['up', 'steady', 'down'] }, headline: str, summary: str }),
  adjustments: CHANGES,
  ...(ctx.review_due ? { review: obj({ headline: str, summary: str, adjustments: CHANGES }) } : {})
});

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

  const review = reviewDue(plan, metrics, logged, today, previous);
  const whole = review && review.kind === 'block';
  const numbers = readNumbers(plan, metrics, logged, today, notes.map((n) => n.date));

  const first = whole ? 0 : Math.max(0, now - 3);
  const weeks = metrics.weeks.slice(first, now + 1).map((w) => {
    const z = w.zones, tot = z ? z.reduce((a, b) => a + b, 0) : 0;
    return {
      week: w.n, phase: plan.weeks[w.n - 1].phase, title: plan.weeks[w.n - 1].title,
      planned_mi: w.planned, run_mi: w.actual, runs: w.runs, longest_mi: w.longest,
      long_run: w.long ? { planned_mi: w.long.planned, run_mi: w.long.mi, pace: clock(w.long.pace) + '/mi', hr: w.long.hr, decoupling_pct: w.long.drift } : null,
      easy_share_of_hr_time: tot ? Math.round((z[0] + z[1]) / tot * 100) / 100 : null,
      training_load: w.load, load_ratio_at_week_end: metrics.load[w.n - 1]
    };
  });

  /* the sessions an adjustment can touch: the rest of this week and the next two —
     or, in a block review, everything up to the goal race */
  const horizon = whole ? plan.weeks.length : now + 2;
  const dayIdx = Math.floor((parseDay(today) - start) / DAY_MS) % 7;
  const upcoming = [];
  for (let w = now; w <= horizon && w < plan.weeks.length; w++) {
    const W = plan.weeks[w];
    upcoming.push({
      week: W.n, phase: W.phase, title: W.title, dates: W.dates, total_mi: W.total, note: W.note,
      down_week: w > 0 && endsBlock(plan, w - 1),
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
    ...(review ? { review_due: review } : {}),
    decision: { numbers: numbers.state, fatigue_signals: numbers.signals, room_to_push: numbers.checks,
                runs_with_notes_in_14_days: numbers.notes14, verdict_by_feel: VERDICTS[numbers.state] },
    decisions: plan.decisions || [],
    [whole ? 'every_week_so_far' : 'last_four_weeks']: weeks,
    upcoming,
    indicators: {
      acute_chronic_load_ratio: metrics.acwr,
      easy_run_efficiency_trend: metrics.efficiency.slice(whole ? 0 : -8).map((e) => ({ date: e.date, metres_per_beat: e.ef, pace: clock(e.pace) + '/mi', hr: e.hr })),
      interval_sessions: metrics.intervals.slice(whole ? 0 : -3).map((x) => ({ date: x.date, reps: x.reps.map((r) => clock(r.pace) + '/mi @ ' + r.hr)})),
      marathon_estimate: metrics.predictor ? { time: clock(metrics.predictor.predicted), from: metrics.predictor.from + ' in ' + metrics.predictor.name + ' on ' + metrics.predictor.date } : null,
      alerts: metrics.alerts.map((a) => a.level + ': ' + a.title + ' — ' + a.detail),
      shoes_mi: metrics.shoes.map((s) => s.name + ' ' + s.miles)
    },
    block_score: score,
    previous_read: previous ? { for_run: previous.run && previous.run.date, run: previous.run && previous.run.headline,
                                block: previous.block && previous.block.headline, adjustments: previous.adjustments,
                                verdict: previous.verdict && previous.verdict.call, last_review: previous.review || null } : null
  };
}

/* A call is due for a new run, a new or edited note, or a review not yet written —
   not on every sync, and not because an old note aged out of the window.
   `seen` holds one fingerprint per note. The snapshot is public and notes are short
   enough to guess, so they are keyed with a secret only the workflow has. */
export function coachState(ctx, previous) {
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  const mac = (s) => crypto.createHmac('sha256', process.env.STRAVA_CLIENT_SECRET || 'local').update(s).digest('hex').slice(0, 12);
  const key = h(VERSION + ctx.latest_run.date + ctx.latest_run.name + ctx.latest_run.miles);
  const seen = ctx.his_notes.map((n) => mac(JSON.stringify(n)));
  const known = new Set((previous && previous.seen) || []);
  const why = !previous || previous.key !== key ? 'new run'
            : seen.some((x) => !known.has(x)) ? 'new note'
            : ctx.review_due && (previous.review || {}).week !== ctx.review_due.week ? ctx.review_due.kind + ' review' : null;
  /* remember notes that could not be re-read this time, so they do not look new next time */
  return { key, seen: [...new Set(seen.concat((previous && previous.seen) || []))].slice(0, 80), why };
}

/* ---------- the call ---------- */
const cut = (s, n) => String(s || '').trim().slice(0, n);

export function clean(out, ctx, caps) {
  const numbers = { state: ctx.decision.numbers, notes14: ctx.decision.runs_with_notes_in_14_days };
  const v = verdictFor(numbers, out.feel);
  const changes = (list, max, call = v.verdict) => allowed(list, call, ctx.upcoming, caps, max).map((a) => ({
    id: idOf(a), week: a.week, day: a.day, direction: a.direction, new_mi: a.new_mi, urgency: a.urgency, change: cut(a.change, 320), reason: cut(a.reason, 400)
  }));
  const due = ctx.review_due;
  const inReview = due && out.review ? changes(out.review.adjustments, due.kind === 'block' ? 5 : 2) : [];
  const pushed = inReview.some((a) => a.direction === 'push');      // one step up in total, not one per list
  return {
    verdict: { call: v.verdict, feel: v.feel, numbers: numbers.state, headline: cut(out.verdict.headline, 120), reason: cut(out.verdict.reason, 800),
               feel_note: cut(out.feel.summary, 400), signals: ctx.decision.fatigue_signals, checks: ctx.decision.room_to_push },
    run: { score: Math.max(1, Math.min(10, Math.round(+out.run.score || 0))), headline: cut(out.run.headline, 120), summary: cut(out.run.summary, 800) },
    block: { trend: out.block.trend, headline: cut(out.block.headline, 120), summary: cut(out.block.summary, 800) },
    adjustments: changes(out.adjustments, 3, pushed ? 'hold' : v.verdict),
    ...(due && out.review ? { review: { ...due, call: v.verdict, headline: cut(out.review.headline, 120), summary: cut(out.review.summary, due.kind === 'block' ? 1800 : 900),
                                        adjustments: inReview } } : {})
  };
}

/* Returns the new coach object, or null when it could not be produced (the
   caller keeps the previous one). Never throws: a coach failure must not fail
   the sync. */
export async function runCoach(ctx, caps, log) {
  /* loaded here, not at the top, so syncs without the coach need no npm install */
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // a safety-classifier false positive re-runs on another model instead of failing
      output_config: { effort: 'high', format: { type: 'json_schema', schema: schemaFor(ctx) } },
      system: SYSTEM,
      messages: [{ role: 'user', content: 'Training data:\n' + JSON.stringify(ctx, null, 1) }]
    });
    if (res.stop_reason === 'refusal') { log('Coach: declined (' + ((res.stop_details && res.stop_details.category) || 'no category') + ') — keeping the previous read'); return null; }
    if (res.stop_reason === 'max_tokens') { log('Coach: answer cut off — keeping the previous read'); return null; }
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const raw = JSON.parse(text), out = clean(raw, ctx, caps);
    const dropped = raw.adjustments.length - out.adjustments.length + (raw.review ? raw.review.adjustments.length - out.review.adjustments.length : 0);
    log('Coach: ' + res.model + ', ' + res.usage.input_tokens + ' in / ' + res.usage.output_tokens + ' out tokens, ' + out.adjustments.length + ' adjustment(s), verdict ' + out.verdict.call +
        (out.review ? ', ' + out.review.kind + ' review' : '') + (dropped ? ', ' + dropped + ' suggestion(s) dropped by the rules' : ''));
    const at = new Date().toISOString();
    if (out.review) out.review.at = at;
    return { at, model: res.model, ...out, run: { date: ctx.latest_run.date, ...out.run } };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) log('Coach: ANTHROPIC_API_KEY was rejected — keeping the previous read');
    else if (e instanceof Anthropic.RateLimitError) log('Coach: rate limited — will try again next sync');
    else if (e instanceof Anthropic.APIError) log('Coach: API error ' + e.status + ' — keeping the previous read');
    else log('Coach: failed (' + (e.message || e) + ') — keeping the previous read');
    return null;
  }
}

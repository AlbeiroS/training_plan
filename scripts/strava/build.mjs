/* Pure part of the Strava sync: no network, no files. Takes the plan and a list
   of normalised activities, returns what the page shows and what the Sheet gets.

   A normalised activity (see api.mjs → normalize) is:
     { id, name, start:'2026-12-01T11:53:38', mi, moving, elapsed, hr, hrMax, re,
       cad, gear, race, laps:[[metres, seconds, hr]], best:{'10k':2693,...},
       zones:[s,s,s,s,s] | null, drift: % | null }

   Every number that reaches the page is computed here, so the page only draws. */

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const M_PER_MI = 1609.344;
const CAP_WEEK = 55, CAP_LONG = 21;           // hard caps from CLAUDE.md
const RIEGEL = 1.06;
const MARATHON_M = 42195;

/* ---------- small helpers ---------- */
export function parseDay(iso) {               // '2026-12-01...' → UTC-midnight ms of that local date
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
const DAY_MS = 86400000;
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;

export function clock(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
}
/* '10:00 – 10:30' → [600, 630] seconds per mile; '~6:00' → [360, 360] */
export function paceRange(str) {
  const t = String(str || '').match(/\d+:\d\d/g) || [];
  const s = t.map((x) => { const [m, ss] = x.split(':').map(Number); return m * 60 + ss; });
  return s.length ? [Math.min(...s), Math.max(...s)] : null;
}
function paceTable(plan) {
  const out = {};
  (plan.paces || []).forEach((p) => { out[p.key] = paceRange(p.pace); });
  return out;
}

/* ---------- 1 · what kind of run was it ---------- */
/* Decided from the run itself (laps, distance, race flag), never from the day —
   so a Tuesday workout run on Wednesday still finds the Tuesday session. */
export function classify(a, paces, longPlanned) {
  if (a.race) return 'race';
  const intSlow = (paces.interval || [430, 430])[1] + 20;     // 7:10 → 7:30/mi
  const tmpSlow = (paces.tempo || [460, 460])[1] + 15;        // 7:40 → 7:55/mi
  const longMin = Math.max(8, 0.75 * (longPlanned || 10));
  if (a.mi >= longMin) return 'long';
  const laps = a.laps || [];
  const reps = laps.filter(([m, s]) => m >= 300 && m <= 1700 && s > 0 && (s / m) * M_PER_MI <= intSlow);
  if (reps.length >= 3) return 'interval';
  const fast = tempoLaps(a, paces).reduce((t, [m]) => t + m, 0);
  if (fast >= 3000) return 'tempo';
  return 'easy';
}

/* Tempo laps: miles at tempo pace — or, for a tempo run slower than planned, miles
   clearly faster than the rest of the run (45+ s/mi under its median lap) and no
   slower than marathon pace + 10 s. Dec 10's 2 easy + 3 × 8:08 + 2 easy is a tempo
   session run at MP; an easy run with a slightly quicker finish is not. */
export function tempoLaps(a, paces) {
  const tmpSlow = (paces.tempo || [460, 460])[1] + 15;        // 7:40 → 7:55/mi
  const mpSlow = (paces.mp || [485, 485])[1] + 10;            // 8:05 → 8:15/mi
  const laps = (a.laps || []).filter(([m, s]) => m >= 1000 && s > 0);
  const pace = ([m, s]) => (s / m) * M_PER_MI;
  const sorted = laps.map(pace).sort((x, y) => x - y);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  return laps.filter((l) => pace(l) <= tmpSlow || (pace(l) <= mpSlow && pace(l) <= median - 45));
}

/* How well a run of `kind` stands in for a planned session of `type`.
   0 = never: an easy jog does not tick off an interval session. */
const COMPAT = {
  easy:     { z1: 3, z2: 3, long: 1 },
  interval: { z1: 1, z2: 1, interval: 3, tempo: 2 },
  tempo:    { z1: 1, z2: 1, interval: 2, tempo: 3, long: 1 },
  long:     { z2: 1, long: 3, race: 1 },
  race:     { interval: 2, tempo: 2, long: 1, race: 3 }
};

/* Interval reps: the fast laps of a workout. */
export function repsOf(a, paces) {
  const intSlow = (paces.interval || [430, 430])[1] + 20;
  return (a.laps || [])
    .filter(([m, s]) => m >= 300 && m <= 1700 && s > 0 && (s / m) * M_PER_MI <= intSlow)
    .map(([m, s, hr]) => ({ m, s, hr: hr || null }));
}

function noteFor(a, kind, session, paces) {
  const bits = ['Strava'];
  const day = DAYS[(new Date(parseDay(a.start)).getUTCDay() + 6) % 7];
  if (session && day !== session.day) bits.push('ran ' + day);
  if (session && COMPAT[kind] && (COMPAT[kind][session.type] || 0) < 3) bits.push('as ' + kind);
  if (kind === 'interval') {
    const reps = repsOf(a, paces);
    const ss = reps.map((r) => r.s);
    const m = Math.round(reps.reduce((t, r) => t + r.m, 0) / reps.length / 100) * 100;
    bits.push(reps.length + '×' + m + 'm ' + clock(Math.min(...ss)) + '–' + clock(Math.max(...ss)));
  }
  if (kind === 'tempo') {
    const tl = tempoLaps(a, paces), ps = tl.map(([m, s]) => (s / m) * M_PER_MI);
    const mi = tl.reduce((t, [m]) => t + m, 0) / M_PER_MI;
    if (tl.length) bits.push(r1(mi) + ' mi tempo ' + clock(Math.min(...ps)) + (tl.length > 1 ? '–' + clock(Math.max(...ps)) : ''));
  }
  if (a.hr) bits.push('HR ' + Math.round(a.hr));
  if (a.drift != null && a.moving >= 3600) bits.push('drift ' + r1(a.drift) + '%');
  return bits.join(' · ');
}

/* ---------- 2 · match runs to sessions, week by week ---------- */
export function match(plan, acts) {
  const paces = paceTable(plan);
  const start = parseDay(plan.start);
  const byWeek = {};
  acts.forEach((a) => {
    const d = Math.floor((parseDay(a.start) - start) / DAY_MS);
    if (d < 0) return;
    const n = Math.floor(d / 7) + 1;
    if (n > plan.weeks.length) return;
    (byWeek[n] = byWeek[n] || []).push({ a, dow: d % 7 });
  });

  const logged = {}, extras = {}, kinds = {};
  plan.weeks.forEach((w) => {
    const runs = byWeek[w.n] || [];
    const longPlanned = Math.max(0, ...w.s.filter((s) => s.type === 'long').map((s) => s.mi));
    runs.forEach((r) => { r.kind = classify(r.a, paces, longPlanned); kinds[r.a.id] = r.kind; });
    const sess = w.s.map((s, i) => ({ s, i, dow: DAYS.indexOf(s.day) })).filter((x) => x.s.mi > 0);

    const pairs = [];
    runs.forEach((r, ri) => sess.forEach((x, si) => {
      let c = (COMPAT[r.kind] || {})[x.s.type] || 0;
      // an easy run stands in for a long run only if it covered half of it:
      // a 7 mi jog is not Saturday's 18 (it was matched there on Dec 10)
      if (r.kind === 'easy' && x.s.type === 'long' && r.a.mi < 0.5 * x.s.mi) c = 0;
      if (c > 0) pairs.push({ ri, si, score: c * 10 - Math.abs(r.dow - x.dow) * 3, c });
    }));
    pairs.sort((p, q) => q.score - p.score || p.ri - q.ri);
    const usedR = {}, usedS = {};
    pairs.forEach((p) => {
      if (usedR[p.ri] || usedS[p.si]) return;
      usedR[p.ri] = usedS[p.si] = 1;
      const { a, kind } = runs[p.ri], x = sess[p.si];
      logged[w.n + '-' + x.i] = {
        mi: r2(a.mi),
        time: clock(a.race ? a.elapsed : a.moving),
        note: noteFor(a, kind, x.s, paces),
        act: a.id, day: DAYS[runs[p.ri].dow], kind, fit: p.c
      };
    });
    runs.forEach((r, ri) => {
      if (usedR[ri]) return;
      (extras[w.n] = extras[w.n] || []).push({
        act: r.a.id, day: DAYS[r.dow], kind: r.kind, mi: r2(r.a.mi),
        time: clock(r.a.moving), note: noteFor(r.a, r.kind, null, paces)
      });
    });
  });
  return { logged, extras, kinds };
}

/* Training load of one run: minutes in each HR zone × the zone number (Edwards).
   Not Strava's relative effort: Strava does not rescore old runs when the zones
   change, so after Dec 5 2026 the same run scored ~30% less and the load ratio read
   0.54 instead of 0.73. The sync re-splits every run on the current zones, so this
   stays comparable. Without HR zones: relative effort × 2 (its rough scale against
   this one), or easy-run minutes. */
export function loadOf(a) {
  const sec = a.zones ? a.zones.reduce((t, s) => t + s, 0) : 0;
  if (sec >= a.moving * 0.5) return a.zones.reduce((t, s, i) => t + (s / 60) * (i + 1), 0) * Math.max(1, a.moving / sec);
  return a.re != null ? a.re * 2 : (a.moving / 60) * 2;
}

/* ---------- 3 · indicators ---------- */
export function metrics(plan, acts, { logged, extras, kinds }, ctx) {
  const paces = paceTable(plan);
  const start = parseDay(plan.start);
  const today = parseDay(ctx.today);
  const nowIdx = Math.floor((today - start) / DAY_MS / 7);           // 0-based week index
  const byId = Object.fromEntries(acts.map((a) => [a.id, a]));
  const inWeek = (a) => Math.floor((parseDay(a.start) - start) / DAY_MS / 7) + 1;

  /* --- per week --- */
  const weeks = plan.weeks.map((w) => {
    const runs = acts.filter((a) => inWeek(a) === w.n);
    const actual = runs.reduce((t, a) => t + a.mi, 0);
    const zones = [0, 0, 0, 0, 0];
    let zSec = 0, moving = 0, re = 0, effort = 0;
    runs.forEach((a) => {
      moving += a.moving; re += a.re || 0; effort += loadOf(a);
      if (a.zones) a.zones.forEach((s, i) => { zones[i] += s; zSec += s; });
    });
    /* the long run: the session the plan calls long (or race), as matched */
    let longRun = null;
    w.s.forEach((s, i) => {
      if (s.type !== 'long' && s.type !== 'race') return;
      const L = logged[w.n + '-' + i];
      if (!L) return;
      const a = byId[L.act];
      longRun = { planned: s.mi, mi: r2(a.mi), pace: Math.round(a.moving / a.mi),
                  hr: a.hr ? Math.round(a.hr) : null, drift: a.drift != null ? r1(a.drift) : null,
                  act: a.id };
    });
    /* longest single run that week, whatever it was matched to */
    const longest = runs.reduce((m, a) => Math.max(m, a.mi), 0);
    return {
      n: w.n, planned: w.total, actual: r2(actual), runs: runs.length,
      longest: r2(longest), long: longRun,
      zones: zSec ? zones.map((s) => Math.round(s)) : null,
      zoneCover: moving ? r2(Math.min(1, zSec / moving)) : 0,
      re: Math.round(re), load: Math.round(effort)
    };
  });

  /* --- training load: acute (7 d) vs chronic (28 d), see loadOf() --- */
  const loadOn = {};
  acts.forEach((a) => {
    const d = parseDay(a.start);
    loadOn[d] = (loadOn[d] || 0) + loadOf(a);
  });
  function acwrAt(day) {
    let acute = 0, chronic = 0;
    for (let k = 0; k < 28; k++) {
      const v = loadOn[day - k * DAY_MS] || 0;
      if (k < 7) acute += v;
      chronic += v;
    }
    chronic /= 4;
    return chronic > 0 ? r2(acute / chronic) : null;
  }
  const load = weeks.map((w, i) => {
    const end = Math.min(start + (i * 7 + 6) * DAY_MS, today);
    return i <= nowIdx ? acwrAt(end) : null;
  });
  const acwr = acwrAt(today);

  /* --- easy-run efficiency: metres per heartbeat --- */
  const efficiency = acts
    .filter((a) => kinds[a.id] === 'easy' && a.hr && a.moving > 1200 && parseDay(a.start) >= start)
    .map((a) => ({
      date: a.start.slice(0, 10), act: a.id,
      ef: r2((a.mi * M_PER_MI) / a.moving * 60 / a.hr),
      pace: Math.round(a.moving / a.mi), hr: Math.round(a.hr)
    }));

  /* --- interval sessions: each rep against the plan's interval pace --- */
  const intervals = acts
    .filter((a) => kinds[a.id] === 'interval')
    .map((a) => ({
      date: a.start.slice(0, 10), week: inWeek(a), act: a.id,
      reps: repsOf(a, paces).map((r) => ({ m: r.m, s: r.s, pace: Math.round((r.s / r.m) * M_PER_MI), hr: r.hr }))
    }));

  /* --- marathon predictor: Riegel from the best recent RACE effort. Training
     runs are left out on purpose — a 10K inside an interval session predicts a
     marathon nobody is going to run. Tick "Race" on an activity to feed it. --- */
  const DIST = { '5k': 5000, '10k': 10000, '15k': 15000, '10 mile': 16093.4, '20k': 20000, 'half-marathon': 21097.5 };
  let predictor = null;
  acts.forEach((a) => {
    const d = parseDay(a.start);
    if (!a.race || d > today || d < today - 84 * DAY_MS || !a.best) return;
    Object.keys(DIST).forEach((k) => {
      const t = a.best[k];
      if (!t) return;
      const p = Math.round(t * Math.pow(MARATHON_M / DIST[k], RIEGEL));
      if (!predictor || p < predictor.predicted) predictor = { predicted: p, from: k, time: t, date: a.start.slice(0, 10), act: a.id, name: a.name };
    });
  });

  /* --- shoes --- */
  const shoes = (ctx.shoes || []).filter((s) => !s.retired).map((s) => ({
    name: s.name, miles: Math.round(s.miles), raceOnly: !!s.raceOnly
  })).sort((a, b) => b.miles - a.miles);

  /* --- easy days that were not easy --- */
  const z2max = ctx.hrZones && ctx.hrZones[1] ? ctx.hrZones[1][1] : null;
  const hotEasy = [];
  Object.keys(logged).forEach((k) => {
    const L = logged[k];
    const [n, i] = k.split('-').map(Number);
    const s = plan.weeks[n - 1].s[i];
    if (s.type !== 'z1' && s.type !== 'z2') return;
    const a = byId[L.act];
    const pr = paces[s.type];
    const pace = a.moving / a.mi;
    if ((z2max && a.hr > z2max) || (pr && pace < pr[0] - 20)) {
      hotEasy.push({ week: n, day: L.day, type: s.type, pace: Math.round(pace), hr: a.hr ? Math.round(a.hr) : null });
    }
  });

  /* --- alerts, worst first --- */
  const alerts = [];
  const cur = weeks[Math.max(0, Math.min(nowIdx, weeks.length - 1))];
  const prev = weeks[nowIdx - 1];
  weeks.forEach((w) => {
    if (w.actual > CAP_WEEK) alerts.push({ level: 'high', week: w.n, title: 'Week ' + w.n + ' over the ' + CAP_WEEK + ' mi cap', detail: r1(w.actual) + ' mi run.' });
  });
  acts.forEach((a) => {
    if (a.race || a.mi <= CAP_LONG || parseDay(a.start) < start) return;
    alerts.push({ level: 'high', week: inWeek(a), title: 'Long run over the ' + CAP_LONG + ' mi cap',
                  detail: r2(a.mi) + ' mi on ' + a.start.slice(0, 10) + '.' });
  });
  const pastPlan = weeks.filter((w) => w.long && w.long.mi > w.long.planned * 1.25 && w.n <= nowIdx + 1);
  if (pastPlan.length) alerts.push({ level: 'warn', title: 'Long runs past the plan in ' + pastPlan.length + ' week' + (pastPlan.length > 1 ? 's' : ''),
    detail: pastPlan.map((w) => 'wk ' + w.n + ' ' + r1(w.long.mi) + ' vs ' + w.long.planned).join(' · ') });
  if (acwr != null && acwr > 1.5) alerts.push({ level: 'high', title: 'Load spiking', detail: 'Last 7 days are ' + acwr + '× your 4-week average. Above 1.5 is where injuries cluster.' });
  else if (acwr != null && acwr > 1.3) alerts.push({ level: 'warn', title: 'Load climbing fast', detail: 'Last 7 days are ' + acwr + '× your 4-week average.' });
  if (prev && prev.actual > 0 && nowIdx >= 1) {
    const last = weeks[nowIdx - 1], before = weeks[nowIdx - 2];
    if (before && before.actual > 0 && last.actual > before.actual * 1.1 + 2) {
      alerts.push({ level: 'warn', week: last.n, title: 'Week ' + last.n + ' jumped ' + Math.round((last.actual / before.actual - 1) * 100) + '%',
                    detail: r1(before.actual) + ' → ' + r1(last.actual) + ' mi. The usual ceiling is +10%.' });
    }
  }
  shoes.forEach((s) => {
    if (s.miles >= 500) alerts.push({ level: 'high', title: s.name + ' at ' + s.miles + ' mi', detail: 'Past the ~500 mi most trainers last.' });
    else if (s.miles >= 400) alerts.push({ level: 'warn', title: s.name + ' at ' + s.miles + ' mi', detail: 'Getting close to ~500 mi.' });
  });
  const recentHot = hotEasy.filter((h) => h.week >= nowIdx);
  if (recentHot.length) alerts.push({ level: 'info', title: recentHot.length + ' easy day' + (recentHot.length > 1 ? 's' : '') + ' ran hard',
                                      detail: recentHot.map((h) => 'wk ' + h.week + ' ' + h.day + (h.hr ? ' HR ' + h.hr : '') + ' ' + clock(h.pace) + '/mi').join(' · ') });
  const order = { high: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);

  return {
    nowIdx, weeks, load, acwr, efficiency, intervals, predictor,
    shoes, hotEasy, alerts, caps: { week: CAP_WEEK, long: CAP_LONG },
    hrZones: ctx.hrZones || null, extras,
    current: cur ? { n: cur.n, actual: cur.actual, planned: cur.planned } : null
  };
}

/* ---------- 4 · everything ---------- */
export function build(plan, acts, ctx) {
  const runs = acts.filter((a) => a.mi >= 0.3);           // drops watch false starts
  const m = match(plan, runs);
  return { logged: m.logged, metrics: metrics(plan, runs, m, ctx) };
}

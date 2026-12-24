/* The block score: one weighted number for "how is the training going", computed
   in code so it is stable and auditable. Claude explains it; Claude never sets it.

   Window: the last four plan weeks (three finished + the current one). Each part
   scores 0..1; a part with no data drops out and the weights are renormalised.
   The weights are the athlete's call — change them here, nowhere else. */

import { parseDay, paceRange } from './build.mjs';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_MS = 86400000;
const clamp = (x) => Math.max(0, Math.min(1, x));
const r2 = (n) => Math.round(n * 100) / 100;

export const WEIGHTS = {
  consistency: 30,   // planned sessions actually run
  volume: 20,        // weekly miles against the plan (over is penalised, not rewarded)
  longrun: 15,       // long runs near the plan and under the 21 mi cap
  quality: 15,       // interval reps inside the plan's interval pace
  intensity: 10,     // easy share of HR time (low weight: zones are race-derived, not lab-confirmed)
  load: 10           // acute:chronic load inside the safe band
};

export function blockScore(plan, metrics, logged, today) {
  const now = metrics.nowIdx;
  if (now == null || now < 0) return null;
  const first = Math.max(0, now - 3);
  const dayIdx = Math.floor((parseDay(today) - parseDay(plan.start)) / DAY_MS) % 7;
  const parts = [];
  const add = (key, label, value, detail) => {
    if (value == null || Number.isNaN(value)) return;
    parts.push({ key, label, weight: WEIGHTS[key], value: r2(clamp(value)), detail });
  };

  /* consistency: sessions whose day has passed, in the window */
  let due = 0, done = 0;
  for (let w = first; w <= now && w < plan.weeks.length; w++) {
    plan.weeks[w].s.forEach((s, i) => {
      if (s.type === 'rest') return;
      const L = logged[plan.weeks[w].n + '-' + i];
      const ran = L && L.mi > 0;
      // today and later are not due yet — unless already run (today's long run, or early)
      if (w === now && DAYS.indexOf(s.day) >= dayIdx && !ran) return;
      due++;
      if (ran) done++;
    });
  }
  if (due) add('consistency', 'Sesiones cumplidas', done / due, done + ' de ' + due + ' sesiones del plan');

  /* volume: finished weeks only; 10% over scores 0.8, 50% over scores 0 */
  const finished = metrics.weeks.slice(first, now).filter((w) => w.planned > 0);
  if (finished.length) {
    const s = finished.map((w) => {
      const r = w.actual / w.planned;
      return r <= 1 ? r : 1 - (r - 1) * 2;
    });
    add('volume', 'Millas por semana', s.reduce((a, b) => a + clamp(b), 0) / s.length,
        finished.map((w) => 'sem ' + w.n + ' ' + Math.round(w.actual) + '/' + w.planned).join(' · '));
  }

  /* long run: 90–115% of plan is full marks; past the cap is zero */
  const cap = metrics.caps ? metrics.caps.long : 21;
  const longs = metrics.weeks.slice(first, now + 1).filter((w) => w.long && w.long.planned);
  if (longs.length) {
    const s = longs.map(({ long: L }) => {
      if (L.mi > cap) return 0;
      const r = L.mi / L.planned;
      return r < 0.9 ? r / 0.9 : r <= 1.15 ? 1 : 1 - (r - 1.15) * 2;
    });
    add('longrun', 'Fondos según el plan', s.reduce((a, b) => a + clamp(b), 0) / s.length,
        longs.map((w) => 'sem ' + w.n + ' ' + w.long.mi.toFixed(1) + ' vs ' + w.long.planned).join(' · '));
  }

  /* quality: reps within the interval range, 5 s/mi either side */
  const ip = (plan.paces || []).find((p) => p.key === 'interval');
  const range = ip ? paceRange(ip.pace) : null;
  const firstWeek = plan.weeks[first] ? plan.weeks[first].n : 1;
  const sessions = (metrics.intervals || []).filter((x) => x.week >= firstWeek && x.reps.length);
  if (range && sessions.length) {
    let inside = 0, all = 0;
    sessions.forEach((x) => x.reps.forEach((r) => { all++; if (r.pace >= range[0] - 5 && r.pace <= range[1] + 5) inside++; }));
    add('quality', 'Repeticiones a ritmo', inside / all, inside + ' de ' + all + ' repeticiones en ' + ip.pace + '/mi');
  }

  /* intensity: easy share of HR time against 80% */
  const z = [0, 0, 0, 0, 0];
  metrics.weeks.slice(first, now + 1).forEach((w) => { if (w.zones) w.zones.forEach((s, i) => { z[i] += s; }); });
  const tot = z.reduce((a, b) => a + b, 0);
  if (tot > 0) {
    const easy = (z[0] + z[1]) / tot;
    add('intensity', 'Parte fácil (80/20)', easy / 0.8, Math.round(easy * 100) + '% del tiempo en Z1–Z2');
  }

  /* load: 0.8–1.3 is full marks; a low ratio is fine in a down phase */
  const a = metrics.acwr;
  if (a != null) {
    const phase = plan.weeks[Math.min(now, plan.weeks.length - 1)].phase;
    const easing = /taper|recovery/.test(phase);
    const v = a > 1.5 ? 0 : a > 1.3 ? 0.5 : a >= 0.8 ? 1 : easing ? 1 : 0.6;
    add('load', 'Carga de entrenamiento', v, a + '× (zona segura 0.8–1.3)');
  }

  if (!parts.length) return null;
  const wsum = parts.reduce((t, p) => t + p.weight, 0);
  const score = Math.round(parts.reduce((t, p) => t + p.weight * p.value, 0) / wsum * 100);
  return { score, weeks: [firstWeek, plan.weeks[Math.min(now, plan.weeks.length - 1)].n], parts };
}

/* The rules behind "push more, hold, ease off or recover". Pure code: no network,
   no Claude, so the same data always gives the same answer and it can be tested.

   Two halves meet here:
   - the NUMBERS, judged below: fatigue | ok | strong
   - how he FEELS, which Claude reads from his notes: good | tired | pain | unknown
   VERDICTS crosses them. Claude never picks a verdict; it picks the feel, and code
   looks the verdict up. Two promises to the athlete live in this table:
   pain is enough on its own, and without notes the plan never goes up. */

import crypto from 'node:crypto';
import { parseDay } from '../strava/build.mjs';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_MS = 86400000;
const NO_PUSH_PHASE = /race|recovery|taper/;
const DOWN = 0.85;                 // a week under 85% of the one before is a down week

export const VERDICTS = {
  strong:  { good: 'push', tired: 'hold', pain: 'recover', unknown: 'hold' },
  ok:      { good: 'hold', tired: 'hold', pain: 'recover', unknown: 'hold' },
  fatigue: { good: 'hold', tired: 'ease', pain: 'recover', unknown: 'hold' }
};

/* labels and details below are shown on the coach card, which is in Spanish */
const mean = (a) => a.reduce((t, x) => t + x, 0) / a.length;

/* The last hard week before a down week: where the block is judged as a whole. */
export function endsBlock(plan, i) {
  const w = plan.weeks[i], next = plan.weeks[i + 1];
  return !!next && !NO_PUSH_PHASE.test(w.phase) && next.total < w.total * DOWN;
}

/* Which review, if any, belongs to today. Due on Sunday, or on Saturday once every
   session of the week is run. A review missed at the weekend is caught up by Wednesday. */
export function reviewDue(plan, metrics, logged, today, previous) {
  const i = metrics.nowIdx;
  if (i < 0 || i >= plan.weeks.length) return null;
  const dow = Math.floor((parseDay(today) - parseDay(plan.start)) / DAY_MS) % 7;
  const at = (k) => ({ week: plan.weeks[k].n, kind: endsBlock(plan, k) ? 'block' : 'week' });
  const allRun = plan.weeks[i].s.every((s, k) => s.type === 'rest' || (logged[plan.weeks[i].n + '-' + k] || {}).mi > 0);
  if (dow === 6 || (dow === 5 && allRun)) return at(i);
  const last = previous && previous.review;
  if (last && i > 0 && dow <= 2 && last.week < plan.weeks[i - 1].n) return at(i - 1);
  return null;
}

/* Everything the numbers say, as signals (fatigue) and checks (room to push). */
export function readNumbers(plan, metrics, logged, today, noteDates) {
  const now = metrics.nowIdx, t = parseDay(today), start = parseDay(plan.start);
  const dow = Math.floor((t - start) / DAY_MS) % 7;

  /* easy-run efficiency: the last four easy runs against the six before them */
  const ef = metrics.efficiency.map((e) => e.ef);
  const efNow = ef.slice(-4), efWas = ef.slice(-10, -4);
  const efChange = efNow.length >= 3 && efWas.length >= 3 ? Math.round((mean(efNow) / mean(efWas) - 1) * 1000) / 10 : null;

  const longs = metrics.weeks.slice(Math.max(0, now - 2), now + 1).filter((w) => w.long && w.long.drift != null);
  const drift = longs.length ? longs[longs.length - 1].long.drift : null;

  let missed = 0;
  plan.weeks.slice(0, now + 1).forEach((w, k) => w.s.forEach((s, i) => {
    if (s.type === 'rest') return;
    const d = start + (k * 7 + DAYS.indexOf(s.day)) * DAY_MS;
    if (d >= t || d < t - 14 * DAY_MS) return;
    if (!((logged[w.n + '-' + i] || {}).mi > 0)) missed++;
  }));

  const load = metrics.acwr;
  const signals = [];
  if (load != null && load > 1.3) signals.push('Carga en ' + load + '× tu promedio de cuatro semanas');
  if (efChange != null && efChange <= -4) signals.push('Carreras fáciles ' + Math.abs(efChange) + '% menos eficientes por latido que antes');
  if (drift != null && drift > 7) signals.push('En el último fondo tu ritmo por latido cayó ' + drift + '% en la segunda mitad');
  if (missed >= 2) signals.push(missed + ' sesiones del plan sin correr en 14 días');

  /* finished weeks; on Sunday, or a Saturday with everything run, this one counts */
  const doneThis = dow === 6 || (dow === 5 && metrics.weeks[now] && metrics.weeks[now].actual >= metrics.weeks[now].planned * 0.9);
  const three = metrics.weeks.slice(0, doneThis ? now + 1 : now).slice(-3);
  const gaps = plan.races.map((r) => ({ r, days: Math.round((parseDay(r.date) - t) / DAY_MS) }));
  const near = gaps.find((g) => g.days >= -14 && g.days <= 28);
  const phase = plan.weeks[Math.min(now, plan.weeks.length - 1)].phase;
  const notes14 = new Set(noteDates.filter((d) => parseDay(d) >= t - 14 * DAY_MS)).size;

  const checks = [
    { label: 'Tres semanas cumplidas al 90% o más', ok: three.length === 3 && three.every((w) => w.actual >= w.planned * 0.9),
      detail: three.map((w) => 'sem ' + w.n + ' ' + Math.round(w.actual) + '/' + w.planned).join(' · ') },
    { label: 'Carreras fáciles igual o mejor que antes', ok: efChange != null && efChange >= -2,
      detail: efChange == null ? 'aún hay pocas carreras fáciles' : (efChange > 0 ? '+' : '') + efChange + '% por latido' },
    { label: 'Fondo estable hasta el final', ok: drift != null && drift < 5, detail: drift == null ? 'sin fondo reciente' : 'caída de ' + drift + '% por latido (menos de 5)' },
    { label: 'La carga no está ya alta', ok: load != null && load <= 1.3, detail: load == null ? 'sin datos' : load + '× (1.3 o menos)' },
    { label: 'Sin carrera cerca ni fase de recuperación o taper', ok: !near && !NO_PUSH_PHASE.test(phase),
      detail: near ? near.r.name + (near.days >= 0 ? ' en ' + near.days + ' días' : ' hace ' + -near.days + ' días') : 'fase ' + phase },
    { label: 'Notas en 3 días o más de los últimos 14', ok: notes14 >= 3, detail: notes14 + ' con nota o esfuerzo percibido' }
  ];

  const state = signals.length >= 2 || (load != null && load > 1.5) ? 'fatigue'
              : !signals.length && checks.every((c) => c.ok) ? 'strong' : 'ok';
  return { state, signals, checks, notes14 };
}

/* The verdict for a feel. No notes at all means the feel is unknown, whatever was
   read into the silence; pain in the last 14 days rules out going up. */
export function verdictFor(numbers, feel) {
  const state = numbers.notes14 ? feel.state : 'unknown';
  const v = (VERDICTS[numbers.state] || VERDICTS.ok)[state] || 'hold';
  return { feel: state, verdict: v === 'push' && feel.pain_last_14_days ? 'hold' : v };
}

/* Suggestions that survive the rules: right weeks, inside the caps, and nothing
   harder unless the verdict is push — then one thing at a time. */
export function allowed(list, verdict, weeks, caps, max) {
  let pushes = 0;
  const byN = Object.fromEntries(weeks.map((w) => [w.week, w]));
  return (list || []).filter((a) => {
    const w = byN[a.week];
    if (!w) return false;
    const s = w.sessions.find((x) => x.day === a.day);
    const mi = typeof a.new_mi === 'number' ? a.new_mi : null;
    const harder = a.direction === 'push' || (mi != null && s && mi > s.mi);
    if (mi != null && (mi > caps.long || (s && w.total_mi - s.mi + mi > caps.week))) return false;
    if (!harder) return true;
    if (verdict !== 'push' || NO_PUSH_PHASE.test(w.phase) || w.down_week) return false;
    return ++pushes === 1;
  }).slice(0, max);
}

/* Short handle so the athlete can say "approve a1b2". */
export const idOf = (a) => crypto.createHash('sha256').update([a.week, a.day, a.change].join('|')).digest('hex').slice(0, 4);

/* node --test scripts/coach/     — the coach's rules, no network and no Claude. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allowed, endsBlock, readNumbers, reviewDue, verdictFor } from './decide.mjs';
import { buildContext, clean, coachState, schemaFor } from './coach.mjs';

const window = {};
new Function('window', fs.readFileSync(new URL('../../plans/road-to-boston-2027.js', import.meta.url), 'utf8'))(window);
const plan = window.PLAN_DATA;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const day = (week, d) => new Date(Date.parse(plan.start) + ((week - 1) * 7 + DAYS.indexOf(d)) * 864e5).toISOString().slice(0, 10);

/* A runner who has done every session up to and including `d` of `week`. */
function runner(week, d, over = {}) {
  const logged = {};
  plan.weeks.slice(0, week).forEach((w) => w.s.forEach((s, i) => {
    if (w.n < week || DAYS.indexOf(s.day) <= DAYS.indexOf(d)) logged[w.n + '-' + i] = { mi: s.mi, act: w.n + '-' + i };
  }));
  const weeks = plan.weeks.map((w) => ({
    n: w.n, planned: w.total, actual: w.s.reduce((t, s, i) => t + (logged[w.n + '-' + i] ? s.mi : 0), 0),
    long: logged[w.n + '-4'] ? { planned: 1, mi: 1, pace: 500, drift: 2.5 } : null, zones: null
  }));
  const metrics = { nowIdx: week - 1, weeks, load: [], acwr: 1.05, efficiency: [1.1, 1.1, 1.12, 1.15, 1.15, 1.16, 1.18, 1.2, 1.2, 1.2].map((ef) => ({ ef, date: '2026-12-01', pace: 560, hr: 140 })),
                    intervals: [], alerts: [], shoes: [], caps: { week: 55, long: 21 }, ...over };
  const today = day(week, d);
  const notes = [1, 3, 5].map((k) => new Date(Date.parse(today) - k * 864e5).toISOString().slice(0, 10));
  return { logged, metrics, today, notes };
}
const numbers = (r, notes = r.notes) => readNumbers(plan, r.metrics, r.logged, r.today, notes);
const good = { state: 'good', pain_last_14_days: false };

test('blocks end at the peak before each down week, never in race or taper weeks', () => {
  assert.deepEqual(plan.weeks.filter((w, i) => endsBlock(plan, i)).map((w) => w.n), [3, 7, 10, 17, 21]);
});

test('reviews: Sunday, or Saturday once the week is run; missed ones are caught up', () => {
  const due = (w, d, prev, mod) => { const r = runner(w, d); if (mod) mod(r); return reviewDue(plan, r.metrics, r.logged, r.today, prev); };
  assert.deepEqual(due(17, 'Sun'), { week: 17, kind: 'block' });
  assert.deepEqual(due(17, 'Sat'), { week: 17, kind: 'block' });
  assert.equal(due(17, 'Sat', null, (r) => { delete r.logged['17-4']; }), null);
  assert.deepEqual(due(16, 'Sun'), { week: 16, kind: 'week' });
  assert.equal(due(16, 'Thu'), null);
  assert.deepEqual(due(18, 'Mon', { review: { week: 16 } }), { week: 17, kind: 'block' });
  assert.equal(due(18, 'Mon', { review: { week: 17 } }), null);
});

test('push needs strong numbers, a good feel and notes', () => {
  const r = runner(17, 'Sun'), n = numbers(r);
  assert.equal(n.state, 'strong', JSON.stringify(n));
  assert.equal(verdictFor(n, good).verdict, 'push');
  assert.equal(verdictFor(n, { ...good, pain_last_14_days: true }).verdict, 'hold');
  const silent = numbers(r, []);
  assert.equal(silent.state, 'ok');
  assert.deepEqual(verdictFor(silent, good), { feel: 'unknown', verdict: 'hold' });
});

test('no push near a race, in recovery or taper', () => {
  assert.equal(numbers(runner(10, 'Sun')).state, 'ok');
  assert.equal(numbers(runner(14, 'Sun')).state, 'ok');
  assert.equal(numbers(runner(23, 'Sun')).state, 'ok');
});

test('fatigue in numbers and feel eases; pain is enough alone', () => {
  const r = runner(17, 'Sun', { acwr: 1.4, efficiency: [1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.1, 1.1, 1.1, 1.1].map((ef) => ({ ef })) });
  const n = numbers(r);
  assert.equal(n.state, 'fatigue');
  assert.equal(verdictFor(n, { state: 'tired', pain_last_14_days: false }).verdict, 'ease');
  assert.equal(verdictFor(n, good).verdict, 'hold');
  const pain = { state: 'pain', pain_last_14_days: true };
  ['strong', 'ok', 'fatigue'].forEach((state) => assert.equal(verdictFor({ state, notes14: 1 }, pain).verdict, 'recover'));
});

test('suggestions: nothing harder unless push, one push only, caps hold', () => {
  const weeks = [{ week: 19, phase: 'cadence', total_mi: 47, sessions: [{ day: 'Wed', mi: 9 }, { day: 'Sat', mi: 18 }] },
                 { week: 22, phase: 'cadence', total_mi: 35.5, down_week: true, sessions: [{ day: 'Wed', mi: 8 }] }];
  const caps = { week: 55, long: 21 };
  const a = (x) => ({ week: 19, day: 'Wed', direction: 'same', new_mi: null, ...x });
  const n = (list, v) => allowed(list, v, weeks, caps, 5).length;
  assert.equal(n([a({ direction: 'push' })], 'hold'), 0);
  assert.equal(n([a({ new_mi: 10 })], 'hold'), 0, 'more miles is a push whatever it is called');
  assert.equal(n([a({ direction: 'ease', new_mi: 6 })], 'hold'), 1);
  assert.equal(n([a({ direction: 'push' }), a({ direction: 'push', day: 'Sat' })], 'push'), 1);
  assert.equal(n([a({ direction: 'push', new_mi: 22, day: 'Sat' })], 'push'), 0, 'long run cap');
  assert.equal(n([a({ direction: 'push', new_mi: 18 })], 'push'), 0, 'week cap');
  assert.equal(n([a({ direction: 'push', week: 22 })], 'push'), 0, 'down week');
  assert.equal(n([a({ week: 5 })], 'push'), 0, 'a week that is not upcoming');
});

test('a call is due for a run, a note or a review, not when a note ages out', () => {
  const r = runner(17, 'Thu');
  const acts = [{ id: '17-3', start: r.today + 'T07:00:00', name: 'Run', mi: 7, moving: 3600, _feel: { note: 'legs good', desc: '', rpe: 4 } }];
  const ctx = (x = {}) => buildContext({ plan, metrics: r.metrics, logged: r.logged, acts, today: r.today, score: null, previous: null, ...x });
  const first = coachState(ctx(), null);
  const prev = { key: first.key, seen: first.seen, review: { week: 16 } };
  assert.equal(first.why, 'new run');
  assert.equal(coachState(ctx(), prev).why, null);
  assert.ok(!JSON.stringify(prev).includes('legs good'));
  acts[0]._feel.note = 'legs heavy';
  assert.equal(coachState(ctx(), prev).why, 'new note');
  acts[0]._feel = null;
  assert.equal(coachState(ctx(), prev).why, null);
});

test('a block review sees the whole plan and its answer is cleaned', () => {
  const r = runner(17, 'Sun');
  const acts = [{ id: 'x', start: r.today + 'T07:00:00', name: 'Run', mi: 7, moving: 3600, _feel: { note: 'n', desc: '', rpe: 3 } }];
  const ctx = buildContext({ plan, metrics: r.metrics, logged: r.logged, acts, today: r.today, score: null, previous: null });
  assert.equal(ctx.review_due.kind, 'block');
  assert.equal(ctx.every_week_so_far.length, 17);
  assert.equal(ctx.upcoming[ctx.upcoming.length - 1].week, plan.weeks.length);
  assert.ok(schemaFor(ctx).required.includes('review'));
  const t = { headline: 'h', summary: 's', reason: 'r' };
  const push = { week: 19, day: 'Any', direction: 'push', new_mi: null, urgency: 'consider', change: 'c', reason: 'r' };
  const out = clean({ feel: { ...good, summary: 's' }, verdict: t, run: { ...t, score: 8 }, block: { ...t, trend: 'up' }, adjustments: [], review: { ...t, adjustments: [push] } }, ctx, r.metrics.caps);
  assert.equal(out.verdict.call, 'hold', 'one note in 14 days is not enough to push');
  assert.equal(out.review.adjustments.length, 0);
});

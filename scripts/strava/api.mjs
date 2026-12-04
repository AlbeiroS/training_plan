/* Strava API v3 — just the calls the sync needs, and the one place that knows
   Strava's field names. Everything downstream sees normalize()'s shape. */

const BASE = 'https://www.strava.com/api/v3';
const M_PER_MI = 1609.344;
const RUNS = new Set(['Run', 'TrailRun', 'VirtualRun']);

export class RateLimited extends Error {}

/* Strava may hand back a NEW refresh token; the old one then stops working.
   The caller must persist `refresh` whenever it differs from what it sent. */
export async function refreshToken({ clientId, clientSecret, refresh }) {
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret,
      grant_type: 'refresh_token', refresh_token: refresh
    })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Strava token refresh failed: HTTP ' + r.status + ' ' + (d.message || ''));
  return { access: d.access_token, refresh: d.refresh_token };
}

export function client(access) {
  let calls = 0;
  async function get(path) {
    calls++;
    const r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + access } });
    if (r.status === 429) throw new RateLimited('Strava rate limit hit after ' + calls + ' calls');
    if (!r.ok) throw new Error('Strava ' + path + ': HTTP ' + r.status);
    return r.json();
  }
  return {
    calls: () => calls,
    athlete: () => get('/athlete'),
    zones: () => get('/athlete/zones'),
    gear: (id) => get('/gear/' + id),
    detail: (id) => get('/activities/' + id + '?include_all_efforts=false'),
    streams: (id) => get('/activities/' + id + '/streams?keys=time,heartrate,velocity_smooth,moving&key_by_type=true'),
    async list(afterEpoch) {
      const out = [];
      for (let page = 1; page < 20; page++) {
        const batch = await get('/athlete/activities?per_page=100&page=' + page + '&after=' + afterEpoch);
        out.push(...batch);
        if (batch.length < 100) break;
      }
      return out.filter((a) => RUNS.has(a.sport_type || a.type));
    }
  };
}

/* Summary fields come from the list call and are refreshed every run, so a
   renamed run or a newly ticked "Race" flag shows up. Laps, best efforts and the
   stream-derived numbers come from detail/streams, fetched once and cached. */
export function fromSummary(s) {
  return {
    id: String(s.id),
    name: s.name,
    start: String(s.start_date_local).replace(/Z$/, ''),
    mi: s.distance / M_PER_MI,
    moving: s.moving_time,
    elapsed: s.elapsed_time,
    hr: s.average_heartrate || null,
    hrMax: s.max_heartrate || null,
    re: s.suffer_score != null ? s.suffer_score : null,
    cad: s.average_cadence ? Math.round(s.average_cadence * 2) : null,   // Strava stores one leg
    gear: s.gear_id || null,
    race: s.workout_type === 1
  };
}

export function fromDetail(detail, streams, hrZones) {
  const laps = (detail.laps || []).map((l) => [
    Math.round(l.distance), l.moving_time, l.average_heartrate ? Math.round(l.average_heartrate) : 0
  ]);
  const best = {};
  (detail.best_efforts || []).forEach((b) => { best[String(b.name).toLowerCase()] = b.elapsed_time; });
  return { detail: true, laps, best, ...fromStreams(streams, hrZones) };
}

/* How the athlete said it felt: the private note, the description and Strava's
   perceived-exertion slider (1–10). PRIVATE — the sync hands this to the coach
   and never writes it to the public snapshot. Fields Strava leaves out are null. */
export function feelOf(detail) {
  const note = String(detail.private_note || '').trim();
  const desc = String(detail.description || '').trim();
  const rpe = detail.perceived_exertion != null ? Number(detail.perceived_exertion) : null;
  return note || desc || rpe != null ? { note, desc, rpe } : null;
}

/* Time in each HR zone, and aerobic decoupling (Pa:HR drift) for runs of an
   hour or more: how much less speed each heartbeat buys in the second half. */
/* maxDt caps one sample's weight, so a paused watch does not count as running;
   only a downsampled test stream needs it raised. */
export function fromStreams(st, hrZones, maxDt = 10) {
  const t = st && st.time && st.time.data;
  const hr = st && st.heartrate && st.heartrate.data;
  if (!t || !hr || !hr.length) return { zones: null, drift: null };
  const v = st.velocity_smooth ? st.velocity_smooth.data : null;
  const mv = st.moving ? st.moving.data : null;

  const zones = [0, 0, 0, 0, 0];
  const samples = [];
  let movingT = 0;
  for (let i = 1; i < t.length; i++) {
    const dt = Math.min(maxDt, t[i] - t[i - 1]);
    if (dt <= 0 || (mv && !mv[i])) continue;
    movingT += dt;
    if (hrZones) {
      let z = hrZones.length - 1;
      for (let k = 0; k < hrZones.length; k++) {
        const max = hrZones[k][1];
        if (max < 0 || hr[i] < max) { z = k; break; }
      }
      zones[Math.min(4, z)] += dt;
    }
    if (v && v[i] > 1 && hr[i] > 60) samples.push([movingT, v[i], hr[i], dt]);
  }

  let drift = null;
  if (movingT >= 3600 && samples.length > 100) {
    const from = 300, mid = from + (movingT - from) / 2;     // skip a 5-minute warm-up
    const half = (lo, hi) => {
      let sv = 0, sh = 0, n = 0;
      samples.forEach(([tt, vv, hh, dt]) => { if (tt >= lo && tt < hi) { sv += vv * dt; sh += hh * dt; n += dt; } });
      return n ? (sv / n) / (sh / n) : null;
    };
    const a = half(from, mid), b = half(mid, Infinity);
    if (a && b) drift = Math.round(((a - b) / a) * 1000) / 10;
  }
  return { zones: hrZones ? zones.map(Math.round) : null, drift };
}

/* [[min,max],...] with max -1 for the open top zone */
export function hrZonesOf(z) {
  const list = z && z.heart_rate && z.heart_rate.zones;
  return list && list.length ? list.map((x) => [x.min, x.max]) : null;
}

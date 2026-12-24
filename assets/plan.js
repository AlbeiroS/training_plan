/* Shared renderer for every plan in this repo. Read-only: what was run comes from
   Strava, through scripts/strava-sync.mjs (a GitHub Action, three times a day),
   which writes plans/<plan>.strava.js. The page only draws.

   Page load order:
     plans/<plan>.js         sets window.PLAN_DATA     (the plan — authored)
     plans/<plan>.strava.js  sets window.PLAN_ACTUALS  (what was run — generated)
     assets/charts.js        window.renderCharts
     assets/plan.js          this file
     renderPlan()

   Both data files arrive by <script> tag rather than fetch() so the page works
   straight off disk (file:// blocks fetch). renderPlan(url) still accepts a URL
   for the plan as a fallback when served.

   PLAN_ACTUALS.logged is keyed "<week>-<sessionIndex>":
     { mi, time, note, act, day, kind, fit, src }
   fit is how well the run matched the session: 3 = as planned, lower = stood in. */

(function () {
  'use strict';

  var PLAN = null, ACT = null, logged = {};
  var VIEWS = ['dashboard', 'weeks', 'paces', 'phases'];
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var STATUS = { good: '#0CA30C', warn: '#FAB219', bad: '#D03B3B' };   // always with icon + word

  /* ---------- small helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmtMi(n) { return String(Math.round((+n || 0) * 10) / 10); }

  /* Parse as LOCAL time, not UTC, so countdowns and "this week" never land a
     day out in a negative-offset timezone. */
  function parseDate(iso, hour) {
    var p = iso.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2], hour == null ? 7 : hour, 0, 0);
  }
  function daysUntil(d) { return Math.ceil((d - new Date()) / 86400000); }
  function todayMid() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  function nowIndex() {
    var days = Math.floor((new Date() - parseDate(PLAN.start, 0)) / 86400000);
    var idx = Math.floor(days / 7);
    return {
      idx: Math.max(0, Math.min(PLAN.weeks.length - 1, idx)),
      started: days >= 0,
      over: idx >= PLAN.weeks.length
    };
  }

  function toSec(t) {
    var p = String(t || '').split(':').map(Number);
    if (!t || p.some(isNaN)) return 0;
    return p.reduce(function (a, b) { return a * 60 + b; }, 0);
  }
  function fmtClock(sec) {
    sec = Math.round(sec);
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function paceOf(mi, time) {
    var s = toSec(time);
    return s && mi > 0 ? fmtClock(s / mi) + '/mi' : '';
  }
  function stravaUrl(id) { return 'https://www.strava.com/activities/' + encodeURIComponent(id); }
  function M() { return (ACT && ACT.metrics) || null; }

  function sessionDate(w, s) {
    var d = parseDate(PLAN.start, 0);
    d.setDate(d.getDate() + (w.n - 1) * 7 + DAYS.indexOf(s.day));
    return d;
  }
  /* done · swap (ran, but as something else or another day) · missed · today · next · rest */
  function statusOf(w, s, i) {
    if (!(s.mi > 0)) return 'rest';
    var L = logged[w.n + '-' + i];
    if (L) return L.fit != null && (L.fit < 3 || L.day !== s.day) ? 'swap' : 'done';
    if (!ACT) return 'next';                 // no Strava data yet: nothing is known to be missed
    var d = sessionDate(w, s), t = todayMid();
    return d < t ? 'missed' : +d === +t ? 'today' : 'next';
  }
  var MARK = {
    done:   ['✓', 'Done'],
    swap:   ['↔', 'Done, changed'],
    missed: ['✕', 'Missed'],
    today:  ['●', 'Today'],
    next:   ['', 'Coming up'],
    rest:   ['', 'Rest']
  };

  /* ---------- totals ---------- */
  function planTotals() {
    var miles = 0, sessions = 0, longest = 0, peak = 0;
    PLAN.weeks.forEach(function (w) {
      miles += w.total || 0;
      if ((w.total || 0) > peak) peak = w.total;
      w.s.forEach(function (s) {
        if (s.mi > 0) sessions++;
        if (s.type !== 'race' && s.mi > longest) longest = s.mi;
      });
    });
    return { miles: miles, sessions: sessions, longest: longest, peak: peak };
  }
  /* every run that week, extras included — not only the ones matched to a session */
  function weekActual(n) {
    var m = M();
    if (m && m.weeks[n - 1]) return m.weeks[n - 1].actual;
    var t = 0;
    Object.keys(logged).forEach(function (k) { if (+k.split('-')[0] === n) t += logged[k].mi; });
    return t;
  }
  function loggedMiles() {
    var t = 0;
    PLAN.weeks.forEach(function (w) { t += weekActual(w.n); });
    return t;
  }

  /* ---------- hero / stats / paces / phases ---------- */
  function renderHero() {
    var h = $('hero');
    h.innerHTML = '';
    h.appendChild(el('div', 'kicker', esc(PLAN.kicker)));
    h.appendChild(el('h1', null, esc(PLAN.title).replace(/(\s\S+)$/, ' <em>$1</em>')));
    h.appendChild(el('p', 'sub', esc(PLAN.subtitle)));

    var cds = el('div', 'countdowns');
    var now = nowIndex();
    var wk = el('div', 'cd');
    wk.appendChild(el('div', 'cd-n', now.started ? (now.idx + 1) + '<small>/' + PLAN.weeks.length + '</small>' : '—'));
    wk.appendChild(el('div', 'cd-l', 'week'));
    cds.appendChild(wk);
    PLAN.races.forEach(function (r) {
      var n = daysUntil(parseDate(r.date));
      var box = el('div', 'cd' + (n <= 21 && n >= 0 ? ' is-race' : ''));
      box.appendChild(el('div', 'cd-n', n > 0 ? n : (n === 0 ? 'TODAY' : 'done')));
      box.appendChild(el('div', 'cd-l', (n > 0 ? 'days · ' : '') + esc(r.name.replace(' Marathon', ''))));
      cds.appendChild(box);
    });
    h.appendChild(cds);
  }

  function renderStats() {
    var t = planTotals();
    var g = $('stats');
    if (!g) return;
    g.innerHTML = '';
    [[PLAN.weeks.length, 'weeks'], [Math.round(t.miles), 'total miles'],
     [t.peak, 'peak week'], [t.longest, 'longest run'],
     [t.sessions, 'sessions'], [PLAN.races.length, 'marathons']
    ].forEach(function (r) {
      var s = el('div', 'stat');
      s.appendChild(el('div', 'v', r[0]));
      s.appendChild(el('div', 'k', r[1]));
      g.appendChild(s);
    });
  }

  function renderPaces() {
    var box = $('paces');
    box.innerHTML = '';
    PLAN.paces.forEach(function (p) {
      var row = el('div', 'pace-row');
      var l = el('div', 'pl');
      var sw = el('span', 'swatch');
      sw.style.background = 'var(--' + p.key + ')';
      l.appendChild(sw);
      l.appendChild(document.createTextNode(p.label));
      row.appendChild(l);
      row.appendChild(el('div', 'pv', esc(p.pace)));
      row.appendChild(el('div', 'pn', esc(p.note)));
      box.appendChild(row);
    });
  }

  function renderPhases() {
    var g = $('phases');
    g.innerHTML = '';
    Object.keys(PLAN.phases).forEach(function (k) {
      var p = PLAN.phases[k];
      var c = el('div', 'phase-card');
      c.style.borderLeftColor = p.color;
      var h = el('h3', null, esc(p.label));
      h.style.color = p.color;
      c.appendChild(h);
      c.appendChild(el('div', 'wk', (/[–-]/.test(p.weeks) ? 'Weeks ' : 'Week ') + esc(p.weeks)));
      c.appendChild(el('p', null, esc(p.objective)));
      c.appendChild(el('p', 'focus', esc(p.focus)));
      g.appendChild(c);
    });
  }

  /* ================= dashboard: the pulse tiles ================= */
  function badge(level, word) {
    var icon = { good: '✓', warn: '!', bad: '✕' }[level];
    var b = el('span', 'badge b-' + level, '<i aria-hidden="true">' + icon + '</i>' + esc(word));
    return b;
  }
  function ring(frac) {
    var r = 26, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac));
    return '<svg class="ring" viewBox="0 0 64 64" aria-hidden="true">' +
      '<circle cx="32" cy="32" r="' + r + '" fill="none" stroke="var(--logged-track)" stroke-width="7"/>' +
      '<circle cx="32" cy="32" r="' + r + '" fill="none" stroke="var(--logged)" stroke-width="7" stroke-linecap="round"' +
      ' stroke-dasharray="' + (c * f) + ' ' + c + '" transform="rotate(-90 32 32)"/></svg>';
  }
  /* a horizontal scale with coloured ranges and a marker */
  function scale(val, max, ranges, ticks) {
    var s = el('div', 'scale');
    ranges.forEach(function (r) {
      var seg = el('i', 'sc-' + r[2]);
      seg.style.left = (r[0] / max * 100) + '%';
      seg.style.width = ((r[1] - r[0]) / max * 100) + '%';
      s.appendChild(seg);
    });
    var mk = el('b');
    mk.style.left = Math.min(100, val / max * 100) + '%';
    s.appendChild(mk);
    var tk = el('div', 'sc-ticks');
    ticks.forEach(function (t) {
      var x = el('span', null, esc(t));
      x.style.left = (parseFloat(t) / max * 100) + '%';
      tk.appendChild(x);
    });
    s.appendChild(tk);
    return s;
  }
  function tile(title, value, sub, level, word, extra) {
    var t = el('div', 'tile');
    var head = el('div', 'tile-h');
    head.appendChild(el('span', 'tile-k', esc(title)));
    if (level) head.appendChild(badge(level, word));
    t.appendChild(head);
    var body = el('div', 'tile-b');
    if (extra && extra.ring != null) body.appendChild(el('div', 'tile-ring', ring(extra.ring)));
    var txt = el('div', 'tile-t');
    txt.appendChild(el('div', 'tile-v', value));
    if (sub) txt.appendChild(el('div', 'tile-s', sub));
    body.appendChild(txt);
    t.appendChild(body);
    if (extra && extra.scale) t.appendChild(extra.scale);
    return t;
  }

  function renderPulse() {
    var box = $('pulse');
    if (!box) return;
    box.innerHTML = '';
    var m = M(), now = nowIndex(), w = PLAN.weeks[now.idx];
    if (!m) {
      box.appendChild(el('div', 'warn', 'No Strava data yet. The sync writes <code>plans/' +
        esc(PLAN.id) + '.strava.js</code> — run it once and this fills in.'));
      return;
    }
    var grid = el('div', 'tiles');

    /* 1 · this week */
    var done = weekActual(w.n), frac = w.total ? done / w.total : 0;
    var dayIdx = now.started ? Math.floor((todayMid() - parseDate(PLAN.start, 0)) / 86400000) % 7 : 0;
    var expect = 0;
    // Due so far: every session on a day before today, plus any already run (today's
    // long run, or a session run early) — otherwise a done session reads as not due.
    w.s.forEach(function (s, i) { if (DAYS.indexOf(s.day) < dayIdx || logged[w.n + '-' + i]) expect += s.mi; });
    var lvl = done >= expect - 1 ? 'good' : done >= expect * 0.7 ? 'warn' : 'bad';
    grid.appendChild(tile('This week', fmtMi(done) + '<small> / ' + fmtMi(w.total) + ' mi</small>',
      'Week ' + w.n + ' · ' + esc(w.title) + ' · plan to date ' + fmtMi(expect) + ' mi',
      now.started ? lvl : null, lvl === 'good' ? 'On track' : lvl === 'warn' ? 'Behind' : 'Well behind',
      { ring: frac }));

    /* 2 · training load */
    if (m.acwr != null) {
      var a = m.acwr;
      var al = a > 1.5 ? 'bad' : a > 1.3 || a < 0.8 ? 'warn' : 'good';
      grid.appendChild(tile('Training load', a.toFixed(2) + '<small>×</small>',
        'Last 7 days vs your 4-week average. 0.8–1.3 builds fitness safely. ' +
        '<button type="button" class="tile-more" data-open="load-explain">How to read this ↓</button>',
        al, a > 1.5 ? 'Spiking' : a > 1.3 ? 'Climbing fast' : a < 0.8 ? 'Light' : 'Sweet spot',
        { scale: scale(a, 2, [[0, 0.8, 'lo'], [0.8, 1.3, 'ok'], [1.3, 1.5, 'hi'], [1.5, 2, 'top']], ['0.8', '1.3', '1.5']) }));
    }

    /* 3 · marathon prediction vs the next race's goal */
    var race = PLAN.races.filter(function (r) { return daysUntil(parseDate(r.date)) >= 0; })[0];
    var goal = race && /^\d+:\d\d:\d\d$/.test(race.goal) ? toSec(race.goal) : null;
    if (m.predictor) {
      var p = m.predictor, diff = goal ? goal - p.predicted : null;
      grid.appendChild(tile('Marathon estimate', fmtClock(p.predicted),
        'From your ' + esc(p.from.toUpperCase()) + ' of ' + fmtClock(p.time) + ' on ' + esc(p.date) +
        (goal ? ' · ' + esc(race.short) + ' goal ' + esc(race.goal) : '') + '. A formula (Riegel), not a promise.',
        diff == null ? null : diff >= 0 ? 'good' : diff > -300 ? 'warn' : 'bad',
        diff == null ? '' : (diff >= 0 ? fmtClock(diff) + ' under goal' : fmtClock(-diff) + ' over goal')));
    } else {
      grid.appendChild(tile('Marathon estimate', '—',
        'Needs a race in the last 12 weeks. Tick “Race” on a hard effort in Strava to feed it.'));
    }

    /* 4 · longest run vs the cap */
    var longest = 0;
    m.weeks.forEach(function (x) { if (x.longest > longest) longest = x.longest; });
    var cap = m.caps.long;
    var ll = longest > cap ? 'bad' : longest > cap - 1 ? 'warn' : 'good';
    grid.appendChild(tile('Longest run so far', fmtMi(longest) + '<small> mi</small>',
      'Your cap is ' + cap + ' mi. The plan peaks at ' + planTotals().longest + '.',
      ll, ll === 'bad' ? 'Over cap' : ll === 'warn' ? 'At cap' : 'Under cap',
      { scale: scale(longest, 26.2, [[0, cap, 'ok'], [cap, 26.2, 'top']], ['13.1', cap + '']) }));

    box.appendChild(grid);

    /* alerts */
    if (m.alerts && m.alerts.length) {
      var list = el('div', 'alerts');
      list.appendChild(el('h3', null, 'Worth a look'));
      m.alerts.forEach(function (al) {
        var lv = al.level === 'high' ? 'bad' : al.level === 'warn' ? 'warn' : 'info';
        var row = el('div', 'alert a-' + lv);
        row.appendChild(el('i', null, lv === 'bad' ? '✕' : lv === 'warn' ? '!' : 'i'));
        var t = el('div');
        t.appendChild(el('strong', null, esc(al.title)));
        t.appendChild(el('span', null, esc(al.detail)));
        row.appendChild(t);
        list.appendChild(row);
      });
      box.appendChild(list);
    }
  }

  /* ================= dashboard: the coach's read ================= */
  /* This card is in Spanish at the athlete's request (the rest of the page is English).
     The coach's verdict: numbers crossed with how he feels (scripts/coach/decide.mjs). */
  var CALLS = {
    push:    { word: 'Exigir más', icon: '↑', lv: 'good' },
    hold:    { word: 'Mantener',  icon: '=', lv: 'info' },
    ease:    { word: 'Bajar',     icon: '↓', lv: 'warn' },
    recover: { word: 'Recuperar', icon: '✕', lv: 'bad' }
  };
  var NUMBERS = { strong: 'Fuertes', ok: 'Bien', fatigue: 'Con fatiga' };
  var FEELS = { good: 'Bien', tired: 'Cansado', pain: 'Dolor o enfermedad', unknown: 'Aún no se sabe' };
  var DIAS = { Mon: 'lun', Tue: 'mar', Wed: 'mié', Thu: 'jue', Fri: 'vie', Sat: 'sáb', Sun: 'dom' };

  function verdictBox(v) {
    var k = CALLS[v.call] || CALLS.hold;
    var b = el('div', 'verdict v-' + k.lv);
    b.appendChild(el('div', 'vd-k', '<i>' + k.icon + '</i>' + k.word));
    var t = el('div', 'vd-t');
    t.appendChild(el('strong', null, esc(v.headline)));
    t.appendChild(el('p', null, esc(v.reason)));
    t.appendChild(el('p', 'vd-x', 'Tus números: <b>' + (NUMBERS[v.numbers] || '—') + '</b> · Te sientes: <b>' + (FEELS[v.feel] || '—') + '</b>'));
    if (v.feel === 'unknown') t.appendChild(el('p', 'vd-x', 'Escribe cómo te sentiste en la nota privada de Strava. Sin eso, el coach nunca te pide más.'));
    var how = el('details', 'cr-how');
    how.innerHTML = '<summary>Qué hace falta para exigir más</summary>' +
      (v.feel_note ? '<p>' + esc(v.feel_note) + '</p>' : '') +
      '<ul class="vd-c">' + (v.checks || []).map(function (c) {
        return '<li><i class="' + (c.ok ? 'ok' : 'no') + '">' + (c.ok ? '✓' : '–') + '</i><span>' + esc(c.label) +
          ' <small>' + esc(c.detail) + '</small></span></li>';
      }).join('') + '</ul>' +
      (v.signals && v.signals.length ? '<p>Señales de fatiga: ' + esc(v.signals.join(' · ')) + '</p>' : '') +
      '<p>Todo esto, más sentirte bien y 14 días sin dolor. Las reglas están en el código, no las decide Claude.</p>';
    t.appendChild(how);
    b.appendChild(t);
    return b;
  }

  /* Suggested changes, minus the ones already approved or declined (PLAN.decisions). */
  function changeList(title, list) {
    var decided = (PLAN.decisions || []).map(function (d) { return d.id; });
    var open = (list || []).filter(function (a) { return decided.indexOf(a.id) < 0; });
    if (!open.length) return null;
    var adj = el('div', 'coach-adj');
    adj.appendChild(el('h4', null, title));
    open.forEach(function (a) {
      var lv = a.urgency === 'now' ? 'bad' : a.urgency === 'this_week' ? 'warn' : 'info';
      var word = a.urgency === 'now' ? 'Ahora' : a.urgency === 'this_week' ? 'Esta semana' : 'Para considerar';
      var row = el('div', 'alert a-' + lv);
      row.appendChild(el('i', null, lv === 'info' ? 'i' : '!'));
      var t = el('div');
      t.appendChild(el('strong', null, word + ' · Semana ' + esc(a.week) + (a.day !== 'Any' ? ' ' + (DIAS[a.day] || esc(a.day)) : '') + ' — ' + esc(a.change)));
      t.appendChild(el('span', null, esc(a.reason) + (a.id ? ' <code>#' + esc(a.id) + '</code>' : '')));
      row.appendChild(t);
      adj.appendChild(row);
    });
    return adj;
  }

  /* PLAN_ACTUALS.coach is written by scripts/coach/coach.mjs (Claude) after a new
     run or note; metrics.score is the weighted block score, computed in code. */
  function renderCoach() {
    var box = $('coach');
    if (!box) return;
    box.innerHTML = '';
    var m = M(), sc = m && m.score, c = ACT && ACT.coach;
    if (!sc && !c) return;

    var card = el('div', 'coach');
    card.lang = 'es';
    var head = el('div', 'coach-h');
    head.appendChild(el('h3', null, 'Lo que dice el coach'));
    if (c) {
      var mins = Math.round((Date.now() - Date.parse(c.at)) / 60000);
      var ago = mins < 60 ? mins + ' min' : mins < 2880 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d';
      head.appendChild(el('span', null, 'Claude · hace ' + ago + ' · con Strava y tus notas'));
    }
    card.appendChild(head);
    if (c && c.verdict) card.appendChild(verdictBox(c.verdict));

    var grid = el('div', 'coach-grid');

    /* last run */
    if (c && c.run) {
      var r = el('div', 'cr');
      var d = parseDate(c.run.date);
      r.appendChild(el('div', 'cr-k', 'Última carrera · ' + d.toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })));
      r.appendChild(el('div', 'cr-v', esc(c.run.score) + '<small>/10</small>'));
      r.appendChild(el('strong', null, esc(c.run.headline)));
      r.appendChild(el('p', null, esc(c.run.summary)));
      grid.appendChild(r);
    }

    /* the block */
    if (sc) {
      var b = el('div', 'cr');
      b.appendChild(el('div', 'cr-k', 'El bloque · semanas ' + sc.weeks[0] + '–' + sc.weeks[1]));
      var tr = c && c.block ? { up: '↗ Mejorando', steady: '→ Estable', down: '↘ Bajando' }[c.block.trend] : '';
      b.appendChild(el('div', 'cr-v', esc(sc.score) + '<small>/100</small>' + (tr ? '<em>' + tr + '</em>' : '')));
      if (c && c.block) {
        b.appendChild(el('strong', null, esc(c.block.headline)));
        b.appendChild(el('p', null, esc(c.block.summary)));
      } else {
        b.appendChild(el('p', null, 'La lectura de Claude aparece aquí después de tu próxima carrera, cuando el coach esté activo.'));
      }
      var how = el('details', 'cr-how');
      var rows = sc.parts.map(function (p) {
        return '<li><span>' + esc(p.label) + ' <small>' + p.weight + '%</small></span>' +
          '<i><b style="width:' + Math.round(p.value * 100) + '%"></b></i>' +
          '<em>' + Math.round(p.value * 100) + '</em><small class="cr-d">' + esc(p.detail) + '</small></li>';
      }).join('');
      how.innerHTML = '<summary>Cómo se calcula el ' + sc.score + '</summary><ul>' + rows + '</ul>' +
        '<p>Mide cuánto cumpliste el plan en las últimas cuatro semanas. Se calcula con Strava, no lo decide Claude.</p>';
      b.appendChild(how);
      grid.appendChild(b);
    }
    card.appendChild(grid);

    /* the last weekly or end-of-block review; it stays until the next one */
    var any = false, rv = c && c.review;
    if (rv) {
      var rb = el('div', 'cr cr-review');
      rb.appendChild(el('div', 'cr-k', (rv.kind === 'block' ? 'Revisión de fin de bloque · todo el plan · tras la semana ' : 'Revisión semanal · tras la semana ') + esc(rv.week)));
      rb.appendChild(el('strong', null, (CALLS[rv.call] || CALLS.hold).word + ' — ' + esc(rv.headline)));
      rb.appendChild(el('p', null, esc(rv.summary)));
      var rl = changeList('Propuestas de esta revisión', rv.adjustments);
      if (rl) { rb.appendChild(rl); any = true; }
      card.appendChild(rb);
    }

    /* suggested changes to the plan */
    if (c) {
      var al = changeList('Cambios sugeridos al plan', c.adjustments);
      if (al) { card.appendChild(al); any = true; }
      card.appendChild(el('p', 'coach-f', any
        ? 'Son solo sugerencias: nada cambia hasta que tú decidas. Dile a Claude Code “aprueba” o “rechaza” con el código #.'
        : 'Sin cambios sugeridos al plan.'));
    }
    box.appendChild(card);
  }

  /* ================= dashboard: the week as seven days ================= */
  function renderDays() {
    var box = $('days');
    if (!box) return;
    box.innerHTML = '';
    var now = nowIndex(), w = PLAN.weeks[now.idx];
    var extras = (M() && M().extras && M().extras[w.n]) || [];
    var ph = PLAN.phases[w.phase] || { label: w.phase, color: '#999' };

    var head = el('div', 'days-h');
    head.appendChild(el('h3', null, (now.started ? 'This week' : 'Up next') + ' · ' + esc(w.title)));
    head.appendChild(el('span', null, esc(w.dates) + ' · ' + esc(ph.label)));
    box.appendChild(head);

    var strip = el('div', 'days');
    DAYS.forEach(function (d) {
      var col = el('div', 'day');
      col.appendChild(el('div', 'day-n', d));
      var any = false;
      w.s.forEach(function (s, i) {
        if (s.day !== d) return;
        any = true;
        var st = statusOf(w, s, i), L = logged[w.n + '-' + i];
        var c = el('div', 'dc st-' + st);
        c.style.setProperty('--tc', 'var(--' + s.type + ')');
        c.appendChild(el('div', 'dc-t', esc(s.type === 'z1' ? 'Z1' : s.type === 'z2' ? 'Z2' : s.type)));
        if (s.mi > 0) {
          var pct = L ? Math.min(1, L.mi / s.mi) : 0;
          c.appendChild(el('div', 'dc-mi', (L ? fmtMi(L.mi) : fmtMi(s.mi)) + '<small>' + (L ? '/' + fmtMi(s.mi) : '') + ' mi</small>'));
          var bar = el('div', 'dc-bar');
          var f = el('i');
          f.style.width = (pct * 100) + '%';
          bar.appendChild(f);
          c.appendChild(bar);
        }
        var mk = MARK[st];
        if (mk[0]) c.appendChild(el('div', 'dc-s', '<b aria-hidden="true">' + mk[0] + '</b>' + mk[1]));
        c.title = s.det + (L ? ' — ran ' + L.mi + ' mi' + (L.day !== s.day ? ' on ' + L.day : '') : '');
        col.appendChild(c);
      });
      extras.forEach(function (x) {
        if (x.day !== d) return;
        any = true;
        var c = el('div', 'dc st-extra');
        c.appendChild(el('div', 'dc-t', 'extra'));
        c.appendChild(el('div', 'dc-mi', fmtMi(x.mi) + '<small> mi</small>'));
        c.appendChild(el('div', 'dc-s', '<b aria-hidden="true">+</b>Unplanned'));
        col.appendChild(c);
      });
      if (!any) col.appendChild(el('div', 'dc st-rest', '<div class="dc-t">rest</div>'));
      strip.appendChild(col);
    });
    box.appendChild(strip);

    var more = el('a', 'tw-more', 'Every session, week by week →');
    more.href = '#weeks';
    box.appendChild(more);
  }

  /* ================= dashboard: shoes ================= */
  function renderShoes() {
    var box = $('shoes');
    if (!box) return;
    box.innerHTML = '';
    var list = (M() && M().shoes) || [];
    if (!list.length) { box.parentNode.style.display = 'none'; return; }
    box.parentNode.style.display = '';
    var LIMIT = 500, MAX = Math.max(600, Math.ceil(Math.max.apply(null, list.map(function (s) { return s.miles; })) / 100) * 100);
    list.forEach(function (s) {
      var lv = s.miles >= LIMIT ? 'bad' : s.miles >= 400 ? 'warn' : 'good';
      var row = el('div', 'shoe');
      var top = el('div', 'shoe-h');
      top.appendChild(el('strong', null, esc(s.name) + (s.raceOnly ? ' <small>race day</small>' : '')));
      top.appendChild(badge(lv, s.miles + ' mi'));
      row.appendChild(top);
      var bar = el('div', 'shoe-bar');
      var f = el('i', 'f-' + lv);
      f.style.width = Math.min(100, s.miles / MAX * 100) + '%';
      bar.appendChild(f);
      var lim = el('b');
      lim.style.left = (LIMIT / MAX * 100) + '%';
      lim.title = LIMIT + ' mi';
      bar.appendChild(lim);
      row.appendChild(bar);
      box.appendChild(row);
    });
    box.appendChild(el('p', 'shoe-note', 'The tick marks 500 mi, where most trainers are worn out.'));
  }

  /* ---------- the paces a session asks for ----------
     Read off the session text and the plan's Paces table, so "15 mi easy + 3 mi @ MP"
     shows the numbers, and they follow the table if the paces change. The easy HR cap
     comes from the athlete's Strava zones (top of Z2) when the snapshot has them. */
  function paceGuide(s) {
    if (s.type === 'race' || s.type === 'rest' || !(s.mi > 0)) return '';
    var P = {};
    (PLAN.paces || []).forEach(function (p) { P[p.key] = p.pace.replace(/\s*–\s*/, '–'); });
    var z = ACT && ACT.hrZones, cap = z && z[1] && z[1][1] > 0 ? z[1][1] - 1 : null;
    var low = z && z[0] && z[0][1] > 0 ? z[0][1] : null;
    var d = s.det || '', out = [];
    if (s.type === 'z1') return P.z1 ? 'Recovery ' + P.z1 + (low ? ' · HR ≤' + low : '') : '';
    if (s.type === 'z2' || /\beasy\b|\brolling\b|w\/u|c\/d/i.test(d)) {
      if (P.z2) out.push('Easy ' + P.z2 + (cap ? ' · HR ≤' + cap : ''));
    }
    if (/@ ?tempo\b/i.test(d) && P.tempo) out.push('Tempo ' + P.tempo);
    if (/\bMP\b/.test(d) && P.mp) out.push('MP ' + P.mp);
    if (s.type === 'interval' && !/@ ?MP/.test(d) && P.interval) out.push('Reps ' + P.interval);
    return out.join('  ·  ');
  }

  /* ---------- one session row (week list) ---------- */
  function sessionRow(w, s, i) {
    var id = w.n + '-' + i, L = logged[id], st = statusOf(w, s, i);
    var row = el('div', 'sess st-' + st);
    row.appendChild(el('div', 'sday', esc(s.day)));

    var sb = el('div', 'sbody');
    var tag = el('span', 'stype', esc(s.type));
    tag.style.background = 'var(--' + s.type + ')';
    sb.appendChild(tag);
    sb.appendChild(el('div', 'sdet', esc(s.det)));
    var guide = paceGuide(s);
    if (guide) sb.appendChild(el('div', 'space', esc(guide)));
    if (s.feel) sb.appendChild(el('div', 'sfeel', esc(s.feel)));
    if (L) {
      var bits = [fmtMi(L.mi) + ' mi'];
      if (L.time) bits.push(L.time);
      var pc = paceOf(L.mi, L.time);
      if (pc) bits.push(pc);
      if (L.day && L.day !== s.day) bits.push('on ' + L.day);
      var line = el('div', 'slog', esc(bits.join(' · ')));
      if (L.act) {
        var a = el('a', 'slink', 'Strava ↗');
        a.href = stravaUrl(L.act);
        a.target = '_blank';
        a.rel = 'noopener';
        line.appendChild(a);
      }
      sb.appendChild(line);
      var note = (L.note || '').replace(/^Strava( · )?/, '');
      if (note) sb.appendChild(el('div', 'snote', esc(note)));
    } else if (st === 'missed') {
      sb.appendChild(el('div', 'smiss', '✕ Not run'));
    }
    row.appendChild(sb);

    var sr = el('div', 'sright');
    if (s.mi > 0) sr.appendChild(el('div', 'smi', fmtMi(s.mi) + ' <span>mi</span>'));
    row.appendChild(sr);
    return row;
  }
  function extraRow(x) {
    var row = el('div', 'sess st-extra');
    row.appendChild(el('div', 'sday', esc(x.day)));
    var sb = el('div', 'sbody');
    sb.appendChild(el('span', 'stype stype-extra', 'extra'));
    sb.appendChild(el('div', 'sdet', 'Unplanned run'));
    var line = el('div', 'slog', esc(fmtMi(x.mi) + ' mi · ' + x.time + ' · ' + paceOf(x.mi, x.time)));
    var a = el('a', 'slink', 'Strava ↗');
    a.href = stravaUrl(x.act); a.target = '_blank'; a.rel = 'noopener';
    line.appendChild(a);
    sb.appendChild(line);
    row.appendChild(sb);
    row.appendChild(el('div', 'sright'));
    return row;
  }

  /* ---------- week list ---------- */
  function renderWeeks() {
    var box = $('weeks');
    var open = {};
    box.querySelectorAll('.week.open').forEach(function (n) { open[n.dataset.week] = 1; });
    var first = !box.dataset.ready;
    var now = nowIndex();
    var extras = (M() && M().extras) || {};
    box.innerHTML = '';

    PLAN.weeks.forEach(function (w, wi) {
      var ph = PLAN.phases[w.phase] || { label: w.phase, color: '#999' };
      var isRace = w.s.some(function (s) { return s.type === 'race'; });
      var done = weekActual(w.n);
      var past = wi < now.idx || now.over;

      var wk = el('div', 'week' + (isRace ? ' is-race' : '') + (past ? ' is-past' : '') +
                         (wi === now.idx && !now.over ? ' is-now' : ''));
      wk.style.borderLeftColor = ph.color;
      wk.dataset.week = w.n;

      var head = el('div', 'week-head');
      head.appendChild(el('div', 'wnum', w.n));
      var meta = el('div', 'wmeta');
      meta.appendChild(el('h3', null, esc(w.title)));
      meta.appendChild(el('div', 'wd', esc(w.dates) +
        (wi === now.idx && !now.over ? ' · <strong>' + (now.started ? 'this week' : 'up next') + '</strong>' : '')));
      head.appendChild(meta);
      var right = el('div', 'wright');
      right.appendChild(el('div', 'wtot', fmtMi(w.total) + ' <span>mi</span>'));
      if (done > 0) right.appendChild(el('div', 'wlog', fmtMi(done) + ' run'));
      var pill = el('div', 'pill', esc(ph.label));
      pill.style.background = ph.color;
      right.appendChild(pill);
      head.appendChild(right);
      head.onclick = function () { wk.classList.toggle('open'); };
      wk.appendChild(head);

      /* mini bar: run vs planned, so a closed week still reads at a glance */
      if (done > 0 || past) {
        var mb = el('div', 'wbar');
        var f = el('i');
        f.style.width = Math.min(100, w.total ? done / w.total * 100 : 0) + '%';
        mb.appendChild(f);
        if (done > w.total) mb.classList.add('over');
        wk.appendChild(mb);
      }

      var body = el('div', 'week-body');
      if (w.note) body.appendChild(el('div', 'wnote', esc(w.note)));
      w.s.forEach(function (s, i) { body.appendChild(sessionRow(w, s, i)); });
      (extras[w.n] || []).forEach(function (x) { body.appendChild(extraRow(x)); });
      wk.appendChild(body);

      if (open[w.n] || (first && wi === now.idx)) wk.classList.add('open');
      box.appendChild(wk);
    });
    box.dataset.ready = '1';
  }

  /* ---------- bottom bar ---------- */
  function renderBar() {
    var t = planTotals();
    var done = loggedMiles();
    var pct = t.miles ? Math.round((done / t.miles) * 100) : 0;
    $('progT').textContent = fmtMi(done) + ' of ' + Math.round(t.miles) + ' mi run · ' + pct + '%';
    $('progF').style.width = Math.min(100, pct) + '%';

    var dot = $('syncDot');
    if (!dot) return;
    if (!ACT || !ACT.updated) { dot.className = 'sync local'; dot.textContent = 'no Strava data'; return; }
    var mins = Math.round((Date.now() - Date.parse(ACT.updated)) / 60000);
    var ago = mins < 60 ? mins + ' min' : mins < 2880 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d';
    dot.className = 'sync ' + (mins > 1440 ? 'offline' : 'ok');
    dot.textContent = 'Strava · ' + ago + ' ago';
    dot.title = 'Synced from Strava at 9 am, 2 pm and 8 pm Houston time. Last change: ' +
                new Date(ACT.updated).toLocaleString();
  }

  function drawCharts() {
    if (!window.renderCharts) return;
    renderCharts(PLAN, function (weekN, idx) { return logged[weekN + '-' + idx] || null; }, nowIndex(), M());
  }

  /* ---------- navigation ---------- */
  function route() {
    var v = (location.hash || '').replace('#', '');
    if (VIEWS.indexOf(v) < 0) v = 'dashboard';
    VIEWS.forEach(function (name) {
      var node = document.querySelector('.view[data-view="' + name + '"]');
      if (node) node.classList.toggle('on', name === v);
    });
    document.querySelectorAll('.nav a[data-v]').forEach(function (a) {
      var on = a.dataset.v === v;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    VIEWS.forEach(function (name) { document.body.classList.remove('v-' + name); });
    document.body.classList.add('v-' + v);

    if (v === 'weeks') {
      var cur = document.querySelector('#weeks .week.is-now');
      if (cur) { cur.classList.add('open'); cur.scrollIntoView({ block: 'start' }); return; }
    }
    if (v === 'dashboard' && window.centerChartsOnNow) window.centerChartsOnNow();
    window.scrollTo(0, 0);
  }

  /* ---------- entry point ---------- */
  function build(data) {
    PLAN = data;
    ACT = window.PLAN_ACTUALS && window.PLAN_ACTUALS.plan === data.id ? window.PLAN_ACTUALS : null;
    logged = (ACT && ACT.logged) || {};
    document.title = data.title + ' · ' + data.kicker;
    var brand = $('navBrand');
    if (brand) brand.textContent = data.title;

    renderHero(); renderStats(); renderPaces(); renderPhases();
    renderPulse(); renderCoach(); renderDays(); renderWeeks(); renderShoes(); renderBar(); drawCharts();

    /* "How to read this" on a tile opens the matching explainer under a chart.
       Not an anchor link: the hash is the router's. */
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-open]');
      if (!b) return;
      var d = document.getElementById(b.getAttribute('data-open'));
      if (!d) return;
      d.open = true;
      d.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    window.addEventListener('hashchange', route);
    route();
  }

  function fail(msg) {
    var main = document.querySelector('main') || document.body;
    main.innerHTML = '<div class="warn"><strong>Could not load the plan data.</strong><br>' + msg + '</div>';
  }

  window.renderPlan = function (src) {
    if (window.PLAN_DATA) { build(window.PLAN_DATA); return; }
    if (!src) {
      fail('No plan loaded. The page should include its data file with ' +
           '<code>&lt;script src="plans/&lt;plan&gt;.js"&gt;</code> before this script.');
      return;
    }
    fetch(src)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(build)
      .catch(function (err) {
        fail('Tried to fetch <code>' + esc(src) + '</code> and failed. ' +
             'Opening the page off disk blocks fetch — serve the folder with ' +
             '<code>python -m http.server 8777</code> instead.' +
             '<br><small>' + esc(err.message) + '</small>');
      });
  };
})();

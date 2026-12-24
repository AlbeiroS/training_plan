/* Inline-SVG charts for the plan pages. No charting library: these need to work
   off disk and with no network, and three hand-rolled SVGs cost less than a CDN.

   Every chart is planned-vs-actual on one axis (same unit, miles — never a
   second y-scale). Planned is CONTEXT and wears a recessive gray; what was
   actually run is the SUBJECT and wears the blue.

   Palette (validated with the dataviz skill's validate_palette.js):
     BLUE #1C6E9E  logged     — chosen over the UI's #2F6F8F, which sits below
                                the chroma floor and reads gray as a large fill
     GRAY #ADA799  planned    — dE 21.0 protan / 24.9 normal vs BLUE. Contrast
                                vs white is 2.4:1, below 3:1; that is accepted
                                only because every planned value is also in the
                                week list (the table view) and the tooltips.
     RED  #B4283C  race marker — dE 16.6 protan / 26.5 normal vs BLUE.
   Phase identity is NEVER carried by bar hue — seven phase hues fail pairwise
   separation. It rides the labelled strip under the axis instead. */

(function () {
  'use strict';

  var BLUE = '#1C6E9E', GRAY = '#ADA799', RED = '#B4283C';
  var INK = '#12141C', MUTE = '#7A7669', GRID = '#E2DED4', SURF = '#FFFFFF';
  var NOWBG = '#F3F0E8';
  var FONT = 'Karla,sans-serif';
  var W = 760, PADL = 40, PADR = 18, PADT = 36;

  function svgEl(name, attrs) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (var k in attrs) if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]);
    return n;
  }
  function text(svg, x, y, str, o) {
    o = o || {};
    var t = svgEl('text', {
      x: x, y: y, 'text-anchor': o.anchor || 'middle', fill: o.fill || MUTE,
      'font-size': o.size || 11, 'font-weight': o.weight || 400, 'font-family': FONT
    });
    if (o.ls) t.setAttribute('letter-spacing', o.ls);
    t.textContent = str;
    svg.appendChild(t);
    return t;
  }
  function fmt(n) { return String(Math.round(n * 10) / 10); }

  /* Bar with a 4px rounded data-end and square corners at the baseline. */
  function barPath(x, y, w, h, r) {
    if (h <= 0) return '';
    r = Math.min(r, h, w / 2);
    return 'M' + x + ',' + (y + h) + 'L' + x + ',' + (y + r) +
           'Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
           'L' + (x + w - r) + ',' + y +
           'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) +
           'L' + (x + w) + ',' + (y + h) + 'Z';
  }

  /* ---------- shared tooltip ---------- */
  var tip = null;
  function showTip(html, pt) {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'chart-tip';
      document.body.appendChild(tip);
    }
    tip.innerHTML = html;
    tip.style.display = 'block';
    var r = tip.getBoundingClientRect();
    var x = pt.clientX - r.width / 2;
    var y = pt.clientY - r.height - 14;
    tip.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  }
  function hideTip() { if (tip) tip.style.display = 'none'; }
  function hoverable(node, html) {
    node.addEventListener('mousemove', function (ev) { showTip(html, ev); });
    node.addEventListener('mouseleave', hideTip);
    node.addEventListener('touchstart', function (ev) { showTip(html, ev.touches[0]); }, { passive: true });
  }
  document.addEventListener('scroll', hideTip, { passive: true, capture: true });

  function raceAt(plan, weekN) {
    for (var i = 0; i < plan.races.length; i++) if (plan.races[i].week === weekN) return plan.races[i];
    return null;
  }

  /* Gridlines, y labels, and the "now" column — drawn first so data sits on top. */
  function frame(o) {
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + o.H, role: 'img', 'aria-label': o.label });
    var plotH = o.H - PADT - o.PADB;
    var band = (W - PADL - PADR) / o.n;
    if (o.now) {
      var x = PADL + o.now.idx * band;
      svg.setAttribute('data-now-x', String(x + band / 2));
      svg.appendChild(svgEl('rect', { x: x, y: PADT - 8, width: band, height: plotH + 8, rx: 4, fill: NOWBG }));
      text(svg, x + band / 2, PADT - 14, o.now.started ? 'NOW' : 'NEXT',
           { size: 9.5, weight: 700, ls: '.1em' });
    }
    for (var t = 0; t <= o.yMax; t += o.step) {
      var y = PADT + plotH - (t / o.yMax) * plotH;
      svg.appendChild(svgEl('line', { x1: PADL, y1: y, x2: W - PADR, y2: y, stroke: GRID, 'stroke-width': 1 }));
      text(svg, PADL - 8, y + 4, t, { anchor: 'end', size: 12 });
    }
    return { svg: svg, plotH: plotH, band: band };
  }

  function xLabels(svg, weeks, band, y, every) {
    weeks.forEach(function (w, i) {
      if (every === 1 || i === 0 || w.n % 4 === 0) text(svg, PADL + i * band + band / 2, y, w.n);
    });
  }

  /* A clean tick step that gives at most five gridlines. */
  function niceStep(max) {
    var steps = [5, 10, 20, 25, 50, 100, 200, 250, 500];
    for (var k = 0; k < steps.length; k++) if (max / steps[k] <= 5) return steps[k];
    return 1000;
  }

  function hitBands(svg, weeks, band, plotH, htmlFor) {
    weeks.forEach(function (w, i) {
      var r = svgEl('rect', { x: PADL + i * band, y: PADT - 8, width: band, height: plotH + 8, fill: 'transparent' });
      hoverable(r, htmlFor(w, i));
      svg.appendChild(r);
    });
  }

  /* A hard limit drawn across the plot: dashed ink, labelled, never a colour of its own. */
  function capLine(svg, v, yMax, plotH, label) {
    var y = PADT + plotH - (v / yMax) * plotH;
    svg.appendChild(svgEl('line', { x1: PADL, y1: y, x2: W - PADR, y2: y, stroke: INK, 'stroke-width': 1.2,
                                    'stroke-dasharray': '5 4', opacity: 0.55 }));
    /* left end: the right end is where peak and race labels live */
    text(svg, PADL + 4, y - 5, label, { anchor: 'start', fill: INK, size: 10.5, weight: 700, ls: '.04em' });
  }

  function tipHead(w) { return '<strong>Week ' + w.n + ' · ' + w.title + '</strong><span>' + w.dates + '</span>'; }

  /* ================= 1 · weekly volume ================= */
  function weeklyChart(plan, getLog, now, m) {
    var weeks = plan.weeks, n = weeks.length, H = 274, PADB = 58;
    var planned = weeks.map(function (w) { return w.total; });
    var actual = weeks.map(function (w, i) {
      if (m && m.weeks[i]) return m.weeks[i].actual;     // every run, extras included
      var t = 0;
      w.s.forEach(function (s, i) { var L = getLog(w.n, i); if (L) t += +L.mi || 0; });
      return t;
    });
    var top = Math.max.apply(null, planned.concat(actual));
    var yMax = Math.max(60, Math.ceil(top / 20) * 20);
    var peak = Math.max.apply(null, planned);

    var f = frame({ H: H, PADB: PADB, n: n, yMax: yMax, step: 20, now: now,
                    label: 'Planned and logged miles for each of the ' + n + ' weeks' });
    var svg = f.svg, plotH = f.plotH, band = f.band;
    var gap = 2, barW = Math.max(4, Math.min(11, (band - 8) / 2));
    var base = PADT + plotH;

    weeks.forEach(function (w, i) {
      var cx = PADL + i * band + band / 2;
      var hp = (planned[i] / yMax) * plotH, ha = (actual[i] / yMax) * plotH;
      svg.appendChild(svgEl('path', { d: barPath(cx - gap / 2 - barW, base - hp, barW, hp, 4), fill: GRAY }));
      if (actual[i] > 0) {
        svg.appendChild(svgEl('path', { d: barPath(cx + gap / 2, base - ha, barW, ha, 4), fill: BLUE }));
      }
      var race = raceAt(plan, w.n);
      var topY = base - Math.max(hp, ha);
      if (race) {
        svg.appendChild(svgEl('circle', { cx: cx, cy: topY - 9, r: 4, fill: RED, stroke: SURF, 'stroke-width': 2 }));
        text(svg, cx, topY - 19, race.short || race.name.slice(0, 3).toUpperCase(),
             { fill: INK, size: 11, weight: 700, ls: '.04em' });
      } else if (planned[i] === peak) {
        text(svg, cx - gap / 2 - barW / 2, base - hp - 7, fmt(peak), { fill: INK, size: 12, weight: 700 });
      }
    });

    if (m && m.caps) capLine(svg, m.caps.week, yMax, plotH, m.caps.week + ' mi cap');
    xLabels(svg, weeks, band, base + 16);

    /* phase strip — carries phase identity instead of the bar hue */
    var bandY = base + 26, runStart = 0;
    for (var i = 0; i <= n; i++) {
      if (i === n || weeks[i].phase !== weeks[runStart].phase) {
        var ph = plan.phases[weeks[runStart].phase];
        var x0 = PADL + runStart * band + 1, wid = (i - runStart) * band - 2;
        svg.appendChild(svgEl('rect', { x: x0, y: bandY, width: wid, height: 7, rx: 3.5, fill: ph.color }));
        if (wid > 64) text(svg, x0 + wid / 2, bandY + 21, ph.label.toUpperCase(), { size: 10.5, weight: 700, ls: '.07em' });
        runStart = i;
      }
    }

    hitBands(svg, weeks, band, plotH, function (w, i) {
      return tipHead(w) + '<span>Planned ' + fmt(planned[i]) + ' mi</span>' +
             '<span>Run ' + (actual[i] > 0 ? fmt(actual[i]) + ' mi' : '—') + '</span>';
    });
    return { svg: svg };
  }

  /* ================= 2 · long run ================= */
  function longRunChart(plan, getLog, now, m) {
    var weeks = plan.weeks, n = weeks.length, H = 226, PADB = 34;
    /* the week's key session: the longest planned one (the race, in race weeks) */
    var keyIdx = weeks.map(function (w) {
      var best = 0;
      w.s.forEach(function (s, i) { if (s.mi > w.s[best].mi) best = i; });
      return best;
    });
    var planned = weeks.map(function (w, k) { return w.s[keyIdx[k]].mi; });
    var actual = weeks.map(function (w, k) {
      var L = getLog(w.n, keyIdx[k]);
      return L ? +L.mi : null;
    });
    var aMax = Math.max.apply(null, actual.map(function (v) { return v || 0; }));
    var yMax = Math.max(30, Math.ceil(aMax / 10) * 10);

    var f = frame({ H: H, PADB: PADB, n: n, yMax: yMax, step: 10, now: now,
                    label: 'Planned and logged long run for each week' });
    var svg = f.svg, plotH = f.plotH, band = f.band;
    if (m && m.caps) capLine(svg, m.caps.long, yMax, plotH, m.caps.long + ' mi cap');
    function px(i) { return PADL + i * band + band / 2; }
    function py(v) { return PADT + plotH - (v / yMax) * plotH; }

    svg.appendChild(svgEl('path', {
      d: planned.map(function (v, i) { return (i ? 'L' : 'M') + px(i) + ',' + py(v); }).join(''),
      fill: 'none', stroke: GRAY, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
    }));

    var peak = 0, peakAt = -1;
    planned.forEach(function (v, i) {
      var race = raceAt(plan, weeks[i].n);
      if (!race && v > peak) { peak = v; peakAt = i; }
    });
    planned.forEach(function (v, i) {
      var race = raceAt(plan, weeks[i].n);
      svg.appendChild(svgEl('circle', {
        cx: px(i), cy: py(v), r: race ? 4.5 : 3,
        fill: race ? RED : GRAY, stroke: SURF, 'stroke-width': 2
      }));
      if (race) text(svg, px(i), py(v) - 11, race.short + ' 26.2', { fill: INK, size: 11, weight: 700 });
      else if (i === peakAt) text(svg, px(i), py(v) - 11, fmt(v), { fill: INK, size: 12, weight: 700 });
    });

    /* actual: connect only consecutive logged weeks, so a gap reads as a gap */
    var seg = [];
    function flushSeg() {
      if (seg.length > 1) {
        svg.appendChild(svgEl('path', {
          d: seg.map(function (p, k) { return (k ? 'L' : 'M') + p[0] + ',' + p[1]; }).join(''),
          fill: 'none', stroke: BLUE, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
        }));
      }
      seg = [];
    }
    var last = -1;
    actual.forEach(function (v, i) {
      if (v == null) { flushSeg(); return; }
      seg.push([px(i), py(v)]);
      last = i;
    });
    flushSeg();
    /* r=5: a logged run usually lands right on its planned gray dot, and an
       equal-sized blue dot reads as "nothing logged" */
    actual.forEach(function (v, i) {
      if (v == null) return;
      svg.appendChild(svgEl('circle', { cx: px(i), cy: py(v), r: 5, fill: BLUE, stroke: SURF, 'stroke-width': 2 }));
    });
    if (last >= 0) {
      var right = px(last) > W - 70;
      text(svg, px(last) + (right ? -9 : 9), py(actual[last]) + 16, fmt(actual[last]),
           { anchor: right ? 'end' : 'start', fill: INK, size: 12, weight: 700 });
    }

    xLabels(svg, weeks, band, PADT + plotH + 18);
    hitBands(svg, weeks, band, plotH, function (w, i) {
      return tipHead(w) + '<span>' + w.s[keyIdx[i]].det + '</span>' +
             '<span>Planned ' + fmt(planned[i]) + ' mi</span>' +
             '<span>Logged ' + (actual[i] != null ? fmt(actual[i]) + ' mi' : '—') + '</span>';
    });

    var count = actual.filter(function (v) { return v != null; }).length;
    var stat = count
      ? count + ' of ' + n + ' long runs logged <span>· latest ' + fmt(actual[last]) +
        ' mi in week ' + weeks[last].n + ' (planned ' + fmt(planned[last]) + ')</span>'
      : 'No long run logged yet <span>· this chart follows each week\'s key session — ' +
        'the Saturday long run, or the race. Weekday runs count in the other two charts.</span>';
    return { svg: svg, stat: stat };
  }

  /* ================= 3 · cumulative ================= */
  /* range 'todate' zooms to the weeks so far (plus a little runway): on the
     whole-block scale of ~1,000 miles, the first weeks are a few pixels tall and
     read as a flat line on zero. 'block' shows all of it. Both lines start
     from a zero origin at the left edge, so even one logged week draws a line
     rather than a lone dot. */
  function cumulativeChart(plan, getLog, now, range, m) {
    var all = plan.weeks, H = 226, PADB = 34;
    var planned = [], actual = [], p = 0, a = 0, lastLogged = -1;
    all.forEach(function (w, i) {
      p += w.total;
      if (m && m.weeks[i]) {
        if (m.weeks[i].actual > 0) { a += m.weeks[i].actual; lastLogged = i; }
      } else w.s.forEach(function (s, k) {
        var L = getLog(w.n, k);
        if (L) { a += +L.mi || 0; lastLogged = i; }
      });
      planned.push(p); actual.push(a);
    });

    var here = !now ? 0 : now.over ? all.length - 1 : now.started ? now.idx : 0;
    /* the logged line runs to today (or the last log), never on into the future */
    var endIdx = lastLogged < 0 ? -1 : Math.max(lastLogged, here);
    var nShow = range === 'block' ? all.length
              : Math.max(4, Math.min(all.length, Math.max(lastLogged, here) + 2));
    var weeks = all.slice(0, nShow);
    var lastShown = nShow - 1, endShown = Math.min(endIdx, lastShown);

    var top = Math.max(planned[lastShown], endShown >= 0 ? actual[endShown] : 0, 1);
    var step = niceStep(top), yMax = Math.ceil(top / step) * step;

    var f = frame({ H: H, PADB: PADB, n: nShow, yMax: yMax, step: step,
                    now: now && !now.over && now.idx < nShow ? now : null,
                    label: 'Cumulative planned miles against cumulative logged miles' });
    var svg = f.svg, plotH = f.plotH, band = f.band;
    function px(i) { return PADL + i * band + band / 2; }
    function py(v) { return PADT + plotH - (v / yMax) * plotH; }
    function path(arr, upto) {
      var d = 'M' + PADL + ',' + py(0);
      for (var i = 0; i <= upto; i++) d += 'L' + px(i) + ',' + py(arr[i]);
      return d;
    }

    svg.appendChild(svgEl('path', {
      d: path(planned, lastShown), fill: 'none', stroke: GRAY, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round'
    }));
    /* label sits on the end of the gray line, not floating at the chart edge */
    text(svg, px(lastShown), py(planned[lastShown]) - 10, Math.round(planned[lastShown]) + ' mi',
         { anchor: 'end', fill: INK, size: 12, weight: 700 });

    if (endShown >= 0) {
      svg.appendChild(svgEl('path', {
        d: path(actual, endShown), fill: 'none', stroke: BLUE, 'stroke-width': 2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round'
      }));
      svg.appendChild(svgEl('circle', { cx: px(endShown), cy: py(actual[endShown]), r: 5, fill: BLUE, stroke: SURF, 'stroke-width': 2 }));
      var right = px(endShown) > W - 90;
      text(svg, px(endShown) + (right ? -10 : 10), py(actual[endShown]) + 17, fmt(actual[endShown]) + ' mi',
           { anchor: right ? 'end' : 'start', fill: INK, size: 12, weight: 700 });
    }

    xLabels(svg, weeks, band, PADT + plotH + 18, nShow <= 12 ? 1 : 4);
    hitBands(svg, weeks, band, plotH, function (w, i) {
      var diff = actual[i] - planned[i];
      return tipHead(w) +
        '<span>Planned to date ' + fmt(planned[i]) + ' mi</span>' +
        (i <= endIdx
          ? '<span>Logged to date ' + fmt(actual[i]) + ' mi (' + (diff >= 0 ? '+' : '') + fmt(diff) + ')</span>'
          : '');
    });

    var stat;
    if (endIdx < 0) stat = 'Nothing logged yet';
    else {
      var d = actual[endIdx] - planned[endIdx];
      stat = fmt(actual[endIdx]) + ' mi run <span>· plan through week ' + all[endIdx].n + ': ' +
             fmt(planned[endIdx]) + ' mi' +
             (now && now.started ? ' (' + (d >= 0 ? '+' : '') + fmt(d) + ')' : '') + '</span>';
    }
    return { svg: svg, stat: stat };
  }

  /* The "to date" charts zoom to the weeks so far plus a little runway. */
  function shownWeeks(plan, now) {
    var here = !now ? 0 : now.over ? plan.weeks.length - 1 : now.idx;
    return plan.weeks.slice(0, Math.max(4, Math.min(plan.weeks.length, here + 2)));
  }
  function clock(sec) {
    sec = Math.round(sec);
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function hm(sec) {
    var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? h + 'h ' + m + 'm' : m + 'm';
  }

  /* ================= 4 · intensity (HR zones) =================
     Ordered, so a single-hue ramp light → dark (validated --ordinal, all pass):
     easy #86B6EF · moderate #2A78D6 · hard #104281. */
  var Z_EASY = '#86B6EF', Z_MOD = '#2A78D6', Z_HARD = '#104281';
  function intensityChart(plan, m, now) {
    var weeks = shownWeeks(plan, now), n = weeks.length, H = 236, PADB = 34;
    var f = frame({ H: H, PADB: PADB, n: n, yMax: 100, step: 25, now: now && !now.over && now.idx < n ? now : null,
                    label: 'Share of running time in easy, moderate and hard heart-rate zones, by week' });
    var svg = f.svg, plotH = f.plotH, band = f.band, base = PADT + plotH;
    var barW = Math.min(30, band - 10), latest = null;

    weeks.forEach(function (w, i) {
      var z = m.weeks[i] && m.weeks[i].zones;
      var cx = PADL + i * band + band / 2;
      if (!z) {
        if (i <= (now ? now.idx : 0)) text(svg, cx, base - 6, 'no HR', { size: 9.5 });
        return;
      }
      var tot = z[0] + z[1] + z[2] + z[3] + z[4] || 1;
      var parts = [[z[0] + z[1], Z_EASY, 'Easy (Z1–2)'], [z[2], Z_MOD, 'Moderate (Z3)'], [z[3] + z[4], Z_HARD, 'Hard (Z4–5)']];
      var y = base;
      parts.forEach(function (p, k) {
        var h = (p[0] / tot) * plotH;
        if (h < 0.5) return;
        var top = k === parts.length - 1 || parts.slice(k + 1).every(function (q) { return q[0] / tot * plotH < 0.5; });
        var gap = y === base ? 0 : 2;                               // 2px surface gap between segments
        var hh = Math.max(0, h - gap);
        svg.appendChild(svgEl('path', {
          d: top ? barPath(cx - barW / 2, y - gap - hh, barW, hh, 4) : 'M' + (cx - barW / 2) + ',' + (y - gap) + 'h' + barW + 'v' + (-hh) + 'h' + (-barW) + 'Z',
          fill: p[1]
        }));
        y -= h;
      });
      latest = { w: w, easy: Math.round(parts[0][0] / tot * 100), cover: m.weeks[i].zoneCover };
    });
    /* the 80/20 guide: easy should reach this line */
    var y80 = base - 0.8 * plotH;
    svg.appendChild(svgEl('line', { x1: PADL, y1: y80, x2: W - PADR, y2: y80, stroke: INK, 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.55 }));
    text(svg, W - PADR, y80 - 5, '80% easy', { anchor: 'end', fill: INK, size: 10.5, weight: 700 });

    xLabels(svg, weeks, band, base + 18, 1);
    hitBands(svg, weeks, band, plotH, function (w, i) {
      var z = m.weeks[i] && m.weeks[i].zones;
      if (!z) return tipHead(w) + '<span>No heart-rate data</span>';
      var tot = z[0] + z[1] + z[2] + z[3] + z[4] || 1;
      function row(lbl, s) { return '<span>' + lbl + ' ' + Math.round(s / tot * 100) + '% · ' + hm(s) + '</span>'; }
      return tipHead(w) + row('Easy Z1–2', z[0] + z[1]) + row('Moderate Z3', z[2]) + row('Hard Z4–5', z[3] + z[4]);
    });
    var stat = latest
      ? 'Week ' + latest.w.n + ': ' + latest.easy + '% easy <span>· most marathon training sits near 80%. ' +
        (latest.easy < 70 ? 'The easy days are running too hard.' : latest.easy >= 78 ? 'Right where it should be.' : 'A little hot.') + '</span>'
      : 'No heart-rate data yet';
    return { svg: svg, stat: stat };
  }

  /* ================= 5 · interval reps against the target pace ================= */
  function intervalsChart(plan, m) {
    var sess = m.intervals.slice(-8), H = 236, PADB = 34;
    var tgt = null;
    plan.paces.forEach(function (p) {
      if (p.key !== 'interval') return;
      var t = (p.pace.match(/\d+:\d\d/g) || []).map(function (x) { var q = x.split(':'); return +q[0] * 60 + +q[1]; });
      if (t.length) tgt = [Math.min.apply(null, t), Math.max.apply(null, t)];
    });
    var all = [];
    sess.forEach(function (s) { s.reps.forEach(function (r) { all.push(r.pace); }); });
    if (tgt) all.push(tgt[0], tgt[1]);
    var lo = Math.floor((Math.min.apply(null, all) - 8) / 10) * 10, hi = Math.ceil((Math.max.apply(null, all) + 8) / 10) * 10;
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Pace of every interval rep against the target pace' });
    var plotH = H - PADT - PADB, n = Math.max(4, sess.length), band = (W - PADL - PADR) / n;
    function py(p) { return PADT + ((p - lo) / (hi - lo)) * plotH; }      // faster = higher
    if (tgt) {
      svg.appendChild(svgEl('rect', { x: PADL, y: py(tgt[0]), width: W - PADL - PADR, height: py(tgt[1]) - py(tgt[0]), fill: NOWBG }));
      text(svg, W - PADR - 4, py(tgt[0]) - 5, 'target ' + clock(tgt[0]) + '–' + clock(tgt[1]) + '/mi', { anchor: 'end', fill: INK, size: 10.5, weight: 700 });
    }
    var step = hi - lo > 60 ? 20 : 10;
    for (var p = lo; p <= hi; p += step) {
      svg.appendChild(svgEl('line', { x1: PADL, y1: py(p), x2: W - PADR, y2: py(p), stroke: GRID, 'stroke-width': 1 }));
      text(svg, PADL - 8, py(p) + 4, clock(p), { anchor: 'end', size: 11 });
    }
    var onT = 0, last = null;
    sess.forEach(function (s, i) {
      var x0 = PADL + i * band, k = s.reps.length;
      var d = new Date(s.date + 'T12:00:00');
      text(svg, x0 + band / 2, PADT + plotH + 18, d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
      s.reps.forEach(function (r, j) {
        var cx = x0 + band / 2 + (j - (k - 1) / 2) * Math.min(10, (band - 16) / k);
        var c = svgEl('circle', { cx: cx, cy: py(r.pace), r: 4.5, fill: BLUE, stroke: SURF, 'stroke-width': 2 });
        svg.appendChild(c);
        var hit = svgEl('circle', { cx: cx, cy: py(r.pace), r: 9, fill: 'transparent' });
        hoverable(hit, '<strong>' + s.date + ' · rep ' + (j + 1) + '</strong><span>' + r.m + ' m in ' + clock(r.s) +
                       '</span><span>' + clock(r.pace) + '/mi' + (r.hr ? ' · HR ' + r.hr : '') + '</span>');
        svg.appendChild(hit);
      });
      last = s;
    });
    if (last && tgt) last.reps.forEach(function (r) { if (r.pace >= tgt[0] - 3 && r.pace <= tgt[1] + 3) onT++; });
    var stat = last
      ? 'Latest, ' + last.date + ': ' + onT + ' of ' + last.reps.length + ' reps on target <span>· ' +
        last.reps.map(function (r) { return clock(r.s); }).join(' · ') + '</span>'
      : '';
    return { svg: svg, stat: stat };
  }

  /* ================= 6 · training load (acute:chronic) ================= */
  function loadChart(plan, m, now) {
    var weeks = shownWeeks(plan, now), n = weeks.length, H = 216, PADB = 34;
    var vals = weeks.map(function (w, i) { return m.load[i]; });
    var top = Math.max(2, Math.ceil(Math.max.apply(null, vals.map(function (v) { return v || 0; })) * 2) / 2);
    var f = frame({ H: H, PADB: PADB, n: n, yMax: top, step: 0.5, now: now && !now.over && now.idx < n ? now : null,
                    label: 'Training load ratio at the end of each week' });
    var svg = f.svg, plotH = f.plotH, band = f.band;
    function px(i) { return PADL + i * band + band / 2; }
    function py(v) { return PADT + plotH - (v / top) * plotH; }
    svg.insertBefore(svgEl('rect', { x: PADL, y: py(1.3), width: W - PADL - PADR, height: py(0.8) - py(1.3), fill: NOWBG }), svg.firstChild.nextSibling);
    text(svg, PADL + 6, py(1.3) + 13, 'sweet spot 0.8–1.3', { anchor: 'start', fill: INK, size: 10.5, weight: 700 });
    svg.appendChild(svgEl('line', { x1: PADL, y1: py(1.5), x2: W - PADR, y2: py(1.5), stroke: INK, 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.55 }));
    text(svg, W - PADR, py(1.5) - 5, '1.5 injury risk', { anchor: 'end', fill: INK, size: 10.5, weight: 700 });
    var d = '', lastI = -1;
    vals.forEach(function (v, i) { if (v == null) return; d += (d ? 'L' : 'M') + px(i) + ',' + py(v); lastI = i; });
    svg.appendChild(svgEl('path', { d: d, fill: 'none', stroke: BLUE, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    vals.forEach(function (v, i) {
      if (v == null) return;
      svg.appendChild(svgEl('circle', { cx: px(i), cy: py(v), r: 4.5, fill: BLUE, stroke: SURF, 'stroke-width': 2 }));
    });
    if (lastI >= 0) text(svg, px(lastI) + 9, py(vals[lastI]) + 4, vals[lastI].toFixed(2), { anchor: 'start', fill: INK, size: 12, weight: 700 });
    xLabels(svg, weeks, band, PADT + plotH + 18, 1);
    hitBands(svg, weeks, band, plotH, function (w, i) {
      return tipHead(w) + '<span>Load ratio ' + (vals[i] != null ? vals[i].toFixed(2) : '—') + '</span>' +
             '<span>Heart-rate load ' + (m.weeks[i] ? (m.weeks[i].load != null ? m.weeks[i].load : m.weeks[i].re) : 0) + '</span>';
    });
    return { svg: svg, stat: m.acwr != null ? 'Today ' + m.acwr.toFixed(2) + ' <span>· the last 7 days of heart-rate load against the 4-week average.</span>' : '' };
  }

  /* ================= 7 · easy-run efficiency ================= */
  function efficiencyChart(plan, m, now) {
    var weeks = shownWeeks(plan, now), n = weeks.length, H = 216, PADB = 34;
    var start = new Date(plan.start + 'T00:00:00');
    var pts = m.efficiency.map(function (e) {
      return { e: e, x: (new Date(e.date + 'T12:00:00') - start) / 86400000 / 7 };
    }).filter(function (p) { return p.x < n; });
    var ys = pts.map(function (p) { return p.e.ef; });
    var lo = Math.floor((Math.min.apply(null, ys.concat([1])) - 0.05) * 10) / 10;
    var hi = Math.ceil((Math.max.apply(null, ys.concat([1.2])) + 0.05) * 10) / 10;
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Metres covered per heartbeat on easy runs' });
    var plotH = H - PADT - PADB, band = (W - PADL - PADR) / n;
    function px(x) { return PADL + x * band; }
    function py(v) { return PADT + plotH - ((v - lo) / (hi - lo)) * plotH; }
    for (var v = lo; v <= hi + 1e-9; v += 0.1) {
      svg.appendChild(svgEl('line', { x1: PADL, y1: py(v), x2: W - PADR, y2: py(v), stroke: GRID, 'stroke-width': 1 }));
      text(svg, PADL - 8, py(v) + 4, v.toFixed(1), { anchor: 'end', size: 11 });
    }
    var trend = null;
    if (pts.length >= 3) {
      var mx = 0, my = 0;
      pts.forEach(function (p) { mx += p.x; my += p.e.ef; });
      mx /= pts.length; my /= pts.length;
      var num = 0, den = 0;
      pts.forEach(function (p) { num += (p.x - mx) * (p.e.ef - my); den += (p.x - mx) * (p.x - mx); });
      var b = den ? num / den : 0, a0 = my - b * mx;
      var x0 = pts[0].x, x1 = pts[pts.length - 1].x;
      svg.appendChild(svgEl('path', { d: 'M' + px(x0) + ',' + py(a0 + b * x0) + 'L' + px(x1) + ',' + py(a0 + b * x1),
                                      stroke: BLUE, 'stroke-width': 2, opacity: 0.45, fill: 'none' }));
      trend = b;
    }
    pts.forEach(function (p) {
      svg.appendChild(svgEl('circle', { cx: px(p.x), cy: py(p.e.ef), r: 4.5, fill: BLUE, stroke: SURF, 'stroke-width': 2 }));
      var hit = svgEl('circle', { cx: px(p.x), cy: py(p.e.ef), r: 10, fill: 'transparent' });
      hoverable(hit, '<strong>' + p.e.date + '</strong><span>' + p.e.ef.toFixed(2) + ' m per beat</span><span>' +
                     clock(p.e.pace) + '/mi at HR ' + p.e.hr + '</span>');
      svg.appendChild(hit);
    });
    weeks.forEach(function (w, i) { text(svg, PADL + i * band + band / 2, PADT + plotH + 18, w.n); });
    var stat = !pts.length ? 'No easy runs with heart rate yet'
      : trend == null ? pts.length + ' easy run' + (pts.length > 1 ? 's' : '') + ' with heart rate <span>· the trend line appears from three.</span>'
      : (trend > 0.005 ? 'Improving' : trend < -0.005 ? 'Slipping' : 'Holding steady') +
        ' <span>· more metres per heartbeat at easy effort means the aerobic engine is growing.</span>';
    return { svg: svg, stat: stat };
  }

  /* ---------- assembly ---------- */
  function legendOf(items) {
    var l = document.createElement('div');
    l.className = 'chart-legend';
    items.forEach(function (it) {
      var s = document.createElement('span');
      var key = document.createElement('i');
      key.style.background = it[1];
      if (it[2]) key.className = it[2];
      s.appendChild(key);
      s.appendChild(document.createTextNode(it[0]));
      l.appendChild(s);
    });
    return l;
  }

  /* The ranges here must match the tile in plan.js and the bands in loadChart. */
  var LOAD_EXPLAIN = {
    q: 'What is training load, and how do I read it?',
    a: '<p><strong>How it is worked out.</strong> Every run gets a score from your heart rate: ' +
       'the minutes in each zone times the zone number, so hard minutes count more. The ratio is ' +
       'the last 7 days of those scores divided by your average week over the last 28 days. ' +
       '<strong>1.0 means this week looks like your usual month.</strong></p>' +
       '<dl class="explain-r">' +
       '<dt><i class="sc-lo"></i>Under 0.8 · Easing off</dt><dd>Normal in a down week or the taper. For several ' +
       'weeks in a row it means fitness is starting to fade.</dd>' +
       '<dt><i class="sc-ok"></i>0.8–1.3 · Sweet spot</dt><dd>Load is rising at a pace the body adapts to. ' +
       'Most of the block should sit here.</dd>' +
       '<dt><i class="sc-hi"></i>1.3–1.5 · Climbing fast</dt><dd>Fine for one week, for example after a down ' +
       'week. Don’t stack two of them.</dd>' +
       '<dt><i class="sc-top"></i>Over 1.5 · Spike</dt><dd>The range where injuries cluster in the research. ' +
       'Make the next hard day easy, or take the rest day.</dd>' +
       '</dl>' +
       '<p><strong>It measures change, not size.</strong> A 55-mile week after a month of 50s reads about 1.1; ' +
       'a 40-mile week after a month of 20s reads near 2. That is why a big week can be safe and a ' +
       'modest one can be a spike.</p>' +
       '<p><strong>Your heart rate.</strong> The ratio compares you with yourself, so a naturally high heart ' +
       'rate does not skew it. If you change your zones in Strava, every run is scored again on the new ones, ' +
       'so old and new weeks stay comparable.</p>' +
       '<p class="explain-f">A guide, not a rule: how your legs feel still wins.</p>'
  };

  /* o = { title, sub, legend, chart: {svg, stat}, control, explain: {q, a}, explainId } */
  function card(o) {
    var c = document.createElement('div');
    c.className = 'chart-card';
    var head = document.createElement('div');
    head.className = 'chart-head';
    var h = document.createElement('h3');
    h.textContent = o.title;
    head.appendChild(h);
    if (o.control) head.appendChild(o.control);
    c.appendChild(head);
    var p = document.createElement('p');
    p.textContent = o.sub;
    c.appendChild(p);
    if (o.chart.stat) {
      var s = document.createElement('div');
      s.className = 'chart-stat';
      s.innerHTML = o.chart.stat;
      c.appendChild(s);
    }
    c.appendChild(o.legend);
    var scroll = document.createElement('div');
    scroll.className = 'chart-scroll';
    scroll.appendChild(o.chart.svg);
    c.appendChild(scroll);
    if (o.explain) {
      var d = document.createElement('details');
      d.className = 'explain';
      if (o.explainId) d.id = o.explainId;
      d.innerHTML = '<summary>' + o.explain.q + '</summary><div class="explain-b">' + o.explain.a + '</div>';
      c.appendChild(d);
    }
    return c;
  }

  /* A zoom on the cumulative chart's own axis — not a data filter — so it
     lives on that card. Remembered per browser; it is only a convenience. */
  function rangeKey(plan) { return (plan.storageKey || plan.id) + ':cumRange'; }
  function getRange(plan) {
    try { return localStorage.getItem(rangeKey(plan)) === 'block' ? 'block' : 'todate'; }
    catch (e) { return 'todate'; }
  }
  function rangeControl(plan, current, onChange) {
    var seg = document.createElement('div');
    seg.className = 'seg';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Cumulative chart range');
    [['todate', 'To date'], ['block', 'Whole block']].forEach(function (opt) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = opt[1];
      b.className = opt[0] === current ? 'on' : '';
      b.setAttribute('aria-pressed', opt[0] === current ? 'true' : 'false');
      b.onclick = function () {
        try { localStorage.setItem(rangeKey(plan), opt[0]); } catch (e) {}
        onChange();
      };
      seg.appendChild(b);
    });
    return seg;
  }

  window.renderCharts = function (plan, getLog, now, m) {
    var host = document.getElementById('charts');
    if (!host) return;
    var at = now && !now.over ? now : null;
    var range = getRange(plan);
    hideTip();
    host.innerHTML = '';
    host.appendChild(card({
      title: 'Weekly volume',
      sub: 'Each week: planned on the left, what you ran on the right. The strip underneath is the phase.',
      legend: legendOf([['Planned', GRAY, 'key-bar'], ['Run', BLUE, 'key-bar'], ['Race', RED]]),
      chart: weeklyChart(plan, getLog, at, m)
    }));
    host.appendChild(card({
      title: 'Long run',
      sub: 'The key session of each week — the Saturday long run, 10 miles building to 21, then the race itself.',
      legend: legendOf([['Planned', GRAY, 'key-line'], ['Run', BLUE, 'key-line'], ['Race', RED]]),
      chart: longRunChart(plan, getLog, at, m)
    }));
    if (m) {
      host.appendChild(card({
        title: 'Easy or hard?',
        sub: 'How each week\'s running time split across your heart-rate zones. Easy should reach the dashed line.',
        legend: legendOf([['Easy Z1–2', Z_EASY, 'key-bar'], ['Moderate Z3', Z_MOD, 'key-bar'], ['Hard Z4–5', Z_HARD, 'key-bar']]),
        chart: intensityChart(plan, m, at)
      }));
      if (m.intervals && m.intervals.length) host.appendChild(card({
        title: 'Interval reps',
        sub: 'Every rep of every interval session, by pace. Higher is faster; the band is the plan\'s interval pace.',
        legend: legendOf([['One rep', BLUE]]),
        chart: intervalsChart(plan, m)
      }));
      host.appendChild(card({
        title: 'Training load',
        sub: 'Last 7 days against your 4-week average. Fitness builds inside the shaded band; past 1.5, injuries cluster.',
        legend: legendOf([['Load ratio', BLUE, 'key-line']]),
        chart: loadChart(plan, m, at),
        explain: LOAD_EXPLAIN, explainId: 'load-explain'
      }));
      if (m.efficiency && m.efficiency.length) host.appendChild(card({
        title: 'Aerobic efficiency',
        sub: 'Metres covered per heartbeat on easy runs. Rising means the same effort is buying more speed.',
        legend: legendOf([['Easy run', BLUE], ['Trend', BLUE, 'key-line']]),
        chart: efficiencyChart(plan, m, at)
      }));
    }
    host.appendChild(card({
      title: 'Cumulative miles',
      sub: range === 'block'
        ? 'Running total against the plan across all ' + plan.weeks.length + ' weeks.'
        : 'Running total against the plan, zoomed to the weeks so far.',
      legend: legendOf([['Planned', GRAY, 'key-line'], ['Logged', BLUE, 'key-line']]),
      chart: cumulativeChart(plan, getLog, now, range, m),
      control: rangeControl(plan, range, function () { window.renderCharts(plan, getLog, now, m); })
    }));
    window.centerChartsOnNow();
  };

  /* On a phone the charts scroll sideways. Bring the current week into view
     instead of always opening on week 1. Needs layout, so it is a no-op while
     the dashboard is hidden — plan.js calls it again on returning there. */
  window.centerChartsOnNow = function () {
    document.querySelectorAll('#charts .chart-scroll').forEach(function (box) {
      var svg = box.querySelector('svg[data-now-x]');
      if (!svg || box.scrollWidth <= box.clientWidth) return;
      var x = (+svg.getAttribute('data-now-x') / W) * box.scrollWidth;
      box.scrollLeft = Math.max(0, x - box.clientWidth / 2);
    });
  };
})();

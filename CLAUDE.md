# training_plan

Albeiro's training plans, published with GitHub Pages at
https://albeiros.github.io/training_plan/ — repo https://github.com/AlbeiroS/training_plan
(branch `main`, served from the repo root).

## Athlete

Marathon PR 3:14:42. Eight-time Houston starter, BQ'd for Boston 2027 (second Boston).
Runs five days a week: **Mon** Z1 recovery · **Tue** intervals · **Wed** Z2 easy ·
**Thu** tempo inside an easy run · **Sat** long run. Fri and Sun are rest.
Hard caps, not targets: **55 mi/week peak**, **21 mi longest run**.

## The source framework

The 24-week master plan is the athlete's own design, held in a Google Sheet
(`1hPH1jDB3bQmLIJPyOU-ouSgS0aUDyDnbkLFfLhWlIdU`, tabs `FullTraining_<Level>`) and
visualised in `~/Downloads/marathon-training-hub-v2.html`. Four levels by peak weekly
mileage — Beginner 29, Basic 40, Intermediate 52, Advanced 64 — over four phases:

| Phase | Weeks | Objective |
|---|---|---|
| Base | 1–12 | Aerobic capacity, muscular endurance, connective tissue |
| Stride | 13–16 | Stride efficiency, neuromuscular coordination |
| Cadence | 17–20 | Running economy, race-specific fitness, marathon pace |
| Taper | 21–24 | Shed fatigue, keep fitness |

Race-specific plans are **derived** from this framework, not written from scratch.
Note that the hub HTML's `distributeDailyMiles()` is a placeholder — it splits a week
as 35% long run and divides the rest evenly, so it models weekly *totals* only. The
real daily structure lives in the derived plan JSON here.

## Layout

```
index.html                   the Oct 2026 half plan — self-contained, pre-refactor
road-to-boston-2027.html     thin page, ~50 lines
assets/plan.css              shared styles for every derived plan
assets/plan.js               shared renderer (read-only)
assets/charts.js             inline-SVG charts
assets/sync-config.js        the Sheet's /exec URL + token (read by the sync script)
apps-script/Code.gs          the Sheet-side endpoint, pasted into Apps Script
apps-script/Trigger.gs       Sheet time triggers that press "Run workflow" 3×/day
plans/road-to-boston-2027.js plan data (sets window.PLAN_DATA) — authored
plans/road-to-boston-2027.strava.js  what was run (window.PLAN_ACTUALS) — GENERATED, never edit
scripts/strava-sync.mjs      Strava → snapshot + Sheet; run by the workflow
scripts/strava/build.mjs     pure part: match runs to sessions, compute indicators
scripts/strava/api.mjs       the only file that knows Strava's field names
scripts/strava/score.mjs     the 0–100 block score (code, not Claude)
scripts/coach/coach.mjs      the coach: context → Claude → the read + suggested changes
scripts/coach/decide.mjs     the coach's rules: push / hold / ease / recover, reviews, caps (code)
package.json                 one dependency, @anthropic-ai/sdk, for the coach only
scripts/strava-auth.mjs      one-time OAuth; stores the GitHub secrets
.github/workflows/strava-sync.yml  the sync job: dispatched by the Sheet, cron as backup
```

Script order in the page matters: plan data → strava snapshot → charts → plan.

Adding a race = one data file plus one thin HTML page. `index.html` still holds the
old half-marathon plan inline; fold it into the shared renderer and turn the root into
a hub when convenient.

**Why the plan data is `.js` and not `.json`:** so the page works when opened straight
off disk by double-clicking. `file://` origin rules block `fetch()` but not
`<script src>`, so the data is assigned to `window.PLAN_DATA` by its own script tag.
Load order in the page matters — data file first, then `assets/plan.js`, then
`renderPlan()`. `renderPlan(url)` still accepts a URL and will fetch it when no global
is present, but nothing uses that path today.

## Plan data shape

The file is `window.PLAN_DATA = { ... };` wrapping this object:

```jsonc
{
  "id": "...", "title": "...", "kicker": "...", "subtitle": "...",
  "start": "2026-10-26",        // Monday of week 1
  "storageKey": "rtb2027",      // must be unique per plan or logs collide
  "races":  [ { "name", "short", "date", "week", "goal", "note" } ],  // week = the plan week it falls in; short = chart label (HOU)
  "paces":  [ { "key", "label", "pace", "note" } ],   // key must match a --var in plan.css
  "phases": { "base": { "label", "color", "weeks", "objective", "focus" } },
  "decisions": [ { "id", "date", "week", "day", "change", "answer" } ],  // optional: coach suggestions approved/declined
  "weeks":  [ { "n", "phase", "title", "dates", "total", "note",
                "s": [ { "day", "type", "mi", "det", "feel" } ] } ]
}
```

`type` must be one of `z1 z2 interval tempo long race rest` — each maps to a CSS
variable of the same name. `phase` must be a key of `phases`. Week `total` is authored,
not computed, so it must equal the sum of that week's `mi`.

## Local preview

Double-clicking `road-to-boston-2027.html` works — no server needed. To serve the
folder anyway (closer to how Pages behaves):

```bash
python -m http.server 8777
```

Then http://localhost:8777/road-to-boston-2027.html. `.claude/launch.json` has this
wired as the `training-plan` config.

## Publishing

Commit and push to `main`; Pages redeploys in under a minute. Files are UTF-8 and
contain `·`, `×`, `–`, `→` — keep them that way.

**Bump the `?v=` on every asset link in the plan HTML whenever anything in `assets/`
or `plans/` changes.** Pages serves everything with `Cache-Control: max-age=600`, so
without a new query string a browser will happily pair the new HTML with up to
10-minute-old CSS/JS. That happened once (Oct 19): the athlete saw the new nav as bare
links on top of the old layout. Use one version string for all links on the page,
format `YYYY-MM-DD.N`.

## Page structure

Hash-routed views, no framework: `#dashboard` (default) · `#weeks` · `#paces` ·
`#phases`. `route()` in `plan.js` toggles `.view.on` and a `v-<name>` class on `body`.
The hero only shows on the dashboard (`body:not(.v-dashboard) .hero`). The nav is
sticky. `#weeks` scrolls to and opens the current week.

The dashboard is: hero → status tiles (this week, load, marathon estimate, longest run)
+ alerts → this week as seven day tiles → charts → shoes. Block stats live on
`#phases`. Status colours (`--good/--warn/--bad`) always come with an icon and a word.
"This week" is computed from `start`; before the block begins it shows week 1 as
"up next".

Each session row in `#weeks` shows the paces it asks for under its `det`
(`paceGuide()` in `plan.js`): "easy / rolling / w/u / c/d" → the `z2` pace, "@ tempo" →
`tempo`, "MP" → `mp`, interval reps → `interval`, Z1 → `z1`, read from the plan's
`paces` table, plus the HR cap from the Strava zones in the snapshot. So `det` and
`feel` never need to repeat pace numbers — change the table and every row follows.

## Strava sync (the page is read-only)

The page no longer takes input. **Strava is the source of truth for what was run.**
`.github/workflows/strava-sync.yml` runs `scripts/strava-sync.mjs`. **What starts it:**
time triggers in the Sheet's Apps Script (`apps-script/Trigger.gs`) call the
`workflow_dispatch` API at 9 am, 2 pm and 8 pm Houston time (`inTimezone`, so DST is
handled), with a fine-grained PAT (Actions: read/write on this repo only) in the
script property `GITHUB_DISPATCH_TOKEN`. Like Code.gs, the live copy is pasted in the
Sheet's editor; editing the repo file changes nothing live. The workflow's own cron is
only a backup with **no hour gate**: GitHub starts scheduled runs 8–12 h late in this
account (sometimes over a day; prestamos-app moved its timed jobs to Vercel cron for
the same reason), and a dispatched run starts in seconds. Extra runs are harmless. It:

1. refreshes a Strava access token from the `STRAVA_REFRESH_TOKEN` secret. Strava can
   rotate the refresh token and retire the old one; the workflow writes the new one
   back with `gh secret set`, using the `SECRETS_PAT` secret (a fine-grained PAT with
   *Secrets: read/write* on this repo only — `GITHUB_TOKEN` cannot write secrets).
2. lists runs since 35 days before the plan start (the load ratio needs 28 days of
   history), fetching laps, best efforts and HR streams **once** per activity (≤40 per
   run, Strava allows 100 calls / 15 min). The snapshot file is the cache.
3. matches runs to sessions by what the run *was* (laps, distance, Race flag), not by
   the day — a Tuesday workout run on Wednesday still ticks Tuesday. An easy jog never
   ticks an interval or tempo session; it becomes an "extra". Week totals count every
   run, extras included. A tempo mile is one at tempo pace, or — for a tempo run slower
   than planned — no slower than MP + 10 s and 45+ s/mi under the run's median mile
   (`tempoLaps()`); 3 km of those makes a tempo. An easy run swaps in for a long run
   only if it covered half of it.
4. upserts the Sheet (same POST the page used to make — keys, columns and the
   plain-text column rule below are unchanged). A note typed by hand is kept.
5. writes `plans/<plan>.strava.js` and bumps **only that link's** `?v=` in the page, then
   commits if anything changed. This is the one exception to "one version string for
   all links": the data file has no code coupling, so it versions on its own.

Local runs: `node scripts/strava-sync.mjs --fixture f.json` (offline, normalised
activities) or with the three `STRAVA_*` env vars (`--no-sheet` to leave the Sheet
alone). Never commit a fixture-built snapshot: its activities lack `detail: true`, so
the next live run would refetch them anyway, but the page would show fake data until
then.

One-time setup (the athlete does this, not Claude — it involves their secrets):
create an API app at strava.com/settings/api with callback domain `localhost`, run
`node scripts/strava-auth.mjs` in a terminal, add `SECRETS_PAT`, press Run workflow.

Indicators (all computed in `build.mjs`, the page only draws): weekly run vs planned,
long run vs plan and the 21 mi cap, HR-zone split (80/20), interval reps vs the plan's
interval pace, acute:chronic load (minutes per HR zone × zone number, `loadOf()` — not
Strava's relative effort, which is not rescored when the zones change), easy-run metres per
heartbeat, aerobic decoupling on runs over an hour, marathon estimate (Riegel ×1.06
from the best **race-flagged** effort in 12 weeks — training efforts are excluded on
purpose), shoe mileage. Alerts: caps, long runs >125% of plan, +10% week jumps, load
>1.3/1.5, easy days over Z2 HR, shoes past 400/500 mi.

**HR zones come from Strava** (`/athlete/zones`, every run). When they change, the sync
re-splits every cached run on the new zones (stream only, ≤40 per run, the rest on the
next run). Since Dec 5 2026 they are custom, set by the athlete: Friel zones from a
lactate-threshold HR of ~176 estimated from his races (10K avg 177, half avg 167) —
Z1 <150 · Z2 150–157 · Z3 158–165 · Z4 166–174 · Z5 175+. Strava's defaults (Z2
131–144) sat 10–13 bpm low: his per-mile data puts 9:00/mi at HR ~157, and long runs
at 158–162 held under 3% decoupling, so easy is ~9:00–9:35 fresh. Not lab-confirmed;
replace them after the VO2max test. The coach's `ATHLETE` text states these zones —
update it too if they change.

The repo is public, so everything in the snapshot (paces, HR) is public. The Sheet was
already readable with the token in `sync-config.js`. No GPS or polylines are stored.

## The coach (Claude's read after each run)

At the end of every sync, `coachStep()` in `strava-sync.mjs` asks Claude
(`claude-opus-5-5`, structured JSON output) for a read and writes it to the snapshot
as `coach`; `renderCoach()` draws the card under the status tiles. Two parts:

- **Last run** — a 1–10 score, a headline and 2–3 sentences.
- **The block** — the **0–100 score is computed in `score.mjs`, never by Claude**, over
  the last four weeks: consistency 30 · volume 20 · long run 15 · quality 15 ·
  intensity 10 · load 10 (parts with no data are dropped and the rest renormalised).
  Claude only adds the trend word, a headline and a summary. The card's "How the N is
  built" shows the parts.
- **The verdict** — Push more / Hold / Ease off / Recover. The athlete asked for a plan
  that adapts (Dec 24 2026), so the coach crosses the numbers with how he feels. **Code
  decides, in `decide.mjs`:** it grades the numbers (`strong` / `ok` / `fatigue`), Claude
  only reads the *feel* out of his notes (good / tired / pain / unknown), and the
  `VERDICTS` table gives the answer. Pain is enough on its own; **with no notes the feel
  is unknown and the plan never goes up**. Pushing also needs three weeks at 90%+ of
  plan, easy efficiency and decoupling holding, load ≤1.3, no pain in 14 days, and no
  race within 28 days ahead or 14 behind. `allowed()` then drops any suggestion that is
  harder than the verdict permits, breaks a cap, or is a second push at the same time.
- **Suggested changes** — at most three, only for the current and next two weeks, with
  urgency now / this week / consider.
- **Reviews** — every Sunday (or Saturday once the week is fully run) a short look at
  the week. At the end of a hard block, the week before a down week (`endsBlock()`:
  10, 17 and 21 are left), it is a **block review**: all weeks so far, all remaining weeks, paces
  included, up to five proposals. A review stays on the page until the next one.

Everything is a **suggestion only**: nothing rewrites the plan file automatically. Each
has a `#id`. When the athlete approves or declines one, edit the plan if approved (usual
rules: caps, `total` = sum of `mi`, bump `?v=`) and **record it in the plan's
`decisions`** either way — that hides it from the page and tells the coach not to ask again.

How he feels outranks the numbers — a sore foot beats a perfect load ratio. His feel
comes from the Strava **private note**, the description, Perceived Exertion, and the
Sheet `notes` column, over the last 28 days (`FEEL_DAYS`, `NOTE_DAYS`: one block). Strava
notes are re-read on every sync because they cannot be cached: the snapshot is public.
**Raw notes go only to the API, never into the public snapshot** (`_feel` is stripped
before writing). Claude's own text *is* public, so the prompt forbids quoting notes and
keeps health mentions brief.

**The coach card is in Spanish** (the athlete's request; the rest of the page is English):
Claude's text via the prompt, card labels in `plan.js`, check labels in `decide.mjs`,
score parts in `score.mjs`.

Claude is called only for a new run, a new or edited note, or a review not yet written
(`coachState()`; `coach.seen` holds keyed fingerprints of notes already read). About $0.10
a call, more for a block review. Bump `VERSION` in `coach.mjs` when the prompt or rules
change, to get a fresh read. Tests: `node --test scripts/coach/decide.test.mjs`.
`ANTHROPIC_API_KEY` is a repo secret the athlete created; without it the coach is
skipped and the sync is unchanged. Any API failure, refusal or truncation keeps the
previous read — the coach never fails the sync. Local flags: `--coach-dry` prints the
context and key without calling, `--no-coach` skips it.

## The Sheet

Sheet columns: `plan key week session day type planned_mi actual_mi time pace notes
done updated_at`, one row per session, upserted by `(plan, key)`. Removing a log sets
`done = FALSE` rather than deleting the row. **Columns B and I:K are forced to plain
text** — otherwise Sheets turns a key like `3-1` into 1 March and `1:22:10` into a
time-of-day, silently corrupting the log. Keep that if you touch `Code.gs`.

The deployed script is a **copy** pasted into the Sheet's Apps Script editor —
editing `apps-script/Code.gs` in this repo changes nothing live. A change to it must be
pasted over there and deployed as a **new version** (Deploy → Manage deployments →
edit → New version); the `/exec` URL stays the same. The athlete renamed the Sheet tab
(`SHEET_NAME` differs from the repo copy's `'log'`) — check theirs before pasting over.

The POST deliberately uses `Content-Type: text/plain` so it is a simple request with no
CORS preflight — Apps Script does not answer `OPTIONS`. Don't "fix" that to
`application/json`. The token is visible in source: obscure, not secure. The Sheet's
revision history is the undo.

## Charts

`assets/charts.js`, hand-rolled inline SVG — no charting library, so the page works
off disk and offline. Three charts, each planned-vs-logged on **one** miles axis:
weekly volume (grouped columns), long run (the week's longest planned session — the
Saturday long run, or the race — vs what was logged for that same session; weekday
runs deliberately do not count here), and cumulative. A shaded "NOW"/"NEXT" column
marks the current week. The cumulative logged line stops at today; the long-run logged
line breaks where a week wasn't logged, so a gap reads as a gap.

Each card can carry a one-line summary (`stat`) under its subtitle — chart functions
return `{ svg, stat }`. The long-run summary says plainly when no long run has been
logged, because a blank chart there was mistaken for a bug.

Cumulative has a **To date / Whole block** switch (default To date, remembered in
`localStorage` under `<storageKey>:cumRange`). On the whole-block 0–1,000 axis the
first weeks are a few pixels tall and read as a flat line on zero; To date shows weeks
1 → now+2 (minimum 4) with its own scale. Both lines start from a zero origin so one
logged week still draws a line, not a lone dot.

On phones the charts scroll sideways; `centerChartsOnNow()` scrolls each one so the
current week is in view. It needs layout, so `route()` re-runs it on returning to the
dashboard.

Planned is context and wears `#ADA799`; logged is the subject and wears `#1C6E9E`.
That gray is 2.4:1 against white — under 3:1, which is only acceptable because every
planned value is also in the week list and the tooltips. Don't remove both of those.

Legend swatch classes are `key-bar` / `key-line`, not `bar` / `line`: a bare `.bar`
matches the fixed footer and pins the swatch to the bottom of the screen.

Phase identity is carried by the labelled band under the x-axis, **never by bar hue**.
The seven UI phase colours fail pairwise CVD separation as large fills (stride
`#4B7A52` vs recovery `#7A7669` is ΔE 7.8 even in normal vision) — fine beside a text
label in the UI, wrong in a 25-bar chart. Charts use a single blue `#1C6E9E` with the
races in `#B4283C`; that pair validates at ΔE 16.6 protan / 26.5 normal. If you add a
chart colour, validate it rather than eyeballing it.

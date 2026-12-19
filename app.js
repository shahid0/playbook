import * as core from "./core.js";

// ---------- storage (the only I/O besides fetch) ----------
const KEY = "playbook2";
const fresh = (today) => ({
  v: 1, start: today, queueNext: 0, since: today,
  sessions: [], active: null, days: {}, weights: [], checkins: {},
  gym: { seated_leg_curl: false }, steps: {}, prep: { week: "", done: [] },
  settings: { theme: "auto", sound: true, vibrate: true, music: false, step: 2.5, sitRounds: 8, hrBaseline: null },
});
function load(today) {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh(today);
    const s = JSON.parse(raw);
    const base = fresh(today);
    return { ...base, ...s, settings: { ...base.settings, ...s.settings }, gym: { ...base.gym, ...s.gym } };
  } catch (e) {
    console.error("event=load_failed cause=" + e.message);
    return fresh(today);
  }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { console.error("event=save_failed cause=" + e.message); toast("Couldn't save — storage is full or blocked"); }
}

// ---------- boot ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const todayIso = () => core.iso(new Date());
let P, X, F, EX, S;
let ui = { tab: "today", sheet: null, sheetArg: null, exTab: "setup", search: "" };
let tickTimer = null, audio = null, wake = null, audioCtx = null;

async function boot() {
  try {
    [P, X, F] = await Promise.all(["program", "exercises", "food"].map((n) => fetch(`data/${n}.json`).then((r) => { if (!r.ok) throw new Error(`${n} ${r.status}`); return r.json(); })));
  } catch (e) {
    console.error("event=data_failed cause=" + e.message);
    document.body.innerHTML = `<main class="fatal"><h1>Couldn't load your plan</h1><p>Open the app once with a connection so it can save itself for offline use.</p><button class="btn primary" onclick="location.reload()">Try again</button></main>`;
    return;
  }
  EX = Object.fromEntries(X.exercises.map((e) => [e.id, e]));
  S = load(todayIso());
  applyTheme();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch((e) => console.error("event=sw_failed cause=" + e.message));
  navigator.storage?.persist?.();
  document.addEventListener("click", onClick);
  document.addEventListener("change", onChange);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); if (S.active) keepAwake(); } });
  window.addEventListener("popstate", () => { if (ui.sheet) { ui.sheet = null; render(); } });
  render();
  setInterval(() => { if (!S.active && !ui.sheet) render(); }, 60000);
}

// ---------- derived ----------
const session = (id) => P.week.find((d) => d.id === id);
const usable = (id) => S.gym[id] !== false;
function resolve(id, alt) {
  if (usable(id)) return id;
  if (alt && usable(alt)) return alt;
  const fb = EX[id]?.fallback;
  return fb && usable(fb) ? fb : id;
}
function plan() {
  return core.todayPlan({ queueNext: S.queueNext, sessions: S.sessions, since: S.since, today: todayIso() });
}
const day = (d = todayIso()) => (S.days[d] ||= { habits: {}, stack: {}, meals: {}, alt: {}, extraP: 0, water: 0, walks: 0 });
const stats = () => core.weightStats(S.weights, todayIso());
const currentPhase = () => core.phaseFor(stats().now ?? S.weights.at(-1)?.kg ?? P.goal.now_kg, P.phases);
function hrBaseline() {
  if (S.settings.hrBaseline) return S.settings.hrBaseline;
  const hrs = Object.values(S.checkins).map((c) => c.hr).filter(Boolean);
  return hrs.length >= 5 ? Math.round(hrs.slice(-14).reduce((a, b) => a + b, 0) / Math.min(14, hrs.length)) : null;
}
const currentAlerts = () => core.alerts({ stats: stats(), phase: currentPhase(), checkin: S.checkins[todayIso()], drops: core.liftDrops(S.sessions), hrBaseline: hrBaseline() });
const kgFmt = (n) => (n == null ? "—" : n.toFixed(1));

// ---------- feedback ----------
function buzz(pattern) { if (S.settings.vibrate) navigator.vibrate?.(pattern); }
function beep(freq = 880, ms = 140) {
  if (!S.settings.sound) return;
  try {
    audioCtx ||= new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.25, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + ms / 1000);
    o.start(); o.stop(audioCtx.currentTime + ms / 1000);
  } catch (e) { console.error("event=beep_failed cause=" + e.message); }
}
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2600);
}
async function keepAwake() { try { wake = await navigator.wakeLock?.request("screen"); } catch { /* not allowed right now */ } }
function music(on) {
  if (on && S.settings.music) { audio ||= Object.assign(new Audio("audio/session-loop.m4a"), { loop: true, volume: 0.35 }); audio.play().catch(() => {}); }
  else audio?.pause();
}
function notify(title, body) {
  if (!document.hidden || globalThis.Notification?.permission !== "granted") return;
  navigator.serviceWorker?.ready.then((r) => r.showNotification(title, { body, icon: "icon-192.png", tag: "playbook", vibrate: [200, 100, 200] }));
}

// ---------- render root ----------
function render() {
  const app = $("#app");
  const inSession = !!S.active;
  document.documentElement.dataset.mode = inSession ? "dark" : "";
  if (inSession) { app.innerHTML = renderSession(); afterSession(); }
  else app.innerHTML = { today: renderToday, train: renderTrain, food: renderFood, progress: renderProgress }[ui.tab]() + renderTabs();
  $("#sheet").innerHTML = ui.sheet ? `<div class="scrim" data-act="close"></div><section class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${SHEETS[ui.sheet](ui.sheetArg)}</section>` : "";
  document.body.classList.toggle("has-sheet", !!ui.sheet);
}
function open(sheet, arg) { ui.sheet = sheet; ui.sheetArg = arg; history.pushState({ sheet }, ""); render(); $(".sheet")?.focus(); }
function close() { if (ui.sheet) { ui.sheet = null; history.back(); render(); } }

const renderTabs = () => `<nav class="tabs" aria-label="Sections">${[["today", "Today", "M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"], ["train", "Train", "M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"], ["food", "Food", "M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3c-2 2-3 5-3 8h4V3zM18 11v10"], ["progress", "Progress", "M4 20V10M10 20V4M16 20v-7M22 20H2"]]
  .map(([k, l, d]) => `<button class="tab ${ui.tab === k ? "on" : ""}" data-act="tab" data-k="${k}" ${ui.tab === k ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg><span>${l}</span></button>`).join("")}</nav>`;

// ---------- TODAY ----------
function weekDots(today) {
  const mon = core.mondayOf(today);
  const missed = new Set(plan().missed);
  return [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const d = core.addDays(mon, i);
    const done = S.sessions.some((s) => s.date === d && !s.cardioOnly);
    const state = done ? "done" : d === today ? "today" : missed.has(d) ? "missed" : i === 6 ? "rest" : d < today ? "rest" : "up";
    return `<li class="dot ${state}" title="${core.weekday(d)}"><span>${"MTWTFSS"[i]}</span><i aria-label="${core.weekday(d)}: ${state}">${state === "missed" ? "×" : ""}</i></li>`;
  }).join("");
}
function timeline(kind) {
  const rows = kind === "rest" ? P.rest_day_evening : P.evening;
  const now = new Date(); const hm = now.getHours() * 60 + now.getMinutes();
  const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  let nowPlaced = false;
  return rows.map((r, i) => {
    const start = toMin(r.t), next = rows[i + 1] ? toMin(rows[i + 1].t) : 24 * 60;
    const state = hm >= next ? "past" : hm >= start ? "now" : "next";
    const line = !nowPlaced && state === "now" ? (nowPlaced = true, `<div class="nowline" aria-hidden="true"></div>`) : "";
    return `${line}<li class="tl ${state}"><time>${r.t}</time><b></b><div><strong>${esc(r.label)}</strong>${r.detail ? `<small>${esc(r.detail)}</small>` : ""}</div></li>`;
  }).join("");
}
function renderToday() {
  const t = todayIso(), p = plan(), s = session(p.sessionId), d = day(), al = currentAlerts();
  const ck = S.checkins[t];
  const date = new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }).toUpperCase();
  const cardio = s.cardio ? (s.cardio.type === "bike_sit" ? "Bike SIT 15 min" : `Incline walk ${s.cardio.min} min`) : "";
  let hero;
  if (p.kind === "done") hero = `<h1 class="title">${esc(session(p.doneToday.id).name)} done</h1><p class="sub">Now: dinner, post-meal walk, 15,000 steps, 40 g protein before bed.</p>`;
  else if (p.kind === "rest") hero = `<h1 class="title">Full recovery</h1><p class="sub">${esc(session("rest").focus)}</p>`;
  else hero = `<h1 class="title">${esc(s.name)}${p.kind === "catchup" ? " · catch-up" : ""}</h1><p class="sub">${esc(s.focus)} · ${s.lift_min}–50 min + ${cardio}</p>`;
  const missedCard = p.missed.length && p.kind !== "done" ? `<button class="card row missed" data-act="sheet" data-k="missed"><div><strong>${p.restart ? `${p.missed.length} days missed` : `Missed ${p.missed.map(core.weekday).join(", ")}`}</strong><small>${p.restart ? "Restart the week at Push A?" : `${esc(s.name)} is next — the plan waits for you.`}</small></div><span class="chip">Sort it</span></button>` : "";
  const habits = [...P.habits.map((h, i) => ["habits", i, h]), ...P.daily_stack.slice(0, 3).map((h, i) => ["stack", i, h])];
  const done = habits.filter(([k, i]) => d[k][i]).length;
  const steps = S.steps[t] || 0;
  return `<main class="screen today">
  <header class="top"><span class="caps">${date}</span><button class="icon" data-act="sheet" data-k="settings" aria-label="Settings"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg></button></header>
  ${al.map((a) => `<div class="card alert ${a.level}"><strong>${esc(a.text)}</strong><small>${esc(a.action)}</small></div>`).join("")}
  <section class="hero">${hero}</section>
  <section class="week"><ol class="dots">${weekDots(t)}</ol><div class="streak"><strong>${p.doneThisWeek} of 6</strong><small>${core.weekStreak(S.sessions, t)}-week streak</small></div></section>
  ${missedCard}
  ${S.active ? "" : p.kind === "train" || p.kind === "catchup" ? `<div class="cta"><button class="btn primary big" data-act="start">Start ${esc(s.name)}</button><button class="btn ghost" data-act="start" data-express="1">Only 25 minutes? Express</button></div>` : p.kind === "rest" ? `<div class="cta"><button class="btn ghost" data-act="cardio-only">Log extra cardio</button></div>` : ""}
  <button class="card checkin" data-act="sheet" data-k="checkin"><span class="caps">Morning check-in</span>${ck ? `<span class="nums"><b>${ck.kg ? ck.kg.toFixed(1) + " kg" : "—"}</b><b>${ck.sleep ?? "—"} h sleep</b><b>${ck.hr ?? "—"} bpm</b></span>` : `<span>Weight · sleep · waking heart rate</span>`}</button>
  <section class="card"><h2 class="h2">Tonight</h2><ol class="timeline">${timeline(p.kind === "rest" ? "rest" : "train")}</ol></section>
  <section class="card"><div class="h2row"><h2 class="h2">Daily</h2><span class="muted">${done} of ${habits.length}</span></div>
    <div class="steps"><label for="steps">Steps</label><input id="steps" inputmode="numeric" type="number" min="0" step="500" value="${steps || ""}" placeholder="0" data-ch="steps"><span class="muted">/ 15,000</span><div class="meter"><i style="width:${Math.min(100, (steps / 15000) * 100)}%"></i></div></div>
    <ul class="checks">${habits.map(([k, i, h]) => `<li><button class="check ${d[k][i] ? "on" : ""}" data-act="habit" data-k="${k}" data-i="${i}" aria-pressed="${!!d[k][i]}"><i></i>${esc(h)}</button></li>`).join("")}</ul></section>
</main>`;
}

// ---------- TRAIN ----------
function renderTrain() {
  const q = ui.search.trim().toLowerCase();
  const lib = X.exercises.filter((e) => !q || e.name.toLowerCase().includes(q) || e.muscles.join(" ").toLowerCase().includes(q));
  const next = core.ROTATION[S.queueNext];
  return `<main class="screen">
  <header class="top"><h1 class="title sm">Train</h1><button class="btn chip" data-act="sheet" data-k="gym">My gym</button></header>
  <section class="weeklist">${P.week.map((w) => `<button class="card wk ${w.id === next ? "next" : ""}" data-act="sheet" data-k="day" data-id="${w.id}"><span class="caps">${w.day}</span><strong>${esc(w.name)}</strong><small>${w.ex.length ? `${w.ex.length} exercises · ${w.cardio.type === "bike_sit" ? "Bike SIT 15 min" : "Treadmill 30 min"}` : esc(w.focus)}</small>${w.id === next ? `<em>Next</em>` : ""}</button>`).join("")}</section>
  <h2 class="h2">How to</h2>
  <div class="techs">${Object.entries(P.techniques).map(([k, v]) => `<details class="card"><summary><strong>${{ myo: "Myo-reps", drop: "Drop set", partials: "Lengthened partials", rir: "RIR — how hard" }[k]}</strong></summary><p>${esc(v)}</p></details>`).join("")}</div>
  <h2 class="h2">All ${X.exercises.length} exercises</h2>
  <input class="search" type="search" placeholder="Search exercise or muscle" value="${esc(ui.search)}" data-ch="search" aria-label="Search exercises">
  <ul class="lib">${lib.map((e) => `<li><button class="libitem" data-act="sheet" data-k="ex" data-id="${e.id}"><img src="ex/${e.id}-still.webp" alt="" loading="lazy" width="64" height="64"><span><strong>${esc(e.name)}</strong><small>${esc(e.muscles.join(", "))}${usable(e.id) ? "" : " · not at your gym"}</small></span></button></li>`).join("")}</ul>
</main>`;
}

// ---------- FOOD ----------
function foodTotals(d) {
  let p = d.extraP, k = 0;
  F.day_template.forEach((m, i) => { if (d.meals[i]) { p += m.p; k += m.kcal; } });
  return { p, k };
}
function renderFood() {
  const t = todayIso(), d = day(), tot = foodTotals(d), wk = core.mondayOf(t);
  if (S.prep.week !== wk) S.prep = { week: wk, done: [] };
  return `<main class="screen food">
  <span class="caps">Food · ${core.weekday(t)}</span>
  <section class="hero"><div class="numrow"><span class="num">${tot.p}</span><span class="sub">/ 195–210 g protein</span></div>
  <div class="meter big"><i style="width:${Math.min(100, (tot.p / 200) * 100)}%"></i></div><p class="muted">${tot.k.toLocaleString()} / 2,000–2,150 kcal</p>
  <div class="quick">${[10, 25, 40].map((n) => `<button class="btn chip" data-act="addp" data-n="${n}">+${n} g</button>`).join("")}<button class="btn chip" data-act="addp" data-n="${-d.extraP}">Reset extra</button></div></section>
  <p class="note">${esc(F.targets.note)}</p>
  <ul class="meals">${F.day_template.map((m, i) => { const alt = d.alt[i]; return `<li class="card meal ${d.meals[i] ? "done" : ""}">
    <time>${m.time}</time><div><strong>${esc(m.slot)}${m.carbs === "high" ? ' <em class="tag">carbs here</em>' : ""}</strong><span>${esc(alt ? m.alt : m.pick)}</span><small>${m.p} g protein · ${m.kcal} kcal · <button class="link" data-act="altmeal" data-i="${i}">${alt ? "Use main option" : "Other option"}</button></small></div>
    <button class="tick ${d.meals[i] ? "on" : ""}" data-act="meal" data-i="${i}" aria-label="${esc(m.slot)} eaten" aria-pressed="${!!d.meals[i]}"></button></li>`; }).join("")}</ul>
  <section class="card"><div class="h2row"><h2 class="h2">Water + electrolytes</h2><span class="muted">${d.water} / 12 glasses</span></div><div class="quick"><button class="btn chip" data-act="water" data-n="1">+1 glass</button><button class="btn chip" data-act="water" data-n="-1">−1</button></div></section>
  <section class="card"><div class="h2row"><h2 class="h2">Batch prep · ${esc(F.batch_prep.when)}</h2><span class="muted">${S.prep.done.length} of ${F.batch_prep.steps.length}</span></div>
    <ul class="checks">${F.batch_prep.steps.map((st, i) => `<li><button class="check ${S.prep.done.includes(i) ? "on" : ""}" data-act="prep" data-i="${i}" aria-pressed="${S.prep.done.includes(i)}"><i></i>${esc(st)}</button></li>`).join("")}</ul><p class="muted">${esc(F.batch_prep.boxes)}</p></section>
  <h2 class="h2">Recipes</h2>
  <div class="recipes">${F.new_recipes.map((r, i) => `<button class="card recipe" data-act="sheet" data-k="recipe" data-id="n${i}">${r.n.includes("fried rice") ? '<img src="img/chicken-fried-rice.webp" alt="" loading="lazy">' : r.n.includes("pulao") ? '<img src="img/yakhni-pulao.webp" alt="" loading="lazy">' : ""}<strong>${esc(r.n)}</strong><small>${esc(r.t)} · ${r.p} g protein</small></button>`).join("")}</div>
  <details class="card"><summary><strong>Basics: boil, batch, season (${F.basics.length})</strong></summary><ul class="plain">${F.basics.map((r, i) => `<li><button class="link" data-act="sheet" data-k="recipe" data-id="b${i}">${esc(r.n)}</button> <small class="muted">${esc(r.t)} · ${esc(r.k)}</small></li>`).join("")}</ul></details>
  <details class="card"><summary><strong>Eating out</strong></summary><ul class="plain">${F.eat_out.map((e) => `<li><strong>${esc(e.place)}</strong> — ${esc(e.do)} <small class="muted">~${e.kcal} kcal</small></li>`).join("")}</ul></details>
  <details class="card"><summary><strong>Drinks</strong></summary><ul class="plain">${F.drinks.map((x) => `<li><span class="pill ${x.s}">${{ ok: "Yes", care: "Careful", no: "No" }[x.s]}</span> <strong>${esc(x.n)}</strong> — ${esc(x.d)} <small class="muted">${esc(x.k)}</small></li>`).join("")}</ul></details>
  <details class="card"><summary><strong>Portions by hand</strong></summary><ul class="plain">${F.portions.map((x) => `<li><strong>${esc(x.what)}</strong> · ${esc(x.hand)} — ${esc(x.how)}</li>`).join("")}</ul></details>
</main>`;
}

// ---------- PROGRESS ----------
function chart() {
  const w = [...S.weights].sort((a, b) => a.date.localeCompare(b.date));
  if (w.length < 2) return `<p class="muted">The chart starts after your second weigh-in.</p>`;
  const t = todayIso(), st = stats(), first = w[0].date;
  const target = 85, eta = core.projection(st.now ?? w.at(-1).kg, target, P.phases, t);
  // left 62%: your weigh-ins; right 38%: the plan's projection from today to the target
  const past = Math.max(core.daysBetween(first, t), 7), ahead = Math.max(core.daysBetween(t, eta), 1);
  const max = Math.max(...w.map((x) => x.kg)) + 1, min = target - 2;
  const X_ = (d) => { const n = core.daysBetween(t, d); return n <= 0 ? 8 + (1 + n / past) * 190 : 198 + (n / ahead) * 114; };
  const Y_ = (kg) => 8 + ((max - kg) / (max - min)) * 144;
  const avgPts = w.map((x) => [X_(x.date), Y_(core.avg7(w, x.date))]);
  const last = avgPts.at(-1);
  return `<svg class="chart" viewBox="0 0 320 178" role="img" aria-label="Weight trend toward ${target} kg by ${eta}">
    ${[100, 94, 85].filter((k) => k < max).map((k) => `<line x1="8" x2="312" y1="${Y_(k)}" y2="${Y_(k)}" class="grid"/><text x="10" y="${Y_(k) - 3}">${k}</text>`).join("")}
    <line x1="198" x2="198" y1="8" y2="152" class="grid"/><text x="8" y="172">${first.slice(5)}</text><text x="198" y="172" text-anchor="middle">today</text><text x="312" y="172" text-anchor="end">${eta.slice(0, 7)}</text>
    ${w.map((x) => `<circle cx="${X_(x.date)}" cy="${Y_(x.kg)}" r="2.2" class="pt"/>`).join("")}
    <polyline points="${avgPts.map((p) => p.join(",")).join(" ")}" class="avg"/>
    <line x1="${last[0]}" y1="${last[1]}" x2="${X_(eta)}" y2="${Y_(target)}" class="proj"/>
    <circle cx="${X_(eta)}" cy="${Y_(target)}" r="5" class="target"/>
  </svg><p class="muted">Dashed line: the plan's pace to ${target} kg → ${new Date(core.parse(eta)).toLocaleDateString(undefined, { month: "short", year: "numeric" })}.</p>`;
}
function bests() {
  const best = {};
  for (const s of S.sessions) for (const e of s.ex || []) for (const x of e.sets) if (x.done && x.kg) {
    const v = core.e1rm(x.kg, x.reps);
    if (!best[e.use] || v > best[e.use].v) best[e.use] = { v, kg: x.kg, reps: x.reps, date: s.date };
  }
  const rows = Object.entries(best).sort((a, b) => b[1].v - a[1].v).slice(0, 8);
  return rows.length ? `<ul class="plain">${rows.map(([id, b]) => `<li><strong>${esc(EX[id]?.name || id)}</strong> ${b.kg} kg × ${b.reps} <small class="muted">${b.date}</small></li>`).join("")}</ul>` : `<p class="muted">Your best sets show up here after your first session.</p>`;
}
function renderProgress() {
  const st = stats(), ph = currentPhase(), t = todayIso(), al = currentAlerts();
  const now = st.now ?? st.latest?.kg ?? null;
  return `<main class="screen progress">
  <span class="caps">7-day average</span>
  <section class="hero"><div class="numrow"><span class="num hero">${kgFmt(now)}</span><span class="sub">kg</span></div>
  <p class="sub">${st.rate == null ? "Weigh in daily — the weekly rate needs 2 weeks of data." : `${st.rate >= 0 ? "−" : "+"}${Math.abs(st.rate).toFixed(2)} kg this week · plan ${ph.pace_kg_week.join("–")} kg/week`}</p></section>
  <button class="btn primary big" data-act="sheet" data-k="weigh">Log weigh-in</button>
  ${al.map((a) => `<div class="card alert ${a.level}"><strong>${esc(a.text)}</strong><small>${esc(a.action)}</small></div>`).join("")}
  <section class="card">${chart()}</section>
  <section class="phases" aria-label="Phases">${P.phases.map((p) => `<div class="ph ${p.id === ph.id ? "on" : ""}"><strong>${p.name}</strong><small>${p.range_kg.join("→")} kg · ${p.pace_kg_week.join("–")}/wk</small></div>`).join("")}</section>
  <div class="tiles"><div class="card tile"><small>Sessions</small><strong>${S.sessions.filter((s) => !s.cardioOnly).length}</strong><small>${core.weekStreak(S.sessions, t)}-week streak</small></div>
  <div class="card tile"><small>Goal</small><strong>${P.goal.target_kg.join("–")} kg</strong><small>85 kg ${esc(P.goal.eta["85"])}</small></div></div>
  <section class="card"><h2 class="h2">Best sets</h2>${bests()}</section>
  <section class="card"><h2 class="h2">Weigh-ins</h2>${S.weights.length ? `<ul class="plain">${[...S.weights].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14).map((w) => `<li>${w.date} · <strong>${w.kg.toFixed(1)} kg</strong> <button class="link" data-act="delweight" data-d="${w.date}">Remove</button></li>`).join("")}</ul>` : `<p class="muted">No weigh-ins yet.</p>`}</section>
</main>`;
}

// ---------- SESSION PLAYER ----------
function startSession(express, id) {
  const base = session(id || plan().sessionId);
  const s = express ? core.expressOf(base) : base;
  S.active = {
    date: todayIso(), id: base.id, name: s.name, express: !!express, startedAt: Date.now(), i: 0, stage: "lift", rest: null, cardio: s.cardio ? { ...s.cardio, startedAt: null, done: false, alt: false } : null,
    ex: s.ex.map((e) => {
      const use = resolve(e.id, e.alt);
      const last = core.lastSetsFor(S.sessions, use);
      const sug = core.suggestion(last, e.reps, S.settings.step);
      const n = typeof e.sets === "number" ? e.sets : 1;
      return { id: e.id, use, target: e, last, sug, sets: Array.from({ length: n }, (_, k) => ({ kg: sug?.kg ?? last?.sets[k]?.kg ?? "", reps: "", rir: e.tech?.includes("0 RIR") ? 0 : 1, done: false })) };
    }),
  };
  save(); keepAwake(); music(true); render();
}
function exHeader(a, e) {
  const def = EX[e.use];
  return `<div class="exhero"><img src="ex/${e.use}.webp" alt="${esc(def.name)} form loop" width="520" height="400">${def.gym ? `<span class="gymnote">${esc(def.gym)}</span>` : ""}</div>
  <div class="extitle"><div><h1 class="h1">${esc(def.name)}</h1><p class="cue">${esc(def.cue)}</p></div><div class="acts"><button class="btn chip" data-act="sheet" data-k="ex" data-id="${e.use}">Form</button><button class="btn chip" data-act="sheet" data-k="swap" data-i="${a.i}">Swap</button></div></div>
  ${e.use !== e.id ? `<p class="swapnote">Plan: ${esc(EX[e.id].name)} → yours: ${esc(def.name)}</p>` : ""}`;
}
function renderSession() {
  const a = S.active;
  const head = `<header class="stop"><button class="icon" data-act="endask" aria-label="End session"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button><strong>${esc(a.name)}</strong><span>${a.stage === "lift" ? `${a.i + 1} / ${a.ex.length}` : a.stage === "cardio" ? "Cardio" : "Done"}</span></header>
  <div class="segs">${a.ex.map((e, k) => `<i class="${e.sets.every((s) => s.done) ? "on" : k === a.i ? "cur" : ""}"></i>`).join("")}${a.cardio ? `<i class="${a.cardio.done ? "on" : a.stage === "cardio" ? "cur" : ""}"></i>` : ""}</div>`;
  if (a.stage === "cardio") return `<main class="screen session">${head}${renderCardio(a)}</main>`;
  if (a.stage === "done") return `<main class="screen session">${head}${renderSummary(a)}</main>`;
  const e = a.ex[a.i], tg = e.target;
  const tech = tg.tech ? `<p class="tech">${esc(tg.tech)}${/myo/i.test(tg.reps + tg.tech) ? ` · <button class="link" data-act="sheet" data-k="tech" data-id="myo">How</button>` : /drop/i.test(tg.reps + tg.tech) ? ` · <button class="link" data-act="sheet" data-k="tech" data-id="drop">How</button>` : /partial/i.test(tg.tech) ? ` · <button class="link" data-act="sheet" data-k="tech" data-id="partials">How</button>` : ""}</p>` : "";
  const warm = a.i === 0 && Number(e.sets[0].kg) > 0 ? `<p class="warm">Warm-up: ${core.warmups(Number(e.sets[0].kg), S.settings.step).map((w) => `${w.kg} kg × ${w.reps}`).join(" → ")}</p>` : "";
  const rows = e.sets.map((s, k) => `<li class="set ${s.done ? "done" : k === e.sets.findIndex((x) => !x.done) ? "cur" : ""}">
    <span class="n">${k + 1}</span>
    <label><span class="vh">Set ${k + 1} kg</span><input type="number" inputmode="decimal" step="0.5" min="0" value="${s.kg}" data-ch="set" data-k="${k}" data-f="kg" placeholder="kg"></label>
    <label><span class="vh">Set ${k + 1} reps</span><input type="number" inputmode="numeric" min="0" value="${s.reps}" data-ch="set" data-k="${k}" data-f="reps" placeholder="reps"></label>
    <label><span class="vh">Set ${k + 1} reps in reserve</span><select data-ch="set" data-k="${k}" data-f="rir">${[0, 1, 2, 3].map((r) => `<option ${Number(s.rir) === r ? "selected" : ""}>${r}</option>`).join("")}</select></label>
    <button class="tick ${s.done ? "on" : ""}" data-act="setdone" data-k="${k}" aria-label="Set ${k + 1} done" aria-pressed="${s.done}"></button></li>`).join("");
  return `<main class="screen session">${head}${exHeader(a, e)}
  <p class="target"><strong>${typeof tg.sets === "number" ? tg.sets + " × " : ""}${esc(tg.reps)}</strong> · rest ${tg.rest ? tg.rest + " s" : "none"}</p>${tech}
  ${e.last ? `<p class="last">Last time: ${e.last.sets.map((s) => `${s.kg} × ${s.reps}`).join(", ")}</p>` : ""}
  ${e.sug ? `<p class="hint">${esc(e.sug.reason)}</p>` : ""}${warm}
  <ol class="sets"><li class="sethead"><span>#</span><span>kg</span><span>reps</span><span>RIR</span><span></span></li>${rows}</ol>
  <div class="setacts"><button class="btn chip" data-act="addset">+ Set</button><button class="btn chip" data-act="exnav" data-d="-1" ${a.i === 0 ? "disabled" : ""}>Previous</button><button class="btn chip" data-act="exnav" data-d="1">${a.i === a.ex.length - 1 ? (a.cardio ? "To cardio" : "Finish") : "Next exercise"}</button></div>
  <div id="restbar" class="restbar ${a.rest ? "on" : ""}" aria-live="polite"></div>
</main>`;
}
function restHtml(a) {
  const left = Math.max(0, Math.ceil((a.rest.until - Date.now()) / 1000));
  const frac = left / a.rest.total;
  const C = 2 * Math.PI * 26;
  return `<span class="ringwrap"><svg viewBox="0 0 64 64" class="ring" aria-hidden="true"><circle cx="32" cy="32" r="26" class="trk"/><circle cx="32" cy="32" r="26" class="arc" style="stroke-dasharray:${C};stroke-dashoffset:${C * (1 - frac)}"/></svg>
  <strong class="rt">${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</strong></span>
  <button class="btn chip" data-act="rest" data-n="-30">−30s</button><button class="btn chip" data-act="rest" data-n="30">+30s</button><button class="btn light" data-act="rest" data-n="skip">Skip</button>`;
}
function afterSession() {
  clearInterval(tickTimer);
  const a = S.active;
  if (!a) return;
  const tick = () => {
    const bar = $("#restbar"); const t = $("#cardiotime");
    if (a.rest && bar) {
      const left = Math.ceil((a.rest.until - Date.now()) / 1000);
      if (left <= 0) { a.rest = null; save(); bar.classList.remove("on"); bar.innerHTML = ""; beep(1200, 300); setTimeout(() => beep(1200, 300), 380); buzz([200, 100, 200]); notify("Rest over", "Next set"); if (audio) audio.volume = 0.35; return; }
      if (left <= 3 && left !== tick.last) { beep(660); buzz(60); }
      if (left === 10 && audio) audio.volume = 0.18;
      tick.last = left; bar.innerHTML = restHtml(a);
    }
    if (t && a.cardio?.startedAt) t.innerHTML = cardioClock(a);
  };
  if (a.rest || a.cardio?.startedAt) { tick(); tickTimer = setInterval(tick, 250); }
}

// cardio: treadmill countdown or Bike SIT intervals from the plan
function cardioPlan(a) {
  if (a.cardio.type === "bike_sit") { const b = P.bike_sit; return core.sitTimeline(S.settings.sitRounds, b.work_s, b.rest_s[0] + 5, b.warmup_min, b.cooldown_min); }
  const min = a.cardio.alt ? 25 : a.cardio.min;
  return [{ label: a.cardio.alt ? "StairMaster · level 5–7" : `Incline ${Array.isArray(a.cardio.incline) ? a.cardio.incline.join("–") : a.cardio.incline}% · ${a.cardio.mph} mph (${P.treadmill.speed_kmh} km/h) · hands OFF`, s: min * 60, kind: "easy" }];
}
function cardioClock(a) {
  const tl = cardioPlan(a); let el = (Date.now() - a.cardio.startedAt) / 1000;
  const total = tl.reduce((x, p) => x + p.s, 0);
  if (el >= total) { if (!a.cardio.done) { a.cardio.done = true; save(); beep(1200, 400); buzz([300, 100, 300]); notify("Cardio done", "Session complete"); setTimeout(render, 50); } return `<strong class="big">Done</strong>`; }
  let i = 0; while (el >= tl[i].s) { el -= tl[i].s; i++; }
  const left = Math.ceil(tl[i].s - el);
  if (left !== cardioClock.last) { if (left <= 3) { beep(tl[i + 1]?.kind === "work" ? 1000 : 660); buzz(80); } cardioClock.last = left; }
  return `<span class="phase ${tl[i].kind}">${esc(tl[i].label)}</span><strong class="big">${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</strong><small>${Math.round((total - (Date.now() - a.cardio.startedAt) / 1000) / 60)} min left in total</small>`;
}
function renderCardio(a) {
  const c = a.cardio, isSit = c.type === "bike_sit", id = isSit ? "bike_sit" : c.alt ? "stairmaster" : "incline_walk";
  const def = EX[id];
  return `<div class="exhero"><img src="ex/${id}.webp" alt="${esc(def.name)}" width="520" height="400"></div>
  <h1 class="h1">${esc(def.name)}</h1><p class="cue">${esc(isSit ? P.bike_sit.rule : P.treadmill.rule)}</p>
  ${isSit ? `<label class="rounds">Rounds <select data-ch="rounds">${[8, 9, 10].map((n) => `<option ${S.settings.sitRounds === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>` : c.type === "treadmill" && P.week.find((w) => w.id === a.id)?.cardio?.alt ? `<button class="btn chip" data-act="cardioalt">${c.alt ? "Use treadmill" : "Use StairMaster 25 min"}</button>` : ""}
  <div id="cardiotime" class="cardioclock">${c.startedAt ? cardioClock(a) : `<span class="phase">${isSit ? `3 min warm-up → ${S.settings.sitRounds} × 20 s all-out / 65 s easy → 2 min cool-down` : esc(cardioPlan(a)[0].label)}</span>`}</div>
  <div class="cta">${c.startedAt ? `<button class="btn ghost" data-act="cardiodone">${c.done ? "Finish session" : "End cardio early"}</button>` : `<button class="btn primary big" data-act="cardiostart">Start ${isSit ? "Bike SIT" : "timer"}</button><button class="btn ghost" data-act="cardiodone">Skip cardio</button>`}</div>`;
}
function renderSummary(a) {
  const sets = a.ex.flatMap((e) => e.sets.filter((s) => s.done));
  const vol = sets.reduce((x, s) => x + Number(s.kg || 0) * Number(s.reps || 0), 0);
  const min = Math.round((Date.now() - a.startedAt) / 60000);
  return `<section class="summary"><h1 class="title">Session done</h1><div class="tiles"><div class="card tile"><small>Sets</small><strong>${sets.length}</strong></div><div class="card tile"><small>Volume</small><strong>${Math.round(vol).toLocaleString()} kg</strong></div><div class="card tile"><small>Time</small><strong>${min} min</strong></div></div>
  <p class="sub">Next: home, post-lift carbs + protein, 10-min walk after dinner, 15,000 steps, 40 g protein before bed.</p>
  <button class="btn primary big" data-act="save">Save session</button></section>`;
}
function finishSession() {
  const a = S.active;
  S.sessions.push({ date: a.date, id: a.id, express: a.express, ex: a.ex.map((e) => ({ id: e.id, use: e.use, sets: e.sets.filter((s) => s.done).map((s) => ({ kg: Number(s.kg) || 0, reps: Number(s.reps) || 0, rir: Number(s.rir), done: true })) })), cardio: a.cardio ? { type: a.cardio.alt ? "stairmaster" : a.cardio.type, done: a.cardio.done } : null, min: Math.round((Date.now() - a.startedAt) / 60000) });
  if (a.id === core.ROTATION[S.queueNext]) S.queueNext = core.advance(S.queueNext);
  S.since = core.addDays(a.date, 1);
  const d = day(a.date); d.habits[3] = true;
  S.active = null; save(); music(false); wake?.release?.(); clearInterval(tickTimer);
  buzz([100, 60, 100, 60, 300]); toast("Saved. Queue moved to " + session(core.ROTATION[S.queueNext]).name); render();
}

// ---------- SHEETS ----------
const SHEETS = {
  missed() {
    const p = plan(), s = session(p.sessionId);
    return `<h1 class="h1">Missed a day?</h1><p class="sub">The plan is a queue. Nothing is lost.</p>
    <p class="card">${p.missed.map((d) => `<strong>${core.weekday(d)} ${d.slice(5)}</strong>`).join(" · ")} — no session logged. <br><b>${esc(s.name)}</b> is next.</p>
    <div class="opts">
      <button class="btn primary big" data-act="missed" data-k="keep">Do ${esc(s.name)} today (recommended)</button>
      <button class="btn ghost" data-act="missed" data-k="skip">Skip ${esc(s.name)} — go to ${esc(session(core.ROTATION[core.advance(S.queueNext)]).name)}</button>
      <button class="btn ghost" data-act="missed" data-k="express">Short on time: Express today · 25 min</button>
      ${p.missed.length >= 3 ? `<button class="btn ghost" data-act="missed" data-k="restart">Been away 3+ days: restart at Push A</button>` : ""}
    </div><p class="muted">${esc(P.missed.rule)}</p>`;
  },
  checkin() {
    const c = S.checkins[todayIso()] || {};
    return `<h1 class="h1">Morning check-in</h1><p class="sub">After the toilet, before food. Waking HR: count 30 s, ×2, still in bed.</p>
    <form class="form" data-form="checkin"><label>Weight (kg)<input name="kg" type="number" inputmode="decimal" step="0.1" min="40" max="250" value="${c.kg ?? S.weights.at(-1)?.kg ?? ""}"></label>
    <label>Sleep (hours)<input name="sleep" type="number" inputmode="decimal" step="0.25" min="0" max="14" value="${c.sleep ?? ""}"></label>
    <label>Waking heart rate (bpm)<input name="hr" type="number" inputmode="numeric" min="30" max="140" value="${c.hr ?? ""}"></label>
    <button class="btn primary big" data-act="submit" data-form="checkin">Save</button></form>`;
  },
  weigh() {
    return `<h1 class="h1">Weigh-in</h1><form class="form" data-form="weigh"><label>Date<input name="date" type="date" value="${todayIso()}" max="${todayIso()}"></label><label>Weight (kg)<input name="kg" type="number" inputmode="decimal" step="0.1" min="40" max="250" value="${S.weights.at(-1)?.kg ?? P.goal.now_kg}" required></label><button class="btn primary big" data-act="submit" data-form="weigh">Save</button></form>`;
  },
  ex(id) {
    const e = EX[id];
    const hist = S.sessions.filter((s) => s.ex?.some((x) => x.use === id)).slice(-5).reverse().map((s) => { const x = s.ex.find((y) => y.use === id); return `<li>${s.date} · ${x.sets.map((z) => `${z.kg}×${z.reps}`).join(", ")}</li>`; }).join("");
    const tabs = { setup: e.setup, doit: e.steps, mistakes: e.mistakes };
    return `<div class="exhero"><img src="ex/${id}.webp" alt="${esc(e.name)} form loop" width="520" height="400"></div>
    <h1 class="h1">${esc(e.name)}</h1><p class="muted">${esc(e.muscles.join(" · "))}${e.equipment ? " · " + esc(e.equipment) : ""}</p>
    ${e.gym ? `<p class="gymnote block">${esc(e.gym)}</p>` : ""}
    <div class="seg" role="tablist">${[["setup", "Setup"], ["doit", "Do it"], ["mistakes", "Mistakes"]].map(([k, l]) => `<button role="tab" aria-selected="${ui.exTab === k}" class="${ui.exTab === k ? "on" : ""}" data-act="extab" data-k="${k}" data-id="${id}">${l}</button>`).join("")}</div>
    <ol class="steps">${tabs[ui.exTab].map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    <p class="cuecard">${esc(e.cue)}</p><p class="muted">${esc(X.tempo_default)}</p>
    <h2 class="h2">No machine free?</h2><ul class="plain">${e.swaps.map((s) => `<li><strong>${esc(s.name)}</strong>${s.note ? ` — ${esc(s.note)}` : ""}</li>`).join("")}</ul>
    ${hist ? `<h2 class="h2">Your last sessions</h2><ul class="plain">${hist}</ul>` : ""}`;
  },
  swap(i) {
    const a = S.active, e = a.ex[i], cur = EX[e.use];
    const alts = [...new Set([e.target.alt, EX[e.id].fallback, EX[e.use].fallback, e.id].filter((x) => x && x !== e.use && EX[x]))];
    const sameGroup = X.exercises.filter((x) => x.group === cur.group && x.id !== e.use && !alts.includes(x.id) && x.muscles[0] === cur.muscles[0]).map((x) => x.id);
    return `<h1 class="h1">Swap ${esc(cur.name)}</h1><p class="sub">Machine taken or missing? Pick what you can use.</p>
    <ul class="lib">${[...alts, ...sameGroup].map((id) => `<li><button class="libitem" data-act="doswap" data-i="${i}" data-id="${id}"><img src="ex/${id}-still.webp" alt="" width="64" height="64"><span><strong>${esc(EX[id].name)}</strong><small>${id === e.id ? "Plan's choice" : esc(EX[id].muscles.join(", "))}</small></span></button></li>`).join("")}</ul>
    ${cur.equipment ? `<button class="btn ghost" data-act="gymoff" data-id="${e.use}" data-i="${i}">My gym doesn't have: ${esc(cur.equipment)}</button>` : ""}
    <h2 class="h2">Other options</h2><ul class="plain">${cur.swaps.map((s) => `<li><strong>${esc(s.name)}</strong>${s.note ? ` — ${esc(s.note)}` : ""}</li>`).join("")}</ul>`;
  },
  gym() {
    const items = X.exercises.filter((e) => e.equipment);
    return `<h1 class="h1">My gym</h1><p class="sub">Turn off what your gym doesn't have. Sessions swap it automatically and show you the plan's exercise next to yours.</p>
    <ul class="checks">${items.map((e) => `<li><button class="check ${usable(e.id) ? "on" : ""}" data-act="gymtoggle" data-id="${e.id}" aria-pressed="${usable(e.id)}"><i></i>${esc(e.equipment)}<small class="muted"> · ${usable(e.id) ? "have it" : `→ ${esc(EX[e.fallback]?.name || "swap")}`}</small></button></li>`).join("")}</ul>
    <label class="field">Weight jump per step (kg)<select data-ch="step">${[1, 2, 2.5, 5].map((n) => `<option ${S.settings.step === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>`;
  },
  day(id) {
    const s = session(id);
    return `<span class="caps">${s.day}</span><h1 class="h1">${esc(s.name)}</h1><p class="sub">${esc(s.focus)}</p>
    ${s.ex.length ? `<ol class="dayex">${s.ex.map((e) => { const u = resolve(e.id, e.alt); return `<li><img src="ex/${u}-still.webp" alt="" width="56" height="56"><span><strong>${esc(EX[u].name)}</strong>${u !== e.id ? `<small>plan: ${esc(EX[e.id].name)}</small>` : ""}<small>${typeof e.sets === "number" ? e.sets + " × " : ""}${esc(e.reps)}${e.rest ? ` · ${e.rest} s rest` : ""}${e.tech ? ` · ${esc(e.tech)}` : ""}</small></span></li>`; }).join("")}</ol>
    <p class="muted">Then: ${s.cardio.type === "bike_sit" ? "Bike SIT 15 min (8–10 × 20 s all-out / 60–70 s easy)" : `incline treadmill ${s.cardio.min} min · ${Array.isArray(s.cardio.incline) ? s.cardio.incline.join("–") : s.cardio.incline}% · ${s.cardio.mph} mph · hands off`}${s.cardio.alt ? ` (or ${s.cardio.alt})` : ""}</p>
    ${S.active ? "" : `<button class="btn primary big" data-act="startid" data-id="${id}">Do this session now</button>`}` : ""}`;
  },
  recipe(key) {
    const r = key[0] === "n" ? F.new_recipes[Number(key.slice(1))] : F.basics[Number(key.slice(1))];
    return `<h1 class="h1">${esc(r.n)}</h1><p class="muted">${esc(r.t)} · ${r.kcal ? `${r.kcal} kcal · ${r.p} g protein` : esc(r.k)}</p>
    <h2 class="h2">You need</h2><ul class="plain">${r.ing.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <h2 class="h2">Steps</h2><ol class="steps">${r.st.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>${r.tip ? `<p class="cuecard">${esc(r.tip)}</p>` : ""}`;
  },
  tech(k) { return `<h1 class="h1">${{ myo: "Myo-reps", drop: "Drop set", partials: "Lengthened partials" }[k]}</h1><p>${esc(P.techniques[k])}</p>`; },
  endask() { return `<h1 class="h1">End this session?</h1><p class="sub">Done sets are kept. The queue moves on only if you save.</p><div class="opts"><button class="btn primary big" data-act="tostage" data-k="done">Finish and save what I did</button><button class="btn ghost" data-act="discard">Discard session</button><button class="btn ghost" data-act="close">Keep going</button></div>`; },
  settings() {
    const st = S.settings;
    const tg = (k, l) => `<li><button class="check ${st[k] ? "on" : ""}" data-act="settoggle" data-k="${k}" aria-pressed="${!!st[k]}"><i></i>${l}</button></li>`;
    return `<h1 class="h1">Settings</h1>
    <label class="field">Theme<select data-ch="theme">${["auto", "light", "dark"].map((t) => `<option ${st.theme === t ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <ul class="checks">${tg("sound", "Beeps (rest end, intervals)")}${tg("vibrate", "Vibration")}${tg("music", "Session music loop (124 BPM)")}</ul>
    <label class="field">Resting HR baseline (bpm, blank = auto)<input type="number" inputmode="numeric" value="${st.hrBaseline ?? ""}" data-ch="hrBaseline"></label>
    <div class="opts"><button class="btn ghost" data-act="notif">Allow rest-over notifications</button>
    <button class="btn ghost" data-act="ics">Add daily reminders to my calendar</button>
    <button class="btn ghost" data-act="export">Back up my data</button>
    <label class="btn ghost filebtn">Restore a backup<input type="file" accept="application/json" data-ch="import"></label>
    <button class="btn ghost" data-act="restartq">Restart the week at Push A</button></div>
    <p class="muted">Your data stays on this phone. Back it up now and then.</p>`;
  },
};

// ---------- actions ----------
function onClick(ev) {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const { act } = b.dataset, a = S.active;
  const k = b.dataset.k, id = b.dataset.id, i = Number(b.dataset.i), n = b.dataset.n;
  switch (act) {
    case "tab": ui.tab = k; window.scrollTo(0, 0); break;
    case "sheet": if (k === "ex") ui.exTab = "setup"; return open(k, id ?? b.dataset.i);
    case "close": return close();
    case "extab": ui.exTab = k; ui.sheetArg = id; break;
    case "start": close(); return startSession(!!b.dataset.express);
    case "startid": S.queueNext = core.ROTATION.indexOf(id); ui.sheet = null; history.back(); return startSession(false, id);
    case "habit": { const d = day(); d[k][i] = !d[k][i]; buzz(15); break; }
    case "meal": { const d = day(); d.meals[i] = !d.meals[i]; buzz(15); break; }
    case "altmeal": { const d = day(); d.alt[i] = !d.alt[i]; break; }
    case "addp": { const d = day(); d.extraP = Math.max(0, d.extraP + Number(n)); break; }
    case "water": { const d = day(); d.water = Math.max(0, d.water + Number(n)); break; }
    case "prep": S.prep.done = S.prep.done.includes(i) ? S.prep.done.filter((x) => x !== i) : [...S.prep.done, i]; break;
    case "missed":
      if (k === "skip") { S.queueNext = core.advance(S.queueNext); S.since = todayIso(); toast(`Skipped. Next: ${session(core.ROTATION[S.queueNext]).name}`); }
      if (k === "keep") S.since = todayIso();
      if (k === "restart") { S.queueNext = 0; S.since = todayIso(); }
      if (k === "express") { S.since = todayIso(); save(); ui.sheet = null; history.back(); return startSession(true); }
      save(); return close();
    case "setdone": {
      const e = a.ex[a.i], s = e.sets[Number(k)];
      if (!s.done && (s.reps === "" || s.kg === "")) { toast("Enter kg and reps first"); return; }
      s.done = !s.done;
      if (s.done) { buzz(40); const rest = e.target.rest; const last = e.sets.every((x) => x.done); if (rest) a.rest = { until: Date.now() + rest * 1000, total: rest }; if (last && a.i < a.ex.length - 1 && !rest) a.i++; }
      break;
    }
    case "addset": a.ex[a.i].sets.push({ kg: a.ex[a.i].sets.at(-1).kg, reps: "", rir: 0, done: false }); break;
    case "exnav": {
      const to = a.i + Number(b.dataset.d);
      if (to >= a.ex.length) a.stage = a.cardio ? "cardio" : "done"; else a.i = Math.max(0, to);
      a.rest = null; window.scrollTo(0, 0); break;
    }
    case "rest": if (n === "skip") a.rest = null; else { a.rest.until += Number(n) * 1000; a.rest.total = Math.max(a.rest.total + Number(n), 1); } break;
    case "doswap": a.ex[i].use = id; a.ex[i].last = core.lastSetsFor(S.sessions, id); a.ex[i].sug = core.suggestion(a.ex[i].last, a.ex[i].target.reps, S.settings.step); save(); return close();
    case "gymoff": { S.gym[id] = false; const e = a.ex[i]; e.use = resolve(e.id, e.target.alt); save(); toast(`Saved to My gym`); return close(); }
    case "gymtoggle": S.gym[id] = !usable(id); break;
    case "cardiostart": a.cardio.startedAt = Date.now(); beep(); keepAwake(); break;
    case "cardioalt": a.cardio.alt = !a.cardio.alt; break;
    case "cardiodone": a.cardio.done = a.cardio.done || !!a.cardio.startedAt; a.stage = "done"; break;
    case "tostage": a.stage = k; ui.sheet = null; history.back(); break;
    case "endask": return open("endask");
    case "discard": S.active = null; music(false); clearInterval(tickTimer); save(); ui.sheet = null; history.back(); break;
    case "save": return finishSession();
    case "cardio-only": S.sessions.push({ date: todayIso(), id: "cardio", cardioOnly: true, ex: [] }); toast("Extra cardio logged"); break;
    case "submit": return submit(b.dataset.form);
    case "delweight": S.weights = S.weights.filter((w) => w.date !== b.dataset.d); break;
    case "settoggle": S.settings[k] = !S.settings[k]; if (k === "music") music(!!S.active); break;
    case "notif": if (!globalThis.Notification) { toast("Install the app to your home screen first"); return; } Notification.requestPermission().then((p) => toast(p === "granted" ? "Notifications on" : "Notifications blocked in browser settings")); return;
    case "ics": return downloadIcs();
    case "export": return download(`playbook-backup-${todayIso()}.json`, JSON.stringify(S), "application/json");
    case "restartq": S.queueNext = 0; S.since = todayIso(); toast("Next session: Push A"); break;
    default: return;
  }
  save(); render();
}
function onChange(ev) {
  const t = ev.target, ch = t.dataset.ch; if (!ch) return;
  const a = S.active;
  if (ch === "set") { a.ex[a.i].sets[Number(t.dataset.k)][t.dataset.f] = t.value === "" ? "" : Number(t.value); save(); return; }
  if (ch === "steps") S.steps[todayIso()] = Number(t.value) || 0;
  if (ch === "search") ui.search = t.value;
  if (ch === "theme") { S.settings.theme = t.value; applyTheme(); }
  if (ch === "step") S.settings.step = Number(t.value);
  if (ch === "rounds") S.settings.sitRounds = Number(t.value);
  if (ch === "hrBaseline") S.settings.hrBaseline = Number(t.value) || null;
  if (ch === "import") return importBackup(t.files[0]);
  save(); render();
}
function submit(form) {
  const f = $(`form[data-form="${form}"]`);
  const v = Object.fromEntries(new FormData(f));
  const kg = v.kg ? Number(v.kg) : null;
  if (kg != null && (kg < 40 || kg > 250)) { toast("Weight must be between 40 and 250 kg"); return; }
  if (form === "checkin") {
    S.checkins[todayIso()] = { kg, sleep: v.sleep ? Number(v.sleep) : null, hr: v.hr ? Number(v.hr) : null };
    if (kg) S.weights = [...S.weights.filter((w) => w.date !== todayIso()), { date: todayIso(), kg }];
  }
  if (form === "weigh") S.weights = [...S.weights.filter((w) => w.date !== v.date), { date: v.date, kg }];
  save(); toast("Saved"); close();
}
async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.v !== 1 || !Array.isArray(data.sessions)) throw new Error("not a Playbook backup");
    S = { ...fresh(todayIso()), ...data }; save(); toast("Backup restored"); close();
  } catch (e) { console.error("event=import_failed cause=" + e.message); toast("That file isn't a Playbook backup"); }
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadIcs() {
  const start = todayIso().replace(/-/g, "");
  const ev = [["0700", "Morning check-in", "Weigh in, sleep hours, waking HR", "MO,TU,WE,TH,FR,SA,SU"], ["1630", "Pre-lift carbs + caffeine", "60–90 min before lifting", "MO,TU,WE,TH,FR,SA"], ["1715", "Leave for the gym", "Open Playbook → Start", "MO,TU,WE,TH,FR,SA"], ["1930", "Post-meal walk", "10 min, then steps to 15,000", "MO,TU,WE,TH,FR,SA,SU"], ["2230", "40 g protein before bed", "Hung curd / casein. Lights out for 7.5–8.5 h", "MO,TU,WE,TH,FR,SA,SU"], ["1730", "Boil prep", "Chicken, eggs, rice, daal, hung curd", "SU"]];
  const body = ev.map(([t, s, d, days], k) => `BEGIN:VEVENT\r\nUID:playbook-${k}-${start}\r\nDTSTAMP:${start}T000000\r\nDTSTART:${start}T${t}00\r\nDURATION:PT15M\r\nRRULE:FREQ=WEEKLY;BYDAY=${days}\r\nSUMMARY:${s}\r\nDESCRIPTION:${d}\r\nBEGIN:VALARM\r\nTRIGGER:PT0M\r\nACTION:DISPLAY\r\nDESCRIPTION:${s}\r\nEND:VALARM\r\nEND:VEVENT`).join("\r\n");
  download("playbook-reminders.ics", `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Playbook//EN\r\n${body}\r\nEND:VCALENDAR\r\n`, "text/calendar");
}
function applyTheme() { document.documentElement.dataset.theme = S.settings.theme === "auto" ? "" : S.settings.theme; }

boot();

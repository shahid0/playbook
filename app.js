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
    const s = JSON.parse(raw), base = fresh(today);
    return { ...base, ...s, settings: { ...base.settings, ...s.settings }, gym: { ...base.gym, ...s.gym } };
  } catch (e) {
    console.error("event=load_failed cause=" + e.message);
    return fresh(today);
  }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { console.error("event=save_failed cause=" + e.message); toast("Could not save. Phone storage is full."); }
}

// ---------- boot ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const todayIso = () => core.iso(new Date());
let P, X, F, EX, S;
let ui = { tab: "today", sheet: null, arg: null, exTab: "setup", foodTab: "today", search: "" };
let tickTimer = null, audio = null, wake = null, audioCtx = null;

async function boot() {
  try {
    [P, X, F] = await Promise.all(["program", "exercises", "food"].map((n) => fetch(`data/${n}.json`).then((r) => { if (!r.ok) throw new Error(`${n} ${r.status}`); return r.json(); })));
  } catch (e) {
    console.error("event=data_failed cause=" + e.message);
    document.body.innerHTML = `<main class="fatal"><h1>Could not load your plan</h1><p>Open the app 1 time with internet. Then it works offline.</p><button class="btn primary" onclick="location.reload()">Try again</button></main>`;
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
const plan = () => core.todayPlan({ queueNext: S.queueNext, sessions: S.sessions, since: S.since, today: todayIso() });
const day = (d = todayIso()) => (S.days[d] ||= { habits: {}, stack: {}, meals: {}, alt: {}, extraP: 0, water: 0, walks: 0 });
const stats = () => core.weightStats(S.weights, todayIso());
const currentPhase = () => core.phaseFor(stats().now ?? S.weights.at(-1)?.kg ?? P.goal.now_kg, P.phases);
function hrBaseline() {
  if (S.settings.hrBaseline) return S.settings.hrBaseline;
  const hrs = Object.values(S.checkins).map((c) => c.hr).filter(Boolean);
  return hrs.length >= 5 ? Math.round(hrs.slice(-14).reduce((a, b) => a + b, 0) / Math.min(14, hrs.length)) : null;
}
const currentAlerts = () => core.alerts({ stats: stats(), phase: currentPhase(), checkin: S.checkins[todayIso()], drops: core.liftDrops(S.sessions), hrBaseline: hrBaseline() });
const kg1 = (n) => (n == null ? "—" : n.toFixed(1));
const cardioText = (c) => (!c ? "" : c.type === "bike_sit" ? "Bike sprints 15 min" : `Treadmill ${c.min} min`);
const video = (id, cls = "vid") => `<video class="${cls}" src="vid/${id}.mp4" poster="vid/${id}.jpg" autoplay muted loop playsinline disablepictureinpicture aria-label="${esc(EX[id].name)} video"></video>`;
const yt = (e) => `https://www.youtube.com/results?search_query=${encodeURIComponent("how to do " + e.name.replace(/\(.*?\)/g, "") + " correct form")}`;

// ---------- feedback ----------
function buzz(p) { if (S.settings.vibrate) navigator.vibrate?.(p); }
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
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2600); }
async function keepAwake() { try { wake = await navigator.wakeLock?.request("screen"); } catch { /* not allowed now */ } }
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
  // keep playing videos playing: re-rendered markup gets the same <video> element back
  const playing = new Map([...document.querySelectorAll("video")].map((v) => [v.getAttribute("src"), v]));
  paint();
  for (const v of document.querySelectorAll("video")) { const old = playing.get(v.getAttribute("src")); if (old && old !== v) { v.replaceWith(old); old.play?.().catch(() => {}); playing.delete(v.getAttribute("src")); } }
}
function paint() {
  const app = $("#app");
  document.documentElement.dataset.mode = S.active ? "dark" : "";
  if (S.active) { app.innerHTML = renderSession(); afterSession(); }
  else app.innerHTML = { today: renderToday, train: renderTrain, food: renderFood, progress: renderProgress }[ui.tab]() + renderTabs();
  $("#sheet").innerHTML = ui.sheet ? `<div class="scrim" data-act="close"></div><section class="sheet" role="dialog" aria-modal="true" tabindex="-1"><div class="grab"></div><button class="icon sheetx" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>${SHEETS[ui.sheet](ui.arg)}</section>` : "";
  document.body.classList.toggle("has-sheet", !!ui.sheet);
}
function open(sheet, arg) { if (!ui.sheet) history.pushState({ sheet }, ""); ui.sheet = sheet; ui.arg = arg; render(); $(".sheet")?.focus(); }
function close() { if (ui.sheet) { ui.sheet = null; history.back(); render(); } }

const TABS = [["today", "Today", "M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"], ["train", "Workouts", "M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"], ["food", "Food", "M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3c-2 2-3 5-3 8h4V3zM18 11v10"], ["progress", "Weight", "M4 20V10M10 20V4M16 20v-7M22 20H2"]];
const renderTabs = () => `<nav class="tabs" aria-label="Sections">${TABS.map(([k, l, d]) => `<button class="tab ${ui.tab === k ? "on" : ""}" data-act="tab" data-k="${k}" ${ui.tab === k ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg><span>${l}</span></button>`).join("")}</nav>`;

// ---------- TODAY: one big action, then only what matters now ----------
function weekDots(today) {
  const mon = core.mondayOf(today), missed = new Set(plan().missed);
  return [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const d = core.addDays(mon, i);
    const done = S.sessions.some((s) => s.date === d && !s.cardioOnly);
    const st = done ? "done" : d === today ? "today" : missed.has(d) ? "missed" : i === 6 || d < today ? "rest" : "up";
    return `<li class="dot ${st}"><span>${"MTWTFSS"[i]}</span><i aria-label="${core.weekday(d)}: ${st}">${st === "missed" ? "×" : st === "done" ? "✓" : ""}</i></li>`;
  }).join("");
}
function nowStep(kind) {
  const rows = kind === "rest" ? P.rest_day_evening : P.evening;
  const now = new Date(), hm = now.getHours() * 60 + now.getMinutes();
  const m = (t) => { const [h, mm] = t.split(":").map(Number); return h * 60 + mm; };
  let i = rows.findIndex((r, k) => hm >= m(r.t) && (!rows[k + 1] || hm < m(rows[k + 1].t)));
  if (i < 0) i = 0;
  return { now: rows[i], next: rows[i + 1], all: rows, i };
}
function renderToday() {
  const t = todayIso(), p = plan(), s = session(p.sessionId), d = day(), al = currentAlerts().find((x) => x.level === "stop");
  const date = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const tl = nowStep(p.kind === "rest" ? "rest" : "train");
  const ticks = [...P.habits.map((h, i) => d.habits[i]), ...P.daily_stack.slice(0, 3).map((h, i) => d.stack[i])].filter(Boolean).length;
  const total = P.habits.length + 3, steps = S.steps[t] || 0, ck = S.checkins[t];
  let hero;
  if (p.kind === "done") hero = `<div class="hero done"><span class="caps">Today</span><h1 class="title">${esc(session(p.doneToday.id).name)} ✓</h1><p class="sub">Well done. Now: dinner, a walk, sleep.</p></div>`;
  else if (p.kind === "rest") hero = `<div class="hero"><span class="caps">Today</span><h1 class="title">Rest day</h1><p class="sub">No gym. Walk 15,000 steps. Cook for the week. Sleep 8–9 hours.</p></div>`;
  else hero = `<div class="hero"><span class="caps">Today's workout</span><h1 class="title">${esc(s.name)}</h1><p class="sub">${esc(s.focus)}<br>${s.ex.length} exercises · then ${cardioText(s.cardio)}</p>
    ${S.active ? "" : `<button class="btn primary big" data-act="start">Start workout</button><button class="link center" data-act="start" data-express="1">Only 25 minutes? Do a short version</button>`}</div>`;
  return `<main class="screen today">
  <header class="top"><div><span class="caps">${esc(date)}</span></div><button class="icon" data-act="sheet" data-k="settings" aria-label="Settings"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg></button></header>
  ${p.missed.length && p.kind !== "done" ? `<button class="banner" data-act="sheet" data-k="missed"><strong>You missed ${p.missed.length === 1 ? core.weekday(p.missed[0]) : p.missed.length + " days"}.</strong> No problem — tap here.</button>` : ""}
  ${al ? `<button class="banner ${al.level}" data-act="sheet" data-k="alert"><strong>${esc(al.text)}</strong> Tap to see what to do.</button>` : ""}
  ${hero}
  <section class="card week"><ol class="dots">${weekDots(t)}</ol><p class="muted">${p.doneThisWeek} of 6 workouts this week · ${core.weekStreak(S.sessions, t)}-week streak</p></section>
  <button class="card nowcard" data-act="sheet" data-k="tonight"><span class="caps">Now · ${tl.now.t}</span><strong>${esc(tl.now.label)}</strong>${tl.next ? `<small>Next at ${tl.next.t}: ${esc(tl.next.label)}</small>` : ""}<span class="more">See tonight's plan ›</span></button>
  <div class="row2">
    <button class="card mini" data-act="sheet" data-k="daily"><span class="caps">Daily list</span><strong>${ticks} / ${total}</strong><div class="meter"><i style="width:${(ticks / total) * 100}%"></i></div></button>
    <button class="card mini" data-act="sheet" data-k="checkin"><span class="caps">Morning</span><strong>${ck?.kg ? ck.kg.toFixed(1) + " kg" : "Log weight"}</strong><small>${steps ? steps.toLocaleString() + " steps" : "Steps, sleep, heart"}</small></button>
  </div>
</main>`;
}

// ---------- WORKOUTS ----------
function renderTrain() {
  const q = ui.search.trim().toLowerCase(), next = core.ROTATION[S.queueNext];
  const lib = X.exercises.filter((e) => !q || e.name.toLowerCase().includes(q) || e.muscles.join(" ").toLowerCase().includes(q));
  return `<main class="screen">
  <header class="top"><h1 class="title sm">Workouts</h1><button class="btn chip" data-act="sheet" data-k="gym">My gym</button></header>
  <ul class="weeklist">${P.week.map((w) => `<li><button class="card wk ${w.id === next ? "next" : ""}" data-act="sheet" data-k="day" data-id="${w.id}"><span class="caps">${w.day}</span><strong>${esc(w.name)}</strong>${w.id === next ? `<em>Next</em>` : ""}</button></li>`).join("")}</ul>
  <button class="card row" data-act="sheet" data-k="formcheck"><div><strong>Is my form right?</strong><small>6 quick checks</small></div><span class="more">›</span></button>
  <h2 class="h2">All exercises (${X.exercises.length})</h2>
  <input class="search" type="search" placeholder="Search: chest, legs, curl…" value="${esc(ui.search)}" data-ch="search" aria-label="Search exercises">
  <ul class="grid">${lib.map((e) => `<li><button class="tile ex" data-act="sheet" data-k="ex" data-id="${e.id}"><img src="vid/${e.id}.jpg" alt="" loading="lazy"><strong>${esc(e.name)}</strong></button></li>`).join("")}</ul>
</main>`;
}

// ---------- FOOD: tabs so each part is short ----------
function foodTotals(d) {
  let p = d.extraP, k = 0;
  F.day_template.forEach((m, i) => { if (d.meals[i]) { p += m.p; k += m.kcal; } });
  return { p, k };
}
function renderFood() {
  const d = day(), tot = foodTotals(d), wk = core.mondayOf(todayIso());
  if (S.prep.week !== wk) S.prep = { week: wk, done: [] };
  const tabs = [["today", "Today"], ["recipes", "Recipes"], ["shop", "Shopping"], ["tips", "Tips"]];
  const IMG = { "Chicken fried rice": "chicken-fried-rice", "Yakhni pulao": "yakhni-pulao", "Chicken rice bowl": "chicken-rice-bowl", "Chicken keema": "chicken-keema", "Chicken tikka wrap": "tikka-wrap", "Egg + chicken shakshuka": "shakshuka", "Protein dahi bowl": "dahi-bowl" };
  const img = (n) => { const k = Object.keys(IMG).find((x) => n.startsWith(x)); return k ? `<img src="img/${IMG[k]}.webp" alt="" loading="lazy" onerror="this.remove()">` : ""; };
  let body = "";
  if (ui.foodTab === "today") body = `
    <section class="card"><div class="numrow"><span class="num">${tot.p}</span><span class="sub">of 195–210 g protein</span></div><div class="meter big"><i style="width:${Math.min(100, (tot.p / 200) * 100)}%"></i></div><p class="muted">${tot.k.toLocaleString()} of 2,000–2,150 kcal</p></section>
    <ul class="meals">${F.day_template.map((m, i) => `<li class="card meal ${d.meals[i] ? "done" : ""}"><button class="tick ${d.meals[i] ? "on" : ""}" data-act="meal" data-i="${i}" aria-label="I ate ${esc(m.slot)}" aria-pressed="${!!d.meals[i]}"></button><div><span class="caps">${m.time} · ${esc(m.slot)}</span><strong>${esc(d.alt[i] ? m.alt : m.pick)}</strong><small>${m.p} g protein · ${m.kcal} kcal</small><button class="link" data-act="altmeal" data-i="${i}">${d.alt[i] ? "Show first option" : "Other option"}</button></div></li>`).join("")}</ul>
    <section class="card"><h2 class="h2">Need more protein?</h2><div class="quick">${F.snacks.items.slice(0, 4).map((s) => `<button class="btn chip" data-act="addp" data-n="${s.p}">${esc(s.n)} +${s.p} g</button>`).join("")}</div>${d.extraP ? `<button class="link" data-act="addp" data-n="${-d.extraP}">Undo extra (${d.extraP} g)</button>` : ""}</section>
    <section class="card"><h2 class="h2">Other breakfasts</h2><ul class="plain">${F.breakfasts.map((b) => `<li><strong>${esc(b.n)}</strong> — ${esc(b.what)} <small class="muted">${b.p} g · ${b.kcal} kcal</small></li>`).join("")}</ul></section>`;
  if (ui.foodTab === "recipes") body = `
    <div class="grid">${F.new_recipes.map((r, i) => `<button class="tile" data-act="sheet" data-k="recipe" data-id="n${i}">${img(r.n)}<strong>${esc(r.n)}</strong><small>${esc(r.t)} · ${r.p} g protein</small></button>`).join("")}</div>
    <h2 class="h2">Basics: boil and cook</h2><ul class="list">${F.basics.map((r, i) => `<li><button class="rowbtn" data-act="sheet" data-k="recipe" data-id="b${i}"><strong>${esc(r.n)}</strong><small>${esc(r.t)}</small></button></li>`).join("")}</ul>`;
  if (ui.foodTab === "shop") body = `
    <section class="card"><div class="h2row"><h2 class="h2">Sunday cooking</h2><span class="muted">${S.prep.done.length}/${F.batch_prep.steps.length}</span></div><ul class="checks">${F.batch_prep.steps.map((st, i) => `<li><button class="check ${S.prep.done.includes(i) ? "on" : ""}" data-act="prep" data-i="${i}" aria-pressed="${S.prep.done.includes(i)}"><i></i>${esc(st)}</button></li>`).join("")}</ul><p class="muted">${esc(F.batch_prep.boxes)}</p></section>
    <p class="muted">${esc(F.grocery.note)}</p>${F.grocery.items.map((g) => `<section class="card"><h2 class="h2">${esc(g.group)}</h2><ul class="plain">${g.list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>`).join("")}`;
  if (ui.foodTab === "tips") body = `
    <section class="card"><h2 class="h2">Easy traps</h2><ul class="plain">${F.traps.map((x) => `<li><strong>${esc(x.n)}.</strong> ${esc(x.why)}</li>`).join("")}</ul></section>
    <section class="card"><h2 class="h2">Eating out</h2><ul class="plain">${F.eat_out.map((e) => `<li><strong>${esc(e.place)}:</strong> ${esc(e.do)} <small class="muted">~${e.kcal} kcal</small></li>`).join("")}</ul></section>
    <section class="card"><h2 class="h2">Drinks</h2><ul class="plain">${F.drinks.map((x) => `<li><span class="pill ${x.s}">${{ ok: "Yes", care: "Careful", no: "No" }[x.s]}</span> <strong>${esc(x.n)}</strong> — ${esc(x.d)}</li>`).join("")}</ul></section>
    <section class="card"><h2 class="h2">How much? Use your hand</h2><ul class="plain">${F.portions.map((x) => `<li><strong>${esc(x.what)}:</strong> ${esc(x.hand)}</li>`).join("")}</ul></section>`;
  return `<main class="screen food"><h1 class="title sm">Food</h1>
  <div class="seg" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${ui.foodTab === k}" class="${ui.foodTab === k ? "on" : ""}" data-act="foodtab" data-k="${k}">${l}</button>`).join("")}</div>${body}</main>`;
}

// ---------- WEIGHT ----------
function chart() {
  const w = [...S.weights].sort((a, b) => a.date.localeCompare(b.date));
  if (w.length < 2) return `<p class="muted">The chart starts after your 2nd weigh-in.</p>`;
  const t = todayIso(), st = stats(), first = w[0].date, target = 85;
  const eta = core.projection(st.now ?? w.at(-1).kg, target, P.phases, t);
  const past = Math.max(core.daysBetween(first, t), 7), ahead = Math.max(core.daysBetween(t, eta), 1);
  const max = Math.max(...w.map((x) => x.kg)) + 1, min = target - 2;
  const X_ = (d) => { const n = core.daysBetween(t, d); return n <= 0 ? 8 + (1 + n / past) * 190 : 198 + (n / ahead) * 114; };
  const Y_ = (kg) => 8 + ((max - kg) / (max - min)) * 144;
  const pts = w.map((x) => [X_(x.date), Y_(core.avg7(w, x.date))]), last = pts.at(-1);
  return `<svg class="chart" viewBox="0 0 320 178" role="img" aria-label="Weight going to ${target} kg by ${eta}">
    ${[100, 94, 85].filter((k) => k < max).map((k) => `<line x1="8" x2="312" y1="${Y_(k)}" y2="${Y_(k)}" class="grid"/><text x="10" y="${Y_(k) - 3}">${k}</text>`).join("")}
    <line x1="198" x2="198" y1="8" y2="152" class="grid"/><text x="198" y="172" text-anchor="middle">today</text><text x="312" y="172" text-anchor="end">${eta.slice(0, 7)}</text>
    ${w.map((x) => `<circle cx="${X_(x.date)}" cy="${Y_(x.kg)}" r="2.2" class="pt"/>`).join("")}
    <polyline points="${pts.map((p) => p.join(",")).join(" ")}" class="avg"/><line x1="${last[0]}" y1="${last[1]}" x2="${X_(eta)}" y2="${Y_(target)}" class="proj"/><circle cx="${X_(eta)}" cy="${Y_(target)}" r="5" class="target"/></svg>
  <p class="muted">Dotted line: the plan's speed. 85 kg in ${new Date(core.parse(eta)).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}.</p>`;
}
function renderProgress() {
  const st = stats(), ph = currentPhase(), al = currentAlerts(), now = st.now ?? st.latest?.kg ?? null;
  return `<main class="screen progress">
  <span class="caps">Your weight (7-day average)</span>
  <div class="numrow"><span class="num hero">${kg1(now)}</span><span class="sub">kg</span></div>
  <p class="sub">${st.rate == null ? "Weigh every morning. After 2 weeks you see your speed." : `${st.rate >= 0 ? "Down" : "Up"} ${Math.abs(st.rate).toFixed(1)} kg this week. Plan: ${ph.pace_kg_week.join("–")} kg per week.`}</p>
  <button class="btn primary big" data-act="sheet" data-k="weigh">Add today's weight</button>
  ${al.map((a) => `<div class="card alert ${a.level}"><strong>${esc(a.text)}</strong><small>${esc(a.action)}</small></div>`).join("")}
  <section class="card">${chart()}</section>
  <section class="phases">${P.phases.map((p) => `<div class="ph ${p.id === ph.id ? "on" : ""}"><strong>${p.name}</strong><small>${p.range_kg.join(" → ")} kg</small></div>`).join("")}</section>
  <button class="card row" data-act="sheet" data-k="history"><div><strong>Weigh-ins and best lifts</strong><small>${S.weights.length} weigh-ins · ${S.sessions.filter((s) => !s.cardioOnly).length} workouts</small></div><span class="more">›</span></button>
</main>`;
}

// ---------- SESSION: video, one set at a time ----------
function startSession(express, id) {
  const base = session(id || plan().sessionId), s = express ? core.expressOf(base) : base;
  S.active = {
    date: todayIso(), id: base.id, name: s.name, express: !!express, startedAt: Date.now(), i: 0, stage: "lift", rest: null,
    cardio: s.cardio ? { ...s.cardio, startedAt: null, done: false, alt: false } : null,
    ex: s.ex.map((e) => {
      const use = resolve(e.id, e.alt), last = core.lastSetsFor(S.sessions, use), sug = core.suggestion(last, e.reps, S.settings.step);
      const n = typeof e.sets === "number" ? e.sets : 1;
      return { id: e.id, use, target: e, last, sug, sets: Array.from({ length: n }, (_, k) => ({ kg: sug?.kg ?? last?.sets[k]?.kg ?? 10, reps: core.parseRange(e.reps)?.[1] ?? 12, rir: 1, done: false })) };
    }),
  };
  save(); keepAwake(); music(true); render();
}
function techText(tg) {
  const t = `${tg.reps} ${tg.tech || ""}`;
  if (/myo/i.test(t)) return ["myo", "Special set: Myo-reps"];
  if (/drop/i.test(t)) return ["drop", "Special set: drop set"];
  if (/partial/i.test(t)) return ["partials", "Last set: add half reps"];
  return null;
}
function renderSession() {
  const a = S.active;
  const head = `<header class="stop"><button class="icon" data-act="sheet" data-k="endask" aria-label="End workout"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button><strong>${esc(a.name)}</strong><span>${a.stage === "lift" ? `${a.i + 1} of ${a.ex.length}` : a.stage === "cardio" ? "Cardio" : "Done"}</span></header>
  <div class="segs">${a.ex.map((e, k) => `<i class="${e.sets.every((s) => s.done) ? "on" : k === a.i ? "cur" : ""}"></i>`).join("")}${a.cardio ? `<i class="${a.cardio.done ? "on" : a.stage === "cardio" ? "cur" : ""}"></i>` : ""}</div>`;
  if (a.stage === "cardio") return `<main class="screen session">${head}${renderCardio(a)}</main>`;
  if (a.stage === "done") return `<main class="screen session">${head}${renderSummary(a)}</main>`;
  const e = a.ex[a.i], tg = e.target, def = EX[e.use], k = e.sets.findIndex((x) => !x.done), cur = e.sets[k], tech = techText(tg);
  const setBox = cur ? `<section class="setbox">
      <div class="setlabel"><strong>Set ${k + 1} of ${e.sets.length}</strong><span>${typeof tg.sets === "number" ? esc(tg.reps) + " reps" : esc(tg.reps)}</span></div>
      <div class="steppers">
        <div class="stepper"><span class="caps">Weight (kg)</span><div><button class="sbtn" data-act="step" data-f="kg" data-n="-${S.settings.step}" aria-label="Less weight">−</button><input type="number" inputmode="decimal" step="0.5" min="0" value="${cur.kg}" data-ch="set" data-k="${k}" data-f="kg" aria-label="Weight in kg"><button class="sbtn" data-act="step" data-f="kg" data-n="${S.settings.step}" aria-label="More weight">+</button></div></div>
        <div class="stepper"><span class="caps">Reps</span><div><button class="sbtn" data-act="step" data-f="reps" data-n="-1" aria-label="Fewer reps">−</button><input type="number" inputmode="numeric" min="0" value="${cur.reps}" data-ch="set" data-k="${k}" data-f="reps" aria-label="Reps"><button class="sbtn" data-act="step" data-f="reps" data-n="1" aria-label="More reps">+</button></div></div>
      </div>
      <div class="rir"><span class="caps">How many more could you do?</span><div>${[0, 1, 2, 3].map((r) => `<button class="rbtn ${Number(cur.rir) === r ? "on" : ""}" data-act="rir" data-n="${r}">${r === 3 ? "3+" : r}</button>`).join("")}</div></div>
      <button class="btn light big" data-act="setdone" data-k="${k}">Done — start rest</button>
    </section>` : `<section class="setbox"><strong>All sets done ✓</strong><button class="btn light big" data-act="exnav" data-d="1">${a.i === a.ex.length - 1 ? (a.cardio ? "Go to cardio" : "Finish") : "Next exercise"}</button><button class="link center" data-act="addset">Add 1 more set</button></section>`;
  return `<main class="screen session">${head}
  <div class="vidwrap">${video(e.use)}</div>
  <div class="extitle"><h1 class="h1">${esc(def.name)}</h1><p class="cue">${esc(def.cue)}</p></div>
  <div class="acts"><button class="btn chip" data-act="sheet" data-k="ex" data-id="${e.use}">How to do it</button><button class="btn chip" data-act="sheet" data-k="swap" data-i="${a.i}">Machine busy? Swap</button></div>
  ${e.use !== e.id ? `<p class="swapnote">Plan says ${esc(EX[e.id].name)}. You are doing ${esc(def.name)}.</p>` : ""}
  ${e.last ? `<p class="last">Last time: ${e.last.sets.map((s) => `${s.kg} kg × ${s.reps}`).join(" · ")}${e.sug && e.sug.kg !== e.last.sets[0].kg ? ` → <b>try ${e.sug.kg} kg</b>` : ""}</p>` : ""}
  ${a.i === 0 && cur && Number(cur.kg) > 0 && k === 0 ? `<p class="last">Warm up first: ${core.warmups(Number(cur.kg), S.settings.step).map((w) => `${w.kg} kg × ${w.reps}`).join(", then ")}</p>` : ""}
  ${tech ? `<button class="tech" data-act="sheet" data-k="tech" data-id="${tech[0]}">${tech[1]} — how? ›</button>` : ""}
  ${setBox}
  ${e.sets.some((s) => s.done) ? `<p class="doneSets">${e.sets.map((s, n) => (s.done ? `<span>Set ${n + 1}: ${s.kg} kg × ${s.reps} <button class="link" data-act="undo" data-k="${n}">edit</button></span>` : "")).join("")}</p>` : ""}
  <div class="navrow"><button class="btn chip" data-act="exnav" data-d="-1" ${a.i === 0 ? "disabled" : ""}>‹ Back</button><button class="btn chip" data-act="exnav" data-d="1">Skip ›</button></div>
  <div id="restbar" class="restbar ${a.rest ? "on" : ""}" aria-live="polite"></div>
</main>`;
}
function restHtml(a) {
  const left = Math.max(0, Math.ceil((a.rest.until - Date.now()) / 1000)), frac = left / a.rest.total;
  return `<div class="restinfo"><span class="caps">Rest</span><strong class="rt">${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</strong></div>
  <div class="restbtns"><button class="btn chip" data-act="rest" data-n="-30">−30 s</button><button class="btn chip" data-act="rest" data-n="30">+30 s</button><button class="btn light" data-act="rest" data-n="skip">Skip</button></div>
  <div class="restline"><i style="width:${frac * 100}%"></i></div>`;
}
function afterSession() {
  clearInterval(tickTimer);
  const a = S.active; if (!a) return;
  const tick = () => {
    const bar = $("#restbar"), t = $("#cardiotime");
    if (a.rest && bar) {
      const left = Math.ceil((a.rest.until - Date.now()) / 1000);
      if (left <= 0) { a.rest = null; save(); bar.classList.remove("on"); bar.innerHTML = ""; beep(1200, 300); setTimeout(() => beep(1200, 300), 380); buzz([200, 100, 200]); notify("Rest is over", "Next set"); if (audio) audio.volume = 0.35; return; }
      if (left <= 3 && left !== tick.last) { beep(660); buzz(60); }
      if (left === 10 && audio) audio.volume = 0.18;
      tick.last = left; bar.innerHTML = restHtml(a);
    }
    if (t && a.cardio?.startedAt) t.innerHTML = cardioClock(a);
  };
  if (a.rest || a.cardio?.startedAt) { tick(); tickTimer = setInterval(tick, 250); }
}
function cardioPlan(a) {
  if (a.cardio.type === "bike_sit") { const b = P.bike_sit; return core.sitTimeline(S.settings.sitRounds, b.work_s, b.rest_s[0] + 5, b.warmup_min, b.cooldown_min).map((x) => ({ ...x, label: x.kind === "work" ? x.label.replace("ALL-OUT", "GO! As hard as you can") : x.label.replace("Easy spin", "Easy, slow pedalling").replace("Warm-up · easy", "Warm up, easy") })); }
  const min = a.cardio.alt ? 25 : a.cardio.min;
  return [{ label: a.cardio.alt ? "StairMaster, level 5–7" : `Incline ${Array.isArray(a.cardio.incline) ? a.cardio.incline.join("–") : a.cardio.incline}% · speed ${a.cardio.mph} mph (${P.treadmill.speed_kmh} km/h) · hands OFF the rails`, s: min * 60, kind: "easy" }];
}
function cardioClock(a) {
  const tl = cardioPlan(a), total = tl.reduce((x, p) => x + p.s, 0); let el = (Date.now() - a.cardio.startedAt) / 1000;
  if (el >= total) { if (!a.cardio.done) { a.cardio.done = true; save(); beep(1200, 400); buzz([300, 100, 300]); notify("Cardio done", "Workout finished"); setTimeout(render, 50); } return `<strong class="big">Done ✓</strong>`; }
  let i = 0; while (el >= tl[i].s) { el -= tl[i].s; i++; }
  const left = Math.ceil(tl[i].s - el);
  if (left !== cardioClock.last) { if (left <= 3) { beep(tl[i + 1]?.kind === "work" ? 1000 : 660); buzz(80); } cardioClock.last = left; }
  return `<span class="phase ${tl[i].kind}">${esc(tl[i].label)}</span><strong class="big">${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</strong><small>${Math.round((total - (Date.now() - a.cardio.startedAt) / 1000) / 60)} min left</small>`;
}
function renderCardio(a) {
  const c = a.cardio, isSit = c.type === "bike_sit", id = isSit ? "bike_sit" : c.alt ? "stairmaster" : "incline_walk";
  return `<div class="vidwrap">${video(id)}</div><h1 class="h1">${esc(EX[id].name)}</h1><p class="cue">${esc(EX[id].cue)}</p>
  ${isSit ? `<label class="rounds">Number of sprints <select data-ch="rounds">${[8, 9, 10].map((n) => `<option ${S.settings.sitRounds === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>` : P.week.find((w) => w.id === a.id)?.cardio?.alt ? `<button class="btn chip" data-act="cardioalt">${c.alt ? "Use treadmill instead" : "Use StairMaster instead (25 min)"}</button>` : ""}
  <div id="cardiotime" class="cardioclock">${c.startedAt ? cardioClock(a) : `<span class="phase">${isSit ? `3 min easy → ${S.settings.sitRounds} sprints of 20 s → 2 min easy. The app beeps for you.` : esc(cardioPlan(a)[0].label)}</span>`}</div>
  <div class="cta">${c.startedAt ? `<button class="btn ghost" data-act="cardiodone">${c.done ? "Finish workout" : "Stop cardio now"}</button>` : `<button class="btn light big" data-act="cardiostart">Start timer</button><button class="link center" data-act="cardiodone">Skip cardio today</button>`}</div>`;
}
function renderSummary(a) {
  const sets = a.ex.flatMap((e) => e.sets.filter((s) => s.done)), vol = sets.reduce((x, s) => x + Number(s.kg || 0) * Number(s.reps || 0), 0);
  return `<section class="summary"><h1 class="title">Workout done ✓</h1><div class="row2"><div class="card mini"><span class="caps">Sets</span><strong>${sets.length}</strong></div><div class="card mini"><span class="caps">Time</span><strong>${Math.round((Date.now() - a.startedAt) / 60000)} min</strong></div></div>
  <p class="sub">Next: go home. Eat dinner with rice and chicken. Walk 10 minutes after dinner. Reach 15,000 steps. 40 g protein before bed.</p>
  <button class="btn light big" data-act="save">Save workout</button></section>`;
}
function finishSession() {
  const a = S.active;
  S.sessions.push({ date: a.date, id: a.id, express: a.express, ex: a.ex.map((e) => ({ id: e.id, use: e.use, sets: e.sets.filter((s) => s.done).map((s) => ({ kg: Number(s.kg) || 0, reps: Number(s.reps) || 0, rir: Number(s.rir), done: true })) })), cardio: a.cardio ? { type: a.cardio.alt ? "stairmaster" : a.cardio.type, done: a.cardio.done } : null, min: Math.round((Date.now() - a.startedAt) / 60000) });
  if (a.id === core.ROTATION[S.queueNext]) S.queueNext = core.advance(S.queueNext);
  S.since = core.addDays(a.date, 1);
  day(a.date).habits[3] = true;
  S.active = null; save(); music(false); wake?.release?.(); clearInterval(tickTimer);
  buzz([100, 60, 100, 60, 300]); toast("Saved. Next workout: " + session(core.ROTATION[S.queueNext]).name); render();
}

// ---------- SHEETS ----------
const exSheet = (id) => {
  const e = EX[id], tabs = { setup: e.setup, doit: e.steps, mistakes: e.mistakes };
  return `<div class="vidwrap">${video(id)}</div>
  <h1 class="h1">${esc(e.name)}</h1><p class="muted">${esc(e.muscles.join(" · "))}</p>
  ${e.gym ? `<p class="note">${esc(e.gym)}</p>` : ""}
  <div class="seg" role="tablist">${[["setup", "1. Set up"], ["doit", "2. Do it"], ["mistakes", "3. Avoid"]].map(([k, l]) => `<button role="tab" aria-selected="${ui.exTab === k}" class="${ui.exTab === k ? "on" : ""}" data-act="extab" data-k="${k}" data-id="${id}">${l}</button>`).join("")}</div>
  <ol class="steps">${tabs[ui.exTab].map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
  <p class="cuecard">${esc(e.cue)}</p>
  <p class="muted">${esc(X.tempo)}</p>
  ${e.swaps.length ? `<h2 class="h2">Machine busy or missing? Do this instead</h2><div class="grid">${e.swaps.map((s) => `<button class="tile ex" data-act="sheet" data-k="ex" data-id="${s}"><img src="vid/${s}.jpg" alt="" loading="lazy"><strong>${esc(EX[s].name)}</strong></button>`).join("")}</div>` : ""}
  <h2 class="h2">Watch more videos</h2>
  <div class="links"><a class="btn ghost" href="${yt(e)}" target="_blank" rel="noopener">YouTube</a>${e.mw ? `<a class="btn ghost" href="https://musclewiki.com/exercise/${e.mw}" target="_blank" rel="noopener">MuscleWiki</a>` : ""}</div>`;
};
const SHEETS = {
  ex: exSheet,
  missed() {
    const p = plan(), s = session(p.sessionId), nx = session(core.ROTATION[core.advance(S.queueNext)]);
    return `<h1 class="h1">You missed ${p.missed.length === 1 ? "a day" : p.missed.length + " days"}</h1>
    <p class="sub">No problem. Nothing is lost. Your next workout is still <b>${esc(s.name)}</b>.</p>
    <div class="opts">
      <button class="btn primary big" data-act="missed" data-k="keep">Do ${esc(s.name)} today</button>
      <button class="btn ghost" data-act="missed" data-k="express">I have only 25 minutes — short version</button>
      <button class="btn ghost" data-act="missed" data-k="skip">Skip ${esc(s.name)}. Do ${esc(nx.name)} next.</button>
      ${p.missed.length >= 3 ? `<button class="btn ghost" data-act="missed" data-k="restart">I was away 3+ days — start again from Push A</button>` : ""}
    </div><p class="muted">Never do 2 workouts on 1 day to catch up.</p>`;
  },
  alert() { const a = currentAlerts()[0]; return a ? `<h1 class="h1">${esc(a.text)}</h1><p class="cuecard">${esc(a.action)}</p>` : `<p>All good.</p>`; },
  tonight() {
    const tl = nowStep(plan().kind === "rest" ? "rest" : "train");
    return `<h1 class="h1">Tonight</h1><ol class="timeline">${tl.all.map((r, i) => `<li class="tl ${i < tl.i ? "past" : i === tl.i ? "now" : "next"}"><time>${r.t}</time><b></b><div><strong>${esc(r.label)}</strong>${r.detail ? `<small>${esc(r.detail)}</small>` : ""}</div></li>`).join("")}</ol>`;
  },
  daily() {
    const d = day(), t = todayIso(), steps = S.steps[t] || 0;
    const items = [...P.habits.map((h, i) => ["habits", i, h]), ...P.daily_stack.slice(0, 3).map((h, i) => ["stack", i, h])];
    return `<h1 class="h1">Daily list</h1>
    <label class="field">Steps today<input type="number" inputmode="numeric" step="500" min="0" value="${steps || ""}" placeholder="0" data-ch="steps"></label><div class="meter"><i style="width:${Math.min(100, (steps / 15000) * 100)}%"></i></div><p class="muted">Goal: 15,000</p>
    <ul class="checks">${items.map(([k, i, h]) => `<li><button class="check ${d[k][i] ? "on" : ""}" data-act="habit" data-k="${k}" data-i="${i}" aria-pressed="${!!d[k][i]}"><i></i>${esc(h)}</button></li>`).join("")}</ul>`;
  },
  checkin() {
    const c = S.checkins[todayIso()] || {};
    return `<h1 class="h1">Morning check</h1><p class="sub">Do this after the toilet, before you eat.</p>
    <form class="form" data-form="checkin"><label>Weight (kg)<input name="kg" type="number" inputmode="decimal" step="0.1" min="40" max="250" value="${c.kg ?? S.weights.at(-1)?.kg ?? ""}"></label>
    <label>Sleep last night (hours)<input name="sleep" type="number" inputmode="decimal" step="0.25" min="0" max="14" value="${c.sleep ?? ""}"></label>
    <label>Heart rate when you wake up<small class="muted">Count your pulse for 30 seconds in bed. Times 2.</small><input name="hr" type="number" inputmode="numeric" min="30" max="140" value="${c.hr ?? ""}"></label>
    <button class="btn primary big" data-act="submit" data-form="checkin">Save</button></form>`;
  },
  weigh() { return `<h1 class="h1">Add weight</h1><form class="form" data-form="weigh"><label>Date<input name="date" type="date" value="${todayIso()}" max="${todayIso()}"></label><label>Weight (kg)<input name="kg" type="number" inputmode="decimal" step="0.1" min="40" max="250" value="${S.weights.at(-1)?.kg ?? P.goal.now_kg}" required></label><button class="btn primary big" data-act="submit" data-form="weigh">Save</button></form>`; },
  history() {
    const best = {};
    for (const s of S.sessions) for (const e of s.ex || []) for (const x of e.sets) if (x.done && x.kg) { const v = core.e1rm(x.kg, x.reps); if (!best[e.use] || v > best[e.use].v) best[e.use] = { v, kg: x.kg, reps: x.reps }; }
    const b = Object.entries(best).sort((a, c) => c[1].v - a[1].v).slice(0, 10);
    return `<h1 class="h1">Best lifts</h1>${b.length ? `<ul class="plain">${b.map(([id, x]) => `<li><strong>${esc(EX[id]?.name || id)}</strong>: ${x.kg} kg × ${x.reps}</li>`).join("")}</ul>` : `<p class="muted">Your best sets show here after your first workout.</p>`}
    <h1 class="h1">Weigh-ins</h1>${S.weights.length ? `<ul class="plain">${[...S.weights].sort((a, c) => c.date.localeCompare(a.date)).slice(0, 30).map((w) => `<li>${w.date}: <strong>${w.kg.toFixed(1)} kg</strong> <button class="link" data-act="delweight" data-d="${w.date}">delete</button></li>`).join("")}</ul>` : `<p class="muted">No weigh-ins yet.</p>`}`;
  },
  swap(i) {
    const a = S.active, e = a.ex[i], cur = EX[e.use];
    const ids = [...new Set([e.id, e.target.alt, ...cur.swaps, ...EX[e.id].swaps].filter((x) => x && x !== e.use && EX[x]))];
    return `<h1 class="h1">Swap ${esc(cur.name)}</h1><p class="sub">Machine busy or not in your gym? Pick one. Each has a video.</p>
    <div class="grid">${ids.map((id) => `<button class="tile ex" data-act="doswap" data-i="${i}" data-id="${id}"><img src="vid/${id}.jpg" alt="" loading="lazy"><strong>${esc(EX[id].name)}</strong>${id === e.id ? "<small>Plan's choice</small>" : ""}</button>`).join("")}</div>
    ${cur.equipment ? `<button class="btn ghost" data-act="gymoff" data-id="${e.use}" data-i="${i}">My gym does not have this machine</button>` : ""}`;
  },
  gym() {
    const items = X.exercises.filter((e) => e.equipment);
    return `<h1 class="h1">My gym</h1><p class="sub">Turn off machines your gym does not have. The app will swap them for you.</p>
    <ul class="checks">${items.map((e) => `<li><button class="check ${usable(e.id) ? "on" : ""}" data-act="gymtoggle" data-id="${e.id}" aria-pressed="${usable(e.id)}"><i></i>${esc(e.equipment)}${usable(e.id) ? "" : `<small class="muted"> → ${esc(EX[e.fallback]?.name || "swap")}</small>`}</button></li>`).join("")}</ul>
    <label class="field">How much weight to add each time (kg)<select data-ch="step">${[1, 2, 2.5, 5].map((n) => `<option ${S.settings.step === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>`;
  },
  day(id) {
    const s = session(id);
    return `<span class="caps">${s.day}</span><h1 class="h1">${esc(s.name)}</h1><p class="sub">${esc(s.focus)}</p>
    ${s.ex.length ? `<ol class="dayex">${s.ex.map((e) => { const u = resolve(e.id, e.alt); return `<li><button class="rowbtn" data-act="sheet" data-k="ex" data-id="${u}"><img src="vid/${u}.jpg" alt="" width="56" height="56"><span><strong>${esc(EX[u].name)}</strong><small>${typeof e.sets === "number" ? e.sets + " sets · " : ""}${esc(e.reps)}${e.rest ? ` · rest ${e.rest} s` : ""}</small></span></button></li>`; }).join("")}</ol>
    <p class="muted">Then: ${s.cardio.type === "bike_sit" ? "bike sprints 15 min" : `treadmill ${s.cardio.min} min, incline ${Array.isArray(s.cardio.incline) ? s.cardio.incline.join("–") : s.cardio.incline}%, ${s.cardio.mph} mph, hands off`}${s.cardio.alt ? ` (or ${s.cardio.alt})` : ""}.</p>
    ${S.active ? "" : `<button class="btn primary big" data-act="startid" data-id="${id}">Do this workout now</button>`}` : ""}`;
  },
  recipe(key) {
    const r = key[0] === "n" ? F.new_recipes[Number(key.slice(1))] : F.basics[Number(key.slice(1))];
    return `<h1 class="h1">${esc(r.n)}</h1><p class="muted">${esc(r.t)} · ${r.kcal ? `${r.kcal} kcal · ${r.p} g protein` : esc(r.k)}</p>
    <h2 class="h2">You need</h2><ul class="plain">${r.ing.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <h2 class="h2">Steps</h2><ol class="steps">${r.st.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>${r.tip ? `<p class="cuecard">${esc(r.tip)}</p>` : ""}`;
  },
  tech(k) {
    const T = { myo: ["Myo-reps", ["Do 12–15 reps until you cannot do 1 more.", "Rest 10–15 seconds (4–5 breaths).", "Do 3–5 more reps.", "Rest 10–15 seconds again. Repeat.", "Stop when you cannot do 3 reps."]],
      drop: ["Drop set", ["Do reps until you cannot do 1 more.", "Make the weight 25% lighter. Right away, no rest.", "Do reps until you cannot do 1 more.", "Make it 25% lighter again. Go until you cannot do 1 more."]],
      partials: ["Half reps at the end", ["On the last set, do full reps until you cannot do 1 more.", "Then do 3–5 small half reps in the stretched part (the bottom half)."]] }[k];
    return `<h1 class="h1">${T[0]}</h1><ol class="steps">${T[1].map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`;
  },
  formcheck() { return `<h1 class="h1">Is my form right?</h1><ul class="checks static">${X.form_check.map((s) => `<li><span class="okmark">✓</span>${esc(s)}</li>`).join("")}</ul><p class="cuecard">${esc(X.stop)}</p><h2 class="h2">Words</h2><ul class="plain">${Object.entries(X.words).map(([w, m]) => `<li><strong>${esc(w)}</strong> = ${esc(m)}</li>`).join("")}</ul>`; },
  endask() { return `<h1 class="h1">Stop this workout?</h1><p class="sub">Your done sets are kept if you save.</p><div class="opts"><button class="btn primary big" data-act="tostage" data-k="done">Finish and save</button><button class="btn ghost" data-act="discard">Delete this workout</button><button class="btn ghost" data-act="close">Keep going</button></div>`; },
  settings() {
    const st = S.settings, tg = (k, l) => `<li><button class="check ${st[k] ? "on" : ""}" data-act="settoggle" data-k="${k}" aria-pressed="${!!st[k]}"><i></i>${l}</button></li>`;
    return `<h1 class="h1">Settings</h1>
    <label class="field">Colours<select data-ch="theme">${[["auto", "Same as phone"], ["light", "Light"], ["dark", "Dark"]].map(([v, l]) => `<option value="${v}" ${st.theme === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <ul class="checks">${tg("sound", "Beep when rest is over")}${tg("vibrate", "Vibrate")}${tg("music", "Music during workout")}</ul>
    <div class="opts"><button class="btn ghost" data-act="ics">Add reminders to my calendar</button><button class="btn ghost" data-act="notif">Allow notifications</button><button class="btn ghost" data-act="export">Save a backup file</button><label class="btn ghost filebtn">Load a backup file<input type="file" accept="application/json" data-ch="import"></label><button class="btn ghost" data-act="restartq">Start the week again from Push A</button></div>
    <p class="muted">Your data stays on this phone. Save a backup sometimes.</p>`;
  },
};

// ---------- actions ----------
function onClick(ev) {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const { act } = b.dataset, a = S.active, k = b.dataset.k, id = b.dataset.id, i = Number(b.dataset.i), n = b.dataset.n;
  switch (act) {
    case "tab": ui.tab = k; window.scrollTo(0, 0); break;
    case "foodtab": ui.foodTab = k; break;
    case "sheet": if (k === "ex") ui.exTab = "setup"; return open(k, id ?? b.dataset.i);
    case "close": return close();
    case "extab": ui.exTab = k; ui.arg = id; break;
    case "start": if (ui.sheet) close(); return startSession(!!b.dataset.express);
    case "startid": S.queueNext = core.ROTATION.indexOf(id); ui.sheet = null; history.back(); return startSession(false, id);
    case "habit": { const d = day(); d[k][i] = !d[k][i]; buzz(15); break; }
    case "meal": { const d = day(); d.meals[i] = !d.meals[i]; buzz(15); break; }
    case "altmeal": { const d = day(); d.alt[i] = !d.alt[i]; break; }
    case "addp": { const d = day(); d.extraP = Math.max(0, d.extraP + Number(n)); if (Number(n) > 0) toast(`+${n} g protein`); break; }
    case "prep": S.prep.done = S.prep.done.includes(i) ? S.prep.done.filter((x) => x !== i) : [...S.prep.done, i]; break;
    case "missed":
      if (k === "skip") { S.queueNext = core.advance(S.queueNext); toast(`OK. Next: ${session(core.ROTATION[S.queueNext]).name}`); }
      if (k === "restart") S.queueNext = 0;
      S.since = todayIso();
      if (k === "express") { save(); ui.sheet = null; history.back(); return startSession(true); }
      save(); return close();
    case "step": { const s = a.ex[a.i].sets.find((x) => !x.done); s[b.dataset.f] = Math.max(0, Math.round((Number(s[b.dataset.f]) + Number(n)) * 100) / 100); break; }
    case "rir": { const s = a.ex[a.i].sets.find((x) => !x.done); s.rir = Number(n); break; }
    case "setdone": {
      const e = a.ex[a.i], s = e.sets[Number(k)];
      if (!(Number(s.reps) > 0)) { toast("Add your reps first"); return; }
      s.done = true; buzz(40);
      const rest = e.target.rest; if (rest) a.rest = { until: Date.now() + rest * 1000, total: rest };
      e.sets.slice(Number(k) + 1).forEach((x) => { if (!x.done) x.kg = s.kg; });
      break;
    }
    case "undo": a.ex[a.i].sets[Number(k)].done = false; break;
    case "addset": a.ex[a.i].sets.push({ kg: a.ex[a.i].sets.at(-1).kg, reps: a.ex[a.i].sets.at(-1).reps, rir: 0, done: false }); break;
    case "exnav": { const to = a.i + Number(b.dataset.d); if (to >= a.ex.length) a.stage = a.cardio ? "cardio" : "done"; else a.i = Math.max(0, to); a.rest = null; window.scrollTo(0, 0); break; }
    case "rest": if (n === "skip") a.rest = null; else { a.rest.until += Number(n) * 1000; a.rest.total = Math.max(a.rest.total + Number(n), 1); } break;
    case "doswap": a.ex[i].use = id; a.ex[i].last = core.lastSetsFor(S.sessions, id); a.ex[i].sug = core.suggestion(a.ex[i].last, a.ex[i].target.reps, S.settings.step); save(); return close();
    case "gymoff": { S.gym[id] = false; const e = a.ex[i]; e.use = resolve(e.id, e.target.alt); save(); toast("Saved in My gym"); return close(); }
    case "gymtoggle": S.gym[id] = !usable(id); break;
    case "cardiostart": a.cardio.startedAt = Date.now(); beep(); keepAwake(); break;
    case "cardioalt": a.cardio.alt = !a.cardio.alt; break;
    case "cardiodone": a.cardio.done = a.cardio.done || !!a.cardio.startedAt; a.stage = "done"; break;
    case "tostage": a.stage = k; ui.sheet = null; history.back(); break;
    case "discard": S.active = null; music(false); clearInterval(tickTimer); save(); ui.sheet = null; history.back(); break;
    case "save": return finishSession();
    case "submit": return submit(b.dataset.form);
    case "delweight": S.weights = S.weights.filter((w) => w.date !== b.dataset.d); break;
    case "settoggle": S.settings[k] = !S.settings[k]; if (k === "music") music(!!S.active); break;
    case "notif": if (!globalThis.Notification) { toast("First add the app to your home screen"); return; } Notification.requestPermission().then((p) => toast(p === "granted" ? "Notifications are on" : "Notifications are blocked in your phone settings")); return;
    case "ics": return downloadIcs();
    case "export": return download(`playbook-backup-${todayIso()}.json`, JSON.stringify(S), "application/json");
    case "restartq": S.queueNext = 0; S.since = todayIso(); toast("Next workout: Push A"); break;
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
  if (ch === "import") return importBackup(t.files[0]);
  save(); render();
}
function submit(form) {
  const v = Object.fromEntries(new FormData($(`form[data-form="${form}"]`))), kg = v.kg ? Number(v.kg) : null;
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
    S = { ...fresh(todayIso()), ...data }; save(); toast("Backup loaded"); close();
  } catch (e) { console.error("event=import_failed cause=" + e.message); toast("This file is not a Playbook backup"); }
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadIcs() {
  const start = todayIso().replace(/-/g, "");
  const ev = [["0700", "Weigh yourself", "Weight, sleep, heart rate", "MO,TU,WE,TH,FR,SA,SU"], ["1630", "Eat before the gym", "Rice + chicken + banana. Coffee.", "MO,TU,WE,TH,FR,SA"], ["1715", "Go to the gym", "Open Playbook. Tap Start workout.", "MO,TU,WE,TH,FR,SA"], ["1930", "Walk after dinner", "10 minutes. Then walk to 15,000 steps.", "MO,TU,WE,TH,FR,SA,SU"], ["2230", "Protein before bed", "Hung curd or casein. Sleep 7.5–8.5 hours.", "MO,TU,WE,TH,FR,SA,SU"], ["1730", "Sunday cooking", "Chicken, eggs, rice, daal, hung curd", "SU"]];
  const body = ev.map(([t, s, d, days], k) => `BEGIN:VEVENT\r\nUID:playbook-${k}-${start}\r\nDTSTAMP:${start}T000000\r\nDTSTART:${start}T${t}00\r\nDURATION:PT15M\r\nRRULE:FREQ=WEEKLY;BYDAY=${days}\r\nSUMMARY:${s}\r\nDESCRIPTION:${d}\r\nBEGIN:VALARM\r\nTRIGGER:PT0M\r\nACTION:DISPLAY\r\nDESCRIPTION:${s}\r\nEND:VALARM\r\nEND:VEVENT`).join("\r\n");
  download("playbook-reminders.ics", `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Playbook//EN\r\n${body}\r\nEND:VCALENDAR\r\n`, "text/calendar");
}
function applyTheme() { document.documentElement.dataset.theme = S.settings.theme === "auto" ? "" : S.settings.theme; }

boot();

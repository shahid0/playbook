// Pure plan rules: no DOM, no storage. Everything here is tested in core.test.mjs.

export const ROTATION = ["push_a", "pull_a", "legs_a", "push_b", "pull_b", "legs_b"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------- dates (local calendar days as "YYYY-MM-DD") ----------
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
export const weekday = (s) => DAY_NAMES[parse(s).getDay()];
export const mondayOf = (s) => { const d = parse(s); const back = (d.getDay() + 6) % 7; d.setDate(d.getDate() - back); return iso(d); };

// ---------- the queue ----------
// The plan is a queue, not a calendar: `next` points at the session to do next.
// A training day (Mon–Sat) with no session logged is a missed day; the queue doesn't move.
export function missedDays(sessions, nextIndexDate, today) {
  // nextIndexDate: the day after the last logged session (or the plan start)
  const out = [];
  for (let d = nextIndexDate; d < today; d = addDays(d, 1)) {
    if (weekday(d) === "Sun") continue;
    if (!sessions.some((s) => s.date === d)) out.push(d);
  }
  return out;
}

export function todayPlan({ queueNext, sessions, since, today }) {
  const doneToday = sessions.find((s) => s.date === today && !s.cardioOnly) || null;
  const missed = missedDays(sessions, since, today);
  const isSunday = weekday(today) === "Sun";
  const weekStart = mondayOf(today);
  const doneThisWeek = sessions.filter((s) => s.date >= weekStart && s.date <= today && !s.cardioOnly).length;
  let kind = "train";
  if (doneToday) kind = "done";
  else if (isSunday) kind = doneThisWeek < 6 && missed.length ? "catchup" : "rest";
  return { kind, sessionId: ROTATION[queueNext], missed, restart: missed.length >= 3, doneToday, doneThisWeek };
}

export const advance = (queueNext) => (queueNext + 1) % ROTATION.length;

// Weekly streak: a week counts when 5 of its 6 sessions are done. The current week counts once it reaches 5.
export function weekStreak(sessions, today) {
  const byWeek = new Map();
  for (const s of sessions) if (!s.cardioOnly) byWeek.set(mondayOf(s.date), (byWeek.get(mondayOf(s.date)) || 0) + 1);
  let streak = 0;
  let wk = mondayOf(today);
  if ((byWeek.get(wk) || 0) >= 5) streak++;
  wk = addDays(wk, -7);
  while ((byWeek.get(wk) || 0) >= 5) { streak++; wk = addDays(wk, -7); }
  return streak;
}

// ---------- lifting ----------
export const parseRange = (reps) => { const m = /^(\d+)\s*[–-]\s*(\d+)/.exec(reps || ""); return m ? [Number(m[1]), Number(m[2])] : null; };
export const e1rm = (kg, reps) => kg * (1 + reps / 30);

export function lastSetsFor(sessions, exId) {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const ex = sessions[i].ex?.find((e) => e.id === exId && e.sets.some((s) => s.done));
    if (ex) return { date: sessions[i].date, sets: ex.sets.filter((s) => s.done) };
  }
  return null;
}

// Dynamic double progression: when set 1 reached the top of the range last time, go up one step.
export function suggestion(last, reps, step) {
  const range = parseRange(reps);
  if (!last || !range) return null;
  const first = last.sets[0];
  if (first.reps >= range[1]) return { kg: round(first.kg + step), reason: `Hit ${range[1]} on set 1 last time → +${step} kg` };
  return { kg: first.kg, reason: `Same weight: beat ${first.reps} reps on set 1` };
}
const round = (n) => Math.round(n * 100) / 100;

// Gemini's autoregulation: a lift drop >10% for 2 sessions straight.
export function liftDrops(sessions) {
  const series = new Map();
  for (const s of sessions) for (const e of s.ex || []) {
    const best = Math.max(0, ...e.sets.filter((x) => x.done && x.kg > 0).map((x) => e1rm(x.kg, x.reps)));
    if (best > 0) (series.get(e.id) || series.set(e.id, []).get(e.id)).push(best);
  }
  const dropped = [];
  for (const [id, v] of series) {
    if (v.length < 3) continue;
    const peak = Math.max(...v.slice(0, -2));
    if (v.at(-1) < peak * 0.9 && v.at(-2) < peak * 0.9) dropped.push(id);
  }
  return dropped;
}

// Ramp-up warm-up for exercise 1: 50% × 6, 75% × 3 (Gemini).
export const warmups = (kg, step) => [[0.5, 6], [0.75, 3]].map(([p, r]) => ({ kg: Math.max(step, Math.round((kg * p) / step) * step), reps: r }));

// ---------- body weight ----------
export function avg7(weights, day) {
  const from = addDays(day, -6);
  const w = weights.filter((x) => x.date >= from && x.date <= day);
  return w.length ? w.reduce((a, x) => a + x.kg, 0) / w.length : null;
}

export function weightStats(weights, today) {
  const sorted = [...weights].sort((a, b) => a.date.localeCompare(b.date));
  const now = avg7(sorted, today);
  const prev = avg7(sorted, addDays(today, -7));
  const rate = now != null && prev != null ? prev - now : null; // kg lost per week, positive = losing
  return { now, prev, rate, latest: sorted.at(-1) || null };
}

export function phaseFor(kg, phases) {
  if (kg == null) return phases[0];
  return phases.find((p) => kg > p.range_kg[1]) || phases.at(-1);
}

// Days to reach `target` at the phase paces from the plan (the plan's own speed, never slower).
export function projection(kg, target, phases, today) {
  if (kg == null) return null;
  let left = kg, weeks = 0;
  for (const p of phases) {
    const floor = Math.max(p.range_kg[1], target);
    if (left <= floor) continue;
    const pace = (p.pace_kg_week[0] + p.pace_kg_week[1]) / 2;
    weeks += (left - floor) / pace;
    left = floor;
    if (left <= target) break;
  }
  return addDays(today, Math.round(weeks * 7));
}

// Alerts that change what you do today. Each comes straight from the plan's rules.
export function alerts({ stats, phase, checkin, drops, hrBaseline }) {
  const out = [];
  if (drops.length) out.push({ level: "stop", key: "drop", text: "You got weaker 2 workouts in a row", action: "Your body needs a break. Take 2 days with no gym. Then eat more for 5 days: about 3,000–3,200 kcal (more rice and roti), protein still 200 g. Then start again." });
  const hrUp = checkin?.hr && hrBaseline && checkin.hr >= hrBaseline + 5;
  if (hrUp && checkin.sleep != null && checkin.sleep < 6.5) out.push({ level: "stop", key: "hr", text: "Heart rate is high and you slept under 6.5 hours", action: "Your body is tired. Take 2 days with no gym. Eat more for 5 days (about 3,000–3,200 kcal). Then start again." });
  if (stats.now != null && stats.now <= 94 && phase.id !== "blitz") out.push({ level: "info", key: "phase2", text: "You reached 94 kg. Phase 2 starts", action: "Eat a bit more now: add about 400 kcal of rice or roti around the gym. Or do 2 fewer treadmill days each week." });
  if (stats.rate != null && phase.id === "blitz" && stats.rate < phase.pace_kg_week[0]) out.push({ level: "warn", key: "slow", text: `You lose ${stats.rate.toFixed(1)} kg a week. The plan is 1.4–1.7`, action: "Check: 15,000 steps every day. Hands off the treadmill rails. Protein 195–210 g. Food 2,000–2,150 kcal." });
  return out;
}

// Express (app addition, only instead of skipping): first 2 exercises at full sets + first isolation × 2.
export function expressOf(session) {
  const iso = session.ex.slice(2).find((e) => e.sets > 1) || session.ex[2];
  return { ...session, name: `${session.name} · Express`, ex: [session.ex[0], session.ex[1], { ...iso, sets: 2 }], cardio: null };
}

// Bike SIT timeline from the plan.
export function sitTimeline(rounds, work, rest, warm, cool) {
  const t = [{ label: "Warm-up · easy", s: warm * 60, kind: "easy" }];
  for (let i = 1; i <= rounds; i++) {
    t.push({ label: `Sprint ${i}/${rounds} · ALL-OUT`, s: work, kind: "work" });
    t.push({ label: `Easy spin`, s: rest, kind: "easy" });
  }
  t.push({ label: "Cool-down", s: cool * 60, kind: "easy" });
  return t;
}

'use strict';
/* Our Plate: shared meal planner and food log for two people.
   Data lives in localStorage as keyed records and syncs through a Google Apps Script
   web app (backend/Code.gs). Each record is {v: value, u: updated ms, d: deleted}. */

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r0 = n => Math.round(n || 0);
const r1 = n => Math.round((n || 0) * 10) / 10;
const q4 = n => Math.round(n * 4) / 4;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const K = ['cal', 'p', 'c', 'f', 'fb'];
const zero = () => ({ cal: 0, p: 0, c: 0, f: 0, fb: 0 });
const add = (a, b) => { const o = {}; K.forEach(k => o[k] = (a?.[k] || 0) + (b?.[k] || 0)); return o; };
const scale = (a, s) => { const o = {}; K.forEach(k => o[k] = (a?.[k] || 0) * s); return o; };
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snacks' };
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const titleCase = s => String(s || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
const today = () => iso(new Date());
const weekStart = s => { const d = parseD(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return iso(d); };
const fmtDay = (s, o = { weekday: 'short', month: 'short', day: 'numeric' }) => parseD(s).toLocaleDateString(undefined, o);

function macroLine(n, withCal = true) {
  return `<span class="macros-line">${withCal ? `<b>${r0(n.cal)} cal</b> · ` : ''}P ${r0(n.p)}g · C ${r0(n.c)}g · F ${r0(n.f)}g · Fiber ${r0(n.fb)}g</span>`;
}

// ---------- storage ----------
const LS_DB = 'ourplate.db.v1', LS_CFG = 'ourplate.cfg.v1';
function loadLS(k, d) { try { return Object.assign(d, JSON.parse(localStorage.getItem(k)) || {}); } catch { return d; } }
let db = loadLS(LS_DB, { records: {}, lastSeq: 0, dirty: {} });
let cfg = loadLS(LS_CFG, { url: '', key: '', me: 'me', usdaKey: '', lastSync: 0 });
const persist = () => localStorage.setItem(LS_DB, JSON.stringify(db));
const saveCfg = () => localStorage.setItem(LS_CFG, JSON.stringify(cfg));
const get = k => { const r = db.records[k]; return r && !r.d ? r.v : null; };
function put(k, v) { db.records[k] = { v, u: Date.now() }; db.dirty[k] = 1; persist(); queueSync(); }
function del(k) { db.records[k] = { v: null, u: Date.now(), d: 1 }; db.dirty[k] = 1; persist(); queueSync(); }
function list(prefix) {
  const out = [];
  for (const [k, r] of Object.entries(db.records)) if (k.startsWith(prefix) && !r.d && r.v) out.push(r.v);
  return out;
}

const DEFAULT_PROFILES = {
  me: {
    id: 'me', name: 'Me', sex: 'f', age: 27, heightIn: 62, startWeight: 143, goalWeight: 118,
    rmr: 1337, maint: '1600–1750', cal: 1500, p: 100, c: 150, f: 55, fbMin: 25, fbMax: 30,
    stepsMin: 8000, stepsMax: 10000, sleep: 8, strengthDays: 3, eatBack: 0, dinnerShare: 40, setup: true,
  },
  partner: {
    id: 'partner', name: 'Partner', sex: '', age: null, heightIn: null, startWeight: null, goalWeight: null,
    rmr: null, maint: '', cal: 2000, p: 140, c: 200, f: 65, fbMin: 30, fbMax: 38,
    stepsMin: 8000, stepsMax: 10000, sleep: 8, strengthDays: 3, eatBack: 0, dinnerShare: 40, setup: false,
  },
};
function ensureDefaults() {
  for (const id of ['me', 'partner']) {
    // u: 1 so that any real edit (from either phone) wins over these defaults.
    if (!db.records['profile:' + id]) db.records['profile:' + id] = { v: DEFAULT_PROFILES[id], u: 1 };
  }
  persist();
}
const profiles = () => ['me', 'partner'].map(id => get('profile:' + id)).filter(Boolean);
const prof = id => get('profile:' + id) || {};
const other = id => (id === 'me' ? 'partner' : 'me');

// ---------- sync ----------
let syncTimer = null, syncing = false;
function queueSync() { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(false), 1500); }
async function api(body) {
  // Plain-text POST keeps this a "simple" request, which Apps Script accepts without CORS preflight.
  const res = await fetch(cfg.url, { method: 'POST', body: JSON.stringify({ ...body, key: cfg.key }) });
  const j = await res.json();
  if (j.error) throw new Error(j.error);
  return j;
}
function syncIcon(state) { const b = $('#syncBtn'); b.classList.toggle('busy', state === 'busy'); b.classList.toggle('err', state === 'err'); }
async function sync(manual) {
  if (!cfg.url || !cfg.key) { if (manual) toast('Add your sync link in Settings to share with your partner.'); return; }
  if (syncing) { queueSync(); return; }
  syncing = true; syncIcon('busy');
  try {
    const sent = {};
    for (const k of Object.keys(db.dirty)) sent[k] = db.records[k];
    const j = await api({ action: 'sync', since: db.lastSeq, changes: sent });
    const unchanged = new Set(Object.keys(sent).filter(k => db.records[k] === sent[k]));
    let changed = false;
    for (const [k, r] of Object.entries(j.records || {})) {
      if (db.dirty[k] && !unchanged.has(k)) continue; // edited again while syncing; keep local
      const cur = db.records[k];
      if (!cur || r.u >= cur.u || !db.dirty[k]) {
        if (!cur || cur.u !== r.u || JSON.stringify(cur.v) !== JSON.stringify(r.v)) changed = true;
        db.records[k] = { v: r.v, u: r.u, d: r.d };
      }
    }
    unchanged.forEach(k => delete db.dirty[k]);
    db.lastSeq = j.seq;
    persist();
    cfg.lastSync = Date.now(); saveCfg();
    syncIcon('');
    if (manual) toast('Synced');
    const active = document.activeElement;
    if (changed && !(active && $('#view').contains(active) && active.matches('input,select,textarea'))) render();
  } catch (e) {
    syncIcon('err');
    if (manual) toast('Sync failed: ' + e.message);
  } finally { syncing = false; }
}

// ---------- UI state ----------
const ui = { tab: 'today', pid: cfg.me || 'me', date: today(), week: weekStart(today()), recipeFilter: 'all', recipeQ: '' };

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}
const sheetEl = () => $('#sheet');
function sheet(html) { $('#sheetBody').innerHTML = html; if (!sheetEl().open) sheetEl().showModal(); }
function closeSheet() { sheetEl().close(); ui.fs = null; ui.draft = null; }
const sheetHead = t => `<div class="sheet-h"><h3>${esc(t)}</h3><button class="x" data-act="close" aria-label="Close">×</button></div>`;

// ---------- day math ----------
function planDinner(plan, pid) {
  if (!plan) return null;
  const portion = plan.portions?.[pid] ?? 1;
  if (plan.recipeId) {
    const r = get('recipe:' + plan.recipeId);
    if (!r) return null;
    return { name: r.name, portion, n: scale(r.per, portion), recipe: r };
  }
  if (plan.custom) return { name: plan.custom.name, portion, n: scale(plan.custom.per, portion), custom: true };
  return null;
}
function dayInfo(date, pid) {
  const p = prof(pid);
  const log = get(`log:${date}:${pid}`) || [];
  const watch = get(`actw:${date}:${pid}`) || {};
  const man = get(`actm:${date}:${pid}`) || {};
  const bonus = r0(((p.eatBack || 0) / 100) * (watch.activeCal || 0));
  const target = { cal: (p.cal || 0) + bonus, p: p.p || 0, c: p.c || 0, f: p.f || 0, fb: p.fbMin || 0 };
  const byMeal = {}; MEALS.forEach(m => byMeal[m] = log.filter(e => e.meal === m));
  const eaten = log.reduce((a, e) => add(a, e), zero());
  const plan = get('plan:' + date);
  const planned = !byMeal.dinner.length ? planDinner(plan, pid) : null;
  const counted = planned ? add(eaten, planned.n) : eaten;
  const remaining = {}; K.forEach(k => remaining[k] = target[k] - counted[k]);
  return { p, log, byMeal, watch, man, bonus, target, eaten, plan, planned, counted, remaining };
}
function suggestedPortion(pid, per) {
  const p = prof(pid);
  if (!per?.cal) return 1;
  return clamp(q4(((p.cal || 1500) * (p.dinnerShare || 40) / 100) / per.cal), 0.5, 2);
}

// "Work backward": find breakfast/lunch recipe combos that best fill what is left after dinner.
function suggest(open, need) {
  const pool = m => list('recipe:').filter(r => !r.hidden && r.per?.cal && (r.meals || []).includes(m));
  const A = pool(open[0]).slice(0, 40);
  const B = open[1] ? pool(open[1]).slice(0, 40) : [null];
  const S = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const score = (tot, sa, sb) => Math.abs(tot.cal - need.cal) / Math.max(need.cal, 1)
    + 0.8 * Math.max(0, need.p - tot.p) / Math.max(need.p, 20)
    + 0.3 * Math.abs(tot.c - need.c) / Math.max(Math.abs(need.c), 20)
    + 0.3 * Math.abs(tot.f - need.f) / Math.max(Math.abs(need.f), 10)
    + 0.04 * (Math.abs(sa - 1) + Math.abs(sb - 1)); // prefer normal portions
  const combos = [];
  for (const a of A) for (const b of B) {
    if (b && a.id === b.id) continue;
    let best = null;
    for (const sa of S) for (const sb of (b ? S : [1])) {
      const tot = add(scale(a.per, sa), b ? scale(b.per, sb) : zero());
      const sc = score(tot, sa, b ? sb : 1);
      if (!best || sc < best.score) best = { items: [{ meal: open[0], r: a, s: sa }, ...(b ? [{ meal: open[1], r: b, s: sb }] : [])], tot, score: sc };
    }
    combos.push(best);
  }
  return combos.sort((x, y) => x.score - y.score).slice(0, 3);
}

// ---------- render ----------
function render() {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const ps = profiles();
  $('#people').innerHTML = ui.tab === 'settings' ? '' : ps.map(p =>
    `<button data-act="person" data-pid="${p.id}" class="${p.id === ui.pid ? 'on' : ''}">${esc(p.name)}</button>`).join('');
  const v = { today: renderToday, week: renderWeek, recipes: renderRecipes, progress: renderProgress, settings: renderSettings }[ui.tab]();
  $('#view').innerHTML = v;
}

function bar(label, val, target, color, opts = {}) {
  const pct = target ? clamp(val / target * 100, 0, 100) : 0;
  const over = opts.limit && val > target * 1.03;
  return `<div class="macro"><div class="lbl"><span>${label}</span><span class="${over ? 'over' : ''}">${r0(val)} / ${opts.range || r0(target)}${opts.unit ?? 'g'}</span></div>
    <div class="bar"><i style="width:${pct}%;background:${over ? 'var(--over)' : color}"></i></div></div>`;
}

function renderToday() {
  const d = dayInfo(ui.date, ui.pid), p = d.p;
  const isToday = ui.date === today();
  let h = `<div class="datebar"><button data-act="day" data-n="-1">‹</button>
    <div class="d">${isToday ? 'Today' : fmtDay(ui.date)}</div><button data-act="day" data-n="1">›</button></div>`;
  if (!p.setup) h += `<div class="card" style="background:var(--accent-soft)"><b>${esc(p.name)}'s targets aren't set yet.</b>
    <div class="small" style="margin:6px 0 10px">The numbers below are placeholders.</div>
    <button class="btn sm accent" data-act="editProfile" data-pid="${p.id}">Set up ${esc(p.name)}</button></div>`;

  const left = d.remaining.cal;
  h += `<div class="card"><div class="row"><div class="grow">
      <div class="big ${left < 0 ? 'over' : ''}">${r0(Math.abs(left))} <small>cal ${left < 0 ? 'over' : 'left'}</small></div>
      <div class="small muted" style="margin-top:4px">Target ${r0(p.cal)}${d.bonus ? ` + ${d.bonus} activity` : ''} · logged ${r0(d.eaten.cal)}${d.planned ? ` · dinner planned ${r0(d.planned.n.cal)}` : ''}</div>
    </div></div>
    ${bar('Calories', d.counted.cal, d.target.cal, 'var(--brand)', { limit: true, unit: '' })}
    ${bar('Protein', d.counted.p, d.target.p, 'var(--p)')}
    ${bar('Carbs', d.counted.c, d.target.c, 'var(--c)', { limit: true })}
    ${bar('Fat', d.counted.f, d.target.f, 'var(--f)', { limit: true })}
    ${bar('Fiber', d.counted.fb, p.fbMax || d.target.fb, 'var(--fb)', { range: `${p.fbMin || 0}–${p.fbMax || 0}` })}
  </div>`;

  // Dinner
  if (d.planned) {
    const pl = d.planned;
    h += `<div class="card"><h2>Tonight's dinner <span class="right">planned</span></h2>
      <div class="name"><b>${esc(pl.name)}</b> ${pl.recipe?.source === 'hellofresh' ? '<span class="tag hf">HelloFresh</span>' : ''}</div>
      <div class="portion">Your portion <input type="number" step="0.25" min="0.25" value="${pl.portion}" data-change="portion" data-date="${ui.date}" data-pid="${ui.pid}"> serving</div>
      <div style="margin-top:4px">${macroLine(pl.n)}</div>
      ${pl.recipe?.needsNutrition ? '<div class="small over" style="margin-top:6px">Nutrition missing: open it in Recipes to add it.</div>' : ''}
      <div class="row" style="margin-top:10px"><button class="btn sm" data-act="logDinner">I ate this</button>
      <button class="btn sm ghost" data-act="pickDinner" data-date="${ui.date}">Change</button></div></div>`;
  } else if (!d.byMeal.dinner.length) {
    h += `<div class="card"><h2>Tonight's dinner</h2><div class="small muted">Nothing planned yet. Plan dinner first and the app will work out what's left for breakfast and lunch.</div>
      <div class="spacer"></div><button class="btn sm" data-act="pickDinner" data-date="${ui.date}">Plan dinner</button></div>`;
  }

  // Work backward
  const open = ['breakfast', 'lunch'].filter(m => !d.byMeal[m].length);
  if (open.length) {
    const need = d.remaining;
    h += `<div class="card"><h2>Left for ${open.map(m => MEAL_LABEL[m].toLowerCase()).join(' & ')}</h2>
      <div class="ring-row">
        <div class="stat"><div class="v">${r0(Math.max(0, need.cal))}</div><div class="l">cal</div></div>
        <div class="stat"><div class="v" style="color:var(--p)">${r0(Math.max(0, need.p))}g</div><div class="l">protein</div></div>
        <div class="stat"><div class="v" style="color:var(--c)">${r0(Math.max(0, need.c))}g</div><div class="l">carbs</div></div>
        <div class="stat"><div class="v" style="color:var(--f)">${r0(Math.max(0, need.f))}g</div><div class="l">fat</div></div>
      </div>`;
    if (!d.planned && !d.byMeal.dinner.length) h += `<div class="small muted" style="margin-top:8px">This doesn't include dinner yet.</div>`;
    if (need.cal <= 80) {
      h += `<div class="small" style="margin-top:10px">Dinner and what you've logged already use today's calories. Keep it light, like coffee and fruit.</div>`;
    } else {
      const s = suggest(open, need);
      ui.sugg = s;
      if (!s.length) h += `<div class="small muted" style="margin-top:10px">Add your own breakfast and lunch recipes (Recipes tab) and they'll be suggested here, sized to fit.</div>`;
      s.forEach((c, i) => {
        h += `<div class="sugg"><div class="row"><div class="grow">${c.items.map(it =>
          `<div class="small"><span class="muted">${MEAL_LABEL[it.meal]}:</span> <b>${esc(it.r.name)}</b>${it.s !== 1 ? ` × ${it.s}` : ''}</div>`).join('')}
          ${macroLine(c.tot)}</div><button class="btn sm soft" data-act="logSugg" data-i="${i}">Log</button></div></div>`;
      });
    }
    h += `</div>`;
  }

  // Meals
  MEALS.forEach(m => {
    const items = d.byMeal[m];
    const tot = items.reduce((a, e) => add(a, e), zero());
    h += `<div class="card"><h2>${MEAL_LABEL[m]} <span class="right">${items.length ? r0(tot.cal) + ' cal' : ''}</span></h2>`;
    items.forEach(e => {
      h += `<div class="item"><div class="grow" data-act="editEntry" data-id="${e.id}"><div class="name">${esc(e.name)}</div>
        <div class="meta">${esc(e.label || '')} · P ${r0(e.p)} · C ${r0(e.c)} · F ${r0(e.f)}</div></div>
        <div class="cal">${r0(e.cal)}</div><button class="x" data-act="delEntry" data-id="${e.id}" aria-label="Remove">×</button></div>`;
    });
    h += `<button class="btn sm ghost" data-act="addFood" data-meal="${m}" style="margin-top:6px">+ Add food</button></div>`;
  });

  // Activity
  const w = d.watch, man = d.man;
  const steps = w.steps ?? man.steps;
  h += `<div class="card"><h2>Activity & sleep <span class="right">${w.at ? 'from Apple Watch ' + new Date(w.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'enter by hand or sync your watch'}</span></h2>
    <div class="ring-row">
      <div class="stat"><div class="v">${steps != null ? Number(steps).toLocaleString() : '–'}</div><div class="l">steps / ${(p.stepsMin || 0) / 1000}–${(p.stepsMax || 0) / 1000}k</div></div>
      <div class="stat"><div class="v">${w.activeCal != null ? r0(w.activeCal) : '–'}</div><div class="l">active cal</div></div>
      <div class="stat"><div class="v">${w.exerciseMin != null ? r0(w.exerciseMin) : '–'}</div><div class="l">exercise min</div></div>
      <div class="stat"><div class="v">${(man.sleep ?? w.sleep) != null ? r1(man.sleep ?? w.sleep) : '–'}</div><div class="l">sleep / ${p.sleep || 8}h</div></div>
    </div>
    ${w.workouts ? `<div class="small muted" style="margin-top:8px">Workouts: ${esc(w.workouts)}</div>` : ''}
    <label class="check"><input type="checkbox" data-change="strength" ${man.strength || /strength/i.test(w.workouts || '') ? 'checked' : ''}> Strength training today (${strengthThisWeek(ui.pid, ui.date)}/${p.strengthDays || 3} this week)</label>
    <div class="grid2" style="margin-top:8px">
      <div><label class="field">Sleep (hours)</label><input type="number" step="0.25" value="${man.sleep ?? ''}" data-change="sleep"></div>
      <div><label class="field">Steps (if no watch)</label><input type="number" step="100" value="${man.steps ?? ''}" data-change="steps"></div>
    </div></div>`;
  return h;
}

function strengthThisWeek(pid, date) {
  const ws = weekStart(date); let n = 0;
  for (let i = 0; i < 7; i++) {
    const dd = addDays(ws, i);
    const m = get(`actm:${dd}:${pid}`) || {}, w = get(`actw:${dd}:${pid}`) || {};
    if (m.strength || /strength/i.test(w.workouts || '')) n++;
  }
  return n;
}

function hfBox(ws) {
  // weekOf is the delivery date; a weekend delivery counts toward the next week.
  const lo = addDays(ws, -3), hi = addDays(ws, 6);
  return list('recipe:').filter(r => r.source === 'hellofresh' && !r.hidden && r.weekOf && r.weekOf >= lo && r.weekOf <= hi)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function renderWeek() {
  const ws = ui.week, we = addDays(ws, 6);
  let h = `<div class="datebar"><button data-act="wk" data-n="-7">‹</button>
    <div class="d">${fmtDay(ws, { month: 'short', day: 'numeric' })} – ${fmtDay(we, { month: 'short', day: 'numeric' })}</div>
    <button data-act="wk" data-n="7">›</button></div>`;
  const box = hfBox(ws);
  const planned = {};
  for (let i = 0; i < 7; i++) { const pl = get('plan:' + addDays(ws, i)); if (pl?.recipeId) planned[pl.recipeId] = addDays(ws, i); }
  h += `<div class="card"><h2>HelloFresh box <span class="right">${box.length} meals</span></h2>`;
  if (!box.length) h += `<div class="small muted">No HelloFresh meals for this week yet. ${cfg.url ? 'Check Gmail, or add one by hand.' : 'Connect Gmail in Settings, or add one by hand.'}</div>`;
  else h += `<div style="margin-top:4px">${box.map(r => `<button class="chip hf" data-act="assignHF" data-id="${r.id}">
      ${esc(r.name)}${r.per?.cal ? ` · ${r0(r.per.cal)}` : ' · <span class="over">no nutrition</span>'}${planned[r.id] ? ` · <b>${fmtDay(planned[r.id], { weekday: 'short' })}</b>` : ''}</button>`).join('')}</div>`;
  h += `<div class="row wrap" style="margin-top:8px">${cfg.url ? '<button class="btn sm soft" data-act="importHF">Check Gmail now</button>' : ''}
      <button class="btn sm ghost" data-act="addHF">+ Add HelloFresh meal</button></div>`;
  if (box.length) h += `<div class="small muted" style="margin-top:6px">Tap a meal to put it on a night.</div>`;
  h += `</div>`;

  const ps = profiles();
  h += `<div class="card"><h2>Dinners</h2>`;
  for (let i = 0; i < 7; i++) {
    const date = addDays(ws, i), pl = get('plan:' + date);
    h += `<div class="day ${date === today() ? 'today' : ''}"><div class="dname">${fmtDay(date, { weekday: 'short' })}<small>${fmtDay(date, { month: 'numeric', day: 'numeric' })}</small></div><div class="grow">`;
    const first = planDinner(pl, ps[0]?.id);
    if (first) {
      h += `<div class="row"><b class="grow">${esc(first.name)}</b><button class="btn sm ghost" data-act="pickDinner" data-date="${date}">Change</button><button class="x" data-act="clearDinner" data-date="${date}" aria-label="Clear">×</button></div>`;
      ps.forEach(p => {
        const pd = planDinner(pl, p.id);
        h += `<div class="portion"><span style="width:62px">${esc(p.name)}</span><input type="number" step="0.25" min="0.25" value="${pd.portion}" data-change="portion" data-date="${date}" data-pid="${p.id}"> <span style="white-space:nowrap">serving · <b>${r0(pd.n.cal)}</b> cal · P ${r0(pd.n.p)}g</span></div>`;
      });
    } else {
      h += `<button class="btn sm soft" data-act="pickDinner" data-date="${date}">Choose dinner</button>`;
    }
    h += `</div></div>`;
  }
  h += `</div>`;
  return h;
}

function recipeRow(r) {
  const tags = (r.meals || []).map(m => `<span class="tag">${MEAL_LABEL[m]}</span>`).join(' ');
  return `<div class="item" data-act="editRecipe" data-id="${r.id}" style="cursor:pointer"><div class="grow">
    <div class="name">${esc(r.name)} ${r.source === 'hellofresh' ? '<span class="tag hf">HelloFresh</span>' : ''} ${tags} ${r.needsNutrition ? '<span class="tag warn">needs nutrition</span>' : ''}</div>
    ${r.per ? macroLine(r.per) : ''}</div></div>`;
}
function renderRecipes() {
  const f = ui.recipeFilter, q = ui.recipeQ.toLowerCase();
  const all = list('recipe:').filter(r => !r.hidden || f === 'hidden')
    .filter(r => f === 'all' || (f === 'hellofresh' ? r.source === 'hellofresh' : f === 'hidden' ? r.hidden : (r.meals || []).includes(f)))
    .filter(r => !q || r.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const segs = [['all', 'All'], ['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snack'], ['hellofresh', 'HelloFresh']];
  let h = `<div class="row" style="margin-bottom:10px"><input type="search" placeholder="Search recipes" value="${esc(ui.recipeQ)}" data-input="recipeQ" class="grow">
    <button class="btn" data-act="newRecipe">+ New</button></div>
    <div style="overflow-x:auto;margin-bottom:10px"><div class="seg">${segs.map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-act="rf" data-f="${k}">${l}</button>`).join('')}</div></div>
    <div class="card">`;
  h += all.length ? all.map(recipeRow).join('') : `<div class="small muted">No recipes here yet. Tap <b>+ New</b> to add your go-to breakfasts and lunches. Enter the ingredients and the app works out the nutrition.</div>`;
  return h + `</div>`;
}

function weightSeries(pid) {
  return Object.entries(db.records).filter(([k, r]) => k.startsWith(`weight:${pid}:`) && !r.d && r.v)
    .map(([k, r]) => ({ date: k.split(':')[2], lbs: r.v.lbs })).sort((a, b) => a.date.localeCompare(b.date));
}
function chart(series, goal, start) {
  if (series.length < 1) return '';
  const W = 600, H = 180, pad = 26;
  const vals = series.map(s => s.lbs).concat(goal ? [goal] : [], start ? [start] : []);
  const lo = Math.floor(Math.min(...vals) - 1), hi = Math.ceil(Math.max(...vals) + 1);
  const t0 = parseD(series[0].date).getTime(), t1 = Math.max(parseD(series[series.length - 1].date).getTime(), t0 + 864e5 * 7);
  const x = d => pad + (parseD(d).getTime() - t0) / (t1 - t0) * (W - pad * 2);
  const y = v => H - pad - (v - lo) / (hi - lo) * (H - pad * 2);
  const pts = series.map(s => `${x(s.date).toFixed(1)},${y(s.lbs).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Weight over time">
    ${goal ? `<line x1="${pad}" x2="${W - pad}" y1="${y(goal)}" y2="${y(goal)}" stroke="#c9744f" stroke-dasharray="5 5"/><text x="${W - pad}" y="${y(goal) - 5}" text-anchor="end" font-size="12" fill="#c9744f">goal ${goal}</text>` : ''}
    <text x="4" y="${y(hi) + 10}" font-size="11" fill="#6d7a73">${hi}</text><text x="4" y="${y(lo)}" font-size="11" fill="#6d7a73">${lo}</text>
    <polyline points="${pts}" fill="none" stroke="#3f5f4f" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
    ${series.map(s => `<circle cx="${x(s.date)}" cy="${y(s.lbs)}" r="3.5" fill="#3f5f4f"/>`).join('')}</svg>`;
}
function renderProgress() {
  const p = prof(ui.pid), ws = weightSeries(ui.pid);
  const cur = ws.length ? ws[ws.length - 1].lbs : p.startWeight;
  const lost = p.startWeight && cur ? r1(p.startWeight - cur) : null;
  const togo = p.goalWeight && cur ? r1(cur - p.goalWeight) : null;
  let h = `<div class="card"><h2>Weight</h2>
    <div class="ring-row">
      <div class="stat"><div class="v">${p.startWeight ?? '–'}</div><div class="l">start</div></div>
      <div class="stat"><div class="v">${cur ?? '–'}</div><div class="l">now</div></div>
      <div class="stat"><div class="v">${lost ?? '–'}</div><div class="l">lost</div></div>
      <div class="stat"><div class="v">${togo ?? '–'}</div><div class="l">to goal ${p.goalWeight ?? ''}</div></div>
    </div>
    ${chart(ws.length ? ws : [], p.goalWeight, p.startWeight)}
    <div class="row" style="margin-top:10px"><input type="date" id="wDate" value="${today()}" style="flex:1.2"><input type="number" id="wLbs" step="0.1" placeholder="lbs" style="flex:1"><button class="btn" data-act="addWeight">Add</button></div>
    ${ws.length ? `<details style="margin-top:10px"><summary class="small muted">All weigh-ins</summary>${ws.slice().reverse().map(s => `<div class="item"><div class="grow small">${fmtDay(s.date)}</div><div class="cal">${s.lbs} lb</div><button class="x" data-act="delWeight" data-date="${s.date}">×</button></div>`).join('')}</details>` : ''}
  </div>`;

  // last 7 days
  let tot = zero(), days = 0, stepSum = 0, stepDays = 0;
  let rows = '';
  for (let i = 6; i >= 0; i--) {
    const date = addDays(today(), -i), d = dayInfo(date, ui.pid);
    const st = d.watch.steps ?? d.man.steps;
    if (d.log.length) { tot = add(tot, d.eaten); days++; }
    if (st != null) { stepSum += +st; stepDays++; }
    rows += `<tr><td>${fmtDay(date, { weekday: 'short' })}</td><td>${d.log.length ? r0(d.eaten.cal) : '–'}</td><td>${d.log.length ? r0(d.eaten.p) : '–'}</td><td>${st != null ? Number(st).toLocaleString() : '–'}</td><td>${(d.man.sleep ?? d.watch.sleep) ?? '–'}</td><td>${d.man.strength || /strength/i.test(d.watch.workouts || '') ? '✓' : ''}</td></tr>`;
  }
  h += `<div class="card"><h2>Last 7 days</h2>
    <div class="ring-row" style="margin-bottom:10px">
      <div class="stat"><div class="v">${days ? r0(tot.cal / days) : '–'}</div><div class="l">avg cal / ${p.cal}</div></div>
      <div class="stat"><div class="v">${days ? r0(tot.p / days) : '–'}</div><div class="l">avg protein / ${p.p}g</div></div>
      <div class="stat"><div class="v">${stepDays ? r0(stepSum / stepDays).toLocaleString() : '–'}</div><div class="l">avg steps</div></div>
      <div class="stat"><div class="v">${strengthThisWeek(ui.pid, today())}/${p.strengthDays || 3}</div><div class="l">strength this wk</div></div>
    </div>
    <table style="width:100%;font-size:13px;border-collapse:collapse;text-align:center">
      <tr class="muted"><td></td><td>cal</td><td>protein</td><td>steps</td><td>sleep</td><td>lift</td></tr>${rows}</table>
    <div class="small muted" style="margin-top:6px">Averages count only days with food logged.</div></div>`;
  return h;
}

function renderSettings() {
  const ps = profiles();
  let h = `<div class="card"><h2>This phone belongs to</h2><div class="seg">${ps.map(p =>
    `<button class="${cfg.me === p.id ? 'on' : ''}" data-act="setMe" data-pid="${p.id}">${esc(p.name)}</button>`).join('')}</div>
    <div class="small muted" style="margin-top:6px">The app opens to this person.</div></div>`;
  ps.forEach(p => {
    h += `<div class="card"><h2>${esc(p.name)} <span class="right"><button class="btn sm ghost" data-act="editProfile" data-pid="${p.id}">Edit</button></span></h2>
      <div class="small">${p.cal} cal · P ${p.p}g · C ${p.c}g · F ${p.f}g · Fiber ${p.fbMin}–${p.fbMax}g</div>
      <div class="small muted">Steps ${p.stepsMin?.toLocaleString()}–${p.stepsMax?.toLocaleString()} · Sleep ${p.sleep}h · Strength ${p.strengthDays}×/wk${p.goalWeight ? ` · Goal ${p.goalWeight} lb` : ''}</div>
      <div class="small muted" style="margin-top:4px">Watch code: <code class="k">${p.id}</code></div></div>`;
  });
  h += `<div class="card"><h2>Sync & Gmail</h2>
    <div class="small muted">Paste the web app link and key from your Google Apps Script (see SETUP.md). Do this on both phones so you share one plan.</div>
    <label class="field">Web app link</label><input type="url" id="cfgUrl" value="${esc(cfg.url)}" placeholder="https://script.google.com/macros/s/…/exec">
    <label class="field">Key</label><input type="password" id="cfgKey" value="${esc(cfg.key)}">
    <div class="row" style="margin-top:10px"><button class="btn" data-act="saveSync">Save & test</button>
    ${cfg.url ? '<button class="btn soft" data-act="importHF">Check Gmail now</button>' : ''}</div>
    <div class="small muted" style="margin-top:6px">${cfg.lastSync ? 'Last synced ' + new Date(cfg.lastSync).toLocaleString() : 'Not synced yet. Everything is saved on this phone for now.'}</div></div>`;
  h += `<div class="card"><h2>Food database</h2>
    <div class="small muted">Online search uses the free USDA FoodData Central and Open Food Facts. The shared demo key allows about 30 searches an hour. A free personal key from <a href="https://fdc.nal.usda.gov/api-key-signup" target="_blank" rel="noopener">fdc.nal.usda.gov</a> raises that.</div>
    <label class="field">USDA API key (optional)</label><input type="text" id="cfgUsda" value="${esc(cfg.usdaKey)}" placeholder="DEMO_KEY">
    <div style="margin-top:8px"><button class="btn sm soft" data-act="saveUsda">Save key</button></div></div>`;
  h += `<div class="card"><h2>Backup</h2><div class="row"><button class="btn sm soft" data-act="export">Download backup</button>
    <label class="btn sm ghost" style="cursor:pointer">Restore<input type="file" accept="application/json" id="importFile" hidden></label></div></div>
    <div class="card small muted">Tip: open this page in Safari, tap Share → <b>Add to Home Screen</b> to use it like an app.</div>`;
  return h;
}

// ---------- food search ----------
function itemFromCommon(f) { return { name: f.name, src: 'Common', base: { cal: f.cal, p: f.p, c: f.c, f: f.f, fb: f.fb }, portions: [{ label: f.serving, factor: 1 }] }; }
function itemFromRecipe(r) { return { name: r.name, src: r.source === 'hellofresh' ? 'HelloFresh' : 'My recipe', base: r.per, portions: [{ label: 'serving', factor: 1 }], recipeId: r.id }; }
function itemFromFood(f) { return { ...f, src: f.kind === 'custom' ? 'My food' : 'Recent' }; }

function localMatches(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const foods = list('food:');
  if (!words.length) return foods.sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0)).slice(0, 20).map(itemFromFood);
  const match = n => words.every(w => n.toLowerCase().includes(w));
  const seen = new Set();
  const out = [];
  const push = it => { const k = it.name.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(it); } };
  list('recipe:').filter(r => r.per?.cal && match(r.name)).forEach(r => push(itemFromRecipe(r)));
  foods.filter(f => match(f.name)).sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0)).forEach(f => push(itemFromFood(f)));
  COMMON_FOODS.filter(f => match(f.name)).forEach(f => push(itemFromCommon(f)));
  return out.slice(0, 40);
}

async function searchUSDA(q) {
  const types = encodeURIComponent('Survey (FNDDS),Foundation,SR Legacy,Branded');
  const res = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(cfg.usdaKey || 'DEMO_KEY')}&query=${encodeURIComponent(q)}&pageSize=15&dataType=${types}`);
  if (!res.ok) throw new Error('USDA ' + res.status);
  const j = await res.json();
  return (j.foods || []).map(f => {
    const n = id => (f.foodNutrients || []).find(z => z.nutrientId === id)?.value || 0;
    let cal = n(1008) || n(2047) || n(2048);
    if (!cal) { const kj = n(1062); if (kj) cal = kj / 4.184; }
    const base = { cal, p: n(1003), c: n(1005), f: n(1004), fb: n(1079) };
    const portions = [];
    const unit = String(f.servingSizeUnit || '').toLowerCase().replace('grm', 'g').replace('mlt', 'ml');
    if (f.servingSize && (unit === 'g' || unit === 'ml'))
      portions.push({ label: `${f.householdServingFullText ? f.householdServingFullText + ' · ' : ''}${r0(f.servingSize)} ${unit}`, factor: f.servingSize / 100 });
    (f.foodMeasures || []).filter(m => m.gramWeight && m.disseminationText && !/not specified/i.test(m.disseminationText))
      .slice(0, 6).forEach(m => portions.push({ label: `${m.disseminationText} (${r0(m.gramWeight)} g)`, factor: m.gramWeight / 100 }));
    portions.push({ label: '100 g', factor: 1 }, { label: '1 g', factor: 0.01 });
    const brand = f.brandName || f.brandOwner;
    return { name: titleCase(f.description) + (brand ? ` – ${titleCase(brand)}` : ''), src: 'USDA', base, portions };
  }).filter(x => x.base.cal > 0);
}
async function searchOFF(q) {
  const fields = 'product_name,brands,nutriments,serving_size,serving_quantity';
  let prods;
  if (/^\d{8,14}$/.test(q)) {
    const j = await (await fetch(`https://world.openfoodfacts.org/api/v2/product/${q}.json?fields=${fields}`)).json();
    prods = j.product ? [j.product] : [];
  } else {
    const j = await (await fetch(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=15&fields=${fields}`)).json();
    prods = j.hits || [];
  }
  return prods.filter(p => p.product_name && p.nutriments?.['energy-kcal_100g'] != null).map(p => {
    if (Array.isArray(p.brands)) p.brands = p.brands.map(b => String(b).replace(/^[a-z]{2}:/, '')).join(',');
    if (Array.isArray(p.product_name)) p.product_name = p.product_name[0];
    const nm = p.nutriments;
    const base = { cal: +nm['energy-kcal_100g'] || 0, p: +nm.proteins_100g || 0, c: +nm.carbohydrates_100g || 0, f: +nm.fat_100g || 0, fb: +nm.fiber_100g || 0 };
    const portions = [];
    if (+p.serving_quantity > 0) portions.push({ label: p.serving_size || `${p.serving_quantity} g`, factor: +p.serving_quantity / 100 });
    portions.push({ label: '100 g', factor: 1 }, { label: '1 g', factor: 0.01 });
    return { name: p.product_name + (p.brands ? ` – ${p.brands.split(',')[0]}` : ''), src: 'Open Food Facts', base, portions };
  });
}

function openFoodSearch(opts) {
  ui.fs = { ...opts, q: '', online: [], loading: false, shown: [] };
  const title = opts.mode === 'pick' ? 'Add ingredient' : `Add to ${MEAL_LABEL[opts.meal]}`;
  sheet(`${sheetHead(title)}
    <input type="search" id="fsq" placeholder="Search foods, e.g. toast, 2 eggs, latte, or a barcode" autocomplete="off">
    <div class="row wrap" style="margin-top:8px"><button class="btn sm soft" data-act="fsOnline">Search online database</button>
    <button class="btn sm ghost" data-act="newFood">+ Custom food</button></div><div id="fsres"></div>`);
  const inp = $('#fsq');
  inp.addEventListener('input', () => { ui.fs.q = inp.value; ui.fs.online = []; renderFSResults(); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); fsOnline(); } });
  renderFSResults();
  setTimeout(() => inp.focus(), 50);
}
function renderFSResults() {
  const fs = ui.fs; if (!fs) return;
  const local = localMatches(fs.q);
  fs.shown = [...local, ...fs.online];
  let h = '';
  if (!fs.q && local.length) h += `<div class="small muted" style="margin:10px 0 2px">Recent</div>`;
  if (fs.q && !local.length && !fs.online.length && !fs.loading) h += `<div class="small muted" style="margin-top:10px">No saved matches. Press <b>Search online database</b>.</div>`;
  fs.shown.forEach((it, i) => {
    const pt = it.portions[0], n = scale(it.base, pt.factor);
    h += `<div class="result" data-act="fsPick" data-i="${i}"><div class="grow"><div class="small"><b>${esc(it.name)}</b></div>
      <div class="macros-line">${esc(pt.label)} · ${r0(n.cal)} cal · P ${r0(n.p)} · C ${r0(n.c)} · F ${r0(n.f)}</div></div><div class="src">${esc(it.src)}</div></div>`;
  });
  if (fs.loading) h += `<div class="small muted" style="margin-top:10px">Searching…</div>`;
  if (fs.err) h += `<div class="small over" style="margin-top:10px">${esc(fs.err)}</div>`;
  $('#fsres').innerHTML = h;
}
async function fsOnline() {
  const fs = ui.fs; if (!fs || !fs.q.trim()) return;
  fs.loading = true; fs.err = ''; renderFSResults();
  const q = fs.q.trim();
  const [u, o] = await Promise.allSettled([/^\d{8,14}$/.test(q) ? Promise.resolve([]) : searchUSDA(q), searchOFF(q)]);
  if (ui.fs !== fs) return;
  fs.loading = false;
  fs.online = [...(u.value || []), ...(o.value || [])];
  if (u.status === 'rejected' && o.status === 'rejected') fs.err = 'Online search failed. Check your connection, or add a custom food.';
  else if (!fs.online.length) fs.err = 'Nothing found online. Try fewer words, or add a custom food.';
  renderFSResults();
}

function openAmount(item, entry) {
  // entry: editing an existing log entry
  ui.amt = { item, entry, pi: entry ? entry.pi || 0 : 0, qty: entry ? entry.qty : 1, meal: entry ? entry.meal : ui.fs?.meal || 'snack', both: false };
  renderAmount();
}
function renderAmount() {
  const a = ui.amt, it = a.item, mode = a.entry ? 'edit' : ui.fs?.mode || 'log';
  const pt = it.portions[a.pi] || it.portions[0];
  const n = scale(it.base, pt.factor * a.qty);
  const o = prof(other(ui.pid));
  sheet(`${sheetHead(it.name)}
    <div class="src">${esc(it.src || '')}</div>
    <div class="grid2"><div><label class="field">Amount</label><input type="number" step="0.25" min="0" id="amtQty" value="${a.qty}" inputmode="decimal"></div>
    <div><label class="field">Unit</label><select id="amtPt">${it.portions.map((p, i) => `<option value="${i}" ${i === a.pi ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></div></div>
    ${mode !== 'pick' ? `<label class="field">Meal</label><select id="amtMeal">${MEALS.map(m => `<option value="${m}" ${m === a.meal ? 'selected' : ''}>${MEAL_LABEL[m]}</option>`).join('')}</select>` : ''}
    <div class="card" style="margin-top:12px" id="amtN">${macroLine(n)}</div>
    ${mode === 'log' ? `<label class="check"><input type="checkbox" id="amtBoth" ${a.both ? 'checked' : ''}> Also add the same for ${esc(o.name)}</label>` : ''}
    <div class="spacer"></div>
    <button class="btn full" data-act="amtSave">${mode === 'edit' ? 'Save' : 'Add'}</button>
    ${mode !== 'edit' ? '<div class="spacer"></div><button class="btn full ghost" data-act="amtBack">Back to search</button>' : ''}`);
  const upd = () => {
    a.qty = parseFloat($('#amtQty').value) || 0; a.pi = +$('#amtPt').value;
    if ($('#amtMeal')) a.meal = $('#amtMeal').value;
    if ($('#amtBoth')) a.both = $('#amtBoth').checked;
    const p2 = it.portions[a.pi];
    $('#amtN').innerHTML = macroLine(scale(it.base, p2.factor * a.qty));
  };
  ['#amtQty', '#amtPt', '#amtMeal', '#amtBoth'].forEach(s => $(s)?.addEventListener('input', upd));
  $('#amtPt').addEventListener('change', () => {
    // Switching to grams? Start at a sensible number.
    const lbl = it.portions[+$('#amtPt').value].label;
    if (lbl === '1 g' && +$('#amtQty').value <= 5) $('#amtQty').value = 100;
    else if (lbl !== '1 g' && +$('#amtQty').value > 20) $('#amtQty').value = 1;
    upd();
  });
}
function makeEntry(it, pi, qty, meal) {
  const pt = it.portions[pi];
  const n = scale(it.base, pt.factor * qty);
  return { id: uid(), meal, name: it.name, label: `${qty} × ${pt.label}`, qty, pi, item: { name: it.name, src: it.src, base: it.base, portions: it.portions, recipeId: it.recipeId }, ...n };
}
function rememberFood(it) {
  if (it.recipeId) return;
  const key = 'food:' + (it.id || slug(it.name));
  const prev = get(key);
  put(key, { id: it.id || slug(it.name), name: it.name, base: it.base, portions: it.portions, kind: prev?.kind || it.kind || 'recent', usedAt: Date.now() });
}
function addToLog(date, pid, entry) {
  const k = `log:${date}:${pid}`;
  put(k, [...(get(k) || []), entry]);
}

// ---------- recipe editor ----------
function recipePer(d) {
  if (d.mode === 'direct') return d.per;
  const tot = (d.ingredients || []).reduce((a, e) => add(a, e), zero());
  return scale(tot, 1 / Math.max(1, d.servings || 1));
}
function openRecipe(r) {
  ui.draft = r ? JSON.parse(JSON.stringify(r)) : { id: uid(), name: '', meals: ['breakfast'], source: 'own', servings: 1, mode: 'ingredients', ingredients: [], per: zero(), notes: '' };
  if (!ui.draft.mode) ui.draft.mode = ui.draft.ingredients?.length ? 'ingredients' : 'direct';
  renderRecipeEditor();
}
function renderRecipeEditor() {
  const d = ui.draft, per = recipePer(d), isHF = d.source === 'hellofresh';
  let h = `${sheetHead(isHF ? 'HelloFresh meal' : (get('recipe:' + d.id) ? 'Edit recipe' : 'New recipe'))}
    <label class="field">Name</label><input type="text" data-rf="name" value="${esc(d.name)}" placeholder="e.g. Protein overnight oats">
    <label class="field">Good for</label><div class="row wrap">${MEALS.map(m => `<label class="chip"><input type="checkbox" data-rmeal="${m}" ${(d.meals || []).includes(m) ? 'checked' : ''}> ${MEAL_LABEL[m]}</label>`).join('')}</div>`;
  if (isHF) {
    const needs = !(recipePer(d)?.cal > 0);
    h += `${needs ? `<div class="card" style="background:var(--accent-soft);margin-top:10px"><div class="small"><b>Add the nutrition once:</b>
        1. Tap <b>Find it on HelloFresh</b> and open the recipe. 2. Copy its link and paste it below. 3. Tap <b>Get nutrition</b>.
        Or type the numbers from the recipe card under <b>Enter nutrition</b>.</div></div>` : ''}
      <label class="field">HelloFresh recipe link</label><input type="url" data-rf="url" value="${esc(d.url || '')}" placeholder="https://www.hellofresh.com/recipes/…">
      <div class="row wrap" style="margin-top:8px">
        <a class="btn sm ghost" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent('hellofresh recipe ' + d.name)}">Find it on HelloFresh</a>
        ${cfg.url ? '<button class="btn sm" data-act="hfLookup">Get nutrition</button>' : ''}</div>
      <label class="field">Delivery date</label><input type="date" data-rf="weekOf" value="${esc(d.weekOf || '')}">`;
  }
  h += `<div class="row" style="margin-top:12px"><div class="seg"><button class="${d.mode === 'ingredients' ? 'on' : ''}" data-act="rmode" data-m="ingredients">From ingredients</button>
    <button class="${d.mode === 'direct' ? 'on' : ''}" data-act="rmode" data-m="direct">Enter nutrition</button></div></div>`;
  if (d.mode === 'ingredients') {
    h += `<label class="field">Makes how many servings?</label><input type="number" min="1" step="1" data-rf="servings" value="${d.servings || 1}">
      <div class="card" style="margin-top:10px"><h2>Ingredients</h2>${(d.ingredients || []).map((e, i) => `<div class="item"><div class="grow"><div class="name">${esc(e.name)}</div><div class="meta">${esc(e.label)}</div></div><div class="cal">${r0(e.cal)}</div><button class="x" data-act="rmIng" data-i="${i}">×</button></div>`).join('') || '<div class="small muted">None yet.</div>'}
      <button class="btn sm ghost" data-act="addIng" style="margin-top:6px">+ Add ingredient</button></div>`;
  } else {
    h += `<label class="field">Nutrition per serving: calories, protein, carbs, fat, fiber</label>
      <div class="grid5">${K.map(k => `<input type="number" step="1" data-rper="${k}" value="${d.per?.[k] ? r1(d.per[k]) : ''}" placeholder="${{ cal: 'cal', p: 'P', c: 'C', f: 'F', fb: 'Fib' }[k]}">`).join('')}</div>`;
  }
  h += `<div class="card" style="margin-top:10px"><div class="small muted">Per serving</div><div id="rPer">${macroLine(per)}</div></div>
    <label class="field">Notes</label><textarea data-rf="notes" placeholder="Steps, swaps, where it's from…">${esc(d.notes || '')}</textarea>
    <div class="spacer"></div><button class="btn full" data-act="saveRecipe">Save recipe</button>
    ${get('recipe:' + d.id) ? `<div class="spacer"></div><button class="btn full ghost" data-act="delRecipe">${isHF ? 'Hide this meal' : 'Delete recipe'}</button>` : ''}`;
  sheet(h);
}

// ---------- dinner picker ----------
function openDinnerPicker(date) {
  ui.pickDate = date;
  const box = hfBox(weekStart(date));
  const dinners = list('recipe:').filter(r => !r.hidden && (r.meals || []).includes('dinner') && !box.includes(r)).sort((a, b) => a.name.localeCompare(b.name));
  const row = r => `<div class="result" data-act="chooseDinner" data-id="${r.id}"><div class="grow"><div class="small"><b>${esc(r.name)}</b></div>${r.per?.cal ? macroLine(r.per) : '<span class="small over">no nutrition yet</span>'}</div>${r.source === 'hellofresh' ? '<span class="tag hf">HF</span>' : ''}</div>`;
  sheet(`${sheetHead('Dinner · ' + fmtDay(date))}
    ${box.length ? `<div class="small muted" style="margin:6px 0">This week's HelloFresh box</div>${box.map(row).join('')}` : ''}
    ${dinners.length ? `<div class="small muted" style="margin:12px 0 6px">Other dinners</div>${dinners.map(row).join('')}` : ''}
    <div class="card" style="margin-top:14px"><h2>Eating out or something else</h2>
      <input type="text" id="cdName" placeholder="e.g. Tacos at Maria's">
      <div class="grid2" style="margin-top:8px"><input type="number" id="cdCal" placeholder="Calories (estimate)"><input type="number" id="cdP" placeholder="Protein g (optional)"></div>
      <div class="spacer"></div><button class="btn sm" data-act="customDinner">Use this</button></div>`);
}
function setDinner(date, plan) {
  if (plan.recipeId) {
    const r = get('recipe:' + plan.recipeId);
    plan.portions = {};
    profiles().forEach(p => plan.portions[p.id] = suggestedPortion(p.id, r?.per));
  }
  put('plan:' + date, plan);
}

// ---------- profile editor ----------
function openProfile(pid) {
  const p = { ...prof(pid) };
  const f = (k, label, step = 1, type = 'number') => `<div><label class="field">${label}</label><input type="${type}" step="${step}" data-pf="${k}" value="${esc(p[k] ?? '')}"></div>`;
  const ft = p.heightIn ? Math.floor(p.heightIn / 12) : '', inch = p.heightIn ? p.heightIn % 12 : '';
  sheet(`${sheetHead('Profile')}
    <div class="grid2">${f('name', 'Name', 1, 'text')}<div><label class="field">Sex (for estimates)</label><select data-pf="sex"><option value="">–</option><option value="f" ${p.sex === 'f' ? 'selected' : ''}>Female</option><option value="m" ${p.sex === 'm' ? 'selected' : ''}>Male</option></select></div></div>
    <div class="grid3">${f('age', 'Age')}<div><label class="field">Height ft</label><input type="number" id="pFt" value="${ft}"></div><div><label class="field">in</label><input type="number" id="pIn" value="${inch}"></div></div>
    <div class="grid2">${f('startWeight', 'Start weight (lb)', 0.1)}${f('goalWeight', 'Goal weight (lb)', 0.1)}</div>
    <div class="grid2">${f('rmr', 'Resting metabolism (cal)')}${f('maint', 'Maintenance (cal)', 1, 'text')}</div>
    <button class="btn sm soft" data-act="estimate" style="margin-top:10px">Estimate from stats</button>
    <div id="estOut" class="small muted" style="margin-top:6px"></div>
    <h3 style="font-size:15px;margin:16px 0 0">Daily targets</h3>
    <div class="grid2">${f('cal', 'Calories')}${f('p', 'Protein (g)')}${f('c', 'Carbs (g)')}${f('f', 'Fat (g)')}${f('fbMin', 'Fiber min (g)')}${f('fbMax', 'Fiber max (g)')}
    ${f('stepsMin', 'Steps min', 500)}${f('stepsMax', 'Steps max', 500)}${f('sleep', 'Sleep (hours)', 0.5)}${f('strengthDays', 'Strength days / week')}</div>
    <div id="macroCheck" class="small muted" style="margin-top:6px"></div>
    <div class="grid2">${f('eatBack', 'Eat back % of watch active cal', 5)}${f('dinnerShare', 'Dinner share of day (%)', 5)}</div>
    <div class="small muted" style="margin-top:6px">Eat back adds that share of your Apple Watch active calories to the day's budget (0 = off). Dinner share sets the suggested dinner portion.</div>
    <div class="spacer"></div><button class="btn full" data-act="saveProfile" data-pid="${pid}">Save</button>`);
  const check = () => {
    const v = k => +($(`[data-pf="${k}"]`).value) || 0;
    const kc = v('p') * 4 + v('c') * 4 + v('f') * 9;
    $('#macroCheck').textContent = `Macros add up to ${kc} cal (target ${v('cal')}).`;
  };
  document.querySelectorAll('[data-pf]').forEach(i => i.addEventListener('input', check)); check();
}

// ---------- actions ----------
const ACT = {
  close: closeSheet,
  person: el => { ui.pid = el.dataset.pid; render(); },
  day: el => { ui.date = addDays(ui.date, +el.dataset.n); render(); },
  wk: el => { ui.week = addDays(ui.week, +el.dataset.n); render(); },
  rf: el => { ui.recipeFilter = el.dataset.f; render(); },
  setMe: el => { cfg.me = el.dataset.pid; saveCfg(); ui.pid = cfg.me; render(); },

  addFood: el => openFoodSearch({ mode: 'log', meal: el.dataset.meal, date: ui.date, pid: ui.pid }),
  fsOnline: () => fsOnline(),
  fsPick: el => openAmount(ui.fs.shown[+el.dataset.i]),
  amtBack: () => { const fs = ui.fs; openFoodSearch(fs); $('#fsq').value = fs.q; ui.fs.q = fs.q; ui.fs.online = fs.online; renderFSResults(); },
  amtSave: () => {
    const a = ui.amt, it = a.item;
    if (a.entry) { // edit existing
      const k = `log:${ui.date}:${ui.pid}`;
      const e2 = { ...makeEntry(it, a.pi, a.qty, a.meal), id: a.entry.id };
      put(k, (get(k) || []).map(e => e.id === a.entry.id ? e2 : e));
      closeSheet(); render(); return;
    }
    if (ui.fs.mode === 'pick') {
      const e = makeEntry(it, a.pi, a.qty, 'ingredient');
      rememberFood(it);
      ui.fs.onPick(e); return;
    }
    rememberFood(it);
    addToLog(ui.fs.date, ui.fs.pid, makeEntry(it, a.pi, a.qty, a.meal));
    if (a.both) addToLog(ui.fs.date, other(ui.fs.pid), makeEntry(it, a.pi, a.qty, a.meal));
    toast(`Added ${it.name}`);
    closeSheet(); render();
  },
  newFood: () => {
    sheet(`${sheetHead('Custom food')}
      <label class="field">Name</label><input type="text" id="cfName" value="${esc(ui.fs?.q || '')}">
      <label class="field">Serving</label><input type="text" id="cfServ" placeholder="e.g. 1 bar, 1 cup, 30 g">
      <label class="field">Per serving: calories, protein, carbs, fat, fiber</label>
      <div class="grid5">${K.map(k => `<input type="number" id="cf_${k}" placeholder="${{ cal: 'cal', p: 'P', c: 'C', f: 'F', fb: 'Fib' }[k]}">`).join('')}</div>
      <div class="spacer"></div><button class="btn full" data-act="saveFood">Save food</button>`);
  },
  saveFood: () => {
    const name = $('#cfName').value.trim(); if (!name) return toast('Give it a name');
    const base = {}; K.forEach(k => base[k] = parseFloat($('#cf_' + k).value) || 0);
    const it = { id: 'c-' + uid(), name, base, portions: [{ label: $('#cfServ').value.trim() || 'serving', factor: 1 }], kind: 'custom', src: 'My food' };
    put('food:' + it.id, { ...it, usedAt: Date.now() });
    openAmount(it);
  },
  editEntry: el => {
    const e = (get(`log:${ui.date}:${ui.pid}`) || []).find(x => x.id === el.dataset.id);
    if (!e) return;
    const item = e.item || { name: e.name, base: { cal: e.cal, p: e.p, c: e.c, f: e.f, fb: e.fb }, portions: [{ label: 'as logged', factor: 1 }] };
    ui.fs = null;
    openAmount(item, e.item ? e : { ...e, qty: 1, pi: 0 });
  },
  delEntry: el => {
    const k = `log:${ui.date}:${ui.pid}`;
    put(k, (get(k) || []).filter(e => e.id !== el.dataset.id)); render();
  },
  logDinner: () => {
    const d = dayInfo(ui.date, ui.pid), pl = d.planned; if (!pl) return;
    const it = pl.recipe ? itemFromRecipe(pl.recipe) : { name: pl.name, base: get('plan:' + ui.date).custom.per, portions: [{ label: 'serving', factor: 1 }] };
    addToLog(ui.date, ui.pid, makeEntry(it, 0, pl.portion, 'dinner'));
    toast('Dinner logged'); render();
  },
  logSugg: el => {
    const c = ui.sugg?.[+el.dataset.i]; if (!c) return;
    c.items.forEach(x => addToLog(ui.date, ui.pid, makeEntry(itemFromRecipe(x.r), 0, x.s, x.meal)));
    toast('Logged'); render();
  },

  pickDinner: el => openDinnerPicker(el.dataset.date),
  chooseDinner: el => { setDinner(ui.pickDate, { recipeId: el.dataset.id }); closeSheet(); render(); },
  customDinner: () => {
    const name = $('#cdName').value.trim(), cal = parseFloat($('#cdCal').value);
    if (!name || !cal) return toast('Add a name and a calorie estimate');
    const p = parseFloat($('#cdP').value) || 0;
    // Without details, split the rest as roughly 45% carbs / 35% fat.
    const restCal = Math.max(0, cal - p * 4);
    put('plan:' + ui.pickDate, { custom: { name, per: { cal, p, c: restCal * 0.55 / 4, f: restCal * 0.45 / 9, fb: 0 } }, portions: {} });
    closeSheet(); render();
  },
  clearDinner: el => { del('plan:' + el.dataset.date); render(); },
  assignHF: el => {
    const r = get('recipe:' + el.dataset.id);
    ui.assignId = el.dataset.id;
    let h = `${sheetHead(r.name)}${r.per?.cal ? macroLine(r.per) : '<div class="small over">No nutrition yet. You can still plan it.</div>'}<div class="spacer"></div>`;
    for (let i = 0; i < 7; i++) {
      const date = addDays(ui.week, i), pl = planDinner(get('plan:' + date), 'me');
      h += `<div class="result" data-act="assignDay" data-date="${date}"><div class="grow"><b>${fmtDay(date)}</b><div class="small muted">${pl ? esc(pl.name) : 'open'}</div></div></div>`;
    }
    h += `<div class="spacer"></div><button class="btn full ghost" data-act="editRecipe" data-id="${r.id}">Edit nutrition / details</button>`;
    sheet(h);
  },
  assignDay: el => { setDinner(el.dataset.date, { recipeId: ui.assignId }); closeSheet(); render(); },
  addHF: () => {
    ui.draft = null;
    openRecipe({ id: 'hf-' + uid(), name: '', meals: ['dinner'], source: 'hellofresh', servings: 1, mode: 'direct', per: zero(), weekOf: ui.week, url: '' });
  },
  importHF: async el => {
    el.disabled = true; toast('Checking Gmail…');
    try {
      const j = await api({ action: 'importHelloFresh' });
      await sync(false);
      toast(j.added ? `Found ${j.added} new HelloFresh meal${j.added > 1 ? 's' : ''}` : 'No new HelloFresh meals found');
      render();
    } catch (e) { toast('Gmail check failed: ' + e.message); }
    el.disabled = false;
  },
  hfLookup: async () => {
    const d = ui.draft;
    if (!/hellofresh\.com\/recipes\//i.test(d.url || '')) return toast('Paste the HelloFresh recipe link first');
    toast('Looking it up…');
    try {
      const j = await api({ action: 'hfLookup', url: d.url, name: d.name });
      const r = j.recipe;
      if (!r?.per?.cal) { toast("Couldn't read the nutrition. Enter it from the recipe card."); return; }
      Object.assign(d, { name: d.name || r.name, per: r.per, mode: 'direct', image: r.image || d.image, url: r.url || d.url, needsNutrition: false });
      renderRecipeEditor(); toast('Nutrition filled in');
    } catch (e) { toast('Lookup failed: ' + e.message); }
  },

  newRecipe: () => openRecipe(null),
  editRecipe: el => openRecipe(get('recipe:' + el.dataset.id)),
  rmode: el => { const d = ui.draft; if (el.dataset.m === 'direct' && d.mode !== 'direct') d.per = recipePer(d); d.mode = el.dataset.m; renderRecipeEditor(); },
  addIng: () => {
    openFoodSearch({ mode: 'pick', onPick: e => { ui.draft.ingredients = [...(ui.draft.ingredients || []), e]; ui.fs = null; renderRecipeEditor(); } });
  },
  rmIng: el => { ui.draft.ingredients.splice(+el.dataset.i, 1); renderRecipeEditor(); },
  saveRecipe: () => {
    const d = ui.draft;
    if (!d.name.trim()) return toast('Give the recipe a name');
    if (!(d.meals || []).length) return toast('Pick at least one meal it is good for');
    d.per = recipePer(d);
    d.needsNutrition = !(d.per?.cal > 0);
    put('recipe:' + d.id, d);
    closeSheet(); render(); toast('Recipe saved');
  },
  delRecipe: () => {
    const d = ui.draft;
    if (d.source === 'hellofresh') put('recipe:' + d.id, { ...d, hidden: true });
    else if (confirm(`Delete "${d.name}"?`)) del('recipe:' + d.id);
    else return;
    closeSheet(); render();
  },

  addWeight: () => {
    const date = $('#wDate').value, lbs = parseFloat($('#wLbs').value);
    if (!date || !lbs) return toast('Enter a weight');
    put(`weight:${ui.pid}:${date}`, { lbs }); render();
  },
  delWeight: el => { del(`weight:${ui.pid}:${el.dataset.date}`); render(); },

  editProfile: el => openProfile(el.dataset.pid),
  estimate: () => {
    const v = k => +($(`[data-pf="${k}"]`).value) || 0;
    const sex = $('[data-pf="sex"]').value, age = v('age'), lb = v('startWeight');
    const hin = (+$('#pFt').value || 0) * 12 + (+$('#pIn').value || 0);
    if (!sex || !age || !lb || !hin) return toast('Fill in sex, age, height and start weight first');
    const kg = lb * 0.4536, cm = hin * 2.54;
    const bmr = Math.round(10 * kg + 6.25 * cm - 5 * age + (sex === 'm' ? 5 : -161));
    const mLo = Math.round(bmr * 1.2 / 10) * 10, mHi = Math.round(bmr * 1.375 / 10) * 10;
    const target = Math.round((((mLo + mHi) / 2) - 400) / 50) * 50;
    const goal = v('goalWeight') || lb;
    const protein = Math.round(goal * 0.9 / 5) * 5;
    const fat = Math.round(target * 0.3 / 9 / 5) * 5;
    const carbs = Math.round((target - protein * 4 - fat * 9) / 4 / 5) * 5;
    $('#estOut').innerHTML = `Resting about <b>${bmr}</b> cal, maintenance about <b>${mLo}–${mHi}</b>. A starting target: <b>${target} cal</b>, P ${protein} / C ${carbs} / F ${fat}. Treat this as a starting point. A doctor or dietitian can confirm it.
      <div style="margin-top:6px"><button class="btn sm" data-act="applyEst" data-v='${JSON.stringify({ rmr: bmr, maint: `${mLo}–${mHi}`, cal: target, p: protein, c: carbs, f: fat })}'>Use these numbers</button></div>`;
  },
  applyEst: el => {
    const v = JSON.parse(el.dataset.v);
    Object.entries(v).forEach(([k, x]) => { const i = $(`[data-pf="${k}"]`); if (i) { i.value = x; i.dispatchEvent(new Event('input')); } });
  },
  saveProfile: el => {
    const pid = el.dataset.pid, p = { ...prof(pid) };
    document.querySelectorAll('[data-pf]').forEach(i => {
      const k = i.dataset.pf;
      p[k] = (i.type === 'number') ? (i.value === '' ? null : +i.value) : i.value;
    });
    const hin = (+$('#pFt').value || 0) * 12 + (+$('#pIn').value || 0);
    p.heightIn = hin || null; p.setup = true;
    put('profile:' + pid, p);
    closeSheet(); render(); toast('Saved');
  },

  saveSync: async () => {
    cfg.url = $('#cfgUrl').value.trim(); cfg.key = $('#cfgKey').value.trim(); saveCfg();
    if (!cfg.url) { render(); return; }
    // First connection on this phone: push everything we have so nothing is lost.
    if (!cfg.lastSync) Object.keys(db.records).forEach(k => db.dirty[k] = 1);
    await sync(true); render();
  },
  saveUsda: () => { cfg.usdaKey = $('#cfgUsda').value.trim(); saveCfg(); toast('Saved'); },
  export: () => {
    const blob = new Blob([JSON.stringify({ app: 'our-plate', exported: new Date().toISOString(), records: db.records }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `our-plate-backup-${today()}.json`; a.click();
  },
};

document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab]');
  if (t) { ui.tab = t.dataset.tab; if (ui.tab === 'today') ui.pid = ui.pid || cfg.me; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-act]');
  if (el && ACT[el.dataset.act]) { e.preventDefault(); ACT[el.dataset.act](el, e); }
});
$('#syncBtn').addEventListener('click', () => sync(true));
sheetEl().addEventListener('click', e => { if (e.target === sheetEl()) closeSheet(); });
sheetEl().addEventListener('close', () => { ui.fs = null; });

// Inputs inside the main view
document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'importFile' && el.files[0]) {
    el.files[0].text().then(txt => {
      const j = JSON.parse(txt); let n = 0;
      for (const [k, r] of Object.entries(j.records || {})) {
        const cur = db.records[k];
        if (!cur || r.u > cur.u) { db.records[k] = r; db.dirty[k] = 1; n++; }
      }
      persist(); queueSync(); render(); toast(`Restored ${n} items`);
    }).catch(() => toast("That file couldn't be read"));
    return;
  }
  const kind = el.dataset.change; if (!kind) return;
  if (kind === 'portion') {
    const k = 'plan:' + el.dataset.date, pl = get(k); if (!pl) return;
    put(k, { ...pl, portions: { ...(pl.portions || {}), [el.dataset.pid]: Math.max(0.25, parseFloat(el.value) || 1) } });
    render();
  } else {
    const k = `actm:${ui.date}:${ui.pid}`, m = { ...(get(k) || {}) };
    if (kind === 'strength') m.strength = el.checked;
    else m[kind] = el.value === '' ? null : parseFloat(el.value);
    put(k, m); render();
  }
});
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.input === 'recipeQ') {
    ui.recipeQ = el.value;
    const pos = el.selectionStart; render();
    const n = $('[data-input="recipeQ"]'); n.focus(); n.setSelectionRange(pos, pos);
    return;
  }
  const d = ui.draft; if (!d) return;
  if (el.dataset.rf) { d[el.dataset.rf] = el.dataset.rf === 'servings' ? (parseFloat(el.value) || 1) : el.value; }
  else if (el.dataset.rmeal) {
    const m = el.dataset.rmeal; d.meals = (d.meals || []).filter(x => x !== m); if (el.checked) d.meals.push(m);
  } else if (el.dataset.rper) { d.per = { ...(d.per || zero()), [el.dataset.rper]: parseFloat(el.value) || 0 }; }
  else return;
  const out = $('#rPer'); if (out) out.innerHTML = macroLine(recipePer(d));
});

// ---------- boot ----------
ensureDefaults();
if (!get('profile:' + ui.pid)) ui.pid = 'me';
render();
sync(false);
let openedOn = today();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  // App left open overnight: move "Today" forward if it was showing the old today.
  if (today() !== openedOn) { if (ui.date === openedOn) ui.date = today(); openedOn = today(); render(); }
  sync(false);
});
setInterval(() => { if (document.visibilityState === 'visible') sync(false); }, 60000);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');

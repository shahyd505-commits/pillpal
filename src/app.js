import * as db from './db.js';
import { icon } from './icons.js';
import { parsePrescription, parseDetails } from './rx-parse.js';
import { status, lastDose, dosesFor, remainingDoses, formatDuration, cycleSummary, isCourseFinished, upcomingDoses, stockInfo, unitsPerDose } from './schedule.js';
import { buildIcs } from './ics.js';
import * as lock from './lock.js';
import { makeReport } from './report.js';

// ---------- state ----------

const state = {
  prescriptions: [],
  medications: [],
  doses: [],
  screen: 'dashboard',
  detailId: null,
  person: 'all',
  drafts: [],
};
const snoozed = new Set(); // prescriptions the user said "Not yet" to this session
const notified = new Set();

const SETTINGS_KEY = 'pillpal-settings';
const settings = Object.assign(
  { theme: 'system', accent: 'teal', size: 'normal', dueSoonMin: 10, lastLabel: '', warnDays: 3, remindAgainMin: 30 },
  JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'),
);
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  for (const k of ['theme', 'accent', 'size']) document.documentElement.dataset[k] = settings[k];
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]').content = dark ? '#0b1312' : getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
}

const DETAIL_FIELDS = [
  ['patient', 'Patient name'], ['age', 'Age'], ['sex', 'Sex'], ['patientId', 'ID / NIC'],
  ['centre', 'Medical centre'], ['doctor', 'Doctor'], ['date', 'Prescription date'], ['diagnosis', 'Diagnosis'],
];

// ---------- helpers ----------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function fmtWhen(ms) {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return `today ${timeFmt.format(d)}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${timeFmt.format(d)}`;
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${timeFmt.format(d)}`;
  return dateTimeFmt.format(d);
}

function toLocalInput(ms) {
  const d = new Date(ms);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
const fromLocalInput = (v) => new Date(v).getTime();

function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { el.classList.remove('show'); action.run(); };
    el.append(b);
  }
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), action ? 6000 : 3000);
}

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Each person gets their own colour, so people with the same initial are easy to tell apart.
const HUES = [172, 30, 280, 215, 340, 130, 250, 5];
function hue(label) {
  const i = people().indexOf(label);
  if (i >= 0) return HUES[i % HUES.length];
  let h = 0;
  for (const c of String(label)) h = (h * 31 + c.charCodeAt(0)) % HUES.length;
  return HUES[h];
}
function avatar(label, size = '') {
  const l = label || '?';
  return `<span class="avatar ${size}" style="--h:${hue(l)}">${esc(l.trim()[0]?.toUpperCase() || '?')}</span>`;
}

function everyText(hours) {
  if (!hours) return '';
  return hours === 24 ? 'Once a day' : hours === 12 ? 'Twice a day' : hours === 8 ? '3 times a day'
    : hours === 6 ? '4 times a day' : hours === 168 ? 'Once a week' : `Every ${hours} h`;
}
function courseText(hours, doses) {
  if (!hours) return '';
  if (!doses) return `${everyText(hours)} · ongoing`;
  const days = Math.round((doses * hours) / 24);
  return `${everyText(hours)} · ${doses} dose${doses === 1 ? '' : 's'}${days >= 1 ? ` (${days} day${days > 1 ? 's' : ''})` : ''}`;
}

const rxById = (id) => state.prescriptions.find((p) => p.id === id);
const medById = (id) => state.medications.find((m) => m.id === id);
const medsOf = (rxId) => state.medications.filter((m) => m.prescriptionId === rxId).sort((a, b) => a.createdAt - b.createdAt);
const activeRx = () => state.prescriptions.filter((p) => p.status !== 'completed').sort((a, b) => a.createdAt - b.createdAt);
const completedRx = () => state.prescriptions.filter((p) => p.status === 'completed').sort((a, b) => b.completedAt - a.completedAt);
const isLocked = (rx) => rx?.status === 'completed';
const people = () => [...new Set(state.prescriptions.map((p) => p.label).filter(Boolean))].sort();
const dueSoonMs = () => Number(settings.dueSoonMin || 10) * 60000;
const allFinished = (rx) => { const meds = medsOf(rx.id); return meds.length > 0 && meds.every((m) => isCourseFinished(m, state.doses)); };

// ---------- loading and migration ----------

async function load() {
  [state.medications, state.doses, state.prescriptions] = await Promise.all(db.STORES.map(db.getAll));
  await migrate();
}

/** Earlier versions stored medicines on their own. Give every medicine a prescription. */
async function migrate() {
  const meds = new Set();
  const rxs = new Set();
  let shared = null;
  for (const m of state.medications) {
    let rx = m.prescriptionId && rxById(m.prescriptionId);
    if (!rx) {
      if (m.status === 'completed') {
        rx = { id: db.newId(), createdAt: m.createdAt || Date.now() };
        state.prescriptions.push(rx);
      } else {
        if (!shared) { shared = { id: db.newId(), createdAt: m.createdAt || Date.now() }; state.prescriptions.push(shared); }
        rx = shared;
      }
      m.prescriptionId = rx.id;
      meds.add(m);
    }
  }
  for (const rx of state.prescriptions) {
    if (rx.status) continue;
    const list = medsOf(rx.id);
    rx.label ||= 'Me';
    rx.details ||= {};
    rx.createdAt ||= rx.addedAt || Date.now();
    if (rx.blob && !rx.fileName) rx.fileName = rx.name;
    if (list.length && list.every((m) => m.status === 'completed')) {
      rx.status = 'completed';
      rx.completedAt = Math.max(...list.map((m) => m.completedAt || 0)) || Date.now();
      rx.summaries = Object.fromEntries(list.map((m) => [m.id, m.summary || cycleSummary(m, state.doses)]));
    } else {
      rx.status = 'active';
    }
    rxs.add(rx);
  }
  for (const m of state.medications) {
    if ('status' in m) {
      delete m.status; delete m.summary; delete m.completedAt; delete m.completedReason;
      meds.add(m);
    }
  }
  for (const m of meds) await db.put('medications', m);
  for (const rx of rxs) await db.put('prescriptions', rx);
}

// ---------- actions ----------

async function logDose(medId, takenAt, source) {
  const med = medById(medId);
  if (isLocked(rxById(med.prescriptionId))) return;
  const dose = { id: db.newId(), medId, takenAt, source };
  await db.put('doses', dose);
  state.doses.push(dose);
  render();
  haptic();
  const card = document.querySelector(`[data-med="${medId}"]`);
  card?.classList.add('just-taken');
  toast(`${med.name}: dose logged ${fmtWhen(takenAt)}`);
  checkCompletion();
}

async function editDoseTime(doseId, takenAt) {
  const dose = state.doses.find((d) => d.id === doseId);
  if (!dose || isLocked(rxById(medById(dose.medId)?.prescriptionId))) return;
  Object.assign(dose, { takenAt, editedAt: Date.now() });
  await db.put('doses', dose);
  render();
  toast('Dose time updated');
}

async function completePrescription(rx) {
  rx.status = 'completed';
  rx.completedAt = Date.now();
  rx.summaries = Object.fromEntries(medsOf(rx.id).map((m) => [m.id, cycleSummary(m, state.doses)]));
  await db.put('prescriptions', rx);
  if (state.screen === 'detail' && state.detailId === rx.id) setScreen('completed');
  else render();
  toast(`${rx.label}'s prescription moved to Completed`);
}

let completing = null;
function askComplete(rx, manual = false) {
  if (anyDialogOpen()) return;
  completing = rx;
  const done = allFinished(rx);
  const meds = medsOf(rx.id);
  $('#complete-title').textContent = done ? 'Prescription finished' : 'Complete this prescription?';
  $('#complete-text').textContent = done
    ? `All ${meds.length} medicine${meds.length > 1 ? 's' : ''} on ${rx.label}'s prescription${rx.details?.centre ? ` from ${rx.details.centre}` : ''} ${meds.length > 1 ? 'have' : 'has'} been taken. Mark it complete?`
    : `Some medicines on ${rx.label}'s prescription still have doses left${meds.some((m) => !m.totalDoses) ? ' or are ongoing' : ''}. Mark it complete anyway?`;
  $('#complete-later').textContent = manual ? 'Cancel' : 'Not yet';
  $('#complete-dialog').showModal();
}

const anyDialogOpen = () => $$('dialog').some((d) => d.open);

function checkCompletion() {
  const rx = activeRx().find((p) => !snoozed.has(p.id) && allFinished(p));
  if (rx) setTimeout(() => askComplete(rx), 400);
}

// ---------- rendering: dashboard ----------

function personFilter(list) {
  const names = [...new Set(list.map((p) => p.label))].sort();
  if (names.length < 2) return '';
  return `<div class="chips">${['all', ...names].map((n) => `
    <button class="chip-btn" data-act="person" data-person="${esc(n)}" aria-pressed="${state.person === n}">
      ${n === 'all' ? 'Everyone' : `${avatar(n, 'xs')}${esc(n)}`}</button>`).join('')}</div>`;
}
const byPerson = (rx) => state.person === 'all' || rx.label === state.person;

function renderDashboard() {
  const el = $('#screen-dashboard');
  const list = activeRx();
  if (!list.length) {
    el.innerHTML = `<div class="empty">
      <div class="empty-art">${icon('pill')}</div>
      <h2>No active prescriptions</h2>
      <p class="muted">Scan a prescription and Pillpal fills in the medicines for you to check, then counts down to every dose.</p>
      <button class="btn primary big" data-act="open-add">Add a prescription</button>
    </div>`;
    return;
  }
  if (state.person !== 'all' && !list.some((p) => p.label === state.person)) state.person = 'all';
  el.innerHTML = `
    <div class="next-card" id="next-card"></div>
    ${lowStockBanner(list)}
    ${personFilter(list)}
    ${list.filter(byPerson).map(rxGroup).join('')}`;
}

function stockOf(med) {
  const rx = rxById(med.prescriptionId);
  return rx && !isLocked(rx) ? stockInfo(med, state.doses, { warnDays: Number(settings.warnDays) || 3 }) : null;
}
const unitWord = (med, n) => {
  const m = /(tablet|tab|capsule|cap|puff|sachet|drop|ml)/i.exec(med.dose || '');
  const w = m ? { tab: 'tablet', cap: 'capsule' }[m[1].toLowerCase()] || m[1].toLowerCase() : 'dose';
  return w === 'ml' ? `${n} ml` : `${n} ${w}${n === 1 ? '' : 's'}`;
};
function stockText(med, st) {
  const n = Math.floor(st.daysLeft ?? 0);
  const days = st.daysLeft === null ? '' : st.daysLeft < 1 ? ' · less than a day' : ` · about ${n} day${n === 1 ? '' : 's'}`;
  return st.out ? 'Out of stock' : `${unitWord(med, Math.round(st.left * 10) / 10)} left${days}`;
}

function lowStockBanner(list) {
  const low = list.filter(byPerson).flatMap((rx) => medsOf(rx.id).map((m) => ({ m, rx, st: stockOf(m) }))).filter((x) => x.st?.low);
  if (!low.length) return '';
  return `<div class="stock-banner" role="status">
    <span class="stock-banner-icon">${icon('package')}</span>
    <div><strong>Running low</strong>
      <ul>${low.map(({ m, rx, st }) => `<li data-med="${m.id}" data-rx="${rx.id}">
        <span>${esc(m.name)} <small>for ${esc(rx.label)} · ${esc(stockText(m, st))}</small></span>
        <button class="btn small-btn" data-act="refill">Refill</button></li>`).join('')}</ul>
    </div></div>`;
}

function rxGroup(rx) {
  const d = rx.details || {};
  const meds = medsOf(rx.id);
  const sub = [d.centre, d.date || shortDate.format(new Date(rx.createdAt))].filter(Boolean).join(' · ');
  return `<article class="rx-group" data-rx="${rx.id}">
    <header class="rx-head">
      <button class="rx-title" data-act="detail">
        ${avatar(rx.label)}
        <span><strong>${esc(rx.label)}</strong><small>${esc(sub)}</small>${d.diagnosis ? `<small class="dx">${esc(d.diagnosis)}</small>` : ''}</span>
      </button>
      <details class="menu">
        <summary aria-label="Prescription options">${icon('ellipsis-vertical')}</summary>
        <div>
          <button data-act="detail">View details</button>
          <button data-act="edit-rx">Edit details</button>
          ${rx.blob ? '<button data-act="file">View prescription file</button>' : ''}
          <button data-act="calendar">Add reminders to calendar</button>
          <button data-act="complete">Mark prescription complete</button>
        </div>
      </details>
    </header>
    ${allFinished(rx) ? '<button class="finish-banner" data-act="complete">All medicines finished · Mark prescription complete</button>' : ''}
    <div class="med-list">${meds.map(medCard).join('')}</div>
  </article>`;
}

function medCard(med) {
  const last = lastDose(med.id, state.doses);
  const left = remainingDoses(med, state.doses);
  const finished = isCourseFinished(med, state.doses);
  const meta = [
    last ? `Last ${fmtWhen(last.takenAt)}` : 'Not started',
    left !== null ? `${left} of ${med.totalDoses} left` : med.endDate ? `Until ${shortDate.format(new Date(med.endDate + 'T00:00'))}` : 'Ongoing',
  ];
  return `<div class="med ${finished ? 'is-finished' : ''}" data-med="${med.id}">
    <div class="med-top">
      <div class="med-name">
        <strong>${esc(med.name)}</strong>
        <small>${esc([med.dose, everyText(med.intervalHours)].filter(Boolean).join(' · '))}</small>
        ${med.notes ? `<small class="note">${esc(med.notes)}</small>` : ''}
      </div>
      <div class="timer" data-timer="${med.id}"></div>
    </div>
    ${left !== null ? `<div class="progress"><span style="width:${Math.round(((med.totalDoses - left) / med.totalDoses) * 100)}%"></span></div>` : ''}
    ${(() => { const st = !finished && stockOf(med); return st ? `<div class="stock-line ${st.low ? 'low' : ''}">${icon('package')}<span>${esc(stockText(med, st))}</span>
      <button class="link" data-act="refill">${st.low ? 'Refill' : 'Add stock'}</button></div>` : ''; })()}
    <div class="med-foot">
      <span class="muted small">${esc(meta.join(' · '))}</span>
      <span class="med-actions">
        <button class="icon-btn" data-act="edit-med" aria-label="Edit ${esc(med.name)}">
          ${icon('pencil')}</button>
        ${finished ? '<span class="badge">Finished</span>' : `
        <button class="btn small-btn" data-act="manual-dose">Enter time</button>
        <button class="btn primary small-btn" data-act="take">Taken now</button>`}
      </span>
    </div>
  </div>`;
}

function tick() {
  const now = Date.now();
  let next = null;
  let overdue = 0;
  for (const rx of activeRx()) {
    for (const med of medsOf(rx.id)) {
      const s = status(med, state.doses, now, dueSoonMs());
      const el = document.querySelector(`[data-timer="${med.id}"]`);
      if (el) {
        el.className = `timer ${s.kind}`;
        el.innerHTML = s.kind === 'start' ? '<b>Start</b><small>first dose</small>'
          : s.kind === 'finished' ? '<b>Done</b><small>course</small>'
          : `<b>${formatDuration(s.ms)}</b><small>${s.kind === 'overdue' ? 'overdue' : `due ${timeFmt.format(new Date(s.dueAt))}`}</small>`;
      }
      if (s.kind === 'overdue' && byPerson(rx)) overdue++;
      if (['waiting', 'due', 'overdue'].includes(s.kind) && byPerson(rx) && (!next || s.dueAt < next.s.dueAt)) next = { med, rx, s };
      if ((s.kind === 'due' || s.kind === 'overdue') && s.dueAt <= now) notifyDue(med, rx, s.dueAt);
    }
  }
  const card = $('#next-card');
  if (card) {
    card.className = `next-card ${next?.s.kind || ''}`;
    card.innerHTML = next
      ? `<small>${icon('alarm-clock')}${next.s.kind === 'overdue' ? 'Overdue' : 'Next dose'}</small>
         <div class="next-main"><b>${next.s.kind === 'overdue' ? `${formatDuration(next.s.ms)} late` : formatDuration(next.s.ms)}</b>
         <span>${esc(next.med.name)} for ${esc(next.rx.label)} · ${esc(fmtWhen(next.s.dueAt))}</span></div>
         ${overdue > 1 ? `<small>${overdue} doses overdue</small>` : ''}`
      : `<small>${icon('alarm-clock')}Next dose</small><div class="next-main"><span>Tap “Taken now” when you take the first dose of each medicine.</span></div>`;
  }
}

// ---------- rendering: history ----------

function renderHistory() {
  const el = $('#screen-history');
  const doses = state.doses
    .filter((d) => { const m = medById(d.medId); const rx = m && rxById(m.prescriptionId); return rx && byPerson(rx); })
    .sort((a, b) => b.takenAt - a.takenAt);
  const filter = personFilter(state.prescriptions);
  if (!doses.length) {
    el.innerHTML = `${filter}<div class="empty"><div class="empty-art">${icon('history')}</div><p class="muted">Every dose you take is recorded here.</p></div>`;
    return;
  }
  const groups = new Map();
  for (const d of doses) {
    const key = dayFmt.format(new Date(d.takenAt));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  el.innerHTML = `${filter}<p class="muted small pad">You can correct dose times while a prescription is active. Completed prescriptions are locked.</p>
    ${[...groups].map(([day, list]) => `
    <div class="card">
      <h3>${esc(day)}</h3>
      <ul class="dose-list">${list.map((d) => {
        const med = medById(d.medId);
        const rx = rxById(med.prescriptionId);
        const locked = isLocked(rx);
        return `<li data-dose="${d.id}">
          <span class="time">${timeFmt.format(new Date(d.takenAt))}</span>
          ${avatar(rx.label, 'xs')}
          <span class="name">${esc(med.name)}<small>${esc(rx.label)}${d.source === 'manual' ? ' · entered' : ''}${d.editedAt ? ' · edited' : ''}</small></span>
          ${locked ? `<span class="lock" title="Completed prescription" aria-label="Locked">${icon('lock')}</span>`
            : `<button class="icon-btn" data-act="edit-dose" aria-label="Change time">
                ${icon('pencil')}</button>`}
        </li>`;
      }).join('')}</ul>
    </div>`).join('')}`;
}

// ---------- rendering: completed and detail ----------

function renderCompleted() {
  const el = $('#screen-completed');
  const list = completedRx();
  if (!list.length) {
    el.innerHTML = `<div class="empty"><div class="empty-art">${icon('clipboard-check')}</div><h2>Nothing completed yet</h2>
      <p class="muted">When a prescription's course ends, mark it complete and it's kept here to look up later.</p></div>`;
    return;
  }
  if (state.person !== 'all' && !list.some((p) => p.label === state.person)) state.person = 'all';
  el.innerHTML = `${personFilter(list)}<ul class="rx-list">${list.filter(byPerson).map((rx) => {
    const d = rx.details || {};
    const meds = medsOf(rx.id);
    const sums = meds.map((m) => rx.summaries?.[m.id] || cycleSummary(m, state.doses));
    const first = Math.min(...sums.map((s) => s.firstDoseAt || Infinity));
    const range = Number.isFinite(first) ? `${shortDate.format(new Date(first))} – ${shortDate.format(new Date(rx.completedAt))}` : shortDate.format(new Date(rx.completedAt));
    return `<li><button class="rx-row" data-act="detail" data-rx="${rx.id}">
      ${avatar(rx.label)}
      <span class="rx-row-main">
        <strong>${esc(rx.label)}${d.diagnosis ? ` · ${esc(d.diagnosis)}` : ''}</strong>
        <small>${esc(meds.map((m) => m.name).join(', '))}</small>
        <small>${esc([d.centre, range].filter(Boolean).join(' · '))}</small>
      </span>
      <span class="chev">${icon('chevron-right')}</span>
    </button></li>`;
  }).join('')}</ul>`;
}

function renderDetail() {
  const el = $('#screen-detail');
  const rx = rxById(state.detailId);
  if (!rx) { state.screen = 'dashboard'; return renderDashboard(); }
  const d = rx.details || {};
  const locked = isLocked(rx);
  const meds = medsOf(rx.id);
  const info = DETAIL_FIELDS.filter(([k]) => d[k]).map(([k, label]) => `<div><dt>${label}</dt><dd>${esc(d[k])}</dd></div>`).join('');
  el.dataset.rx = rx.id;
  el.innerHTML = `
    <div class="detail-head">
      ${avatar(rx.label, 'lg')}
      <div><h2>${esc(rx.label)}</h2>
        <span class="status ${locked ? 'done' : 'active'}">${locked ? `Completed ${shortDate.format(new Date(rx.completedAt))}` : 'Active'}</span></div>
    </div>
    <div class="card">
      <h3>Prescription</h3>
      ${info ? `<dl class="info">${info}</dl>` : '<p class="muted">No patient or medical centre details yet.</p>'}
      <div class="row">
        ${rx.blob ? '<button class="btn small-btn" data-act="file">View prescription file</button>' : ''}
        <button class="btn small-btn" data-act="pdf">${icon('file-down')} Export PDF</button>
        ${locked ? '' : '<button class="btn small-btn" data-act="edit-rx">Edit details</button>'}
      </div>
    </div>
    <h3 class="section-title">Medicines</h3>
    ${meds.map((m) => {
      const s = (locked && rx.summaries?.[m.id]) || cycleSummary(m, state.doses);
      const doses = dosesFor(m.id, state.doses).slice().reverse();
      return `<div class="card med-detail">
        <strong>${esc(m.name)}</strong>
        <small class="muted">${esc([m.dose, courseText(m.intervalHours, m.totalDoses)].filter(Boolean).join(' · '))}</small>
        ${m.notes ? `<small class="note">${esc(m.notes)}</small>` : ''}
        <dl class="stats">
          <div><dt>Doses taken</dt><dd>${s.dosesTaken}${m.totalDoses ? ` of ${m.totalDoses}` : ''}</dd></div>
          <div><dt>Late doses</dt><dd>${s.lateDoses}</dd></div>
          <div><dt>First dose</dt><dd>${s.firstDoseAt ? esc(shortDate.format(new Date(s.firstDoseAt))) : '–'}</dd></div>
          <div><dt>Last dose</dt><dd>${s.lastDoseAt ? esc(shortDate.format(new Date(s.lastDoseAt))) : '–'}</dd></div>
        </dl>
        ${doses.length ? `<details><summary>${doses.length === 1 ? 'The dose' : `All ${doses.length} doses`}</summary>
          <ol class="dose-ol">${doses.map((x) => `<li>${esc(dateTimeFmt.format(new Date(x.takenAt)))}${x.editedAt ? ' <small class="muted">(edited)</small>' : ''}</li>`).join('')}</ol></details>` : ''}
      </div>`;
    }).join('')}
    ${locked ? `<p class="muted small center locked-note">${icon('lock')} Completed prescriptions are kept as a record and can’t be changed.</p>`
      : '<button class="btn primary big wide-btn" data-act="complete">Mark prescription complete</button>'}`;
}

// ---------- rendering: settings ----------

function renderSettings() {
  const el = $('#screen-settings');
  const open = new Set($$('#screen-settings details[open]').map((d) => d.dataset.section));
  const seg = (name, value, options) => `<div class="segmented">${options.map(([v, label]) => `
    <label><input type="radio" name="${name}" value="${v}" ${String(value) === String(v) ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>`;
  const notifyState = !('Notification' in window) ? 'unsupported' : Notification.permission;
  const counts = { active: activeRx().length, completed: completedRx().length, files: state.prescriptions.filter((p) => p.blob).length };
  const section = (key, ico, title, sub, body) => `
    <details class="setting" data-section="${key}" ${open.has(key) ? 'open' : ''}>
      <summary><span class="s-icon">${ico}</span><span class="s-text"><strong>${title}</strong><small>${sub}</small></span><span class="chev">${icon('chevron-right')}</span></summary>
      <div class="setting-body">${body}</div>
    </details>`;
  el.innerHTML = `
    ${section('appearance', icon('palette'), 'Appearance', 'Theme, colour and text size', `
      <p class="label">Theme</p>${seg('theme', settings.theme, [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']])}
      <p class="label">Colour</p>
      <div class="swatches">${['teal', 'blue', 'violet', 'rose', 'amber', 'slate'].map((a) => `
        <label class="swatch" data-accent="${a}" title="${a}"><input type="radio" name="accent" value="${a}" ${settings.accent === a ? 'checked' : ''}><span></span></label>`).join('')}</div>
      <p class="label">Text size</p>${seg('size', settings.size, [['normal', 'Normal'], ['large', 'Large']])}`)}
    ${section('reminders', icon('bell'), 'Reminders & refills', notifyState === 'granted' ? 'Notifications on' : 'Notifications off', `
      ${isIos() && !isStandalone() ? `<div class="hint">${icon('smartphone')}<p>On iPhone, notifications only work after you add Pillpal to your Home Screen: tap <b>Share</b>, then <b>Add to Home Screen</b>, and open it from there.</p></div>` : ''}
      ${notifyState === 'granted' ? '<p class="ok-text">Notifications are on.</p>'
        : notifyState === 'denied' ? '<p class="warn-text">Notifications are blocked in your browser settings.</p>'
        : notifyState === 'unsupported' ? '<p class="muted small">This browser can\'t show notifications here. Calendar reminders below still work.</p>'
        : '<button class="btn" data-act="notify">Turn on notifications</button>'}
      <p class="muted small">Notifications arrive while Pillpal is open or recently used. Phones may pause them once it's fully closed, so for reminders you can count on, also add them to your calendar.</p>
      <p class="label">Remind again if not taken</p>${seg('remindAgainMin', settings.remindAgainMin, [[0, 'Off'], [15, '15 min'], [30, '30 min'], [60, '1 hour']])}
      <p class="label">Mark a dose as "due soon"</p>${seg('dueSoonMin', settings.dueSoonMin, [[5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min']])}
      <p class="label">Calendar reminders</p>
      <p class="muted small">Saves the next two weeks of doses as a calendar file with an alert for each. Your phone's calendar reminds you even when Pillpal is closed. Save it again if you change a dose time.</p>
      <button class="btn" data-act="calendar">${icon('calendar-plus')} Add all doses to calendar</button>
      <p class="label">Warn me when a medicine is running low</p>${seg('warnDays', settings.warnDays, [[2, '2 days'], [3, '3 days'], [5, '5 days'], [7, '7 days']])}
      <p class="muted small">Set how many you have on hand with Edit (pencil) or Add stock on a medicine. Pillpal counts down with each dose.</p>`)}
    ${section('lock', icon('lock-keyhole'), 'App lock', lock.isEnabled() ? `On${lock.bioId() ? ' · Face ID / fingerprint' : ''}` : 'Off', lockSettingsBody())}
    ${section('data', icon('database-backup'), 'Backup & data', `${counts.active} active · ${counts.completed} completed`, `
      <p class="muted small">Everything is stored only in this browser on this device. Nothing is uploaded. Clearing browser data or uninstalling erases it, so save a backup now and then.</p>
      <p class="muted small" id="persist-status"></p>
      <div class="row">
        <button class="btn" data-act="export">Save backup file</button>
        <label class="btn">Restore backup<input id="import" type="file" accept="application/json,.json" hidden></label>
      </div>
      <p class="muted small">${counts.files} prescription file${counts.files === 1 ? '' : 's'} stored.</p>`)}
    ${section('privacy', icon('shield-check'), 'Privacy & about', 'How your data is handled', `
      <ul class="plain">
        <li>No account, no server, no tracking.</li>
        <li>Prescriptions are read by a text reader that runs on this device.</li>
        <li>Completed prescriptions are locked so your records can't change by accident.</li>
      </ul>
      <p class="muted small">Pillpal is a tracking aid, not medical advice. Always follow your doctor's and pharmacist's instructions.</p>`)}
    ${section('danger', icon('triangle-alert'), 'Erase everything', 'The only way to delete data', `
      <p class="muted small">Deletes all prescriptions, medicines, doses, history and files from this device.</p>
      <button class="btn danger-fill" data-act="erase">Erase everything…</button>`)}`;
  db.requestPersistence().then((ok) => { const p = $('#persist-status'); if (p) p.textContent = ok ? 'Storage is protected from automatic clean-up by the browser.' : ''; });
}

// ---------- screens ----------

const TITLES = { dashboard: 'Pillpal', history: 'History', completed: 'Completed', settings: 'Settings', detail: 'Prescription' };

function render() {
  $('#people-list').innerHTML = people().map((p) => `<option value="${esc(p)}">`).join('');
  ({ dashboard: renderDashboard, history: renderHistory, completed: renderCompleted, settings: renderSettings, detail: renderDetail })[state.screen]();
  tick();
}

function subtitleFor(screen) {
  if (screen === 'dashboard') {
    const n = activeRx().length;
    return `${new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}${n ? ` · ${n} active` : ''}`;
  }
  if (screen === 'history') return `${state.doses.length} dose${state.doses.length === 1 ? '' : 's'} recorded`;
  if (screen === 'completed') { const n = completedRx().length; return n ? `${n} prescription${n === 1 ? '' : 's'}` : ''; }
  return '';
}

/** Shows a screen. `anim` picks the transition: 'push' (into details), 'pop' (back) or 'tab'. */
function show(screen, detailId, anim) {
  const run = () => {
    state.screen = screen;
    if (detailId) state.detailId = detailId;
    for (const s of $$('.screen')) s.hidden = s.id !== `screen-${screen}`;
    const navKey = screen === 'detail' ? (isLocked(rxById(state.detailId)) ? 'completed' : 'dashboard') : screen;
    for (const b of $$('.bottomnav button')) b.toggleAttribute('aria-current', b.dataset.screen === navKey);
    const root = document.documentElement;
    root.dataset.screen = screen;
    $('#screen-title').textContent = TITLES[screen];
    $('#large-title-text').textContent = TITLES[screen];
    $('#large-title').hidden = screen === 'detail';
    $('.top-back').hidden = screen !== 'detail';
    $('#add-btn').hidden = screen === 'settings' || screen === 'detail';
    render();
    $('#large-subtitle').textContent = subtitleFor(screen);
    window.scrollTo(0, 0);
    onScroll();
  };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!anim || reduce || !document.startViewTransition || document.hidden) return run();
  document.documentElement.dataset.nav = anim;
  const t = document.startViewTransition(run);
  t.finished.finally(() => { delete document.documentElement.dataset.nav; });
}

// ---------- navigation history ----------
// The phone's Back button or swipe-back closes the open sheet, then returns from details,
// then returns to the dashboard, and only then leaves the app, as native apps do.

const depth = () => history.state?.depth || 0;
let pendingTab = null;
let skipPop = 0;
let afterSkip = null;

function navTo(screen, detailId) {
  if (screen === 'detail') {
    history.pushState({ screen, detailId, depth: depth() + 1 }, '');
    return show(screen, detailId, 'push');
  }
  if (screen === state.screen) return window.scrollTo({ top: 0, behavior: 'smooth' }); // tapping the current tab scrolls to the top
  if (screen === 'dashboard') {
    if (depth() > 0) { pendingTab = 'dashboard'; history.go(-depth()); } else show('dashboard', null, 'tab');
    return;
  }
  if (depth() > 1) { pendingTab = screen; history.go(1 - depth()); return; }
  if (depth() === 1) history.replaceState({ screen, depth: 1 }, '');
  else history.pushState({ screen, depth: 1 }, '');
  show(screen, null, 'tab');
}

function goBack() {
  if (depth() > 0) history.back();
  else show(isLocked(rxById(state.detailId)) ? 'completed' : 'dashboard', null, 'pop');
}

/** For code that changes screen by itself (for example after completing a prescription). */
function setScreen(screen, detailId) {
  const entry = { screen, detailId: detailId || null, depth: screen === 'dashboard' ? 0 : Math.max(1, depth()) };
  if (skipPop) afterSkip = entry; // a sheet is closing; update history once it has
  else if (history.state?.dialog) {
    // Some browsers (Safari) fire a dialog's close event late, so step back past its entry here.
    const d = document.getElementById(history.state.dialog);
    if (d) d.dataset.popping = '1';
    skipPop++;
    afterSkip = entry;
    history.back();
  } else if (screen === 'dashboard' && depth() > 0) { pendingTab = 'dashboard'; history.go(-depth()); return; }
  else history.replaceState(entry, '');
  show(screen, detailId);
}

function onPopState(e) {
  if (skipPop) {
    skipPop--;
    if (!skipPop && afterSkip) {
      const entry = afterSkip;
      afterSkip = null;
      if (entry.screen === 'dashboard' && depth() > 0) { pendingTab = 'dashboard'; history.go(-depth()); }
      else history.replaceState({ ...entry, depth: depth() }, '');
    }
    return;
  }
  if (lock.isLocked()) return;
  const open = $$('dialog[open]').pop();
  if (open) {
    if (open.id === 'reading-dialog') { history.pushState({ ...history.state, dialog: open.id }, ''); return; }
    open.dataset.byBack = '1';
    open.close();
    return;
  }
  if (pendingTab) {
    const t = pendingTab;
    pendingTab = null;
    if (t !== 'dashboard') history.replaceState({ screen: t, depth: 1 }, '');
    return show(t, null, 'tab');
  }
  const st = e.state || { screen: 'dashboard', depth: 0 };
  const wasDetail = state.screen === 'detail';
  show(st.screen || 'dashboard', st.detailId, wasDetail ? 'pop' : 'tab');
}

function setupHistory() {
  history.replaceState({ screen: 'dashboard', depth: 0 }, '');
  window.addEventListener('popstate', onPopState);
  // Every sheet and dialog gets a history entry, so Back closes it.
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    showModal.call(this);
    history.pushState({ ...history.state, dialog: this.id }, '');
  };
  for (const d of $$('dialog')) {
    d.addEventListener('close', () => {
      if (d.dataset.byBack) { delete d.dataset.byBack; return; }
      if (d.dataset.popping) { delete d.dataset.popping; return; }
      if (history.state?.dialog === d.id) { skipPop++; history.back(); }
    });
  }
}

// ---------- native feel ----------

/** A light tap of the phone's vibration motor (Android), or the iOS switch haptic where Safari offers it. */
function haptic() {
  if (navigator.vibrate) { try { navigator.vibrate(12); } catch {} return; }
  const sw = $('#haptic-switch');
  sw?.click();
}

let lastY = 0;
function onScroll() {
  const y = window.scrollY;
  const root = document.documentElement;
  root.classList.toggle('scrolled', y > 4);
  root.classList.toggle('title-collapsed', y > 40 || state.screen === 'detail');
  const atEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 24;
  if (Math.abs(y - lastY) > 8 || y < 60) {
    root.classList.toggle('scrolling-down', y > lastY && y > 60 && !atEnd);
    lastY = y;
  }
}

/** Bottom sheets: a grabber on top, and dragging down closes them. */
function setupSheets() {
  for (const d of $$('dialog.sheet')) {
    const grab = document.createElement('div');
    grab.className = 'grabber';
    grab.setAttribute('aria-hidden', 'true');
    d.prepend(grab);
    let startY = null, lastT = 0, lastDy = 0, v = 0;
    const start = (e) => {
      const head = e.target === grab || e.target.closest('h2') || (e.clientY - d.getBoundingClientRect().top < 44);
      if (!head || e.target.closest('input, select, textarea, button, a, label') || matchMedia('(min-width: 700px)').matches) return;
      startY = e.clientY; lastT = e.timeStamp; lastDy = 0; v = 0;
      d.classList.add('dragging');
      d.setPointerCapture?.(e.pointerId);
    };
    const move = (e) => {
      if (startY === null) return;
      const dy = Math.max(0, e.clientY - startY);
      v = (dy - lastDy) / Math.max(1, e.timeStamp - lastT);
      lastDy = dy; lastT = e.timeStamp;
      d.style.transform = `translateY(${dy}px)`;
    };
    const end = () => {
      if (startY === null) return;
      startY = null;
      d.classList.remove('dragging');
      if (lastDy > 110 || v > 0.6) {
        d.style.transform = `translateY(${d.offsetHeight}px)`;
        setTimeout(() => { d.close(); d.style.transform = ''; }, 180);
      } else d.style.transform = '';
    };
    d.addEventListener('pointerdown', start);
    d.addEventListener('pointermove', move);
    d.addEventListener('pointerup', end);
    d.addEventListener('pointercancel', end);
  }
}

// ---------- add: scanning and review ----------

let draftSeq = 0;
function newDraft(extra = {}) {
  return { key: ++draftSeq, file: null, url: null, text: '', details: {}, meds: [], error: '', label: settings.lastLabel || '', ...extra };
}

async function scanFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  $('#add-sheet').close();
  const dlg = $('#reading-dialog');
  dlg.showModal();
  let reader;
  try { ({ readPrescription: reader } = await import('./ocr.js')); } catch (e) { reader = () => { throw e; }; }
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    $('#reading-file').textContent = files.length > 1 ? `Prescription ${i + 1} of ${files.length}` : (file.name || 'Photo');
    const draft = newDraft({ file, url: URL.createObjectURL(file) });
    try {
      draft.text = await reader(file, (p, label) => {
        $('#reading-progress').value = (i + p) / files.length;
        $('#reading-label').textContent = `${label} · ${Math.round(p * 100)}%`;
      });
    } catch (err) {
      console.error(err);
      draft.error = err.message || 'Could not read this file';
    }
    draft.meds = parsePrescription(draft.text);
    draft.details = parseDetails(draft.text);
    if (draft.details.patient) draft.label = matchPerson(draft.details.patient);
    state.drafts.push(draft);
  }
  dlg.close();
  openReview();
}

/** Reuse an existing label when the patient name matches one. */
function matchPerson(name) {
  const n = name.toLowerCase();
  return people().find((p) => { const q = p.toLowerCase(); return q === n || n.startsWith(q + ' ') || q.startsWith(n + ' '); }) || name.split(' ')[0];
}

function openReview() {
  renderReview();
  if (!$('#review-dialog').open) $('#review-dialog').showModal();
}

function renderReview() {
  const n = state.drafts.length;
  const found = state.drafts.reduce((s, d) => s + d.meds.length, 0);
  $('#review-summary').textContent = n === 1
    ? (found ? `Pillpal found ${found} medicine${found > 1 ? 's' : ''}. Check them against your prescription, say who it's for, then confirm.` : 'Say who this is for and add the medicines.')
    : `${n} prescriptions, ${found} medicines found. Check each one and say who it's for.`;
  const wrap = $('#review-groups');
  wrap.innerHTML = '';
  state.drafts.forEach((d, i) => wrap.append(draftSection(d, i, n)));
  updateConfirm();
}

function draftSection(draft, i, n) {
  const sec = document.createElement('section');
  sec.className = 'draft';
  sec.dataset.key = draft.key;
  const d = draft.details;
  const readBits = [
    d.patient && `Patient: ${d.patient}${d.age ? `, ${d.age}` : ''}${d.sex ? `, ${d.sex}` : ''}${d.patientId ? ` (${d.patientId})` : ''}`,
    d.centre, d.doctor, d.date, d.diagnosis && `Diagnosis: ${d.diagnosis}`,
  ].filter(Boolean);
  sec.innerHTML = `
    <header class="draft-head">
      <h3>${n > 1 ? `Prescription ${i + 1}` : 'Prescription'}</h3>
      ${n > 1 ? '<button type="button" class="link danger-text" data-draft-remove>Don\'t add</button>' : ''}
    </header>
    <div class="draft-top">
      ${draft.file ? `<button type="button" class="thumb" data-draft-view aria-label="View prescription">${draft.file.type === 'application/pdf' ? '<span class="pdf">PDF</span>' : `<img src="${draft.url}" alt="">`}</button>` : ''}
      <label class="for-field">Who is this for?
        <input name="label" list="people-list" required placeholder="e.g. Me, Mum, Ali" value="${esc(draft.label)}" autocomplete="off">
      </label>
    </div>
    ${readBits.length ? `<div class="read-details"><small class="muted">Read from the prescription</small><p>${readBits.map(esc).join('<br>')}</p></div>` : ''}
    <details class="detail-edit"><summary>${readBits.length ? 'Edit these details' : 'Add patient, medical centre and diagnosis'}</summary>
      <div class="two">${DETAIL_FIELDS.map(([k, label]) => `<label>${label}<input data-detail="${k}" value="${esc(d[k] || '')}"></label>`).join('')}</div>
    </details>
    ${draft.file && !draft.meds.length ? `<div class="check-note">
      <strong>Couldn't read any medicines${draft.error ? `: ${esc(draft.error)}` : ''}.</strong>
      The photo may be blurry, dark, tilted or handwritten. Type them below, or tap "Don't add" and try a clearer photo.
      <details><summary>Text Pillpal read</summary><pre>${esc(draft.text.trim() || '(none)')}</pre></details></div>` : ''}
    <h4 class="sub-title">Medicines</h4>
    <ul class="scan-list"></ul>
    <button type="button" class="btn small-btn" data-draft-addmed>+ Add a medicine${draft.meds.length ? ' it missed' : ''}</button>
    <label class="start-choice">First doses
      <select name="start">
        <option value="none">Not taken yet. I'll tap Taken now for each</option>
        <option value="now">Taking them all now</option>
      </select>
    </label>`;
  const list = sec.querySelector('.scan-list');
  for (const m of draft.meds) list.append(medRow(m));
  if (!draft.meds.length) list.append(medRow(null, true));
  sec.querySelector('[name=label]').addEventListener('input', (e) => { draft.label = e.target.value; e.target.classList.remove('needs-check'); });
  for (const inp of sec.querySelectorAll('[data-detail]')) inp.addEventListener('input', () => { draft.details[inp.dataset.detail] = inp.value.trim(); });
  sec.querySelector('[data-draft-addmed]').onclick = () => { const r = medRow(null, true); list.append(r); r.querySelector('[name=name]').focus(); updateConfirm(); };
  sec.querySelector('[data-draft-remove]')?.addEventListener('click', () => { state.drafts = state.drafts.filter((x) => x !== draft); renderReview(); });
  sec.querySelector('[data-draft-view]')?.addEventListener('click', () => showFile(draft.file, draft.file.name || 'Prescription'));
  return sec;
}

function checkList(m) {
  if (!m) return [];
  const words = { name: 'medicine name', strength: 'strength', 'strength unit': 'strength unit (mg, ml…)', timing: 'how often', 'course length': 'course length' };
  return [...new Set([...(m.missing || []), ...(m.unsure || [])].map((k) => words[k] || k))];
}

function medRow(m, editing = false) {
  const li = document.createElement('li');
  li.className = 'scan-item';
  li.dataset.check = checkList(m).join(', ');
  li.innerHTML = `
    <div class="scan-view">
      <input type="checkbox" name="include" checked aria-label="Include this medicine">
      <div class="scan-info">
        <strong data-v="name"></strong>
        <span data-v="dose" class="muted"></span>
        <span data-v="course"></span>
        <span data-v="notes" class="muted small"></span>
        ${m?.readAs ? `<span class="muted small">Read as “${esc(m.readAs)}”, matched to a known medicine name</span>` : ''}
        <span data-v="problem" class="chip warn"></span>
        <span data-v="check" class="chip warn"></span>
      </div>
      <button type="button" class="btn small-btn" data-edit>Edit</button>
    </div>
    <div class="scan-edit" hidden>
      ${m?.source ? `<p class="source-line">Read as: “${esc(m.source.replace(/\n/g, ' / '))}”</p>` : ''}
      <label>Medicine name<input name="name" value="${esc(m?.name || '')}" placeholder="e.g. Amoxicillin"></label>
      <label>Dose<input name="dose" value="${esc(m?.dose || '')}" placeholder="e.g. 1 tablet · 500 mg"></label>
      <div class="two">
        <label>Every (hours)<input name="intervalHours" type="number" min="0.25" step="0.25" value="${m?.intervalHours ?? ''}" placeholder="e.g. 8"></label>
        <label>Total doses<input name="totalDoses" type="number" min="1" step="1" value="${m?.totalDoses ?? ''}" placeholder="Ongoing"></label>
      </div>
      <label>Notes<input name="notes" value="${esc(m?.notes || '')}" placeholder="e.g. after food"></label>
      <label>First dose
        <select name="firstDose">
          <option value="default" selected>Same as the others</option>
          <option value="now">Taking it now</option>
          <option value="at">Already taken at…</option>
          <option value="none">Not taken yet</option>
        </select>
      </label>
      <input name="firstDoseAt" type="datetime-local" hidden value="${toLocalInput(Date.now())}">
      <div class="row end">
        <button type="button" class="link danger-text" data-remove-row>Remove</button>
        <button type="button" class="btn primary small-btn" data-done>Done</button>
      </div>
    </div>`;
  const q = (sel) => li.querySelector(sel);
  const setEditing = (on) => { q('.scan-edit').hidden = !on; q('[data-edit]').hidden = on; };
  q('[data-edit]').onclick = () => { setEditing(true); q('[name=name]').focus(); };
  q('[data-done]').onclick = () => { if (rowProblem(li)) return showRowProblem(li); li.dataset.check = ''; setEditing(false); refreshRow(li); };
  q('[data-remove-row]').onclick = () => { li.remove(); updateConfirm(); };
  q('[name=include]').onchange = () => { li.classList.toggle('excluded', !q('[name=include]').checked); updateConfirm(); };
  q('[name=firstDose]').onchange = (e) => { q('[name=firstDoseAt]').hidden = e.target.value !== 'at'; };
  for (const el of li.querySelectorAll('.scan-edit input')) el.addEventListener('input', () => refreshRow(li));
  refreshRow(li);
  setEditing(editing);
  return li;
}

function rowProblem(li) {
  const v = (n) => li.querySelector(`[name=${n}]`).value.trim();
  const missing = [];
  if (!v('name')) missing.push('name');
  if (!(Number(v('intervalHours')) > 0)) missing.push('how often');
  return missing.length ? `Fill in: ${missing.join(', ')}` : '';
}

function showRowProblem(li) {
  li.querySelector('.scan-edit').hidden = false;
  li.querySelector('[data-edit]').hidden = true;
  const el = ['name', 'intervalHours'].map((n) => li.querySelector(`[name=${n}]`))
    .find((x) => !(x.name === 'name' ? x.value.trim() : Number(x.value) > 0));
  el?.classList.add('needs-check');
  el?.focus();
  li.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function refreshRow(li) {
  const v = (n) => li.querySelector(`[name=${n}]`).value.trim();
  const set = (k, t) => { const el = li.querySelector(`[data-v=${k}]`); el.textContent = t; el.hidden = !t; };
  set('name', v('name') || 'New medicine');
  set('dose', v('dose'));
  set('course', courseText(Number(v('intervalHours')), Number(v('totalDoses'))));
  set('notes', v('notes'));
  const problem = rowProblem(li);
  set('problem', problem ? `${problem}. Tap Edit` : '');
  set('check', !problem && li.dataset.check ? `Please check: ${li.dataset.check}` : '');
  for (const el of li.querySelectorAll('.needs-check')) if (el.value.trim()) el.classList.remove('needs-check');
}

function updateConfirm() {
  const n = $$('#review-groups .scan-item').filter((r) => r.querySelector('[name=include]').checked).length;
  const p = state.drafts.length;
  const btn = $('#review-confirm');
  btn.disabled = !n;
  btn.textContent = !n ? 'Nothing selected' : p > 1 ? `Yes, add ${p} prescriptions` : `Yes, add ${n === 1 ? 'it' : `these ${n}`}`;
}

async function confirmReview() {
  const sections = $$('#review-groups .draft');
  // Validate everything first so nothing is half-saved.
  for (const sec of sections) {
    const label = sec.querySelector('[name=label]');
    const rows = $$('.scan-item', sec).filter((r) => r.querySelector('[name=include]').checked);
    if (rows.length && !label.value.trim()) {
      label.classList.add('needs-check');
      label.focus();
      label.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return toast('Say who this prescription is for');
    }
    const bad = rows.find(rowProblem);
    if (bad) { toast(rowProblem(bad)); return showRowProblem(bad); }
  }
  let added = 0;
  for (const sec of sections) {
    const draft = state.drafts.find((d) => String(d.key) === sec.dataset.key);
    const rows = $$('.scan-item', sec).filter((r) => r.querySelector('[name=include]').checked);
    if (!rows.length) continue;
    const label = sec.querySelector('[name=label]').value.trim();
    const rx = {
      id: db.newId(), label, status: 'active', createdAt: Date.now() + added,
      details: Object.fromEntries(DETAIL_FIELDS.map(([k]) => [k, (draft.details[k] || '').trim()]).filter(([, v]) => v)),
      blob: draft.file || null, type: draft.file?.type || null, fileName: draft.file?.name || null,
    };
    await db.put('prescriptions', rx);
    state.prescriptions.push(rx);
    const startAll = sec.querySelector('[name=start]').value;
    for (const [j, row] of rows.entries()) {
      const v = (n) => row.querySelector(`[name=${n}]`).value.trim();
      const med = {
        id: db.newId(), prescriptionId: rx.id, createdAt: Date.now() + j,
        name: v('name'), dose: v('dose'), intervalHours: Number(v('intervalHours')),
        totalDoses: v('totalDoses') ? Number(v('totalDoses')) : null, endDate: null, notes: v('notes'),
      };
      await db.put('medications', med);
      state.medications.push(med);
      const first = v('firstDose') === 'default' ? startAll : v('firstDose');
      const at = first === 'now' ? Date.now() : first === 'at' && v('firstDoseAt') ? fromLocalInput(v('firstDoseAt')) : null;
      if (at) {
        const dose = { id: db.newId(), medId: med.id, takenAt: at, source: first === 'now' ? 'button' : 'manual' };
        await db.put('doses', dose);
        state.doses.push(dose);
      }
    }
    settings.lastLabel = label;
    added++;
  }
  saveSettings();
  for (const d of state.drafts) if (d.url) URL.revokeObjectURL(d.url);
  state.drafts = [];
  $('#review-dialog').close();
  state.person = 'all';
  setScreen('dashboard');
  toast(`Added ${added} prescription${added > 1 ? 's' : ''}`);
}

// ---------- edit dialogs ----------

function openMedEdit(med) {
  const f = $('#med-form');
  f.elements.id.value = med.id;
  f.elements.name.value = med.name;
  f.elements.dose.value = med.dose || '';
  f.elements.intervalHours.value = med.intervalHours;
  f.elements.totalDoses.value = med.totalDoses || '';
  f.elements.notes.value = med.notes || '';
  const st = stockInfo(med, state.doses);
  f.elements.stock.value = st ? Math.round(st.left * 10) / 10 : '';
  f.elements.stock.dataset.was = f.elements.stock.value;
  f.elements.perDose.value = med.perDose || '';
  f.elements.perDose.placeholder = String(unitsPerDose({ dose: med.dose }));
  $('#med-dialog').showModal();
}

function openRxEdit(rx) {
  const f = $('#rx-edit-form');
  f.elements.id.value = rx.id;
  f.elements.label.value = rx.label;
  $('.detail-fields', f).innerHTML = `<div class="two">${DETAIL_FIELDS.map(([k, label]) => `<label>${label}<input name="d-${k}" value="${esc(rx.details?.[k] || '')}"></label>`).join('')}</div>`;
  $('#rx-edit-dialog').showModal();
}

function openDoseDialog(med, dose) {
  const f = $('#dose-form');
  f.elements.medId.value = med.id;
  f.elements.doseId.value = dose?.id || '';
  f.elements.takenAt.value = toLocalInput(dose?.takenAt || Date.now());
  f.elements.takenAt.max = toLocalInput(Date.now() + 60000);
  $('#dose-title').textContent = dose ? 'Change dose time' : 'Log a dose';
  $('#dose-med').textContent = `${med.name}${med.dose ? ' · ' + med.dose : ''} · ${rxById(med.prescriptionId).label}`;
  $('#dose-dialog').showModal();
}

let fileUrl;
function showFile(blob, name) {
  if (!blob) return;
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(blob);
  $('#file-title').textContent = name || 'Prescription';
  $('#file-body').innerHTML = blob.type === 'application/pdf'
    ? `<p><a class="btn" href="${fileUrl}" target="_blank" rel="noopener">Open PDF</a></p>`
    : `<img src="${fileUrl}" alt="Prescription">`;
  $('#file-dialog').showModal();
}

// ---------- reminders ----------

async function notify(key, title, body, data = {}) {
  if (notified.has(key)) return;
  notified.add(key);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  // With the app lock on, keep medicine names off the lock screen.
  if (lock.isEnabled()) { title = 'Pillpal'; body = data.kind === 'stock' ? 'A medicine is running low' : 'A dose is due'; }
  const opts = { body, tag: key, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data };
  if (data.kind === 'dose' && !lock.isEnabled()) opts.actions = [{ action: 'take', title: 'Taken now' }];
  const reg = await navigator.serviceWorker?.getRegistration();
  if (reg) reg.showNotification(title, opts);
  else new Notification(title, opts);
}

function notifyDue(med, rx, dueAt) {
  const late = Date.now() - dueAt;
  const again = Number(settings.remindAgainMin) * 60000;
  const body = `${rx.label}${med.dose ? ' · ' + med.dose : ''} · due ${fmtWhen(dueAt)}`;
  if (!(again && late >= again)) notify(`${med.id}:${dueAt}`, `Time for ${med.name}`, body, { kind: 'dose', medId: med.id, dueAt });
  else notify(`${med.id}:${dueAt}:again`, `Still due: ${med.name}`, body, { kind: 'dose', medId: med.id, dueAt });
}

function checkStockAlerts() {
  const day = new Date().toDateString();
  for (const rx of activeRx()) for (const m of medsOf(rx.id)) {
    const st = stockOf(m);
    if (st?.low) notify(`stock:${m.id}:${day}`, `${m.name} is running low`, `${rx.label} · ${stockText(m, st)}`, { kind: 'stock', medId: m.id });
  }
}

/** Calendar file with an alert for each upcoming dose, so reminders work even when the app is closed. */
function exportCalendar(rxs) {
  const events = [];
  for (const rx of rxs) for (const m of medsOf(rx.id)) {
    for (const t of upcomingDoses(m, state.doses)) {
      events.push({ uid: `${m.id}-${t}@pillpal`, start: t, title: `${m.name} for ${rx.label}`, description: [m.dose, m.notes].filter(Boolean).join(' · ') });
    }
  }
  if (!events.length) return toast('No upcoming doses yet. Log the first dose of each medicine, then try again.');
  download(new Blob([buildIcs(events)], { type: 'text/calendar' }), `pillpal-doses-${new Date().toISOString().slice(0, 10)}.ics`);
  toast(`${events.length} dose reminder${events.length === 1 ? '' : 's'} saved for your calendar`);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function exportPdf(rx) {
  if (!rx) return;
  toast('Making PDF…');
  const d = rx.details || {};
  const locked = isLocked(rx);
  const data = {
    label: rx.label,
    status: locked ? `Completed ${shortDate.format(new Date(rx.completedAt))}` : 'Active prescription',
    details: DETAIL_FIELDS.filter(([k]) => d[k]).map(([k, label]) => [label, d[k]]),
    medicines: medsOf(rx.id).map((m) => {
      const st = (locked && rx.summaries?.[m.id]) || cycleSummary(m, state.doses);
      return {
        name: m.name,
        line: [m.dose, courseText(m.intervalHours, m.totalDoses)].filter(Boolean).join(' · '),
        notes: m.notes || '',
        stats: [
          ['Doses taken', `${st.dosesTaken}${m.totalDoses ? ` of ${m.totalDoses}` : ''}`],
          ['Late doses', st.lateDoses],
          ['First dose', st.firstDoseAt ? shortDate.format(new Date(st.firstDoseAt)) : '–'],
          ['Last dose', st.lastDoseAt ? shortDate.format(new Date(st.lastDoseAt)) : '–'],
        ],
        doses: dosesFor(m.id, state.doses).slice().reverse().map((x) => dateTimeFmt.format(new Date(x.takenAt))),
      };
    }),
    generated: dateTimeFmt.format(new Date()),
  };
  // The PDF's built-in font has no narrow spaces, which some locales put in times.
  const clean = (v) => (typeof v === 'string' ? v.replace(/[\u202f\u00a0\u2009]/g, ' ') : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
  try {
    const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
    const rgb = /^#([0-9a-f]{6})$/i.test(brand) ? [0, 2, 4].map((i) => parseInt(brand.slice(1 + i, 3 + i), 16)) : undefined;
    const blob = await makeReport(clean(data), rgb);
    const name = `Pillpal ${rx.label} ${d.date || shortDate.format(new Date(rx.createdAt))}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
    const file = new File([blob], name, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] }) && (isIos() || matchMedia('(pointer: coarse)').matches)) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (err) { if (err.name === 'AbortError') return; }
    }
    download(blob, name);
    toast('PDF saved');
  } catch (err) {
    toast(`Could not make the PDF: ${err.message}`);
  }
}

let refillMed = null;
function openRefill(med) {
  refillMed = med;
  const st = stockInfo(med, state.doses);
  $('#refill-title').textContent = `Refill ${med.name}`;
  $('#refill-now').textContent = st ? `You have ${unitWord(med, Math.round(st.left * 10) / 10)} left.` : 'How many do you have now?';
  const f = $('#refill-form');
  f.reset();
  f.elements.mode.value = st ? 'add' : 'set';
  f.querySelector('.refill-mode').hidden = !st;
  $('#refill-dialog').showModal();
}

// ---------- app lock ----------

function lockSettingsBody() {
  if (!lock.isEnabled()) {
    return `<p class="muted small">Ask for a PIN, or Face ID / fingerprint where your phone has it, each time Pillpal opens.</p>
      <button class="btn" data-act="lock-setup">${icon('lock-keyhole')} Set up a PIN</button>
      <p class="muted small">The lock keeps others from opening Pillpal on your phone. If you forget the PIN, the only way back in is to erase everything.</p>`;
  }
  return `<p class="ok-text">App lock is on.</p>
    <p class="label">Lock again after leaving the app</p>${'<div class="segmented">' + [[0, 'Right away'], [60, '1 min'], [300, '5 min'], [900, '15 min']].map(([v, l]) => `
      <label><input type="radio" name="lockAfter" value="${v}" ${lock.lockAfter() === v ? 'checked' : ''}><span>${l}</span></label>`).join('') + '</div>'}
    <p class="label">Face ID / fingerprint</p>
    <div id="bio-row">${lock.bioId()
      ? `<p class="muted small">On. You can still use your PIN.</p><button class="btn small-btn" data-act="lock-bio-off">Turn off</button>`
      : `<button class="btn small-btn" data-act="lock-bio-on">${icon('scan-face')} Use Face ID / fingerprint</button>`}</div>
    <p class="muted small">With the lock on, notifications don't show medicine names.</p>
    <div class="row"><button class="btn small-btn" data-act="lock-change">Change PIN</button><button class="btn small-btn" data-act="lock-off">Turn off app lock</button></div>`;
}

let pinMode = null;
function openPin(mode) {
  pinMode = mode;
  const f = $('#pin-form');
  f.reset();
  const show = (id, on) => { $(id).hidden = !on; $(id).querySelector('input').required = on; };
  show('#pin-current-wrap', mode !== 'setup');
  show('#pin-new-wrap', mode !== 'off');
  show('#pin-confirm-wrap', mode !== 'off');
  $('#pin-title').textContent = { setup: 'Set up a PIN', change: 'Change PIN', off: 'Turn off app lock' }[mode];
  $('#pin-text').textContent = mode === 'off' ? 'Enter your PIN to turn the lock off.' : 'Use 4 to 8 digits. You\'ll enter it each time Pillpal opens.';
  $('#pin-ok').textContent = mode === 'off' ? 'Turn off' : 'Save PIN';
  $('#pin-error').textContent = '';
  $('#pin-dialog').showModal();
}
const lockSetup = () => openPin('setup');
const lockChangePin = () => openPin('change');
const lockTurnOff = () => openPin('off');

async function pinSubmit(e) {
  e.preventDefault();
  const f = e.target.elements;
  const err = (m) => { $('#pin-error').textContent = m; };
  if (pinMode !== 'setup' && !(await lock.checkPin(f.current.value))) return err('That PIN is not right.');
  if (pinMode === 'off') {
    lock.reset();
    $('#pin-dialog').close();
    render();
    return toast('App lock turned off');
  }
  if (!/^\d{4,8}$/.test(f.pin.value)) return err('Use 4 to 8 digits.');
  if (f.pin.value !== f.confirm.value) return err('The two PINs don\'t match.');
  await lock.setPin(f.pin.value);
  $('#pin-dialog').close();
  render();
  toast(pinMode === 'setup' ? 'App lock is on' : 'PIN changed');
  if (pinMode === 'setup' && await lock.bioAvailable()) {
    $('#bio-row')?.scrollIntoView({ block: 'center' });
  }
}

async function lockBioOn() {
  if (!(await lock.bioAvailable())) return toast('This phone or browser doesn\'t offer Face ID or fingerprint unlock here');
  try {
    lock.setBio(await lock.registerBio());
    toast('Face ID / fingerprint unlock is on');
  } catch {
    toast('Face ID / fingerprint setup was cancelled');
  }
  render();
}

// ---------- events ----------

function bind() {
  // Opening a dialog focuses its title rather than the first button, so Safari doesn't draw a focus ring on Cancel.
  for (const d of $$('dialog')) { const h = d.querySelector('h2'); if (h) { h.tabIndex = -1; h.autofocus = true; } }
  for (const b of $$('.bottomnav button')) {
    b.onclick = () => {
      const root = document.documentElement;
      // A minimised iOS tab bar expands on tap first, as on iPhone.
      if (root.classList.contains('scrolling-down') && root.dataset.platform === 'ios') { root.classList.remove('scrolling-down'); return; }
      haptic();
      navTo(b.dataset.screen);
    };
  }
  setupHistory();
  setupSheets();
  window.addEventListener('scroll', onScroll, { passive: true });
  $('#add-btn').onclick = () => $('#add-sheet').showModal();
  for (const d of $$('dialog')) {
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]') || (e.target === d && d.classList.contains('sheet'))) d.close();
    });
  }
  $('#reading-dialog').addEventListener('cancel', (e) => e.preventDefault());
  $('#review-dialog').addEventListener('close', () => { state.drafts = []; });

  for (const id of ['#scan-camera', '#scan-files']) {
    $(id).onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; state.drafts = []; scanFiles(files); };
  }
  $('#review-more').onchange = (e) => { const files = [...e.target.files]; e.target.value = ''; scanFiles(files); };
  $('#review-form').addEventListener('submit', (e) => { e.preventDefault(); confirmReview(); });

  $('#med-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const med = medById(f.id.value);
    if (!med || isLocked(rxById(med.prescriptionId))) return;
    Object.assign(med, {
      name: f.name.value.trim(), dose: f.dose.value.trim(), intervalHours: Number(f.intervalHours.value),
      totalDoses: f.totalDoses.value ? Number(f.totalDoses.value) : null, notes: f.notes.value.trim(),
      perDose: f.perDose.value ? Number(f.perDose.value) : null,
    });
    if (f.stock.value === '') { delete med.stock; delete med.stockSetAt; }
    else if (f.stock.value !== f.stock.dataset.was) Object.assign(med, { stock: Number(f.stock.value), stockSetAt: Date.now() });
    await db.put('medications', med);
    $('#med-dialog').close();
    render();
    checkCompletion();
  });

  $('#rx-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const rx = rxById(f.id.value);
    if (!rx || isLocked(rx)) return;
    rx.label = f.label.value.trim() || rx.label;
    rx.details = Object.fromEntries(DETAIL_FIELDS.map(([k]) => [k, f[`d-${k}`].value.trim()]).filter(([, v]) => v));
    await db.put('prescriptions', rx);
    $('#rx-edit-dialog').close();
    render();
  });

  $('#dose-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const at = fromLocalInput(f.takenAt.value);
    if (at > Date.now() + 60000) return toast('Dose time cannot be in the future');
    $('#dose-dialog').close();
    if (f.doseId.value) await editDoseTime(f.doseId.value, at);
    else await logDose(f.medId.value, at, 'manual');
  });

  $('#complete-yes').onclick = async () => { const rx = completing; completing = null; $('#complete-dialog').close(); if (rx) await completePrescription(rx); };
  $('#complete-later').onclick = () => { if (completing) snoozed.add(completing.id); completing = null; $('#complete-dialog').close(); };
  $('#complete-dialog').addEventListener('cancel', () => { if (completing) snoozed.add(completing.id); completing = null; });

  $('#pin-form').addEventListener('submit', pinSubmit);

  $('#refill-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const med = refillMed;
    const n = Number(f.amount.value);
    if (!med || !(n >= 0) || isLocked(rxById(med.prescriptionId))) return;
    const st = stockInfo(med, state.doses);
    const total = f.mode.value === 'add' && st ? st.left + n : n;
    Object.assign(med, { stock: Math.round(total * 100) / 100, stockSetAt: Date.now() });
    await db.put('medications', med);
    $('#refill-dialog').close();
    render();
    toast(`${med.name}: ${unitWord(med, Math.round(total * 10) / 10)} on hand`);
  });

  // A dose logged from a notification's "Taken now" button is saved by the service worker.
  navigator.serviceWorker?.addEventListener('message', async (e) => {
    if (e.data?.type === 'dose-logged') { await load(); render(); toast('Dose logged from the notification'); checkCompletion(); }
  });

  $('#erase-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (e.target.elements.confirm.value.trim().toUpperCase() !== 'ERASE') return toast('Type ERASE to confirm');
    for (const s of db.STORES) await db.clear(s);
    lock.reset();
    await load();
    $('#erase-dialog').close();
    setScreen('dashboard');
    toast('All data erased');
  });

  document.body.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.closest('#screen-settings') && t.type === 'radio') {
      if (t.name === 'lockAfter') { lock.setAfter(Number(t.value)); return; }
      settings[t.name] = ['dueSoonMin', 'warnDays', 'remindAgainMin'].includes(t.name) ? Number(t.value) : t.value;
      saveSettings();
      if (t.name === 'dueSoonMin') tick();
      if (t.name === 'warnDays') render();
    }
    if (t.id === 'import') {
      const file = t.files[0];
      t.value = '';
      if (!file || !confirm('Restoring replaces everything currently in Pillpal on this device. Continue?')) return;
      try {
        await db.importBackup(JSON.parse(await file.text()));
        await load();
        render();
        toast('Backup restored');
      } catch (err) { toast(`Could not restore: ${err.message}`); }
    }
  });

  document.body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    btn.closest('details.menu')?.removeAttribute('open');
    const rxEl = btn.closest('[data-rx]');
    const rx = rxEl ? rxById(rxEl.dataset.rx) : null;
    const medEl = btn.closest('[data-med]');
    const med = medEl ? medById(medEl.dataset.med) : null;
    switch (btn.dataset.act) {
      case 'open-add': return $('#add-sheet').showModal();
      case 'manual': $('#add-sheet').close(); state.drafts = [newDraft()]; return openReview();
      case 'review-add-manual': state.drafts.push(newDraft()); return renderReview();
      case 'person': state.person = btn.dataset.person; return render();
      case 'take': btn.classList.add('pressed-done'); return logDose(med.id, Date.now(), 'button');
      case 'manual-dose': return openDoseDialog(med);
      case 'edit-med': return isLocked(rx) ? null : openMedEdit(med);
      case 'edit-dose': {
        const dose = state.doses.find((d) => d.id === btn.closest('[data-dose]').dataset.dose);
        return openDoseDialog(medById(dose.medId), dose);
      }
      case 'detail': return navTo('detail', rx.id);
      case 'back': return goBack();
      case 'edit-rx': return isLocked(rx) ? null : openRxEdit(rx);
      case 'file': return showFile(rx.blob, rx.fileName || 'Prescription');
      case 'complete': return askComplete(rx, true);
      case 'refill': return openRefill(med);
      case 'calendar': return exportCalendar(rx ? [rx] : activeRx());
      case 'pdf': return exportPdf(rx);
      case 'lock-setup': return lockSetup();
      case 'lock-change': return lockChangePin();
      case 'lock-off': return lockTurnOff();
      case 'lock-bio-on': return lockBioOn();
      case 'lock-bio-off': lock.setBio(null); toast('Face ID / fingerprint unlock turned off'); return render();
      case 'notify': if ('Notification' in window) await Notification.requestPermission(); return render();
      case 'export': {
        const data = await db.exportBackup();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
        a.download = `pillpal-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return;
      }
      case 'erase': $('#erase-form').reset(); return $('#erase-dialog').showModal();
    }
  });

  // Close an open ⋯ menu when tapping elsewhere.
  document.addEventListener('click', (e) => { for (const m of $$('details.menu[open]')) if (!m.contains(e.target)) m.removeAttribute('open'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); checkCompletion(); } });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', saveSettings);
}

async function main() {
  saveSettings();
  lock.init({ onErase: () => { $('#erase-form').reset(); $('#erase-dialog').showModal(); } });
  bind();
  await load();
  setScreen('dashboard');
  setInterval(tick, 1000);
  setInterval(() => { checkCompletion(); checkStockAlerts(); }, 60000);
  checkStockAlerts();
  checkCompletion();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

main();

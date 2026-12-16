import * as db from './db.js';
import { parsePrescription } from './rx-parse.js';
import { status, nextDueAt, lastDose, dosesFor, remainingDoses, formatDuration, cycleSummary, isCourseFinished } from './schedule.js';

const state = { medications: [], doses: [], prescriptions: [], tab: 'today' };
const $ = (sel, root = document) => root.querySelector(sel);
const notified = new Set(); // "medId:dueAt" pairs already notified this session

// ---------- helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function fmtWhen(ms) {
  const d = new Date(ms);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? `today ${timeFmt.format(d)}` : dateTimeFmt.format(d);
}

/** Value for <input type="datetime-local"> in local time. */
function toLocalInput(ms) {
  const d = new Date(ms);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function fromLocalInput(value) {
  return new Date(value).getTime();
}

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

async function load() {
  [state.medications, state.doses, state.prescriptions] = await Promise.all(db.STORES.map(db.getAll));
}

const activeMeds = () => state.medications.filter((m) => m.status !== 'completed').sort((a, b) => a.createdAt - b.createdAt);
const completedMeds = () => state.medications.filter((m) => m.status === 'completed').sort((a, b) => b.completedAt - a.completedAt);
const medById = (id) => state.medications.find((m) => m.id === id);

function scheduleText(med) {
  const every = med.intervalHours === 24 ? 'once a day' : `every ${med.intervalHours} h`;
  return [med.dose, every].filter(Boolean).join(' · ');
}

// ---------- actions ----------

async function logDose(medId, takenAt, source) {
  const dose = { id: db.newId(), medId, takenAt, source };
  await db.put('doses', dose);
  state.doses.push(dose);
  const med = medById(medId);
  const finished = isCourseFinished(med, state.doses);
  if (finished) await completeCycle(med, 'Course finished');
  render();
  toast(`${med.name}: dose logged ${fmtWhen(takenAt)}${finished ? '. Course complete.' : ''}`, {
    label: 'Undo',
    run: () => deleteDose(dose.id, true),
  });
}

async function deleteDose(id, reopen = false) {
  const dose = state.doses.find((d) => d.id === id);
  if (!dose) return;
  await db.remove('doses', id);
  state.doses = state.doses.filter((d) => d.id !== id);
  const med = medById(dose.medId);
  // Undoing the dose that finished a course puts it back on the active list.
  if (reopen && med?.status === 'completed' && !isCourseFinished(med, state.doses)) {
    Object.assign(med, { status: 'active', completedAt: null, summary: null, completedReason: null });
    await db.put('medications', med);
  }
  render();
}

async function completeCycle(med, reason) {
  Object.assign(med, { status: 'completed', completedAt: Date.now(), completedReason: reason, summary: cycleSummary(med, state.doses) });
  await db.put('medications', med);
}

async function restartCycle(med) {
  const copy = {
    ...med,
    id: db.newId(),
    status: 'active',
    createdAt: Date.now(),
    completedAt: null,
    completedReason: null,
    summary: null,
    endDate: null,
  };
  if (med.endDate) copy.totalDoses = med.summary?.dosesTaken || null;
  await db.put('medications', copy);
  state.medications.push(copy);
  setTab('today');
  toast(`${med.name} started again as a new course`);
}

async function deleteMedication(med) {
  if (!confirm(`Delete ${med.name} and all of its dose history?`)) return;
  for (const d of dosesFor(med.id, state.doses)) await db.remove('doses', d.id);
  await db.remove('medications', med.id);
  state.doses = state.doses.filter((d) => d.medId !== med.id);
  state.medications = state.medications.filter((m) => m.id !== med.id);
  render();
}

// ---------- rendering ----------

function renderToday() {
  const meds = activeMeds();
  const el = $('#tab-today');
  if (!meds.length) {
    el.innerHTML = `<div class="empty">
      <p><strong>No active medications.</strong></p>
      <p class="muted">Scan a prescription and Pillpal will fill in the medicines for you to check, then count down to each next dose.</p>
      <div class="row center"><button class="btn primary" data-act="scan">Scan prescription</button><button class="btn" data-act="add">Add manually</button></div>
    </div>`;
    return;
  }
  el.innerHTML = meds.map(medCard).join('');
}

function medCard(med) {
  const last = lastDose(med.id, state.doses);
  const left = remainingDoses(med, state.doses);
  const rx = med.prescriptionId ? state.prescriptions.find((p) => p.id === med.prescriptionId) : null;
  const meta = [
    last ? `Last taken ${fmtWhen(last.takenAt)}` : 'No doses yet',
    left !== null ? `${left} of ${med.totalDoses} doses left` : med.endDate ? `Until ${shortDate.format(new Date(med.endDate + 'T00:00'))}` : 'Ongoing',
  ];
  return `<article class="card med" data-med="${med.id}">
    <div class="med-head">
      <div>
        <h2>${esc(med.name)}</h2>
        <p class="muted">${esc(scheduleText(med))}</p>
      </div>
      <details class="menu">
        <summary aria-label="More options">⋯</summary>
        <div>
          <button data-act="edit">Edit</button>
          ${rx ? '<button data-act="rx">View prescription</button>' : ''}
          <button data-act="complete">Mark course complete</button>
          <button data-act="delete" class="danger-text">Delete</button>
        </div>
      </details>
    </div>
    <div class="timer" data-timer="${med.id}"></div>
    ${med.notes ? `<p class="notes">${esc(med.notes)}</p>` : ''}
    <p class="meta">${meta.map(esc).join(' · ')}</p>
    <div class="row">
      <button class="btn primary big" data-act="take">Taken now</button>
      <button class="btn" data-act="manual">Enter time</button>
    </div>
  </article>`;
}

/** Updates countdowns every second without re-rendering the cards. */
function tick() {
  const now = Date.now();
  for (const med of activeMeds()) {
    const s = status(med, state.doses, now);
    const el = document.querySelector(`[data-timer="${med.id}"]`);
    if (el) {
      el.className = `timer ${s.kind}`;
      if (s.kind === 'start') el.innerHTML = `<span class="label">Take your first dose</span>`;
      else if (s.kind === 'finished') el.innerHTML = `<span class="label">Course finished</span>`;
      else {
        const label = s.kind === 'overdue' ? 'Overdue by' : 'Next dose in';
        el.innerHTML = `<span class="label">${label}</span><span class="count">${formatDuration(s.ms)}</span><span class="due">Due ${fmtWhen(s.dueAt)}</span>`;
      }
    }
    if ((s.kind === 'due' || s.kind === 'overdue') && s.dueAt <= now) notifyDue(med, s.dueAt);
    if (s.kind === 'finished') completeCycle(med, 'Course end date reached').then(render);
  }
}

function renderHistory() {
  const el = $('#tab-history');
  const doses = state.doses.slice().sort((a, b) => b.takenAt - a.takenAt);
  if (!doses.length) {
    el.innerHTML = `<div class="empty"><p class="muted">Doses you take will be listed here.</p></div>`;
    return;
  }
  const groups = new Map();
  for (const d of doses) {
    const key = dayFmt.format(new Date(d.takenAt));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  el.innerHTML = [...groups].map(([day, list]) => `
    <div class="card">
      <h3>${esc(day)}</h3>
      <ul class="dose-list">${list.map((d) => {
        const med = medById(d.medId);
        return `<li>
          <span class="time">${timeFmt.format(new Date(d.takenAt))}</span>
          <span class="name">${esc(med?.name || 'Deleted medication')}${med?.dose ? ` <span class="muted">${esc(med.dose)}</span>` : ''}</span>
          ${d.source === 'manual' ? '<span class="tag">entered</span>' : ''}
          ${med?.status === 'completed' ? '<span class="tag">completed course</span>' : ''}
          <button class="icon-btn" data-del-dose="${d.id}" aria-label="Delete this dose">✕</button>
        </li>`;
      }).join('')}</ul>
    </div>`).join('');
}

function renderCycles() {
  const el = $('#tab-cycles');
  const meds = completedMeds();
  if (!meds.length) {
    el.innerHTML = `<div class="empty"><p class="muted">When a course of medication ends, it is saved here so you can look it up later.</p></div>`;
    return;
  }
  el.innerHTML = meds.map((med) => {
    const s = med.summary || cycleSummary(med, state.doses);
    const doses = dosesFor(med.id, state.doses).slice().reverse();
    const range = s.firstDoseAt ? `${shortDate.format(new Date(s.firstDoseAt))} to ${shortDate.format(new Date(s.lastDoseAt))}` : 'No doses recorded';
    const rx = med.prescriptionId && state.prescriptions.find((p) => p.id === med.prescriptionId);
    return `<article class="card cycle" data-med="${med.id}">
      <h2>${esc(med.name)}</h2>
      <p class="muted">${esc(scheduleText(med))}</p>
      <dl class="stats">
        <div><dt>Dates</dt><dd>${esc(range)}</dd></div>
        <div><dt>Doses taken</dt><dd>${s.dosesTaken}${s.plannedDoses ? ` of ${s.plannedDoses}` : ''}</dd></div>
        <div><dt>Late doses</dt><dd>${s.lateDoses}</dd></div>
        <div><dt>Ended</dt><dd>${esc(med.completedReason || 'Marked complete')}</dd></div>
      </dl>
      ${med.notes ? `<p class="notes">${esc(med.notes)}</p>` : ''}
      <details><summary>All doses</summary>
        <ol class="dose-list numbered">${doses.map((d) => `<li>${esc(dateTimeFmt.format(new Date(d.takenAt)))}</li>`).join('')}</ol>
      </details>
      <div class="row">
        ${rx ? '<button class="btn" data-act="rx">View prescription</button>' : ''}
        <button class="btn" data-act="restart">Start again</button>
        <button class="btn danger" data-act="delete">Delete</button>
      </div>
    </article>`;
  }).join('');
}

function renderPrescriptions() {
  const el = $('#prescription-list');
  if (!state.prescriptions.length) {
    el.innerHTML = '<p class="muted">No prescriptions uploaded yet.</p>';
    return;
  }
  el.innerHTML = `<ul class="rx-list">${state.prescriptions.sort((a, b) => b.addedAt - a.addedAt).map((p) => {
    const used = state.medications.filter((m) => m.prescriptionId === p.id).map((m) => m.name);
    return `<li data-rx="${p.id}">
      <button class="link" data-act="view-rx">${esc(p.name)}</button>
      <span class="muted">${esc(shortDate.format(new Date(p.addedAt)))}${used.length ? ' · ' + esc(used.join(', ')) : ''}</span>
      <button class="icon-btn" data-act="del-rx" aria-label="Delete prescription">✕</button>
    </li>`;
  }).join('')}</ul>`;
}

function render() {
  renderToday();
  renderHistory();
  renderCycles();
  renderPrescriptions();
  tick();
}

function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll('[role=tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const p of document.querySelectorAll('.tab-panel')) p.hidden = p.id !== `tab-${tab}`;
  render();
}

// ---------- dialogs ----------

function openMedDialog(med) {
  const form = $('#med-form');
  form.reset();
  const sel = form.prescriptionId;
  sel.innerHTML = '<option value="">None</option>' + state.prescriptions
    .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  $('#med-dialog-title').textContent = med ? `Edit ${med.name}` : 'Add medication';
  $('#first-dose-fields').hidden = !!med;
  form.firstDoseAt.value = toLocalInput(Date.now());
  if (med) {
    form.id.value = med.id;
    form.name.value = med.name;
    form.dose.value = med.dose || '';
    form.intervalHours.value = med.intervalHours;
    form.totalDoses.value = med.totalDoses || '';
    form.endDate.value = med.endDate || '';
    form.lengthType.value = med.totalDoses ? 'doses' : med.endDate ? 'date' : 'ongoing';
    sel.value = med.prescriptionId || '';
    form.notes.value = med.notes || '';
  } else {
    form.id.value = '';
  }
  $('#med-dialog').showModal();
  form.name.focus();
}

async function saveMedFromForm(form) {
  const f = form.elements;
  const existing = f.id.value ? medById(f.id.value) : null;
  let prescriptionId = f.prescriptionId.value || null;
  const lengthType = f.lengthType.value;
  const med = {
    ...(existing || { id: db.newId(), status: 'active', createdAt: Date.now() }),
    name: f.name.value.trim(),
    dose: f.dose.value.trim(),
    intervalHours: Number(f.intervalHours.value),
    totalDoses: lengthType === 'doses' && f.totalDoses.value ? Number(f.totalDoses.value) : null,
    endDate: lengthType === 'date' && f.endDate.value ? f.endDate.value : null,
    prescriptionId,
    notes: f.notes.value.trim(),
  };
  await db.put('medications', med);
  if (existing) Object.assign(existing, med);
  else state.medications.push(med);

  if (!existing) {
    const first = f.firstDose.value;
    if (first === 'now') await logDose(med.id, Date.now(), 'button');
    else if (first === 'at' && f.firstDoseAt.value) await logDose(med.id, fromLocalInput(f.firstDoseAt.value), 'manual');
  }
  setTab('today');
}

function openDoseDialog(med) {
  const form = $('#dose-form');
  form.medId.value = med.id;
  form.takenAt.value = toLocalInput(Date.now());
  form.takenAt.max = toLocalInput(Date.now() + 60000);
  $('#dose-dialog-med').textContent = `${med.name}${med.dose ? ' · ' + med.dose : ''}`;
  $('#dose-dialog').showModal();
}

let rxUrl;
function showPrescription(id) {
  const rx = state.prescriptions.find((p) => p.id === id);
  if (!rx?.blob) return toast('Prescription file not found');
  if (rxUrl) URL.revokeObjectURL(rxUrl);
  rxUrl = URL.createObjectURL(rx.blob);
  $('#rx-title').textContent = rx.name;
  $('#rx-body').innerHTML = rx.type === 'application/pdf'
    ? `<p><a class="btn" href="${rxUrl}" target="_blank" rel="noopener">Open PDF</a></p>`
    : `<img src="${rxUrl}" alt="Prescription ${esc(rx.name)}">`;
  $('#rx-dialog').showModal();
}

// ---------- scan a prescription ----------

const scan = { file: null, url: null, running: false };

function scanStep(step) {
  for (const el of document.querySelectorAll('#scan-dialog [data-step]')) el.hidden = el.dataset.step !== step;
}

function openScanDialog() {
  scanStep('pick');
  $('#scan-items').innerHTML = '';
  $('#scan-dialog').showModal();
}

function previewHtml(file, url) {
  return file.type === 'application/pdf'
    ? `<p class="muted">${esc(file.name || 'PDF')} · <a href="${url}" target="_blank" rel="noopener">open</a></p>`
    : `<img src="${url}" alt="Prescription">`;
}

async function startScan(file) {
  if (!file || scan.running) return;
  scan.running = true;
  scan.file = file;
  if (scan.url) URL.revokeObjectURL(scan.url);
  scan.url = URL.createObjectURL(file);
  $('#scan-preview-small').innerHTML = previewHtml(file, scan.url);
  $('#scan-preview').innerHTML = previewHtml(file, scan.url);
  scanStep('reading');
  const bar = $('#scan-progress');
  const label = $('#scan-progress-label');
  let text = '';
  scan.error = '';
  try {
    const { readPrescription } = await import('./ocr.js');
    text = await readPrescription(file, (p, l) => { bar.value = p; label.textContent = `${l} · ${Math.round(p * 100)}%`; });
  } catch (err) {
    console.error(err);
    scan.error = err.message || 'Could not read that file';
  } finally {
    scan.running = false;
  }
  showReview(text);
}

function showReview(text) {
  const found = parsePrescription(text);
  $('#scan-text').textContent = $('#scan-text-fail').textContent = text.trim() || '(no text found)';
  $('#scan-preview-fail').innerHTML = scan.file ? previewHtml(scan.file, scan.url) : '';
  $('#scan-items').innerHTML = '';
  $('#scan-start').value = 'none';
  if (!found.length) {
    $('#scan-error').textContent = scan.error ? `Problem: ${scan.error}` : '';
    $('#scan-error').hidden = !scan.error;
    scanStep('nothing');
    return;
  }
  for (const m of found) addScanRow(m);
  const unclear = found.filter((m) => checkList(m).length).length;
  $('#scan-summary').textContent = `Pillpal found ${found.length} medicine${found.length > 1 ? 's' : ''}. Check ${found.length > 1 ? 'them' : 'it'} against your prescription and tap Edit to fix anything.`
    + (unclear ? ` The ones marked in yellow had details Pillpal wasn’t sure about.` : '');
  $('.scan-source').open = false;
  scanStep('review');
  updateConfirmLabel();
}

function manualReview() {
  $('#scan-items').innerHTML = '';
  addScanRow(null, true);
  $('#scan-summary').textContent = 'Type each medicine while looking at the prescription.';
  $('.scan-source').open = true;
  scanStep('review');
  updateConfirmLabel();
}

function courseText(hours, doses) {
  if (!hours) return '';
  const every = hours === 24 ? 'Once a day' : hours === 12 ? 'Twice a day' : hours === 8 ? '3 times a day' : hours === 6 ? '4 times a day' : `Every ${hours} h`;
  if (!doses) return `${every} · ongoing`;
  const days = Math.round((doses * hours) / 24);
  return `${every} · ${doses} doses${days >= 1 ? ` (${days} day${days > 1 ? 's' : ''})` : ''}`;
}

let rowSeq = 0;
function addScanRow(m, editing = false) {
  rowSeq++;
  const li = document.createElement('li');
  li.className = 'scan-item';
  li.innerHTML = `
    <div class="scan-view">
      <input type="checkbox" name="include" checked aria-label="Add this medicine">
      <div class="scan-info">
        <strong data-v="name"></strong>
        <span data-v="dose" class="muted"></span>
        <span data-v="course"></span>
        <span data-v="notes" class="muted small"></span>
        <span data-v="missing" class="chip warn"></span>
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
  li.dataset.check = checkList(m).join(', ');
  const setEditing = (on) => { q('.scan-edit').hidden = !on; q('.scan-view').classList.toggle('editing', on); q('[data-edit]').hidden = on; };
  q('[data-edit]').onclick = () => { setEditing(true); q('[name=name]').focus(); };
  q('[data-done]').onclick = () => { if (rowProblem(li)) return showRowProblem(li); li.dataset.check = ''; setEditing(false); refreshRow(li); updateConfirmLabel(); };
  q('[data-remove-row]').onclick = () => { li.remove(); updateConfirmLabel(); };
  q('[name=include]').onchange = () => { li.classList.toggle('excluded', !q('[name=include]').checked); updateConfirmLabel(); };
  q('[name=firstDose]').onchange = (e) => { q('[name=firstDoseAt]').hidden = e.target.value !== 'at'; };
  for (const el of li.querySelectorAll('.scan-edit input')) el.addEventListener('input', () => refreshRow(li));
  $('#scan-items').append(li);
  refreshRow(li);
  setEditing(editing);
  return li;
}

/** Details the scan couldn't read or had to guess, in plain words. */
function checkList(m) {
  if (!m) return [];
  const words = { strength: 'strength', 'strength unit': 'strength unit (mg, ml…)', timing: 'how often', 'course length': 'course length', 'how often': 'how often' };
  return [...new Set([...(m.missing || []), ...(m.unsure || [])].map((k) => words[k] || k))];
}

/** What's missing for this row, or '' if it can be saved. */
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
  const first = ['name', 'intervalHours'].map((n) => li.querySelector(`[name=${n}]`)).find((el) => !(el.name === 'name' ? el.value.trim() : Number(el.value) > 0));
  first?.classList.add('needs-check');
  first?.focus();
  li.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function refreshRow(li) {
  const v = (n) => li.querySelector(`[name=${n}]`).value.trim();
  const set = (k, t) => { const el = li.querySelector(`[data-v=${k}]`); el.textContent = t; el.hidden = !t; };
  set('name', v('name') || 'Unnamed medicine');
  set('dose', v('dose'));
  set('course', courseText(Number(v('intervalHours')), Number(v('totalDoses'))));
  set('notes', v('notes'));
  const problem = rowProblem(li);
  set('missing', problem ? `${problem}. Tap Edit` : '');
  set('check', !problem && li.dataset.check ? `Please check: ${li.dataset.check}` : '');
  for (const el of li.querySelectorAll('.needs-check')) if (el.value.trim()) el.classList.remove('needs-check');
}

function includedRows() {
  return [...document.querySelectorAll('#scan-items .scan-item')].filter((r) => r.querySelector('[name=include]').checked);
}

function updateConfirmLabel() {
  const n = includedRows().length;
  const btn = $('#scan-confirm');
  btn.textContent = n ? `Yes, add ${n === 1 ? 'it' : `these ${n}`}` : 'Nothing selected';
  btn.disabled = !n;
}

async function confirmScan() {
  const rows = includedRows();
  if (!rows.length) return;
  const bad = rows.find(rowProblem);
  if (bad) { toast(rowProblem(bad)); return showRowProblem(bad); }
  let rxId = null;
  if (scan.file) {
    const rx = { id: db.newId(), name: scan.file.name && !/^image\.\w+$/.test(scan.file.name) ? scan.file.name : `Prescription ${shortDate.format(new Date())}`, type: scan.file.type, blob: scan.file, addedAt: Date.now() };
    await db.put('prescriptions', rx);
    state.prescriptions.push(rx);
    rxId = rx.id;
  }
  const startAll = $('#scan-start').value;
  let added = 0;
  for (const row of rows) {
    const v = (n) => row.querySelector(`[name=${n}]`).value.trim();
    const med = {
      id: db.newId(), status: 'active', createdAt: Date.now() + added,
      name: v('name'), dose: v('dose'), intervalHours: Number(v('intervalHours')),
      totalDoses: v('totalDoses') ? Number(v('totalDoses')) : null, endDate: null,
      prescriptionId: rxId, notes: v('notes'),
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
    added++;
  }
  $('#scan-dialog').close();
  setTab('today');
  toast(`Added ${added} medicine${added > 1 ? 's' : ''} from the prescription`);
}

function bindScan() {
  $('#scan-rx').onclick = openScanDialog;
  for (const id of ['#scan-camera', '#scan-file']) {
    $(id).onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; startScan(f); };
  }
  $('#scan-add-row').onclick = () => addScanRow(null, true).querySelector('[name=name]').focus();
  for (const b of document.querySelectorAll('[data-scan-again]')) b.onclick = () => scanStep('pick');
  $('[data-scan-manual]').onclick = manualReview;
  $('#scan-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await confirmScan();
  });
  // Don't let a tap outside or Escape throw away a scan in progress.
  $('#scan-dialog').addEventListener('cancel', (e) => { if (scan.running) e.preventDefault(); });
}

// ---------- reminders ----------

async function notifyDue(med, dueAt) {
  const key = `${med.id}:${dueAt}`;
  if (notified.has(key)) return;
  notified.add(key);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker?.getRegistration();
  const opts = { body: `${med.dose ? med.dose + ' · ' : ''}due ${fmtWhen(dueAt)}`, tag: med.id, icon: 'icons/icon-192.png' };
  if (reg) reg.showNotification(`Time for ${med.name}`, opts);
  else new Notification(`Time for ${med.name}`, opts);
}

function updateNotifyStatus() {
  const el = $('#notify-status');
  if (!('Notification' in window)) { el.textContent = 'This browser does not support notifications.'; return; }
  el.textContent = { granted: 'Reminders are on.', denied: 'Notifications are blocked in your browser settings.', default: '' }[Notification.permission];
  $('#enable-notify').hidden = Notification.permission === 'granted';
}

// ---------- events ----------

function bind() {
  $('#add-med').onclick = () => openMedDialog();
  bindScan();
  for (const b of document.querySelectorAll('[role=tab]')) b.onclick = () => setTab(b.dataset.tab);
  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) d.close(); });
  }

  $('#med-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveMedFromForm(e.target);
    $('#med-dialog').close();
  });

  $('#dose-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const at = fromLocalInput(f.takenAt.value);
    if (at > Date.now() + 60000) return toast('Dose time cannot be in the future');
    $('#dose-dialog').close();
    await logDose(f.medId.value, at, 'manual');
  });

  document.body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act], [data-del-dose]');
    if (!btn) return;
    if (btn.dataset.delDose) {
      if (confirm('Delete this dose from your history?')) await deleteDose(btn.dataset.delDose, true);
      return;
    }
    const card = btn.closest('[data-med]');
    const med = card && medById(card.dataset.med);
    btn.closest('details.menu')?.removeAttribute('open');
    switch (btn.dataset.act) {
      case 'scan': return openScanDialog();
      case 'add': return openMedDialog();
      case 'scan-instead': $('#med-dialog').close(); return openScanDialog();
      case 'take': return logDose(med.id, Date.now(), 'button');
      case 'manual': return openDoseDialog(med);
      case 'edit': return openMedDialog(med);
      case 'rx': return showPrescription(med.prescriptionId);
      case 'complete':
        if (confirm(`Mark the ${med.name} course as complete? It will move to Completed.`)) {
          await completeCycle(med, 'Marked complete');
          render();
        }
        return;
      case 'restart': return restartCycle(med);
      case 'delete': return deleteMedication(med);
      case 'view-rx': return showPrescription(btn.closest('[data-rx]').dataset.rx);
      case 'del-rx': {
        const id = btn.closest('[data-rx]').dataset.rx;
        if (!confirm('Delete this prescription file? Medications using it will keep their history.')) return;
        await db.remove('prescriptions', id);
        state.prescriptions = state.prescriptions.filter((p) => p.id !== id);
        for (const m of state.medications.filter((m) => m.prescriptionId === id)) {
          m.prescriptionId = null;
          await db.put('medications', m);
        }
        return render();
      }
    }
  });

  $('#export').onclick = async () => {
    const data = await db.exportBackup();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pillpal-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  $('#import').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!confirm('Restoring replaces everything currently in Pillpal on this device. Continue?')) return;
    try {
      await db.importBackup(JSON.parse(await file.text()));
      await load();
      render();
      toast('Backup restored');
    } catch (err) {
      toast(`Could not restore: ${err.message}`);
    }
  };

  $('#enable-notify').onclick = async () => {
    if ('Notification' in window) await Notification.requestPermission();
    updateNotifyStatus();
  };

  $('#wipe').onclick = async () => {
    if (!confirm('Delete all medications, doses, history and prescriptions from this device? This cannot be undone.')) return;
    for (const s of db.STORES) await db.clear(s);
    await load();
    setTab('today');
    toast('All data deleted');
  };

  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
}

async function main() {
  bind();
  await load();
  render();
  setInterval(tick, 1000);
  updateNotifyStatus();
  const persisted = await db.requestPersistence();
  $('#persist-status').textContent = persisted ? 'Storage is marked as persistent, so the browser will not clear it on its own.' : '';
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

main();

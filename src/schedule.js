// Pure scheduling logic. No DOM or storage access, so it can be unit tested in Node.

export const HOUR = 60 * 60 * 1000;

/** Doses for one medication, newest first. */
export function dosesFor(medId, doses) {
  return doses.filter((d) => d.medId === medId).sort((a, b) => b.takenAt - a.takenAt);
}

export function lastDose(medId, doses) {
  return dosesFor(medId, doses)[0] || null;
}

/** When the next dose is due, based on the time the last dose was actually taken. */
export function nextDueAt(med, doses) {
  const last = lastDose(med.id, doses);
  if (!last) return null;
  return last.takenAt + med.intervalHours * HOUR;
}

/** True once the course has reached its planned dose count or end date. */
export function isCourseFinished(med, doses, now = Date.now()) {
  const count = dosesFor(med.id, doses).length;
  if (med.totalDoses && count >= med.totalDoses) return true;
  if (med.endDate && now >= endOfDay(med.endDate)) return true;
  return false;
}

export function remainingDoses(med, doses) {
  if (!med.totalDoses) return null;
  return Math.max(0, med.totalDoses - dosesFor(med.id, doses).length);
}

/**
 * Status of one medication right now.
 * kind: 'start' (no doses yet), 'waiting', 'due' (within dueSoonMs), 'overdue', 'finished'.
 */
export function status(med, doses, now = Date.now(), dueSoonMs = 10 * 60 * 1000) {
  if (isCourseFinished(med, doses, now)) return { kind: 'finished', ms: 0 };
  const due = nextDueAt(med, doses);
  if (due === null) return { kind: 'start', ms: 0 };
  const ms = due - now;
  if (ms < 0) return { kind: 'overdue', ms: -ms, dueAt: due };
  if (ms <= dueSoonMs) return { kind: 'due', ms, dueAt: due };
  return { kind: 'waiting', ms, dueAt: due };
}

/** "3h 04m 09s" style countdown text. */
export function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${h}h ${pad(m)}m`;
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  return `${m}m ${pad(s)}s`;
}

/**
 * Summary of a finished course for the cycle log.
 * A dose counts as on time if taken no more than 30 minutes after it was due.
 */
export function cycleSummary(med, doses) {
  const list = dosesFor(med.id, doses).slice().reverse(); // oldest first
  let late = 0;
  for (let i = 1; i < list.length; i++) {
    const due = list[i - 1].takenAt + med.intervalHours * HOUR;
    if (list[i].takenAt - due > 30 * 60 * 1000) late++;
  }
  return {
    dosesTaken: list.length,
    plannedDoses: med.totalDoses || null,
    firstDoseAt: list[0]?.takenAt ?? null,
    lastDoseAt: list[list.length - 1]?.takenAt ?? null,
    lateDoses: late,
  };
}

function endOfDay(dateStr) {
  // dateStr is "YYYY-MM-DD" in local time.
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

/**
 * Planned times of the next doses, counted from the last dose taken.
 * Stops at the course's planned total, its end date, `until`, or `max` doses.
 */
export function upcomingDoses(med, doses, { now = Date.now(), until = now + 14 * 24 * HOUR, max = 200 } = {}) {
  const last = lastDose(med.id, doses);
  if (!last || !med.intervalHours || isCourseFinished(med, doses, now)) return [];
  const left = remainingDoses(med, doses);
  const end = med.endDate ? Math.min(until, endOfDay(med.endDate)) : until;
  const out = [];
  for (let t = last.takenAt + med.intervalHours * HOUR; t <= end && out.length < max; t += med.intervalHours * HOUR) {
    if (left !== null && out.length >= left) break;
    out.push(t);
  }
  return out;
}

/** Units per dose, read from text like "2 tablets" or "1 capsule". Defaults to 1. */
export function unitsPerDose(med) {
  if (med.perDose > 0) return Number(med.perDose);
  const m = /^\s*(\d+(?:\.\d+)?|½|1\/2)\s*(tab|tablet|cap|capsule|puff|sachet|drop|pill|spoon|tsp|ml)/i.exec(med.dose || '');
  if (!m) return 1;
  return m[1] === '½' || m[1] === '1/2' ? 0.5 : Number(m[1]);
}

/**
 * Stock on hand. `med.stock` is the count when it was last set (`med.stockSetAt`);
 * each dose taken after that uses `unitsPerDose`.
 * Returns null when the medicine has no stock count.
 */
export function stockInfo(med, doses, { now = Date.now(), warnDays = 3 } = {}) {
  if (med.stock === undefined || med.stock === null || med.stock === '') return null;
  const per = unitsPerDose(med);
  const used = doses.filter((d) => d.medId === med.id && d.takenAt >= (med.stockSetAt || 0)).length * per;
  const left = Math.max(0, Number(med.stock) - used);
  const dosesLeft = Math.floor(left / per + 1e-9);
  const daysLeft = med.intervalHours ? (dosesLeft * med.intervalHours) / 24 : null;
  const courseLeft = remainingDoses(med, doses);
  // Enough to finish the course: no need to refill.
  const enough = courseLeft !== null && dosesLeft >= courseLeft;
  const finished = isCourseFinished(med, doses, now);
  const low = !finished && !enough && (dosesLeft <= 2 || (daysLeft !== null && daysLeft <= warnDays));
  return { left, dosesLeft, daysLeft, per, low, out: !finished && !enough && dosesLeft === 0 };
}

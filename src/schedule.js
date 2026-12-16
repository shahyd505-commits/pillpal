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

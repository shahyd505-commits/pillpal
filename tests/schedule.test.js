import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, nextDueAt, status, isCourseFinished, remainingDoses, formatDuration, cycleSummary } from '../src/schedule.js';

const med = { id: 'm1', name: 'Amoxicillin', intervalHours: 8, totalDoses: 3 };
const t0 = Date.UTC(2026, 11, 15, 8, 0);

test('next dose is based on the last dose actually taken', () => {
  const doses = [{ id: 'a', medId: 'm1', takenAt: t0 }, { id: 'b', medId: 'm1', takenAt: t0 + 9 * HOUR }];
  assert.equal(nextDueAt(med, doses), t0 + 17 * HOUR);
});

test('no doses means the course has not started', () => {
  assert.equal(nextDueAt(med, []), null);
  assert.equal(status(med, [], t0).kind, 'start');
});

test('status moves from waiting to due to overdue', () => {
  const doses = [{ id: 'a', medId: 'm1', takenAt: t0 }];
  assert.equal(status(med, doses, t0 + 1 * HOUR).kind, 'waiting');
  assert.equal(status(med, doses, t0 + 8 * HOUR - 5 * 60000).kind, 'due');
  const s = status(med, doses, t0 + 9 * HOUR);
  assert.equal(s.kind, 'overdue');
  assert.equal(s.ms, HOUR);
});

test('course finishes after planned dose count', () => {
  const doses = [0, 8, 16].map((h, i) => ({ id: String(i), medId: 'm1', takenAt: t0 + h * HOUR }));
  assert.equal(remainingDoses(med, doses.slice(0, 2)), 1);
  assert.equal(isCourseFinished(med, doses), true);
  assert.equal(status(med, doses).kind, 'finished');
});

test('course finishes after end date', () => {
  const m = { id: 'm2', intervalHours: 24, endDate: '2026-12-15' };
  assert.equal(isCourseFinished(m, [], new Date(2026, 11, 15, 12).getTime()), false);
  assert.equal(isCourseFinished(m, [], new Date(2026, 11, 16, 0, 1).getTime()), true);
});

test('doses for other medications are ignored', () => {
  const doses = [{ id: 'x', medId: 'other', takenAt: t0 }];
  assert.equal(nextDueAt(med, doses), null);
});

test('formatDuration', () => {
  assert.equal(formatDuration(65 * 1000), '1m 05s');
  assert.equal(formatDuration(3 * HOUR + 4 * 60000 + 9000), '3h 04m 09s');
  assert.equal(formatDuration(26 * HOUR), '1d 2h 00m');
  assert.equal(formatDuration(-5), '0m 00s');
});

test('cycle summary counts late doses', () => {
  const doses = [0, 8, 17].map((h, i) => ({ id: String(i), medId: 'm1', takenAt: t0 + h * HOUR }));
  const s = cycleSummary(med, doses);
  assert.equal(s.dosesTaken, 3);
  assert.equal(s.lateDoses, 1);
  assert.equal(s.firstDoseAt, t0);
  assert.equal(s.lastDoseAt, t0 + 17 * HOUR);
});

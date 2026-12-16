import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upcomingDoses, unitsPerDose, stockInfo, HOUR } from '../src/schedule.js';
import { buildIcs } from '../src/ics.js';

const t0 = Date.UTC(2026, 11, 16, 8, 0);
const med = { id: 'm', intervalHours: 8, totalDoses: 6, dose: '2 tablets · 500 mg' };
const doses = (n) => Array.from({ length: n }, (_, i) => ({ id: 'd' + i, medId: 'm', takenAt: t0 + i * 8 * HOUR }));

test('upcoming doses stop at the course total', () => {
  const up = upcomingDoses(med, doses(2), { now: t0 + 8 * HOUR });
  assert.equal(up.length, 4);
  assert.equal(up[0], t0 + 16 * HOUR);
});

test('no upcoming doses before the first dose', () => {
  assert.deepEqual(upcomingDoses(med, []), []);
});

test('units per dose read from the dose text', () => {
  assert.equal(unitsPerDose(med), 2);
  assert.equal(unitsPerDose({ dose: '500 mg' }), 1);
  assert.equal(unitsPerDose({ dose: '½ tablet' }), 0.5);
  assert.equal(unitsPerDose({ dose: '1 tab', perDose: 3 }), 3);
});

test('stock counts down with doses and warns when low', () => {
  const m = { ...med, totalDoses: null, stock: 10, stockSetAt: t0 };
  const s = stockInfo(m, doses(3), { now: t0 + 17 * HOUR });
  assert.equal(s.left, 4);
  assert.equal(s.dosesLeft, 2);
  assert.equal(s.low, true);
  const ok = stockInfo({ ...m, stock: 60 }, doses(3), { now: t0 + 17 * HOUR });
  assert.equal(ok.low, false);
});

test('no low-stock warning when enough is left to finish the course', () => {
  const m = { ...med, stock: 12, stockSetAt: t0 };
  const s = stockInfo(m, doses(3), { now: t0 + 17 * HOUR });
  assert.equal(s.dosesLeft, 3);
  assert.equal(s.low, false);
  const short = stockInfo({ ...m, stock: 10 }, doses(3), { now: t0 + 17 * HOUR });
  assert.equal(short.low, true);
});

test('calendar file has one alarm per dose', () => {
  const ics = buildIcs([{ uid: 'a@pillpal', start: t0, title: 'Amoxicillin, for Ali' }], t0);
  assert.match(ics, /DTSTART:20261216T080000Z/);
  assert.match(ics, /SUMMARY:Amoxicillin\\, for Ali/);
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 1);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
});

import { matchDrugName, parsePrescription } from '../src/rx-parse.js';

test('misread medicine names are corrected to known names', () => {
  assert.deepEqual(matchDrugName('Amoxicilin'), { name: 'Amoxicillin', known: true, corrected: true });
  assert.equal(matchDrugName('Paracetamo1'.replace('1', 'l')).corrected, false);
  assert.equal(matchDrugName('Azithromicyn').name, 'Azithromycin');
  assert.equal(matchDrugName('Pantoprazol DSR').name, 'Pantoprazole DSR');
  assert.equal(matchDrugName('Patient').known, false);
  assert.equal(matchDrugName('Hospital').known, false);
});

test('handwritten-style lines with only a known name still become medicines', () => {
  const meds = parsePrescription('Dr. A Rasheed\nAmoxycilin\n1-0-1 x 5 days\nCetrizine\nat night');
  const names = meds.map((m) => m.name);
  assert.ok(names.includes('Amoxicillin'), names.join(','));
  assert.ok(names.includes('Cetirizine'), names.join(','));
  const amox = meds.find((m) => m.name === 'Amoxicillin');
  assert.equal(amox.readAs, 'Amoxycilin');
  assert.ok(amox.unsure.includes('name'));
});

test('instruction lines and short misreads are not taken as medicine names', () => {
  const meds = parsePrescription('1. Paracetamol 500mg\n   2 tabs Cos\n3. Cetrizine 10mg\n   1 tab at night x 5 days');
  assert.deepEqual(meds.map((m) => m.name), ['Paracetamol', 'Cetirizine']);
  assert.equal(meds[0].asNeeded, true);
});

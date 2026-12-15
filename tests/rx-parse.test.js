import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrescription, frequency, durationDays } from '../src/rx-parse.js';

test('Indian/Maldivian style list with dosing pattern', () => {
  const meds = parsePrescription(`
    Dr. A. Rasheed  MBBS
    Patient: Ali   Age: 34   Date: 12/12/2026
    Rx
    1. Tab. Amoxicillin 500mg   1-0-1   x 5 days   after food
    2. Cap Omeprazole 20 mg OD before food x 2 weeks
    3. Syp Paracetamol 250mg/5ml 5ml TDS for 3 days
    4. Tab Cetirizine 10 mg HS x 5/7
    Advice: plenty of fluids
  `);
  assert.equal(meds.length, 4);
  const [amox, ome, para, cet] = meds;
  assert.deepEqual([amox.name, amox.strength, amox.intervalHours, amox.durationDays, amox.totalDoses], ['Amoxicillin', '500 mg', 12, 5, 10]);
  assert.match(amox.notes, /After food/);
  assert.deepEqual([ome.name, ome.intervalHours, ome.durationDays, ome.totalDoses], ['Omeprazole', 24, 14, 14]);
  assert.match(ome.notes, /Before food/);
  assert.deepEqual([para.name, para.intervalHours, para.totalDoses], ['Paracetamol', 8, 9]);
  assert.equal(para.amount, '5 ml');
  assert.deepEqual([cet.name, cet.intervalHours, cet.durationDays], ['Cetirizine', 24, 5]);
  assert.match(cet.notes, /At night/);
});

test('US style with Sig and Disp lines', () => {
  const meds = parsePrescription(`
    Amoxicillin 500 mg capsule
    Sig: Take 1 capsule by mouth three times daily for 10 days
    Disp: #30
    Refills: 0
    Ibuprofen 400 mg tablet
    Sig: Take 1 tablet every 6 hours as needed for pain
  `);
  assert.equal(meds.length, 2);
  assert.deepEqual([meds[0].name, meds[0].intervalHours, meds[0].totalDoses, meds[0].amount], ['Amoxicillin', 8, 30, '1 capsule']);
  assert.equal(meds[1].intervalHours, 6);
  assert.equal(meds[1].asNeeded, true);
  assert.deepEqual(meds[1].missing, []);
});

test('flags missing details instead of guessing', () => {
  const [m] = parsePrescription('Tab Metformin 500mg');
  assert.equal(m.name, 'Metformin');
  assert.deepEqual(m.missing, ['timing', 'course length']);
});

test('ignores header lines and noise', () => {
  assert.deepEqual(parsePrescription('City Clinic\nPhone 3301234\nWeight 70 kg\nBP 120/80'), []);
});

test('frequency words', () => {
  assert.equal(frequency('take bid'), 12);
  assert.equal(frequency('q8h'), 8);
  assert.equal(frequency('every 4-6 hours'), 4);
  assert.equal(frequency('four times a day'), 6);
  assert.equal(frequency('1-1-1-1'), 6);
  assert.equal(frequency('0-0-1'), 24);
  assert.equal(frequency('once a week'), 168);
  assert.equal(frequency('nothing here'), null);
});

test('durations', () => {
  assert.equal(durationDays('x 7 days'), 7);
  assert.equal(durationDays('for 2 weeks'), 14);
  assert.equal(durationDays('x 1 month'), 30);
  assert.equal(durationDays('5/7'), 5);
  assert.equal(durationDays('x 3d'), 3);
  assert.equal(durationDays('500 mg'), null);
});

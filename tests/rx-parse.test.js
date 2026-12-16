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

const pick = (m) => [m.name, m.strength, m.intervalHours, m.durationDays];

test('brand names with bare strengths and dosing patterns (no Tab/Cap or units)', () => {
  const meds = parsePrescription(`Dr. Mariyam Shifa MBBS, MD
ADK Hospital, Male'
Name: Ibrahim Age 41 14-12-2026
R/
Augmentin 625 1-0-1 x 5d
Brufen 400 1-1-1 after meals x 3d
Pan 40 1-0-0 before breakfast x 10d
Montek LC 0-0-1 x 7d
Review after 1 week`);
  assert.deepEqual(meds.map(pick), [
    ['Augmentin', '625', 12, 5],
    ['Brufen', '400', 8, 3],
    ['Pan', '40', 24, 10],
    ['Montek LC', '', 24, 7],
  ]);
  assert.ok(meds[0].missing.includes('strength unit'));
});

test('skewed photo: duration line read above its medicine', () => {
  const meds = parsePrescription(`R/
x 5d
Augmentin 625 1-0-1
Pan 40 1-0-0 before breakfast x 10d`);
  assert.deepEqual(meds.map(pick), [['Augmentin', '625', 12, 5], ['Pan', '40', 24, 10]]);
});

test('hospital table from a PDF with wrapped cells', () => {
  const meds = parsePrescription(`Indira Gandhi Memorial Hospital
Outpatient Prescription
Patient: Aishath Nadha   NIC: A123456   Date: 15/12/2026
#   Medicine   Dose   Route   Frequency   Duration   Qty
1   CO-AMOXICLAV 625MG TABLET   1 tab   Oral   Three times a day   7 Days   21
2   PANTOPRAZOLE 40MG TABLET   1 tab   Oral   Once daily before breakfast   14 Days   14
Every 6 hours when
3   PARACETAMOL 500MG TABLET   2 tab   Oral   5 Days   20
required
SALBUTAMOL 100MCG 2
4   Inhalation   Four times a day   10 Days   1
INHALER puffs
Dispensed by: Pharmacy`);
  assert.deepEqual(meds.map(pick), [
    ['Co-amoxiclav', '625 mg', 8, 7],
    ['Pantoprazole', '40 mg', 24, 14],
    ['Paracetamol', '500 mg', 6, 5],
    ['Salbutamol', '100 mcg', 6, 10],
  ]);
  assert.equal(meds[2].asNeeded, true);
});

test('OCR joined list number onto the name', () => {
  const [m] = parsePrescription('1co-amoxiclav 625 MG TABLET 1 tab Oral Three times a day 7 Days 21');
  assert.equal(m.name, 'Co-amoxiclav');
});

test('OCR misreads from a shadowed phone photo of a hospital table (name corrected from the medicine list)', () => {
  const meds = parsePrescription(`LJ       Medicine        Dose Route      Frequency     Duration | Qty
1 | CO-AMOXICLAY 625MG TABLET [1tab | Oral    Three times a day      7Oays |21
2 | PANTOPRAZOLE 40MG TABLET |[1wmb | Oral    Once dally before breakfast | 14 Days | 14
3 | PARACETAMOL S00MG TABLET |2wmb | Oral  rr -   SDays |20`);
  assert.deepEqual(meds.map(pick), [
    ['Co-amoxiclav', '625 mg', 8, 7],
    ['Pantoprazole', '40 mg', 24, 14],
    ['Paracetamol', '500 mg', null, null],
  ]);
  assert.deepEqual(meds[2].missing, ['timing', 'course length']);
});

test('details borrowed across a gap are marked unsure', () => {
  const meds = parsePrescription(`3 | PARACETAMOL 500MG TABLET |2 tab | Oral

10Days |1

Inhalation | Four times a day`);
  assert.equal(meds.length, 1);
  assert.deepEqual(meds[0].unsure, ['course length', 'how often']);
});

test('dosing pattern with a lost dash', () => {
  const [m] = parsePrescription('Augmentin 625 10-1 x54');
  assert.equal(m.intervalHours, 12);
});

import { parseDetails } from '../src/rx-parse.js';

test('reads header details from a clinic prescription', () => {
  const d = parseDetails(`Male' City Clinic
Dr. A. Rasheed, MBBS · Reg No 4471
Phone 3301234
Patient: Ali Mohamed   Age: 34   Date: 12/12/2026
Diagnosis: Acute tonsillitis
Rx`);
  assert.equal(d.centre, "Male' City Clinic");
  assert.equal(d.patient, 'Ali Mohamed');
  assert.equal(d.age, '34');
  assert.equal(d.date, '12/12/2026');
  assert.equal(d.doctor, 'Dr. A. Rasheed');
  assert.equal(d.diagnosis, 'Acute tonsillitis');
});

test('reads header details from a hospital printout', () => {
  const d = parseDetails(`Indira Gandhi Memorial Hospital
Outpatient Prescription
Patient: Aishath Nadha   NIC: A123456   Date: 15/12/2026
Doctor: Dr. Hassan Ali   Dept: General Medicine`);
  assert.equal(d.centre, 'Indira Gandhi Memorial Hospital');
  assert.equal(d.patient, 'Aishath Nadha');
  assert.equal(d.patientId, 'A123456');
  assert.equal(d.doctor, 'Dr. Hassan Ali');
  assert.equal(d.diagnosis, '');
});

test('reads header details from a doctor letterhead', () => {
  const d = parseDetails(`Dr. Mariyam Shifa MBBS, MD
ADK Hospital, Male'
Name: Ibrahim Age 41 14-12-2026
R/`);
  assert.equal(d.doctor, 'Dr. Mariyam Shifa');
  assert.equal(d.centre, "ADK Hospital, Male'");
  assert.equal(d.patient, 'Ibrahim');
  assert.equal(d.date, '14-12-2026');
});

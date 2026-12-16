// Turns prescription text (from OCR or a PDF) into medication suggestions.
// Pure functions, no DOM, so this can be unit tested in Node.
// Every suggestion is shown to the user to check before anything is saved.

import { DRUG_NAMES } from './drug-names.js';

const KNOWN = new Map(DRUG_NAMES.map((n) => [n.toLowerCase().replace(/[^a-z]/g, ''), n]));

/** Edit distance with swaps counted as one edit (Damerau–Levenshtein, restricted). */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

/**
 * Match the first word of a medicine name against known medicine names.
 * Returns { name, known, corrected } where corrected is true when a misreading was fixed.
 */
export function matchDrugName(name) {
  const words = String(name).split(' ');
  const first = words[0].toLowerCase().replace(/[^a-z]/g, '');
  if (KNOWN.has(first)) return { name, known: true, corrected: false };
  if (first.length < 5) return { name, known: false, corrected: false };
  const max = first.length <= 6 ? 1 : first.length <= 9 ? 2 : 3;
  let best = null;
  for (const [low, canon] of KNOWN) {
    if (low.length < 5) continue;
    const dist = distance(first, low, max);
    if (dist <= max && (!best || dist < best.dist)) best = { dist, canon };
  }
  if (!best) return { name, known: false, corrected: false };
  return { name: [best.canon, ...words.slice(1)].join(' '), known: true, corrected: true };
}

const FORMS = {
  tab: 'tablet', tabs: 'tablet', tablet: 'tablet', tablets: 'tablet', tb: 'tablet',
  cap: 'capsule', caps: 'capsule', capsule: 'capsule', capsules: 'capsule',
  syp: 'syrup', syr: 'syrup', syrup: 'syrup', susp: 'suspension', suspension: 'suspension',
  inj: 'injection', injection: 'injection',
  drop: 'drops', drops: 'drops', gtt: 'drops',
  oint: 'ointment', ointment: 'ointment', cream: 'cream', gel: 'gel',
  inh: 'inhaler', inhaler: 'inhaler', puff: 'puff', puffs: 'puff',
  sachet: 'sachet', lotion: 'lotion', spray: 'spray', sol: 'solution', solution: 'solution',
};

const UNIT = '(?:mg|mcg|µg|ug|g|gm|ml|mL|iu|IU|units?|%)';
const STRENGTH_RE = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*${UNIT}(?:\\s*/\\s*\\d*(?:[.,]\\d+)?\\s*${UNIT})?(?![a-z])`, 'i');
const FORM_RE = new RegExp(`^(${Object.keys(FORMS).join('|')})\\b\\.?`, 'i');

// Words that show up on prescriptions but are never medicine names.
const NOT_NAMES = /^(at|in|on|the|night|morning|evening|bedtime|noon|stat|x|rx|r\/|sig|every|once|twice|take|after|before|with|when|three|four|two|one|disp|dispense|refills?|take|apply|use|instill|inhale|qty|quantity|patient|name|age|sex|date|dr|doctor|diagnosis|dx|address|phone|tel|signature|clinic|hospital|reg|mrn|no|weight|wt|bp|pulse|temp|allergies|advice|review|follow|investigations?|c\/o|complaints?|dispensed|pharmacy|dept|nic|id|oral|inhalation|inhaled|topical|route|iv|im|sc|po|by\s+mouth|three|four|two)\b/i;

/** Frequency phrases → hours between doses. Checked in order; first match wins. */
const FREQUENCIES = [
  [/\bq\.?\s*(\d+(?:\.\d+)?)\s*h(?:rs?|ours?)?\b/i, (m) => Number(m[1])],
  [/\b(?:every|evry|each)\s+(\d+(?:\.\d+)?)\s*(?:-\s*\d+\s*)?h(?:rs?|ours?|rly)?\b/i, (m) => Number(m[1])],
  [/\b(\d+(?:\.\d+)?)\s*(?:hourly|hrly)\b/i, (m) => Number(m[1])],
  [/\b(?:once|1\s*x|one time)\s+(?:a\s+|per\s+)?week(?:ly)?\b|\bweekly\b/i, () => 168],
  [/\b(?:q\.?i\.?d|q\.?d\.?s|qds|four\s+times|4\s*(?:x|times))\b/i, () => 6],
  [/\b(?:t\.?i\.?d|t\.?d\.?s|tds|thrice|three\s+times|3\s*(?:x|times))\b/i, () => 8],
  [/\b(?:b\.?i\.?d|b\.?d|bd|twice|two\s+times|2\s*(?:x|times))\b/i, () => 12],
  [/\b(?:o\.?d|q\.?d|once|daily|once\s+a\s+day|1\s*(?:x|times)\s*(?:a\s+)?day|every\s+day|h\.?s|at\s+(?:night|bedtime)|nightly|mane|nocte)\b/i, () => 24],
];

const AS_NEEDED_RE = /\b(?:p\.?r\.?n|s\.?o\.?s|as\s+(?:needed|required)|when\s+(?:needed|required)|if\s+needed)\b/i;

const NOTES = [
  [/\b(?:a\.?c|before\s+(?:food|meals?|breakfast)|empty\s+stomach)\b/i, 'Before food'],
  [/\b(?:p\.?c|after\s+(?:food|meals?|breakfast|dinner))\b/i, 'After food'],
  [/\bwith\s+(?:food|meals?|milk|water)\b/i, 'With food'],
  [/\b(?:h\.?s|at\s+(?:night|bedtime)|nocte)\b/i, 'At night'],
  [/\b(?:mane|in\s+the\s+morning)\b/i, 'In the morning'],
  [AS_NEEDED_RE, 'Only when needed'],
];

/**
 * Parse prescription text into a list of suggestions:
 * { name, form, strength, amount, intervalHours, durationDays, totalDoses, asNeeded, notes, source, missing[] }
 */
export function parsePrescription(text) {
  const lines = cleanLines(text);

  // Classify each line as the start of a medicine, an instruction, or something else.
  const items = lines.map((line) => {
    if (line === '') return { kind: 'gap' };
    const start = medStart(line);
    if (start) return { kind: 'med', med: { ...start, lines: [line], unsure: new Set() } };
    if (looksLikeInstruction(line)) return { kind: 'info', line };
    return { kind: 'other', line };
  });

  // Attach instruction lines to a nearby medicine. Table cells and skewed photos often put an
  // instruction just above its medicine, so prefer whichever neighbour is missing that detail.
  items.forEach((it, i) => {
    if (it.kind !== 'info') return;
    const prev = nearestMed(items, i, -1, 3);
    const next = nearestMed(items, i, 1, 2);
    const gives = { timing: frequency(it.line) !== null, length: durationDays(it.line) !== null };
    const lacks = (n) => n && ((gives.timing && frequency(n.med.lines.join(' ')) === null)
      || (gives.length && durationDays(n.med.lines.join(' ')) === null));
    const target = lacks(prev) ? prev : lacks(next) ? next : prev || next;
    if (!target || target.med.lines.length >= 5) return;
    target.med.lines.push(it.line);
    // Borrowed from across a gap or from above: the match is a guess, so ask the user to check it.
    if (target.gap || target === next) {
      if (gives.timing) target.med.unsure.add('how often');
      if (gives.length) target.med.unsure.add('course length');
    }
  });

  const meds = items.filter((it) => it.kind === 'med').map((it) => it.med);
  return dedupe(meds.map(finish));
}

function nearestMed(items, i, step, max) {
  let gap = false;
  for (let j = i + step, n = 0; j >= 0 && j < items.length && n < max; j += step) {
    if (items[j].kind === 'gap') { gap = true; continue; }
    if (items[j].kind === 'med') return { med: items[j].med, gap };
    if (items[j].kind === 'other') return null;
    n++;
  }
  return null;
}

/** Common OCR misreads on prescriptions. */
export function fixOcr(text) {
  return text
    .replace(/[|\[\]{}]/g, ' ')
    .replace(/\b([0-9SOoIl]{1,4})\s*(mg|mcg|ml|MG|MCG|ML)\b/g, (m, n, u) => (/\d/.test(n) ? n.replace(/[Oo]/g, '0').replace(/S/g, '5').replace(/[Il]/g, '1') : n) + u)
    .replace(/(\d)\s*[O0D]ays\b/g, '$1 Days')
    .replace(/(\d)(tabs?|caps?|days?|weeks?)\b/gi, '$1 $2')
    .replace(/\bdal+y\b|\bdaly\b|\bdaiiy\b/gi, 'daily')
    .replace(/\b(?:tmes|umes|t1mes|ttmes|mes)\b/gi, 'times')
    .replace(/\bbreaktast\b/gi, 'breakfast')
    .replace(/\bhrs\b/gi, 'hours')
    // "sos" (as needed) is easily misread in handwriting
    .replace(/(\b(?:tabs?|caps?|tablets?|capsules?)\s+)[cs5][o0][s5]\b/gi, '$1sos')
    // dosing patterns with a lost dash: "10-1" or "1-01" → "1-0-1"
    .replace(/(^|\s)([0-2])([0-2])-([0-2])(?=\s|$)/gm, '$1$2-$3-$4')
    .replace(/(^|\s)([0-2])-([0-2])([0-2])(?=\s|$)/gm, '$1$2-$3-$4');
}

function cleanLines(text) {
  return fixOcr(String(text || ''))
    .replace(/\r/g, '\n')
    .replace(/[–—]/g, '-')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l, i, all) => l.length > 1 || (l === '' && i > 0 && all[i - 1] !== ''));
}

const DOSE_PATTERN_RE = /(?:^|\s)[0-2½](?:\s*-\s*[0-2½]){2,3}(?=\s|$|[a-z(])/i;
const FORM_WORDS = new RegExp(`^(?:${Object.keys(FORMS).join('|')}|oral|route|dose|frequency|duration|medicine|drug)$`, 'i');

/** If this line begins a new medication, return its name, form and strength. */
function medStart(line) {
  let rest = line
    .replace(/^(?:r\s*[x/]\s*\.?\s*[:\-]?\s*)/i, '')
    .replace(/^\(?\d{1,2}\s*[.)\-:]\s*/, '') // list numbering: "1." "2)" "3 -"
    .replace(/^\d{1,2}\s+(?=[A-Za-z])/, '') // "2 Pantoprazole"
    .replace(/^\d(?=[A-Za-z]{2})/, '') // OCR joined numbering: "1co-amoxiclav"
    .replace(/^[•*\-–>]\s*/, '');

  let form = null;
  const fm = rest.match(FORM_RE);
  if (fm) {
    form = FORMS[fm[1].toLowerCase()];
    rest = rest.slice(fm[0].length).trim();
  }

  const sm = rest.match(STRENGTH_RE);
  // Without a form word or a unit, accept a line that starts with a name and carries dosing info,
  // e.g. "Augmentin 625 1-0-1 x 5d" or "Montek LC 0-0-1".
  const hasDosing = DOSE_PATTERN_RE.test(rest) || FREQUENCIES.some(([re]) => re.test(rest));
  // Handwriting often loses the dosing details, so also accept a line that starts with a known medicine name.
  const knownStart = !form && !sm && !hasDosing && /^[A-Za-z][A-Za-z\-]{4,}/.test(rest) && matchDrugName(rest.split(' ')[0]).known;
  if (!form && !sm && !hasDosing && !knownStart) return null;

  let name;
  let strength = sm ? normaliseStrength(sm[0]) : '';
  if (sm) {
    name = rest.slice(0, sm.index);
  } else {
    // Name is the leading words before the first number or dosing word.
    const words = rest.split(' ');
    const out = [];
    for (const w of words) {
      if (/^\d/.test(w) || /^(?:x|for|od|bd|bid|tds|tid|qid|qds|hs|sos|prn|once|twice|thrice|daily|every|one|two|three|four|q\d)/i.test(w)) break;
      out.push(w);
      if (out.length >= 4) break;
    }
    name = out.join(' ');
    // A bare number straight after the name is usually the strength ("Brufen 400").
    const after = rest.slice(name.length).trim().match(/^(\d{2,4}(?:\.\d+)?)(?!\s*-\s*\d)\b/);
    if (after) strength = after[1];
  }
  name = name.replace(/[,;:(]+\s*$/, '').trim();
  name = name.replace(/\b(?:od|bd|tds|tid|bid|qid|qds|hs|sos|prn|once|twice|daily)\b.*$/i, '').trim();
  name = name.replace(/[^A-Za-z0-9+\-/ ().]/g, '').replace(/\s+/g, ' ').trim();
  // Trailing form words: "PARACETAMOL 500MG TABLET" leaves no trailing form, but "Amoxicillin Tab" can.
  name = name.replace(new RegExp(`\\s+(?:${Object.keys(FORMS).join('|')})\\.?$`, 'i'), '').trim();

  if (!name || name.length < 3 || !/[a-z]{3,}/i.test(name) || NOT_NAMES.test(name) || FORM_WORDS.test(name)) return null;
  if (name.split(' ').length > 5) return null; // a sentence, not a drug name
  // Very short unknown words are usually misread instructions ("sos" read as "Cos").
  if (name.replace(/[^a-z]/gi, '').length <= 3 && !matchDrugName(name).known) return null;
  return { name: titleCase(name), form, strength };
}

function looksLikeInstruction(line) {
  if (STRENGTH_RE.test(line) && FORM_RE.test(line)) return false;
  return /^(?:sig|take|apply|use|instill|inhale|disp|dispense|qty|#)/i.test(line)
    || FREQUENCIES.some(([re]) => re.test(line))
    || durationDays(line) !== null
    || NOTES.some(([re]) => re.test(line))
    || /^\d\s*-\s*\d\s*-\s*\d/.test(line)
    || /^(?:required|needed|necessary|for pain|for fever)\b/i.test(line);
}

function finish(med) {
  const text = med.lines.join(' ');
  const intervalHours = frequency(text);
  const days = durationDays(text);
  const asNeeded = AS_NEEDED_RE.test(text);
  const notes = [...new Set(NOTES.filter(([re]) => re.test(text)).map(([, n]) => n))];
  const amount = doseAmount(text, med.form);
  let totalDoses = null;
  if (days && intervalHours) totalDoses = Math.max(1, Math.round((days * 24) / intervalHours));
  else {
    const disp = text.match(/\b(?:disp(?:ense)?|qty|quantity)\s*[:#]?\s*#?\s*(\d{1,3})\b/i) || text.match(/#\s*(\d{1,3})\b/);
    if (disp && amount.count) totalDoses = Math.round(Number(disp[1]) / amount.count);
  }

  const missing = [];
  if (!med.strength) missing.push('strength');
  else if (/^\d+(?:\.\d+)?$/.test(med.strength)) missing.push('strength unit');
  if (!intervalHours) missing.push('timing');
  if (!days && !totalDoses && !asNeeded) missing.push('course length');

  const match = matchDrugName(med.name);
  const unsure = new Set(med.unsure);
  if (match.corrected) unsure.add('name');
  return {
    name: match.name,
    readAs: match.corrected ? med.name : '',
    form: med.form,
    strength: med.strength,
    amount: amount.text,
    dose: [amount.text, med.strength].filter(Boolean).join(' · ') || '',
    intervalHours,
    durationDays: days,
    totalDoses,
    asNeeded,
    notes: notes.join(', '),
    source: med.lines.join('\n'),
    missing,
    unsure: [...unsure].filter((u) => !missing.includes(u === 'how often' ? 'timing' : u)),
  };
}

/** Hours between doses, or null if the text doesn't say. */
export function frequency(text) {
  // Indian-style dosing pattern: 1-0-1, 1-1-1, 0-0-1, 1-1-1-1
  const pat = text.match(/(?:^|\s|\()([0-9½]{1,2}(?:\s*-\s*[0-9½]{1,2}){2,3})(?=\s|\)|$|[a-z])/i);
  if (pat) {
    const parts = pat[1].split('-').map((s) => s.trim());
    if (parts.every((p) => /^(?:0|1|2|½|1½)$/.test(p))) {
      const n = parts.filter((p) => p !== '0').length;
      if (n > 0) return 24 / n;
    }
  }
  for (const [re, fn] of FREQUENCIES) {
    const m = text.match(re);
    if (m) {
      const h = fn(m);
      if (h > 0 && h <= 24 * 7) return h;
    }
  }
  return null;
}

/** Course length in days, or null. */
export function durationDays(text) {
  let m = text.match(/(?:x|for|×|\*)\s*(\d{1,3})\s*\/\s*7\b/i) || text.match(/\b(\d{1,2})\s*\/\s*7\b/);
  if (m) return Number(m[1]);
  m = text.match(/(?:x|for|×|\*|duration[:\s]*)?\s*(\d{1,3})\s*(d|days?|dys?|w|wks?|weeks?|m|months?|mths?)\b/i);
  if (m) {
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    // A bare "d" or "m" must follow x/for to avoid matching "500 m(l)" style noise.
    if ((u === 'd' || u === 'm' || u === 'w') && !/(?:x|for|×|\*)\s*\d{1,3}\s*[dmw]\b/i.test(text)) return null;
    if (u.startsWith('w')) return n * 7;
    if (u.startsWith('m')) return n * 30;
    return n;
  }
  return null;
}

function doseAmount(text, form) {
  const m = text.match(/\b(?:take|use|apply|inhale|instill)?\s*(\d+(?:\.\d+)?|½|one|two|three|half)\s*(tab(?:let)?s?|cap(?:sule)?s?|puffs?|drops?|sachets?|ml|tsp|teaspoons?|spoons?)\b/i);
  if (!m) return { text: '', count: 1 };
  const words = { one: 1, two: 2, three: 3, half: 0.5, '½': 0.5 };
  const count = words[m[1].toLowerCase()] ?? Number(m[1]);
  let unit = m[2].toLowerCase();
  if (/^tab/.test(unit)) unit = count === 1 ? 'tablet' : 'tablets';
  else if (/^cap/.test(unit)) unit = count === 1 ? 'capsule' : 'capsules';
  return { text: `${count} ${unit}`, count };
}

function normaliseStrength(s) {
  return s.replace(/\s+/g, ' ').replace(/(\d)\s*([a-zµ%])/gi, '$1 $2').replace(/\bgm\b/i, 'g').replace(/\bug\b/i, 'mcg')
    .replace(/\b(?:mg|mcg|ml|g|units?)\b/gi, (u) => u.toLowerCase()).trim();
}

function titleCase(s) {
  return s.split(' ').map((w) => (w.length > 3 && w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}

function dedupe(meds) {
  const seen = new Set();
  return meds.filter((m) => {
    const key = `${m.name.toLowerCase()}|${m.strength}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const CENTRE_RE = /\b(hospital|clinic|medical|centre|center|health|polyclinic|infirmary|dispensary|surgery|healthcare)\b/i;
const LABEL_STOP = '(?=\\s{2,}|\\s+(?:age|sex|gender|nic|id|date|dob|mrn|reg|no\\.?|dept|ward|phone|tel)\\b|[,;]|$)';

/**
 * Read the prescription's header details. Each field is '' when not found.
 * { patient, age, sex, patientId, doctor, centre, date, diagnosis }
 */
export function parseDetails(text) {
  const t = fixOcr(String(text || '')).replace(/\r/g, '\n');
  const lines = t.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const raw = t.split('\n').map((l) => l.trim());
  const grab = (re) => { for (const l of raw) { const m = l.match(re); if (m) return m[1].trim(); } return ''; };

  const patient = grab(new RegExp(`(?:patient(?:'s)?\\s*name|patient|name|pt\\.?)\\s*[:\\-]\\s*([A-Za-z][A-Za-z .'\\-]{1,40}?)${LABEL_STOP}`, 'i'));
  const age = grab(/\bage\s*[:\-]?\s*(\d{1,3})\s*(?:y(?:rs?|ears?)?\b)?/i);
  const sexRaw = grab(/\b(?:sex|gender)\s*[:\-/]?\s*(male|female|m|f)\b/i);
  const sex = sexRaw ? (/^m/i.test(sexRaw) ? 'Male' : 'Female') : '';
  const patientId = grab(/\b(?:nic|id(?:\s*no)?|mrn|hospital\s*no|patient\s*id|file\s*no)\s*[:.\-]?\s*([A-Z]?\d[\dA-Z\-/]{3,})/i);
  let doctor = grab(/\b(?:doctor|consultant|physician|prescribed by)\s*[:\-]\s*((?:dr\.?\s*)?[A-Za-z][A-Za-z .']{2,40}?)(?=\s{2,}|,|\s+(?:mbbs|md|dept|reg|frcs|mrcp)\b|$)/i)
    || grab(/\b([Dd][Rr]\.?\s+[A-Z][A-Za-z.' ]{2,40}?)(?=\s{2,}|,|\s+(?:mbbs|md|dept|reg|frcs|mrcp)\b|$)/);
  doctor = doctor.replace(/\s+(?:mbbs|md|frcs|mrcp|dch|ms|mrcgp|fcps)\b.*$/i, '').replace(/^dr\.?\s*/i, 'Dr. ').replace(/\s+/g, ' ').trim();
  let centre = '';
  for (const l of lines.slice(0, 8)) {
    if (CENTRE_RE.test(l) && !/^(?:dept|department|ward)\b/i.test(l) && !/^(?:patient|name|doctor)\b/i.test(l)) {
      centre = l.replace(/^dr\.?\s.*?,\s*/i, '').replace(/\s{2,}.*$/, '').replace(/[,.]\s*(?:male'?|hulhumale'?)?\s*$/i, (m) => m).trim();
      break;
    }
  }
  const date = grab(/\bdate\s*[:\-]?\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4})/i) || grab(/\b(\d{1,2}[/.\-]\d{1,2}[/.\-](?:19|20)\d{2})\b/);
  const diagnosis = grab(/\b(?:provisional\s+diagnosis|diagnosis|dx|impression|c\/o|complaints?)\s*[:\-]\s*(.{2,80}?)(?=\s{3,}|$)/i);
  return { patient: tidyName(patient), age, sex, patientId, doctor, centre, date, diagnosis };
}

function tidyName(s) {
  return s.replace(/\s+/g, ' ').trim().split(' ')
    .map((w) => (w.length > 1 && w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w)).join(' ');
}

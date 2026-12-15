// Turns prescription text (from OCR or a PDF) into medication suggestions.
// Pure functions, no DOM, so this can be unit tested in Node.
// Every suggestion is shown to the user to check before anything is saved.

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
const NOT_NAMES = /^(rx|sig|disp|dispense|refills?|take|apply|use|instill|inhale|qty|quantity|patient|name|age|sex|date|dr|doctor|diagnosis|dx|address|phone|tel|signature|clinic|hospital|reg|mrn|no|weight|wt|bp|pulse|temp|allergies|advice|review|follow|investigations?|c\/o|complaints?)\b/i;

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
  const meds = [];
  let current = null;

  for (const line of lines) {
    const start = medStart(line);
    if (start) {
      if (current) meds.push(current);
      current = { ...start, lines: [line] };
    } else if (current && looksLikeInstruction(line) && current.lines.length < 4) {
      current.lines.push(line);
    } else if (current) {
      meds.push(current);
      current = null;
    }
  }
  if (current) meds.push(current);

  return dedupe(meds.map(finish));
}

function cleanLines(text) {
  return String(text || '')
    .replace(/\r/g, '\n')
    .replace(/[|]/g, ' ')
    .replace(/[–—]/g, '-')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1);
}

/** If this line begins a new medication, return its name, form and strength. */
function medStart(line) {
  let rest = line
    .replace(/^(?:rx\.?\s*[:\-]?\s*)/i, '')
    .replace(/^\(?\d{1,2}\s*[.)\-:]\s*/, '') // list numbering: "1." "2)" "3 -"
    .replace(/^[•*\-–>]\s*/, '');

  let form = null;
  const fm = rest.match(FORM_RE);
  if (fm) {
    form = FORMS[fm[1].toLowerCase()];
    rest = rest.slice(fm[0].length).trim();
  }

  const sm = rest.match(STRENGTH_RE);
  if (!form && !sm) return null;

  // The name is the text before the strength, or the first words after the form.
  let name = sm ? rest.slice(0, sm.index) : rest;
  name = name.replace(/[,;:(]+\s*$/, '').trim();
  if (!sm) name = name.split(/\s+(?=\d|x\b|for\b|-)/i)[0];
  // Drop trailing frequency words that ran into the name.
  name = name.replace(/\b(?:od|bd|tds|tid|bid|qid|qds|hs|sos|prn|once|twice|daily)\b.*$/i, '').trim();
  name = name.replace(/[^A-Za-z0-9+\-/ ().]/g, '').replace(/\s+/g, ' ').trim();

  if (!name || name.length < 3 || !/[a-z]{3,}/i.test(name) || NOT_NAMES.test(name)) return null;
  if (name.split(' ').length > 5) return null; // a sentence, not a drug name

  const strength = sm ? normaliseStrength(sm[0]) : '';
  return { name: titleCase(name), form, strength };
}

function looksLikeInstruction(line) {
  if (STRENGTH_RE.test(line) && FORM_RE.test(line)) return false;
  return /^(?:sig|take|apply|use|instill|inhale|disp|dispense|qty|#)/i.test(line)
    || FREQUENCIES.some(([re]) => re.test(line))
    || durationDays(line) !== null
    || NOTES.some(([re]) => re.test(line))
    || /^\d\s*-\s*\d\s*-\s*\d/.test(line);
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
  if (!intervalHours) missing.push('timing');
  if (!days && !totalDoses && !asNeeded) missing.push('course length');

  return {
    name: med.name,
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
  return s.replace(/\s+/g, ' ').replace(/(\d)\s*([a-zµ%])/gi, '$1 $2').replace(/\bgm\b/i, 'g').replace(/\bug\b/i, 'mcg').trim();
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

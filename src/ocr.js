// Reads text from a prescription photo or PDF entirely on this device.
// Uses the bundled Tesseract (OCR) and PDF.js in /vendor. No file is sent anywhere.

import { parsePrescription } from './rx-parse.js';

const base = new URL('../vendor/', import.meta.url).href;

let tesseractLoaded;
function loadTesseract() {
  if (!tesseractLoaded) {
    tesseractLoaded = new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve(window.Tesseract);
      const s = document.createElement('script');
      s.src = `${base}tesseract/tesseract.min.js`;
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => { tesseractLoaded = null; reject(new Error('Could not load the text reader. Open Pillpal once while online so it can be saved for offline use.')); };
      document.head.append(s);
    });
  }
  return tesseractLoaded;
}

let pdfjs;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import(`${base}pdfjs/pdf.min.mjs`); // legacy build, for older Safari
    pdfjs.GlobalWorkerOptions.workerSrc = `${base}pdfjs/pdf.worker.min.mjs`;
  }
  return pdfjs;
}

/**
 * Extract text from an image or PDF file.
 * onProgress(fraction 0..1, label) is called as work proceeds.
 */
export async function readPrescription(file, onProgress = () => {}) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (!isPdf) return ocrImages([file], onProgress);

  onProgress(0.02, 'Opening PDF');
  const lib = await loadPdfjs();
  const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = Math.min(pdf.numPages, 5);

  // Digital PDFs carry real text, which is faster and more accurate than OCR.
  let text = '';
  for (let i = 1; i <= pages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += linesFromTextContent(content.items) + '\n';
  }
  if (text.replace(/\s/g, '').length > 40 && parsePrescription(text).length) {
    onProgress(1, 'Done');
    return text;
  }

  // Scanned PDF: render each page to an image and OCR it.
  const images = [];
  for (let i = 1; i <= pages; i++) {
    onProgress(0.05 + (0.1 * i) / pages, 'Preparing pages');
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, canvas }).promise;
    images.push(canvas);
  }
  return ocrImages(images, (p, l) => onProgress(0.15 + p * 0.85, l));
}

/** Score a reading by how many medicines and details it yields, to pick the best pass. */
export function scoreText(text) {
  return parsePrescription(text).reduce((sum, m) => sum + 3 - Math.min(3, m.missing.length), 0)
    + parsePrescription(text).length * 2;
}

async function ocrImages(images, onProgress) {
  onProgress(0.03, 'Loading text reader');
  const Tesseract = await loadTesseract();
  const worker = await Tesseract.createWorker('eng', Tesseract.OEM.LSTM_ONLY, {
    workerPath: `${base}tesseract/worker.min.js`,
    corePath: `${base}tesseract/core`,
    langPath: `${base}tesseract/lang`,
    gzip: true,
    logger: (m) => { if (m.status === 'recognizing text') report(m.progress); },
  });

  // Several attempts, stopping as soon as one finds medicines with their details:
  // 1. shadow-corrected image read as rows (keeps table rows and "name dose timing" lines together)
  // 2. same image with automatic layout detection
  // 3. the original image, in case the correction hurt
  // Later passes only run when earlier ones leave medicines incomplete.
  const passes = [
    { img: 'clean', psm: Tesseract.PSM.SINGLE_COLUMN },
    { img: 'clean', psm: Tesseract.PSM.AUTO },
    { img: 'raw', psm: Tesseract.PSM.SINGLE_COLUMN },
    // 4. scattered words, which suits handwriting where lines wander
    { img: 'clean', psm: Tesseract.PSM.SPARSE_TEXT },
  ];
  let step = 0;
  const totalSteps = passes.length * images.length;
  function report(p) { onProgress(0.1 + (0.88 * (step + p)) / totalSteps, 'Reading prescription'); }

  try {
    const prepared = [];
    for (const img of images) prepared.push(await prepareImage(img));
    let best = { text: '', score: -1 };
    for (const pass of passes) {
      await worker.setParameters({ tessedit_pageseg_mode: pass.psm, preserve_interword_spaces: '1', user_defined_dpi: '300' });
      let text = '';
      for (const p of prepared) {
        const { data } = await worker.recognize(p[pass.img]);
        text += data.text + '\n';
        step++;
      }
      const score = scoreText(text);
      if (score > best.score) best = { text, score };
      const meds = parsePrescription(text);
      if (meds.length && meds.every((m) => m.missing.length <= 1)) break;
    }
    onProgress(1, 'Done');
    return best.text;
  } finally {
    await worker.terminate();
  }
}

/**
 * Returns { raw, clean } canvases. "clean" evens out shadows and uneven lighting from phone
 * photos by dividing each pixel by an estimate of the paper brightness around it.
 */
async function prepareImage(source) {
  let src = source;
  if (source instanceof Blob) {
    try { src = await createImageBitmap(source, { imageOrientation: 'from-image' }); }
    catch { src = await loadImage(source); }
  }
  const w0 = src.width, h0 = src.height;
  const maxSide = 2200;
  const scale = Math.min(1, maxSide / Math.max(w0, h0)) || 1;
  // Upscale small images so text is big enough for the OCR model.
  const up = Math.max(w0, h0) * scale < 2000 ? Math.min(2.5, 2000 / (Math.max(w0, h0) * scale)) : 1;
  const w = Math.round(w0 * scale * up), h = Math.round(h0 * scale * up);

  const raw = document.createElement('canvas');
  raw.width = w; raw.height = h;
  const rctx = raw.getContext('2d', { willReadFrequently: true });
  rctx.fillStyle = '#fff';
  rctx.fillRect(0, 0, w, h);
  rctx.drawImage(src, 0, 0, w, h);
  src.close?.();

  const imgData = rctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000;

  // Background estimate: max over coarse blocks (paper is the brightest thing nearby), then smoothed.
  const B = Math.max(16, Math.round(Math.max(w, h) / 60));
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  let bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const vals = [];
    for (let y = by * B; y < Math.min(h, (by + 1) * B); y += 2) for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x += 2) vals.push(gray[y * w + x]);
    vals.sort((a, b) => a - b);
    bg[by * bw + bx] = vals[Math.floor(vals.length * 0.9)] || 255; // 90th percentile ignores dark text
  }
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(bg.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) { sum += bg[yy * bw + xx]; n++; }
      }
      out[y * bw + x] = sum / n;
    }
    bg = out;
  }

  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, y / B - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, x / B - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      const b = (bg[y0 * bw + x0] * (1 - tx) + bg[y0 * bw + x1] * tx) * (1 - ty)
        + (bg[y1 * bw + x0] * (1 - tx) + bg[y1 * bw + x1] * tx) * ty;
      let v = (gray[y * w + x] / Math.max(40, b)) * 255;
      v = v >= 235 ? 255 : v * 1.08 - 20; // push paper to white, keep text dark
      const j = (y * w + x) * 4;
      d[j] = d[j + 1] = d[j + 2] = v;
    }
  }
  const clean = document.createElement('canvas');
  clean.width = w; clean.height = h;
  clean.getContext('2d').putImageData(imgData, 0, 0);

  // Straighten tilted photos: Tesseract splits lines apart when text is rotated by more than a degree or two.
  const angle = estimateSkew(d, w, h);
  if (Math.abs(angle) >= 0.4) return { raw: rotate(raw, angle), clean: rotate(clean, angle) };
  return { raw, clean };
}

/**
 * Skew angle in degrees via projection profiles: text rows give the sharpest
 * row-by-row ink histogram when the page is level.
 */
export function estimateSkew(rgba, w, h) {
  const step = Math.max(1, Math.round(Math.max(w, h) / 700));
  const pts = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    if (rgba[(y * w + x) * 4] < 110) pts.push(x - w / 2, y - h / 2);
  }
  if (pts.length < 200) return 0;
  const score = (deg) => {
    const a = (deg * Math.PI) / 180, sin = Math.sin(a), cos = Math.cos(a);
    const bins = new Map();
    for (let i = 0; i < pts.length; i += 2) {
      const r = Math.round((pts[i] * sin + pts[i + 1] * cos) / step);
      bins.set(r, (bins.get(r) || 0) + 1);
    }
    let sum = 0;
    for (const v of bins.values()) sum += v * v;
    return sum;
  };
  let best = 0, bestScore = -1;
  for (let deg = -12; deg <= 12; deg += 1) { const sc = score(deg); if (sc > bestScore) { bestScore = sc; best = deg; } }
  for (let deg = best - 0.9; deg <= best + 0.9; deg += 0.1) { const sc = score(deg); if (sc > bestScore) { bestScore = sc; best = deg; } }
  return Math.round(best * 10) / 10;
}

function rotate(canvas, deg) {
  const a = (deg * Math.PI) / 180;
  const w = canvas.width, h = canvas.height;
  const nw = Math.ceil(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)));
  const nh = Math.ceil(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
  const out = document.createElement('canvas');
  out.width = nw; out.height = nh;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, nw, nh);
  ctx.translate(nw / 2, nh / 2);
  ctx.rotate(a);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  return out;
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This image format can’t be opened. Try a JPG or PNG photo.'));
    img.src = URL.createObjectURL(blob);
  });
}

/** PDF.js gives positioned text runs; rebuild them into lines. */
function linesFromTextContent(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str) continue;
    const y = Math.round(it.transform[5]);
    let row = rows.find((r) => Math.abs(r.y - y) <= 3);
    if (!row) rows.push((row = { y, parts: [] }));
    row.parts.push({ x: it.transform[4], s: it.str });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(' '))
    .join('\n');
}

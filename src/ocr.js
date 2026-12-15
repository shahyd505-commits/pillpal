// Reads text from a prescription photo or PDF entirely on this device.
// Uses the bundled Tesseract (OCR) and PDF.js in /vendor. No file is sent anywhere.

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
    pdfjs = await import(`${base}pdfjs/pdf.min.mjs`);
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
  if (text.replace(/\s/g, '').length > 40) {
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

async function ocrImages(images, onProgress) {
  onProgress(0.03, 'Loading text reader');
  const Tesseract = await loadTesseract();
  let page = 0;
  const worker = await Tesseract.createWorker('eng', Tesseract.OEM.LSTM_ONLY, {
    workerPath: `${base}tesseract/worker.min.js`,
    corePath: `${base}tesseract/core`,
    langPath: `${base}tesseract/lang`,
    gzip: true,
    logger: (m) => {
      if (m.status === 'recognizing text') {
        onProgress(0.1 + (0.9 * (page + m.progress)) / images.length, 'Reading prescription');
      } else if (/loading|initializ/.test(m.status)) {
        onProgress(0.05, 'Loading text reader');
      }
    },
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO, preserve_interword_spaces: '1' });
    let text = '';
    for (; page < images.length; page++) {
      const img = images[page] instanceof Blob ? await prepareImage(images[page]) : images[page];
      const { data } = await worker.recognize(img);
      text += data.text + '\n';
    }
    onProgress(1, 'Done');
    return text;
  } finally {
    await worker.terminate();
  }
}

/** Downscale very large phone photos and convert to greyscale with a contrast boost. */
async function prepareImage(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const maxSide = 2400;
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.filter = 'grayscale(1) contrast(1.4)';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return canvas;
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

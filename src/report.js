// Makes a PDF record of one prescription to show a doctor. Built on the device with jsPDF.

const base = new URL('../vendor/jspdf/', import.meta.url).href;
let loading;

function loadJsPdf() {
  if (window.jspdf) return Promise.resolve(window.jspdf);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${base}jspdf.umd.min.js`;
    s.onload = () => resolve(window.jspdf);
    s.onerror = () => { loading = null; reject(new Error('Could not load the PDF maker')); };
    document.head.append(s);
  });
  return loading;
}

/**
 * data: { label, status, details: [[label, value]], medicines: [{ name, line, notes, stats: [[label, value]], doses: [text] }], generated }
 * brand: [r, g, b]
 * Returns a Blob.
 */
export async function makeReport(data, brand = [15, 118, 110]) {
  const { jsPDF } = await loadJsPdf();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 16, H = 297;
  const muted = [93, 110, 107], text = [17, 32, 30], line = [224, 231, 230];
  let y = 0;

  const header = () => {
    doc.setFillColor(...brand).rect(0, 0, W, 14, 'F');
    doc.setTextColor(255).setFont('helvetica', 'bold').setFontSize(11).text('Pillpal', M, 9);
    doc.setFont('helvetica', 'normal').setFontSize(9).text('Prescription record', W - M, 9, { align: 'right' });
    y = 24;
  };
  const ensure = (h) => { if (y + h > H - 18) { doc.addPage(); header(); } };
  const wrap = (str, width, size) => { doc.setFontSize(size); return doc.splitTextToSize(String(str), width); };

  header();
  doc.setTextColor(...text).setFont('helvetica', 'bold').setFontSize(18).text(`${data.label}'s prescription`, M, y);
  y += 7;
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...muted).text(data.status, M, y);
  y += 8;

  // Details, two columns
  if (data.details.length) {
    const colW = (W - 2 * M - 8) / 2;
    for (let i = 0; i < data.details.length; i += 2) {
      const pair = data.details.slice(i, i + 2);
      const heights = pair.map(([, v]) => wrap(v, colW, 11).length);
      const h = 5 + Math.max(...heights) * 5;
      ensure(h);
      pair.forEach(([k, v], j) => {
        const x = M + j * (colW + 8);
        doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...muted).text(k.toUpperCase(), x, y);
        doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...text).text(wrap(v, colW, 11), x, y + 5);
      });
      y += h + 2;
    }
  }

  y += 2;
  doc.setDrawColor(...line).line(M, y, W - M, y);
  y += 8;
  doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...text).text('Medicines', M, y);
  y += 7;

  for (const m of data.medicines) {
    ensure(30);
    doc.setFont('helvetica', 'bold').setFontSize(12).setTextColor(...text).text(m.name, M, y);
    y += 5.5;
    const sub = wrap(m.line, W - 2 * M, 10);
    doc.setFont('helvetica', 'normal').setTextColor(...muted).text(sub, M, y);
    y += sub.length * 4.6;
    if (m.notes) { doc.setTextColor(...brand).text(wrap(m.notes, W - 2 * M, 10), M, y); y += 5; }

    // Stats row
    const cw = (W - 2 * M) / m.stats.length;
    doc.setFillColor(247, 249, 249).roundedRect(M, y, W - 2 * M, 13, 2, 2, 'F');
    m.stats.forEach(([k, v], i) => {
      doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...muted).text(k, M + 3 + i * cw, y + 5);
      doc.setFont('helvetica', 'bold').setFontSize(10.5).setTextColor(...text).text(String(v), M + 3 + i * cw, y + 10.5);
    });
    y += 18;

    if (m.doses.length) {
      doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(...muted).text('DOSES TAKEN', M, y);
      y += 5;
      const cols = 3, colW = (W - 2 * M) / cols;
      doc.setFont('helvetica', 'normal').setFontSize(9.5).setTextColor(...text);
      for (let i = 0; i < m.doses.length; i += cols) {
        ensure(5);
        m.doses.slice(i, i + cols).forEach((d, j) => doc.text(`${i + j + 1}. ${d}`, M + j * colW, y));
        y += 4.8;
      }
    }
    y += 4;
    doc.setDrawColor(...line).line(M, y, W - M, y);
    y += 8;
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...muted);
    doc.text(`Made with Pillpal on ${data.generated}. Dose times were recorded by the patient.`, M, H - 10);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 10, { align: 'right' });
  }
  return doc.output('blob');
}

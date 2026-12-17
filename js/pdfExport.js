/**
 * Pure-JavaScript PDF 1.4 Generator for SiteLedger Property Inspection Reports.
 * Zero external dependencies — embeds native JPEG photos (/DCTDecode), formatted summary table
 * with repeating headers, severity color pills, wrapped typography, and Page X of Y footers.
 */

const PAGE_SIZES = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
};

const COLORS = {
  brand: [0.094, 0.2, 0.184], // #18332f
  brandLight: [0.945, 0.969, 0.965],
  ink: [0.09, 0.129, 0.122],
  muted: [0.42, 0.467, 0.455],
  border: [0.85, 0.84, 0.8],
  zebra: [0.975, 0.975, 0.968],
  white: [1, 1, 1],
  severity: {
    critical: { bg: [0.996, 0.953, 0.949], fg: [0.706, 0.137, 0.094] },
    major: { bg: [1, 0.98, 0.922], fg: [0.71, 0.278, 0.031] },
    minor: { bg: [0.937, 0.965, 1], fg: [0.114, 0.306, 0.847] },
    observation: { bg: [0.941, 0.992, 0.98], fg: [0.059, 0.463, 0.431] },
  },
};

function asciiBytes(str) {
  const arr = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    arr[i] = str.charCodeAt(i) & 0xff;
  }
  return arr;
}

function concatUint8Arrays(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Maps Unicode typography characters to WinAnsi (Latin-1) safe characters and escapes PDF delimiters.
 */
function sanitizePdfText(input) {
  const str = String(input ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?/g, '\n');

  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const ch = str[i];
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += '\\' + ch;
    } else if (code >= 32 && code <= 126) {
      out += ch;
    } else if (code === 0x00b0) {
      // Degree symbol in WinAnsiEncoding (octal 260)
      out += '\\260';
    } else if (code >= 160 && code <= 255) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else if (code === 10 || code === 9) {
      out += ' ';
    } else {
      out += '?';
    }
  }
  return out;
}

/**
 * Estimates width of a plain string in Helvetica / Courier for accurate word wrapping.
 */
function estimateTextWidth(text, fontSize, fontKey = 'F1') {
  if (!text) return 0;
  if (fontKey === 'F3') {
    return text.length * fontSize * 0.6;
  }
  let width = 0;
  const boldFactor = fontKey === 'F2' ? 1.05 : 1.0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('ilI.,;:\'"|![]() '.includes(ch)) width += 0.28;
    else if ('mwMW@%&'.includes(ch)) width += 0.84;
    else if (ch >= 'A' && ch <= 'Z') width += 0.66;
    else if (ch >= '0' && ch <= '9') width += 0.56;
    else width += 0.52;
  }
  return width * fontSize * boldFactor;
}

function wrapText(text, maxWidth, fontSize, fontKey = 'F1') {
  const paragraphs = String(text ?? '').split(/\n/);
  const lines = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (estimateTextWidth(candidate, fontSize, fontKey) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Handle single very long token
        if (estimateTextWidth(word, fontSize, fontKey) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (estimateTextWidth(chunk + ch, fontSize, fontKey) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

/**
 * Parses a JPEG Data URL into raw Uint8Array bytes and extracts pixel width/height from SOF header.
 */
export function decodeJpegDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:image\/jpe?g;base64,(.+)$/i);
  if (!match) return null;

  const b64 = match[1];
  let bytes;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  }

  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  let width = 0;
  let height = 0;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const len = (bytes[offset + 2] << 8) | bytes[offset + 3];
    // SOF0, SOF1, SOF2, SOF3
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
      height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      break;
    }
    if (len < 2) break;
    offset += 2 + len;
  }

  if (!width || !height) return null;
  return { bytes, width, height };
}

class PdfDocBuilder {
  constructor(paperSize = 'a4') {
    const size = PAGE_SIZES[paperSize] || PAGE_SIZES.a4;
    this.pageW = size.width;
    this.pageH = size.height;
    this.margin = 38;
    this.contentW = this.pageW - this.margin * 2;
    this.footerZone = 34;
    this.pages = [];
    this.images = [];
    this.currentPage = null;
    this.y = this.margin;
    this.addPage();
  }

  addPage() {
    this.currentPage = { ops: [], imageNames: new Set() };
    this.pages.push(this.currentPage);
    this.y = this.margin;
    return this.currentPage;
  }

  ensureSpace(neededHeight, onNewPage) {
    if (this.y + neededHeight > this.pageH - this.margin - this.footerZone) {
      this.addPage();
      if (typeof onNewPage === 'function') onNewPage();
      return true;
    }
    return false;
  }

  py(topY) {
    return (this.pageH - topY).toFixed(2);
  }

  setFill(rgb) {
    this.currentPage.ops.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg`);
  }

  setStroke(rgb, lineWidth = 0.75) {
    this.currentPage.ops.push(`${lineWidth.toFixed(2)} w`);
    this.currentPage.ops.push(`${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG`);
  }

  rect(x, y, w, h, { fill, stroke, lineWidth = 0.6 } = {}) {
    const pdfY = this.pageH - (y + h);
    if (fill) this.setFill(fill);
    if (stroke) this.setStroke(stroke, lineWidth);
    const op = fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.currentPage.ops.push(`${x.toFixed(2)} ${pdfY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
  }

  line(x1, y1, x2, y2, stroke = COLORS.border, lineWidth = 0.6) {
    this.setStroke(stroke, lineWidth);
    this.currentPage.ops.push(
      `${x1.toFixed(2)} ${this.py(y1)} m ${x2.toFixed(2)} ${this.py(y2)} l S`
    );
  }

  text(str, x, y, { font = 'F1', size = 9.5, color = COLORS.ink, align = 'left', maxWidth } = {}) {
    const safe = sanitizePdfText(str);
    let drawX = x;
    if (align === 'right' && maxWidth) {
      drawX = x + maxWidth - estimateTextWidth(str, size, font);
    } else if (align === 'center' && maxWidth) {
      drawX = x + (maxWidth - estimateTextWidth(str, size, font)) / 2;
    }
    const baselineY = y + size * 0.82;
    this.setFill(color);
    this.currentPage.ops.push(
      `BT /${font} ${size.toFixed(1)} Tf ${drawX.toFixed(2)} ${this.py(baselineY)} Td (${safe}) Tj ET`
    );
  }

  textLines(lines, x, y, { font = 'F1', size = 9.2, lineHeight = 13, color = COLORS.ink } = {}) {
    let curY = y;
    for (const line of lines) {
      if (line) {
        this.text(line, x, curY, { font, size, color });
      }
      curY += lineHeight;
    }
    return curY;
  }

  registerImage(jpeg) {
    const name = `Im${this.images.length + 1}`;
    this.images.push({ name, ...jpeg });
    return name;
  }

  drawImage(imageName, x, y, w, h) {
    this.currentPage.imageNames.add(imageName);
    const pdfY = this.pageH - (y + h);
    this.currentPage.ops.push(
      `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${pdfY.toFixed(2)} cm /${imageName} Do Q`
    );
  }

  finalizeFooters(reportCode, propertyName) {
    const total = this.pages.length;
    const footerY = this.pageH - this.margin - 14;
    const label = `${reportCode || 'INSPECTION REPORT'}${propertyName ? '  |  ' + propertyName : ''}`;
    for (let i = 0; i < total; i++) {
      this.currentPage = this.pages[i];
      this.line(this.margin, footerY - 6, this.pageW - this.margin, footerY - 6, COLORS.border, 0.5);
      this.text(label.slice(0, 72), this.margin, footerY, {
        font: 'F3',
        size: 7.5,
        color: COLORS.muted,
      });
      this.text(`Page ${i + 1} of ${total}`, this.margin, footerY, {
        font: 'F3',
        size: 7.5,
        color: COLORS.muted,
        align: 'right',
        maxWidth: this.contentW,
      });
    }
  }

  buildBytes() {
    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // 3: F1 Helvetica
    // 4: F2 Helvetica-Bold
    // 5: F3 Courier
    // 6..(5+images.length): Image XObjects
    // Next pairs: Page object + Content stream object
    const objects = [];
    const addObj = (bodyChunks) => {
      const id = objects.length + 1;
      objects.push({ id, chunks: bodyChunks });
      return id;
    };

    // Reserve IDs 1..5
    for (let i = 0; i < 5; i++) objects.push({ id: i + 1, chunks: [] });

    // Fonts
    objects[2].chunks = [asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')];
    objects[3].chunks = [asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')];
    objects[4].chunks = [asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>')];

    // Image XObjects
    const imageObjMap = {};
    for (const img of this.images) {
      const id = addObj([
        asciiBytes(
          `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`
        ),
        img.bytes,
        asciiBytes('\nendstream'),
      ]);
      imageObjMap[img.name] = id;
    }

    // Pages + Content streams
    const pageIds = [];
    for (const page of this.pages) {
      const streamStr = page.ops.join('\n');
      const streamBytes = asciiBytes(streamStr);
      const contentId = addObj([
        asciiBytes(`<< /Length ${streamBytes.length} >>\nstream\n`),
        streamBytes,
        asciiBytes('\nendstream'),
      ]);

      const xobjEntries = Array.from(page.imageNames)
        .map((name) => `/${name} ${imageObjMap[name]} 0 R`)
        .join(' ');
      const xobjDict = xobjEntries ? ` /XObject << ${xobjEntries} >>` : '';

      const pageId = addObj([
        asciiBytes(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.pageW.toFixed(2)} ${this.pageH.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >>${xobjDict} >> /Contents ${contentId} 0 R >>`
        ),
      ]);
      pageIds.push(pageId);
    }

    // Fill Catalog & Pages
    objects[0].chunks = [asciiBytes('<< /Type /Catalog /Pages 2 0 R >>')];
    objects[1].chunks = [
      asciiBytes(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`),
    ];

    // Serialize PDF with exact byte offsets
    const fileParts = [asciiBytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
    let byteOffset = fileParts[0].length;
    const offsets = [0]; // Object 0 free entry

    for (const obj of objects) {
      offsets.push(byteOffset);
      const head = asciiBytes(`${obj.id} 0 obj\n`);
      const tail = asciiBytes('\nendobj\n');
      fileParts.push(head, ...obj.chunks, tail);
      byteOffset += head.length + tail.length;
      for (const c of obj.chunks) byteOffset += c.length;
    }

    const xrefOffset = byteOffset;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i++) {
      xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    fileParts.push(asciiBytes(xref + trailer));

    return concatUint8Arrays(fileParts);
  }
}

/**
 * Generates a print-ready PDF byte array (Uint8Array) from an InspectionReport.
 */
export function generateInspectionPdfBytes(report, settings = {}) {
  const doc = new PdfDocBuilder(settings.paperSize || 'a4');
  const m = doc.margin;
  const cw = doc.contentW;
  const findings = report.findings || [];

  // 1. Header Banner
  const bannerH = 66;
  doc.rect(m, doc.y, cw, bannerH, { fill: COLORS.brand });
  doc.text('PROPERTY & FACILITY INSPECTION REPORT', m + 16, doc.y + 11, {
    font: 'F2',
    size: 7.5,
    color: [0.76, 0.87, 0.85],
  });
  doc.text(report.title || 'Property Inspection Report', m + 16, doc.y + 24, {
    font: 'F2',
    size: 15.5,
    color: COLORS.white,
  });
  doc.text(report.propertyName || report.propertyAddress || 'Site Inspection', m + 16, doc.y + 44, {
    font: 'F1',
    size: 9.5,
    color: [0.88, 0.93, 0.92],
  });
  doc.text(report.reportCode || '', m, doc.y + 14, {
    font: 'F3',
    size: 8.5,
    color: COLORS.white,
    align: 'right',
    maxWidth: cw - 16,
  });
  doc.text(`Date: ${report.inspectionDate || 'N/A'}`, m, doc.y + 29, {
    font: 'F3',
    size: 8.2,
    color: [0.85, 0.92, 0.9],
    align: 'right',
    maxWidth: cw - 16,
  });
  doc.y += bannerH + 14;

  // 2. Metadata Grid (2 rows x 3 cols)
  const metaRows = [
    [
      { label: 'PROPERTY NAME', val: report.propertyName || '—' },
      { label: 'PROPERTY ADDRESS', val: report.propertyAddress || '—' },
      { label: 'PROPERTY TYPE', val: report.propertyType || '—' },
    ],
    [
      { label: 'CLIENT / OWNER', val: report.clientName || '—' },
      {
        label: 'INSPECTOR',
        val: [report.inspectorName, report.inspectorLicense ? `(${report.inspectorLicense})` : '']
          .filter(Boolean)
          .join(' ') || '—',
      },
      {
        label: 'COMPANY / CONDITIONS',
        val: [report.inspectorCompany, report.weatherConditions].filter(Boolean).join(' • ') || '—',
      },
    ],
  ];

  const colW = cw / 3;
  const metaH = 74;
  doc.rect(m, doc.y, cw, metaH, { fill: COLORS.zebra, stroke: COLORS.border });
  for (let r = 0; r < metaRows.length; r++) {
    const rowY = doc.y + 8 + r * 34;
    for (let c = 0; c < 3; c++) {
      const cell = metaRows[r][c];
      const cx = m + c * colW + 10;
      doc.text(cell.label, cx, rowY, { font: 'F2', size: 6.8, color: COLORS.muted });
      const valLines = wrapText(cell.val, colW - 18, 8.4, 'F1').slice(0, 2);
      doc.textLines(valLines, cx, rowY + 10, { font: 'F1', size: 8.4, lineHeight: 10.5, color: COLORS.ink });
    }
  }
  doc.y += metaH + 14;

  // 3. Severity Summary Strip
  const counts = { critical: 0, major: 0, minor: 0, observation: 0 };
  for (const f of findings) if (counts[f.severity] !== undefined) counts[f.severity]++;
  const boxes = [
    { label: 'TOTAL FINDINGS', value: String(findings.length), bg: COLORS.brandLight, fg: COLORS.brand },
    { label: 'CRITICAL', value: String(counts.critical), ...COLORS.severity.critical },
    { label: 'MAJOR', value: String(counts.major), ...COLORS.severity.major },
    { label: 'MINOR', value: String(counts.minor), ...COLORS.severity.minor },
    { label: 'OBSERVATION', value: String(counts.observation), ...COLORS.severity.observation },
  ];
  const gap = 8;
  const boxW = (cw - gap * (boxes.length - 1)) / boxes.length;
  const boxH = 38;
  boxes.forEach((b, idx) => {
    const bx = m + idx * (boxW + gap);
    doc.rect(bx, doc.y, boxW, boxH, { fill: b.bg, stroke: COLORS.border });
    doc.text(b.value, bx, doc.y + 7, { font: 'F2', size: 13.5, color: b.fg, align: 'center', maxWidth: boxW });
    doc.text(b.label, bx, doc.y + 24, { font: 'F2', size: 6.5, color: COLORS.muted, align: 'center', maxWidth: boxW });
  });
  doc.y += boxH + 16;

  // 4. Executive Summary
  if (report.executiveSummary && report.executiveSummary.trim()) {
    doc.text('EXECUTIVE SUMMARY', m, doc.y, { font: 'F2', size: 10, color: COLORS.brand });
    doc.y += 14;
    doc.line(m, doc.y, m + cw, doc.y, COLORS.border, 0.7);
    doc.y += 7;
    const sumLines = wrapText(report.executiveSummary.trim(), cw, 9.2, 'F1');
    doc.ensureSpace(sumLines.length * 13 + 12);
    doc.y = doc.textLines(sumLines, m, doc.y, { font: 'F1', size: 9.2, lineHeight: 13, color: COLORS.ink });
    doc.y += 12;
  }

  // 5. Findings Summary Table
  doc.ensureSpace(70);
  doc.text('INSPECTION FINDINGS SUMMARY', m, doc.y, { font: 'F2', size: 10, color: COLORS.brand });
  doc.y += 14;

  const cols = [
    { key: 'idx', label: '#', w: 24 },
    { key: 'dt', label: 'DATE / TIME', w: 68 },
    { key: 'loc', label: 'LOCATION', w: 102 },
    { key: 'sev', label: 'SEVERITY', w: 58 },
    { key: 'prob', label: 'PROBLEM FOUND & ACTION', w: cw - 24 - 68 - 102 - 58 - 44 },
    { key: 'ph', label: 'PHOTOS', w: 44 },
  ];

  const drawTableHeader = () => {
    const hh = 21;
    doc.rect(m, doc.y, cw, hh, { fill: COLORS.brand });
    let x = m;
    for (const col of cols) {
      doc.text(col.label, x + 5, doc.y + 6.5, { font: 'F2', size: 7.2, color: COLORS.white });
      x += col.w;
    }
    doc.y += hh;
  };

  drawTableHeader();

  if (findings.length === 0) {
    doc.rect(m, doc.y, cw, 28, { fill: COLORS.zebra, stroke: COLORS.border });
    doc.text('No findings recorded in this inspection report.', m + 10, doc.y + 9, {
      font: 'F1',
      size: 8.8,
      color: COLORS.muted,
    });
    doc.y += 38;
  } else {
    findings.forEach((f, idx) => {
      const dtText = `${f.date || '—'}\n${f.time || ''}`.trim();
      const locText = [f.area || 'Unspecified Area', f.gpsCoords ? `GPS: ${f.gpsCoords}` : '']
        .filter(Boolean)
        .join('\n');
      const probBody = [
        f.problemFound || f.rawComments || '—',
        f.recommendedAction ? `Action: ${f.recommendedAction}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const photoRef =
        (f.photos || []).length > 0
          ? (f.photos || []).map((_, pi) => `Fig ${idx + 1}.${pi + 1}`).join('\n')
          : 'None';

      const dtLines = wrapText(dtText, cols[1].w - 10, 7.6, 'F3');
      const locLines = wrapText(locText, cols[2].w - 10, 8, 'F1');
      const probLines = wrapText(probBody, cols[4].w - 10, 8.2, 'F1');
      const phLines = wrapText(photoRef, cols[5].w - 8, 7.4, 'F3');

      const maxLines = Math.max(dtLines.length, locLines.length, probLines.length, phLines.length, 2);
      const rowH = Math.max(26, maxLines * 11 + 12);

      doc.ensureSpace(rowH, drawTableHeader);

      const rowBg = idx % 2 === 1 ? COLORS.zebra : COLORS.white;
      doc.rect(m, doc.y, cw, rowH, { fill: rowBg, stroke: COLORS.border, lineWidth: 0.4 });

      let x = m;
      doc.text(`#${idx + 1}`, x + 5, doc.y + 6, { font: 'F2', size: 8.2, color: COLORS.brand });
      x += cols[0].w;

      doc.textLines(dtLines, x + 5, doc.y + 6, { font: 'F3', size: 7.5, lineHeight: 10.5, color: COLORS.ink });
      x += cols[1].w;

      doc.textLines(locLines, x + 5, doc.y + 6, { font: 'F1', size: 8, lineHeight: 10.8, color: COLORS.ink });
      x += cols[2].w;

      const sevStyle = COLORS.severity[f.severity] || COLORS.severity.observation;
      doc.rect(x + 4, doc.y + 5, cols[3].w - 8, 15, { fill: sevStyle.bg });
      doc.text((f.severity || 'minor').toUpperCase(), x + 4, doc.y + 8.5, {
        font: 'F2',
        size: 6.8,
        color: sevStyle.fg,
        align: 'center',
        maxWidth: cols[3].w - 8,
      });
      x += cols[3].w;

      doc.textLines(probLines, x + 5, doc.y + 6, { font: 'F1', size: 8.2, lineHeight: 11, color: COLORS.ink });
      x += cols[4].w;

      doc.textLines(phLines, x + 4, doc.y + 6, { font: 'F3', size: 7.3, lineHeight: 10.5, color: COLORS.muted });

      doc.y += rowH;
    });
    doc.y += 18;
  }

  // 6. Detailed Findings & Photographic Evidence Gallery
  if (findings.length > 0) {
    doc.ensureSpace(80);
    doc.text('DETAILED FINDINGS & PHOTOGRAPHIC EVIDENCE', m, doc.y, {
      font: 'F2',
      size: 10,
      color: COLORS.brand,
    });
    doc.y += 14;
    doc.line(m, doc.y, m + cw, doc.y, COLORS.border, 0.7);
    doc.y += 10;

    findings.forEach((f, idx) => {
      const sevStyle = COLORS.severity[f.severity] || COLORS.severity.observation;
      const probLines = wrapText(f.problemFound || f.rawComments || 'No description provided.', cw - 20, 9, 'F1');
      const actLines = f.recommendedAction ? wrapText(f.recommendedAction, cw - 20, 8.8, 'F1') : [];
      const textBlockH = 34 + probLines.length * 12.5 + (actLines.length ? actLines.length * 12 + 20 : 0) + 12;

      doc.ensureSpace(Math.min(textBlockH + 170, 260));

      // Finding card header
      doc.rect(m, doc.y, cw, 24, { fill: COLORS.brandLight, stroke: COLORS.border });
      doc.text(`FINDING #${idx + 1}  —  ${f.category || 'General'}`, m + 10, doc.y + 7, {
        font: 'F2',
        size: 9,
        color: COLORS.brand,
      });
      doc.rect(m + cw - 72, doc.y + 4.5, 64, 15, { fill: sevStyle.bg });
      doc.text((f.severity || 'minor').toUpperCase(), m + cw - 72, doc.y + 8, {
        font: 'F2',
        size: 7.2,
        color: sevStyle.fg,
        align: 'center',
        maxWidth: 64,
      });
      doc.y += 29;

      // Date, Time, Location strip
      const metaLine = `Date/Time: ${f.date || '—'} ${f.time || ''}   |   Location: ${f.area || '—'}${f.gpsCoords ? ` (${f.gpsCoords})` : ''}`;
      const metaWrapped = wrapText(metaLine, cw - 8, 8, 'F3');
      doc.y = doc.textLines(metaWrapped, m + 4, doc.y, { font: 'F3', size: 8, lineHeight: 11, color: COLORS.muted });
      doc.y += 4;

      // Problem Found
      doc.text('Problem Found:', m + 4, doc.y, { font: 'F2', size: 8.5, color: COLORS.ink });
      doc.y += 12;
      doc.y = doc.textLines(probLines, m + 4, doc.y, { font: 'F1', size: 9, lineHeight: 12.5, color: COLORS.ink });
      doc.y += 5;

      // Recommended Action
      if (actLines.length > 0) {
        doc.ensureSpace(actLines.length * 12 + 20);
        doc.text('Recommended Action:', m + 4, doc.y, { font: 'F2', size: 8.5, color: COLORS.brand });
        doc.y += 12;
        doc.y = doc.textLines(actLines, m + 4, doc.y, { font: 'F1', size: 8.8, lineHeight: 12, color: COLORS.ink });
        doc.y += 6;
      }

      // Photos (2-up grid or single wide)
      const photos = f.photos || [];
      if (photos.length > 0) {
        const perRow = photos.length === 1 ? 1 : 2;
        const pGap = 10;
        const cellW = perRow === 1 ? Math.min(cw, 360) : (cw - pGap) / 2;
        const maxImgH = perRow === 1 ? 215 : 165;

        for (let pIdx = 0; pIdx < photos.length; pIdx += perRow) {
          const slice = photos.slice(pIdx, pIdx + perRow);
          doc.ensureSpace(maxImgH + 40);

          let rowMaxH = 0;
          slice.forEach((ph, offsetIdx) => {
            const jpeg = decodeJpegDataUrl(ph.annotatedDataUrl || ph.originalDataUrl);
            const px = m + offsetIdx * (cellW + pGap);
            const figLabel = `Fig ${idx + 1}.${pIdx + offsetIdx + 1}`;
            const captionText = [
              `${figLabel}${ph.caption ? ': ' + ph.caption : ''}`,
              [ph.exifDate ? `${ph.exifDate} ${ph.exifTime || ''}`.trim() : '', ph.gpsCoords || '']
                .filter(Boolean)
                .join(' • '),
            ]
              .filter(Boolean)
              .join('\n');
            const capLines = wrapText(captionText, cellW - 8, 7.6, 'F1').slice(0, 3);
            const capH = capLines.length * 10 + 8;

            if (jpeg) {
              const scale = Math.min((cellW - 8) / jpeg.width, maxImgH / jpeg.height);
              const drawW = jpeg.width * scale;
              const drawH = jpeg.height * scale;
              const imgName = doc.registerImage(jpeg);

              doc.rect(px, doc.y, cellW, drawH + capH + 8, { fill: COLORS.zebra, stroke: COLORS.border });
              doc.drawImage(imgName, px + (cellW - drawW) / 2, doc.y + 4, drawW, drawH);
              doc.textLines(capLines, px + 5, doc.y + drawH + 8, {
                font: 'F1',
                size: 7.6,
                lineHeight: 10,
                color: COLORS.muted,
              });
              rowMaxH = Math.max(rowMaxH, drawH + capH + 12);
            }
          });
          doc.y += rowMaxH + 6;
        }
      }

      doc.y += 10;
    });
  }

  // 7. Inspector Sign-off
  doc.ensureSpace(64);
  doc.line(m, doc.y, m + cw, doc.y, COLORS.border, 0.8);
  doc.y += 14;
  const sigW = (cw - 30) / 2;
  doc.text('INSPECTOR SIGNATURE', m, doc.y, { font: 'F2', size: 7.2, color: COLORS.muted });
  doc.text('DATE SIGNED', m + sigW + 30, doc.y, { font: 'F2', size: 7.2, color: COLORS.muted });
  doc.line(m, doc.y + 28, m + sigW, doc.y + 28, COLORS.ink, 0.7);
  doc.line(m + sigW + 30, doc.y + 28, m + cw, doc.y + 28, COLORS.ink, 0.7);
  doc.text(
    [report.inspectorName, report.inspectorCompany].filter(Boolean).join(' — ') || 'Inspector',
    m,
    doc.y + 33,
    { font: 'F1', size: 8.2, color: COLORS.ink }
  );
  doc.text(report.inspectionDate || '', m + sigW + 30, doc.y + 33, {
    font: 'F3',
    size: 8.2,
    color: COLORS.ink,
  });

  doc.finalizeFooters(report.reportCode, report.propertyName);
  return doc.buildBytes();
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function buildInspectionPdfArtifact(report, settings = {}) {
  const bytes = generateInspectionPdfBytes(report, settings);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const slug = (report.propertyName || report.title || 'inspection-report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const filename = `${slug || 'inspection-report'}-${report.inspectionDate || 'report'}.pdf`;
  const blobUrl = URL.createObjectURL(blob);

  return {
    bytes,
    blob,
    blobUrl,
    filename,
    sizeBytes: bytes.length,
    getDataUrl() {
      return `data:application/pdf;base64,${bytesToBase64(bytes)}`;
    },
    revoke() {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    },
  };
}

export function downloadInspectionPdf(report, settings = {}) {
  const artifact = buildInspectionPdfArtifact(report, settings);
  const a = document.createElement('a');
  a.href = artifact.blobUrl;
  a.download = artifact.filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Keep blob URL alive for 60s so mobile download managers / confirmation prompts do not abort
  setTimeout(() => artifact.revoke(), 60000);
  return artifact.filename;
}

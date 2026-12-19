import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseExifFromBuffer, parseExifDateTime, dmsToDecimal } from '../js/exif.js';
import { draftFindingOffline, draftExecutiveSummaryOffline } from '../js/aiDraft.js';
import { generateInspectionPdfBytes, decodeJpegDataUrl } from '../js/pdfExport.js';
import {
  formatReportEmailSubject,
  formatReportEmailBody,
  buildGmailComposeUrl,
  buildRawMimeEmailWithPdf,
} from '../js/gmailSend.js';
import {
  PROPERTY_TYPES,
  FINDING_CATEGORIES,
  createBlankReport,
  duplicateReportRecord,
  encodeReportSaveCode,
  parseImportedBackupJson,
} from '../js/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Builds a minimal valid JPEG containing an APP1 EXIF segment with DateTimeOriginal & GPS IFD.
 */
function createSyntheticExifJpeg() {
  const buf = new ArrayBuffer(512);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i++) u8[off + i] = str.charCodeAt(i);
  };

  // SOI + APP1
  view.setUint16(0, 0xffd8, false);
  view.setUint16(2, 0xffe1, false);
  view.setUint16(4, 480, false); // APP1 length
  writeAscii(6, 'Exif\0\0');

  const tiff = 12;
  // Little-endian TIFF header
  writeAscii(tiff, 'II');
  view.setUint16(tiff + 2, 42, true);
  view.setUint32(tiff + 4, 8, true); // IFD0 at tiff + 8

  // IFD0: 3 entries (Model, ExifIFDPointer, GPSInfoIFDPointer)
  const ifd0 = tiff + 8;
  view.setUint16(ifd0, 3, true);

  // Entry 0: Model (0x0110), ASCII, count 10, offset 100
  const e0 = ifd0 + 2;
  view.setUint16(e0, 0x0110, true);
  view.setUint16(e0 + 2, 2, true);
  view.setUint32(e0 + 4, 10, true);
  view.setUint32(e0 + 8, 100, true);
  writeAscii(tiff + 100, 'iPhone 16\0');

  // Entry 1: ExifIFDPointer (0x8769), LONG, count 1, value = 120
  const e1 = e0 + 12;
  view.setUint16(e1, 0x8769, true);
  view.setUint16(e1 + 2, 4, true);
  view.setUint32(e1 + 4, 1, true);
  view.setUint32(e1 + 8, 120, true);

  // Entry 2: GPSInfoIFDPointer (0x8825), LONG, count 1, value = 180
  const e2 = e1 + 12;
  view.setUint16(e2, 0x8825, true);
  view.setUint16(e2 + 2, 4, true);
  view.setUint32(e2 + 4, 1, true);
  view.setUint32(e2 + 8, 180, true);

  // Exif IFD at tiff + 120: 1 entry (DateTimeOriginal 0x9003)
  const exifIfd = tiff + 120;
  view.setUint16(exifIfd, 1, true);
  view.setUint16(exifIfd + 2, 0x9003, true);
  view.setUint16(exifIfd + 4, 2, true);
  view.setUint32(exifIfd + 6, 20, true);
  view.setUint32(exifIfd + 10, 144, true);
  writeAscii(tiff + 144, '2026:12:14 09:42:15\0');

  // GPS IFD at tiff + 180: 4 entries (LatRef, Lat, LngRef, Lng)
  const gpsIfd = tiff + 180;
  view.setUint16(gpsIfd, 4, true);

  // LatRef 'N'
  const g0 = gpsIfd + 2;
  view.setUint16(g0, 0x0001, true);
  view.setUint16(g0 + 2, 2, true);
  view.setUint32(g0 + 4, 2, true);
  writeAscii(g0 + 8, 'N\0');

  // Lat [22, 16, 49.512] -> 22.28042
  const g1 = g0 + 12;
  view.setUint16(g1, 0x0002, true);
  view.setUint16(g1 + 2, 5, true);
  view.setUint32(g1 + 4, 3, true);
  view.setUint32(g1 + 8, 250, true);
  view.setUint32(tiff + 250, 22, true);
  view.setUint32(tiff + 254, 1, true);
  view.setUint32(tiff + 258, 16, true);
  view.setUint32(tiff + 262, 1, true);
  view.setUint32(tiff + 266, 49512, true);
  view.setUint32(tiff + 270, 1000, true);

  // LngRef 'E'
  const g2 = g1 + 12;
  view.setUint16(g2, 0x0003, true);
  view.setUint16(g2 + 2, 2, true);
  view.setUint32(g2 + 4, 2, true);
  writeAscii(g2 + 8, 'E\0');

  // Lng [114, 10, 23.448] -> 114.17318
  const g3 = g2 + 12;
  view.setUint16(g3, 0x0004, true);
  view.setUint16(g3 + 2, 5, true);
  view.setUint32(g3 + 4, 3, true);
  view.setUint32(g3 + 8, 280, true);
  view.setUint32(tiff + 280, 114, true);
  view.setUint32(tiff + 284, 1, true);
  view.setUint32(tiff + 288, 10, true);
  view.setUint32(tiff + 292, 1, true);
  view.setUint32(tiff + 296, 23448, true);
  view.setUint32(tiff + 300, 1000, true);

  // EOI
  view.setUint16(486, 0xffd9, false);
  return buf;
}

test('EXIF parser extracts DateTimeOriginal, GPS coordinates, and camera model', () => {
  const meta = parseExifFromBuffer(createSyntheticExifJpeg());
  assert.equal(meta.date, '2026-12-14');
  assert.equal(meta.time, '09:42');
  assert.equal(meta.camera, 'iPhone 16');
  assert.ok(Math.abs(meta.latitude - 22.28042) < 0.0001);
  assert.ok(Math.abs(meta.longitude - 114.17318) < 0.0001);
  assert.equal(meta.gpsFormatted, '22.28042° N, 114.17318° E');
  assert.equal(meta.source, 'exif');
});

test('EXIF date and DMS conversion helpers handle edge cases', () => {
  assert.deepEqual(parseExifDateTime('2026:05:08 14:22:09'), { date: '2026-05-08', time: '14:22' });
  assert.equal(parseExifDateTime('0000:00:00 00:00:00'), null);
  assert.equal(dmsToDecimal([37, 46, 29.64], 'S'), -37.7749);
});

test('Offline AI drafting produces formal findings mapped to the 5 inspection categories and executive summary', () => {
  assert.deepEqual(FINDING_CATEGORIES, [
    'Cleaning',
    'Facilities maintenance',
    'Gardening',
    'Security',
    'Others',
  ]);

  const elec = draftFindingOffline({
    rawComments: 'open breaker slot in electrical panel and missing labels',
    area: 'B1 Electrical Room',
    photoCount: 1,
  });
  assert.equal(elec.suggestedCategory, 'Facilities maintenance');
  assert.equal(elec.suggestedSeverity, 'critical');
  assert.match(elec.problemFound, /B1 Electrical Room/);
  assert.match(elec.recommendedAction, /licensed electrical contractor/i);

  const cleaning = draftFindingOffline({
    rawComments: 'dirty corridor floor with rubbish near lift lobby',
    area: 'Level 2 Lobby',
  });
  assert.equal(cleaning.suggestedCategory, 'Cleaning');

  const gardening = draftFindingOffline({
    rawComments: 'overgrown hedge and dead plants in courtyard planter',
    area: 'Main Courtyard',
  });
  assert.equal(gardening.suggestedCategory, 'Gardening');

  const security = draftFindingOffline({
    rawComments: 'broken magnetic lock on rear fire gate and CCTV camera offline',
    area: 'Rear Service Entrance',
  });
  assert.equal(security.suggestedCategory, 'Security');

  const summary = draftExecutiveSummaryOffline({
    propertyName: 'Harborview Plaza',
    inspectionDate: '2026-12-14',
    findings: [
      { severity: 'critical', category: 'Security', area: 'Rear Service Entrance' },
      { severity: 'major', category: 'Facilities maintenance', area: 'Main Roof' },
    ],
  });
  assert.match(summary.executiveSummary, /Harborview Plaza/);
  assert.match(summary.executiveSummary, /1 Critical/);
  assert.match(summary.executiveSummary, /1 Major/);
});

test('Pure-JS PDF 1.4 generator embeds real JPEG photo and builds valid PDF structure without GPS field', async () => {
  const samplePath = path.resolve(__dirname, '../assets/samples/ceiling-leak.jpg');
  const jpgBuf = await fs.readFile(samplePath);
  const dataUrl = `data:image/jpeg;base64,${jpgBuf.toString('base64')}`;

  const decoded = decodeJpegDataUrl(dataUrl);
  assert.ok(decoded, 'Should decode real sample JPEG');
  assert.ok(decoded.width > 100 && decoded.height > 100);

  const pdfBytes = generateInspectionPdfBytes({
    reportCode: 'INSP-TEST-001',
    title: 'Annual Property Inspection',
    propertyName: 'Park Island',
    propertyAddress: '8, Park Lai Road, Ma Wan, N.T.',
    propertyType: 'Residential',
    inspectorName: 'Alex Chen',
    inspectorCompany: 'Kai Shing',
    inspectionDate: '2026-12-14',
    weatherConditions: 'Clear, 20°C',
    executiveSummary: 'Inspection identified one major moisture stain requiring HVAC condensate review.',
    findings: [
      {
        date: '2026-12-14',
        time: '10:05',
        area: 'Level 6 — Unit 6B Ceiling',
        category: 'Facilities maintenance',
        severity: 'major',
        problemFound: 'Moisture stain and peeling paint near ceiling HVAC diffuser.',
        recommendedAction: 'Inspect overhead condensate pan and refinish drywall.',
        photos: [
          {
            originalDataUrl: dataUrl,
            annotatedDataUrl: dataUrl,
            caption: 'Ceiling moisture stain near diffuser',
            exifDate: '2026-12-14',
            exifTime: '10:05',
          },
        ],
      },
    ],
  });

  const text = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'), 'PDF starts with %PDF-1.4');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'PDF ends with %%EOF');
  assert.match(text, /\/Subtype \/Image/);
  assert.match(text, /\/Filter \/DCTDecode/);
  assert.match(text, /Park Island/);
  assert.match(text, /Kai Shing/);
  assert.match(text, /Level 6 - Unit 6B Ceiling/);
  assert.ok(!text.includes('GPS:'), 'PDF output does not include GPS coordinates');
  assert.ok(!text.includes('CLIENT / OWNER'), 'PDF output does not include Client / Owner field');
  assert.match(text, /Page 1 of /);
  assert.ok(!text.includes('NaN'), 'No NaN coordinates in PDF stream');
});

test('Default blank report uses Park Island, Ma Wan address, Residential type, Kai Shing, and omits client/license', () => {
  assert.deepEqual(PROPERTY_TYPES, ['Residential', 'Commercial', 'Office', 'Industrial', 'Others']);
  const blank = createBlankReport();
  assert.equal(blank.propertyName, 'Park Island');
  assert.equal(blank.propertyAddress, '8, Park Lai Road, Ma Wan, N.T.');
  assert.equal(blank.propertyType, 'Residential');
  assert.equal(blank.inspectorCompany, 'Kai Shing');
  assert.equal('clientName' in blank, false);
  assert.equal('inspectorLicense' in blank, false);
});

test('Gmail delivery helpers format report summary and build RFC 2822 MIME PDF attachment', () => {
  const sampleReport = {
    reportCode: 'INSP-2026-01',
    title: 'Annual Property Inspection',
    propertyName: 'Harborview Plaza',
    propertyAddress: '288 Harbour Road',
    inspectionDate: '2026-12-14',
    inspectorName: 'Alex Chen',
    findings: [
      {
        date: '2026-12-14',
        time: '09:18',
        area: 'B1 Electrical Room',
        category: 'Facilities maintenance',
        severity: 'critical',
        problemFound: 'Open breaker slot exposed on dead-front cover.',
        recommendedAction: 'Install UL-listed filler blank immediately.',
        photos: [{}],
      },
    ],
  };

  const subject = formatReportEmailSubject(sampleReport);
  assert.match(subject, /Harborview Plaza/);
  assert.match(subject, /INSP-2026-01/);

  const body = formatReportEmailBody(sampleReport);
  assert.match(body, /B1 Electrical Room/);
  assert.match(body, /Open breaker slot/);
  assert.ok(!body.includes('GPS:'), 'Email body does not include GPS coordinates');

  const composeUrl = buildGmailComposeUrl({ to: 'owner@gmail.com', subject, body });
  assert.ok(composeUrl.startsWith('https://mail.google.com/mail/?'));
  assert.match(composeUrl, /to=owner%40gmail\.com/);

  const { mime, raw } = buildRawMimeEmailWithPdf({
    to: 'owner@gmail.com',
    subject,
    body,
    filename: 'harborview-report.pdf',
    pdfBase64: Buffer.from('%PDF-1.4\n%%EOF').toString('base64'),
  });
  assert.match(mime, /To: owner@gmail\.com/);
  assert.match(mime, /Content-Type: application\/pdf; name="harborview-report\.pdf"/);
  assert.match(mime, /Content-Disposition: attachment; filename="harborview-report\.pdf"/);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(raw), 'Gmail API raw payload must be valid base64url');
});

test('Save & Load helpers support SLR1 Save Codes, multi-report backups, and safe duplication', () => {
  const original = {
    id: 'rpt-orig-1',
    reportCode: 'INSP-20261217-101',
    title: 'Quarterly Facility Audit',
    propertyName: 'Pacific Tower',
    propertyAddress: '88 Queensway, Admiralty',
    inspectionDate: '2026-12-17',
    findings: [
      {
        id: 'fnd-1',
        date: '2026-12-17',
        time: '10:30',
        area: 'Level 12 Chiller Room',
        gpsCoords: '22.27830° N, 114.16540° E',
        severity: 'major',
        category: 'HVAC & Mechanical',
        problemFound: 'Condensate drain pan overflowing.',
        recommendedAction: 'Flush condensate line.',
        photos: [{ id: 'ph-1', originalDataUrl: 'data:image/jpeg;base64,/9j/4AAQ', caption: 'Drain pan' }],
      },
    ],
  };

  // 1. Save Code round-trip (with photos)
  const codeWithPhotos = encodeReportSaveCode(original, { includePhotos: true });
  assert.ok(codeWithPhotos.startsWith('SLR1:'));
  const restored = parseImportedBackupJson(codeWithPhotos);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].propertyName, 'Pacific Tower');
  assert.equal(restored[0].findings[0].area, 'Level 12 Chiller Room');
  assert.equal(restored[0].findings[0].photos.length, 1);
  assert.notEqual(restored[0].id, original.id, 'Imported report gets fresh unique ID');

  // 2. Save Code without photos (lightweight mode)
  const codeNoPhotos = encodeReportSaveCode(original, { includePhotos: false });
  const restoredNoPhotos = parseImportedBackupJson(codeNoPhotos);
  assert.equal(restoredNoPhotos[0].findings[0].photos.length, 0);
  assert.equal(original.findings[0].photos.length, 1, 'Original report was not mutated');

  // 3. Multi-report backup parsing + duplication
  const copy = duplicateReportRecord(original);
  assert.equal(copy.propertyName, 'Pacific Tower (Copy)');
  assert.notEqual(copy.id, original.id);
  const multiJson = JSON.stringify({
    format: 'siteledger-full-backup',
    version: 1,
    reports: [original, copy],
  });
  const loadedMulti = parseImportedBackupJson(multiJson);
  assert.equal(loadedMulti.length, 2);
  assert.equal(loadedMulti[0].propertyName, 'Pacific Tower');
  assert.equal(loadedMulti[1].propertyName, 'Pacific Tower (Copy)');
});

/**
 * Gmail & Email Delivery Module for SiteLedger Inspection Reports.
 * Supports:
 * 1. Direct automated PDF attachment delivery via a personal Google Apps Script Web App (free, 1-tap from iPhone)
 * 2. Direct automated PDF attachment delivery via Google Gmail REST API (OAuth access token, RFC 2822 MIME)
 * 3. Native mobile Share Sheet to Gmail app (with PDF file attached)
 * 4. Zero-setup Gmail Web Compose & Mailto links pre-filled with formatted report findings
 */

export const APPS_SCRIPT_TEMPLATE = `function getSiteLedgerFolder_() {
  var name = 'SiteLedger_Reports';
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'list';
  var folder = getSiteLedgerFolder_();
  if (action === 'load' && e.parameter.fileId) {
    var file = DriveApp.getFileById(e.parameter.fileId);
    return ContentService.createTextOutput(file.getBlob().getDataAsString())
      .setMimeType(ContentService.MimeType.JSON);
  }
  var files = folder.getFiles();
  var items = [];
  while (files.hasNext()) {
    var f = files.next();
    if (f.getName().slice(-5) === '.json') {
      items.push({
        fileId: f.getId(),
        name: f.getName(),
        updatedAt: f.getLastUpdated().toISOString(),
        sizeBytes: f.getSize()
      });
    }
  }
  items.sort(function(a, b) { return b.updatedAt.localeCompare(a.updatedAt); });
  return ContentService.createTextOutput(JSON.stringify({ ok: true, items: items }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var data = JSON.parse(e.postData.contents);
  if (data.action === 'save_report' && data.report) {
    var folder = getSiteLedgerFolder_();
    var fileName = (data.filename || 'inspection-report.siteledger.json').replace(/[\\/\\\\]+/g, '-');
    var content = JSON.stringify({ format: 'siteledger-inspection-backup', version: 1, savedAt: new Date().toISOString(), report: data.report });
    var existing = folder.getFilesByName(fileName);
    var savedFile = existing.hasNext()
      ? existing.next().setContent(content)
      : folder.createFile(fileName, content, MimeType.PLAIN_TEXT);
    return ContentService.createTextOutput(JSON.stringify({ ok: true, fileId: savedFile.getId(), name: fileName }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  var pdfBytes = Utilities.base64Decode(data.pdfBase64);
  var pdfBlob = Utilities.newBlob(pdfBytes, 'application/pdf', data.filename || 'inspection-report.pdf');
  MailApp.sendEmail({
    to: data.to,
    subject: data.subject || 'Property Inspection Report',
    body: data.body || 'Please find the attached inspection report PDF.',
    attachments: [pdfBlob]
  });
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}`;

export function formatReportEmailSubject(report) {
  const prop = report.propertyName || report.title || 'Property Inspection';
  const date = report.inspectionDate ? ` (${report.inspectionDate})` : '';
  const code = report.reportCode ? ` [${report.reportCode}]` : '';
  return `Inspection Report: ${prop}${date}${code}`;
}

export function formatReportEmailBody(report) {
  const findings = report.findings || [];
  const counts = { critical: 0, major: 0, minor: 0, observation: 0 };
  for (const f of findings) {
    if (counts[f.severity] !== undefined) counts[f.severity]++;
  }

  const lines = [
    `PROPERTY & FACILITY INSPECTION REPORT`,
    `=====================================`,
    `Report Title: ${report.title || 'Property Inspection Report'}`,
    `Report Code:  ${report.reportCode || 'N/A'}`,
    `Property:     ${report.propertyName || 'N/A'}`,
    `Address:      ${report.propertyAddress || 'N/A'}`,
    `Date:         ${report.inspectionDate || 'N/A'}`,
    `Inspector:    ${[report.inspectorName, report.inspectorCompany].filter(Boolean).join(' — ') || 'N/A'}`,
    `Summary:      ${findings.length} total (${counts.critical} Critical, ${counts.major} Major, ${counts.minor} Minor, ${counts.observation} Observation)`,
    '',
  ];

  if (report.executiveSummary && report.executiveSummary.trim()) {
    lines.push('EXECUTIVE SUMMARY', '-----------------', report.executiveSummary.trim(), '');
  }

  lines.push('FINDINGS LIST', '-------------');
  if (findings.length === 0) {
    lines.push('No findings recorded.');
  } else {
    findings.forEach((f, idx) => {
      const loc = [f.area || 'Unspecified Area', f.gpsCoords ? `GPS: ${f.gpsCoords}` : ''].filter(Boolean).join(' | ');
      const photoCount = (f.photos || []).length;
      lines.push(
        `${idx + 1}. [${(f.severity || 'minor').toUpperCase()} - ${f.category || 'General'}]`,
        `   Date/Time: ${f.date || 'N/A'} ${f.time || ''}`.trimEnd(),
        `   Location:  ${loc}`,
        `   Problem:   ${f.problemFound || f.rawComments || 'N/A'}`,
        ...(f.recommendedAction ? [`   Action:    ${f.recommendedAction}`] : []),
        `   Photos:    ${photoCount} attached in PDF report`,
        ''
      );
    });
  }

  lines.push('Generated with SiteLedger Property Inspection Studio.');
  return lines.join('\n');
}

export function buildGmailComposeUrl({ to = '', subject = '', body = '' }) {
  const params = new URLSearchParams();
  params.set('view', 'cm');
  params.set('fs', '1');
  if (to) params.set('to', to.trim());
  if (subject) params.set('su', subject);
  // Keep URL safely under mobile browser length limits
  if (body) params.set('body', body.slice(0, 1800));
  return `https://mail.google.com/mail/?${params.toString()}`;
}

export function buildMailtoUrl({ to = '', subject = '', body = '' }) {
  const encodedTo = encodeURIComponent((to || '').trim());
  const params = new URLSearchParams();
  if (subject) params.set('subject', subject);
  if (body) params.set('body', body.slice(0, 1800));
  return `mailto:${encodedTo}?${params.toString().replace(/\+/g, '%20')}`;
}

function toBase64Url(str) {
  let b64;
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    b64 = btoa(bin);
  } else {
    b64 = Buffer.from(str, 'utf8').toString('base64');
  }
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function wrapBase64Lines(b64, lineLength = 76) {
  const out = [];
  for (let i = 0; i < b64.length; i += lineLength) {
    out.push(b64.slice(i, i + lineLength));
  }
  return out.join('\r\n');
}

/**
 * Builds an RFC 2822 multipart/mixed MIME email with a PDF attachment,
 * encoded as base64url for Google Gmail REST API (`messages.send`).
 */
export function buildRawMimeEmailWithPdf({ to, subject, body, filename, pdfBase64 }) {
  const cleanTo = String(to || '').replace(/[\r\n]/g, '').trim();
  const cleanSubject = String(subject || 'Property Inspection Report').replace(/[\r\n]/g, ' ').trim();
  const safeFilename = String(filename || 'inspection-report.pdf').replace(/["\r\n]/g, '');
  const boundary = `siteledger_pdf_${Date.now().toString(36)}`;

  const mime = [
    `To: ${cleanTo}`,
    `Subject: ${cleanSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    String(body || '').replace(/\r?\n/g, '\r\n'),
    '',
    `--${boundary}`,
    `Content-Type: application/pdf; name="${safeFilename}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safeFilename}"`,
    '',
    wrapBase64Lines(pdfBase64 || ''),
    '',
    `--${boundary}--`,
  ].join('\r\n');

  return {
    mime,
    raw: toBase64Url(mime),
  };
}

/**
 * Sends the PDF report directly via Google Gmail REST API using a user-supplied OAuth access token.
 */
export async function sendViaGmailApi({ accessToken, to, subject, body, filename, pdfBase64 }) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('Gmail OAuth Access Token is required.');
  }
  if (!to || !to.trim()) {
    throw new Error('Recipient Gmail address is required.');
  }
  const { raw } = buildRawMimeEmailWithPdf({ to, subject, body, filename, pdfBase64 });

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gmail API error (${res.status}): ${errText.slice(0, 180) || res.statusText}`);
  }
  return res.json();
}

/**
 * Sends the PDF report directly via the user's personal Google Apps Script Web App URL.
 * Uses `text/plain` content-type to avoid CORS preflight blocking on Apps Script Web Apps.
 */
export async function sendViaAppsScript({ scriptUrl, to, subject, body, filename, pdfBase64 }) {
  const url = String(scriptUrl || '').trim();
  if (!url || !/^https:\/\/script\.google\.com\//i.test(url)) {
    throw new Error('Please enter a valid Google Apps Script Web App URL (https://script.google.com/...).');
  }
  if (!to || !to.trim()) {
    throw new Error('Recipient Gmail address is required.');
  }

  const payload = JSON.stringify({
    to: to.trim(),
    subject,
    body,
    filename,
    pdfBase64,
  });

  // Use text/plain to prevent CORS preflight; Apps Script reads e.postData.contents cleanly.
  const res = await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: payload,
  });

  // With mode: 'no-cors' on Apps Script redirect, opaque response indicates the request was dispatched
  if (res.type === 'opaque' || res.ok) {
    return { dispatched: true };
  }
  throw new Error(`Gmail relay request failed (${res.status}).`);
}

function validateAppsScriptUrl(scriptUrl) {
  const url = String(scriptUrl || '').trim();
  if (!url || !/^https:\/\/script\.google\.com\//i.test(url)) {
    throw new Error('Please configure your Google Apps Script Web App URL (https://script.google.com/...) in Settings.');
  }
  return url;
}

/**
 * Saves an inspection report JSON (including photos & annotations) to the user's Google Drive folder (`SiteLedger_Reports`).
 */
export async function saveReportToDrive({ scriptUrl, report, filename }) {
  const url = validateAppsScriptUrl(scriptUrl);
  const payload = JSON.stringify({
    action: 'save_report',
    filename: filename || 'inspection-report.siteledger.json',
    report,
  });

  const res = await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: payload,
  });

  if (res.type === 'opaque' || res.ok) {
    return { saved: true, filename };
  }
  throw new Error(`Google Drive save failed (${res.status}).`);
}

/**
 * Lists saved SiteLedger inspection reports stored in the user's Google Drive `SiteLedger_Reports` folder.
 */
export async function listDriveReports({ scriptUrl }) {
  const url = validateAppsScriptUrl(scriptUrl);
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}action=list`, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Could not list Google Drive reports (${res.status}).`);
  }
  const data = await res.json();
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * Loads a saved SiteLedger report JSON file by fileId from the user's Google Drive.
 */
export async function loadReportFromDrive({ scriptUrl, fileId }) {
  const url = validateAppsScriptUrl(scriptUrl);
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}action=load&fileId=${encodeURIComponent(fileId)}`, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Could not load report from Google Drive (${res.status}).`);
  }
  return res.text();
}

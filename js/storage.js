/**
 * IndexedDB storage layer for SiteLedger Inspection Reports & Settings.
 * Handles large photo payloads reliably offline without localStorage's ~5MB cap.
 */

const DB_NAME = 'SiteLedgerDB';
const DB_VERSION = 1;
const STORE_REPORTS = 'reports';
const STORE_SETTINGS = 'settings';

export const PROPERTY_TYPES = [
  'Commercial / Office',
  'Multi-Family Residential',
  'Single-Family Residential',
  'Mixed-Use Property',
  'Industrial / Warehouse',
  'Retail / Hospitality',
  'Facility / Institutional',
];

export const FINDING_CATEGORIES = [
  'Roofing & Waterproofing',
  'Plumbing & Drainage',
  'Electrical',
  'HVAC & Mechanical',
  'Structural & Envelope',
  'Fire & Life Safety',
  'Interior Finishes',
  'Exterior & Grounds',
  'Elevators & Common Areas',
  'Appliances & Fixtures',
  'General Observation',
];

export const SEVERITY_LEVELS = [
  { id: 'critical', label: 'Critical', description: 'Immediate safety hazard or active damage' },
  { id: 'major', label: 'Major', description: 'Significant defect requiring prompt repair' },
  { id: 'minor', label: 'Minor', description: 'Routine maintenance or cosmetic wear' },
  { id: 'observation', label: 'Observation', description: 'Informational note or monitoring item' },
];

export const DEFAULT_SETTINGS = {
  id: 'app-settings',
  inspectorName: '',
  inspectorCompany: '',
  inspectorLicense: '',
  companyLogoDataUrl: '',
  aiProvider: 'offline', // 'offline' | 'gemini' | 'openai'
  aiApiKey: '',
  aiModel: '',
  paperSize: 'a4', // 'a4' | 'letter'
  gmailRecipient: '',
  gmailMethod: 'apps_script', // 'apps_script' | 'gmail_api'
  gmailAppsScriptUrl: '',
  gmailAccessToken: '',
};

let dbPromise = null;
let useMemoryFallback = false;
let activeStorageMode = 'checking'; // 'indexeddb' | 'localstorage' | 'memory'
let lastStorageWarning = '';
const memoryReports = new Map();
let memorySettings = { ...DEFAULT_SETTINGS };

function probeLocalStorageWritable() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const k = '__siteledger_probe__';
    window.localStorage.setItem(k, '1');
    const ok = window.localStorage.getItem(k) === '1';
    window.localStorage.removeItem(k);
    return ok;
  } catch {
    return false;
  }
}

function safeLocalStorageGet(key) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function safeLocalStorageSet(key, val) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(key, JSON.stringify(val));
    activeStorageMode = 'localstorage';
    lastStorageWarning = '';
    return true;
  } catch (err) {
    activeStorageMode = 'memory';
    const isQuota = err && (err.name === 'QuotaExceededError' || err.code === 22);
    lastStorageWarning = isQuota
      ? 'Browser storage quota is full for large photos — use Save Code, Download Backup, or Google Drive to keep reports.'
      : 'This preview window blocks device storage — open the app in Safari/Chrome directly, or use Save Code / Google Drive.';
    return false;
  }
}

/**
 * Deduplicates unannotated photos (avoids storing two copies of the same base64 image)
 * so reports take up to 50% less storage space.
 */
export function compactReportForStorage(report) {
  if (!report || !Array.isArray(report.findings)) return report;
  return {
    ...report,
    findings: report.findings.map((f) => ({
      ...f,
      photos: (f.photos || []).map((p) => {
        const hasAnnotations = Array.isArray(p.annotations) && p.annotations.length > 0;
        if (!hasAnnotations && p.annotatedDataUrl && p.annotatedDataUrl === p.originalDataUrl) {
          return { ...p, annotatedDataUrl: '' };
        }
        return p;
      }),
    })),
  };
}

export function getStorageInfo() {
  if (activeStorageMode === 'indexeddb') {
    return {
      mode: 'indexeddb',
      persistent: true,
      label: 'Saved Locally (Device Storage)',
      warning: lastStorageWarning,
    };
  }
  if (activeStorageMode === 'localstorage') {
    return {
      mode: 'localstorage',
      persistent: true,
      label: 'Saved Locally (Browser Storage)',
      warning: lastStorageWarning,
    };
  }
  return {
    mode: 'memory',
    persistent: false,
    label: 'Session Only (Preview Sandbox)',
    warning:
      lastStorageWarning ||
      'This preview window blocks browser storage between sessions. Tap Save / Load to copy a Save Code, email a backup, or save to Google Drive.',
  };
}

function fallbackStorageModeAfterIdbFailure() {
  useMemoryFallback = true;
  if (probeLocalStorageWritable()) {
    activeStorageMode = 'localstorage';
    lastStorageWarning = '';
  } else {
    activeStorageMode = 'memory';
    lastStorageWarning =
      'This preview window blocks local device storage. Use Save / Load (Copy Save Code, Backup File, or Google Drive) to keep your reports.';
  }
}

function openDB() {
  if (useMemoryFallback) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (db) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!db) fallbackStorageModeAfterIdbFailure();
      resolve(db);
    };

    // Guard against iOS WebKit / sandboxed iframe hangs where indexedDB.open never fires callbacks
    const timer = setTimeout(() => finish(null), 1500);

    try {
      if (typeof indexedDB === 'undefined') {
        finish(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_REPORTS)) {
          const store = db.createObjectStore(STORE_REPORTS, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
          db.createObjectStore(STORE_SETTINGS, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        activeStorageMode = 'indexeddb';
        lastStorageWarning = '';
        finish(req.result);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function generateId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function nowTimeHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function createBlankReport(settings = DEFAULT_SETTINGS) {
  const now = new Date().toISOString();
  return {
    id: generateId('rpt'),
    reportCode: `INSP-${todayISO().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`,
    title: 'Property Inspection Report',
    propertyName: '',
    propertyAddress: '',
    propertyType: PROPERTY_TYPES[0],
    clientName: '',
    inspectorName: settings.inspectorName || '',
    inspectorCompany: settings.inspectorCompany || '',
    inspectorLicense: settings.inspectorLicense || '',
    inspectionDate: todayISO(),
    weatherConditions: 'Clear / Dry',
    executiveSummary: '',
    findings: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createBlankFinding(orderIndex = 0) {
  return {
    id: generateId('fnd'),
    orderIndex,
    date: todayISO(),
    time: nowTimeHHMM(),
    area: '',
    gpsCoords: '',
    category: FINDING_CATEGORIES[0],
    severity: 'major',
    rawComments: '',
    problemFound: '',
    recommendedAction: '',
    photos: [],
  };
}

export async function getAllReports() {
  const db = await openDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_REPORTS, 'readonly');
      const list = await reqPromise(tx.objectStore(STORE_REPORTS).getAll());
      return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }
  if (memoryReports.size === 0) {
    const saved = safeLocalStorageGet('siteledger_reports');
    if (Array.isArray(saved)) saved.forEach((r) => memoryReports.set(r.id, r));
  }
  return Array.from(memoryReports.values()).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export async function getReport(id) {
  const db = await openDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_REPORTS, 'readonly');
      return await reqPromise(tx.objectStore(STORE_REPORTS).get(id));
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }
  return memoryReports.get(id) || null;
}

export async function saveReport(report) {
  const db = await openDB();
  const record = compactReportForStorage({
    ...report,
    updatedAt: new Date().toISOString(),
  });
  // Always keep in-memory mirror updated
  memoryReports.set(record.id, record);

  if (db) {
    try {
      const tx = db.transaction(STORE_REPORTS, 'readwrite');
      tx.objectStore(STORE_REPORTS).put(record);
      await txDone(tx);
      activeStorageMode = 'indexeddb';
      lastStorageWarning = '';
      return record;
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }

  safeLocalStorageSet('siteledger_reports', Array.from(memoryReports.values()));
  return record;
}

export async function deleteReport(id) {
  memoryReports.delete(id);
  const db = await openDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_REPORTS, 'readwrite');
      tx.objectStore(STORE_REPORTS).delete(id);
      await txDone(tx);
      return;
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }
  safeLocalStorageSet('siteledger_reports', Array.from(memoryReports.values()));
}

export async function getSettings() {
  const db = await openDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_SETTINGS, 'readonly');
      const saved = await reqPromise(tx.objectStore(STORE_SETTINGS).get('app-settings'));
      return { ...DEFAULT_SETTINGS, ...(saved || {}) };
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }
  const saved = safeLocalStorageGet('siteledger_settings');
  memorySettings = { ...DEFAULT_SETTINGS, ...(saved || memorySettings) };
  return memorySettings;
}

export async function saveSettings(settings) {
  const record = { ...DEFAULT_SETTINGS, ...settings, id: 'app-settings' };
  memorySettings = record;
  const db = await openDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_SETTINGS, 'readwrite');
      tx.objectStore(STORE_SETTINGS).put(record);
      await txDone(tx);
      return record;
    } catch {
      fallbackStorageModeAfterIdbFailure();
    }
  }
  safeLocalStorageSet('siteledger_settings', record);
  return record;
}

export function duplicateReportRecord(report) {
  const now = new Date().toISOString();
  const copy = JSON.parse(JSON.stringify(report));
  const baseName = (copy.propertyName || copy.title || 'Inspection').replace(/\s*\(Copy\)$/, '');
  return {
    ...createBlankReport(),
    ...copy,
    id: generateId('rpt'),
    reportCode: `INSP-${todayISO().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`,
    propertyName: copy.propertyName ? `${baseName} (Copy)` : '',
    title: copy.propertyName ? copy.title : `${baseName} (Copy)`,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildReportFilename(report) {
  const safeName = (report.propertyName || report.title || 'inspection')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${safeName || 'inspection'}-${report.inspectionDate || todayISO()}.siteledger.json`;
}

/**
 * Builds a downloadable/shareable JSON backup artifact for either a single report or all reports.
 */
export function buildBackupArtifact({ report = null, reports = null } = {}) {
  const isMulti = Array.isArray(reports) && !report;
  const payload = isMulti
    ? {
        format: 'siteledger-full-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        reports,
      }
    : {
        format: 'siteledger-inspection-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        report,
      };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/octet-stream' });
  const filename = isMulti
    ? `siteledger-all-reports-${todayISO()}.siteledger.json`
    : buildReportFilename(report);
  const blobUrl = URL.createObjectURL(blob);
  return {
    json,
    blob,
    blobUrl,
    filename,
    sizeBytes: blob.size,
    revoke() {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    },
  };
}

export function exportReportJson(report) {
  const artifact = buildBackupArtifact({ report });
  const a = document.createElement('a');
  a.href = artifact.blobUrl;
  a.download = artifact.filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => artifact.revoke(), 60000);
  return artifact.filename;
}

function utf8ToBase64(str) {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  return Buffer.from(str, 'utf8').toString('base64');
}

function base64ToUtf8(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(b64, 'base64').toString('utf8');
}

/**
 * Encodes a report as a compact single-line portable Save Code (`SLR1:...`)
 * ideal for pasting into iPhone Notes / Messages when file downloads are restricted.
 */
export function encodeReportSaveCode(report, { includePhotos = true } = {}) {
  const cloned = JSON.parse(JSON.stringify(report));
  if (!includePhotos && Array.isArray(cloned.findings)) {
    for (const f of cloned.findings) {
      f.photos = [];
    }
  }
  const payload = {
    format: 'siteledger-inspection-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    report: cloned,
  };
  return `SLR1:${utf8ToBase64(JSON.stringify(payload))}`;
}

function normalizeImportedReport(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.findings)) {
    throw new Error('Invalid SiteLedger inspection report data.');
  }
  const now = new Date().toISOString();
  return {
    ...createBlankReport(),
    ...raw,
    id: generateId('rpt'),
    createdAt: raw.createdAt || now,
    updatedAt: now,
  };
}

/**
 * Parses a single-report JSON, a multi-report full backup JSON, or an `SLR1:` Save Code.
 * Always returns an array of normalized reports (1 or more).
 */
export function parseImportedBackupJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('Backup input is empty.');

  const jsonText = trimmed.startsWith('SLR1:')
    ? base64ToUtf8(trimmed.slice(5).replace(/\s+/g, ''))
    : trimmed;

  const parsed = JSON.parse(jsonText);
  if (parsed && Array.isArray(parsed.reports)) {
    if (parsed.reports.length === 0) throw new Error('Backup file contains no reports.');
    return parsed.reports.map(normalizeImportedReport);
  }
  const single = parsed && parsed.report ? parsed.report : parsed;
  return [normalizeImportedReport(single)];
}

export function parseImportedReportJson(text) {
  return parseImportedBackupJson(text)[0];
}

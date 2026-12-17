/**
 * SiteLedger — Main Application Controller & UI Views
 * Local-first PWA for Property, Real Estate & Facility Inspection Reports
 */

import { icon } from './icons.js';
import {
  PROPERTY_TYPES,
  FINDING_CATEGORIES,
  SEVERITY_LEVELS,
  createBlankReport,
  createBlankFinding,
  generateId,
  getAllReports,
  saveReport,
  deleteReport,
  getSettings,
  saveSettings,
  getStorageInfo,
  duplicateReportRecord,
  buildReportFilename,
  buildBackupArtifact,
  encodeReportSaveCode,
  exportReportJson,
  parseImportedBackupJson,
} from './storage.js';
import { extractPhotoMetadata, getDeviceLocation } from './exif.js';
import { compressImageFile, resizeDataUrl } from './image.js';
import { openPhotoAnnotator } from './annotator.js';
import { draftFindingWithAI, draftExecutiveSummaryWithAI } from './aiDraft.js';
import { downloadInspectionPdf, buildInspectionPdfArtifact, bytesToBase64 } from './pdfExport.js';
import {
  APPS_SCRIPT_TEMPLATE,
  formatReportEmailSubject,
  formatReportEmailBody,
  buildGmailComposeUrl,
  buildMailtoUrl,
  sendViaAppsScript,
  sendViaGmailApi,
  saveReportToDrive,
  listDriveReports,
  loadReportFromDrive,
} from './gmailSend.js';
import { buildSamplePropertyInspection } from './sampleData.js';

const COMMON_PROPERTY_AREAS = [
  'Main Roof Deck — North Sector',
  'Exterior Facade & Entry',
  'Lobby / Common Corridor',
  'Basement — Main Electrical Room',
  'Mechanical / HVAC Plant Room',
  'Plumbing Riser / Pump Room',
  'Parking Garage / Driveway',
  'Stairwell / Fire Egress',
  'Unit Interior — Living / Kitchen',
  'Unit Interior — Bathroom',
];

const state = {
  reports: [],
  activeReportId: null,
  activeTab: 'findings', // 'findings' | 'details' | 'preview'
  settings: null,
  librarySearch: '',
  filterSeverity: 'all',
  filterCategory: 'all',
  findingSearch: '',
  isLoadingSample: false,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : ''}`;
  el.innerHTML = `${icon(type === 'error' ? 'x' : 'check')} <span>${esc(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 200ms ease';
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

/**
 * Copies text reliably across desktop browsers, iOS Safari, and sandboxed WebViews.
 * Tries async Clipboard API first, then falls back to synchronous execCommand('copy').
 */
async function copyTextReliably(text, visibleTextarea = null) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const el = visibleTextarea || document.createElement('textarea');
    if (!visibleTextarea) {
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.top = '0';
      el.style.left = '-9999px';
      document.body.appendChild(el);
    }
    el.focus();
    el.select();
    el.setSelectionRange(0, el.value.length);
    const copied = document.execCommand('copy');
    if (!visibleTextarea) el.remove();
    return Boolean(copied);
  } catch {
    return false;
  }
}

async function buildCompactReportForSaveCode(report, photoMode = 'compact') {
  const cloned = JSON.parse(JSON.stringify(report));
  if (!Array.isArray(cloned.findings)) return cloned;

  for (const f of cloned.findings) {
    if (photoMode === 'none') {
      f.photos = [];
      continue;
    }
    if (photoMode === 'compact' && Array.isArray(f.photos)) {
      const nextPhotos = [];
      for (const p of f.photos) {
        const src = p.annotatedDataUrl || p.originalDataUrl;
        const small = src ? await resizeDataUrl(src, 480, 0.56) : '';
        nextPhotos.push({
          ...p,
          originalDataUrl: small,
          annotatedDataUrl: '',
          annotations: [],
        });
      }
      f.photos = nextPhotos;
    }
  }
  return cloned;
}

function getRuntimeEnvironment() {
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }
  const opaqueOrigin = typeof window !== 'undefined' && (window.origin === 'null' || location.protocol === 'about:');
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return {
    isEmbeddedPreview: inIframe || opaqueOrigin,
    isIOS,
  };
}

function renderStorageNoticeBanner() {
  const info = getStorageInfo();
  if (info.persistent) return '';
  return `
    <div class="no-print" style="background:var(--sev-major-bg);border:1px solid var(--sev-major-bd);border-radius:var(--radius-md);padding:0.7rem 1rem;margin-bottom:1rem;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;font-size:0.82rem;color:var(--sev-major-fg);">
      <span><strong>Session-Only Preview:</strong> ${esc(info.warning)}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-open-saveload="save">${icon('save')} Save Backup</button>
    </div>
  `;
}

function formatSavedTime(iso) {
  if (!iso) return 'Not saved yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function getActiveReport() {
  return state.reports.find((r) => r.id === state.activeReportId) || null;
}

function countSeverities(findings = []) {
  const counts = { critical: 0, major: 0, minor: 0, observation: 0 };
  for (const f of findings) {
    if (counts[f.severity] !== undefined) counts[f.severity]++;
  }
  return counts;
}

function severityLabel(sev) {
  const found = SEVERITY_LEVELS.find((s) => s.id === sev);
  return found ? found.label : 'Minor';
}

async function persistReport(updatedReport) {
  const saved = await saveReport(updatedReport);
  const idx = state.reports.findIndex((r) => r.id === saved.id);
  if (idx >= 0) {
    state.reports[idx] = saved;
  } else {
    state.reports.unshift(saved);
  }
  state.reports.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return saved;
}

/* ==========================================================================
   Top Navigation Bar
   ========================================================================== */

function renderTopbar(activeReport) {
  if (!activeReport) {
    return `
      <header class="topbar">
        <div class="topbar-inner">
          <div class="brand-group">
            <div class="brand-mark">${icon('clipboardCheck', 'icon-lg')}</div>
            <div class="brand-title-wrap">
              <span class="brand-name">SiteLedger</span>
              <span class="brand-sub">Property &amp; Facility Inspection Studio</span>
            </div>
          </div>
          <div class="topbar-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-save-load-top">
              ${icon('folderOpen')} Save / Load
            </button>
            <button type="button" class="btn btn-ghost btn-icon" id="btn-open-settings" title="Settings" aria-label="Settings">
              ${icon('settings')}
            </button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-new-report-top">
              ${icon('plus')} New Inspection
            </button>
          </div>
        </div>
      </header>
    `;
  }

  const findingCount = (activeReport.findings || []).length;
  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand-group">
          <button type="button" class="btn btn-ghost btn-icon" id="btn-back-library" title="All Inspections" aria-label="Back to inspections list">
            ${icon('arrowLeft')}
          </button>
          <div class="brand-title-wrap">
            <span class="brand-name">${esc(activeReport.propertyName || activeReport.title || 'Untitled Inspection')}</span>
            <span class="brand-sub mono">${esc(activeReport.reportCode || '')} • ${esc(activeReport.inspectionDate || '')}</span>
          </div>
        </div>

        <nav class="nav-tabs" aria-label="Inspection sections">
          <button type="button" class="nav-tab ${state.activeTab === 'findings' ? 'active' : ''}" data-tab="findings" id="tab-findings">
            ${icon('list')} Findings <span class="tab-count">${findingCount}</span>
          </button>
          <button type="button" class="nav-tab ${state.activeTab === 'details' ? 'active' : ''}" data-tab="details" id="tab-details">
            ${icon('building')} Property Details
          </button>
          <button type="button" class="nav-tab ${state.activeTab === 'preview' ? 'active' : ''}" data-tab="preview" id="tab-preview">
            ${icon('eye')} Preview &amp; PDF
          </button>
        </nav>

        <div class="topbar-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-save-load-top" title="Save or load inspection reports">
            ${icon('save')} Save / Load
          </button>
          <button type="button" class="btn btn-ghost btn-icon" id="btn-open-settings" title="Inspector, AI &amp; Gmail Settings" aria-label="Settings">
            ${icon('settings')}
          </button>
          <button type="button" class="btn btn-accent btn-sm" id="btn-add-finding-top">
            ${icon('plus')} Add Finding
          </button>
        </div>
      </div>
    </header>
  `;
}

/* ==========================================================================
   View 1: Reports Library (Home)
   ========================================================================== */

function renderLibraryView() {
  const storageInfo = getStorageInfo();
  const q = state.librarySearch.trim().toLowerCase();
  const filtered = state.reports.filter((r) => {
    if (!q) return true;
    const hay = `${r.title} ${r.propertyName} ${r.propertyAddress} ${r.reportCode} ${r.clientName}`.toLowerCase();
    return hay.includes(q);
  });

  const cardsHtml =
    filtered.length > 0
      ? `
        <div class="reports-grid">
          ${filtered
            .map((r) => {
              const findings = r.findings || [];
              const counts = countSeverities(findings);
              const firstPhoto = findings.flatMap((f) => f.photos || [])[0];
              const coverSrc = firstPhoto ? firstPhoto.annotatedDataUrl || firstPhoto.originalDataUrl : '';
              return `
                <article class="report-card" data-report-id="${esc(r.id)}">
                  <div class="report-card-cover" data-action="open-report" data-id="${esc(r.id)}">
                    ${
                      coverSrc
                        ? `<img src="${coverSrc}" alt="${esc(r.propertyName || r.title)}" loading="lazy" />`
                        : `<div class="report-card-cover-empty">${icon('building', 'icon-lg')}<span>No site photos yet</span></div>`
                    }
                    <span class="report-type-pill">${esc(r.propertyType || 'Property')}</span>
                  </div>
                  <div class="report-card-body">
                    <h2 class="report-card-title" data-action="open-report" data-id="${esc(r.id)}">
                      ${esc(r.propertyName || r.title || 'Untitled Inspection')}
                    </h2>
                    <div class="report-card-meta">
                      <span class="meta-line">${icon('fileText')} ${esc(r.title || 'Property Inspection Report')}</span>
                      ${r.propertyAddress ? `<span class="meta-line">${icon('mapPin')} ${esc(r.propertyAddress)}</span>` : ''}
                      <span class="meta-line mono">${icon('calendar')} ${esc(r.inspectionDate || 'No date')} • ${findings.length} finding${findings.length === 1 ? '' : 's'}</span>
                      <span class="meta-line" style="font-size:0.75rem;color:var(--ink-muted);">${icon('clock')} Saved ${esc(formatSavedTime(r.updatedAt))}</span>
                    </div>
                    <div class="severity-mini-strip">
                      ${counts.critical ? `<span class="badge badge-critical">${counts.critical} Critical</span>` : ''}
                      ${counts.major ? `<span class="badge badge-major">${counts.major} Major</span>` : ''}
                      ${counts.minor ? `<span class="badge badge-minor">${counts.minor} Minor</span>` : ''}
                      ${counts.observation ? `<span class="badge badge-observation">${counts.observation} Obs</span>` : ''}
                      ${findings.length === 0 ? `<span class="badge badge-neutral">Draft</span>` : ''}
                    </div>
                  </div>
                  <div class="report-card-footer">
                    <button type="button" class="btn btn-primary btn-sm" data-action="open-report" data-id="${esc(r.id)}">
                      Load / Open
                    </button>
                    <div style="display:flex;gap:0.2rem;">
                      <button type="button" class="btn btn-ghost btn-icon" data-action="save-report-card" data-id="${esc(r.id)}" title="Save / Backup Report" aria-label="Save report">
                        ${icon('save')}
                      </button>
                      <button type="button" class="btn btn-ghost btn-icon" data-action="duplicate-report" data-id="${esc(r.id)}" title="Duplicate Report" aria-label="Duplicate report">
                        ${icon('copy')}
                      </button>
                      <button type="button" class="btn btn-ghost btn-icon" data-action="preview-report" data-id="${esc(r.id)}" title="Preview &amp; Export PDF" aria-label="Preview PDF">
                        ${icon('download')}
                      </button>
                      <button type="button" class="btn btn-danger-ghost btn-icon" data-action="delete-report" data-id="${esc(r.id)}" title="Delete Report" aria-label="Delete report">
                        ${icon('trash')}
                      </button>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `
      : `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('clipboardCheck', 'icon-lg')}</div>
          <h2>${state.reports.length === 0 ? 'Start or Load an Inspection Report' : 'No Matching Reports Found'}</h2>
          <p>
            ${
              state.reports.length === 0
                ? 'Create a new property inspection, load a previously saved report (from file, save code, or Google Drive), or try our realistic sample inspection.'
                : 'Try clearing your search filter or create a new inspection report.'
            }
          </p>
          <div class="empty-state-actions">
            <button type="button" class="btn btn-primary" id="btn-empty-new">${icon('plus')} Create New Inspection</button>
            <button type="button" class="btn btn-secondary" id="btn-empty-load">${icon('folderOpen')} Load Saved Report</button>
            <button type="button" class="btn btn-secondary" id="btn-empty-sample" ${state.isLoadingSample ? 'disabled' : ''}>
              ${icon('sparkles')} ${state.isLoadingSample ? 'Loading Sample...' : 'Load Sample Inspection'}
            </button>
          </div>
        </div>
      `;

  return `
    <main class="main-content">
      <div class="section-header">
        <div>
          <div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">
            <h1 class="page-title">Saved Inspection Reports</h1>
            <span class="badge ${storageInfo.persistent ? 'badge-observation' : 'badge-major'}">${esc(storageInfo.label)}</span>
          </div>
          <p class="page-subtitle">
            ${
              storageInfo.warning
                ? esc(storageInfo.warning)
                : 'Reports save automatically on this device and can be backed up or loaded anytime via file, Save Code, or Google Drive.'
            }
          </p>
        </div>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-library-load">
            ${icon('folderOpen')} Load Report
          </button>
          ${
            state.reports.length > 0
              ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-library-backup-all">${icon('save')} Backup All</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary btn-sm" id="btn-load-sample" ${state.isLoadingSample ? 'disabled' : ''}>
            ${icon('sparkles')} ${state.isLoadingSample ? 'Loading Sample...' : 'Load Sample'}
          </button>
        </div>
      </div>

      ${
        state.reports.length > 0
          ? `
            <div class="reports-toolbar">
              <div class="search-box">
                ${icon('search')}
                <input type="search" id="library-search-input" placeholder="Search property, address, or report code..." value="${esc(state.librarySearch)}" />
              </div>
              <span class="form-hint mono">${filtered.length} of ${state.reports.length} saved report${state.reports.length === 1 ? '' : 's'}</span>
            </div>
          `
          : ''
      }

      ${cardsHtml}
    </main>
  `;
}

/* ==========================================================================
   View 2: Findings List Tab
   ========================================================================== */

function renderFindingsView(report) {
  const findings = report.findings || [];
  const counts = countSeverities(findings);
  const q = state.findingSearch.trim().toLowerCase();

  const filtered = findings.filter((f) => {
    if (state.filterSeverity !== 'all' && f.severity !== state.filterSeverity) return false;
    if (state.filterCategory !== 'all' && f.category !== state.filterCategory) return false;
    if (q) {
      const hay = `${f.area} ${f.gpsCoords} ${f.problemFound} ${f.rawComments} ${f.recommendedAction} ${f.category} ${f.date}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return `
    <main class="main-content">
      ${renderStorageNoticeBanner()}
      <section class="inspection-banner">
        <div class="inspection-banner-left">
          <div class="inspection-banner-kicker">
            <span>${esc(report.propertyType || 'Property Inspection')}</span>
            <span>•</span>
            <span class="mono">${esc(report.reportCode || '')}</span>
          </div>
          <h1>${esc(report.propertyName || report.title || 'Untitled Inspection')}</h1>
          <div class="inspection-banner-meta">
            ${report.propertyAddress ? `<span class="meta-line">${icon('mapPin')} ${esc(report.propertyAddress)}</span>` : ''}
            <span class="meta-line mono">${icon('calendar')} ${esc(report.inspectionDate || 'No date')}</span>
            ${report.inspectorName ? `<span class="meta-line">${icon('clipboardCheck')} ${esc(report.inspectorName)}</span>` : ''}
          </div>
        </div>
        <div class="summary-counters" aria-label="Findings severity summary">
          <div class="counter-chip"><strong>${findings.length}</strong><span>Total</span></div>
          <div class="counter-chip critical"><strong>${counts.critical}</strong><span>Critical</span></div>
          <div class="counter-chip major"><strong>${counts.major}</strong><span>Major</span></div>
          <div class="counter-chip minor"><strong>${counts.minor}</strong><span>Minor</span></div>
          <div class="counter-chip observation"><strong>${counts.observation}</strong><span>Obs</span></div>
        </div>
      </section>

      <div class="filter-bar">
        <div class="filter-controls">
          <div class="search-box" style="min-width:200px;max-width:280px;">
            ${icon('search')}
            <input type="search" id="finding-search-input" placeholder="Filter findings or location..." value="${esc(state.findingSearch)}" />
          </div>
          <select id="filter-severity" class="select-input filter-select" aria-label="Filter by severity">
            <option value="all" ${state.filterSeverity === 'all' ? 'selected' : ''}>All Severities</option>
            ${SEVERITY_LEVELS.map(
              (s) => `<option value="${s.id}" ${state.filterSeverity === s.id ? 'selected' : ''}>${s.label}</option>`
            ).join('')}
          </select>
          <select id="filter-category" class="select-input filter-select" aria-label="Filter by category">
            <option value="all" ${state.filterCategory === 'all' ? 'selected' : ''}>All Categories</option>
            ${FINDING_CATEGORIES.map(
              (c) => `<option value="${esc(c)}" ${state.filterCategory === c ? 'selected' : ''}>${esc(c)}</option>`
            ).join('')}
          </select>
        </div>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-gmail">
            ${icon('mail')} Send to Gmail
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-pdf">
            ${icon('download')} Download PDF
          </button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-finding-inline">
            ${icon('camera')} Add Photo Finding
          </button>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `
            <div class="empty-state">
              <div class="empty-state-icon">${icon('camera', 'icon-lg')}</div>
              <h2>${findings.length === 0 ? 'No Inspection Findings Logged Yet' : 'No Findings Match Current Filters'}</h2>
              <p>${
                findings.length === 0
                  ? 'Tap "Add Photo Finding" to capture or upload site photos. Date, time, and GPS location will auto-fill from photo EXIF metadata.'
                  : 'Adjust your severity, category, or search filters to view all logged findings.'
              }</p>
              <div class="empty-state-actions">
                ${
                  findings.length === 0
                    ? `<button type="button" class="btn btn-primary" id="btn-empty-add-finding">${icon('plus')} Add First Finding</button>`
                    : `<button type="button" class="btn btn-secondary" id="btn-reset-filters">Reset Filters</button>`
                }
              </div>
            </div>
          `
          : `
            <div class="findings-list">
              ${filtered
                .map((f) => {
                  const realIndex = findings.findIndex((item) => item.id === f.id);
                  const photos = f.photos || [];
                  const primary = photos[0];
                  const hasMarkup = photos.some((p) => p.annotations && p.annotations.length > 0);
                  return `
                    <article class="finding-card" data-finding-id="${esc(f.id)}">
                      <div class="finding-media">
                        <div class="finding-thumb-wrap" data-action="edit-finding" data-id="${esc(f.id)}">
                          ${
                            primary
                              ? `<img src="${primary.annotatedDataUrl || primary.originalDataUrl}" alt="${esc(primary.caption || f.area || 'Inspection photo')}" />`
                              : `<div class="report-card-cover-empty">${icon('image', 'icon-lg')}<span>No photo</span></div>`
                          }
                          ${hasMarkup ? `<span class="annotated-pill">Marked Up</span>` : ''}
                          ${photos.length > 0 ? `<span class="photo-count-badge">${photos.length} photo${photos.length > 1 ? 's' : ''}</span>` : ''}
                        </div>
                        ${
                          photos.length > 1
                            ? `
                              <div class="finding-thumb-strip">
                                ${photos
                                  .map(
                                    (p, pi) =>
                                      `<img class="finding-mini-thumb" src="${p.annotatedDataUrl || p.originalDataUrl}" alt="Photo ${pi + 1}" data-action="annotate-direct" data-finding-id="${esc(f.id)}" data-photo-id="${esc(p.id)}" title="Click to annotate" />`
                                  )
                                  .join('')}
                              </div>
                            `
                            : ''
                        }
                      </div>

                      <div class="finding-body">
                        <div class="finding-top-row">
                          <div class="finding-tags">
                            <span class="finding-index">#${realIndex + 1}</span>
                            <span class="badge badge-${esc(f.severity)}">${esc(severityLabel(f.severity))}</span>
                            <span class="badge badge-neutral">${esc(f.category || 'General')}</span>
                          </div>
                        </div>

                        <div class="finding-meta-grid">
                          <span class="finding-meta-item mono">${icon('calendar')} ${esc(f.date || 'No date')}</span>
                          <span class="finding-meta-item mono">${icon('clock')} ${esc(f.time || '--:--')}</span>
                          <span class="finding-meta-item">${icon('mapPin')} <strong>${esc(f.area || 'Unspecified Area')}</strong></span>
                          ${f.gpsCoords ? `<span class="finding-meta-item mono">${icon('crosshair')} ${esc(f.gpsCoords)}</span>` : ''}
                        </div>

                        <p class="finding-problem">${esc(f.problemFound || f.rawComments || 'No problem description entered.')}</p>

                        ${
                          f.recommendedAction
                            ? `<div class="finding-action-box"><strong>Recommended Action:</strong> ${esc(f.recommendedAction)}</div>`
                            : ''
                        }

                        ${
                          f.rawComments && f.problemFound && f.rawComments.trim() !== f.problemFound.trim()
                            ? `<div class="finding-raw-note">Field note: "${esc(f.rawComments)}"</div>`
                            : ''
                        }

                        <div class="finding-actions-row">
                          <div class="finding-order-btns">
                            <button type="button" class="btn btn-ghost btn-icon" data-action="move-up" data-id="${esc(f.id)}" ${realIndex === 0 ? 'disabled' : ''} title="Move up" aria-label="Move finding up">${icon('arrowUp')}</button>
                            <button type="button" class="btn btn-ghost btn-icon" data-action="move-down" data-id="${esc(f.id)}" ${realIndex === findings.length - 1 ? 'disabled' : ''} title="Move down" aria-label="Move finding down">${icon('arrowDown')}</button>
                          </div>
                          <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                            ${
                              primary
                                ? `<button type="button" class="btn btn-secondary btn-sm" data-action="annotate-direct" data-finding-id="${esc(f.id)}" data-photo-id="${esc(primary.id)}">${icon('pencil')} Annotate Photo</button>`
                                : ''
                            }
                            <button type="button" class="btn btn-secondary btn-sm" data-action="edit-finding" data-id="${esc(f.id)}">Edit</button>
                            <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete-finding" data-id="${esc(f.id)}">${icon('trash')}</button>
                          </div>
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>
          `
      }
    </main>
  `;
}

/* ==========================================================================
   View 3: Report Details Tab
   ========================================================================== */

function renderDetailsView(report) {
  return `
    <main class="main-content">
      ${renderStorageNoticeBanner()}
      <div class="section-header">
        <div>
          <h1 class="page-title">Property &amp; Report Details</h1>
          <p class="page-subtitle">Configure site information, inspector credentials, and the executive summary shown on the PDF report.</p>
        </div>
        <button type="button" class="btn btn-primary" id="btn-save-details">${icon('check')} Save Details</button>
      </div>

      <form id="report-details-form" class="card card-padded">
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="det-title">Report Title</label>
            <input id="det-title" name="title" class="text-input" value="${esc(report.title)}" placeholder="e.g., Annual Property &amp; Building Envelope Inspection" />
          </div>
          <div class="form-field">
            <label class="form-label" for="det-code">Report Code / Reference</label>
            <input id="det-code" name="reportCode" class="text-input mono" value="${esc(report.reportCode)}" />
          </div>

          <div class="form-field">
            <label class="form-label" for="det-prop-name">Property / Building Name</label>
            <input id="det-prop-name" name="propertyName" class="text-input" value="${esc(report.propertyName)}" placeholder="e.g., Harborview Commercial Plaza" />
          </div>
          <div class="form-field">
            <label class="form-label" for="det-prop-type">Property Type</label>
            <select id="det-prop-type" name="propertyType" class="select-input">
              ${PROPERTY_TYPES.map(
                (t) => `<option value="${esc(t)}" ${report.propertyType === t ? 'selected' : ''}>${esc(t)}</option>`
              ).join('')}
            </select>
          </div>

          <div class="form-field span-2">
            <label class="form-label" for="det-prop-addr">Property Address</label>
            <input id="det-prop-addr" name="propertyAddress" class="text-input" value="${esc(report.propertyAddress)}" placeholder="Street address, suite/unit, city" />
          </div>

          <div class="form-field">
            <label class="form-label" for="det-client">Client / Property Owner</label>
            <input id="det-client" name="clientName" class="text-input" value="${esc(report.clientName)}" placeholder="Owner, HOA, or Asset Management firm" />
          </div>
          <div class="form-field">
            <label class="form-label" for="det-date">Inspection Date</label>
            <input id="det-date" name="inspectionDate" type="date" class="text-input mono" value="${esc(report.inspectionDate)}" />
          </div>

          <div class="form-field">
            <label class="form-label" for="det-inspector">Inspector Name</label>
            <input id="det-inspector" name="inspectorName" class="text-input" value="${esc(report.inspectorName)}" placeholder="Full name &amp; credentials" />
          </div>
          <div class="form-field">
            <label class="form-label" for="det-company">Inspection Company</label>
            <input id="det-company" name="inspectorCompany" class="text-input" value="${esc(report.inspectorCompany)}" placeholder="Firm or facility management team" />
          </div>

          <div class="form-field">
            <label class="form-label" for="det-license">License / Certification #</label>
            <input id="det-license" name="inspectorLicense" class="text-input mono" value="${esc(report.inspectorLicense)}" placeholder="Optional" />
          </div>
          <div class="form-field">
            <label class="form-label" for="det-weather">Weather / Site Conditions</label>
            <input id="det-weather" name="weatherConditions" class="text-input" value="${esc(report.weatherConditions)}" placeholder="e.g., Clear, 22°C, Dry" />
          </div>

          <div class="form-field span-2">
            <div class="form-label-row">
              <label class="form-label" for="det-summary">Executive Summary</label>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-ai-summary">
                ${icon('sparkles')} AI Draft Executive Summary
              </button>
            </div>
            <textarea id="det-summary" name="executiveSummary" class="textarea-input" rows="5" placeholder="High-level condition overview and prioritized remediation takeaways...">${esc(report.executiveSummary)}</textarea>
            <span class="form-hint">Click "AI Draft Executive Summary" to automatically synthesize all logged findings into a management summary.</span>
          </div>
        </div>
      </form>
    </main>
  `;
}

/* ==========================================================================
   View 4: Preview & Export PDF Tab
   ========================================================================== */

function renderPreviewView(report) {
  const findings = report.findings || [];
  const counts = countSeverities(findings);
  const logoSrc = state.settings?.companyLogoDataUrl || '';

  return `
    <main class="main-content">
      <div class="preview-toolbar no-print">
        <div>
          <h1 class="page-title">Inspection Report Preview</h1>
          <p class="page-subtitle">Review the formatted summary table and annotated photo gallery before downloading PDF.</p>
        </div>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-preview-json">
            ${icon('copy')} Backup JSON
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-preview-print">
            ${icon('printer')} Print / Browser PDF
          </button>
          <button type="button" class="btn btn-accent" id="btn-preview-gmail">
            ${icon('mail')} Send to Gmail
          </button>
          <button type="button" class="btn btn-primary" id="btn-preview-download-pdf">
            ${icon('download')} Download PDF Report
          </button>
        </div>
      </div>

      <article class="report-sheet" id="report-sheet">
        <header class="sheet-header">
          <div class="sheet-brand">
            ${logoSrc ? `<img class="sheet-logo" src="${logoSrc}" alt="Company Logo" />` : ''}
            <div>
              <div class="sheet-kicker">Property &amp; Facility Inspection Report</div>
              <h2 class="sheet-title">${esc(report.title || 'Property Inspection Report')}</h2>
              <div style="margin-top:0.25rem;color:var(--ink-secondary);font-size:0.92rem;">
                ${esc(report.propertyName || report.propertyAddress || '')}
              </div>
            </div>
          </div>
          <div class="sheet-id">
            <div><strong>${esc(report.reportCode || '')}</strong></div>
            <div>Date: ${esc(report.inspectionDate || '—')}</div>
            <div>Findings: ${findings.length}</div>
          </div>
        </header>

        <section class="sheet-meta-grid">
          <div class="sheet-meta-cell">
            <span>Property Name</span>
            <strong>${esc(report.propertyName || '—')}</strong>
          </div>
          <div class="sheet-meta-cell">
            <span>Property Address</span>
            <strong>${esc(report.propertyAddress || '—')}</strong>
          </div>
          <div class="sheet-meta-cell">
            <span>Property Type</span>
            <strong>${esc(report.propertyType || '—')}</strong>
          </div>
          <div class="sheet-meta-cell">
            <span>Client / Owner</span>
            <strong>${esc(report.clientName || '—')}</strong>
          </div>
          <div class="sheet-meta-cell">
            <span>Inspector</span>
            <strong>${esc([report.inspectorName, report.inspectorLicense ? `(${report.inspectorLicense})` : ''].filter(Boolean).join(' ') || '—')}</strong>
          </div>
          <div class="sheet-meta-cell">
            <span>Company &amp; Conditions</span>
            <strong>${esc([report.inspectorCompany, report.weatherConditions].filter(Boolean).join(' • ') || '—')}</strong>
          </div>
        </section>

        <section class="sheet-section">
          <div class="summary-counters" style="margin-bottom:1.1rem;">
            <div class="counter-chip"><strong>${findings.length}</strong><span>Total</span></div>
            <div class="counter-chip critical"><strong>${counts.critical}</strong><span>Critical</span></div>
            <div class="counter-chip major"><strong>${counts.major}</strong><span>Major</span></div>
            <div class="counter-chip minor"><strong>${counts.minor}</strong><span>Minor</span></div>
            <div class="counter-chip observation"><strong>${counts.observation}</strong><span>Observation</span></div>
          </div>
          ${
            report.executiveSummary
              ? `
                <h3 class="sheet-section-title">Executive Summary</h3>
                <p class="sheet-summary-text">${esc(report.executiveSummary)}</p>
              `
              : ''
          }
        </section>

        <section class="sheet-section">
          <h3 class="sheet-section-title">Inspection Findings Summary</h3>
          <div class="report-table-wrap">
            <table class="report-table">
              <thead>
                <tr>
                  <th style="width:42px;">#</th>
                  <th style="width:118px;">Date &amp; Time</th>
                  <th style="width:185px;">Location</th>
                  <th style="width:100px;">Severity</th>
                  <th>Problem Found &amp; Recommended Action</th>
                  <th style="width:82px;">Photos</th>
                </tr>
              </thead>
              <tbody>
                ${
                  findings.length === 0
                    ? `<tr><td colspan="6" style="text-align:center;color:var(--ink-muted);padding:1.25rem;">No findings logged yet.</td></tr>`
                    : findings
                        .map((f, idx) => {
                          const photos = f.photos || [];
                          const figList =
                            photos.length > 0 ? photos.map((_, pi) => `Fig ${idx + 1}.${pi + 1}`).join(', ') : 'None';
                          return `
                            <tr>
                              <td class="mono"><strong>#${idx + 1}</strong></td>
                              <td class="mono" style="font-size:0.78rem;">
                                <div>${esc(f.date || '—')}</div>
                                <div style="color:var(--ink-muted);">${esc(f.time || '')}</div>
                              </td>
                              <td>
                                <div><strong>${esc(f.area || '—')}</strong></div>
                                ${f.gpsCoords ? `<div class="mono" style="font-size:0.72rem;color:var(--ink-muted);margin-top:0.15rem;">${esc(f.gpsCoords)}</div>` : ''}
                              </td>
                              <td>
                                <span class="badge badge-${esc(f.severity)}">${esc(severityLabel(f.severity))}</span>
                                <div style="font-size:0.72rem;color:var(--ink-muted);margin-top:0.2rem;">${esc(f.category || '')}</div>
                              </td>
                              <td>
                                <div>${esc(f.problemFound || f.rawComments || '—')}</div>
                                ${
                                  f.recommendedAction
                                    ? `<div style="margin-top:0.35rem;font-size:0.8rem;color:var(--brand-800);"><strong>Action:</strong> ${esc(f.recommendedAction)}</div>`
                                    : ''
                                }
                              </td>
                              <td class="mono" style="font-size:0.76rem;color:var(--ink-muted);">${esc(figList)}</td>
                            </tr>
                          `;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </section>

        ${
          findings.length > 0
            ? `
              <section class="sheet-section">
                <h3 class="sheet-section-title">Detailed Findings &amp; Photographic Evidence</h3>
                ${findings
                  .map((f, idx) => {
                    const photos = f.photos || [];
                    return `
                      <div class="evidence-item">
                        <div class="evidence-item-head">
                          <div class="finding-tags">
                            <span class="finding-index">#${idx + 1}</span>
                            <span class="badge badge-${esc(f.severity)}">${esc(severityLabel(f.severity))}</span>
                            <strong>${esc(f.category || 'General')}</strong>
                          </div>
                          <div class="mono" style="font-size:0.78rem;color:var(--ink-muted);">
                            ${esc(f.date || '—')} ${esc(f.time || '')} • ${esc(f.area || 'Unspecified Area')}
                          </div>
                        </div>
                        ${
                          f.gpsCoords
                            ? `<div class="mono" style="font-size:0.75rem;color:var(--ink-muted);margin-bottom:0.5rem;">GPS: ${esc(f.gpsCoords)}</div>`
                            : ''
                        }
                        <p style="margin:0 0 0.55rem;font-size:0.9rem;"><strong>Problem Found:</strong> ${esc(f.problemFound || f.rawComments || '—')}</p>
                        ${
                          f.recommendedAction
                            ? `<p style="margin:0;font-size:0.86rem;color:var(--brand-800);"><strong>Recommended Action:</strong> ${esc(f.recommendedAction)}</p>`
                            : ''
                        }
                        ${
                          photos.length > 0
                            ? `
                              <div class="evidence-photos">
                                ${photos
                                  .map(
                                    (p, pi) => `
                                      <figure class="evidence-figure">
                                        <img src="${p.annotatedDataUrl || p.originalDataUrl}" alt="Fig ${idx + 1}.${pi + 1}" />
                                        <figcaption>
                                          <strong>Fig ${idx + 1}.${pi + 1}${p.caption ? `: ${esc(p.caption)}` : ''}</strong>
                                          <span class="mono" style="font-size:0.71rem;color:var(--ink-muted);">
                                            ${esc([p.exifDate ? `${p.exifDate} ${p.exifTime || ''}`.trim() : '', p.gpsCoords || '', p.camera || ''].filter(Boolean).join(' • '))}
                                          </span>
                                        </figcaption>
                                      </figure>
                                    `
                                  )
                                  .join('')}
                              </div>
                            `
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')}
              </section>
            `
            : ''
        }

        <footer class="sheet-signoff">
          <div>
            <div class="signoff-line"></div>
            <div style="font-size:0.8rem;color:var(--ink-secondary);">
              <strong>Inspector Signature</strong> — ${esc([report.inspectorName, report.inspectorCompany].filter(Boolean).join(', ') || 'Inspector')}
            </div>
          </div>
          <div>
            <div class="signoff-line"></div>
            <div style="font-size:0.8rem;color:var(--ink-secondary);">
              <strong>Date Signed</strong> — ${esc(report.inspectionDate || '')}
            </div>
          </div>
        </footer>
      </article>
    </main>
  `;
}

/* ==========================================================================
   Modal 1: Finding Editor (Photos + EXIF + Annotator + AI Drafting)
   ========================================================================== */

function openFindingEditor(existingFinding = null) {
  const report = getActiveReport();
  if (!report) return;

  const isEdit = Boolean(existingFinding);
  const draft = existingFinding
    ? JSON.parse(JSON.stringify(existingFinding))
    : createBlankFinding((report.findings || []).length);

  // Track if user manually edited date/time/gps so first EXIF photo auto-fills cleanly
  let userTouchedDate = isEdit;
  let userTouchedTime = isEdit;
  let userTouchedGps = isEdit && Boolean(draft.gpsCoords);

  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'finding-editor-modal';

  const aiModeLabel =
    state.settings?.aiProvider && state.settings.aiProvider !== 'offline' && state.settings.aiApiKey
      ? `${state.settings.aiProvider === 'gemini' ? 'Gemini' : 'OpenAI'} Vision AI`
      : 'Built-in Offline Smart Enhancer';

  backdrop.innerHTML = `
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="fnd-modal-title">
      <div class="modal-header">
        <div>
          <h2 id="fnd-modal-title">${isEdit ? 'Edit Inspection Finding' : 'Add Inspection Finding'}</h2>
          <span class="form-hint">Upload or capture photos to auto-fill Date, Time &amp; GPS from EXIF metadata.</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="fnd-close" aria-label="Close modal">${icon('x')}</button>
      </div>

      <div class="modal-body">
        <!-- Photo Capture & Upload Zone -->
        <div class="form-field">
          <label class="form-label">Inspection Photos</label>
          <div class="photo-dropzone" id="fnd-dropzone">
            <div class="photo-upload-actions">
              <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                ${icon('camera')} Take Photo
                <input type="file" id="fnd-camera-input" accept="image/*" capture="environment" style="display:none;" />
              </label>
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
                ${icon('upload')} Upload Photos
                <input type="file" id="fnd-file-input" accept="image/*" multiple style="display:none;" />
              </label>
            </div>
            <span class="form-hint">Drag &amp; drop photos here. EXIF timestamp and GPS coordinates are extracted automatically.</span>
          </div>
          <div id="fnd-photos-grid" class="editor-photos-grid" style="margin-top:0.65rem;"></div>
        </div>

        <!-- Date, Time, GPS & Location -->
        <div class="form-grid-3">
          <div class="form-field">
            <label class="form-label" for="fnd-date">Date</label>
            <input type="date" id="fnd-date" class="text-input mono" value="${esc(draft.date)}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="fnd-time">Time</label>
            <input type="time" id="fnd-time" class="text-input mono" value="${esc(draft.time)}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="fnd-severity">Severity</label>
            <select id="fnd-severity" class="select-input">
              ${SEVERITY_LEVELS.map(
                (s) => `<option value="${s.id}" ${draft.severity === s.id ? 'selected' : ''}>${s.label} — ${s.description.split(' ')[0]}</option>`
              ).join('')}
            </select>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="fnd-area">Location / Property Area</label>
            <input type="text" id="fnd-area" class="text-input" list="common-areas-list" value="${esc(draft.area)}" placeholder="e.g., Level 6 — Unit 6B Ceiling" />
            <datalist id="common-areas-list">
              ${COMMON_PROPERTY_AREAS.map((a) => `<option value="${esc(a)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="form-field">
            <label class="form-label" for="fnd-gps">GPS Coordinates (Auto EXIF / Device)</label>
            <div class="input-with-btn">
              <input type="text" id="fnd-gps" class="text-input mono" value="${esc(draft.gpsCoords)}" placeholder="e.g., 22.28042° N, 114.17318° E" />
              <button type="button" class="btn btn-secondary btn-sm" id="fnd-get-gps" title="Use device GPS">${icon('crosshair')} GPS</button>
            </div>
          </div>
        </div>

        <div class="form-field">
          <label class="form-label" for="fnd-category">Inspection Category</label>
          <select id="fnd-category" class="select-input">
            ${FINDING_CATEGORIES.map(
              (c) => `<option value="${esc(c)}" ${draft.category === c ? 'selected' : ''}>${esc(c)}</option>`
            ).join('')}
          </select>
        </div>

        <!-- Quick Inspector Comments + AI Assist -->
        <div class="form-field">
          <label class="form-label" for="fnd-raw">Quick Field Comments (Your Notes)</label>
          <textarea id="fnd-raw" class="textarea-input" rows="2" placeholder="Jot rough field observations, e.g., water stain and peeling paint near ceiling AC vent...">${esc(draft.rawComments)}</textarea>
        </div>

        <div class="ai-assist-bar">
          <div class="ai-assist-copy">
            <strong>${icon('sparkles')} AI-Assisted Formal Drafting</strong>
            <span>Active engine: <strong>${esc(aiModeLabel)}</strong> — converts brief comments ${state.settings?.aiProvider !== 'offline' && state.settings?.aiApiKey ? '&amp; photos ' : ''}into formal inspection findings &amp; remediation steps.</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="fnd-ai-draft">
            ${icon('sparkles')} Draft Formal Finding
          </button>
        </div>

        <!-- Formal Problem Found & Recommended Action -->
        <div class="form-field">
          <label class="form-label" for="fnd-problem">Problem Found (Appears in Report)</label>
          <textarea id="fnd-problem" class="textarea-input" rows="3" placeholder="Formal description of the defect or observation...">${esc(draft.problemFound)}</textarea>
        </div>

        <div class="form-field">
          <label class="form-label" for="fnd-action">Recommended Action</label>
          <textarea id="fnd-action" class="textarea-input" rows="2" placeholder="Suggested repair, specialist trade, or urgency timeline...">${esc(draft.recommendedAction)}</textarea>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="fnd-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="fnd-save">${icon('check')} ${isEdit ? 'Save Changes' : 'Add Finding'}</button>
      </div>
    </div>
  `;

  modalRoot.appendChild(backdrop);

  const photosGrid = backdrop.querySelector('#fnd-photos-grid');
  const dateInput = backdrop.querySelector('#fnd-date');
  const timeInput = backdrop.querySelector('#fnd-time');
  const gpsInput = backdrop.querySelector('#fnd-gps');
  const areaInput = backdrop.querySelector('#fnd-area');
  const sevSelect = backdrop.querySelector('#fnd-severity');
  const catSelect = backdrop.querySelector('#fnd-category');
  const rawInput = backdrop.querySelector('#fnd-raw');
  const probInput = backdrop.querySelector('#fnd-problem');
  const actInput = backdrop.querySelector('#fnd-action');

  dateInput.addEventListener('change', () => (userTouchedDate = true));
  timeInput.addEventListener('change', () => (userTouchedTime = true));
  gpsInput.addEventListener('input', () => (userTouchedGps = true));

  function renderEditorPhotos() {
    if (draft.photos.length === 0) {
      photosGrid.innerHTML = '';
      return;
    }
    photosGrid.innerHTML = draft.photos
      .map(
        (p, idx) => `
          <div class="editor-photo-card" data-photo-id="${esc(p.id)}">
            <div class="editor-photo-preview">
              <img src="${p.annotatedDataUrl || p.originalDataUrl}" alt="Photo ${idx + 1}" />
              ${p.annotations && p.annotations.length > 0 ? `<span class="annotated-pill">${p.annotations.length} mark${p.annotations.length > 1 ? 's' : ''}</span>` : ''}
            </div>
            <div class="editor-photo-meta">
              <input type="text" class="text-input" style="padding:0.35rem 0.55rem;font-size:0.78rem;" placeholder="Photo caption..." value="${esc(p.caption || '')}" data-photo-caption="${esc(p.id)}" />
              <div class="exif-tag-line">
                ${p.exifDate ? `<span>${esc(p.exifDate)} ${esc(p.exifTime || '')}</span>` : '<span>No EXIF date</span>'}
                ${p.gpsCoords ? `<span>• ${esc(p.gpsCoords)}</span>` : ''}
              </div>
              <div class="editor-photo-btns">
                <button type="button" class="btn btn-secondary btn-sm" data-photo-annotate="${esc(p.id)}">${icon('pencil')} Annotate</button>
                <div style="display:flex;gap:0.2rem;">
                  ${
                    p.exifDate || p.gpsCoords
                      ? `<button type="button" class="btn btn-ghost btn-sm" data-photo-sync="${esc(p.id)}" title="Apply this photo's EXIF date, time &amp; GPS to finding">Sync EXIF</button>`
                      : ''
                  }
                  <button type="button" class="btn btn-danger-ghost btn-icon" data-photo-remove="${esc(p.id)}" title="Remove photo" aria-label="Remove photo">${icon('trash')}</button>
                </div>
              </div>
            </div>
          </div>
        `
      )
      .join('');
  }

  renderEditorPhotos();

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(f.name));
    if (files.length === 0) return;

    let exifApplied = false;
    for (const file of files) {
      try {
        const [meta, compressed] = await Promise.all([
          extractPhotoMetadata(file),
          compressImageFile(file, 1200, 0.8),
        ]);

        const photo = {
          id: generateId('ph'),
          originalDataUrl: compressed.dataUrl,
          annotatedDataUrl: '',
          annotations: [],
          caption: '',
          exifDate: meta.date || '',
          exifTime: meta.time || '',
          gpsCoords: meta.gpsFormatted || '',
          camera: meta.camera || '',
        };
        draft.photos.push(photo);

        if (!userTouchedDate && meta.date) {
          dateInput.value = meta.date;
          userTouchedDate = true;
          exifApplied = true;
        }
        if (!userTouchedTime && meta.time) {
          timeInput.value = meta.time;
          userTouchedTime = true;
          exifApplied = true;
        }
        if (!userTouchedGps && meta.gpsFormatted) {
          gpsInput.value = meta.gpsFormatted;
          userTouchedGps = true;
          exifApplied = true;
        }
      } catch (err) {
        showToast(`Could not process ${file.name}: ${err.message}`, 'error');
      }
    }

    renderEditorPhotos();
    if (exifApplied) {
      showToast('Auto-filled metadata from photo EXIF');
    } else {
      showToast(`Added ${files.length} photo${files.length > 1 ? 's' : ''}`);
    }
  }

  backdrop.querySelector('#fnd-camera-input').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
  });
  backdrop.querySelector('#fnd-file-input').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
  });

  // Drag & drop support
  const dropzone = backdrop.querySelector('#fnd-dropzone');
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    handleFiles(e.dataTransfer.files);
  });

  // Photo card interactions (caption, annotate, sync EXIF, remove)
  photosGrid.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-photo-caption]');
    if (!inp) return;
    const ph = draft.photos.find((p) => p.id === inp.dataset.photoCaption);
    if (ph) ph.caption = inp.value;
  });

  photosGrid.addEventListener('click', (e) => {
    const annBtn = e.target.closest('[data-photo-annotate]');
    if (annBtn) {
      const ph = draft.photos.find((p) => p.id === annBtn.dataset.photoAnnotate);
      if (!ph) return;
      openPhotoAnnotator({
        photo: ph,
        onSave: async ({ annotations, annotatedDataUrl }) => {
          ph.annotations = annotations;
          ph.annotatedDataUrl = annotatedDataUrl;
          renderEditorPhotos();
          showToast('Photo annotations updated');
        },
      });
      return;
    }

    const syncBtn = e.target.closest('[data-photo-sync]');
    if (syncBtn) {
      const ph = draft.photos.find((p) => p.id === syncBtn.dataset.photoSync);
      if (!ph) return;
      if (ph.exifDate) dateInput.value = ph.exifDate;
      if (ph.exifTime) timeInput.value = ph.exifTime;
      if (ph.gpsCoords) gpsInput.value = ph.gpsCoords;
      showToast('Synced Date, Time & GPS from photo EXIF');
      return;
    }

    const rmBtn = e.target.closest('[data-photo-remove]');
    if (rmBtn) {
      draft.photos = draft.photos.filter((p) => p.id !== rmBtn.dataset.photoRemove);
      renderEditorPhotos();
    }
  });

  // Device Geolocation button
  backdrop.querySelector('#fnd-get-gps').addEventListener('click', async () => {
    const btn = backdrop.querySelector('#fnd-get-gps');
    btn.disabled = true;
    try {
      const loc = await getDeviceLocation();
      gpsInput.value = loc.gpsFormatted;
      userTouchedGps = true;
      showToast('Captured device GPS coordinates');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // AI-Assisted Drafting button
  backdrop.querySelector('#fnd-ai-draft').addEventListener('click', async () => {
    const btn = backdrop.querySelector('#fnd-ai-draft');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Drafting...';
    try {
      const result = await draftFindingWithAI({
        rawComments: rawInput.value || probInput.value,
        area: areaInput.value,
        category: catSelect.value,
        severity: sevSelect.value,
        photos: draft.photos,
        settings: state.settings,
      });
      if (result.problemFound) probInput.value = result.problemFound;
      if (result.recommendedAction) actInput.value = result.recommendedAction;
      if (result.suggestedSeverity) sevSelect.value = result.suggestedSeverity;
      if (result.suggestedCategory && FINDING_CATEGORIES.includes(result.suggestedCategory)) {
        catSelect.value = result.suggestedCategory;
      }
      showToast(
        result.mode === 'offline'
          ? 'Drafted formal finding using built-in smart enhancer'
          : `Drafted formal finding via ${result.mode.toUpperCase()} Vision AI`
      );
    } catch (err) {
      showToast(`${err.message} — try Built-in Offline mode in Settings.`, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });

  function closeModal() {
    backdrop.remove();
  }

  backdrop.querySelector('#fnd-close').addEventListener('click', closeModal);
  backdrop.querySelector('#fnd-cancel').addEventListener('click', closeModal);

  backdrop.querySelector('#fnd-save').addEventListener('click', async () => {
    const updatedFinding = {
      ...draft,
      date: dateInput.value || draft.date,
      time: timeInput.value || draft.time,
      area: areaInput.value.trim(),
      gpsCoords: gpsInput.value.trim(),
      severity: sevSelect.value,
      category: catSelect.value,
      rawComments: rawInput.value.trim(),
      problemFound: probInput.value.trim() || rawInput.value.trim(),
      recommendedAction: actInput.value.trim(),
    };

    if (!updatedFinding.problemFound && updatedFinding.photos.length === 0) {
      showToast('Add a photo or enter a problem description before saving.', 'error');
      return;
    }

    const nextFindings = [...(report.findings || [])];
    if (isEdit) {
      const idx = nextFindings.findIndex((f) => f.id === updatedFinding.id);
      if (idx >= 0) nextFindings[idx] = updatedFinding;
    } else {
      nextFindings.push(updatedFinding);
    }
    nextFindings.forEach((f, i) => (f.orderIndex = i));

    await persistReport({ ...report, findings: nextFindings });
    closeModal();
    render();
    showToast(isEdit ? 'Finding updated' : 'Finding added to inspection');
  });
}

/* ==========================================================================
   Modal 2: Settings (Inspector Defaults, Logo, PDF Size & AI Config)
   ========================================================================== */

function openSettingsModal() {
  const s = state.settings;
  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'settings-modal';

  backdrop.innerHTML = `
    <div class="modal-panel modal-sm" role="dialog" aria-modal="true" aria-labelledby="set-title">
      <div class="modal-header">
        <div>
          <h2 id="set-title">Inspector &amp; AI Settings</h2>
          <span class="form-hint">Stored locally in your browser. Never sent anywhere except your chosen AI API.</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="set-close" aria-label="Close settings">${icon('x')}</button>
      </div>

      <div class="modal-body">
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="set-inspector">Default Inspector Name</label>
            <input id="set-inspector" class="text-input" value="${esc(s.inspectorName)}" placeholder="e.g., Alex Chen, RICS" />
          </div>
          <div class="form-field">
            <label class="form-label" for="set-company">Default Company</label>
            <input id="set-company" class="text-input" value="${esc(s.inspectorCompany)}" placeholder="e.g., Meridian Diagnostics" />
          </div>
          <div class="form-field">
            <label class="form-label" for="set-license">License / Cert #</label>
            <input id="set-license" class="text-input mono" value="${esc(s.inspectorLicense)}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="set-paper">PDF Paper Size</label>
            <select id="set-paper" class="select-input">
              <option value="a4" ${s.paperSize === 'a4' ? 'selected' : ''}>A4 (210 × 297 mm)</option>
              <option value="letter" ${s.paperSize === 'letter' ? 'selected' : ''}>US Letter (8.5 × 11 in)</option>
            </select>
          </div>
        </div>

        <div class="form-field">
          <label class="form-label">Company Logo (Optional — Appears on Report Preview)</label>
          <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              ${icon('upload')} Upload Logo
              <input type="file" id="set-logo-input" accept="image/*" style="display:none;" />
            </label>
            ${s.companyLogoDataUrl ? `<img id="set-logo-preview" src="${s.companyLogoDataUrl}" alt="Logo" style="height:34px;border-radius:4px;border:1px solid var(--border-subtle);" /><button type="button" class="btn btn-danger-ghost btn-sm" id="set-logo-clear">Remove</button>` : `<span id="set-logo-empty" class="form-hint">No logo uploaded</span>`}
          </div>
        </div>

        <hr style="border:0;border-top:1px solid var(--border-subtle);margin:0.25rem 0;" />

        <div class="form-field">
          <label class="form-label" for="set-ai-provider">AI-Assisted Drafting Engine</label>
          <select id="set-ai-provider" class="select-input">
            <option value="offline" ${s.aiProvider === 'offline' ? 'selected' : ''}>Built-in Smart Enhancer (Offline, Zero Setup)</option>
            <option value="gemini" ${s.aiProvider === 'gemini' ? 'selected' : ''}>Google Gemini API (Live Vision + Text, BYOK)</option>
            <option value="openai" ${s.aiProvider === 'openai' ? 'selected' : ''}>OpenAI API (Live Vision + Text, BYOK)</option>
          </select>
        </div>

        <div id="set-ai-key-group" style="display:${s.aiProvider === 'offline' ? 'none' : 'flex'};flex-direction:column;gap:0.85rem;">
          <div class="form-field">
            <label class="form-label" for="set-ai-key">API Key (Stored Locally Only)</label>
            <input type="password" id="set-ai-key" class="text-input mono" value="${esc(s.aiApiKey)}" placeholder="Paste your API key..." autocomplete="off" />
          </div>
          <div class="form-field">
            <label class="form-label" for="set-ai-model">Model Override (Optional)</label>
            <input type="text" id="set-ai-model" class="text-input mono" value="${esc(s.aiModel)}" placeholder="Default: gemini-2.5-flash or gpt-4o-mini" />
          </div>
        </div>

        <hr style="border:0;border-top:1px solid var(--border-subtle);margin:0.25rem 0;" />

        <div class="form-field">
          <label class="form-label" for="set-gmail-to">Default Recipient Gmail Address</label>
          <input type="email" id="set-gmail-to" class="text-input" value="${esc(s.gmailRecipient)}" placeholder="yourname@gmail.com" />
        </div>

        <div class="form-field">
          <label class="form-label" for="set-gmail-method">1-Tap Automatic Gmail PDF Delivery (Optional)</label>
          <select id="set-gmail-method" class="select-input">
            <option value="apps_script" ${s.gmailMethod === 'apps_script' ? 'selected' : ''}>Personal Google Apps Script Web App (Recommended, Free)</option>
            <option value="gmail_api" ${s.gmailMethod === 'gmail_api' ? 'selected' : ''}>Google Gmail REST API (OAuth Access Token)</option>
          </select>
        </div>

        <div id="set-gmail-script-group" class="form-field" style="display:${s.gmailMethod === 'gmail_api' ? 'none' : 'flex'};">
          <label class="form-label" for="set-gmail-script-url">Google Apps Script Web App URL</label>
          <input type="url" id="set-gmail-script-url" class="text-input mono" value="${esc(s.gmailAppsScriptUrl)}" placeholder="https://script.google.com/macros/s/.../exec" />
          <span class="form-hint">Paste the deployed Web App URL from script.google.com for 1-tap automated PDF emailing from your iPhone.</span>
        </div>

        <div id="set-gmail-token-group" class="form-field" style="display:${s.gmailMethod === 'gmail_api' ? 'flex' : 'none'};">
          <label class="form-label" for="set-gmail-token">Gmail OAuth Access Token (gmail.send scope)</label>
          <input type="password" id="set-gmail-token" class="text-input mono" value="${esc(s.gmailAccessToken)}" placeholder="ya29...." autocomplete="off" />
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="set-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="set-save">${icon('check')} Save Settings</button>
      </div>
    </div>
  `;

  modalRoot.appendChild(backdrop);

  let logoDataUrl = s.companyLogoDataUrl || '';

  const providerSelect = backdrop.querySelector('#set-ai-provider');
  const keyGroup = backdrop.querySelector('#set-ai-key-group');
  providerSelect.addEventListener('change', () => {
    keyGroup.style.display = providerSelect.value === 'offline' ? 'none' : 'flex';
  });

  const gmailMethodSelect = backdrop.querySelector('#set-gmail-method');
  const gmailScriptGroup = backdrop.querySelector('#set-gmail-script-group');
  const gmailTokenGroup = backdrop.querySelector('#set-gmail-token-group');
  gmailMethodSelect.addEventListener('change', () => {
    const isApi = gmailMethodSelect.value === 'gmail_api';
    gmailScriptGroup.style.display = isApi ? 'none' : 'flex';
    gmailTokenGroup.style.display = isApi ? 'flex' : 'none';
  });

  backdrop.querySelector('#set-logo-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await compressImageFile(file, 420, 0.9);
      logoDataUrl = res.dataUrl;
      showToast('Logo ready — click Save Settings to apply');
    } catch (err) {
      showToast('Failed to read logo image', 'error');
    }
  });

  backdrop.querySelector('#set-logo-clear')?.addEventListener('click', () => {
    logoDataUrl = '';
    backdrop.querySelector('#set-logo-preview')?.remove();
    backdrop.querySelector('#set-logo-clear')?.remove();
  });

  const closeModal = () => backdrop.remove();
  backdrop.querySelector('#set-close').addEventListener('click', closeModal);
  backdrop.querySelector('#set-cancel').addEventListener('click', closeModal);

  backdrop.querySelector('#set-save').addEventListener('click', async () => {
    state.settings = await saveSettings({
      inspectorName: backdrop.querySelector('#set-inspector').value.trim(),
      inspectorCompany: backdrop.querySelector('#set-company').value.trim(),
      inspectorLicense: backdrop.querySelector('#set-license').value.trim(),
      paperSize: backdrop.querySelector('#set-paper').value,
      companyLogoDataUrl: logoDataUrl,
      aiProvider: providerSelect.value,
      aiApiKey: backdrop.querySelector('#set-ai-key').value.trim(),
      aiModel: backdrop.querySelector('#set-ai-model').value.trim(),
      gmailRecipient: backdrop.querySelector('#set-gmail-to').value.trim(),
      gmailMethod: gmailMethodSelect.value,
      gmailAppsScriptUrl: backdrop.querySelector('#set-gmail-script-url').value.trim(),
      gmailAccessToken: backdrop.querySelector('#set-gmail-token').value.trim(),
    });
    closeModal();
    render();
    showToast('Settings saved');
  });
}

/* ==========================================================================
   Action Handlers & Event Binding
   ========================================================================== */

async function createAndOpenNewReport() {
  const report = createBlankReport(state.settings);
  await persistReport(report);
  state.activeReportId = report.id;
  state.activeTab = 'details';
  render();
  showToast('Created new inspection report');
}

async function loadSampleReport() {
  if (state.isLoadingSample) return;
  state.isLoadingSample = true;
  render();
  try {
    const sample = await buildSamplePropertyInspection();
    await persistReport(sample);
    state.activeReportId = sample.id;
    state.activeTab = 'findings';
    showToast('Loaded sample property inspection with 3 annotated site photos');
  } catch (err) {
    showToast(`Could not load sample inspection: ${err.message}`, 'error');
  } finally {
    state.isLoadingSample = false;
    render();
  }
}

async function saveDetailsForm(report, silent = false) {
  const form = document.getElementById('report-details-form');
  if (!form) return report;
  const fd = new FormData(form);
  const updated = {
    ...report,
    title: String(fd.get('title') || '').trim() || 'Property Inspection Report',
    reportCode: String(fd.get('reportCode') || '').trim(),
    propertyName: String(fd.get('propertyName') || '').trim(),
    propertyType: String(fd.get('propertyType') || PROPERTY_TYPES[0]),
    propertyAddress: String(fd.get('propertyAddress') || '').trim(),
    clientName: String(fd.get('clientName') || '').trim(),
    inspectionDate: String(fd.get('inspectionDate') || ''),
    inspectorName: String(fd.get('inspectorName') || '').trim(),
    inspectorCompany: String(fd.get('inspectorCompany') || '').trim(),
    inspectorLicense: String(fd.get('inspectorLicense') || '').trim(),
    weatherConditions: String(fd.get('weatherConditions') || '').trim(),
    executiveSummary: String(fd.get('executiveSummary') || '').trim(),
  };
  const saved = await persistReport(updated);
  if (!silent) showToast('Property details saved');
  return saved;
}

function openConfirmModal({ title, message, confirmLabel = 'Delete', onConfirm }) {
  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-panel modal-sm" role="dialog" aria-modal="true" style="max-width:420px;">
      <div class="modal-header">
        <h2>${esc(title)}</h2>
        <button type="button" class="btn btn-ghost btn-icon" id="cfm-close" aria-label="Close">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <p style="margin:0;font-size:0.9rem;color:var(--ink-secondary);">${esc(message)}</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="cfm-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" style="background:var(--sev-critical-fg);" id="cfm-ok">${esc(confirmLabel)}</button>
      </div>
    </div>
  `;
  modalRoot.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop.querySelector('#cfm-close').addEventListener('click', close);
  backdrop.querySelector('#cfm-cancel').addEventListener('click', close);
  backdrop.querySelector('#cfm-ok').addEventListener('click', async () => {
    close();
    await onConfirm();
  });
}

async function importBackupText(rawText) {
  const reports = parseImportedBackupJson(rawText);
  for (const rpt of reports) {
    await persistReport(rpt);
  }
  state.activeReportId = reports[0].id;
  state.activeTab = 'findings';
  render();
  showToast(
    reports.length > 1
      ? `Loaded ${reports.length} inspection reports`
      : `Loaded "${reports[0].propertyName || reports[0].title || 'Inspection Report'}"`
  );
  return reports;
}

function openSaveLoadModal({ initialTab = 'save', targetReport = null } = {}) {
  const active = targetReport || getActiveReport();
  let tab = initialTab === 'load' || (!active && state.reports.length === 0) ? 'load' : initialTab;
  let activeArtifacts = [];
  const cleanupArtifacts = () => {
    for (const art of activeArtifacts) art.revoke();
    activeArtifacts = [];
  };

  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'save-load-modal';

  const closeModal = () => {
    backdrop.remove();
    setTimeout(cleanupArtifacts, 30000);
  };

  function renderModalContent() {
    cleanupArtifacts();
    const currentReport = targetReport || getActiveReport() || state.reports[0] || null;
    const storageInfo = getStorageInfo();
    const hasScript = Boolean((state.settings?.gmailAppsScriptUrl || '').trim());

    let singleArt = null;
    let allArt = null;
    if (currentReport) {
      singleArt = buildBackupArtifact({ report: currentReport });
      activeArtifacts.push(singleArt);
    }
    if (state.reports.length > 0) {
      allArt = buildBackupArtifact({ reports: state.reports });
      activeArtifacts.push(allArt);
    }

    let canShareBackup = false;
    let singleFile = null;
    if (singleArt) {
      try {
        singleFile = new File([singleArt.blob], singleArt.filename, { type: 'application/json' });
        canShareBackup = Boolean(navigator.share && (!navigator.canShare || navigator.canShare({ files: [singleFile] })));
      } catch {
        canShareBackup = false;
      }
    }

    const singleKb = singleArt ? Math.max(1, Math.round(singleArt.sizeBytes / 1024)) : 0;
    const allKb = allArt ? Math.max(1, Math.round(allArt.sizeBytes / 1024)) : 0;

    backdrop.innerHTML = `
      <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="sl-modal-title" style="max-width:650px;">
        <div class="modal-header">
          <div>
            <h2 id="sl-modal-title">Save &amp; Load Inspection Reports</h2>
            <span class="form-hint">${esc(storageInfo.label)}</span>
          </div>
          <button type="button" class="btn btn-ghost btn-icon" id="sl-close" aria-label="Close">${icon('x')}</button>
        </div>

        <div class="modal-body" style="gap:1rem;">
          <div class="nav-tabs" style="width:100%;">
            <button type="button" class="nav-tab ${tab === 'save' ? 'active' : ''}" id="sl-tab-save" style="flex:1;justify-content:center;">
              ${icon('save')} Save Report
            </button>
            <button type="button" class="nav-tab ${tab === 'load' ? 'active' : ''}" id="sl-tab-load" style="flex:1;justify-content:center;">
              ${icon('folderOpen')} Load Report (${state.reports.length})
            </button>
          </div>

          ${
            tab === 'save'
              ? `
                ${
                  currentReport
                    ? `
                      <div style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:0.85rem 1rem;display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
                        <div style="min-width:0;">
                          <div style="font-weight:700;font-size:0.94rem;">${esc(currentReport.propertyName || currentReport.title || 'Untitled Inspection')}</div>
                          <div class="form-hint mono">${esc(currentReport.reportCode || '')} • ${(currentReport.findings || []).length} finding${(currentReport.findings || []).length === 1 ? '' : 's'} • Saved ${esc(formatSavedTime(currentReport.updatedAt))}</div>
                        </div>
                        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                          <button type="button" class="btn btn-primary btn-sm" id="sl-save-now">${icon('check')} Save Now</button>
                          <button type="button" class="btn btn-secondary btn-sm" id="sl-save-copy">${icon('copy')} Save As Copy</button>
                        </div>
                      </div>

                      <!-- Save to File -->
                      <div style="display:flex;flex-direction:column;gap:0.5rem;">
                        <div class="form-label">Save Backup File (.siteledger.json)</div>
                        <div style="display:flex;flex-direction:column;gap:0.45rem;">
                          ${
                            canShareBackup
                              ? `<button type="button" class="btn btn-primary" id="sl-share-file" style="width:100%;justify-content:center;">${icon('upload')} Share / Save Report File to Phone (${singleKb} KB)</button>`
                              : ''
                          }
                          <a href="${singleArt.blobUrl}" download="${esc(singleArt.filename)}" class="btn ${canShareBackup ? 'btn-secondary' : 'btn-primary'}" id="sl-download-single" style="width:100%;justify-content:center;text-decoration:none;">
                            ${icon('download')} Download This Report File (${singleKb} KB)
                          </a>
                          ${
                            allArt && state.reports.length > 1
                              ? `<a href="${allArt.blobUrl}" download="${esc(allArt.filename)}" class="btn btn-secondary btn-sm" id="sl-download-all" style="width:100%;justify-content:center;text-decoration:none;">${icon('save')} Backup All ${state.reports.length} Saved Reports (${allKb} KB)</a>`
                              : ''
                          }
                        </div>
                      </div>

                      <!-- Copy Portable Save Code (works even in locked mobile iframes) -->
                      <div style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:0.85rem 1rem;display:flex;flex-direction:column;gap:0.55rem;">
                        <div class="form-label-row">
                          <span class="form-label">Portable Save Code (Works on iPhone &amp; Sandboxed Previews)</span>
                          <select id="sl-photo-mode" class="select-input" style="width:auto;padding:0.22rem 0.5rem;font-size:0.75rem;" aria-label="Photo quality in Save Code">
                            <option value="compact" selected>Compact Photos (Best for iPhone)</option>
                            <option value="none">Text Only (Tiny ~2 KB)</option>
                            <option value="full">Full-Res Photos</option>
                          </select>
                        </div>
                        <span class="form-hint">Copy this Save Code into Apple Notes or Email, then paste it in the <strong>Load Report</strong> tab anytime to restore your inspection.</span>
                        <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
                          <button type="button" class="btn btn-primary btn-sm" id="sl-copy-code">${icon('copy')} Copy Save Code</button>
                          <button type="button" class="btn btn-secondary btn-sm" id="sl-show-code">Show Code Box</button>
                          <button type="button" class="btn btn-secondary btn-sm" id="sl-email-code">${icon('mail')} Email Backup to Myself</button>
                        </div>
                        <textarea id="sl-code-preview" class="textarea-input mono" rows="3" readonly style="display:none;font-size:0.7rem;"></textarea>
                      </div>

                      ${
                        !storageInfo.persistent
                          ? `
                            <div style="background:var(--sev-major-bg);border:1px solid var(--sev-major-bd);border-radius:var(--radius-sm);padding:0.65rem 0.85rem;font-size:0.77rem;color:var(--sev-major-fg);line-height:1.45;">
                              <strong>Why reports don't persist automatically here:</strong> ${esc(storageInfo.warning)}
                            </div>
                          `
                          : ''
                      }

                      <!-- Save to Google Drive -->
                      <div style="background:var(--brand-50);border:1px solid #cce0dc;border-radius:var(--radius-md);padding:0.85rem 1rem;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
                        <div style="flex:1;min-width:200px;">
                          <div style="font-weight:700;font-size:0.86rem;color:var(--brand-800);display:flex;align-items:center;gap:0.38rem;">${icon('cloud')} Save to Google Drive</div>
                          <div style="font-size:0.76rem;color:var(--ink-secondary);">
                            ${
                              hasScript
                                ? 'Connected to your personal Google Apps Script — saves directly to SiteLedger_Reports in Google Drive.'
                                : 'Connect your free Google Apps Script URL in Settings (or Send to Gmail) to save &amp; load reports across devices.'
                            }
                          </div>
                        </div>
                        ${
                          hasScript
                            ? `<button type="button" class="btn btn-primary btn-sm" id="sl-save-drive">${icon('cloud')} Save to Drive</button>`
                            : `<button type="button" class="btn btn-secondary btn-sm" id="sl-open-settings">${icon('settings')} Set Up Drive</button>`
                        }
                      </div>
                    `
                    : `<div class="empty-state" style="padding:1.75rem;"><p style="margin:0;">Create or open an inspection report first to save it.</p></div>`
                }
              `
              : `
                <!-- Saved Reports on This Device -->
                <div class="form-field">
                  <span class="form-label">Saved on This Device (${state.reports.length})</span>
                  ${
                    state.reports.length === 0
                      ? `<div class="form-hint" style="padding:0.65rem 0.85rem;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);">No saved reports in local storage yet. Load a backup file, paste a Save Code, or fetch from Google Drive below.</div>`
                      : `
                        <div style="display:flex;flex-direction:column;gap:0.45rem;max-height:190px;overflow-y:auto;">
                          ${state.reports
                            .map(
                              (r) => `
                                <div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;padding:0.55rem 0.75rem;border:1px solid ${r.id === state.activeReportId ? 'var(--brand-700)' : 'var(--border-subtle)'};background:${r.id === state.activeReportId ? 'var(--brand-50)' : 'var(--bg-surface)'};border-radius:var(--radius-sm);">
                                  <div style="min-width:0;">
                                    <div style="font-weight:600;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(r.propertyName || r.title || 'Untitled Inspection')}</div>
                                    <div class="form-hint mono" style="font-size:0.72rem;">${esc(r.inspectionDate || 'No date')} • ${(r.findings || []).length} finding${(r.findings || []).length === 1 ? '' : 's'} • ${esc(formatSavedTime(r.updatedAt))}</div>
                                  </div>
                                  <button type="button" class="btn btn-primary btn-sm" data-sl-open="${esc(r.id)}">Load</button>
                                </div>
                              `
                            )
                            .join('')}
                        </div>
                      `
                  }
                </div>

                <!-- Load from File -->
                <div class="form-field">
                  <span class="form-label">Load from Backup File (.siteledger.json)</span>
                  <label class="btn btn-secondary" style="width:100%;justify-content:center;cursor:pointer;">
                    ${icon('upload')} Choose .siteledger.json File from Device
                    <input type="file" id="sl-load-file" accept=".json,application/json" style="display:none;" />
                  </label>
                </div>

                <!-- Load from Save Code -->
                <div class="form-field">
                  <label class="form-label" for="sl-paste-input">Load from Portable Save Code or JSON</label>
                  <textarea id="sl-paste-input" class="textarea-input mono" rows="3" style="font-size:0.75rem;" placeholder="Paste an SLR1:... Save Code or SiteLedger JSON backup here..."></textarea>
                  <div style="display:flex;justify-content:flex-end;">
                    <button type="button" class="btn btn-primary btn-sm" id="sl-load-code">${icon('folderOpen')} Load from Save Code</button>
                  </div>
                </div>

                <!-- Load from Google Drive -->
                <div style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:0.85rem 1rem;display:flex;flex-direction:column;gap:0.6rem;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;flex-wrap:wrap;">
                    <span class="form-label" style="display:inline-flex;align-items:center;gap:0.35rem;">${icon('cloud')} Load from Google Drive</span>
                    ${
                      hasScript
                        ? `<button type="button" class="btn btn-secondary btn-sm" id="sl-fetch-drive">${icon('cloud')} Refresh Drive List</button>`
                        : `<button type="button" class="btn btn-secondary btn-sm" id="sl-open-settings">${icon('settings')} Connect Google Drive</button>`
                    }
                  </div>
                  <div id="sl-drive-list" class="form-hint">
                    ${
                      hasScript
                        ? 'Click "Refresh Drive List" to load reports saved in your SiteLedger_Reports Drive folder.'
                        : 'Configure your personal Google Apps Script URL once to save and load reports across iPhone and desktop.'
                    }
                  </div>
                </div>
              `
          }
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="sl-done">Close</button>
        </div>
      </div>
    `;

    backdrop.querySelector('#sl-close').addEventListener('click', closeModal);
    backdrop.querySelector('#sl-done').addEventListener('click', closeModal);
    backdrop.querySelector('#sl-tab-save').addEventListener('click', () => {
      tab = 'save';
      renderModalContent();
    });
    backdrop.querySelector('#sl-tab-load').addEventListener('click', () => {
      tab = 'load';
      renderModalContent();
    });

    backdrop.querySelector('#sl-open-settings')?.addEventListener('click', () => {
      closeModal();
      openSettingsModal();
    });

    // Save tab listeners
    backdrop.querySelector('#sl-save-now')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const latest = state.activeTab === 'details' && currentReport.id === state.activeReportId
        ? await saveDetailsForm(currentReport, true)
        : await persistReport(currentReport);
      targetReport = latest;
      render();
      renderModalContent();
      const postInfo = getStorageInfo();
      if (postInfo.persistent) {
        showToast(`Saved locally (${postInfo.label})`);
      } else {
        showToast('Saved for this session only — copy Save Code or save to Drive to keep permanently.', 'error');
      }
    });

    backdrop.querySelector('#sl-save-copy')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const copy = duplicateReportRecord(currentReport);
      await persistReport(copy);
      state.activeReportId = copy.id;
      state.activeTab = 'findings';
      closeModal();
      render();
      showToast(`Saved copy: ${copy.propertyName || copy.title}`);
    });

    backdrop.querySelector('#sl-share-file')?.addEventListener('click', async () => {
      if (!singleFile) return;
      try {
        await navigator.share({
          title: singleArt.filename,
          text: 'SiteLedger inspection report backup',
          files: [singleFile],
        });
        showToast('Opened phone Share Sheet');
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          showToast('Share Sheet unavailable — use Copy Save Code or Google Drive.', 'error');
        }
      }
    });

    backdrop.querySelector('#sl-download-single')?.addEventListener('click', () => {
      if (getRuntimeEnvironment().isEmbeddedPreview) {
        showToast('If this preview blocks file downloads, use Copy Save Code, Email Backup, or Google Drive.', 'error');
      } else {
        showToast(`Downloading ${singleArt.filename} — check Files / Downloads`);
      }
    });

    backdrop.querySelector('#sl-download-all')?.addEventListener('click', () => {
      if (getRuntimeEnvironment().isEmbeddedPreview) {
        showToast('If this preview blocks file downloads, use Copy Save Code or Google Drive.', 'error');
      } else {
        showToast(`Downloading backup of ${state.reports.length} reports`);
      }
    });

    const generateSaveCodeAsync = async () => {
      const mode = backdrop.querySelector('#sl-photo-mode')?.value || 'compact';
      const prepared = await buildCompactReportForSaveCode(currentReport, mode);
      return encodeReportSaveCode(prepared, { includePhotos: mode !== 'none' });
    };

    backdrop.querySelector('#sl-copy-code')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const btn = backdrop.querySelector('#sl-copy-code');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'Preparing...';
      try {
        const code = await generateSaveCodeAsync();
        const box = backdrop.querySelector('#sl-code-preview');
        if (box) {
          box.value = code;
          box.style.display = 'block';
        }
        const ok = await copyTextReliably(code, box);
        const kb = Math.max(1, Math.round(code.length / 1024));
        if (ok) {
          showToast(`Copied Save Code (${kb} KB) — paste in Notes or Email to keep`);
        } else {
          showToast(`Save Code ready below (${kb} KB) — tap & Copy manually`);
        }
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    });

    backdrop.querySelector('#sl-show-code')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const box = backdrop.querySelector('#sl-code-preview');
      if (!box) return;
      box.style.display = 'block';
      box.value = 'Generating Save Code...';
      const code = await generateSaveCodeAsync();
      box.value = code;
      box.focus();
      box.select();
    });

    backdrop.querySelector('#sl-email-code')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const code = await generateSaveCodeAsync();
      const box = backdrop.querySelector('#sl-code-preview');
      if (box) {
        box.value = code;
        box.style.display = 'block';
      }
      await copyTextReliably(code, box);
      const subject = `SiteLedger Backup: ${currentReport.propertyName || currentReport.title || 'Inspection'} (${currentReport.inspectionDate || ''})`;
      const body =
        code.length <= 1600
          ? `Paste this Save Code into SiteLedger → Save / Load → Load Report:\n\n${code}`
          : `Your Save Code (${Math.max(1, Math.round(code.length / 1024))} KB) has been copied to your clipboard — tap Paste below before sending to yourself.\n\nProperty: ${currentReport.propertyName || currentReport.title || ''}\nReport Code: ${currentReport.reportCode || ''}`;
      const mailto = buildMailtoUrl({ to: state.settings?.gmailRecipient || '', subject, body });
      window.location.href = mailto;
      showToast('Copied Save Code & opened Mail app');
    });

    backdrop.querySelector('#sl-save-drive')?.addEventListener('click', async () => {
      if (!currentReport) return;
      const btn = backdrop.querySelector('#sl-save-drive');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        const filename = buildReportFilename(currentReport);
        await saveReportToDrive({
          scriptUrl: state.settings.gmailAppsScriptUrl,
          report: currentReport,
          filename,
        });
        showToast(`Saved "${filename}" to Google Drive`);
      } catch (err) {
        showToast(err.message || 'Could not save to Google Drive', 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    });

    // Load tab listeners
    backdrop.querySelectorAll('[data-sl-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeReportId = btn.dataset.slOpen;
        state.activeTab = 'findings';
        closeModal();
        render();
        showToast('Loaded saved report');
      });
    });

    backdrop.querySelector('#sl-load-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importBackupText(text);
        closeModal();
      } catch (err) {
        showToast(err.message || 'Invalid SiteLedger backup file', 'error');
      } finally {
        e.target.value = '';
      }
    });

    backdrop.querySelector('#sl-load-code')?.addEventListener('click', async () => {
      const raw = backdrop.querySelector('#sl-paste-input')?.value || '';
      try {
        await importBackupText(raw);
        closeModal();
      } catch (err) {
        showToast(err.message || 'Invalid Save Code or JSON backup', 'error');
      }
    });

    backdrop.querySelector('#sl-fetch-drive')?.addEventListener('click', async () => {
      const btn = backdrop.querySelector('#sl-fetch-drive');
      const listEl = backdrop.querySelector('#sl-drive-list');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'Loading...';
      listEl.textContent = 'Fetching reports from Google Drive...';
      try {
        const items = await listDriveReports({ scriptUrl: state.settings.gmailAppsScriptUrl });
        if (items.length === 0) {
          listEl.textContent = 'No saved reports found in SiteLedger_Reports on Google Drive yet.';
        } else {
          listEl.innerHTML = items
            .map(
              (item) => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.45rem 0.6rem;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:6px;margin-top:0.35rem;">
                  <div style="min-width:0;">
                    <div class="mono" style="font-size:0.76rem;color:var(--ink-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(item.name)}</div>
                    <div class="form-hint" style="font-size:0.7rem;">${esc(formatSavedTime(item.updatedAt))} • ${Math.max(1, Math.round((item.sizeBytes || 0) / 1024))} KB</div>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" data-drive-load="${esc(item.fileId)}">Load</button>
                </div>
              `
            )
            .join('');

          listEl.querySelectorAll('[data-drive-load]').forEach((loadBtn) => {
            loadBtn.addEventListener('click', async () => {
              loadBtn.disabled = true;
              loadBtn.textContent = 'Loading...';
              try {
                const jsonText = await loadReportFromDrive({
                  scriptUrl: state.settings.gmailAppsScriptUrl,
                  fileId: loadBtn.dataset.driveLoad,
                });
                await importBackupText(jsonText);
                closeModal();
              } catch (err) {
                showToast(err.message || 'Could not load report from Google Drive', 'error');
                loadBtn.disabled = false;
                loadBtn.textContent = 'Load';
              }
            });
          });
        }
      } catch (err) {
        listEl.textContent = err.message || 'Could not reach Google Drive. Ensure your Apps Script has the updated doGet() code.';
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    });
  }

  modalRoot.appendChild(backdrop);
  renderModalContent();
}

function bindEvents() {
  const activeReport = getActiveReport();

  document.getElementById('btn-open-settings')?.addEventListener('click', openSettingsModal);
  document.getElementById('btn-save-load-top')?.addEventListener('click', async () => {
    let current = activeReport;
    if (current && state.activeTab === 'details') {
      current = await saveDetailsForm(current, true);
    }
    openSaveLoadModal({ initialTab: current ? 'save' : 'load', targetReport: current });
  });
  document.getElementById('btn-new-report-top')?.addEventListener('click', createAndOpenNewReport);
  document.getElementById('btn-empty-new')?.addEventListener('click', createAndOpenNewReport);
  document.getElementById('btn-empty-load')?.addEventListener('click', () => openSaveLoadModal({ initialTab: 'load' }));
  document.getElementById('btn-library-load')?.addEventListener('click', () => openSaveLoadModal({ initialTab: 'load' }));
  document.getElementById('btn-library-backup-all')?.addEventListener('click', () => openSaveLoadModal({ initialTab: 'save' }));
  document.getElementById('btn-load-sample')?.addEventListener('click', loadSampleReport);
  document.getElementById('btn-empty-sample')?.addEventListener('click', loadSampleReport);

  document.getElementById('library-search-input')?.addEventListener('input', (e) => {
    state.librarySearch = e.target.value;
    render();
    const el = document.getElementById('library-search-input');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  // Home library card actions
  document.querySelectorAll('[data-action="open-report"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeReportId = el.dataset.id;
      state.activeTab = 'findings';
      render();
    });
  });

  document.querySelectorAll('[data-action="save-report-card"]').forEach((el) => {
    el.addEventListener('click', () => {
      const rpt = state.reports.find((r) => r.id === el.dataset.id);
      if (rpt) openSaveLoadModal({ initialTab: 'save', targetReport: rpt });
    });
  });

  document.querySelectorAll('[data-action="duplicate-report"]').forEach((el) => {
    el.addEventListener('click', async () => {
      const rpt = state.reports.find((r) => r.id === el.dataset.id);
      if (!rpt) return;
      const copy = duplicateReportRecord(rpt);
      await persistReport(copy);
      render();
      showToast(`Created copy: ${copy.propertyName || copy.title}`);
    });
  });

  document.querySelectorAll('[data-action="preview-report"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeReportId = el.dataset.id;
      state.activeTab = 'preview';
      render();
    });
  });

  document.querySelectorAll('[data-action="delete-report"]').forEach((el) => {
    el.addEventListener('click', () => {
      const rpt = state.reports.find((r) => r.id === el.dataset.id);
      if (!rpt) return;
      openConfirmModal({
        title: 'Delete Inspection Report',
        message: `Delete "${rpt.propertyName || rpt.title}"? This cannot be undone.`,
        confirmLabel: 'Delete Report',
        onConfirm: async () => {
          await deleteReport(rpt.id);
          state.reports = state.reports.filter((r) => r.id !== rpt.id);
          render();
          showToast('Report deleted');
        },
      });
    });
  });

  if (!activeReport) return;

  // Active report topbar navigation
  document.getElementById('btn-back-library')?.addEventListener('click', async () => {
    if (state.activeTab === 'details') await saveDetailsForm(activeReport, true);
    state.activeReportId = null;
    render();
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.activeTab === 'details' && btn.dataset.tab !== 'details') {
        await saveDetailsForm(activeReport, true);
      }
      state.activeTab = btn.dataset.tab;
      render();
    });
  });

  document.getElementById('btn-add-finding-top')?.addEventListener('click', () => openFindingEditor(null));
  document.getElementById('btn-add-finding-inline')?.addEventListener('click', () => openFindingEditor(null));
  document.getElementById('btn-empty-add-finding')?.addEventListener('click', () => openFindingEditor(null));

  // Findings tab filters
  document.getElementById('finding-search-input')?.addEventListener('input', (e) => {
    state.findingSearch = e.target.value;
    render();
    const el = document.getElementById('finding-search-input');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  document.getElementById('filter-severity')?.addEventListener('change', (e) => {
    state.filterSeverity = e.target.value;
    render();
  });

  document.getElementById('filter-category')?.addEventListener('change', (e) => {
    state.filterCategory = e.target.value;
    render();
  });

  document.getElementById('btn-reset-filters')?.addEventListener('click', () => {
    state.filterSeverity = 'all';
    state.filterCategory = 'all';
    state.findingSearch = '';
    render();
  });

  document.getElementById('btn-quick-gmail')?.addEventListener('click', () => {
    openGmailSendModal(activeReport);
  });

  document.getElementById('btn-quick-pdf')?.addEventListener('click', () => {
    openPdfExportModal(activeReport);
  });

  // Finding card actions
  document.querySelectorAll('[data-action="edit-finding"]').forEach((el) => {
    el.addEventListener('click', () => {
      const f = (activeReport.findings || []).find((item) => item.id === el.dataset.id);
      if (f) openFindingEditor(f);
    });
  });

  document.querySelectorAll('[data-action="annotate-direct"]').forEach((el) => {
    el.addEventListener('click', () => {
      const f = (activeReport.findings || []).find((item) => item.id === el.dataset.findingId);
      const ph = f?.photos?.find((p) => p.id === el.dataset.photoId);
      if (!f || !ph) return;
      openPhotoAnnotator({
        photo: ph,
        onSave: async ({ annotations, annotatedDataUrl }) => {
          ph.annotations = annotations;
          ph.annotatedDataUrl = annotatedDataUrl;
          await persistReport(activeReport);
          render();
          showToast('Saved photo annotations');
        },
      });
    });
  });

  document.querySelectorAll('[data-action="delete-finding"]').forEach((el) => {
    el.addEventListener('click', () => {
      const targetId = el.dataset.id;
      openConfirmModal({
        title: 'Remove Finding',
        message: 'Remove this finding from the inspection report?',
        confirmLabel: 'Remove Finding',
        onConfirm: async () => {
          const next = (activeReport.findings || []).filter((f) => f.id !== targetId);
          next.forEach((f, i) => (f.orderIndex = i));
          await persistReport({ ...activeReport, findings: next });
          render();
          showToast('Finding removed');
        },
      });
    });
  });

  const moveFinding = async (id, delta) => {
    const list = [...(activeReport.findings || [])];
    const idx = list.findIndex((f) => f.id === id);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    list.forEach((f, i) => (f.orderIndex = i));
    await persistReport({ ...activeReport, findings: list });
    render();
  };

  document.querySelectorAll('[data-action="move-up"]').forEach((el) => {
    el.addEventListener('click', () => moveFinding(el.dataset.id, -1));
  });
  document.querySelectorAll('[data-action="move-down"]').forEach((el) => {
    el.addEventListener('click', () => moveFinding(el.dataset.id, 1));
  });

  // Storage notice banner buttons
  document.querySelectorAll('[data-open-saveload]').forEach((el) => {
    el.addEventListener('click', async () => {
      let current = activeReport;
      if (current && state.activeTab === 'details') {
        current = await saveDetailsForm(current, true);
      }
      openSaveLoadModal({ initialTab: el.dataset.openSaveload || 'save', targetReport: current });
    });
  });

  // Details tab handlers (explicit save + debounced auto-save on edits)
  let detailsSaveTimer = null;
  const detailsForm = document.getElementById('report-details-form');
  if (detailsForm) {
    const scheduleAutoSave = () => {
      clearTimeout(detailsSaveTimer);
      detailsSaveTimer = setTimeout(() => {
        const latestActive = getActiveReport();
        if (latestActive) saveDetailsForm(latestActive, true);
      }, 500);
    };
    detailsForm.addEventListener('input', scheduleAutoSave);
    detailsForm.addEventListener('change', scheduleAutoSave);
  }

  document.getElementById('btn-save-details')?.addEventListener('click', async () => {
    clearTimeout(detailsSaveTimer);
    await saveDetailsForm(activeReport, false);
    render();
  });

  document.getElementById('btn-ai-summary')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-ai-summary');
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Drafting...';
    try {
      const latest = await saveDetailsForm(activeReport, true);
      const res = await draftExecutiveSummaryWithAI({ report: latest, settings: state.settings });
      const textarea = document.getElementById('det-summary');
      if (textarea) textarea.value = res.executiveSummary;
      await persistReport({ ...latest, executiveSummary: res.executiveSummary });
      showToast('Executive summary drafted');
    } catch (err) {
      showToast(err.message || 'Could not draft executive summary', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  });

  // Preview & PDF tab handlers
  document.getElementById('btn-preview-gmail')?.addEventListener('click', () => {
    openGmailSendModal(activeReport);
  });

  document.getElementById('btn-preview-download-pdf')?.addEventListener('click', () => {
    openPdfExportModal(activeReport);
  });

  document.getElementById('btn-preview-print')?.addEventListener('click', () => {
    window.print();
  });

  document.getElementById('btn-preview-json')?.addEventListener('click', () => {
    openSaveLoadModal({ initialTab: 'save', targetReport: activeReport });
  });
}

function openGmailSendModal(report) {
  let artifact;
  try {
    artifact = buildInspectionPdfArtifact(report, state.settings);
  } catch (err) {
    showToast(`Could not prepare PDF for Gmail: ${err.message}`, 'error');
    return;
  }

  const sizeKb = Math.max(1, Math.round(artifact.sizeBytes / 1024));
  const defaultSubject = formatReportEmailSubject(report);
  const defaultBody = formatReportEmailBody(report);
  const s = state.settings || {};

  let pdfFile = null;
  let canNativeShare = false;
  try {
    pdfFile = new File([artifact.bytes], artifact.filename, { type: 'application/pdf' });
    canNativeShare = Boolean(navigator.share && (!navigator.canShare || navigator.canShare({ files: [pdfFile] })));
  } catch {
    canNativeShare = false;
  }

  const hasDirectConfig =
    (s.gmailMethod === 'gmail_api' && Boolean((s.gmailAccessToken || '').trim())) ||
    Boolean((s.gmailAppsScriptUrl || '').trim());

  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'gmail-send-modal';

  backdrop.innerHTML = `
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="gm-modal-title" style="max-width:640px;">
      <div class="modal-header">
        <div>
          <h2 id="gm-modal-title">Send Inspection Report to Gmail</h2>
          <span class="form-hint mono">PDF Attachment Ready: ${esc(artifact.filename)} (${sizeKb} KB)</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="gm-close" aria-label="Close">${icon('x')}</button>
      </div>

      <div class="modal-body" style="gap:0.95rem;">
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="gm-to">Recipient Gmail Address</label>
            <input type="email" id="gm-to" class="text-input" value="${esc(s.gmailRecipient || '')}" placeholder="yourname@gmail.com" />
          </div>
          <div class="form-field">
            <label class="form-label" for="gm-subject">Email Subject</label>
            <input type="text" id="gm-subject" class="text-input" value="${esc(defaultSubject)}" />
          </div>
        </div>

        <div class="form-field">
          <div class="form-label-row">
            <label class="form-label" for="gm-body">Email Message (Includes Findings Summary)</label>
            <button type="button" class="btn btn-ghost btn-sm" id="gm-copy-body">${icon('copy')} Copy Text</button>
          </div>
          <textarea id="gm-body" class="textarea-input mono" rows="5" style="font-size:0.78rem;">${esc(defaultBody)}</textarea>
        </div>

        <!-- Primary Send Actions -->
        <div style="display:flex;flex-direction:column;gap:0.55rem;">
          <button type="button" class="btn btn-primary" id="gm-direct-send" style="width:100%;justify-content:center;">
            ${icon('send')} ${
              hasDirectConfig
                ? `Send PDF to Gmail Now (${s.gmailMethod === 'gmail_api' && s.gmailAccessToken ? 'Gmail API' : 'Apps Script'})`
                : 'Send PDF Directly to Gmail (Requires 60-sec Setup Below)'
            }
          </button>

          ${
            canNativeShare
              ? `<button type="button" class="btn btn-accent" id="gm-native-share" style="width:100%;justify-content:center;">${icon('mail')} Share PDF to Gmail App (iPhone / Android)</button>`
              : ''
          }

          <div style="display:grid;grid-template-columns:repeat(2, minmax(0, 1fr));gap:0.5rem;">
            <a href="#" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" id="gm-web-compose" style="justify-content:center;text-decoration:none;">
              ${icon('mail')} Open Gmail Compose
            </a>
            <a href="#" class="btn btn-secondary btn-sm" id="gm-mailto-link" style="justify-content:center;text-decoration:none;">
              ${icon('send')} Open Mail App
            </a>
          </div>
        </div>

        <!-- Inline 1-Tap Direct Gmail PDF Setup -->
        <details id="gm-setup-details" ${hasDirectConfig ? '' : 'open'} style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-md);padding:0.8rem 0.95rem;">
          <summary style="cursor:pointer;font-size:0.84rem;font-weight:700;color:var(--brand-800);">
            ${hasDirectConfig ? 'Direct Gmail PDF Delivery Connected (Edit Setup)' : 'Set Up Free 1-Tap Direct Gmail PDF Sending (Works on iPhone)'}
          </summary>
          <div style="margin-top:0.75rem;display:flex;flex-direction:column;gap:0.7rem;">
            <p style="margin:0;font-size:0.78rem;color:var(--ink-secondary);line-height:1.5;">
              Because browser apps cannot sign into your Gmail account silently without authorization, connect a free personal <strong>Google Apps Script Web App</strong> (takes ~60 seconds once) or a <strong>Gmail API OAuth Token</strong> so tapping <strong>Send PDF to Gmail Now</strong> emails the actual PDF attachment directly to your inbox:
            </p>

            <div class="form-field">
              <label class="form-label" for="gm-setup-method">Direct Send Method</label>
              <select id="gm-setup-method" class="select-input" style="font-size:0.82rem;">
                <option value="apps_script" ${s.gmailMethod !== 'gmail_api' ? 'selected' : ''}>Personal Google Apps Script Web App (Free, Never Expires)</option>
                <option value="gmail_api" ${s.gmailMethod === 'gmail_api' ? 'selected' : ''}>Google Gmail REST API (OAuth Access Token)</option>
              </select>
            </div>

            <div id="gm-script-box" style="display:${s.gmailMethod === 'gmail_api' ? 'none' : 'flex'};flex-direction:column;gap:0.55rem;">
              <div style="font-size:0.76rem;color:var(--ink-secondary);line-height:1.45;">
                1. Open <strong>script.google.com</strong> → New Project → paste the script below.<br/>
                2. Click <strong>Deploy → New deployment → Web app</strong> (Execute as: <em>Me</em>, Access: <em>Anyone</em>).<br/>
                3. Copy the Web App URL and paste it below:
              </div>
              <div class="form-label-row">
                <span class="form-label" style="font-size:0.76rem;">Google Apps Script Code</span>
                <button type="button" class="btn btn-secondary btn-sm" id="gm-copy-script" style="padding:0.22rem 0.55rem;font-size:0.74rem;">
                  ${icon('copy')} Copy Script
                </button>
              </div>
              <pre class="mono" style="margin:0;padding:0.65rem;background:#17211f;color:#e5efed;border-radius:6px;font-size:0.69rem;overflow-x:auto;max-height:145px;">${esc(APPS_SCRIPT_TEMPLATE)}</pre>
              <div class="input-with-btn">
                <input type="url" id="gm-script-url" class="text-input mono" style="font-size:0.78rem;" value="${esc(s.gmailAppsScriptUrl || '')}" placeholder="https://script.google.com/macros/s/.../exec" />
                <button type="button" class="btn btn-primary btn-sm" id="gm-save-config">Save</button>
              </div>
            </div>

            <div id="gm-api-box" style="display:${s.gmailMethod === 'gmail_api' ? 'flex' : 'none'};flex-direction:column;gap:0.55rem;">
              <div class="input-with-btn">
                <input type="password" id="gm-access-token" class="text-input mono" style="font-size:0.78rem;" value="${esc(s.gmailAccessToken || '')}" placeholder="ya29.... (Gmail API Bearer token with gmail.send)" autocomplete="off" />
                <button type="button" class="btn btn-primary btn-sm" id="gm-save-token">Save</button>
              </div>
            </div>
          </div>
        </details>
      </div>

      <div class="modal-footer">
        <a href="${artifact.blobUrl}" download="${esc(artifact.filename)}" class="btn btn-ghost btn-sm" style="margin-right:auto;text-decoration:none;">
          ${icon('download')} Save PDF Locally
        </a>
        <button type="button" class="btn btn-secondary" id="gm-cancel">Close</button>
      </div>
    </div>
  `;

  modalRoot.appendChild(backdrop);

  const toInput = backdrop.querySelector('#gm-to');
  const subjectInput = backdrop.querySelector('#gm-subject');
  const bodyInput = backdrop.querySelector('#gm-body');
  const directBtn = backdrop.querySelector('#gm-direct-send');
  const webLink = backdrop.querySelector('#gm-web-compose');
  const mailtoLink = backdrop.querySelector('#gm-mailto-link');
  const methodSelect = backdrop.querySelector('#gm-setup-method');
  const scriptBox = backdrop.querySelector('#gm-script-box');
  const apiBox = backdrop.querySelector('#gm-api-box');
  const scriptUrlInput = backdrop.querySelector('#gm-script-url');
  const tokenInput = backdrop.querySelector('#gm-access-token');

  const syncComposeLinks = () => {
    const payload = {
      to: toInput.value.trim(),
      subject: subjectInput.value.trim(),
      body: bodyInput.value,
    };
    webLink.href = buildGmailComposeUrl(payload);
    mailtoLink.href = buildMailtoUrl(payload);
  };
  syncComposeLinks();
  toInput.addEventListener('input', syncComposeLinks);
  subjectInput.addEventListener('input', syncComposeLinks);
  bodyInput.addEventListener('input', syncComposeLinks);

  methodSelect.addEventListener('change', () => {
    const isApi = methodSelect.value === 'gmail_api';
    scriptBox.style.display = isApi ? 'none' : 'flex';
    apiBox.style.display = isApi ? 'flex' : 'none';
  });

  const saveGmailConfig = async (quiet = false) => {
    state.settings = await saveSettings({
      ...state.settings,
      gmailRecipient: toInput.value.trim(),
      gmailMethod: methodSelect.value,
      gmailAppsScriptUrl: scriptUrlInput.value.trim(),
      gmailAccessToken: tokenInput.value.trim(),
    });
    const ready =
      (state.settings.gmailMethod === 'gmail_api' && Boolean(state.settings.gmailAccessToken)) ||
      Boolean(state.settings.gmailAppsScriptUrl);
    if (ready) {
      directBtn.innerHTML = `${icon('send')} Send PDF to Gmail Now (${state.settings.gmailMethod === 'gmail_api' ? 'Gmail API' : 'Apps Script'})`;
    }
    if (!quiet) showToast('Gmail delivery settings saved');
  };

  backdrop.querySelector('#gm-save-config').addEventListener('click', () => saveGmailConfig(false));
  backdrop.querySelector('#gm-save-token').addEventListener('click', () => saveGmailConfig(false));

  backdrop.querySelector('#gm-copy-script').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(APPS_SCRIPT_TEMPLATE);
      showToast('Copied Google Apps Script to clipboard');
    } catch {
      showToast('Select and copy the script text above', 'error');
    }
  });

  backdrop.querySelector('#gm-copy-body').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${subjectInput.value}\n\n${bodyInput.value}`);
      showToast('Copied report summary to clipboard');
    } catch {
      showToast('Select and copy the text manually', 'error');
    }
  });

  // Direct automated PDF email delivery
  directBtn.addEventListener('click', async () => {
    const recipient = toInput.value.trim();
    if (!recipient) {
      showToast('Enter your Gmail address first.', 'error');
      toInput.focus();
      return;
    }

    await saveGmailConfig(true);
    const method = state.settings.gmailMethod || 'apps_script';
    const hasScript = Boolean((state.settings.gmailAppsScriptUrl || '').trim());
    const hasToken = Boolean((state.settings.gmailAccessToken || '').trim());

    if ((method === 'apps_script' && !hasScript) || (method === 'gmail_api' && !hasToken)) {
      backdrop.querySelector('#gm-setup-details').open = true;
      showToast('Paste your Google Apps Script URL (or Gmail API Token) below to enable 1-tap sending.', 'error');
      return;
    }

    const origHtml = directBtn.innerHTML;
    directBtn.disabled = true;
    directBtn.textContent = 'Sending PDF to Gmail...';
    try {
      const pdfBase64 = bytesToBase64(artifact.bytes);
      if (method === 'gmail_api') {
        await sendViaGmailApi({
          accessToken: state.settings.gmailAccessToken,
          to: recipient,
          subject: subjectInput.value.trim(),
          body: bodyInput.value,
          filename: artifact.filename,
          pdfBase64,
        });
      } else {
        await sendViaAppsScript({
          scriptUrl: state.settings.gmailAppsScriptUrl,
          to: recipient,
          subject: subjectInput.value.trim(),
          body: bodyInput.value,
          filename: artifact.filename,
          pdfBase64,
        });
      }
      showToast(`Inspection PDF sent to ${recipient}`);
      closeModal();
    } catch (err) {
      showToast(err.message || 'Could not send email via Gmail', 'error');
      directBtn.disabled = false;
      directBtn.innerHTML = origHtml;
    }
  });

  backdrop.querySelector('#gm-native-share')?.addEventListener('click', async () => {
    if (toInput.value.trim()) await saveGmailConfig(true);
    try {
      await navigator.share({
        title: subjectInput.value.trim(),
        text: bodyInput.value,
        files: [pdfFile],
      });
      showToast('Opened phone Share Sheet — choose Gmail');
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        showToast('Share Sheet unavailable — use Direct Send or Open Gmail Compose.', 'error');
      }
    }
  });

  webLink.addEventListener('click', () => {
    if (toInput.value.trim()) saveGmailConfig(true);
    showToast('Opening Gmail Compose (note: attach PDF if needed, or use 1-tap Direct Send)');
  });

  mailtoLink.addEventListener('click', () => {
    if (toInput.value.trim()) saveGmailConfig(true);
  });

  const closeModal = () => {
    backdrop.remove();
    setTimeout(() => artifact.revoke(), 30000);
  };

  backdrop.querySelector('#gm-close').addEventListener('click', closeModal);
  backdrop.querySelector('#gm-cancel').addEventListener('click', closeModal);
}

function openPdfExportModal(report) {
  let artifact;
  try {
    artifact = buildInspectionPdfArtifact(report, state.settings);
  } catch (err) {
    showToast(`PDF export failed: ${err.message}`, 'error');
    return;
  }

  const env = getRuntimeEnvironment();
  const sizeKb = Math.max(1, Math.round(artifact.sizeBytes / 1024));
  // Using application/octet-stream forces iOS Safari to download into Files -> Downloads instead of opening inline
  const downloadBlob = new Blob([artifact.bytes], { type: 'application/octet-stream' });
  const downloadUrl = URL.createObjectURL(downloadBlob);

  let pdfFile = null;
  let canNativeShare = false;
  try {
    pdfFile = new File([artifact.bytes], artifact.filename, { type: 'application/pdf' });
    canNativeShare = Boolean(navigator.share && (!navigator.canShare || navigator.canShare({ files: [pdfFile] })));
  } catch {
    canNativeShare = false;
  }

  const modalRoot = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'pdf-export-modal';
  backdrop.innerHTML = `
    <div class="modal-panel modal-sm" role="dialog" aria-modal="true" aria-labelledby="pdf-modal-title">
      <div class="modal-header">
        <div>
          <h2 id="pdf-modal-title">PDF Report Ready</h2>
          <span class="form-hint mono">${esc(artifact.filename)} (${sizeKb} KB)</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="pdf-close" aria-label="Close">${icon('x')}</button>
      </div>
      <div class="modal-body" style="gap:0.85rem;">
        ${
          env.isEmbeddedPreview
            ? `
              <div style="background:var(--sev-major-bg);border:1px solid var(--sev-major-bd);border-radius:var(--radius-sm);padding:0.7rem 0.85rem;font-size:0.79rem;color:var(--sev-major-fg);line-height:1.45;">
                <strong>Embedded Preview Restricts Phone Downloads:</strong> iPhone/mobile chat preview frames block direct browser file downloads for security. To receive the actual PDF on your phone right now, tap <strong>Send PDF to My Gmail</strong> below — or host SiteLedger on HTTPS (Safari → Add to Home Screen) for direct iPhone downloads.
              </div>
            `
            : `
              <p style="margin:0;font-size:0.88rem;color:var(--ink-secondary);">
                Choose how to save or share your generated PDF report. On iPhone Safari, <strong>Share / Save to Phone</strong> or <strong>Download PDF File</strong> saves directly to your <strong>Files → Downloads</strong> folder.
              </p>
            `
        }

        <div style="display:flex;flex-direction:column;gap:0.55rem;">
          ${
            env.isEmbeddedPreview
              ? `<button type="button" class="btn btn-accent" id="pdf-switch-gmail" style="width:100%;justify-content:center;">${icon('mail')} Send PDF to My Gmail (Works Inside Preview)</button>`
              : ''
          }
          ${
            canNativeShare
              ? `<button type="button" class="btn btn-primary" id="pdf-native-share" style="width:100%;justify-content:center;">${icon('upload')} Share / Save to Phone (Files, Drive, Email)</button>`
              : ''
          }
          <a href="${downloadUrl}" download="${esc(artifact.filename)}" class="btn ${!env.isEmbeddedPreview && !canNativeShare ? 'btn-primary' : 'btn-secondary'}" id="pdf-direct-download" style="width:100%;justify-content:center;text-decoration:none;">
            ${icon('download')} Download PDF File (${sizeKb} KB)
          </a>
          <a href="${artifact.blobUrl}" target="_blank" rel="noopener" class="btn btn-secondary" id="pdf-open-tab" style="width:100%;justify-content:center;text-decoration:none;">
            ${icon('eye')} Open PDF Viewer in New Tab
          </a>
          <button type="button" class="btn btn-secondary" id="pdf-inline-toggle" style="width:100%;justify-content:center;">
            ${icon('fileText')} Preview Generated PDF Inline
          </button>
          ${
            !env.isEmbeddedPreview
              ? `<button type="button" class="btn btn-secondary" id="pdf-switch-gmail" style="width:100%;justify-content:center;">${icon('mail')} Send PDF to Gmail</button>`
              : ''
          }
          <button type="button" class="btn btn-ghost" id="pdf-print-btn" style="width:100%;justify-content:center;">
            ${icon('printer')} Print / Save as PDF via System Dialog
          </button>
        </div>

        <div id="pdf-inline-wrap" style="display:none;flex-direction:column;gap:0.4rem;">
          <span class="form-hint">Inline PDF preview (generated binary PDF):</span>
          <iframe id="pdf-inline-frame" title="Generated PDF Preview" style="width:100%;height:340px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:#fff;"></iframe>
        </div>

        <div style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:var(--radius-sm);padding:0.75rem 0.85rem;font-size:0.77rem;color:var(--ink-secondary);line-height:1.5;">
          <strong>Where downloads save in Safari / Chrome:</strong><br/>
          • <strong>iPhone / iPad (Safari):</strong> Open <strong>Files</strong> app → <strong>Browse</strong> → <strong>Downloads</strong>.<br/>
          • <strong>Android (Chrome):</strong> Open <strong>Files / My Files</strong> → <strong>Downloads</strong>.
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="pdf-done">Close</button>
      </div>
    </div>
  `;

  modalRoot.appendChild(backdrop);

  const closeModal = () => {
    backdrop.remove();
    setTimeout(() => {
      artifact.revoke();
      try {
        URL.revokeObjectURL(downloadUrl);
      } catch {
        // ignore
      }
    }, 30000);
  };

  backdrop.querySelector('#pdf-close').addEventListener('click', closeModal);
  backdrop.querySelector('#pdf-done').addEventListener('click', closeModal);

  backdrop.querySelector('#pdf-switch-gmail')?.addEventListener('click', () => {
    closeModal();
    openGmailSendModal(report);
  });

  backdrop.querySelector('#pdf-native-share')?.addEventListener('click', async () => {
    try {
      await navigator.share({
        title: report.title || 'Property Inspection Report',
        text: `${report.propertyName || 'Property Inspection'} (${report.inspectionDate || ''})`,
        files: [pdfFile],
      });
      showToast('Opened phone Share Sheet');
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        showToast('Share Sheet blocked in this preview — use Send PDF to My Gmail instead.', 'error');
      }
    }
  });

  backdrop.querySelector('#pdf-direct-download').addEventListener('click', () => {
    if (env.isEmbeddedPreview) {
      showToast('If your preview blocked the file download, tap "Send PDF to My Gmail" above.', 'error');
    } else {
      showToast(`Downloading ${artifact.filename} — check your Files / Downloads folder`);
    }
  });

  backdrop.querySelector('#pdf-inline-toggle').addEventListener('click', () => {
    const wrap = backdrop.querySelector('#pdf-inline-wrap');
    const frame = backdrop.querySelector('#pdf-inline-frame');
    if (wrap.style.display === 'none') {
      frame.src = artifact.blobUrl;
      wrap.style.display = 'flex';
    } else {
      wrap.style.display = 'none';
    }
  });

  backdrop.querySelector('#pdf-print-btn').addEventListener('click', () => {
    closeModal();
    state.activeTab = 'preview';
    render();
    setTimeout(() => window.print(), 150);
  });
}

function render() {
  const root = document.getElementById('app');
  const activeReport = getActiveReport();

  let bodyHtml = '';
  if (!activeReport) {
    bodyHtml = renderLibraryView();
  } else if (state.activeTab === 'details') {
    bodyHtml = renderDetailsView(activeReport);
  } else if (state.activeTab === 'preview') {
    bodyHtml = renderPreviewView(activeReport);
  } else {
    bodyHtml = renderFindingsView(activeReport);
  }

  root.innerHTML = `${renderTopbar(activeReport)}${bodyHtml}`;
  bindEvents();
}

async function init() {
  // Register offline Service Worker (modular PWA build only, skip in standalone single-file bundle)
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !window.__INLINE_SAMPLE_IMAGES__) {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }

  state.settings = await getSettings();
  state.reports = await getAllReports();
  render();
}

init();

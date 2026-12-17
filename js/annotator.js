/**
 * Interactive HTML5 Canvas Photo Annotator Modal.
 * Supports Arrow, Circle, Rectangle, Freehand Pen, Text Callout, Undo/Redo, and Clear.
 * Uses Pointer Events so it works seamlessly on mobile touch screens and desktop mice.
 */

import { icon } from './icons.js';
import { loadImage, drawAnnotationShape, flattenAnnotationsToDataUrl } from './image.js';

const ANNOTATOR_COLORS = [
  { id: '#dc2626', label: 'Safety Red' },
  { id: '#f59e0b', label: 'Caution Amber' },
  { id: '#0284c7', label: 'Inspection Cyan' },
  { id: '#ffffff', label: 'High-Contrast White' },
];

const TOOLS = [
  { id: 'arrow', label: 'Arrow', iconName: 'arrowUpRight' },
  { id: 'circle', label: 'Circle', iconName: 'circle' },
  { id: 'rect', label: 'Box', iconName: 'square' },
  { id: 'pen', label: 'Draw', iconName: 'pencil' },
  { id: 'text', label: 'Label', iconName: 'type' },
];

export function openPhotoAnnotator({ photo, onSave }) {
  const modalRoot = document.getElementById('modal-root');
  let tool = 'arrow';
  let color = '#dc2626';
  let strokeWidth = 5;
  let shapes = Array.isArray(photo.annotations) ? JSON.parse(JSON.stringify(photo.annotations)) : [];
  let redoStack = [];
  let draftShape = null;
  let isDrawing = false;
  let img = null;
  let pendingTextPoint = null;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'annotator-modal';
  backdrop.innerHTML = `
    <div class="modal-panel modal-xl" role="dialog" aria-modal="true" aria-labelledby="annotator-title">
      <div class="modal-header">
        <div>
          <h2 id="annotator-title">Annotate Inspection Photo</h2>
          <span class="form-hint">Draw arrows, circles, boxes, or callout labels to highlight defects. Original photo is preserved.</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="ann-close" aria-label="Close annotator">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <div class="annotator-toolbar">
          <div class="tool-group" id="ann-tools">
            ${TOOLS.map(
              (t) =>
                `<button type="button" class="tool-btn ${t.id === tool ? 'active' : ''}" data-tool="${t.id}" id="ann-tool-${t.id}">${icon(t.iconName)} ${t.label}</button>`
            ).join('')}
          </div>
          <div class="tool-group" id="ann-colors">
            ${ANNOTATOR_COLORS.map(
              (c) =>
                `<button type="button" class="color-swatch ${c.id === color ? 'active' : ''}" data-color="${c.id}" style="background:${c.id}" title="${c.label}" aria-label="${c.label}"></button>`
            ).join('')}
            <select id="ann-width" class="select-input" style="width:auto;padding:0.28rem 0.5rem;font-size:0.78rem;margin-left:0.35rem;" aria-label="Stroke thickness">
              <option value="3">Thin</option>
              <option value="5" selected>Medium</option>
              <option value="8">Bold</option>
            </select>
          </div>
          <div class="tool-group">
            <button type="button" class="btn btn-secondary btn-sm" id="ann-undo" disabled>${icon('undo')} Undo</button>
            <button type="button" class="btn btn-secondary btn-sm" id="ann-redo" disabled>${icon('redo')} Redo</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" id="ann-clear">Clear</button>
          </div>
        </div>

        <div id="ann-text-bar" class="input-with-btn" style="display:none;">
          <input type="text" id="ann-text-input" class="text-input" placeholder="Enter callout text (e.g., Active moisture stain, Missing blank)..." maxlength="60" />
          <button type="button" class="btn btn-primary btn-sm" id="ann-text-apply">Place Label</button>
          <button type="button" class="btn btn-ghost btn-sm" id="ann-text-cancel">Cancel</button>
        </div>

        <div class="annotator-stage">
          <canvas id="ann-canvas" class="annotator-canvas"></canvas>
        </div>
      </div>
      <div class="modal-footer">
        <span class="form-hint" id="ann-count-label" style="margin-right:auto;">0 annotations</span>
        <button type="button" class="btn btn-secondary" id="ann-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="ann-save">${icon('check')} Save Markup</button>
      </div>
    </div>
  `;

  modalRoot.appendChild(backdrop);

  const canvas = backdrop.querySelector('#ann-canvas');
  const ctx = canvas.getContext('2d');
  const undoBtn = backdrop.querySelector('#ann-undo');
  const redoBtn = backdrop.querySelector('#ann-redo');
  const clearBtn = backdrop.querySelector('#ann-clear');
  const countLabel = backdrop.querySelector('#ann-count-label');
  const textBar = backdrop.querySelector('#ann-text-bar');
  const textInput = backdrop.querySelector('#ann-text-input');

  function updateControls() {
    undoBtn.disabled = shapes.length === 0;
    redoBtn.disabled = redoStack.length === 0;
    countLabel.textContent = `${shapes.length} annotation${shapes.length === 1 ? '' : 's'}`;
  }

  function redraw() {
    if (!img) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const s of shapes) {
      drawAnnotationShape(ctx, s, canvas.width, canvas.height);
    }
    if (draftShape) {
      drawAnnotationShape(ctx, draftShape, canvas.width, canvas.height);
    }
    updateControls();
  }

  function getNormalizedPoint(evt) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height)),
    };
  }

  loadImage(photo.originalDataUrl).then((loaded) => {
    img = loaded;
    const maxW = 1100;
    const scale = loaded.naturalWidth > maxW ? maxW / loaded.naturalWidth : 1;
    canvas.width = Math.round(loaded.naturalWidth * scale);
    canvas.height = Math.round(loaded.naturalHeight * scale);
    redraw();
  });

  // Tool & style selection
  backdrop.querySelector('#ann-tools').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    tool = btn.dataset.tool;
    backdrop.querySelectorAll('[data-tool]').forEach((el) => el.classList.toggle('active', el === btn));
    if (tool !== 'text') {
      textBar.style.display = 'none';
      pendingTextPoint = null;
    }
  });

  backdrop.querySelector('#ann-colors').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-color]');
    if (!btn) return;
    color = btn.dataset.color;
    backdrop.querySelectorAll('[data-color]').forEach((el) => el.classList.toggle('active', el === btn));
  });

  backdrop.querySelector('#ann-width').addEventListener('change', (e) => {
    strokeWidth = Number(e.target.value) || 5;
  });

  // Pointer drawing events
  canvas.addEventListener('pointerdown', (e) => {
    if (!img) return;
    e.preventDefault();
    const pt = getNormalizedPoint(e);

    if (tool === 'text') {
      pendingTextPoint = pt;
      textBar.style.display = 'flex';
      textInput.value = '';
      textInput.focus();
      return;
    }

    canvas.setPointerCapture(e.pointerId);
    isDrawing = true;
    if (tool === 'pen') {
      draftShape = { type: 'pen', color, strokeWidth, points: [pt] };
    } else {
      draftShape = { type: tool, color, strokeWidth, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    }
    redraw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!isDrawing || !draftShape) return;
    e.preventDefault();
    const pt = getNormalizedPoint(e);
    if (draftShape.type === 'pen') {
      draftShape.points.push(pt);
    } else {
      draftShape.x2 = pt.x;
      draftShape.y2 = pt.y;
    }
    redraw();
  });

  function finishStroke() {
    if (!isDrawing || !draftShape) return;
    isDrawing = false;
    const isMeaningful =
      draftShape.type === 'pen'
        ? draftShape.points.length > 2
        : Math.hypot(draftShape.x2 - draftShape.x1, draftShape.y2 - draftShape.y1) > 0.012;
    if (isMeaningful) {
      shapes.push(draftShape);
      redoStack = [];
    }
    draftShape = null;
    redraw();
  }

  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);

  // Text label placement
  function applyTextLabel() {
    const val = textInput.value.trim();
    if (val && pendingTextPoint) {
      shapes.push({
        type: 'text',
        color,
        strokeWidth,
        x1: pendingTextPoint.x,
        y1: pendingTextPoint.y,
        text: val,
      });
      redoStack = [];
      redraw();
    }
    pendingTextPoint = null;
    textBar.style.display = 'none';
  }

  backdrop.querySelector('#ann-text-apply').addEventListener('click', applyTextLabel);
  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyTextLabel();
    }
  });
  backdrop.querySelector('#ann-text-cancel').addEventListener('click', () => {
    pendingTextPoint = null;
    textBar.style.display = 'none';
  });

  // Undo / Redo / Clear
  undoBtn.addEventListener('click', () => {
    if (shapes.length === 0) return;
    redoStack.push(shapes.pop());
    redraw();
  });

  redoBtn.addEventListener('click', () => {
    if (redoStack.length === 0) return;
    shapes.push(redoStack.pop());
    redraw();
  });

  clearBtn.addEventListener('click', () => {
    if (shapes.length === 0) return;
    redoStack = [...shapes].reverse();
    shapes = [];
    redraw();
  });

  function closeModal() {
    backdrop.remove();
  }

  backdrop.querySelector('#ann-close').addEventListener('click', closeModal);
  backdrop.querySelector('#ann-cancel').addEventListener('click', closeModal);

  backdrop.querySelector('#ann-save').addEventListener('click', async () => {
    const saveBtn = backdrop.querySelector('#ann-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    try {
      const annotatedDataUrl = await flattenAnnotationsToDataUrl(photo.originalDataUrl, shapes);
      await onSave({ annotations: shapes, annotatedDataUrl });
      closeModal();
    } catch (err) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `${icon('check')} Save Markup`;
      countLabel.textContent = err.message || 'Could not save annotations.';
    }
  });
}

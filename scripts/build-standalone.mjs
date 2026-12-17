import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const JS_ORDER = [
  'icons.js',
  'storage.js',
  'exif.js',
  'image.js',
  'annotator.js',
  'aiDraft.js',
  'pdfExport.js',
  'gmailSend.js',
  'sampleData.js',
  'app.js',
];

function stripModuleSyntax(code) {
  return code
    // Strip multi-line and single-line ES imports
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Strip `export ` prefix on declarations
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

function encodeSampleJpeg(relPath) {
  const fullPath = path.join(rootDir, relPath);
  const py = `
import base64, io, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.thumbnail((640, 480))
buf = io.BytesIO()
im.save(buf, format='JPEG', quality=72, optimize=True)
sys.stdout.write('data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode('ascii'))
`;
  return execFileSync('python3', ['-c', py, fullPath], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}

async function build(outPath) {
  const css = await fs.readFile(path.join(rootDir, 'styles/app.css'), 'utf8');
  const jsParts = [];
  for (const file of JS_ORDER) {
    const raw = await fs.readFile(path.join(rootDir, 'js', file), 'utf8');
    jsParts.push(`// ===== ${file} =====\n${stripModuleSyntax(raw)}`);
  }

  const samples = {
    ceiling: encodeSampleJpeg('assets/samples/ceiling-leak.jpg'),
    panel: encodeSampleJpeg('assets/samples/electrical-panel.jpg'),
    roof: encodeSampleJpeg('assets/samples/roof-flashing.jpg'),
  };

  // Escape closing script tags safely if any appear in JS strings
  const bundledJs = jsParts.join('\n\n').replace(/<\/script>/gi, '<\\/script>');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>SiteLedger — Property &amp; Facility Inspection Report App</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%2318332f'/%3E%3Cpath d='M20 22h24M20 32h16M20 42h12' stroke='%23f6f5f1' stroke-width='4' stroke-linecap='round'/%3E%3Ccircle cx='44' cy='42' r='9' fill='%23d97706'/%3E%3C/svg%3E" />
  <style>
${css}
  </style>
</head>
<body>
  <div id="app" class="app-shell"></div>
  <div id="toast-container" class="toast-container" aria-live="polite" aria-atomic="true"></div>
  <div id="modal-root"></div>
  <script>
window.__INLINE_SAMPLE_IMAGES__ = ${JSON.stringify(samples)};
(function () {
  'use strict';
${bundledJs}
})();
  </script>
</body>
</html>
`;

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, html, 'utf8');
  console.log(`Built standalone HTML (${(html.length / 1024).toFixed(1)} KB): ${outPath}`);
}

const target = process.argv[2] || path.join(rootDir, 'dist/siteledger-standalone.html');
await build(target);

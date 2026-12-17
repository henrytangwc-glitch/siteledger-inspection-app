/**
 * Realistic sample property & facility inspection loader using bundled site photographs.
 */

import { generateId } from './storage.js';
import { fetchUrlAsJpegDataUrl, flattenAnnotationsToDataUrl } from './image.js';

export async function buildSamplePropertyInspection() {
  const now = new Date().toISOString();

  const inline = typeof window !== 'undefined' ? window.__INLINE_SAMPLE_IMAGES__ : null;
  const [ceilingImg, panelImg, roofImg] = inline
    ? [
        { dataUrl: inline.ceiling },
        { dataUrl: inline.panel },
        { dataUrl: inline.roof },
      ]
    : await Promise.all([
        fetchUrlAsJpegDataUrl('./assets/samples/ceiling-leak.jpg'),
        fetchUrlAsJpegDataUrl('./assets/samples/electrical-panel.jpg'),
        fetchUrlAsJpegDataUrl('./assets/samples/roof-flashing.jpg'),
      ]);

  // Pre-annotate the ceiling leak photo so users can immediately inspect & edit vector markup
  const ceilingAnnotations = [
    { type: 'circle', color: '#dc2626', strokeWidth: 5, x1: 0.25, y1: 0.2, x2: 0.72, y2: 0.78 },
    { type: 'arrow', color: '#f59e0b', strokeWidth: 5, x1: 0.8, y1: 0.24, x2: 0.62, y2: 0.42 },
    { type: 'text', color: '#dc2626', strokeWidth: 5, x1: 0.56, y1: 0.19, text: 'Active stain & peeling paint' },
  ];
  const ceilingAnnotatedUrl = await flattenAnnotationsToDataUrl(ceilingImg.dataUrl, ceilingAnnotations);

  const panelAnnotations = [
    { type: 'rect', color: '#dc2626', strokeWidth: 5, x1: 0.54, y1: 0.6, x2: 0.63, y2: 0.68 },
    { type: 'arrow', color: '#dc2626', strokeWidth: 5, x1: 0.76, y1: 0.66, x2: 0.64, y2: 0.64 },
    { type: 'text', color: '#dc2626', strokeWidth: 5, x1: 0.66, y1: 0.75, text: 'Open breaker slot' },
  ];
  const panelAnnotatedUrl = await flattenAnnotationsToDataUrl(panelImg.dataUrl, panelAnnotations);

  return {
    id: generateId('rpt'),
    reportCode: 'INSP-20261214-408',
    title: 'Annual Property & Building Envelope Inspection',
    propertyName: 'Harborview Commercial & Residential Plaza',
    propertyAddress: '288 Harbour Road, Suite 100–800, Wan Chai, Hong Kong',
    propertyType: 'Mixed-Use Property',
    clientName: 'Harborview Asset Management Ltd.',
    inspectorName: 'Alex Chen, RICS',
    inspectorCompany: 'Meridian Building Diagnostics',
    inspectorLicense: 'BI-2024-88412',
    inspectionDate: '2026-12-14',
    weatherConditions: 'Overcast, 19°C, Light Breeze',
    executiveSummary:
      'A visual property and facility condition inspection was conducted across mechanical rooms, upper-floor common corridors, and the main TPO roof deck of Harborview Plaza. Three actionable deficiencies were documented: one (1) Critical electrical safety hazard in the Basement Utility Room requiring immediate remediation, and two (2) Major moisture/waterproofing defects affecting Unit 6B HVAC ceiling finishes and Roof Sector North pipe flashing. Prompt corrective maintenance is recommended to mitigate life-safety exposure and prevent progressive water intrusion.',
    findings: [
      {
        id: generateId('fnd'),
        orderIndex: 0,
        date: '2026-12-14',
        time: '09:18',
        area: 'Basement Level 1 — Main Electrical Room',
        gpsCoords: '22.28042° N, 114.17318° E',
        category: 'Electrical',
        severity: 'critical',
        rawComments: 'open breaker slot in panel cover, several circuits unlabeled on door directory',
        problemFound:
          'Main distribution panel dead-front cover exhibits an uncovered open breaker slot exposing energized internal bus components, creating an immediate shock and arc-flash hazard. Additionally, multiple branch circuit breakers lack legible or updated identification on the panel door directory.',
        recommendedAction:
          'Engage a licensed electrical contractor immediately to install a UL-listed filler blank in the open breaker position, verify dead-front cover integrity, and trace/re-label all panel circuits accurately.',
        photos: [
          {
            id: generateId('ph'),
            originalDataUrl: panelImg.dataUrl,
            annotatedDataUrl: panelAnnotatedUrl,
            annotations: panelAnnotations,
            caption: 'Open dead-front breaker slot and incomplete panel schedule in B1 Electrical Room',
            exifDate: '2026-12-14',
            exifTime: '09:18',
            gpsCoords: '22.28042° N, 114.17318° E',
            camera: 'Field Camera (EXIF)',
          },
        ],
      },
      {
        id: generateId('fnd'),
        orderIndex: 1,
        date: '2026-12-14',
        time: '10:05',
        area: 'Level 6 — Unit 6B Corridor Ceiling',
        gpsCoords: '22.28045° N, 114.17321° E',
        category: 'HVAC & Mechanical',
        severity: 'major',
        rawComments: 'yellow brown water stain and bubbling paint around hvac supply vent',
        problemFound:
          'Pronounced moisture staining, blistering, and peeling paint were observed across the gypsum drywall ceiling immediately adjacent to the HVAC supply air diffuser. Visual indicators point to condensation buildup on uninsulated duct boots or a backed-up fan-coil condensate pan above the plenum.',
        recommendedAction:
          'Inspect the overhead fan-coil unit, condensate drain pan, and supply duct insulation within 7 days to eliminate the moisture source. Once dry, remove affected drywall/paint, apply stain-blocking primer, and refinish.',
        photos: [
          {
            id: generateId('ph'),
            originalDataUrl: ceilingImg.dataUrl,
            annotatedDataUrl: ceilingAnnotatedUrl,
            annotations: ceilingAnnotations,
            caption: 'Water staining and delaminating paint perimeter around Level 6 supply diffuser',
            exifDate: '2026-12-14',
            exifTime: '10:05',
            gpsCoords: '22.28045° N, 114.17321° E',
            camera: 'Field Camera (EXIF)',
          },
        ],
      },
      {
        id: generateId('fnd'),
        orderIndex: 2,
        date: '2026-12-14',
        time: '11:12',
        area: 'Main Roof Deck — North Sector Exhaust Vent',
        gpsCoords: '22.28051° N, 114.17315° E',
        category: 'Roofing & Waterproofing',
        severity: 'major',
        rawComments: 'cracked and separating sealant around metal pipe flashing collar on flat roof',
        problemFound:
          'Elastomeric sealant along the storm collar and base seams of the galvanized steel vent pipe flashing is severely cracked, dried, and debonding from the metal surface. Compromised penetration waterproofing poses a high risk of wind-driven rainwater ingress into the roof assembly.',
        recommendedAction:
          'Strip failed caulking completely, clean and prime the galvanized collar, re-seal with UV-resistant polyurethane or silicone roofing sealant, and inspect the surrounding TPO membrane weld seams during next scheduled roofing maintenance.',
        photos: [
          {
            id: generateId('ph'),
            originalDataUrl: roofImg.dataUrl,
            annotatedDataUrl: roofImg.dataUrl,
            annotations: [],
            caption: 'Deteriorated collar sealant on North Sector roof vent flashing penetration',
            exifDate: '2026-12-14',
            exifTime: '11:12',
            gpsCoords: '22.28051° N, 114.17315° E',
            camera: 'Field Camera (EXIF)',
          },
        ],
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

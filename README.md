# SiteLedger — Property & Facility Inspection Report App

A mobile-friendly, offline-capable Progressive Web App (PWA) for **property, real estate, and facility management inspections**.

## Features
- **Camera Capture & EXIF Auto-Fill:** Extracts Date, Time, and GPS coordinates directly from photo EXIF metadata (with device GPS & manual override).
- **Interactive Photo Annotation Studio:** Draw arrows, circles, boxes, freehand notes, and text callouts directly on inspection photos.
- **Hybrid AI-Assisted Drafting:** Built-in offline smart enhancer (zero setup) + optional Gemini or OpenAI Vision API integration in Settings.
- **Print-Ready PDF Export:** Generates formatted PDF reports client-side with a summary findings table (`Date`, `Time`, `Location`, `Severity`, `Problem Found`, `Recommended Action`) and annotated photo gallery.
- **Send to Gmail & Save/Load Anywhere:** Local IndexedDB storage, portable `.siteledger.json` backups, compact `SLR1:` Save Codes, and optional 1-tap Gmail PDF & Google Drive Save/Load via personal Google Apps Script.

## Install on iPhone / Android
1. Open the hosted GitHub Pages URL in **Safari** (iPhone) or **Chrome** (Android).
2. Tap **Share → Add to Home Screen** (iPhone) or **Menu → Install app** (Android).

## Run Locally
```bash
npm run dev
npm test
```

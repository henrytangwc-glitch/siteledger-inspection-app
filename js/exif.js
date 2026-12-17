/**
 * Zero-dependency binary JPEG EXIF & GPS metadata parser.
 * Extracts DateTimeOriginal / DateTime, GPS Latitude/Longitude, Orientation, and Camera Make/Model.
 */

const TYPE_SIZES = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

function readAscii(view, offset, length) {
  let out = '';
  const max = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < max; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readTagValue(view, entryOffset, tiffStart, littleEndian) {
  const type = view.getUint16(entryOffset + 2, littleEndian);
  const count = view.getUint32(entryOffset + 4, littleEndian);
  const typeSize = TYPE_SIZES[type];
  if (!typeSize || count === 0) return null;

  const byteLength = typeSize * count;
  const valueOffset =
    byteLength <= 4
      ? entryOffset + 8
      : tiffStart + view.getUint32(entryOffset + 8, littleEndian);

  if (valueOffset < 0 || valueOffset + byteLength > view.byteLength) {
    return null;
  }

  if (type === 2) {
    return readAscii(view, valueOffset, count);
  }

  if (type === 3) {
    if (count === 1) return view.getUint16(valueOffset, littleEndian);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getUint16(valueOffset + i * 2, littleEndian));
    return arr;
  }

  if (type === 4) {
    if (count === 1) return view.getUint32(valueOffset, littleEndian);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getUint32(valueOffset + i * 4, littleEndian));
    return arr;
  }

  if (type === 5) {
    const readRational = (off) => {
      const num = view.getUint32(off, littleEndian);
      const den = view.getUint32(off + 4, littleEndian);
      return den === 0 ? 0 : num / den;
    };
    if (count === 1) return readRational(valueOffset);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(readRational(valueOffset + i * 8));
    return arr;
  }

  if (type === 10) {
    const readSRational = (off) => {
      const num = view.getInt32(off, littleEndian);
      const den = view.getInt32(off + 4, littleEndian);
      return den === 0 ? 0 : num / den;
    };
    if (count === 1) return readSRational(valueOffset);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(readSRational(valueOffset + i * 8));
    return arr;
  }

  return null;
}

function parseIFD(view, ifdOffset, tiffStart, littleEndian) {
  const tags = {};
  if (ifdOffset < 0 || ifdOffset + 2 > view.byteLength) return tags;
  const entryCount = view.getUint16(ifdOffset, littleEndian);
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifdOffset + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tagId = view.getUint16(entryOffset, littleEndian);
    tags[tagId] = readTagValue(view, entryOffset, tiffStart, littleEndian);
  }
  return tags;
}

/**
 * Parses EXIF DateTime string "YYYY:MM:DD HH:MM:SS" -> { date: "YYYY-MM-DD", time: "HH:MM" }
 */
export function parseExifDateTime(str) {
  if (!str || typeof str !== 'string') return null;
  const match = str.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const [, y, m, d, hh, mm] = match;
  if (y === '0000') return null;
  return {
    date: `${y}-${m}-${d}`,
    time: `${hh}:${mm}`,
  };
}

/**
 * Converts DMS rational array [deg, min, sec] and hemisphere ref to signed decimal degrees.
 */
export function dmsToDecimal(dms, ref) {
  if (!Array.isArray(dms) || dms.length < 3) return null;
  const [deg, min, sec] = dms;
  if (![deg, min, sec].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  let dec = deg + min / 60 + sec / 3600;
  if (ref === 'S' || ref === 'W') dec = -Math.abs(dec);
  return Number(dec.toFixed(6));
}

export function formatGpsCoords(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return '';
  }
  const latHem = lat >= 0 ? 'N' : 'S';
  const lngHem = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}° ${latHem}, ${Math.abs(lng).toFixed(5)}° ${lngHem}`;
}

/**
 * Extracts EXIF metadata from a JPEG ArrayBuffer.
 */
export function parseExifFromBuffer(buffer) {
  const result = {
    date: '',
    time: '',
    latitude: null,
    longitude: null,
    gpsFormatted: '',
    orientation: 1,
    camera: '',
    source: 'none',
  };

  if (!buffer || buffer.byteLength < 12) return result;
  const view = new DataView(buffer);

  // Check JPEG SOI marker 0xFFD8
  if (view.getUint16(0, false) !== 0xffd8) {
    return result;
  }

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI

    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) break;

    if (marker === 0xe1) {
      // APP1: Check "Exif\0\0"
      const header = readAscii(view, offset + 4, 6);
      if (header === 'Exif') {
        const tiffStart = offset + 10;
        if (tiffStart + 8 > view.byteLength) break;

        const endianMark = view.getUint16(tiffStart, false);
        const littleEndian = endianMark === 0x4949; // 'II'
        if (!littleEndian && endianMark !== 0x4d4d) break; // 'MM'
        if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) break;

        const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const ifd0 = parseIFD(view, tiffStart + firstIfdOffset, tiffStart, littleEndian);

        if (typeof ifd0[0x0112] === 'number') {
          result.orientation = ifd0[0x0112];
        }

        const make = typeof ifd0[0x010f] === 'string' ? ifd0[0x010f] : '';
        const model = typeof ifd0[0x0110] === 'string' ? ifd0[0x0110] : '';
        if (model) {
          result.camera = make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model;
        } else if (make) {
          result.camera = make;
        }

        let dtString = typeof ifd0[0x0132] === 'string' ? ifd0[0x0132] : '';

        // Parse Exif SubIFD
        if (typeof ifd0[0x8769] === 'number') {
          const exifIfd = parseIFD(view, tiffStart + ifd0[0x8769], tiffStart, littleEndian);
          if (typeof exifIfd[0x9003] === 'string') {
            dtString = exifIfd[0x9003]; // DateTimeOriginal preferred
          } else if (typeof exifIfd[0x9004] === 'string') {
            dtString = exifIfd[0x9004]; // DateTimeDigitized
          }
        }

        const parsedDt = parseExifDateTime(dtString);
        if (parsedDt) {
          result.date = parsedDt.date;
          result.time = parsedDt.time;
          result.source = 'exif';
        }

        // Parse GPS SubIFD
        if (typeof ifd0[0x8825] === 'number') {
          const gpsIfd = parseIFD(view, tiffStart + ifd0[0x8825], tiffStart, littleEndian);
          const lat = dmsToDecimal(gpsIfd[0x0002], gpsIfd[0x0001]);
          const lng = dmsToDecimal(gpsIfd[0x0004], gpsIfd[0x0003]);
          if (lat !== null && lng !== null) {
            result.latitude = lat;
            result.longitude = lng;
            result.gpsFormatted = formatGpsCoords(lat, lng);
            result.source = 'exif';
          }
        }

        break;
      }
    }

    offset += 2 + segmentLength;
  }

  return result;
}

/**
 * Extracts EXIF metadata from a browser File object, falling back to file.lastModified for date/time.
 */
export async function extractPhotoMetadata(file) {
  const buffer = await file.arrayBuffer();
  const meta = parseExifFromBuffer(buffer);

  if (!meta.date && file.lastModified) {
    const d = new Date(file.lastModified);
    if (!Number.isNaN(d.getTime())) {
      meta.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      meta.time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      if (meta.source === 'none') meta.source = 'file';
    }
  }

  return meta;
}

/**
 * Requests current GPS position from browser Geolocation API as manual fallback.
 */
export function getDeviceLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        resolve({
          latitude: lat,
          longitude: lng,
          gpsFormatted: formatGpsCoords(lat, lng),
        });
      },
      (err) => {
        reject(new Error(err.message || 'Unable to retrieve device location.'));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}

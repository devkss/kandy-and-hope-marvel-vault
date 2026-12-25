// Standardized Filename Builder & XML Manifest Exporter (V1.24)
// Pure ES module — zero top-level browser DOM dependencies.

const APPROVED_ACTIONS = new Set(['add-custom', 'fill-slot', 'replace-photo']);
const ALLOWED_ACTIONS = new Set([
  'add-custom',
  'fill-slot',
  'replace-photo',
  'skip-prefix',
  'skip-back-artifact',
  'skip-sha256',
  'skip-duplicate',
  'skip-unnumbered-base',
  'skip-user'
]);
const ALLOWED_DUPLICATE_STATUSES = new Set([
  'none',
  'exact-file-hash',
  'perceptual-dhash',
  'tier-a-exact',
  'tier-b-serial-collision',
  'tier-c-unnumbered-owned',
  'tier-d-fills-missing-slot',
  'tier-e-different-serial',
  'within-batch'
]);
const CONFIDENCE_ATTRS = ['overall', 'crop', 'set', 'subset', 'character', 'parallel', 'serial'];

/**
 * Map a vault set name to its standardized 5-character archive abbreviation.
 * @param {string} setName
 * @returns {'TCM26'|'TNM26'|'TCS26'|'UNK26'}
 */
export function getSetAbbreviation(setName) {
  const s = String(setName ?? '').trim().toLowerCase();
  if (!s) return 'UNK26';
  // Check Sapphire before Chrome because "2026 Topps Chrome Marvel Sapphire" contains "chrome".
  if (s.includes('sapphire') || s === 'tcs26') return 'TCS26';
  if (s.includes('neon') || s === 'tnm26') return 'TNM26';
  if (s.includes('chrome') || s === 'tcm26') return 'TCM26';
  return 'UNK26';
}

/**
 * Sanitize a Marvel character name for standardized export filenames (§10.2).
 * @param {string|null|undefined} character
 * @returns {string}
 */
export function sanitizeCharacterForFilename(character) {
  let s = String(character ?? '').trim();
  if (!s || /^(not\s*known|unknown|unidentified|n\/?a|-)$/i.test(s)) {
    return 'NotKnown';
  }
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-');
  // Dual characters joined by & or spaced / become hyphen-joined (Thor & Nova -> Thor-Nova).
  s = s.replace(/\s*&\s*/g, '-');
  s = s.replace(/\s+\/\s+/g, '-');
  // Strip slashes/double-slashes inside names (SP//dr), dots (U.S. Agent), and apostrophes (Hallows' Eve).
  s = s.replace(/[/.']/g, '');
  s = s.replace(/[^A-Za-z0-9\- ]+/g, '');
  s = s.replace(/\s*-\s*/g, '-').replace(/-{2,}/g, '-');
  s = s.replace(/\s+/g, '').replace(/^-+|-+$/g, '');
  return s || 'NotKnown';
}

/**
 * Format a serial string for filenames & <SerialSafe>, returning '' when unnumbered.
 * @param {string|null|undefined} serial
 * @returns {string}
 */
export function formatSafeSerial(serial) {
  const s = String(serial ?? '').trim();
  if (!s || /^(unnumbered|none|n\/?a|-)$/i.test(s)) {
    return '';
  }
  let cleaned = s.replace(/^#+/, '').trim();
  cleaned = cleaned.replace(/\s*\/\s*/g, '_');
  cleaned = cleaned.replace(/[^A-Za-z0-9_-]+/g, '');
  return cleaned;
}

function sanitizeCardIdForFilename(cardId) {
  const s = String(cardId ?? '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '');
  return s || 'UNK';
}

function slugifyParallel(parallel) {
  return String(parallel ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
}

/**
 * Build `<SetAbbreviation>_<ID>_<CharacterName>[_<CardNumber>].<ext>` with collision tie-breaking.
 * @param {object} record
 * @param {Set<string>|null} [usedFilenamesSet]
 * @param {string} [ext]
 * @returns {string}
 */
export function buildStandardExportFilename(record, usedFilenamesSet = null, ext = 'webp') {
  const rec = record || {};
  const setAbbr = getSetAbbreviation(rec.setName ?? rec.set ?? rec.setAbbreviation);
  const safeId = sanitizeCardIdForFilename(rec.cardNum || rec.cardId);
  const safeChar = sanitizeCharacterForFilename(rec.characterName || rec.character);
  const safeSerial = formatSafeSerial(rec.serial);
  const cleanExt = String(ext || 'webp')
    .replace(/^\.+/, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase() || 'webp';

  const stem = `${setAbbr}_${safeId}_${safeChar}${safeSerial ? `_${safeSerial}` : ''}`;
  const reserve = (name) => {
    if (usedFilenamesSet) usedFilenamesSet.add(name.toLowerCase());
    return name;
  };

  const baseCandidate = `${stem}.${cleanExt}`;
  if (!usedFilenamesSet || !usedFilenamesSet.has(baseCandidate.toLowerCase())) {
    return reserve(baseCandidate);
  }

  const pSlug = slugifyParallel(rec.parallel ?? rec.parallelGuess ?? '');
  if (pSlug && !stem.toLowerCase().endsWith(`_${pSlug}`)) {
    const parallelCandidate = `${stem}_${pSlug}.${cleanExt}`;
    if (!usedFilenamesSet.has(parallelCandidate.toLowerCase())) {
      return reserve(parallelCandidate);
    }
  }

  for (let idx = 2; ; idx++) {
    const numberedCandidate = `${stem}_${idx}.${cleanExt}`;
    if (!usedFilenamesSet.has(numberedCandidate.toLowerCase())) {
      return reserve(numberedCandidate);
    }
  }
}

/**
 * Strictly escape XML 1.0 text and attribute values for `&`, `<`, `>`, `"`, `'`.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value ?? '')
    // Strip characters disallowed in XML 1.0 documents so output stays strictly well-formed.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlTag(indent, name, value) {
  return `${indent}<${name}>${escapeXml(value)}</${name}>`;
}

function formatConfidenceTag(indent, confidence, isCommitted) {
  const conf = isCommitted && confidence && typeof confidence === 'object' ? confidence : {};
  const attrs = CONFIDENCE_ATTRS.map((key) => {
    const raw = conf[key];
    const formatted = typeof raw === 'number' && Number.isFinite(raw) ? raw.toFixed(2) : '';
    return `${key}="${escapeXml(formatted)}"`;
  });
  return `${indent}<Confidence ${attrs.join(' ')} />`;
}

/**
 * Build the complete `<VaultCardImport version="1.0">` XML manifest (§10.2).
 * @param {Array<object>} records
 * @param {{ sourceFolder?: string, generatedAt?: string }} [options]
 * @returns {string}
 */
export function buildImportXmlManifest(records, { sourceFolder = '', generatedAt = new Date().toISOString() } = {}) {
  const list = Array.isArray(records) ? records : [];
  const usedFilenames = new Set();

  let committedCount = 0;
  const cardBlocks = [];

  for (const rec of list) {
    const r = rec || {};
    const action = String(r.action ?? r.defaultAction ?? 'skip-user');
    if (!ALLOWED_ACTIONS.has(action)) {
      throw new RangeError(`Unsupported XML manifest Action: ${action}`);
    }

    const duplicateStatus = String(r.duplicateStatus ?? 'none');
    if (!ALLOWED_DUPLICATE_STATUSES.has(duplicateStatus)) {
      throw new RangeError(`Unsupported XML manifest DuplicateStatus: ${duplicateStatus}`);
    }

    const isCommitted = APPROVED_ACTIONS.has(action);
    if (isCommitted) committedCount++;

    const setName = r.setName ?? r.set ?? '';
    const setAbbr = r.setAbbreviation ?? (setName ? getSetAbbreviation(setName) : '');
    const serial = r.serial ?? '';
    const serialSafe = r.serialSafe ?? formatSafeSerial(serial);

    let exportFilename = '';
    if (isCommitted) {
      const presetName = r.exportFilename ? String(r.exportFilename).replace(/^.*[/\\]/, '').trim() : '';
      if (presetName && !usedFilenames.has(presetName.toLowerCase())) {
        exportFilename = presetName;
        usedFilenames.add(exportFilename.toLowerCase());
      } else {
        exportFilename = buildStandardExportFilename(r, usedFilenames);
      }
    }

    const lines = [
      '  <Card>',
      xmlTag('    ', 'Action', action),
      xmlTag('    ', 'VaultId', isCommitted ? (r.vaultId ?? '') : ''),
      xmlTag('    ', 'MatchedVaultId', r.matchedVaultId ?? r.matchedCard?.id ?? ''),
      xmlTag('    ', 'Owner', r.owner ?? ''),
      xmlTag('    ', 'DisplayId', r.displayId != null && r.displayId !== '' ? String(r.displayId) : ''),
      xmlTag('    ', 'DisplayTitle', r.displayTitle ?? ''),
      xmlTag('    ', 'VaultFolder', r.vaultFolder ?? r.folder ?? ''),
      xmlTag('    ', 'SetAbbreviation', setAbbr),
      xmlTag('    ', 'SetName', setName),
      xmlTag('    ', 'CardId', r.cardNum || r.cardId || ''),
      xmlTag('    ', 'CharacterName', r.characterName || r.character || ''),
      xmlTag('    ', 'Artist', r.artist ?? ''),
      xmlTag('    ', 'Subset', r.subset ?? r.subsetName ?? ''),
      xmlTag('    ', 'Parallel', r.parallel ?? ''),
      xmlTag('    ', 'Serial', serial),
      xmlTag('    ', 'SerialSafe', serialSafe),
      xmlTag('    ', 'PrintRun', r.printRun != null && r.printRun !== '' ? String(r.printRun) : ''),
      xmlTag('    ', 'Orientation', r.orientation ?? ''),
      xmlTag('    ', 'Format', r.format ?? ''),
      xmlTag('    ', 'PullOdds', r.pullOdds ?? r.odds ?? ''),
      xmlTag('    ', 'ExportFilename', exportFilename),
      xmlTag('    ', 'VaultImagePath', isCommitted ? (r.vaultImagePath ?? '') : ''),
      xmlTag('    ', 'VaultThumbPath', isCommitted ? (r.vaultThumbPath ?? '') : ''),
      xmlTag('    ', 'SourceFilename', r.sourceFilename ?? ''),
      xmlTag('    ', 'SourceSha256', r.sourceSha256 ?? ''),
      xmlTag('    ', 'CropDHash', isCommitted ? (r.cropDHash ?? '') : ''),
      formatConfidenceTag('    ', r.confidence, isCommitted),
      xmlTag('    ', 'DuplicateStatus', duplicateStatus),
      xmlTag('    ', 'SkipReason', isCommitted ? '' : (r.skipReason ?? r.reason ?? '')),
      '  </Card>'
    ];
    cardBlocks.push(lines.join('\n'));
  }

  const totalProcessed = list.length;
  const skippedCount = totalProcessed - committedCount;
  const rootOpen = `<VaultCardImport version="1.0" generatedAt="${escapeXml(generatedAt)}" sourceFolder="${escapeXml(sourceFolder)}" totalProcessed="${totalProcessed}" committed="${committedCount}" skipped="${skippedCount}">`;

  const parts = ['<?xml version="1.0" encoding="UTF-8"?>', rootOpen];
  if (cardBlocks.length > 0) {
    parts.push(...cardBlocks);
  }
  parts.push('</VaultCardImport>');
  return `${parts.join('\n')}\n`;
}

/**
 * Format a UTC timestamped XML manifest filename: `vault-import-YYYYMMDD-HHMMSS.xml`.
 * @param {Date|number|string} [date]
 * @returns {string}
 */
export function formatManifestFilename(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new RangeError('Invalid date supplied to formatManifestFilename');
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
  const hms = `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
  return `vault-import-${ymd}-${hms}.xml`;
}

/**
 * Trigger a browser Blob download for the XML manifest.
 * @param {string} xmlString
 * @param {string} filename
 */
export function downloadXmlManifest(xmlString, filename) {
  const doc = globalThis.document;
  const BlobCtor = globalThis.Blob;
  const UrlApi = globalThis.URL;
  if (!doc || typeof BlobCtor !== 'function' || typeof UrlApi?.createObjectURL !== 'function') {
    throw new Error('downloadXmlManifest requires a browser DOM environment');
  }
  const safeName = String(filename || formatManifestFilename()).replace(/^.*[/\\]/, '');
  const blob = new BlobCtor([String(xmlString ?? '')], { type: 'application/xml;charset=utf-8' });
  const objectUrl = UrlApi.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = objectUrl;
  link.download = safeName;
  link.style.display = 'none';
  doc.body?.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    globalThis.setTimeout?.(() => UrlApi.revokeObjectURL(objectUrl), 1000);
  }
}

async function writeFileToDir(dirHandle, filename, data) {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (err) {
    if (typeof writable.abort === 'function') {
      try {
        await writable.abort();
      } catch (_) {}
    }
    throw err;
  }
}

/**
 * Write renamed `.webp` outputs strictly for approved/committed records with `fullBlob`, plus XML manifest.
 * Never writes `.webp` files for skipped records.
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {Array<object>} approvedRecords
 * @param {string} xmlString
 * @param {string} xmlFilename
 * @returns {Promise<{ writtenFiles: number, xmlWritten: boolean }>}
 */
export async function writeApprovedOutputsToFolder(dirHandle, approvedRecords, xmlString, xmlFilename) {
  if (!dirHandle || typeof dirHandle.getFileHandle !== 'function') {
    return { writtenFiles: 0, xmlWritten: false };
  }

  const usedFilenames = new Set();
  const list = Array.isArray(approvedRecords) ? approvedRecords : [];
  let writtenFiles = 0;

  for (const rec of list) {
    if (!rec || !APPROVED_ACTIONS.has(rec.action) || rec.fullBlob == null) {
      continue;
    }

    let targetName = '';
    const presetName = rec.exportFilename ? String(rec.exportFilename).replace(/^.*[/\\]/, '').trim() : '';
    if (presetName && !usedFilenames.has(presetName.toLowerCase())) {
      targetName = presetName;
      usedFilenames.add(targetName.toLowerCase());
    } else {
      targetName = buildStandardExportFilename(rec, usedFilenames);
    }

    await writeFileToDir(dirHandle, targetName, rec.fullBlob);
    writtenFiles++;
  }

  let xmlWritten = false;
  const safeXmlName = String(xmlFilename ?? '').replace(/^.*[/\\]/, '').trim();
  if (typeof xmlString === 'string' && xmlString.length > 0 && safeXmlName) {
    await writeFileToDir(dirHandle, safeXmlName, xmlString);
    xmlWritten = true;
  }

  return { writtenFiles, xmlWritten };
}

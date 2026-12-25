// 4-Layer Cross-Directory Deduplication Engine (V1.24)
// Pure ES module — zero window.* globals and zero GBP/valuation fields.

import { parseSerialText } from './catalog-matcher.js';

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif', '.bmp'
]);

const PROCESSED_PREFIX_RE = /^(?:TCM26|TNM26|TCS26)[_\-\s]/i;
const BACK_ARTIFACT_RE = /(^|_)back(\.|_)|_background\./i;
const HEX_64_RE = /^[0-9a-f]{16}$/i;

const GENERIC_FINISH_TOKENS = new Set(['refractor', 'foil', 'card', 'insert']);
const NON_STRIPPABLE_SUBSETS = new Set([
  'base',
  'base parallel',
  'base variation',
  'neon parallel',
  'sapphire parallel',
  'base chrome neon etch'
]);

const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

function toSet(input) {
  if (input instanceof Set) return input;
  if (!input) return new Set();
  return new Set(input);
}

function isTopLevelPathString(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.endsWith('/')) return false;
  const parts = normalized.split('/');
  if (parts.length !== 1 && parts.length !== 2) return false;
  return parts.every(seg => seg.length > 0 && seg !== '.' && seg !== '..');
}

export function isTopLevelFileEntry(fileOrPath) {
  if (typeof fileOrPath === 'string') {
    return isTopLevelPathString(fileOrPath);
  }
  if (!fileOrPath || typeof fileOrPath !== 'object') return false;
  if (fileOrPath.kind !== undefined && fileOrPath.kind !== 'file') return false;
  if (typeof fileOrPath.webkitRelativePath === 'string' && fileOrPath.webkitRelativePath.length > 0) {
    return isTopLevelPathString(fileOrPath.webkitRelativePath);
  }
  if (fileOrPath.kind === 'file') return true;
  if (typeof fileOrPath.name === 'string' && fileOrPath.name.length > 0) {
    return isTopLevelPathString(fileOrPath.name);
  }
  return false;
}

export function checkLayer0Skip(filename) {
  const baseName = String(filename ?? '').trim().replace(/^.*[/\\]/, '');
  if (!baseName) {
    return { skip: true, action: 'skip-user', reason: 'Skipped: Non-image file' };
  }
  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? baseName.slice(dotIdx).toLowerCase() : '';
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return { skip: true, action: 'skip-user', reason: 'Skipped: Non-image file' };
  }
  if (PROCESSED_PREFIX_RE.test(baseName)) {
    return { skip: true, action: 'skip-prefix', reason: 'Skipped: Already processed (prefix)' };
  }
  if (BACK_ARTIFACT_RE.test(baseName)) {
    return { skip: true, action: 'skip-back-artifact', reason: 'Skipped: Back / Background file' };
  }
  return { skip: false };
}

export async function computeSha256Hex(arrayBufferOrUint8Array) {
  let bytes;
  if (arrayBufferOrUint8Array instanceof ArrayBuffer) {
    bytes = new Uint8Array(arrayBufferOrUint8Array);
  } else if (ArrayBuffer.isView(arrayBufferOrUint8Array)) {
    bytes = new Uint8Array(
      arrayBufferOrUint8Array.buffer,
      arrayBufferOrUint8Array.byteOffset,
      arrayBufferOrUint8Array.byteLength
    );
  } else {
    throw new TypeError('computeSha256Hex expects an ArrayBuffer or Uint8Array view');
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto subtle.digest is unavailable in this environment');
  }
  const digest = await subtle.digest('SHA-256', bytes);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i++) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function hammingDistanceHex64(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return Infinity;
  if (!HEX_64_RE.test(a) || !HEX_64_RE.test(b)) return Infinity;
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    dist += NIBBLE_POPCOUNT[x];
  }
  return dist;
}

function normalizeSetKey(setName) {
  return String(setName ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeCardNumKey(cardNum) {
  const s = String(cardNum ?? '').trim().replace(/^#/, '').replace(/\s+/g, '').toLowerCase();
  if (!s) return '';
  return s.replace(/^0+(?=\d+$)/, '').replace(/-0+(?=\d+$)/, '-');
}

function normalizeParallelBase(raw) {
  let s = String(raw ?? '').toLowerCase().trim();
  if (!s) return '';
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-');
  s = s
    .replace(/\bray\s+wave\b/g, 'raywave')
    .replace(/\bxfractor\b/g, 'x fractor')
    .replace(/\bage\s+of\s+apocalypse\b/g, 'aoa')
    .replace(/\bautographs\b/g, 'autograph')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function stripGenericFinish(norm) {
  if (!norm) return '';
  const withoutDieCut = norm.replace(/\bdie\s+cut\b/g, ' ').replace(/\s+/g, ' ').trim();
  const base = withoutDieCut || norm;
  const tokens = base.split(' ').filter(Boolean);
  const filtered = tokens.filter(t => !GENERIC_FINISH_TOKENS.has(t));
  return filtered.length > 0 ? filtered.join(' ') : base;
}

function getParallelKeys(parallel, subset, displayId = null) {
  const base = normalizeParallelBase(parallel);
  const parallelKey = stripGenericFinish(base);
  const subsetKey = normalizeParallelBase(subset);
  const canStripSubset = Boolean(subsetKey && !NON_STRIPPABLE_SUBSETS.has(subsetKey));
  const isArtistAutoContext = displayId === 125 || subsetKey.includes('artist autograph');

  let parallelSubsetKey = parallelKey;
  if (canStripSubset && base.startsWith(`${subsetKey} `)) {
    const rest = base.slice(subsetKey.length).trim();
    if (rest) parallelSubsetKey = stripGenericFinish(rest);
  } else if (isArtistAutoContext && base.startsWith('artist autograph ')) {
    const rest = base.slice('artist autograph'.length).trim();
    if (rest) parallelSubsetKey = stripGenericFinish(rest);
  }

  const isBaseInsert = canStripSubset && (
    parallelKey === subsetKey ||
    parallelSubsetKey === 'base' ||
    (isArtistAutoContext && parallelKey === 'artist autograph')
  );

  return { parallelKey, parallelSubsetKey, subsetKey, isBaseInsert };
}

function areParallelsEquivalent(a, b) {
  if (!a.parallelKey || !b.parallelKey) return false;
  if (a.parallelKey === b.parallelKey) return true;
  if (
    a.parallelSubsetKey &&
    b.parallelSubsetKey &&
    a.parallelSubsetKey !== 'base' &&
    a.parallelSubsetKey === b.parallelSubsetKey
  ) {
    return true;
  }
  if (a.isBaseInsert && b.isBaseInsert && a.subsetKey && b.subsetKey && a.subsetKey === b.subsetKey) {
    return true;
  }
  return false;
}

function isNonNumericCardNum(cardNumKey) {
  return Boolean(cardNumKey) && !/^\d+$/.test(cardNumKey);
}

function normalizeSerialInfo(serial, fallbackPrintRun = null) {
  const parsed = parseSerialText(serial);
  if (parsed.numerator !== null && parsed.printRun !== null) {
    return {
      isNumbered: true,
      isMissingRunPlaceholder: false,
      serialKey: `${parsed.numerator}/${parsed.printRun}`,
      displaySerial: parsed.serial,
      printRun: parsed.printRun
    };
  }
  if (parsed.printRun !== null) {
    return {
      isNumbered: false,
      isMissingRunPlaceholder: true,
      serialKey: `/${parsed.printRun}`,
      displaySerial: parsed.serial,
      printRun: parsed.printRun
    };
  }
  return {
    isNumbered: false,
    isMissingRunPlaceholder: false,
    serialKey: parsed.serial === 'Unnumbered' ? 'unnumbered' : parsed.serial.toLowerCase(),
    displaySerial: parsed.serial,
    printRun: typeof fallbackPrintRun === 'number' && Number.isFinite(fallbackPrintRun) ? fallbackPrintRun : null
  };
}

function isInsertDisplay(displayId) {
  return (displayId >= 101 && displayId <= 129) ||
    (displayId >= 201 && displayId <= 218) ||
    (displayId >= 301 && displayId <= 306);
}

function normalizeCardRecord(card, statusOverrides = null) {
  const ov = statusOverrides && card?.id && Object.prototype.hasOwnProperty.call(statusOverrides, card.id)
    ? statusOverrides[card.id]
    : null;
  const isMissing = ov && typeof ov.missing === 'boolean' ? ov.missing : Boolean(card?.missing);
  const rawSerial = (ov && typeof ov.serial === 'string' && ov.serial.trim() !== '')
    ? ov.serial.trim()
    : (isMissing ? (card?.printRun ? `/${card.printRun}` : 'Unnumbered') : card?.serial);

  const setKey = normalizeSetKey(card?.set ?? card?.setName);
  const displayRaw = card?.display ?? card?.displayId;
  const displayId = displayRaw !== null && displayRaw !== undefined && displayRaw !== '' && Number.isFinite(Number(displayRaw))
    ? Number(displayRaw)
    : null;
  const cardNumKey = normalizeCardNumKey(card?.cardNum);
  const serialInfo = normalizeSerialInfo(rawSerial, card?.printRun);
  const { parallelKey, parallelSubsetKey, subsetKey, isBaseInsert } = getParallelKeys(
    card?.parallel,
    card?.subset,
    displayId
  );

  return {
    card,
    cardId: card?.id ?? null,
    isMissing,
    effectiveSerial: serialInfo.displaySerial,
    setKey,
    displayId,
    cardNumKey,
    serialInfo,
    printRun: serialInfo.printRun,
    parallelKey,
    parallelSubsetKey,
    subsetKey,
    isBaseInsert
  };
}

function pushToMapList(map, key, value) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(value);
}

export function buildVaultDedupeIndex({
  cards = [],
  statusOverrides = {},
  deletedIds = [],
  manifest = null
} = {}) {
  const deletedIdsSet = toSet(deletedIds);
  const ownedById = new Map();
  const ownedBySetCardSerial = new Map();
  const ownedBySetDisplayCard = new Map();
  const missingBySetDisplayCard = new Map();

  for (const card of cards || []) {
    if (!card || !card.id || deletedIdsSet.has(card.id)) continue;
    const rec = normalizeCardRecord(card, statusOverrides);
    if (!rec.setKey || !rec.cardNumKey) continue;

    if (rec.isMissing) {
      if (rec.displayId !== null) {
        pushToMapList(missingBySetDisplayCard, `${rec.setKey}|${rec.displayId}|${rec.cardNumKey}`, rec);
      }
      continue;
    }

    ownedById.set(rec.cardId, rec);
    if (rec.serialInfo.isNumbered) {
      pushToMapList(
        ownedBySetCardSerial,
        `${rec.setKey}|${rec.cardNumKey}|${rec.serialInfo.serialKey}`,
        rec
      );
    }
    if (rec.displayId !== null) {
      pushToMapList(ownedBySetDisplayCard, `${rec.setKey}|${rec.displayId}|${rec.cardNumKey}`, rec);
    }
  }

  // Only index manifest hashes whose cardId is currently an owned, non-deleted card.
  const sourceHashes = new Map();
  const rawSourceHashes = manifest?.sourceHashes;
  if (rawSourceHashes && typeof rawSourceHashes === 'object') {
    for (const [sha, entry] of Object.entries(rawSourceHashes)) {
      const cardId = typeof entry === 'string' ? entry : entry?.cardId;
      if (!cardId || deletedIdsSet.has(cardId)) continue;
      const ownerRec = ownedById.get(cardId);
      if (!ownerRec) continue;
      sourceHashes.set(sha.toLowerCase(), {
        cardId,
        importedAt: typeof entry === 'object' && entry !== null ? (entry.importedAt ?? null) : null,
        card: ownerRec.card
      });
    }
  }

  const cropDHashes = new Map();
  const rawCropDHashes = manifest?.cropDHashes;
  if (rawCropDHashes && typeof rawCropDHashes === 'object') {
    for (const [cardId, dHash] of Object.entries(rawCropDHashes)) {
      if (!cardId || deletedIdsSet.has(cardId)) continue;
      if (typeof dHash !== 'string' || !HEX_64_RE.test(dHash)) continue;
      const ownerRec = ownedById.get(cardId);
      if (!ownerRec) continue;
      cropDHashes.set(cardId, {
        cardId,
        dHash: dHash.toLowerCase(),
        card: ownerRec.card
      });
    }
  }

  return {
    deletedIds: deletedIdsSet,
    ownedById,
    ownedBySetCardSerial,
    ownedBySetDisplayCard,
    missingBySetDisplayCard,
    sourceHashes,
    cropDHashes
  };
}

function formatShaReason(cardId, card, effectiveSerial) {
  if (!card) return `Exact file already imported for ${cardId}`;
  const parts = [card.character, card.cardNum, effectiveSerial || card.serial]
    .filter(p => typeof p === 'string' && p.trim() !== '');
  return parts.length > 0
    ? `Exact file already imported for ${cardId} (${parts.join(' ')})`
    : `Exact file already imported for ${cardId}`;
}

export function checkLayer1Sha256(sha256, index, batchShaMap = new Map()) {
  const hash = typeof sha256 === 'string' ? sha256.trim().toLowerCase() : '';
  if (!hash) {
    return { matched: false, duplicateStatus: 'none' };
  }

  const vaultHit = index?.sourceHashes?.get(hash);
  if (vaultHit) {
    const ownerRec = index?.ownedById?.get(vaultHit.cardId) || null;
    const card = vaultHit.card || ownerRec?.card || null;
    return {
      matched: true,
      duplicateStatus: 'exact-file-hash',
      action: 'skip-sha256',
      matchedCardId: vaultHit.cardId,
      matchedCard: card,
      reason: formatShaReason(vaultHit.cardId, card, ownerRec?.effectiveSerial)
    };
  }

  if (batchShaMap instanceof Map && batchShaMap.has(hash)) {
    const batchEntry = batchShaMap.get(hash);
    const matchedCardId = typeof batchEntry === 'string' ? batchEntry : (batchEntry?.cardId ?? null);
    const matchedCard = typeof batchEntry === 'object' && batchEntry !== null
      ? (batchEntry.matchedCard ?? batchEntry.card ?? null)
      : null;
    return {
      matched: true,
      duplicateStatus: 'within-batch',
      action: 'skip-duplicate',
      matchedCardId,
      matchedCard,
      reason: 'Duplicate file within current batch (exact SHA-256 match)'
    };
  }

  return { matched: false, duplicateStatus: 'none' };
}

export function checkLayer2DHash(dHash, index, batchDHashes = [], maxHamming = 6) {
  const hash = typeof dHash === 'string' ? dHash.trim().toLowerCase() : '';
  if (!HEX_64_RE.test(hash)) {
    return { matched: false, distance: Infinity, duplicateStatus: 'none' };
  }

  let minDistance = Infinity;
  let bestVault = null;

  if (index?.cropDHashes instanceof Map) {
    for (const entry of index.cropDHashes.values()) {
      const dist = hammingDistanceHex64(hash, entry.dHash);
      if (dist < minDistance) minDistance = dist;
      if (dist <= maxHamming && (!bestVault || dist < bestVault.distance)) {
        bestVault = { distance: dist, cardId: entry.cardId, card: entry.card || null };
      }
    }
  }

  let bestBatch = null;
  for (const item of batchDHashes || []) {
    const candHash = typeof item === 'string' ? item : item?.dHash;
    const dist = hammingDistanceHex64(hash, candHash);
    if (dist < minDistance) minDistance = dist;
    if (dist <= maxHamming && (!bestBatch || dist < bestBatch.distance)) {
      bestBatch = {
        distance: dist,
        cardId: typeof item === 'object' && item !== null ? (item.cardId ?? null) : null,
        card: typeof item === 'object' && item !== null ? (item.matchedCard ?? item.card ?? null) : null
      };
    }
  }

  if (bestVault) {
    return {
      matched: true,
      distance: bestVault.distance,
      duplicateStatus: 'perceptual-dhash',
      matchedCardId: bestVault.cardId,
      matchedCard: bestVault.card,
      reason: `Possible Visual Duplicate (Same Photo Re-Saved, distance ${bestVault.distance})`
    };
  }

  if (bestBatch) {
    return {
      matched: true,
      distance: bestBatch.distance,
      duplicateStatus: 'within-batch',
      matchedCardId: bestBatch.cardId,
      matchedCard: bestBatch.card,
      reason: `Possible Visual Duplicate within current batch (distance ${bestBatch.distance})`
    };
  }

  return { matched: false, distance: minDistance, duplicateStatus: 'none' };
}

function findWithinBatchCanonicalMatch(incoming, batchRecords) {
  for (const raw of batchRecords || []) {
    const cand = normalizeCardRecord(raw);
    if (!cand.setKey || !cand.cardNumKey) continue;
    if (cand.setKey !== incoming.setKey || cand.cardNumKey !== incoming.cardNumKey) continue;

    // Tier A / Tier B within-batch (numbered across any display in same set)
    if (
      incoming.serialInfo.isNumbered &&
      cand.serialInfo.isNumbered &&
      cand.serialInfo.serialKey === incoming.serialInfo.serialKey
    ) {
      return cand;
    }

    // Tier C within-batch (unnumbered same display & equivalent parallel)
    if (
      incoming.serialInfo.serialKey === 'unnumbered' &&
      cand.serialInfo.serialKey === 'unnumbered' &&
      incoming.displayId !== null &&
      cand.displayId === incoming.displayId &&
      areParallelsEquivalent(incoming, cand)
    ) {
      return cand;
    }
  }
  return null;
}

function findCompatibleMissingSlot(incoming, slots) {
  // Pass 1: exact / alias parallel match with compatible printRun
  for (const slot of slots) {
    if (slot.serialInfo.isMissingRunPlaceholder && incoming.serialInfo.serialKey === 'unnumbered') {
      continue;
    }
    if (slot.printRun !== null && incoming.printRun !== null && slot.printRun !== incoming.printRun) {
      continue;
    }
    if (areParallelsEquivalent(incoming, slot)) {
      return slot;
    }
  }

  // Pass 2: unnumbered base/insert slot match for insert displays (D101–D129, D201–D218, D301–D306)
  if (isInsertDisplay(incoming.displayId) && incoming.serialInfo.serialKey === 'unnumbered') {
    for (const slot of slots) {
      if (slot.serialInfo.serialKey !== 'unnumbered' || slot.printRun !== null) continue;
      if (
        !incoming.parallelKey ||
        incoming.parallelKey === 'base' ||
        incoming.parallelKey === 'insert' ||
        incoming.parallelKey === slot.subsetKey ||
        incoming.parallelSubsetKey === slot.subsetKey
      ) {
        return slot;
      }
    }
  }

  return null;
}

export function checkLayer3And4Canonical(resolvedCard, index, batchRecords = []) {
  const incoming = normalizeCardRecord(resolvedCard);
  if (!incoming.setKey || !incoming.cardNumKey) {
    return {
      tier: 'none',
      duplicateStatus: 'none',
      defaultAction: 'add-custom',
      needsReview: false,
      matchedCard: null,
      infoPill: null,
      reason: 'No canonical duplicate match'
    };
  }

  // Tier A & Tier B: numbered owned cards across ANY display in the same normalizedSet
  if (incoming.serialInfo.isNumbered) {
    const serialMatches = index?.ownedBySetCardSerial?.get(
      `${incoming.setKey}|${incoming.cardNumKey}|${incoming.serialInfo.serialKey}`
    ) || [];

    const exactHit = serialMatches.find(cand => areParallelsEquivalent(incoming, cand));
    if (exactHit) {
      return {
        tier: 'A',
        duplicateStatus: 'tier-a-exact',
        defaultAction: 'skip-duplicate',
        needsReview: false,
        matchedCard: exactHit.card,
        infoPill: null,
        reason: `Already owned in D${exactHit.displayId}: ${exactHit.card.character || ''} ${exactHit.card.cardNum || ''} ${exactHit.effectiveSerial}`.replace(/\s+/g, ' ').trim()
      };
    }

    if (serialMatches.length > 0) {
      const collision = serialMatches[0];
      return {
        tier: 'B',
        duplicateStatus: 'tier-b-serial-collision',
        defaultAction: 'skip-duplicate',
        needsReview: true,
        matchedCard: collision.card,
        infoPill: null,
        reason: `Same serial (${collision.effectiveSerial}) owned in D${collision.displayId} as ${collision.card.parallel}`
      };
    }
  }

  const displayKey = incoming.displayId !== null
    ? `${incoming.setKey}|${incoming.displayId}|${incoming.cardNumKey}`
    : null;

  // Tier C: unnumbered already owned in same (set, displayId, cardNum, parallel),
  // plus cross-display check against Hope's D6 bonus display for non-numeric insert card prefixes (#PAA-1, #MS-19)
  if (incoming.serialInfo.serialKey === 'unnumbered' && displayKey) {
    const displayOwned = index?.ownedBySetDisplayCard?.get(displayKey) || [];
    let unnumberedHit = displayOwned.find(
      cand => cand.serialInfo.serialKey === 'unnumbered' && areParallelsEquivalent(incoming, cand)
    );
    if (!unnumberedHit && incoming.displayId !== 6 && isNonNumericCardNum(incoming.cardNumKey)) {
      const hopeBonusOwned = index?.ownedBySetDisplayCard?.get(`${incoming.setKey}|6|${incoming.cardNumKey}`) || [];
      unnumberedHit = hopeBonusOwned.find(
        cand => cand.serialInfo.serialKey === 'unnumbered' && areParallelsEquivalent(incoming, cand)
      );
    }
    if (unnumberedHit) {
      return {
        tier: 'C',
        duplicateStatus: 'tier-c-unnumbered-owned',
        defaultAction: 'skip-duplicate',
        needsReview: true,
        matchedCard: unnumberedHit.card,
        infoPill: null,
        reason: `Unnumbered copy already owned in D${unnumberedHit.displayId}: ${unnumberedHit.card.parallel}`
      };
    }
  }

  // Layer 4: within-batch deduplication (checked before Tier D so duplicate photos of a missing slot are caught)
  const batchHit = findWithinBatchCanonicalMatch(incoming, batchRecords);
  if (batchHit) {
    return {
      tier: 'within-batch',
      duplicateStatus: 'within-batch',
      defaultAction: 'skip-duplicate',
      needsReview: true,
      matchedCard: batchHit.card,
      infoPill: null,
      reason: `Matches an earlier card in this batch (${batchHit.card.character || ''} ${batchHit.card.cardNum || ''} ${batchHit.effectiveSerial})`.replace(/\s+/g, ' ').trim()
    };
  }

  // Tier D: existing missing checklist slot
  if (displayKey) {
    const missingSlots = index?.missingBySetDisplayCard?.get(displayKey) || [];
    const slotHit = findCompatibleMissingSlot(incoming, missingSlots);
    if (slotHit) {
      return {
        tier: 'D',
        duplicateStatus: 'tier-d-fills-missing-slot',
        defaultAction: 'fill-slot',
        needsReview: false,
        matchedCard: slotHit.card,
        infoPill: '✨ Fills Missing Slot',
        reason: `Fills missing slot ${slotHit.card.cardNum || ''} ${slotHit.card.character || ''} (${slotHit.card.parallel})`.replace(/\s+/g, ' ').trim()
      };
    }
  }

  // Tier E: different serial of same parallel (numbered incoming vs owned numbered card)
  if (incoming.serialInfo.isNumbered && displayKey) {
    const displayOwned = index?.ownedBySetDisplayCard?.get(displayKey) || [];
    const diffSerialHit = displayOwned.find(
      cand =>
        cand.serialInfo.isNumbered &&
        cand.serialInfo.serialKey !== incoming.serialInfo.serialKey &&
        areParallelsEquivalent(incoming, cand)
    );
    if (diffSerialHit) {
      return {
        tier: 'E',
        duplicateStatus: 'tier-e-different-serial',
        defaultAction: 'add-custom',
        needsReview: false,
        matchedCard: diffSerialHit.card,
        infoPill: `You also own ${diffSerialHit.effectiveSerial}`,
        reason: `Different serial of same parallel (you also own ${diffSerialHit.effectiveSerial})`
      };
    }
  }

  return {
    tier: 'none',
    duplicateStatus: 'none',
    defaultAction: 'add-custom',
    needsReview: false,
    matchedCard: null,
    infoPill: null,
    reason: 'No duplicate match found'
  };
}

export function pruneImportManifest(manifest, ownedCardIdsSet, deletedIdsSet = new Set()) {
  const owned = toSet(ownedCardIdsSet);
  const deleted = toSet(deletedIdsSet);
  const sourceHashes = {};
  const cropDHashes = {};
  let removed = false;

  const rawSource = manifest?.sourceHashes;
  if (rawSource && typeof rawSource === 'object') {
    for (const [sha, entry] of Object.entries(rawSource)) {
      const cardId = typeof entry === 'string' ? entry : entry?.cardId;
      if (!cardId || deleted.has(cardId) || !owned.has(cardId)) {
        removed = true;
        continue;
      }
      sourceHashes[sha.toLowerCase()] = typeof entry === 'object' && entry !== null ? { ...entry } : entry;
    }
  }

  const rawCrop = manifest?.cropDHashes;
  if (rawCrop && typeof rawCrop === 'object') {
    for (const [cardId, dHash] of Object.entries(rawCrop)) {
      if (!cardId || deleted.has(cardId) || !owned.has(cardId) || typeof dHash !== 'string' || !dHash.trim()) {
        removed = true;
        continue;
      }
      cropDHashes[cardId] = dHash.trim().toLowerCase();
    }
  }

  const prevUpdatedAt = Number.isFinite(manifest?.updatedAt) ? manifest.updatedAt : 0;
  return {
    version: 1,
    updatedAt: removed ? Date.now() : prevUpdatedAt,
    sourceHashes,
    cropDHashes
  };
}

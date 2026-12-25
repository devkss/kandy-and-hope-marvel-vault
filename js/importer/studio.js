// Batch Card Auto-Import Studio UI & Pipeline Orchestrator (V1.24)
// Lazy-loaded ES module via dynamic import() when owner clicks Import Cards.
// Strict money-free separation: zero currency strings or valuation displays.

import { resolveCardMatch, parseSerialText } from './catalog-matcher.js';
import {
  isTopLevelFileEntry,
  checkLayer0Skip,
  computeSha256Hex,
  buildVaultDedupeIndex,
  checkLayer1Sha256,
  checkLayer2DHash,
  checkLayer3And4Canonical
} from './dedupe.js';
import {
  buildStandardExportFilename,
  buildImportXmlManifest,
  formatManifestFilename,
  downloadXmlManifest,
  writeApprovedOutputsToFolder
} from './xml-export.js';
import {
  ensureOpenCvLoaded,
  preparePreviewForIdentify,
  processCardImage,
  mountCropEditorCanvas,
  transformNormalizedBox
} from './vision-crop.js';
import { commitImportBatch } from './github-batch.js';

const IDENTIFY_CONCURRENCY = 3;
const IDENTIFY_MAX_RETRIES = 3;
const IDENTIFY_RETRY_BASE_MS = 650;
const REPROCESS_DEBOUNCE_MS = 160;
const APPROVED_ACTIONS = new Set(['add-custom', 'fill-slot', 'replace-photo']);
const SKIP_ACTIONS = new Set([
  'skip-prefix',
  'skip-back-artifact',
  'skip-sha256',
  'skip-duplicate',
  'skip-unnumbered-base',
  'skip-user'
]);
const CASE_TYPE_REVIEW_SET = new Set(['toploader', 'magnetic-case', 'graded-slab']);
const LANDSCAPE_DISPLAYS = new Set([206, 214]);
const CASE_HIT_TITLES = new Set([
  '1-UP',
  'Neon Heroines',
  'Neon Villains',
  'Neon Tarots',
  'Marvel Murals',
  'Topps Originals',
  'Varied Visage AoA',
  'Astonishing',
  'Marvel Reflections'
]);
const NEON_CHROME_ETCH_RE = /^Neon (Green|Purple|Gold|Orange|Black|Red) Refractor$|^Chrome Neon Etch$/i;

let listenersBound = false;
let modalEl = null;
let catalog = null;
let importManifest = { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} };
let dedupeIndex = null;
let displaysById = new Map();
let dirHandle = null;
let dirWritable = false;
let sourceFolderName = '';
let isScanning = false;
let isCommitting = false;
let cancelRequested = false;
let activeQueueTab = 'review';
let activeReviewItemId = null;
let cropEditor = null;
let editorRotatedCanvas = null;
let reprocessTimer = null;
let reviewRenderSeq = 0;
let tabSwitchSeq = 0;
let isTransitioningReview = false;
let batchSeq = 0;
let itemCounter = 0;

/** @type {Array<object>} */
let items = [];

// Cached DOM references
const el = {};

function getBridge() {
  return globalThis.window?.VAULT_IMPORT_BRIDGE || null;
}

function isRealVaultCard(card) {
  return Boolean(card && card.id && card.folder && card.baseFilename);
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifyStr(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['’"]/g, '')
    .replace(/&/g, 'and')
    .replace(/\//g, '-')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'card';
}

function normalizeCardNumInput(rawText) {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return '';
  return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function blobToBase64(blob) {
  if (!blob) return '';
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const step = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function releaseCanvas(c) {
  if (c) {
    c.width = 0;
    c.height = 0;
  }
}

function releaseProcCanvases(proc) {
  if (!proc) return;
  if (proc.fullCanvas) {
    releaseCanvas(proc.fullCanvas);
    proc.fullCanvas = null;
  }
  if (proc.thumbCanvas) {
    releaseCanvas(proc.thumbCanvas);
    proc.thumbCanvas = null;
  }
}

function releaseItemSourceCanvas(item) {
  if (!item || !item.sourceCanvas) return;
  if (editorRotatedCanvas === item.sourceCanvas) {
    editorRotatedCanvas = null;
  }
  releaseCanvas(item.sourceCanvas);
  item.sourceCanvas = null;
}

function releaseAllNonActiveSourceCanvases(keepUid = null) {
  for (const it of items) {
    if (it.uid !== keepUid && it.sourceCanvas) {
      releaseItemSourceCanvas(it);
    }
  }
}

async function ensureItemSourceCanvas(item) {
  if (!item) return false;
  if (item.sourceCanvas) return true;
  if (!item.file) return false;
  const prep = await preparePreviewForIdentify(item.file, 1280);
  item.sourceCanvas = prep.sourceCanvas;
  return true;
}

function seedCommittedExportFilenames() {
  const used = new Set();
  for (const it of items) {
    const name = it?.committedMeta?.exportFilename;
    if (typeof name === 'string' && name.trim()) {
      used.add(name.trim().toLowerCase());
    }
  }
  return used;
}

function revokeItemPreviewUrl(item) {
  if (item?.previewObjectUrl) {
    try { URL.revokeObjectURL(item.previewObjectUrl); } catch (_) {}
    item.previewObjectUrl = null;
  }
}

function destroyCropEditor() {
  if (reprocessTimer) {
    clearTimeout(reprocessTimer);
    reprocessTimer = null;
  }
  if (cropEditor) {
    try { cropEditor.destroy(); } catch (_) {}
    cropEditor = null;
  }
  if (editorRotatedCanvas) {
    releaseCanvas(editorRotatedCanvas);
    editorRotatedCanvas = null;
  }
}

function clearAllItems() {
  destroyCropEditor();
  for (const item of items) {
    releaseItemSourceCanvas(item);
    releaseProcCanvases(item.proc);
    revokeItemPreviewUrl(item);
  }
  items = [];
  activeReviewItemId = null;
}

function cacheDom() {
  const ids = [
    'import-studio-modal',
    'import-studio-close-btn',
    'import-cv-status',
    'import-drift-banner',
    'import-step1',
    'import-dropzone',
    'import-choose-folder-btn',
    'import-choose-files-btn',
    'import-folder-input',
    'import-files-input',
    'import-set-select',
    'import-write-local-chk',
    'import-progress-wrap',
    'import-progress-label',
    'import-progress-count',
    'import-progress-track',
    'import-progress-fill',
    'import-cancel-btn',
    'import-step2',
    'import-tab-review',
    'import-tab-ready',
    'import-tab-skipped',
    'import-count-review',
    'import-count-ready',
    'import-count-skipped',
    'import-pane-review',
    'import-pane-ready',
    'import-pane-skipped',
    'import-review-empty',
    'import-split-editor',
    'import-crop-canvas',
    'import-warped-preview',
    'import-rotate-btn',
    'import-reset-crop-btn',
    'import-full-img-chk',
    'import-enhance-chk',
    'import-boost-serial-chk',
    'import-serial-loupe-wrap',
    'import-loupe-before',
    'import-loupe-after',
    'import-ed-filename',
    'import-ed-badges',
    'import-existing-match',
    'import-match-thumb',
    'import-match-title',
    'import-match-meta',
    'import-match-reason',
    'import-advisories',
    'import-ed-action',
    'import-ed-set',
    'import-ed-display',
    'import-ed-cardnum',
    'import-ed-character',
    'import-characters-list',
    'import-ed-artist',
    'import-ed-serial',
    'import-ed-parallel-pick',
    'import-ed-parallel',
    'import-ed-orientation',
    'import-ed-validation',
    'import-prev-btn',
    'import-next-btn',
    'import-skip-btn',
    'import-approve-btn',
    'import-ready-empty',
    'import-ready-grid',
    'import-skipped-empty',
    'import-skipped-list',
    'import-step3',
    'import-commit-status',
    'import-commit-btn',
    'import-export-xml-btn',
    'import-post-commit-banner',
    'import-post-commit-text',
    'import-price-new-btn'
  ];
  for (const id of ids) {
    el[id] = document.getElementById(id);
  }
  modalEl = el['import-studio-modal'];
}

function getDisplaysForSet(setName) {
  const list = Array.isArray(catalog?.displays) ? catalog.displays : [];
  if (setName === '2026 Topps Neon Marvel') {
    return list.filter((d) => d.id === 5 || d.id === 6 || d.isNeonInsert);
  }
  if (setName === '2026 Topps Chrome Marvel Sapphire') {
    return list.filter((d) => d.id === 7 || d.id === 6 || d.isSapphireInsert);
  }
  return list.filter((d) => d.id === 1 || d.id === 2 || d.id === 3 || d.isChromeInsert);
}

function getOfficialParallels(setName, displayId) {
  const ref = catalog?.checklistRef || {};
  const disp = displaysById.get(Number(displayId));
  if (disp && (disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert)) {
    return (ref.insertParallels && ref.insertParallels[String(displayId)]) || [];
  }
  return (ref.baseParallels && ref.baseParallels[setName]) || [];
}

function findOfficialParallel(setName, displayId, rawParallel) {
  const target = String(rawParallel || '').trim().toLowerCase();
  if (!target) return null;
  const list = getOfficialParallels(setName, displayId);
  return list.find((p) => String(p.name || '').toLowerCase() === target) || null;
}

function lookupOfficialCharacter(setName, displayId, rawCardNum) {
  const normNum = normalizeCardNumInput(rawCardNum);
  if (!normNum) return null;
  const bare = normNum.replace(/^#/, '').trim();
  const disp = displaysById.get(Number(displayId));
  const ref = catalog?.checklistRef || {};

  if (disp && !disp.isChromeInsert && !disp.isNeonInsert && !disp.isSapphireInsert && /^\d+$/.test(bare)) {
    const baseMap = ref.base && ref.base[setName];
    if (baseMap && baseMap[String(parseInt(bare, 10))]) {
      return {
        character: baseMap[String(parseInt(bare, 10))],
        source: `${setName} Base Checklist`
      };
    }
    if (baseMap) {
      return { outOfRange: true, maxBase: 200, source: `${setName} Base Checklist (1-200)` };
    }
  }

  const baseCards = Array.isArray(catalog?.baseCards) ? catalog.baseCards : [];
  const hit = baseCards.find(
    (c) =>
      c.display === Number(displayId) &&
      String(c.cardNum || '').replace(/^#/, '').trim().toLowerCase() === bare.toLowerCase()
  );
  if (hit) {
    return {
      character: hit.character,
      artist: hit.artist || null,
      source: `${disp ? disp.title : 'Sub-Section'} Checklist`
    };
  }
  return null;
}

function validateStudioItem(item) {
  const errors = [];
  const warnings = [];
  const infos = [];
  let officialFix = null;

  if (!item || !APPROVED_ACTIONS.has(item.action)) {
    return { errors, warnings, infos, officialFix };
  }

  if (item.action === 'replace-photo') {
    if (!item.matchedCard || !item.matchedCard.id) {
      errors.push('Select an existing vault card to replace its photo.');
    } else {
      infos.push(`Will replace photo for ${item.matchedCard.character || ''} ${item.matchedCard.cardNum || ''} (${item.matchedCard.id}).`);
    }
    if (!item.proc || !item.proc.fullBlob || !item.proc.thumbBlob) {
      errors.push('Processed image is missing — wait for crop preview to finish.');
    }
    return { errors, warnings, infos, officialFix };
  }

  if (item.action === 'fill-slot') {
    if (!item.matchedCard || !item.matchedCard.id) {
      errors.push('Fill Missing Slot requires a matched missing checklist card.');
    }
  }

  const setName = String(item.setName || '').trim();
  const displayId = Number(item.displayId);
  const disp = displaysById.get(displayId);
  const cardNum = normalizeCardNumInput(item.cardNum);
  const character = String(item.character || '').trim();
  const serialRaw = String(item.serial || '').trim();
  const parallelRaw = String(item.parallel || '').trim();

  if (!setName) errors.push('Set is required.');
  if (!disp) errors.push('Section / Display is required.');
  if (!cardNum) errors.push('Card # is required.');
  if (!character) {
    errors.push('Character name is required.');
  } else if (/^notknown$/i.test(character)) {
    errors.push('Character is unidentified ("NotKnown") — enter the official character name before committing.');
  }
  if (!item.proc || !item.proc.fullBlob || !item.proc.thumbBlob) {
    errors.push('Processed image is missing — wait for crop preview to finish.');
  }

  if (cardNum && disp) {
    const officialHit = lookupOfficialCharacter(setName, displayId, cardNum);
    if (officialHit && officialHit.outOfRange) {
      errors.push(`Card ${cardNum} is outside the official 1-${officialHit.maxBase} range for ${setName}.`);
    } else if (officialHit && officialHit.character) {
      const typedNorm = character.toLowerCase().replace(/\s+/g, ' ');
      const offNorm = officialHit.character.toLowerCase().replace(/\s+/g, ' ');
      if (character && typedNorm !== offNorm) {
        warnings.push(`Checklist mismatch: ${cardNum} is officially "${officialHit.character}" (${officialHit.source}), not "${character}".`);
        officialFix = { character: officialHit.character, artist: officialHit.artist || null };
      } else if (character) {
        infos.push(`Verified: ${cardNum} = ${officialHit.character} (${officialHit.source}).`);
      }
    }
  }

  let parsedPrintRun = null;
  if (serialRaw && !/^(unnumbered|none|n\/?a|-)$/i.test(serialRaw)) {
    const m = serialRaw.match(/^#?\s*(\d*)\s*\/\s*(\d+)\s*$/);
    if (!m) {
      errors.push(`Invalid serial format "${serialRaw}". Use e.g. 05/50, /25, or Unnumbered.`);
    } else {
      const denom = parseInt(m[2], 10);
      const num = m[1] ? parseInt(m[1], 10) : null;
      parsedPrintRun = denom;
      if (denom < 1) {
        errors.push(`Print run "/${denom}" must be at least 1.`);
      } else if (num !== null && (num < 1 || num > denom)) {
        errors.push(`Serial "${num}/${denom}" is out of range (must be between 1 and ${denom}).`);
      }
    }
  }

  if (disp) {
    const officialPar = findOfficialParallel(setName, displayId, parallelRaw);
    if (officialPar) {
      if (officialPar.printRun !== null && parsedPrintRun !== null && officialPar.printRun !== parsedPrintRun) {
        errors.push(`"${officialPar.name}" is officially numbered /${officialPar.printRun}, not /${parsedPrintRun}.`);
      } else if (officialPar.printRun !== null && parsedPrintRun === null) {
        warnings.push(`"${officialPar.name}" is officially numbered /${officialPar.printRun} — confirm the serial stamp.`);
      } else if (officialPar.printRun === null && parsedPrintRun !== null) {
        warnings.push(`"${officialPar.name}" is normally unnumbered, but serial is "${serialRaw}".`);
      } else {
        infos.push(`${officialPar.name} · ${officialPar.format} · ${officialPar.odds}`);
      }
    } else if (parallelRaw) {
      warnings.push(`"${parallelRaw}" is not in the standard official parallel list for ${disp.title}.`);
    }
  }

  return { errors, warnings, infos, officialFix };
}

function getBucketItems(bucket) {
  return items.filter((it) => it.bucket === bucket);
}

function getApprovedItems() {
  return items.filter((it) => it.bucket === 'ready' && !it.committed && APPROVED_ACTIONS.has(it.action));
}

function getNormalizedPrintRun(serialText) {
  const parsed = parseSerialText(serialText);
  return parsed.printRun;
}

function getOrderedParallelCandidates(item) {
  const official = getOfficialParallels(item.setName, item.displayId);
  const narrowed = Array.isArray(item.parallelCandidates) ? item.parallelCandidates : [];
  const printRun = getNormalizedPrintRun(item.serial);

  const topList = [];
  const restList = [];
  const seen = new Set();

  const pushUnique = (target, entry) => {
    if (!entry || !entry.name) return;
    const key = entry.name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    target.push(entry);
  };

  for (const cand of narrowed) {
    if (cand && typeof cand === 'object' && cand.name) {
      pushUnique(topList, cand);
    }
  }
  if (printRun !== null) {
    for (const p of official) {
      if (p.printRun === printRun) pushUnique(topList, p);
    }
  }
  for (const p of official) {
    pushUnique(restList, p);
  }
  return { narrowed: topList, others: restList };
}

function refreshCharacterDatalist(setName, displayId) {
  const dl = el['import-characters-list'];
  if (!dl) return;
  const disp = displaysById.get(Number(displayId));
  const names = new Set();
  const isInsert = Boolean(disp && (disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert));
  if (isInsert) {
    for (const c of (catalog?.baseCards || [])) {
      if (c.display === Number(displayId) && c.character) names.add(c.character);
    }
  } else {
    const baseMap = catalog?.checklistRef?.base?.[setName] || {};
    for (const nm of Object.values(baseMap)) {
      if (nm) names.add(nm);
    }
  }
  dl.innerHTML = [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((nm) => `<option value="${escHtml(nm)}"></option>`)
    .join('');
}

function refreshDisplayOptions(setName, selectedDisplayId) {
  const sel = el['import-ed-display'];
  if (!sel) return;
  const valid = getDisplaysForSet(setName);
  const hopeDisps = valid.filter((d) => d.owner === 'Hope');
  const kandyBase = valid.filter((d) => d.owner === 'Kandy' && !d.isChromeInsert && !d.isNeonInsert && !d.isSapphireInsert);
  const kandyIns = valid.filter((d) => d.isChromeInsert || d.isNeonInsert || d.isSapphireInsert);

  const groups = [];
  if (hopeDisps.length) groups.push({ label: "Hope's Sections", list: hopeDisps });
  if (kandyBase.length) groups.push({ label: "Kandy's Base Sections", list: kandyBase });
  if (kandyIns.length) groups.push({ label: `Kandy's Insert & Auto Sub-Sections (${kandyIns.length})`, list: kandyIns });

  sel.innerHTML = groups
    .map(
      (g) =>
        `<optgroup label="${escHtml(g.label)}">${g.list
          .map((d) => `<option value="${d.id}">${escHtml(d.title)}</option>`)
          .join('')}</optgroup>`
    )
    .join('');

  if (valid.some((d) => d.id === Number(selectedDisplayId))) {
    sel.value = String(selectedDisplayId);
  } else if (valid[0]) {
    sel.value = String(valid[0].id);
  }
}

function refreshParallelDropdown(item) {
  const sel = el['import-ed-parallel-pick'];
  if (!sel) return;
  const { narrowed, others } = getOrderedParallelCandidates(item);
  const formatOpt = (p) => {
    const runLabel = p.printRun != null ? ` (/${p.printRun})` : ' (Unnumbered)';
    return `<option value="${escHtml(p.name)}">${escHtml(p.name)}${escHtml(runLabel)}</option>`;
  };
  let html = '<option value="">— Pick official parallel —</option>';
  if (narrowed.length > 0) {
    html += `<optgroup label="Suggested Matches (${narrowed.length})">${narrowed.map(formatOpt).join('')}</optgroup>`;
  }
  if (others.length > 0) {
    html += `<optgroup label="All Official Parallels (${others.length})">${others.map(formatOpt).join('')}</optgroup>`;
  }
  sel.innerHTML = html;

  const currentLower = String(item.parallel || '').trim().toLowerCase();
  const matchOpt = [...narrowed, ...others].find((p) => String(p.name || '').toLowerCase() === currentLower);
  sel.value = matchOpt ? matchOpt.name : '';
}

function updateDriftBanner() {
  const bridge = getBridge();
  const hasDrift = Boolean(bridge && typeof bridge.hasPendingLocalDrift === 'function' && bridge.hasPendingLocalDrift());
  if (el['import-drift-banner']) {
    el['import-drift-banner'].hidden = !hasDrift;
  }
}

function updateWriteLocalCheckboxState() {
  const chk = el['import-write-local-chk'];
  if (!chk) return;
  if (dirHandle && dirWritable) {
    chk.disabled = false;
  } else {
    chk.checked = false;
    chk.disabled = true;
  }
}

function setProgress(phaseText, done, total, visible = true) {
  const wrap = el['import-progress-wrap'];
  if (!wrap) return;
  wrap.hidden = !visible;
  if (el['import-progress-label']) el['import-progress-label'].textContent = phaseText;
  if (el['import-progress-count']) el['import-progress-count'].textContent = `${done} / ${total}`;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  if (el['import-progress-fill']) el['import-progress-fill'].style.width = `${pct}%`;
  if (el['import-progress-track']) el['import-progress-track'].setAttribute('aria-valuenow', String(pct));
}

function setCommitStatus(message, kind = '') {
  const statusEl = el['import-commit-status'];
  if (!statusEl) return;
  statusEl.textContent = message || '';
  statusEl.className = kind ? `upload-status import-commit-status ${kind}` : 'upload-status import-commit-status';
}

function updateCountsAndButtons() {
  const reviewItems = getBucketItems('review');
  const readyItems = getBucketItems('ready');
  const skippedItems = getBucketItems('skipped');
  const approved = getApprovedItems();

  if (el['import-count-review']) el['import-count-review'].textContent = String(reviewItems.length);
  if (el['import-count-ready']) el['import-count-ready'].textContent = String(readyItems.length);
  if (el['import-count-skipped']) el['import-count-skipped'].textContent = String(skippedItems.length);

  if (el['import-step2']) {
    el['import-step2'].hidden = items.length === 0;
  }

  let hardErrors = 0;
  for (const it of approved) {
    if (validateStudioItem(it).errors.length > 0) hardErrors++;
  }

  const commitBtn = el['import-commit-btn'];
  if (commitBtn) {
    const labelCount = approved.length;
    commitBtn.textContent = `☁️ Commit ${labelCount} Approved Card${labelCount === 1 ? '' : 's'} to Vault`;
    commitBtn.disabled = isCommitting || isScanning || labelCount === 0 || hardErrors > 0;
    commitBtn.title = hardErrors > 0
      ? `${hardErrors} approved card(s) have validation errors — open from Ready tab to fix`
      : '';
  }

  if (el['import-export-xml-btn']) {
    el['import-export-xml-btn'].disabled = items.length === 0;
  }
}

async function switchQueueTab(tab) {
  const switchSeq = ++tabSwitchSeq;
  if (activeQueueTab === 'review' && tab !== 'review') {
    const current = getActiveReviewItem().item;
    if (current?.cropDirty) {
      await flushPendingCropReprocess(current, { releaseAfter: false });
      if (switchSeq !== tabSwitchSeq) return;
    }
  }
  if (switchSeq !== tabSwitchSeq) return;
  activeQueueTab = tab;
  const map = {
    review: [el['import-tab-review'], el['import-pane-review']],
    ready: [el['import-tab-ready'], el['import-pane-ready']],
    skipped: [el['import-tab-skipped'], el['import-pane-skipped']]
  };
  for (const [key, [btn, pane]] of Object.entries(map)) {
    const active = key === tab;
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (pane) pane.hidden = !active;
  }
  if (tab === 'review') {
    renderReviewPane();
  } else {
    destroyCropEditor();
    releaseAllNonActiveSourceCanvases(null);
    if (tab === 'ready') renderReadyPane();
    if (tab === 'skipped') renderSkippedPane();
  }
}

function renderAllQueue() {
  updateCountsAndButtons();
  if (activeQueueTab === 'review') {
    renderReviewPane();
  } else if (activeQueueTab === 'ready') {
    renderReadyPane();
  } else {
    renderSkippedPane();
  }
}

function getActiveReviewItem() {
  const reviewItems = getBucketItems('review');
  if (!reviewItems.length) {
    activeReviewItemId = null;
    return { item: null, index: -1, list: reviewItems };
  }
  let idx = reviewItems.findIndex((it) => it.uid === activeReviewItemId);
  if (idx === -1) {
    idx = 0;
    activeReviewItemId = reviewItems[0].uid;
  }
  return { item: reviewItems[idx], index: idx, list: reviewItems };
}

function buildActionBadgeText(action) {
  if (action === 'add-custom') return 'New';
  if (action === 'fill-slot') return 'Fill Slot';
  if (action === 'replace-photo') return 'Replace Photo';
  return 'Skip';
}

function renderValidationBox(item) {
  const box = el['import-ed-validation'];
  if (!box) return;
  const { errors, warnings, infos, officialFix } = validateStudioItem(item);

  if (errors.length > 0) {
    box.hidden = false;
    box.className = 'add-validation-box is-error';
    box.innerHTML = errors.map((e) => `<div>❌ ${escHtml(e)}</div>`).join('');
  } else if (warnings.length > 0) {
    box.hidden = false;
    box.className = 'add-validation-box is-warn';
    const fixHtml = officialFix
      ? ` <button type="button" class="btn-mini-fix" id="import-apply-official-char-btn">Use Official</button>`
      : '';
    box.innerHTML = warnings.map((w, i) => `<div>⚠️ ${escHtml(w)}${i === 0 ? fixHtml : ''}</div>`).join('');
    if (officialFix) {
      const fixBtn = document.getElementById('import-apply-official-char-btn');
      if (fixBtn) {
        fixBtn.addEventListener('click', () => {
          item.character = officialFix.character;
          if (officialFix.artist && !item.artist) item.artist = officialFix.artist;
          if (el['import-ed-character']) el['import-ed-character'].value = item.character;
          if (el['import-ed-artist'] && item.artist) el['import-ed-artist'].value = item.artist;
          renderValidationBox(item);
          updateCountsAndButtons();
        });
      }
    }
  } else if (infos.length > 0) {
    box.hidden = false;
    box.className = 'add-validation-box is-ok';
    box.innerHTML = infos.map((info) => `<div>✓ ${escHtml(info)}</div>`).join('');
  } else {
    box.hidden = true;
    box.innerHTML = '';
  }
}

function updateApproveButtonLabel(item) {
  const btn = el['import-approve-btn'];
  if (!btn || !item) return;
  if (SKIP_ACTIONS.has(item.action)) {
    btn.textContent = '⏭️ Confirm Skip & Next (Enter)';
    btn.className = 'btn btn-soft';
  } else {
    btn.textContent = '✅ Approve & Next (Enter)';
    btn.className = 'btn btn-success';
  }
}

function renderLoupesAndPreview(item) {
  if (el['import-warped-preview']) {
    if (item.previewObjectUrl) {
      el['import-warped-preview'].src = item.previewObjectUrl;
    } else {
      el['import-warped-preview'].removeAttribute('src');
    }
  }

  const loupeWrap = el['import-serial-loupe-wrap'];
  const beforeImg = el['import-loupe-before'];
  const afterImg = el['import-loupe-after'];
  if (loupeWrap && beforeImg && afterImg) {
    const beforeUrl = item.proc?.serialLoupeBeforeUrl;
    const afterUrl = item.proc?.serialLoupeAfterUrl;
    if (beforeUrl && afterUrl) {
      loupeWrap.hidden = false;
      beforeImg.src = beforeUrl;
      afterImg.src = afterUrl;
    } else {
      loupeWrap.hidden = true;
      beforeImg.removeAttribute('src');
      afterImg.removeAttribute('src');
    }
  }
}

function mountEditorForItem(item) {
  destroyCropEditor();
  if (!item || !el['import-crop-canvas']) return;
  if (!item.sourceCanvas) {
    if (!item.file) return;
    const seq = reviewRenderSeq;
    void (async () => {
      try {
        releaseAllNonActiveSourceCanvases(item.uid);
        const ok = await ensureItemSourceCanvas(item);
        if (!ok) return;
        if (seq !== reviewRenderSeq || activeQueueTab !== 'review' || activeReviewItemId !== item.uid) {
          releaseItemSourceCanvas(item);
          return;
        }
        mountEditorForItem(item);
      } catch (err) {
        setCommitStatus(`Could not open ${item.sourceFilename}: ${err.message}`, 'err');
      }
    })();
    return;
  }

  releaseAllNonActiveSourceCanvases(item.uid);
  const rotCanvas = rotateCanvasCWLocal(item.sourceCanvas, item.rotationDeg || 0);
  editorRotatedCanvas = rotCanvas !== item.sourceCanvas ? rotCanvas : null;
  const initialQuad = item.customQuadPx || item.proc?.quadPx || [
    [0, 0],
    [rotCanvas.width, 0],
    [rotCanvas.width, rotCanvas.height],
    [0, rotCanvas.height]
  ];

  cropEditor = mountCropEditorCanvas({
    canvas: el['import-crop-canvas'],
    sourceCanvas: rotCanvas,
    initialQuadPx: initialQuad,
    serialBoxNorm: transformNormalizedBox(item.aiResult?.serialBox, item.rotationDeg || 0),
    onQuadChange: (nextQuad) => {
      item.customQuadPx = nextQuad;
      item.useFullImage = false;
      item.cropDirty = true;
      item._cropEditRev = (item._cropEditRev || 0) + 1;
      if (el['import-full-img-chk']) el['import-full-img-chk'].checked = false;
      scheduleReprocess(item);
    }
  });
}

function rotateCanvasCWLocal(sourceCanvas, rotationDegrees) {
  const rot = (((Math.round((Number(rotationDegrees) || 0) / 90) * 90) % 360) + 360) % 360;
  if (rot === 0) return sourceCanvas;
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const dw = rot === 180 ? sw : sh;
  const dh = rot === 180 ? sh : sw;
  const c = document.createElement('canvas');
  c.width = dw;
  c.height = dh;
  const ctx = c.getContext('2d');
  ctx.translate(dw / 2, dh / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(sourceCanvas, -sw / 2, -sh / 2);
  return c;
}

function scheduleReprocess(item) {
  if (reprocessTimer) clearTimeout(reprocessTimer);
  reprocessTimer = setTimeout(() => {
    reprocessTimer = null;
    void reprocessItemImage(item);
  }, REPROCESS_DEBOUNCE_MS);
}

async function flushPendingCropReprocess(item, { releaseAfter = false, ensureBlobs = false } = {}) {
  if (reprocessTimer) {
    clearTimeout(reprocessTimer);
    reprocessTimer = null;
  }
  if (!item) return true;

  if (item._activeReprocessPromise) {
    await item._activeReprocessPromise;
  }

  const needsReprocess = () => Boolean(
    item.cropDirty || (ensureBlobs && (!item.proc || !item.proc.fullBlob || !item.proc.thumbBlob))
  );

  let ok = true;
  let attempts = 0;
  while (needsReprocess() && attempts < 5) {
    attempts++;
    const revBefore = item._cropEditRev || 0;
    const hadBlobs = Boolean(item.proc?.fullBlob && item.proc?.thumbBlob);
    ok = await reprocessItemImage(item);
    if (!ok) break;
    if ((item._cropEditRev || 0) === revBefore && item.cropDirty) break;
    if (ensureBlobs && !item.cropDirty && (!item.proc?.fullBlob || !item.proc?.thumbBlob) && !hadBlobs) break;
  }

  if (releaseAfter && !(activeQueueTab === 'review' && activeReviewItemId === item.uid)) {
    releaseItemSourceCanvas(item);
  }
  return ok && !needsReprocess();
}

function reprocessItemImage(item, { resetCropQuad = false } = {}) {
  if (!item || (!item.sourceCanvas && !item.file)) return Promise.resolve(false);
  const seq = (item._reprocessSeq = (item._reprocessSeq || 0) + 1);
  const startEditRev = item._cropEditRev || 0;

  const task = (async () => {
    const hadSource = Boolean(item.sourceCanvas);
    try {
      const hasSource = await ensureItemSourceCanvas(item);
      if (!hasSource || !item.sourceCanvas) return false;
      const proc = await processCardImage({
        sourceCanvas: item.sourceCanvas,
        aiResult: {
          ...(item.aiResult || {}),
          orientation: item.orientation || item.aiResult?.orientation || 'portrait'
        },
        options: {
          customQuadPx: item.useFullImage ? null : item.customQuadPx,
          rotationOverride: item.rotationDeg || 0,
          useFullImage: Boolean(item.useFullImage),
          enhance: item.enhance !== false,
          boostSerial: item.boostSerial !== false
        }
      });
      releaseProcCanvases(proc);
      if (seq !== item._reprocessSeq) return false;
      releaseProcCanvases(item.proc);
      item.proc = proc;
      if ((item._cropEditRev || 0) === startEditRev) {
        item.cropDirty = false;
      }
      revokeItemPreviewUrl(item);
      if (proc.thumbBlob) {
        item.previewObjectUrl = URL.createObjectURL(proc.thumbBlob);
      }
      if (resetCropQuad && cropEditor && activeQueueTab === 'review' && activeReviewItemId === item.uid) {
        cropEditor.setQuad(proc.quadPx);
      }
      if (activeQueueTab === 'review' && activeReviewItemId === item.uid) {
        renderLoupesAndPreview(item);
        renderValidationBox(item);
      }
      updateCountsAndButtons();
      return true;
    } catch (err) {
      setCommitStatus(`Crop preview failed for ${item.sourceFilename}: ${err.message}`, 'err');
      return false;
    } finally {
      if (!hadSource && !(activeQueueTab === 'review' && activeReviewItemId === item.uid) && !item.cropDirty) {
        releaseItemSourceCanvas(item);
      }
      if (item._activeReprocessPromise === task) {
        item._activeReprocessPromise = null;
      }
    }
  })();

  item._activeReprocessPromise = task;
  return task;
}

function populateExistingMatchPanel(item) {
  const wrap = el['import-existing-match'];
  if (!wrap) return;
  const matched = isRealVaultCard(item.matchedCard) ? item.matchedCard : null;
  if (!matched) {
    wrap.hidden = true;
    return;
  }
  const bridge = getBridge();
  const disp = displaysById.get(Number(matched.display));
  const serialText = bridge?.getCardSerial ? bridge.getCardSerial(matched) : (matched.serial || '');
  const isMiss = bridge?.isCardMissing ? bridge.isCardMissing(matched) : Boolean(matched.missing);

  wrap.hidden = false;
  if (el['import-match-thumb'] && bridge?.attachSmartImage) {
    bridge.attachSmartImage(el['import-match-thumb'], matched, null, true);
  }
  if (el['import-match-title']) {
    el['import-match-title'].textContent = `${matched.character || ''} ${matched.cardNum || ''}`.trim() || matched.id;
  }
  if (el['import-match-meta']) {
    const parts = [
      disp ? `D${disp.id} ${disp.title}` : (matched.display ? `D${matched.display}` : ''),
      matched.parallel || '',
      serialText || '',
      isMiss ? 'Missing Slot' : 'Owned'
    ].filter(Boolean);
    el['import-match-meta'].textContent = parts.join(' · ');
  }
  if (el['import-match-reason']) {
    el['import-match-reason'].textContent = item.duplicateReason || item.skipReason || item.infoPill || '';
  }
}

function renderAdvisories(item) {
  const box = el['import-advisories'];
  if (!box) return;
  const notes = [];
  const flags = Array.isArray(item.flags) ? item.flags : [];

  if (item.apiError) {
    notes.push({ kind: 'err', text: `AI identification failed: ${item.apiError}. Fill metadata manually or retry.` });
  }
  if (flags.includes('unnumbered-kandy-base')) {
    notes.push({
      kind: 'warn',
      text: "Numbered-Only Display: Kandy's base displays (D3/D5/D7) track numbered parallels only. Defaulted to Skip — switch Action to Add New Card if you want to keep it."
    });
  }
  if (flags.includes('graded-slab')) {
    notes.push({
      kind: 'warn',
      text: 'Graded Slab Detected: Kept uncropped to preserve the grading label. Defaulted to Skip unless you want to import it.'
    });
  }
  if (item.filenameConflict) {
    notes.push({ kind: 'warn', text: `Filename Conflict: ${item.filenameConflict}` });
  }
  if (item.infoPill) {
    notes.push({ kind: 'info', text: item.infoPill });
  }
  if (item.duplicateStatus && item.duplicateStatus !== 'none' && item.duplicateStatus !== 'tier-d-fills-missing-slot' && item.duplicateStatus !== 'tier-e-different-serial') {
    notes.push({ kind: 'warn', text: `Duplicate Check (${item.duplicateStatus}): ${item.duplicateReason || item.skipReason || 'Matches existing card.'}` });
  }
  if (CASE_TYPE_REVIEW_SET.has(item.aiResult?.caseType) && item.aiResult.caseType !== 'graded-slab') {
    notes.push({ kind: 'info', text: `Card is inside a ${item.aiResult.caseType.replace('-', ' ')} — verify the 4 crop corners sit on the inner printed card.` });
  }
  if (item.proc && typeof item.proc.cropConfidence === 'number' && item.proc.cropConfidence < 0.8) {
    notes.push({ kind: 'info', text: `Low auto-crop confidence (${Math.round(item.proc.cropConfidence * 100)}%) — check corners or toggle Full Image.` });
  }

  if (!notes.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = notes
    .map((n) => `<div class="import-adv-item is-${n.kind}">${escHtml(n.text)}</div>`)
    .join('');
}

function syncActionSelectOptions(item) {
  const sel = el['import-ed-action'];
  if (!sel) return;
  const hasMatch = isRealVaultCard(item.matchedCard);
  const fillOpt = sel.querySelector('option[value="fill-slot"]');
  const replaceOpt = sel.querySelector('option[value="replace-photo"]');
  if (fillOpt) fillOpt.disabled = !hasMatch;
  if (replaceOpt) replaceOpt.disabled = !hasMatch;

  sel.value = SKIP_ACTIONS.has(item.action) ? 'skip' : item.action;
}

function renderReviewPane() {
  const seq = ++reviewRenderSeq;
  void seq;
  const { item, index, list } = getActiveReviewItem();
  if (!item) {
    destroyCropEditor();
    releaseAllNonActiveSourceCanvases(null);
    if (el['import-review-empty']) el['import-review-empty'].hidden = false;
    if (el['import-split-editor']) el['import-split-editor'].hidden = true;
    return;
  }
  releaseAllNonActiveSourceCanvases(item.uid);
  if (el['import-review-empty']) el['import-review-empty'].hidden = true;
  if (el['import-split-editor']) el['import-split-editor'].hidden = false;

  if (el['import-ed-filename']) {
    el['import-ed-filename'].textContent = `${index + 1} / ${list.length} · ${item.sourceFilename}`;
  }
  if (el['import-ed-badges']) {
    const badges = [];
    if (item.aiResult?.caseType) {
      badges.push(`<span class="import-chip">${escHtml(item.aiResult.caseType)}</span>`);
    }
    const confVals = Object.values(item.aiResult?.confidence || {}).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (confVals.length > 0) {
      const minPct = Math.round(Math.min(...confVals) * 100);
      badges.push(`<span class="import-chip ${minPct < 85 ? 'is-warn' : 'is-ok'}">AI ${minPct}%</span>`);
    }
    if (item.proc?.engineUsed) {
      badges.push(`<span class="import-chip">${escHtml(item.proc.engineUsed)}</span>`);
    }
    el['import-ed-badges'].innerHTML = badges.join('');
  }

  populateExistingMatchPanel(item);
  renderAdvisories(item);
  syncActionSelectOptions(item);

  const safeSet = ['2026 Topps Chrome Marvel', '2026 Topps Neon Marvel', '2026 Topps Chrome Marvel Sapphire'].includes(item.setName)
    ? item.setName
    : '2026 Topps Chrome Marvel';
  item.setName = safeSet;
  if (el['import-ed-set']) el['import-ed-set'].value = safeSet;
  refreshDisplayOptions(safeSet, item.displayId);
  if (el['import-ed-display']) item.displayId = Number(el['import-ed-display'].value) || item.displayId;
  refreshCharacterDatalist(safeSet, item.displayId);

  if (el['import-ed-cardnum']) el['import-ed-cardnum'].value = item.cardNum || '';
  if (el['import-ed-character']) el['import-ed-character'].value = item.character || '';
  if (el['import-ed-artist']) el['import-ed-artist'].value = item.artist || '';
  if (el['import-ed-serial']) el['import-ed-serial'].value = item.serial || 'Unnumbered';
  if (el['import-ed-parallel']) el['import-ed-parallel'].value = item.parallel || '';
  if (el['import-ed-orientation']) el['import-ed-orientation'].value = item.orientation || 'portrait';

  refreshParallelDropdown(item);

  if (el['import-full-img-chk']) el['import-full-img-chk'].checked = Boolean(item.useFullImage);
  if (el['import-enhance-chk']) el['import-enhance-chk'].checked = item.enhance !== false;
  if (el['import-boost-serial-chk']) el['import-boost-serial-chk'].checked = item.boostSerial !== false;

  if (el['import-prev-btn']) el['import-prev-btn'].disabled = index <= 0;
  if (el['import-next-btn']) el['import-next-btn'].disabled = index >= list.length - 1;

  updateApproveButtonLabel(item);
  renderValidationBox(item);
  renderLoupesAndPreview(item);
  mountEditorForItem(item);
}

function renderReadyPane() {
  const grid = el['import-ready-grid'];
  const empty = el['import-ready-empty'];
  if (!grid || !empty) return;
  const list = getBucketItems('ready');
  if (!list.length) {
    empty.hidden = false;
    grid.innerHTML = '';
    return;
  }
  empty.hidden = true;
  grid.innerHTML = list
    .map((it) => {
      const disp = displaysById.get(Number(it.displayId));
      const sectionLabel = disp ? `D${disp.id} ${disp.shortTitle || disp.title}` : `D${it.displayId || '?'}`;
      const chipText = it.committed ? 'Committed' : buildActionBadgeText(it.action);
      const chipCls = it.committed ? 'is-ok' : (it.action === 'fill-slot' ? 'is-ok' : (it.action === 'replace-photo' ? 'is-info' : 'is-new'));
      const hasErr = !it.committed && validateStudioItem(it).errors.length > 0;
      const thumbSrc = it.previewObjectUrl || '';
      return `
        <button type="button" class="import-tile${hasErr ? ' has-error' : ''}" data-open-review="${escHtml(it.uid)}"${it.committed ? ' disabled' : ''}>
          <div class="import-tile-img-wrap">
            ${thumbSrc ? `<img src="${escHtml(thumbSrc)}" alt="${escHtml(it.character || it.sourceFilename)}" loading="lazy" />` : '<div class="import-tile-noimg">No preview</div>'}
            <span class="import-tile-chip ${chipCls}">${escHtml(chipText)}</span>
          </div>
          <div class="import-tile-body">
            <div class="import-tile-section">${escHtml(sectionLabel)}</div>
            <div class="import-tile-char">${escHtml(it.character || 'Unknown')}</div>
            <div class="import-tile-par">${escHtml(it.parallel || '')}</div>
            <div class="import-tile-meta">
              <span>${escHtml(it.cardNum || '#?')}</span>
              <span>${escHtml(it.serial || 'Unnumbered')}</span>
            </div>
            ${hasErr ? '<div class="import-tile-err">Needs fix before commit</div>' : ''}
          </div>
        </button>`;
    })
    .join('');

  grid.querySelectorAll('[data-open-review]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.getAttribute('data-open-review');
      const target = items.find((it) => it.uid === uid);
      if (!target) return;
      target.bucket = 'review';
      activeReviewItemId = target.uid;
      void switchQueueTab('review');
      updateCountsAndButtons();
    });
  });
}

function renderSkippedPane() {
  const wrap = el['import-skipped-list'];
  const empty = el['import-skipped-empty'];
  if (!wrap || !empty) return;
  const list = getBucketItems('skipped');
  if (!list.length) {
    empty.hidden = false;
    wrap.innerHTML = '';
    return;
  }
  empty.hidden = true;
  const bridge = getBridge();

  wrap.innerHTML = list
    .map((it) => {
      const matched = isRealVaultCard(it.matchedCard) ? it.matchedCard : null;
      const canReplace = Boolean(matched && it.file && !it.layer0Skipped);
      const canReview = Boolean(it.file && !it.layer0Skipped);
      const reason = it.skipReason || it.duplicateReason || `Skipped (${it.action})`;
      return `
        <div class="import-skip-row" data-skip-uid="${escHtml(it.uid)}">
          ${matched ? `<img class="import-skip-thumb" data-match-card="${escHtml(matched.id)}" alt="Matched vault card" />` : '<div class="import-skip-thumb is-placeholder">⏭️</div>'}
          <div class="import-skip-body">
            <div class="import-skip-file">${escHtml(it.sourceFilename)}</div>
            <div class="import-skip-reason">${escHtml(reason)}</div>
            ${matched ? `<div class="import-skip-match">Matches: <strong>${escHtml(matched.character || '')} ${escHtml(matched.cardNum || '')}</strong> · ${escHtml(matched.parallel || '')} · ${escHtml(bridge?.getCardSerial ? bridge.getCardSerial(matched) : (matched.serial || ''))}</div>` : ''}
          </div>
          <div class="import-skip-actions">
            ${canReplace ? `<button type="button" class="btn btn-primary" style="padding:6px 11px;font-size:0.76rem;" data-replace-uid="${escHtml(it.uid)}">Replace Photo</button>` : ''}
            ${canReview ? `<button type="button" class="btn btn-soft" style="padding:6px 11px;font-size:0.76rem;" data-review-uid="${escHtml(it.uid)}">Review</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  if (bridge?.attachSmartImage) {
    wrap.querySelectorAll('img[data-match-card]').forEach((imgEl) => {
      const cid = imgEl.getAttribute('data-match-card');
      const card = (catalog?.cards || []).find((c) => c.id === cid);
      if (card) bridge.attachSmartImage(imgEl, card, null, true);
    });
  }

  wrap.querySelectorAll('[data-review-uid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void promoteSkippedItemToReview(btn.getAttribute('data-review-uid'), false);
    });
  });
  wrap.querySelectorAll('[data-replace-uid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void promoteSkippedItemToReview(btn.getAttribute('data-replace-uid'), true);
    });
  });
}

async function promoteSkippedItemToReview(uid, forReplacePhoto) {
  const item = items.find((it) => it.uid === uid);
  if (!item) return;

  // Clear any pending drag-debounce timer before awaiting reprocessItemImage
  destroyCropEditor();
  releaseAllNonActiveSourceCanvases(item.uid);

  const realMatch = isRealVaultCard(item.matchedCard) ? item.matchedCard : null;

  // Layer 1 SHA-256 skips never decoded/cropped the source image — decode on demand if owner explicitly overrides.
  if (!item.sourceCanvas && item.file) {
    setCommitStatus(`Preparing ${item.sourceFilename} for review...`, '');
    try {
      const prep = await preparePreviewForIdentify(item.file, 1280);
      item.sourceCanvas = prep.sourceCanvas;
      if (!item.aiResult) {
        item.aiResult = {
          setName: realMatch?.set || item.setName || 'Unknown',
          displayId: realMatch?.display || item.displayId || null,
          subsetName: realMatch?.subset || null,
          character: realMatch?.character || null,
          artist: realMatch?.artist || null,
          parallelGuess: realMatch?.parallel || null,
          serialText: realMatch?.serial || null,
          printRun: realMatch?.printRun || null,
          orientation: realMatch?.orientation || 'portrait',
          rotationDegrees: 0,
          caseType: 'raw',
          cardBox: null,
          cardQuad: null,
          serialBox: null,
          confidence: {}
        };
      }
      if (realMatch) {
        item.setName = realMatch.set || item.setName;
        item.displayId = realMatch.display || item.displayId;
        item.cardNum = realMatch.cardNum || item.cardNum;
        item.character = realMatch.character || item.character;
        item.artist = realMatch.artist || item.artist;
        item.parallel = realMatch.parallel || item.parallel;
        item.serial = realMatch.serial || item.serial;
        item.orientation = realMatch.orientation || item.orientation;
      }
      await reprocessItemImage(item);
      setCommitStatus('', '');
    } catch (err) {
      setCommitStatus(`Could not prepare ${item.sourceFilename}: ${err.message}`, 'err');
      return;
    }
  }

  if (forReplacePhoto && realMatch) {
    item.action = 'replace-photo';
  } else if (SKIP_ACTIONS.has(item.action)) {
    item.action = realMatch && getBridge()?.isCardMissing(realMatch) ? 'fill-slot' : 'add-custom';
  }
  item.bucket = 'review';
  activeReviewItemId = item.uid;
  await switchQueueTab('review');
  updateCountsAndButtons();
}

async function advanceReview(offset = 1) {
  if (isTransitioningReview) return;
  isTransitioningReview = true;
  try {
    const current = getActiveReviewItem().item;
    if (current?.cropDirty) {
      await flushPendingCropReprocess(current, { releaseAfter: false });
    }
    const reviewItems = getBucketItems('review');
    if (!reviewItems.length) {
      activeReviewItemId = null;
      if (getBucketItems('ready').length > 0) {
        await switchQueueTab('ready');
      } else {
        renderReviewPane();
      }
      updateCountsAndButtons();
      return;
    }
    const currentIdx = reviewItems.findIndex((it) => it.uid === activeReviewItemId);
    const nextIdx = Math.max(0, Math.min(reviewItems.length - 1, currentIdx + offset));
    activeReviewItemId = reviewItems[nextIdx].uid;
    renderReviewPane();
  } finally {
    isTransitioningReview = false;
  }
}

async function approveCurrentReviewItem() {
  if (isTransitioningReview) return;
  isTransitioningReview = true;
  try {
    const { item, index, list } = getActiveReviewItem();
    if (!item) return;

    if (item.cropDirty) {
      const flushed = await flushPendingCropReprocess(item);
      if (!flushed && !SKIP_ACTIONS.has(item.action)) {
        renderValidationBox(item);
        getBridge()?.showToast?.('Could not finish manual crop — try again before approving.');
        return;
      }
    }

    const nextCandidate = list[index + 1] || list[index - 1] || null;
    if (SKIP_ACTIONS.has(item.action)) {
      item.bucket = 'skipped';
      item.skipReason = item.skipReason || 'Skipped by owner during review';
    } else {
      const check = validateStudioItem(item);
      if (check.errors.length > 0) {
        renderValidationBox(item);
        getBridge()?.showToast?.('Fix highlighted validation errors before approving.');
        return;
      }
      item.bucket = 'ready';
    }
    activeReviewItemId = nextCandidate ? nextCandidate.uid : null;
    renderAllQueue();
    if (!nextCandidate && getBucketItems('ready').length > 0) {
      await switchQueueTab('ready');
    } else if (!nextCandidate) {
      releaseAllNonActiveSourceCanvases(null);
    }
  } finally {
    isTransitioningReview = false;
  }
}

async function skipCurrentReviewItem() {
  if (isTransitioningReview) return;
  isTransitioningReview = true;
  try {
    const { item, index, list } = getActiveReviewItem();
    if (!item) return;
    if (item.cropDirty) {
      await flushPendingCropReprocess(item);
    }
    const nextCandidate = list[index + 1] || list[index - 1] || null;
    item.action = SKIP_ACTIONS.has(item.originalSkipAction) ? item.originalSkipAction : 'skip-user';
    item.skipReason = item.skipReason || 'Skipped by owner during review';
    item.bucket = 'skipped';
    activeReviewItemId = nextCandidate ? nextCandidate.uid : null;
    renderAllQueue();
    if (!nextCandidate) {
      releaseAllNonActiveSourceCanvases(null);
    }
  } finally {
    isTransitioningReview = false;
  }
}

async function callIdentifyApiWithRetry({ previewBase64, mimeType, sourceFilename, folderHint, forceSet, token }) {
  let lastErr = null;
  for (let attempt = 0; attempt <= IDENTIFY_MAX_RETRIES; attempt++) {
    if (cancelRequested) {
      throw new Error('Cancelled');
    }
    let res;
    try {
      res = await fetch('/api/identify-card', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          imageBase64: previewBase64,
          mimeType,
          sourceFilename,
          folderHint,
          forceSet
        })
      });
    } catch (err) {
      lastErr = err;
      if (attempt < IDENTIFY_MAX_RETRIES && !cancelRequested) {
        await sleep(IDENTIFY_RETRY_BASE_MS * (2 ** attempt));
        continue;
      }
      throw lastErr;
    }

    if ((res.status === 429 || res.status === 503) && attempt < IDENTIFY_MAX_RETRIES && !cancelRequested) {
      const retryAfterSec = Number(res.headers?.get?.('Retry-After'));
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(retryAfterSec * 1000, 10000)
        : IDENTIFY_RETRY_BASE_MS * (2 ** attempt);
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      let msg = `Identify API HTTP ${res.status}`;
      try {
        const body = await res.json();
        if (body && body.error) msg = body.error;
      } catch (_) {}
      throw new Error(msg);
    }

    return res.json();
  }
  throw lastErr || new Error('Identify API failed after retries.');
}

async function runBatchPipeline(selectedFiles) {
  const bridge = getBridge();
  if (!bridge || isScanning) return;

  const ghCfg = bridge.getGitHubConfig();
  if (!ghCfg?.token) {
    bridge.showToast('Connect GitHub Sync first to identify cards.');
    return;
  }

  const currentBatch = ++batchSeq;
  isScanning = true;
  cancelRequested = false;
  clearAllItems();
  if (el['import-post-commit-banner']) el['import-post-commit-banner'].hidden = true;
  setCommitStatus('', '');

  // Refresh catalog snapshot + manifest right before scanning so dedupe is always live
  catalog = await bridge.getCatalogSnapshot();
  displaysById = new Map((catalog.displays || []).map((d) => [d.id, d]));
  importManifest = await bridge.loadImportManifest();
  dedupeIndex = buildVaultDedupeIndex({
    cards: catalog.cards,
    statusOverrides: catalog.statusOverrides,
    deletedIds: catalog.customStore?.deletedIds || [],
    manifest: importManifest
  });

  const forceSet = el['import-set-select']?.value || 'auto';
  const batchShaMap = new Map();
  const batchDHashes = [];
  const batchRecords = [];
  const total = selectedFiles.length;
  let processed = 0;
  let identifiedCount = 0;

  if (el['import-cancel-btn']) {
    el['import-cancel-btn'].disabled = false;
    el['import-cancel-btn'].textContent = '⏸ Pause / Cancel';
  }
  setProgress('Scanning files...', 0, total, true);
  updateCountsAndButtons();

  // Pass 1: Layer 0 & Layer 1 pre-API filtering (0 Gemini calls for duplicates & skips)
  const queueForApi = [];
  for (const file of selectedFiles) {
    if (cancelRequested || currentBatch !== batchSeq) break;

    const uid = `imp-${++itemCounter}`;
    const layer0 = checkLayer0Skip(file.name);
    if (layer0.skip) {
      items.push({
        uid,
        file: null,
        sourceFilename: file.name,
        sourceSha256: '',
        layer0Skipped: true,
        bucket: 'skipped',
        action: layer0.action,
        originalSkipAction: layer0.action,
        duplicateStatus: 'none',
        skipReason: layer0.reason,
        flags: []
      });
      processed++;
      setProgress('Scanning files...', processed, total, true);
      continue;
    }

    let sha256 = '';
    try {
      const buf = await file.arrayBuffer();
      sha256 = await computeSha256Hex(buf);
    } catch (err) {
      items.push({
        uid,
        file,
        sourceFilename: file.name,
        sourceSha256: '',
        layer0Skipped: false,
        bucket: 'review',
        action: 'add-custom',
        originalSkipAction: 'skip-user',
        duplicateStatus: 'none',
        apiError: `Could not read file bytes: ${err.message}`,
        flags: ['read-error'],
        setName: forceSet !== 'auto' ? forceSet : '2026 Topps Chrome Marvel',
        displayId: 3
      });
      processed++;
      continue;
    }

    const layer1 = checkLayer1Sha256(sha256, dedupeIndex, batchShaMap);
    if (layer1.matched) {
      items.push({
        uid,
        file,
        sourceFilename: file.name,
        sourceSha256: sha256,
        layer0Skipped: false,
        bucket: 'skipped',
        action: layer1.action || 'skip-sha256',
        originalSkipAction: layer1.action || 'skip-sha256',
        duplicateStatus: layer1.duplicateStatus,
        duplicateReason: layer1.reason,
        skipReason: layer1.reason,
        matchedCard: layer1.matchedCard || null,
        flags: []
      });
      processed++;
      setProgress('Scanning files...', processed, total, true);
      continue;
    }

    // Reserve SHA synchronously before concurrent API calls begin
    batchShaMap.set(sha256, { cardId: uid, matchedCard: null });
    queueForApi.push({ uid, file, sha256 });
  }

  // Pass 2: Concurrency 3 Identify -> Crop & Enhance -> Layer 2/3/4 Dedupe
  let cursor = 0;
  const workerCount = Math.min(IDENTIFY_CONCURRENCY, queueForApi.length);
  const runWorker = async () => {
    while (!cancelRequested && currentBatch === batchSeq && cursor < queueForApi.length) {
      const entry = queueForApi[cursor++];
      const { uid, file, sha256 } = entry;
      setProgress(`Identifying (${Math.min(queueForApi.length, identifiedCount + 1)} / ${queueForApi.length})`, processed, total, true);

      let sourceCanvas = null;
      let aiResult = null;
      let apiError = null;
      try {
        const prep = await preparePreviewForIdentify(file, 1280);
        sourceCanvas = prep.sourceCanvas;
        aiResult = await callIdentifyApiWithRetry({
          previewBase64: prep.previewBase64,
          mimeType: prep.mimeType,
          sourceFilename: file.name,
          folderHint: sourceFolderName,
          forceSet,
          token: ghCfg.token
        });
      } catch (err) {
        if (cancelRequested || err?.message === 'Cancelled') break;
        apiError = err?.message || 'Identification failed';
        aiResult = {
          setName: forceSet !== 'auto' ? forceSet : 'Unknown',
          displayId: null,
          subsetName: null,
          character: null,
          artist: null,
          parallelGuess: null,
          serialText: null,
          printRun: null,
          orientation: 'portrait',
          rotationDegrees: 0,
          caseType: 'raw',
          cardBox: null,
          cardQuad: null,
          serialBox: null,
          confidence: {}
        };
      }
      identifiedCount++;
      if (cancelRequested || currentBatch !== batchSeq) break;

      setProgress('Cropping & Enhancing', processed, total, true);
      let proc = null;
      if (sourceCanvas) {
        try {
          proc = await processCardImage({
            sourceCanvas,
            aiResult,
            options: { enhance: true, boostSerial: true }
          });
          releaseProcCanvases(proc);
        } catch (err) {
          apiError = apiError || `Crop/enhance failed: ${err.message}`;
        } finally {
          releaseCanvas(sourceCanvas);
          sourceCanvas = null;
        }
      }

      setProgress('Deduplicating', processed, total, true);
      const match = resolveCardMatch(aiResult, catalog, {
        sourceFilename: file.name,
        folderHint: sourceFolderName,
        forceSet
      });

      const layer2 = proc?.dHash
        ? checkLayer2DHash(proc.dHash, dedupeIndex, batchDHashes)
        : { matched: false, duplicateStatus: 'none' };
      const layer3 = checkLayer3And4Canonical(match, dedupeIndex, batchRecords);

      let action = match.defaultAction || 'add-custom';
      let originalSkipAction = SKIP_ACTIONS.has(action) ? action : 'skip-user';
      let duplicateStatus = 'none';
      let duplicateReason = '';
      let matchedCard = null;
      let infoPill = null;
      let needsReview = Boolean(match.needsReview || apiError);

      if (proc && typeof proc.cropConfidence === 'number' && proc.cropConfidence < 0.8) {
        needsReview = true;
      }
      if (CASE_TYPE_REVIEW_SET.has(aiResult?.caseType)) {
        needsReview = true;
      }

      // Apply dedupe precedence cleanly
      let bucket = 'ready';
      if (layer3.tier === 'A') {
        bucket = 'skipped';
        action = 'skip-duplicate';
        originalSkipAction = 'skip-duplicate';
        duplicateStatus = layer3.duplicateStatus;
        duplicateReason = layer3.reason;
        matchedCard = layer3.matchedCard;
      } else if (layer3.tier === 'B' || layer3.tier === 'C' || layer3.tier === 'within-batch') {
        bucket = 'review';
        needsReview = true;
        action = layer3.defaultAction || 'skip-duplicate';
        originalSkipAction = 'skip-duplicate';
        duplicateStatus = layer3.duplicateStatus;
        duplicateReason = layer3.reason;
        matchedCard = layer3.tier === 'within-batch' ? null : (isRealVaultCard(layer3.matchedCard) ? layer3.matchedCard : null);
      } else if (layer2.matched) {
        bucket = 'review';
        needsReview = true;
        action = 'skip-duplicate';
        originalSkipAction = 'skip-duplicate';
        duplicateStatus = layer2.duplicateStatus;
        duplicateReason = layer2.reason;
        matchedCard = isRealVaultCard(layer2.matchedCard) ? layer2.matchedCard : null;
      } else {
        if (layer3.tier === 'D') {
          const isSoftSkip = (match.flags || []).includes('graded-slab') || (match.flags || []).includes('unnumbered-kandy-base');
          if (!isSoftSkip) {
            action = 'fill-slot';
          }
          duplicateStatus = layer3.duplicateStatus;
          duplicateReason = layer3.reason;
          matchedCard = isRealVaultCard(layer3.matchedCard) ? layer3.matchedCard : null;
          infoPill = layer3.infoPill;
        } else if (layer3.tier === 'E') {
          duplicateStatus = layer3.duplicateStatus;
          duplicateReason = layer3.reason;
          matchedCard = isRealVaultCard(layer3.matchedCard) ? layer3.matchedCard : null;
          infoPill = layer3.infoPill;
        }
        bucket = needsReview ? 'review' : 'ready';
      }

      const item = {
        uid,
        file,
        sourceFilename: file.name,
        sourceSha256: sha256,
        layer0Skipped: false,
        sourceCanvas: null,
        cropDirty: false,
        aiResult,
        apiError,
        proc,
        previewObjectUrl: proc?.thumbBlob ? URL.createObjectURL(proc.thumbBlob) : null,
        rotationDeg: Number(aiResult?.rotationDegrees) || 0,
        customQuadPx: null,
        useFullImage: aiResult?.caseType === 'already-cropped' || aiResult?.caseType === 'graded-slab',
        enhance: true,
        boostSerial: true,
        setName: match.setName,
        displayId: match.displayId,
        cardNum: match.cardNum,
        character: match.character,
        artist: match.artist || '',
        parallel: match.parallel,
        serial: match.serial,
        orientation: match.orientation || 'portrait',
        parallelCandidates: match.parallelCandidates || [],
        flags: match.flags || [],
        filenameConflict: match.filenameConflict || null,
        action,
        originalSkipAction,
        duplicateStatus,
        duplicateReason,
        skipReason: SKIP_ACTIONS.has(action) ? (duplicateReason || '') : '',
        matchedCard,
        infoPill,
        bucket
      };

      if (bucket !== 'skipped' && APPROVED_ACTIONS.has(action)) {
        if (validateStudioItem(item).errors.length > 0) {
          item.bucket = 'review';
        }
      }

      items.push(item);
      if (item.bucket !== 'skipped') {
        if (proc?.dHash) batchDHashes.push({ dHash: proc.dHash, cardId: uid, matchedCard: null });
        batchRecords.push({
          id: uid,
          setName: item.setName,
          displayId: item.displayId,
          cardNum: item.cardNum,
          parallel: item.parallel,
          subset: match.subset,
          serial: item.serial,
          printRun: match.printRun,
          character: item.character
        });
      }

      processed++;
      setProgress(
        cancelRequested ? 'Paused (partial results kept)' : `Processing (${processed} / ${total})`,
        processed,
        total,
        true
      );
      updateCountsAndButtons();
    }
  };

  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }

  isScanning = false;
  if (el['import-cancel-btn']) el['import-cancel-btn'].disabled = true;
  if (cancelRequested) {
    setProgress(`Paused — ${processed} of ${total} processed (all completed items stay reviewable)`, processed, total, true);
  } else {
    setProgress('Scan complete', processed, total, true);
  }

  const reviewCount = getBucketItems('review').length;
  const readyCount = getBucketItems('ready').length;
  if (reviewCount > 0) {
    activeReviewItemId = getBucketItems('review')[0].uid;
    await switchQueueTab('review');
  } else if (readyCount > 0) {
    await switchQueueTab('ready');
  } else {
    await switchQueueTab('skipped');
  }
  updateCountsAndButtons();
}

function buildCustomCardObject(item, now, idx) {
  const disp = displaysById.get(Number(item.displayId)) || catalog.displays[0];
  const setName = item.setName;
  const displayId = disp.id;
  const isInsert = Boolean(disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert);
  const cardNum = normalizeCardNumInput(item.cardNum) || '#1';
  const character = String(item.character || '').trim() || 'Unknown';
  const artist = String(item.artist || '').trim() || null;
  const serialInfo = parseSerialText(item.serial);
  const officialPar = findOfficialParallel(setName, displayId, item.parallel);
  const parallel = officialPar
    ? officialPar.name
    : (String(item.parallel || '').trim() || (isInsert ? disp.title : (serialInfo.printRun ? `Numbered Parallel /${serialInfo.printRun}` : 'Base Card')));
  const printRun = serialInfo.printRun !== null ? serialInfo.printRun : (officialPar ? officialPar.printRun : null);
  const serial = serialInfo.serial;
  const orientation = LANDSCAPE_DISPLAYS.has(displayId) || item.orientation === 'landscape' ? 'landscape' : 'portrait';
  const isNeonChrome = setName.includes('Neon') && NEON_CHROME_ETCH_RE.test(parallel);
  const subset = isInsert
    ? disp.title
    : (isNeonChrome ? 'Base Chrome Neon Etch'
      : (setName.includes('Neon') ? 'Neon Parallel'
        : (setName.includes('Sapphire') ? 'Sapphire Parallel' : 'Base Parallel')));
  const format = officialPar ? officialPar.format : 'All Formats';
  const odds = officialPar
    ? officialPar.odds
    : (printRun ? `Numbered /${printRun}` : (isInsert ? 'Insert' : 'Base / Parallel'));

  const tags = [];
  if (setName.includes('Neon')) tags.push('Neon');
  if (setName.includes('Sapphire')) tags.push('Sapphire');
  if (isInsert) tags.push('Insert');
  if (isNeonChrome) tags.push('Chrome Neon Etch');
  if (printRun && printRun <= 10) tags.push('Ultra Rare', `/${printRun} Hit`);
  else if (printRun && printRun <= 25) tags.push('Low Numbered');
  else if (printRun === 50) tags.push('Gold /50');
  if (serial.startsWith('1/') || serial.startsWith('01/') || serial.startsWith('001/')) tags.push('Alpha #1');
  if (printRun && serial === `${printRun}/${printRun}`) tags.push('Bookend');
  if ((disp.title || '').toLowerCase().includes('autograph') || parallel.toLowerCase().includes('auto')) tags.push('Autograph');
  if (CASE_HIT_TITLES.has(disp.title)) tags.push('Case Hit');
  if (orientation === 'landscape') tags.push('Horizontal');

  const folder = disp.folder || 'display-3-chrome-hits';
  const cachedDraft = item.draftCardObj || null;
  const cachedId = item.pendingCardId || cachedDraft?.id || '';
  const cachedBaseFilename = item.pendingBaseFilename || cachedDraft?.baseFilename || '';
  const rand = Math.random().toString(36).slice(2, 6);
  const uniqueSuffix = `${now.toString(36).slice(-4)}${idx.toString(36)}${rand.slice(0, 2)}`;
  const baseFilename = cachedBaseFilename || `custom_d${displayId}_${slugifyStr(cardNum)}_${slugifyStr(character)}_${slugifyStr(parallel).slice(0, 28)}_${slugifyStr(serial)}_${uniqueSuffix}`;
  const cardId = cachedId || `custom-${displayId}-${uniqueSuffix}-${rand}`;
  const fullExt = item.proc?.fullExt === 'jpg' ? 'jpg' : 'webp';

  const cardObj = {
    id: cardId,
    display: displayId,
    row: 98,
    col: 1,
    slot: cardNum.replace(/^#/, ''),
    owner: disp.owner,
    folder,
    set: setName,
    cardNum,
    character,
    artist,
    subset,
    parallel,
    serial,
    printRun,
    format,
    odds,
    orientation,
    tags: [...new Set(tags)],
    theme: setName.includes('Neon') ? 'neon-cyan' : 'purple',
    pattern: isInsert ? 'insert' : 'smooth',
    baseFilename,
    recommendedPath: `assets/cards/${folder}/${baseFilename}.${fullExt}`,
    placeholderSvg: null,
    missing: false,
    isCustom: true,
    hasPhoto: true,
    valLow: 0,
    valHigh: 0,
    grade: null,
    updatedAt: now
  };
  item.pendingCardId = cardObj.id;
  item.pendingBaseFilename = cardObj.baseFilename;
  item.draftCardObj = cardObj;
  return cardObj;
}

function buildManifestRecords(overrideExportMeta = new Map()) {
  const usedFilenames = seedCommittedExportFilenames();
  if (overrideExportMeta && typeof overrideExportMeta.values === 'function') {
    for (const metaVal of overrideExportMeta.values()) {
      if (typeof metaVal?.exportFilename === 'string' && metaVal.exportFilename.trim()) {
        usedFilenames.add(metaVal.exportFilename.trim().toLowerCase());
      }
    }
  }
  return items.map((it) => {
    const disp = displaysById.get(Number(it.displayId || it.matchedCard?.display));
    const isCommitted = it.bucket === 'ready' && APPROVED_ACTIONS.has(it.action);
    const meta = it.committedMeta || overrideExportMeta.get(it.uid) || {};
    const exportFilename = isCommitted
      ? (meta.exportFilename || buildStandardExportFilename({
          setName: it.setName || it.matchedCard?.set,
          cardNum: it.cardNum || it.matchedCard?.cardNum,
          characterName: it.character || it.matchedCard?.character,
          parallel: it.parallel || it.matchedCard?.parallel,
          serial: it.serial || it.matchedCard?.serial
        }, usedFilenames, it.proc?.fullExt || 'webp'))
      : '';

    const fullPath = meta.fullPath || (isCommitted && it.matchedCard && it.action !== 'add-custom'
      ? `assets/cards/${it.matchedCard.folder}/${it.matchedCard.baseFilename}.${it.proc?.fullExt || 'webp'}`
      : '');
    const thumbPath = meta.thumbPath || (isCommitted && it.matchedCard && it.action !== 'add-custom'
      ? `assets/thumbs/${it.matchedCard.folder}/${it.matchedCard.baseFilename}.webp`
      : '');

    const conf = it.aiResult?.confidence || {};
    const confNums = Object.values(conf).filter((v) => typeof v === 'number' && Number.isFinite(v));
    const overallConf = confNums.length ? Math.min(...confNums) : undefined;
    const officialPar = it.setName && it.displayId ? findOfficialParallel(it.setName, it.displayId, it.parallel) : null;
    const serialInfo = parseSerialText(it.serial);

    return {
      action: isCommitted ? it.action : (SKIP_ACTIONS.has(it.action) ? it.action : 'skip-user'),
      vaultId: meta.vaultId || it.committedVaultId || (isCommitted && it.matchedCard ? it.matchedCard.id : ''),
      matchedVaultId: it.matchedCard?.id || '',
      owner: disp?.owner || it.matchedCard?.owner || '',
      displayId: disp?.id ?? it.displayId ?? it.matchedCard?.display ?? '',
      displayTitle: disp?.title || '',
      vaultFolder: meta.folder || disp?.folder || it.matchedCard?.folder || '',
      setName: it.setName || it.matchedCard?.set || '',
      cardNum: it.cardNum || it.matchedCard?.cardNum || '',
      characterName: it.character || it.matchedCard?.character || '',
      artist: it.artist || it.matchedCard?.artist || '',
      subset: meta.subset || it.aiResult?.subsetName || it.matchedCard?.subset || '',
      parallel: it.parallel || it.matchedCard?.parallel || '',
      serial: it.serial || it.matchedCard?.serial || '',
      printRun: serialInfo.printRun ?? officialPar?.printRun ?? it.matchedCard?.printRun ?? '',
      orientation: it.orientation || it.matchedCard?.orientation || '',
      format: officialPar?.format || it.matchedCard?.format || '',
      pullOdds: officialPar?.odds || it.matchedCard?.odds || '',
      exportFilename,
      vaultImagePath: fullPath,
      vaultThumbPath: thumbPath,
      sourceFilename: it.sourceFilename,
      sourceSha256: it.sourceSha256 || '',
      cropDHash: isCommitted ? (it.proc?.dHash || '') : '',
      confidence: isCommitted ? {
        overall: overallConf,
        crop: it.proc?.cropConfidence,
        set: conf.set,
        subset: conf.subset,
        character: conf.character,
        parallel: conf.parallel,
        serial: conf.serial
      } : null,
      duplicateStatus: it.duplicateStatus || 'none',
      skipReason: isCommitted ? '' : (it.skipReason || it.duplicateReason || 'Skipped'),
      fullBlob: isCommitted ? (it.proc?.fullBlob || null) : null
    };
  });
}

function handleExportXmlManifest() {
  if (!items.length) return;
  const records = buildManifestRecords();
  const xmlString = buildImportXmlManifest(records, { sourceFolder: sourceFolderName });
  const xmlFilename = formatManifestFilename();
  downloadXmlManifest(xmlString, xmlFilename);
  getBridge()?.showToast?.(`📄 Downloaded ${xmlFilename}`);
}

async function handleCommitBatch() {
  const bridge = getBridge();
  if (!bridge || isCommitting || isScanning) return;

  const approved = getApprovedItems();
  if (!approved.length) return;

  const ghCfg = bridge.getGitHubConfig();
  if (!ghCfg?.token) {
    setCommitStatus('GitHub token missing — reconnect in GitHub Sync.', 'err');
    return;
  }

  isCommitting = true;
  updateCountsAndButtons();
  if (el['import-post-commit-banner']) el['import-post-commit-banner'].hidden = true;

  const committedInRun = [];
  let newlyImportedInRun = 0;
  let highestCommittedChunk = 0;

  try {
    const flushTargets = approved.filter((it) => it.cropDirty || !it.proc || !it.proc.fullBlob || !it.proc.thumbBlob);
    if (flushTargets.length > 0) {
      setCommitStatus(`Finalizing ${flushTargets.length} cropped image${flushTargets.length === 1 ? '' : 's'}...`, '');
      for (const it of flushTargets) {
        const isCurrentOpen = activeQueueTab === 'review' && activeReviewItemId === it.uid;
        await flushPendingCropReprocess(it, { releaseAfter: !isCurrentOpen, ensureBlobs: true });
      }
    }

    for (const it of approved) {
      if (validateStudioItem(it).errors.length > 0) {
        setCommitStatus('Fix validation errors on approved cards before committing.', 'err');
        return;
      }
    }

    setCommitStatus('Encoding WebP images...', '');
    const now = Date.now();
    const commitRecords = [];
    const entryQueueByKey = new Map();
    const exportMetaByUid = new Map();
    const usedFilenames = seedCommittedExportFilenames();

    const makeCommitKey = (rec) => (
      rec.action === 'add-custom'
        ? `add-custom:${rec.cardObj.id}`
        : `${rec.action}:${rec.targetCardId}:${rec.folder}/${rec.baseFilename}`
    );

    for (let i = 0; i < approved.length; i++) {
      const it = approved[i];
      const fullBase64 = await blobToBase64(it.proc.fullBlob);
      const thumbBase64 = await blobToBase64(it.proc.thumbBlob);
      const fullExt = it.proc.fullExt === 'jpg' ? 'jpg' : 'webp';

      let commitRec;
      let vaultId;
      let exportFilename;
      if (it.action === 'add-custom') {
        const cardObj = buildCustomCardObject(it, now, i);
        vaultId = cardObj.id;
        exportFilename = buildStandardExportFilename(cardObj, usedFilenames, fullExt);
        commitRec = {
          action: 'add-custom',
          folder: cardObj.folder,
          baseFilename: cardObj.baseFilename,
          fullExt,
          fullBase64,
          thumbBase64,
          setName: cardObj.set,
          cardObj,
          sourceSha256: it.sourceSha256 || '',
          cropDHash: it.proc.dHash || ''
        };
      } else {
        const target = it.matchedCard;
        vaultId = target.id;
        exportFilename = buildStandardExportFilename({
          setName: it.setName || target.set,
          cardNum: it.cardNum || target.cardNum,
          characterName: it.character || target.character,
          parallel: it.parallel || target.parallel,
          serial: it.serial || target.serial
        }, usedFilenames, fullExt);
        commitRec = {
          action: it.action,
          targetCardId: target.id,
          folder: target.folder,
          baseFilename: target.baseFilename,
          fullExt,
          fullBase64,
          thumbBase64,
          setName: it.setName || target.set,
          serial: it.action === 'fill-slot' ? String(it.serial || '').trim() : undefined,
          sourceSha256: it.sourceSha256 || '',
          cropDHash: it.proc.dHash || ''
        };
      }

      const meta = {
        vaultId,
        exportFilename,
        folder: commitRec.folder,
        fullPath: `assets/cards/${commitRec.folder}/${commitRec.baseFilename}.${fullExt}`,
        thumbPath: `assets/thumbs/${commitRec.folder}/${commitRec.baseFilename}.webp`,
        subset: commitRec.cardObj?.subset
      };
      commitRecords.push(commitRec);
      exportMetaByUid.set(it.uid, meta);
      const key = makeCommitKey(commitRec);
      if (!entryQueueByKey.has(key)) entryQueueByKey.set(key, []);
      entryQueueByKey.get(key).push({ item: it, meta, fullBlob: it.proc.fullBlob });
    }

    // Wrap commitImportBatch + per-chunk applyCommittedBatch inside bridge.withRepoCommitLock
    // so concurrent edits can never slip between commit completion and ghKnownShas clearing.
    const commitResult = await bridge.withRepoCommitLock(async () => {
      return commitImportBatch({
        ghConfig: ghCfg,
        approvedRecords: commitRecords,
        baseCards: catalog.baseCards,
        onProgress: (evt) => {
          if (evt.phase === 'uploading-blobs') {
            setCommitStatus(
              `Uploading ${evt.done}/${evt.total} images (chunk ${evt.chunkIndex + 1}/${evt.totalChunks})...`,
              ''
            );
          } else if (evt.phase === 'merging-overlays') {
            setCommitStatus(`Merging Vault JSON overlays (chunk ${evt.chunkIndex + 1}/${evt.totalChunks})...`, '');
          } else if (evt.phase === 'committing') {
            setCommitStatus(`Building Git tree & committing (chunk ${evt.chunkIndex + 1}/${evt.totalChunks})...`, '');
          } else if (evt.phase === 'retrying-rebase') {
            setCommitStatus(`Retrying fast-forward rebase (attempt ${evt.attempt})...`, '');
          }
        },
        onChunkCommitted: async ({ chunkIndex, chunkRecords, updatedCustomStore, updatedStatusOverrides, updatedManifest, uploadedImagePaths }) => {
          const chunkSessionBlobs = new Map();
          for (const rec of chunkRecords) {
            const key = makeCommitKey(rec);
            const bucket = entryQueueByKey.get(key);
            const matched = bucket && bucket.length ? bucket.shift() : null;
            if (!matched) continue;
            const { item: it, meta, fullBlob } = matched;
            it.committedVaultId = meta.vaultId;
            it.committedMeta = meta;
            it.committed = true;
            committedInRun.push(it);
            if (it.action === 'add-custom' || it.action === 'fill-slot') {
              newlyImportedInRun++;
            }
            if (fullBlob) {
              chunkSessionBlobs.set(meta.vaultId, fullBlob);
            }
          }
          highestCommittedChunk = Math.max(highestCommittedChunk, chunkIndex + 1);
          if (updatedManifest) {
            importManifest = updatedManifest;
          }
          await bridge.applyCommittedBatch({
            updatedCustomStore,
            updatedStatusOverrides,
            uploadedImagePaths,
            sessionBlobs: chunkSessionBlobs
          });
        }
      });
    });

    if (commitResult.updatedManifest) {
      importManifest = commitResult.updatedManifest;
    }

    let localNote = '';
    if (el['import-write-local-chk']?.checked && dirHandle && dirWritable) {
      try {
        const perm = typeof dirHandle.queryPermission === 'function'
          ? await dirHandle.queryPermission({ mode: 'readwrite' })
          : 'granted';
        const granted = perm === 'granted'
          ? 'granted'
          : (typeof dirHandle.requestPermission === 'function' ? await dirHandle.requestPermission({ mode: 'readwrite' }) : perm);
        if (granted === 'granted') {
          const manifestRecords = buildManifestRecords(exportMetaByUid);
          const xmlString = buildImportXmlManifest(manifestRecords, { sourceFolder: sourceFolderName });
          const xmlFilename = formatManifestFilename();
          const writeRes = await writeApprovedOutputsToFolder(dirHandle, manifestRecords, xmlString, xmlFilename);
          localNote = ` Saved ${writeRes.writtenFiles} renamed file(s) + ${xmlFilename} to "${sourceFolderName}".`;
        }
      } catch (writeErr) {
        localNote = ` (Local write-back skipped: ${writeErr.message})`;
      }
    }

    const commitCount = commitResult.commits.length;
    setCommitStatus(`✅ Committed ${committedInRun.length} card${committedInRun.length === 1 ? '' : 's'} in ${commitCount} atomic commit${commitCount === 1 ? '' : 's'}!${localNote}`, 'ok');
    updateDriftBanner();

    if (el['import-post-commit-banner'] && el['import-post-commit-text']) {
      el['import-post-commit-banner'].hidden = false;
      el['import-post-commit-text'].textContent = `Done! ${committedInRun.length} approved card${committedInRun.length === 1 ? '' : 's'} are now live in your Vault.`;
      const priceBtn = el['import-price-new-btn'];
      if (priceBtn) {
        if (newlyImportedInRun > 0) {
          priceBtn.hidden = false;
          priceBtn.disabled = false;
          priceBtn.textContent = `⚡ Price ${newlyImportedInRun} Newly Imported Card${newlyImportedInRun === 1 ? '' : 's'}`;
        } else {
          priceBtn.hidden = true;
        }
      }
    }
  } catch (err) {
    if (committedInRun.length > 0) {
      updateDriftBanner();
      const committedLabel = highestCommittedChunk > 1
        ? `chunks 1-${highestCommittedChunk}`
        : `chunk ${highestCommittedChunk}`;
      const failedChunkNum = highestCommittedChunk + 1;
      setCommitStatus(
        `⚠️ Committed ${committedInRun.length} card${committedInRun.length === 1 ? '' : 's'} (${committedLabel}), failed on chunk ${failedChunkNum}: ${err.message} — remaining cards stay ready to retry safely`,
        'err'
      );
    } else {
      setCommitStatus(`❌ Commit failed: ${err.message}`, 'err');
    }
  } finally {
    isCommitting = false;
    if (activeQueueTab === 'ready') {
      renderAllQueue();
    } else {
      updateCountsAndButtons();
    }
  }
}

async function handleChooseFolder() {
  if (isScanning) return;
  if (typeof globalThis.showDirectoryPicker === 'function') {
    try {
      let handle;
      let writable = false;
      try {
        handle = await globalThis.showDirectoryPicker({ mode: 'readwrite' });
        writable = true;
      } catch (err) {
        if (err?.name === 'AbortError') return;
        handle = await globalThis.showDirectoryPicker();
        writable = false;
      }
      dirHandle = handle;
      dirWritable = writable;
      sourceFolderName = handle.name || '';
      updateWriteLocalCheckboxState();

      // Strictly direct top-level entries only — never recurse into subfolders.
      const files = [];
      for await (const entry of handle.values()) {
        if (entry.kind !== 'file') continue;
        if (!isTopLevelFileEntry(entry)) continue;
        const file = await entry.getFile();
        files.push(file);
      }
      if (!files.length) {
        getBridge()?.showToast?.('No top-level files found in that folder.');
        return;
      }
      await runBatchPipeline(files);
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      getBridge()?.showToast?.(`Folder picker unavailable (${err.message}) — using fallback.`);
    }
  }
  el['import-folder-input']?.click();
}

async function extractTopLevelDroppedFiles(dataTransfer) {
  const dtItems = Array.from(dataTransfer?.items || []);
  const hasEntries = dtItems.some((it) => typeof it.webkitGetAsEntry === 'function');
  if (hasEntries) {
    const out = [];
    for (const dtItem of dtItems) {
      const entry = dtItem.webkitGetAsEntry?.();
      if (!entry) continue;
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        if (isTopLevelFileEntry(file)) out.push(file);
      } else if (entry.isDirectory) {
        sourceFolderName = sourceFolderName || entry.name || '';
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch || !batch.length) break;
          for (const child of batch) {
            if (!child.isFile) continue;
            const file = await new Promise((resolve, reject) => child.file(resolve, reject));
            if (isTopLevelFileEntry(file)) out.push(file);
          }
        }
      }
    }
    return out;
  }
  return Array.from(dataTransfer?.files || []).filter((f) => isTopLevelFileEntry(f));
}

function bindFieldEditListeners() {
  const getCurrent = () => getActiveReviewItem().item;

  el['import-ed-action']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    const val = el['import-ed-action'].value;
    item.action = val === 'skip'
      ? (SKIP_ACTIONS.has(item.originalSkipAction) ? item.originalSkipAction : 'skip-user')
      : val;
    updateApproveButtonLabel(item);
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-set']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.setName = el['import-ed-set'].value;
    refreshDisplayOptions(item.setName, item.displayId);
    item.displayId = Number(el['import-ed-display']?.value) || item.displayId;
    refreshCharacterDatalist(item.setName, item.displayId);
    refreshParallelDropdown(item);
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-display']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.displayId = Number(el['import-ed-display'].value) || item.displayId;
    if (LANDSCAPE_DISPLAYS.has(item.displayId) && item.orientation !== 'landscape') {
      item.orientation = 'landscape';
      if (el['import-ed-orientation']) el['import-ed-orientation'].value = 'landscape';
      if (reprocessTimer) {
        clearTimeout(reprocessTimer);
        reprocessTimer = null;
      }
      item._cropEditRev = (item._cropEditRev || 0) + 1;
      item.cropDirty = true;
      void reprocessItemImage(item);
    }
    refreshCharacterDatalist(item.setName, item.displayId);
    refreshParallelDropdown(item);
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-cardnum']?.addEventListener('input', () => {
    const item = getCurrent();
    if (!item) return;
    item.cardNum = el['import-ed-cardnum'].value;
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-character']?.addEventListener('input', () => {
    const item = getCurrent();
    if (!item) return;
    item.character = el['import-ed-character'].value;
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-artist']?.addEventListener('input', () => {
    const item = getCurrent();
    if (!item) return;
    item.artist = el['import-ed-artist'].value;
    renderValidationBox(item);
  });

  el['import-ed-serial']?.addEventListener('input', () => {
    const item = getCurrent();
    if (!item) return;
    item.serial = el['import-ed-serial'].value;
    refreshParallelDropdown(item);
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-parallel-pick']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    const picked = el['import-ed-parallel-pick'].value;
    if (picked) {
      item.parallel = picked;
      if (el['import-ed-parallel']) el['import-ed-parallel'].value = picked;
    }
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-parallel']?.addEventListener('input', () => {
    const item = getCurrent();
    if (!item) return;
    item.parallel = el['import-ed-parallel'].value;
    renderValidationBox(item);
    updateCountsAndButtons();
  });

  el['import-ed-orientation']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.orientation = el['import-ed-orientation'].value === 'landscape' ? 'landscape' : 'portrait';
    item.customQuadPx = null;
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void reprocessItemImage(item, { resetCropQuad: true });
  });

  el['import-rotate-btn']?.addEventListener('click', () => {
    const item = getCurrent();
    if (!item) return;
    item.rotationDeg = ((Number(item.rotationDeg) || 0) + 90) % 360;
    item.customQuadPx = null;
    item.useFullImage = false;
    if (el['import-full-img-chk']) el['import-full-img-chk'].checked = false;
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void (async () => {
      await reprocessItemImage(item);
      if (activeQueueTab === 'review' && activeReviewItemId === item.uid) {
        mountEditorForItem(item);
      }
    })();
  });

  el['import-reset-crop-btn']?.addEventListener('click', () => {
    const item = getCurrent();
    if (!item) return;
    item.customQuadPx = null;
    item.useFullImage = false;
    if (el['import-full-img-chk']) el['import-full-img-chk'].checked = false;
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void reprocessItemImage(item, { resetCropQuad: true });
  });

  el['import-full-img-chk']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.useFullImage = Boolean(el['import-full-img-chk'].checked);
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void reprocessItemImage(item, { resetCropQuad: true });
  });

  el['import-enhance-chk']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.enhance = Boolean(el['import-enhance-chk'].checked);
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void reprocessItemImage(item);
  });

  el['import-boost-serial-chk']?.addEventListener('change', () => {
    const item = getCurrent();
    if (!item) return;
    item.boostSerial = Boolean(el['import-boost-serial-chk'].checked);
    if (reprocessTimer) {
      clearTimeout(reprocessTimer);
      reprocessTimer = null;
    }
    item._cropEditRev = (item._cropEditRev || 0) + 1;
    item.cropDirty = true;
    void reprocessItemImage(item);
  });
}

function handleStudioKeydown(ev) {
  if (!modalEl || !modalEl.classList.contains('open')) return;
  if (activeQueueTab !== 'review') return;
  if (el['import-step2']?.hidden) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

  const active = document.activeElement;
  if (active && typeof active.matches === 'function' && active.matches('input, select, textarea, [contenteditable="true"]')) {
    return;
  }

  // Only respond when no nested modal sits above #import-studio-modal
  const openBackdrops = document.querySelectorAll('.modal-backdrop.open');
  if (openBackdrops.length > 1 && openBackdrops[openBackdrops.length - 1] !== modalEl) return;

  if (ev.key === 'Enter') {
    if (active && active.tagName === 'BUTTON' && active.id !== 'import-approve-btn') return;
    ev.preventDefault();
    void approveCurrentReviewItem();
  } else if (ev.key === 's' || ev.key === 'S') {
    ev.preventDefault();
    void skipCurrentReviewItem();
  } else if (ev.key === 'ArrowLeft') {
    ev.preventDefault();
    void advanceReview(-1);
  } else if (ev.key === 'ArrowRight') {
    ev.preventDefault();
    void advanceReview(1);
  }
}

function closeImportStudio() {
  const activeItem = activeQueueTab === 'review' ? getActiveReviewItem().item : null;
  destroyCropEditor();
  for (const it of items) {
    releaseProcCanvases(it.proc);
  }
  if (activeItem?.cropDirty) {
    releaseAllNonActiveSourceCanvases(activeItem.uid);
    void flushPendingCropReprocess(activeItem, { releaseAfter: true });
  } else {
    releaseAllNonActiveSourceCanvases(null);
  }
  getBridge()?.closeModalDialog?.(modalEl);
}

function bindListenersOnce() {
  if (listenersBound) return;
  listenersBound = true;

  el['import-studio-close-btn']?.addEventListener('click', closeImportStudio);
  modalEl?.addEventListener('click', (ev) => {
    if (ev.target === modalEl) closeImportStudio();
  });

  el['import-choose-folder-btn']?.addEventListener('click', () => {
    void handleChooseFolder();
  });
  el['import-choose-files-btn']?.addEventListener('click', () => {
    if (!isScanning) el['import-files-input']?.click();
  });

  el['import-folder-input']?.addEventListener('change', (ev) => {
    const rawFiles = Array.from(ev.target.files || []);
    ev.target.value = '';
    dirHandle = null;
    dirWritable = false;
    updateWriteLocalCheckboxState();
    const firstRel = rawFiles[0]?.webkitRelativePath || '';
    sourceFolderName = firstRel.includes('/') ? firstRel.split('/')[0] : '';
    const topLevel = rawFiles.filter((f) => isTopLevelFileEntry(f));
    if (!topLevel.length) {
      getBridge()?.showToast?.('No top-level files found in that folder.');
      return;
    }
    void runBatchPipeline(topLevel);
  });

  el['import-files-input']?.addEventListener('change', (ev) => {
    const files = Array.from(ev.target.files || []).filter((f) => isTopLevelFileEntry(f));
    ev.target.value = '';
    dirHandle = null;
    dirWritable = false;
    sourceFolderName = '';
    updateWriteLocalCheckboxState();
    if (!files.length) return;
    void runBatchPipeline(files);
  });

  const dz = el['import-dropzone'];
  if (dz) {
    dz.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      dz.classList.add('is-dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz.addEventListener('drop', (ev) => {
      ev.preventDefault();
      dz.classList.remove('is-dragover');
      if (isScanning) return;
      dirHandle = null;
      dirWritable = false;
      sourceFolderName = '';
      updateWriteLocalCheckboxState();
      void (async () => {
        const files = await extractTopLevelDroppedFiles(ev.dataTransfer);
        if (!files.length) {
          getBridge()?.showToast?.('No top-level image files found in drop.');
          return;
        }
        await runBatchPipeline(files);
      })();
    });
  }

  el['import-cancel-btn']?.addEventListener('click', () => {
    cancelRequested = true;
    if (el['import-cancel-btn']) {
      el['import-cancel-btn'].disabled = true;
      el['import-cancel-btn'].textContent = 'Stopping...';
    }
  });

  el['import-tab-review']?.addEventListener('click', () => { void switchQueueTab('review'); });
  el['import-tab-ready']?.addEventListener('click', () => { void switchQueueTab('ready'); });
  el['import-tab-skipped']?.addEventListener('click', () => { void switchQueueTab('skipped'); });

  el['import-prev-btn']?.addEventListener('click', () => { void advanceReview(-1); });
  el['import-next-btn']?.addEventListener('click', () => { void advanceReview(1); });
  el['import-skip-btn']?.addEventListener('click', () => { void skipCurrentReviewItem(); });
  el['import-approve-btn']?.addEventListener('click', () => { void approveCurrentReviewItem(); });

  el['import-commit-btn']?.addEventListener('click', () => {
    void handleCommitBatch();
  });
  el['import-export-xml-btn']?.addEventListener('click', handleExportXmlManifest);
  el['import-price-new-btn']?.addEventListener('click', () => {
    const btn = el['import-price-new-btn'];
    if (btn) btn.disabled = true;
    void (async () => {
      try {
        await getBridge()?.dispatchUnpricedRevaluation?.();
        getBridge()?.showToast?.('Valuation workflow dispatched — check Estimated Values tab shortly.');
      } catch (err) {
        if (btn) btn.disabled = false;
        setCommitStatus(`Could not trigger valuation run: ${err.message}`, 'err');
      }
    })();
  });

  bindFieldEditListeners();
  document.addEventListener('keydown', handleStudioKeydown);
}

/**
 * Open the lazy-loaded Batch Card Auto-Import Studio modal.
 */
export async function openImportStudio() {
  const bridge = getBridge();
  if (!bridge) {
    throw new Error('VAULT_IMPORT_BRIDGE is not initialized.');
  }
  cacheDom();
  if (!modalEl) {
    throw new Error('#import-studio-modal not found in index.html.');
  }

  bindListenersOnce();
  catalog = await bridge.getCatalogSnapshot();
  displaysById = new Map((catalog.displays || []).map((d) => [d.id, d]));
  importManifest = await bridge.loadImportManifest();
  dedupeIndex = buildVaultDedupeIndex({
    cards: catalog.cards,
    statusOverrides: catalog.statusOverrides,
    deletedIds: catalog.customStore?.deletedIds || [],
    manifest: importManifest
  });

  updateDriftBanner();
  updateWriteLocalCheckboxState();
  updateCountsAndButtons();

  bridge.openModalDialog(modalEl, closeImportStudio, el['import-choose-folder-btn']);

  // Lazy-load OpenCV.js asynchronously without blocking the modal opening
  if (el['import-cv-status']) {
    el['import-cv-status'].textContent = 'Loading OpenCV vision engine (~3 MB)...';
    el['import-cv-status'].className = 'pill import-cv-pill';
  }
  void ensureOpenCvLoaded((msg) => {
    if (!el['import-cv-status']) return;
    el['import-cv-status'].textContent = msg;
    const isReady = /ready/i.test(msg);
    el['import-cv-status'].className = isReady ? 'pill import-cv-pill is-ready' : 'pill import-cv-pill';
  });
}

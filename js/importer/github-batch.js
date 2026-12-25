// Atomic GitHub Git Data API Batch Committer (V1.24)
// Pure ES module — zero window.* globals and zero GBP/valuation fields.

import { pruneImportManifest } from './dedupe.js';

const DEFAULT_CHUNK_SIZE = 40;
const MAX_CHUNK_SIZE = 40;
const DEFAULT_BLOB_CONCURRENCY = 4;
const MAX_BLOB_CONCURRENCY = 4;
const DEFAULT_RETRY_BASE_MS = 250;
const MAX_HTTP_RETRIES = 3;
const MAX_REBASE_ATTEMPTS = 4; // 1 initial attempt + 3 retries on HTTP 422

const VALID_ACTIONS = new Set(['add-custom', 'fill-slot', 'replace-photo']);
const EMPTY_MANIFEST = () => ({ version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} });

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  const step = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function encodePathSegments(repoPath) {
  return String(repoPath || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validateGhConfig(ghConfig) {
  if (!ghConfig || typeof ghConfig !== 'object') {
    throw new Error('GitHub configuration is required.');
  }
  const owner = String(ghConfig.owner || '').trim();
  const repo = String(ghConfig.repo || '').trim();
  const branch = String(ghConfig.branch || 'main').trim() || 'main';
  const token = String(ghConfig.token || '').trim();
  if (!owner || !repo || !token) {
    throw new Error('GitHub owner, repo, and token are required.');
  }
  return { owner, repo, branch, token };
}

function normalizeRecord(record, index) {
  if (!record || typeof record !== 'object') {
    throw new Error(`approvedRecords[${index}] must be an object.`);
  }
  if (!VALID_ACTIONS.has(record.action)) {
    throw new Error(`approvedRecords[${index}] has unsupported action "${record.action}".`);
  }
  const folder = String(record.folder || '').trim();
  const baseFilename = String(record.baseFilename || '').trim();
  if (!folder || !baseFilename) {
    throw new Error(`approvedRecords[${index}] requires folder and baseFilename.`);
  }
  if (typeof record.fullBase64 !== 'string' || !record.fullBase64) {
    throw new Error(`approvedRecords[${index}] requires fullBase64.`);
  }
  if (typeof record.thumbBase64 !== 'string' || !record.thumbBase64) {
    throw new Error(`approvedRecords[${index}] requires thumbBase64.`);
  }
  const fullExt = record.fullExt === undefined || record.fullExt === null
    ? 'webp'
    : String(record.fullExt).toLowerCase();
  if (fullExt !== 'webp' && fullExt !== 'jpg') {
    throw new Error(`approvedRecords[${index}] has invalid fullExt "${record.fullExt}".`);
  }
  if (record.action === 'add-custom' && (!record.cardObj || !record.cardObj.id)) {
    throw new Error(`approvedRecords[${index}] add-custom requires cardObj with id.`);
  }
  if ((record.action === 'fill-slot' || record.action === 'replace-photo') && !record.targetCardId) {
    throw new Error(`approvedRecords[${index}] ${record.action} requires targetCardId.`);
  }

  return {
    ...record,
    folder,
    baseFilename,
    fullExt,
    fullPath: `assets/cards/${folder}/${baseFilename}.${fullExt}`,
    thumbPath: `assets/thumbs/${folder}/${baseFilename}.webp`
  };
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function isRetryableStatus(status) {
  return status === 403 || status === 429 || (status >= 500 && status <= 599);
}

async function readErrorMessage(res) {
  try {
    const text = await res.text();
    if (!text) return `GitHub API error (${res.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.message === 'string' && parsed.message.trim()) {
        return `${parsed.message.trim()} (${res.status})`;
      }
    } catch (_) {
      // Plain-text upstream error body
    }
    return `${text.slice(0, 200)} (${res.status})`;
  } catch (_) {
    return `GitHub API error (${res.status})`;
  }
}

async function fetchWithRetry(fetchImpl, url, init, retryBaseMs) {
  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_HTTP_RETRIES; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_HTTP_RETRIES) {
        await sleep(retryBaseMs * (2 ** attempt));
        continue;
      }
      throw lastErr;
    }

    if (isRetryableStatus(res.status) && attempt < MAX_HTTP_RETRIES) {
      let delayMs = retryBaseMs * (2 ** attempt);
      if (retryBaseMs > 0 && res.headers && typeof res.headers.get === 'function') {
        const retryAfter = Number(res.headers.get('Retry-After'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) {
          delayMs = Math.min(retryAfter * 1000, 10000);
        }
      }
      await sleep(delayMs);
      continue;
    }

    return res;
  }
  throw lastErr || new Error('GitHub request failed after retries.');
}

async function runWithConcurrency(items, limit, workerFn) {
  if (!items.length) return;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await workerFn(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

function inferSetLabel(record) {
  const raw = String(record.setName || record.cardObj?.set || record.folder || '').toLowerCase();
  if (raw.includes('sapphire')) return 'Sapphire';
  if (raw.includes('neon')) return 'Neon';
  if (raw.includes('chrome') || raw.includes('moon-girl') || raw.includes('devil-dinosaur')) return 'Chrome';
  return 'Other';
}

function buildCommitMessage(chunk, chunkIndex, totalChunks) {
  const counts = new Map();
  for (const rec of chunk) {
    const lbl = inferSetLabel(rec);
    counts.set(lbl, (counts.get(lbl) || 0) + 1);
  }
  const breakdown = [...counts.entries()].map(([lbl, n]) => `${lbl}: ${n}`).join(', ');
  const noun = chunk.length === 1 ? 'card' : 'cards';
  const suffix = totalChunks > 1 ? ` [chunk ${chunkIndex + 1}/${totalChunks}]` : '';
  return `feat(import): batch import ${chunk.length} ${noun} (${breakdown})${suffix}`;
}

async function fetchJsonOverlay({ fetchImpl, apiRoot, headers, repoPath, ref, tolerate404, fallback, retryBaseMs }) {
  const url = `${apiRoot}/contents/${encodePathSegments(repoPath)}?ref=${encodeURIComponent(ref)}`;
  const res = await fetchWithRetry(
    fetchImpl,
    url,
    {
      method: 'GET',
      headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
      cache: 'no-store'
    },
    retryBaseMs
  );

  if (res.status === 404 && tolerate404) {
    return fallback();
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${repoPath}: ${await readErrorMessage(res)}`);
  }

  const text = await res.text();
  if (!text || !text.trim()) {
    return fallback();
  }
  const parsed = JSON.parse(text);
  // Handle standard Contents JSON envelope if a mock or proxy ignores Accept: raw+json
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    parsed.type === 'file' &&
    parsed.encoding === 'base64' &&
    typeof parsed.content === 'string'
  ) {
    const decoded = base64ToUtf8(parsed.content);
    return decoded.trim() ? JSON.parse(decoded) : fallback();
  }
  return parsed;
}

function cloneCustomStore(raw) {
  const cards = Array.isArray(raw) ? raw : (Array.isArray(raw?.cards) ? raw.cards : []);
  const deletedIds = Array.isArray(raw?.deletedIds) ? raw.deletedIds : [];
  return {
    cards: cards.filter(c => c && c.id).map(c => ({ ...c })),
    deletedIds: [...new Set(deletedIds.filter(Boolean))]
  };
}

function cloneStatusOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, ov] of Object.entries(raw)) {
    if (ov && typeof ov === 'object') {
      out[id] = { ...ov };
    }
  }
  return out;
}

function cloneManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_MANIFEST();
  const sourceHashes = {};
  if (raw.sourceHashes && typeof raw.sourceHashes === 'object') {
    for (const [sha, entry] of Object.entries(raw.sourceHashes)) {
      sourceHashes[sha] = entry && typeof entry === 'object' ? { ...entry } : entry;
    }
  }
  const cropDHashes = {};
  if (raw.cropDHashes && typeof raw.cropDHashes === 'object') {
    for (const [id, dHash] of Object.entries(raw.cropDHashes)) {
      cropDHashes[id] = dHash;
    }
  }
  return {
    version: 1,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    sourceHashes,
    cropDHashes
  };
}

function buildOwnedCardIdsSet({ customStore, statusOverrides, manifest, chunkCardIds, baseCards, ownedCardIds }) {
  const deletedSet = new Set(customStore.deletedIds || []);
  const customCardIds = new Set(
    (customStore.cards || [])
      .map(c => c && c.id)
      .filter(id => id && !deletedSet.has(id))
  );
  const owned = new Set(customCardIds);

  if (Array.isArray(baseCards)) {
    for (const card of baseCards) {
      if (!card || !card.id || deletedSet.has(card.id)) continue;
      const ov = statusOverrides[card.id];
      const isMissing = ov && typeof ov.missing === 'boolean' ? ov.missing : Boolean(card.missing);
      if (!isMissing) owned.add(card.id);
    }
  } else if (ownedCardIds) {
    for (const id of ownedCardIds) {
      if (!id || deletedSet.has(id)) continue;
      const ov = statusOverrides[id];
      if (ov && ov.missing === true) continue;
      owned.add(id);
    }
  } else {
    // Fallback when caller does not supply baseCards: retain non-deleted, non-missing base IDs already referenced in manifest,
    // while pruning deleted IDs and orphaned custom-* IDs no longer present in customStore.cards.
    for (const [id, ov] of Object.entries(statusOverrides)) {
      if (id && !deletedSet.has(id) && ov && ov.missing === false) {
        if (!id.startsWith('custom-') || customCardIds.has(id)) owned.add(id);
      }
    }
    const candidateIds = new Set(chunkCardIds);
    for (const entry of Object.values(manifest.sourceHashes || {})) {
      const cardId = typeof entry === 'string' ? entry : entry?.cardId;
      if (cardId) candidateIds.add(cardId);
    }
    for (const cardId of Object.keys(manifest.cropDHashes || {})) {
      if (cardId) candidateIds.add(cardId);
    }
    for (const id of candidateIds) {
      if (!id || deletedSet.has(id)) continue;
      if (statusOverrides[id] && statusOverrides[id].missing === true) continue;
      if (id.startsWith('custom-') && !customCardIds.has(id)) continue;
      owned.add(id);
    }
  }

  for (const id of chunkCardIds) {
    if (id && !deletedSet.has(id) && !(statusOverrides[id] && statusOverrides[id].missing === true)) {
      owned.add(id);
    }
  }
  return { owned, deletedSet };
}

function applyChunkMutations({ chunk, remoteCustom, remoteStatus, remoteManifest, baseCards, ownedCardIds, now }) {
  const customStore = cloneCustomStore(remoteCustom);
  const statusOverrides = cloneStatusOverrides(remoteStatus);
  const manifest = cloneManifest(remoteManifest);
  const chunkCardIds = new Set();

  for (const rec of chunk) {
    let manifestCardId = null;

    if (rec.action === 'add-custom') {
      const nextCard = {
        ...rec.cardObj,
        folder: rec.folder,
        baseFilename: rec.baseFilename,
        recommendedPath: rec.fullPath,
        hasPhoto: true,
        missing: false,
        isCustom: true,
        updatedAt: Number.isFinite(rec.cardObj.updatedAt) ? rec.cardObj.updatedAt : now
      };
      const existingIdx = customStore.cards.findIndex(c => c.id === nextCard.id);
      if (existingIdx !== -1) {
        customStore.cards[existingIdx] = nextCard;
      } else {
        customStore.cards.push(nextCard);
      }
      customStore.deletedIds = customStore.deletedIds.filter(id => id !== nextCard.id);
      manifestCardId = nextCard.id;
    } else if (rec.action === 'fill-slot') {
      const prev = statusOverrides[rec.targetCardId] ? { ...statusOverrides[rec.targetCardId] } : {};
      prev.missing = false;
      prev.updatedAt = now;
      delete prev.needsPhoto;
      if (rec.serial !== undefined && rec.serial !== null && String(rec.serial).trim() !== '') {
        prev.serial = String(rec.serial).trim();
      }
      if (rec.fullExt === 'webp') {
        prev.photoExt = 'webp';
      } else {
        delete prev.photoExt;
      }
      statusOverrides[rec.targetCardId] = prev;
      manifestCardId = rec.targetCardId;
    } else if (rec.action === 'replace-photo') {
      const customIdx = customStore.cards.findIndex(c => c.id === rec.targetCardId);
      if (customIdx !== -1) {
        customStore.cards[customIdx] = {
          ...customStore.cards[customIdx],
          recommendedPath: rec.fullPath,
          hasPhoto: true,
          updatedAt: now
        };
        if (statusOverrides[rec.targetCardId] && statusOverrides[rec.targetCardId].photoExt) {
          const prev = { ...statusOverrides[rec.targetCardId], updatedAt: now };
          delete prev.photoExt;
          delete prev.needsPhoto;
          statusOverrides[rec.targetCardId] = prev;
        }
      } else {
        const prev = statusOverrides[rec.targetCardId] ? { ...statusOverrides[rec.targetCardId] } : {};
        prev.updatedAt = now;
        if (prev.missing === true) prev.missing = false;
        delete prev.needsPhoto;
        if (rec.fullExt === 'webp') {
          prev.photoExt = 'webp';
        } else {
          delete prev.photoExt;
        }
        statusOverrides[rec.targetCardId] = prev;
      }
      manifestCardId = rec.targetCardId;
    }

    if (manifestCardId) {
      chunkCardIds.add(manifestCardId);
      if (typeof rec.sourceSha256 === 'string' && rec.sourceSha256.trim()) {
        manifest.sourceHashes[rec.sourceSha256.trim().toLowerCase()] = {
          cardId: manifestCardId,
          importedAt: now
        };
      }
      if (typeof rec.cropDHash === 'string' && rec.cropDHash.trim()) {
        manifest.cropDHashes[manifestCardId] = rec.cropDHash.trim().toLowerCase();
      }
    }
  }

  const { owned, deletedSet } = buildOwnedCardIdsSet({
    customStore,
    statusOverrides,
    manifest,
    chunkCardIds,
    baseCards,
    ownedCardIds
  });

  const prunedManifest = pruneImportManifest(manifest, owned, deletedSet);
  prunedManifest.updatedAt = now;

  return {
    customStore,
    statusOverrides,
    manifest: prunedManifest
  };
}

export async function commitImportBatch({
  ghConfig,
  approvedRecords,
  fetchImpl = globalThis.fetch,
  chunkSize = DEFAULT_CHUNK_SIZE,
  blobConcurrency = DEFAULT_BLOB_CONCURRENCY,
  retryBaseMs = DEFAULT_RETRY_BASE_MS,
  onProgress = null,
  onChunkCommitted = null,
  baseCards = null,
  ownedCardIds = null
} = {}) {
  const { owner, repo, branch, token } = validateGhConfig(ghConfig);
  if (!Array.isArray(approvedRecords)) {
    throw new TypeError('approvedRecords must be an array.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('A fetch implementation is required.');
  }

  if (approvedRecords.length === 0) {
    return {
      commits: [],
      updatedCustomStore: null,
      updatedStatusOverrides: null,
      updatedManifest: null,
      uploadedImagePaths: []
    };
  }

  const normalized = approvedRecords.map((rec, i) => normalizeRecord(rec, i));
  const effectiveChunkSize = Math.min(MAX_CHUNK_SIZE, Math.max(1, Math.floor(Number(chunkSize) || DEFAULT_CHUNK_SIZE)));
  const effectiveConcurrency = Math.min(MAX_BLOB_CONCURRENCY, Math.max(1, Math.floor(Number(blobConcurrency) || DEFAULT_BLOB_CONCURRENCY)));
  const effectiveRetryBaseMs = retryBaseMs === undefined || retryBaseMs === null ? DEFAULT_RETRY_BASE_MS : Math.max(0, Number(retryBaseMs));

  const apiRoot = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const encodedBranch = encodePathSegments(branch);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  const emit = (payload) => {
    if (typeof onProgress === 'function') {
      try { onProgress(payload); } catch (_) {}
    }
  };

  async function uploadBase64Blob(base64Content) {
    const res = await fetchWithRetry(
      fetchImpl,
      `${apiRoot}/git/blobs`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: base64Content, encoding: 'base64' }),
        cache: 'no-store'
      },
      effectiveRetryBaseMs
    );
    if (!res.ok) {
      throw new Error(`Failed to upload Git blob: ${await readErrorMessage(res)}`);
    }
    const data = await res.json();
    if (!data || !data.sha) {
      throw new Error('GitHub blob upload response did not include a sha.');
    }
    return data.sha;
  }

  const chunks = chunkArray(normalized, effectiveChunkSize);
  const blobShaCache = new Map();
  const uploadedImagePathSet = new Set();
  const commits = [];
  let updatedCustomStore = null;
  let updatedStatusOverrides = null;
  let updatedManifest = null;

  try {
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
      const chunk = chunks[chunkIndex];

      // 1. Collect unique image blobs for this chunk and upload with bounded concurrency.
      const pendingByPath = new Map();
      for (const rec of chunk) {
        if (!blobShaCache.has(rec.fullPath) && !pendingByPath.has(rec.fullPath)) {
          pendingByPath.set(rec.fullPath, rec.fullBase64);
        }
        if (!blobShaCache.has(rec.thumbPath) && !pendingByPath.has(rec.thumbPath)) {
          pendingByPath.set(rec.thumbPath, rec.thumbBase64);
        }
      }

    const uploadItems = [...pendingByPath.entries()].map(([repoPath, base64]) => ({ repoPath, base64 }));
    let uploadedCount = 0;
    await runWithConcurrency(uploadItems, effectiveConcurrency, async ({ repoPath, base64 }) => {
      const sha = await uploadBase64Blob(base64);
      blobShaCache.set(repoPath, sha);
      uploadedCount++;
      emit({
        phase: 'uploading-blobs',
        chunkIndex,
        totalChunks: chunks.length,
        done: uploadedCount,
        total: uploadItems.length,
        path: repoPath
      });
    });

    const commitMessage = buildCommitMessage(chunk, chunkIndex, chunks.length);
    const chunkImagePaths = [];
    const seenChunkPaths = new Set();
    for (const rec of chunk) {
      if (!seenChunkPaths.has(rec.fullPath)) {
        seenChunkPaths.add(rec.fullPath);
        chunkImagePaths.push(rec.fullPath);
      }
      if (!seenChunkPaths.has(rec.thumbPath)) {
        seenChunkPaths.add(rec.thumbPath);
        chunkImagePaths.push(rec.thumbPath);
      }
    }

    // 2. Rebase-retry loop on HTTP 422 non-fast-forward without re-uploading cached image blobs.
    let committed = false;
    for (let attempt = 1; attempt <= MAX_REBASE_ATTEMPTS; attempt++) {
      emit({
        phase: 'merging-overlays',
        chunkIndex,
        totalChunks: chunks.length,
        attempt
      });

      const refRes = await fetchWithRetry(
        fetchImpl,
        `${apiRoot}/git/ref/heads/${encodedBranch}`,
        { method: 'GET', headers, cache: 'no-store' },
        effectiveRetryBaseMs
      );
      if (!refRes.ok) {
        throw new Error(`Failed to read branch ref heads/${branch}: ${await readErrorMessage(refRes)}`);
      }
      const refData = await refRes.json();
      const headSha = refData?.object?.sha;
      if (!headSha) {
        throw new Error(`Branch ref heads/${branch} did not return a commit sha.`);
      }

      const headCommitRes = await fetchWithRetry(
        fetchImpl,
        `${apiRoot}/git/commits/${encodeURIComponent(headSha)}`,
        { method: 'GET', headers, cache: 'no-store' },
        effectiveRetryBaseMs
      );
      if (!headCommitRes.ok) {
        throw new Error(`Failed to read HEAD commit ${headSha}: ${await readErrorMessage(headCommitRes)}`);
      }
      const headCommitData = await headCommitRes.json();
      const baseTreeSha = headCommitData?.tree?.sha;
      if (!baseTreeSha) {
        throw new Error(`Commit ${headSha} did not return a base tree sha.`);
      }

      const [remoteCustom, remoteStatus, remoteManifest] = await Promise.all([
        fetchJsonOverlay({
          fetchImpl,
          apiRoot,
          headers,
          repoPath: 'js/custom-cards.json',
          ref: headSha,
          tolerate404: true,
          fallback: () => ({ cards: [], deletedIds: [] }),
          retryBaseMs: effectiveRetryBaseMs
        }),
        fetchJsonOverlay({
          fetchImpl,
          apiRoot,
          headers,
          repoPath: 'js/collection-status.json',
          ref: headSha,
          tolerate404: true,
          fallback: () => ({}),
          retryBaseMs: effectiveRetryBaseMs
        }),
        fetchJsonOverlay({
          fetchImpl,
          apiRoot,
          headers,
          repoPath: 'js/import-manifest.json',
          ref: headSha,
          tolerate404: true,
          fallback: EMPTY_MANIFEST,
          retryBaseMs: effectiveRetryBaseMs
        })
      ]);

      const merged = applyChunkMutations({
        chunk,
        remoteCustom,
        remoteStatus,
        remoteManifest,
        baseCards,
        ownedCardIds,
        now: Date.now()
      });

      // Upload ONLY the 3 merged JSON overlays.
      const customJsonB64 = utf8ToBase64(`${JSON.stringify(merged.customStore)}\n`);
      const statusJsonB64 = utf8ToBase64(`${JSON.stringify(merged.statusOverrides)}\n`);
      const manifestJsonB64 = utf8ToBase64(`${JSON.stringify(merged.manifest)}\n`);

      const [customBlobSha, statusBlobSha, manifestBlobSha] = await Promise.all([
        uploadBase64Blob(customJsonB64),
        uploadBase64Blob(statusJsonB64),
        uploadBase64Blob(manifestJsonB64)
      ]);

      const treeEntries = chunkImagePaths.map(repoPath => ({
        path: repoPath,
        mode: '100644',
        type: 'blob',
        sha: blobShaCache.get(repoPath)
      }));
      treeEntries.push(
        { path: 'js/custom-cards.json', mode: '100644', type: 'blob', sha: customBlobSha },
        { path: 'js/collection-status.json', mode: '100644', type: 'blob', sha: statusBlobSha },
        { path: 'js/import-manifest.json', mode: '100644', type: 'blob', sha: manifestBlobSha }
      );

      emit({
        phase: 'committing',
        chunkIndex,
        totalChunks: chunks.length,
        attempt
      });

      const treeRes = await fetchWithRetry(
        fetchImpl,
        `${apiRoot}/git/trees`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
          cache: 'no-store'
        },
        effectiveRetryBaseMs
      );
      if (!treeRes.ok) {
        throw new Error(`Failed to create Git tree: ${await readErrorMessage(treeRes)}`);
      }
      const treeData = await treeRes.json();

      const commitRes = await fetchWithRetry(
        fetchImpl,
        `${apiRoot}/git/commits`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: commitMessage,
            tree: treeData.sha,
            parents: [headSha]
          }),
          cache: 'no-store'
        },
        effectiveRetryBaseMs
      );
      if (!commitRes.ok) {
        throw new Error(`Failed to create Git commit: ${await readErrorMessage(commitRes)}`);
      }
      const commitData = await commitRes.json();

      const patchRes = await fetchWithRetry(
        fetchImpl,
        `${apiRoot}/git/refs/heads/${encodedBranch}`,
        {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sha: commitData.sha, force: false }),
          cache: 'no-store'
        },
        effectiveRetryBaseMs
      );

      if (patchRes.status === 422) {
        if (attempt < MAX_REBASE_ATTEMPTS) {
          emit({
            phase: 'retrying-rebase',
            chunkIndex,
            totalChunks: chunks.length,
            attempt
          });
          await sleep(effectiveRetryBaseMs * attempt);
          continue;
        }
        throw new Error(`GitHub ref update rejected as non-fast-forward after ${MAX_REBASE_ATTEMPTS - 1} rebase retries (422).`);
      }

      if (!patchRes.ok) {
        throw new Error(`Failed to update branch ref heads/${branch}: ${await readErrorMessage(patchRes)}`);
      }

      for (const repoPath of chunkImagePaths) {
        uploadedImagePathSet.add(repoPath);
      }
      updatedCustomStore = merged.customStore;
      updatedStatusOverrides = merged.statusOverrides;
      updatedManifest = merged.manifest;
      const commitEntry = {
        sha: commitData.sha,
        message: commitMessage,
        cardCount: chunk.length
      };
      commits.push(commitEntry);
      emit({
        phase: 'chunk-committed',
        chunkIndex,
        totalChunks: chunks.length,
        commitSha: commitData.sha,
        cardCount: chunk.length
      });
      if (typeof onChunkCommitted === 'function') {
        await onChunkCommitted({
          chunkIndex,
          totalChunks: chunks.length,
          chunkRecords: chunk,
          commit: commitEntry,
          updatedCustomStore,
          updatedStatusOverrides,
          updatedManifest,
          uploadedImagePaths: [...chunkImagePaths]
        });
      }
      committed = true;
      break;
    }

    if (!committed) {
      throw new Error(`Failed to commit batch chunk ${chunkIndex + 1}/${chunks.length}.`);
    }
    }
  } catch (err) {
    if (commits.length >= 1 && err && typeof err === 'object' && !err.partialResult) {
      err.partialResult = {
        commits: [...commits],
        updatedCustomStore,
        updatedStatusOverrides,
        updatedManifest,
        uploadedImagePaths: [...uploadedImagePathSet]
      };
    }
    throw err;
  }

  const uploadedImagePaths = [...uploadedImagePathSet];
  emit({
    phase: 'done',
    totalChunks: chunks.length,
    totalCards: normalized.length,
    commits
  });

  return {
    commits,
    updatedCustomStore,
    updatedStatusOverrides,
    updatedManifest,
    uploadedImagePaths
  };
}

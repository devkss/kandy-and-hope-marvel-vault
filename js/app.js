// ============================================================================
// Kandy & Hope's Marvel Card Vault — Main Application Engine (V1.23)
// [DOC §2.1] Wrapped in an IIFE to keep global scope clean (zero dependencies).
// See DESIGN.md at repository root — match any "[DOC §X.Y]" tag directly.
// ============================================================================
(function () {
  const APP_VERSION = 'V1.23';
  const ANIM_PREF_KEY = 'kh_vault_anim_paused_v1';
  const THEME_PREF_KEY = 'kh_vault_theme_v1';
  const VALID_TABS = new Set(['hope', 'chrome', 'neon', 'sapphire', 'explorer', 'sets', 'values']);
  const DISPLAY_STICKERS = {
    1: { src: 'assets/stickers/moon-girl-topps.png', alt: 'Moon Girl Topps comic sticker', cls: 'sticker-tall' },
    2: { src: 'assets/stickers/devil-dinosaur.png', alt: 'Devil Dinosaur sticker', cls: 'sticker-wide' },
    6: { src: 'assets/stickers/mg-dd-duo.png', alt: 'Moon Girl and Devil Dinosaur die-cut sticker', cls: 'sticker-duo' }
  };
  const BASE_CARDS = window.VAULT_CARDS || [];
  const BASE_CARDS_BY_ID = new Map(BASE_CARDS.map(c => [c.id, c]));
  let CARDS = [...BASE_CARDS];
  let CARDS_BY_ID = new Map();
  let CARDS_BY_DISPLAY = new Map();
  const BIOS = window.VAULT_CHARACTER_BIOS || {};
  const DISPLAYS = window.VAULT_DISPLAYS || [];
  const DISPLAYS_BY_ID = new Map(DISPLAYS.map(d => [d.id, d]));
  const SETS = window.VAULT_SETS || [];
  const ODDS = window.VAULT_ODDS || [];
  const CHASES = window.VAULT_CHASES || [];
  let CHECKLIST_REF = window.VAULT_CHECKLIST_REF || { base: {}, baseParallels: {}, insertParallels: {} };
  let checklistRefLoaded = Boolean(window.VAULT_CHECKLIST_REF && window.VAULT_CHECKLIST_REF.base && Object.keys(window.VAULT_CHECKLIST_REF.base).length);
  let checklistRefPromise = null;
  let charListPopulatedWithChecklist = false;

  async function ensureChecklistRefLoaded() {
    if (checklistRefLoaded) return CHECKLIST_REF;
    if (!checklistRefPromise) {
      const ver = encodeURIComponent(APP_VERSION.replace(/^V/i, ''));
      checklistRefPromise = fetch(`js/checklist-ref.json?v=${ver}`)
        .then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then(data => {
          if (data && typeof data === 'object') {
            CHECKLIST_REF = data;
            window.VAULT_CHECKLIST_REF = data;
            checklistRefLoaded = true;
          }
          return CHECKLIST_REF;
        })
        .catch(() => {
          checklistRefPromise = null;
          return CHECKLIST_REF;
        });
    }
    return checklistRefPromise;
  }

  // [DOC §5.2] Browser Storage Keys (localStorage & IndexedDB offline photo cache)
  const GH_STORAGE_KEY = 'kh_vault_gh_config_v1';
  const RECENT_UPLOADS_KEY = 'kh_vault_recent_uploads_v1';
  const STATUS_STORAGE_KEY = 'kh_vault_card_status_v1';
  const CUSTOM_CARDS_STORAGE_KEY = 'kh_vault_custom_cards_v1';
  const LOCAL_PHOTO_DB_NAME = 'kh_vault_local_photos_v1';
  const LOCAL_PHOTO_STORE = 'photos';

  const CHROME_INSERT_DISPLAYS = DISPLAYS.filter(d => d.isChromeInsert);
  const CHROME_INSERT_IDS = new Set(CHROME_INSERT_DISPLAYS.map(d => d.id));
  const NEON_INSERT_DISPLAYS = DISPLAYS.filter(d => d.isNeonInsert);
  const NEON_INSERT_IDS = new Set(NEON_INSERT_DISPLAYS.map(d => d.id));
  const SAPPHIRE_INSERT_DISPLAYS = DISPLAYS.filter(d => d.isSapphireInsert);
  const SAPPHIRE_INSERT_IDS = new Set(SAPPHIRE_INSERT_DISPLAYS.map(d => d.id));
  const ALL_INSERT_IDS = new Set([...CHROME_INSERT_IDS, ...NEON_INSERT_IDS, ...SAPPHIRE_INSERT_IDS]);

  function loadGHConfig() {
    try {
      const raw = localStorage.getItem(GH_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { owner: 'devkss', repo: 'kandy-and-hope-marvel-vault', branch: 'main', token: '', hasWrite: false };
  }

  function saveGHConfig(cfg) {
    try { localStorage.setItem(GH_STORAGE_KEY, JSON.stringify(cfg)); } catch (_) {}
  }

  const RECENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
  const SYNCED_IDB_TTL_MS = 10 * 60 * 1000;

  function loadRecentUploads() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_UPLOADS_KEY) || '{}');
      const now = Date.now();
      const pruned = {};
      let changed = false;
      Object.entries(raw || {}).forEach(([k, ts]) => {
        if (typeof ts === 'number' && (now - ts) < RECENT_UPLOAD_TTL_MS) {
          pruned[k] = ts;
        } else {
          changed = true;
        }
      });
      if (changed) {
        try { localStorage.setItem(RECENT_UPLOADS_KEY, JSON.stringify(pruned)); } catch (_) {}
      }
      return pruned;
    } catch (_) { return {}; }
  }

  function markRecentUpload(path) {
    const map = loadRecentUploads();
    map[path] = Date.now();
    try { localStorage.setItem(RECENT_UPLOADS_KEY, JSON.stringify(map)); } catch (_) {}
  }

  function setSessionPhoto(cardId, blobOrUrl) {
    const prev = state.sessionPhotos[cardId];
    if (prev && typeof prev === 'string' && prev.startsWith('blob:')) {
      URL.revokeObjectURL(prev);
    }
    state.sessionPhotos[cardId] = (blobOrUrl instanceof Blob)
      ? URL.createObjectURL(blobOrUrl)
      : blobOrUrl;
    return state.sessionPhotos[cardId];
  }

  function clearSessionPhoto(cardId) {
    const prev = state.sessionPhotos[cardId];
    if (prev && typeof prev === 'string' && prev.startsWith('blob:')) {
      URL.revokeObjectURL(prev);
    }
    delete state.sessionPhotos[cardId];
  }

  function loadLocalStatusOverrides() {
    try { return JSON.parse(localStorage.getItem(STATUS_STORAGE_KEY) || '{}'); } catch (_) { return {}; }
  }

  function saveLocalStatusOverrides(map) {
    try { localStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(map)); } catch (_) {}
  }

  function loadLocalCustomStore() {
    try {
      const raw = JSON.parse(localStorage.getItem(CUSTOM_CARDS_STORAGE_KEY) || 'null');
      if (Array.isArray(raw)) return { cards: raw, deletedIds: [] };
      if (raw && Array.isArray(raw.cards)) {
        return { cards: raw.cards, deletedIds: Array.isArray(raw.deletedIds) ? raw.deletedIds : [] };
      }
    } catch (_) {}
    return { cards: [], deletedIds: [] };
  }

  function saveLocalCustomStore(store) {
    try { localStorage.setItem(CUSTOM_CARDS_STORAGE_KEY, JSON.stringify(store)); } catch (_) {}
  }

  // Lightweight IndexedDB store so locally-added card photos survive page refreshes offline
  // [DOC §5.2] IndexedDB Offline Photo Blob Store (cached handle + auto-eviction of synced blobs)
  let localPhotoDbPromise = null;

  function openLocalPhotoDB() {
    if (!window.indexedDB) return Promise.resolve(null);
    if (!localPhotoDbPromise) {
      localPhotoDbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(LOCAL_PHOTO_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(LOCAL_PHOTO_STORE)) {
            db.createObjectStore(LOCAL_PHOTO_STORE);
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onclose = () => { localPhotoDbPromise = null; };
          resolve(db);
        };
        req.onerror = () => {
          localPhotoDbPromise = null;
          reject(req.error);
        };
      });
    }
    return localPhotoDbPromise;
  }

  async function saveLocalPhotoBlob(cardId, blob, syncedAt = null) {
    try {
      const db = await openLocalPhotoDB();
      if (!db) return;
      const record = { blob, syncedAt };
      await new Promise((resolve, reject) => {
        const tx = db.transaction(LOCAL_PHOTO_STORE, 'readwrite');
        tx.objectStore(LOCAL_PHOTO_STORE).put(record, cardId);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function deleteLocalPhotoBlob(cardId) {
    try {
      const db = await openLocalPhotoDB();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(LOCAL_PHOTO_STORE, 'readwrite');
        tx.objectStore(LOCAL_PHOTO_STORE).delete(cardId);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function hydrateLocalPhotoBlobs(opts = {}) {
    try {
      const db = await openLocalPhotoDB();
      if (!db) return;
      const entries = await new Promise((resolve) => {
        const out = [];
        const tx = db.transaction(LOCAL_PHOTO_STORE, 'readonly');
        const store = tx.objectStore(LOCAL_PHOTO_STORE);
        const curReq = store.openCursor();
        curReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            out.push([cursor.key, cursor.value]);
            cursor.continue();
          } else {
            resolve(out);
          }
        };
        curReq.onerror = () => resolve(out);
      });

      const now = Date.now();
      const remoteCustomIds = new Set((state.remoteCustomStore.cards || []).map(c => c && c.id).filter(Boolean));
      const cardsById = new Map(CARDS.map(c => [c.id, c]));
      const staleIds = [];
      let hydrated = 0;

      entries.forEach(([cardId, rawVal]) => {
        const isStructured = rawVal && !(rawVal instanceof Blob) && rawVal.blob instanceof Blob;
        const blob = isStructured ? rawVal.blob : (rawVal instanceof Blob ? rawVal : null);
        const syncedAt = isStructured ? rawVal.syncedAt : null;
        if (!blob) {
          staleIds.push(cardId);
          return;
        }
        // Evict GitHub-synced blobs once well past the deploy window
        if (syncedAt && (now - syncedAt) > SYNCED_IDB_TTL_MS) {
          staleIds.push(cardId);
          return;
        }
        // Evict legacy V1.18 raw Blobs whose card is already live on remote GitHub/Cloudflare
        if (!isStructured && state.remoteCustomLoaded && remoteCustomIds.has(cardId)) {
          const card = cardsById.get(cardId);
          const recentTs = card ? state.recentUploads[getCardFullImagePath(card)] : 0;
          if (!recentTs || (now - recentTs) > SYNCED_IDB_TTL_MS) {
            staleIds.push(cardId);
            return;
          }
        }
        if (!state.sessionPhotos[cardId]) {
          setSessionPhoto(cardId, blob);
          state.realPhotoLoaded[cardId] = true;
          hydrated++;
        }
      });

      if (staleIds.length > 0) {
        staleIds.forEach(id => { deleteLocalPhotoBlob(id); });
      }
      await refreshPendingLocalPhotosCount();
      if (hydrated > 0 && !opts.skipRender) {
        renderActiveTab();
        updatePhotoCounter();
      }
    } catch (_) {}
  }

  async function getPendingLocalPhotoEntries() {
    try {
      const db = await openLocalPhotoDB();
      if (!db) return [];
      const entries = await new Promise((resolve) => {
        const out = [];
        const tx = db.transaction(LOCAL_PHOTO_STORE, 'readonly');
        const curReq = tx.objectStore(LOCAL_PHOTO_STORE).openCursor();
        curReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            out.push([cursor.key, cursor.value]);
            cursor.continue();
          } else {
            resolve(out);
          }
        };
        curReq.onerror = () => resolve(out);
      });
      const pending = [];
      entries.forEach(([cardId, rawVal]) => {
        if (!CARDS_BY_ID.has(cardId)) return;
        const isStructured = rawVal && !(rawVal instanceof Blob) && rawVal.blob instanceof Blob;
        const blob = isStructured ? rawVal.blob : (rawVal instanceof Blob ? rawVal : null);
        const syncedAt = isStructured ? rawVal.syncedAt : null;
        if (blob && !syncedAt) {
          pending.push({ cardId, blob, card: CARDS_BY_ID.get(cardId) });
        }
      });
      return pending;
    } catch (_) {
      return [];
    }
  }

  async function refreshPendingLocalPhotosCount() {
    const pending = await getPendingLocalPhotoEntries();
    state.pendingLocalPhotosCount = pending.length;
    return pending.length;
  }

  function loadInitialActiveTab() {
    const rawHash = (window.location.hash || '').replace(/^#/, '').trim().toLowerCase();
    return VALID_TABS.has(rawHash) ? rawHash : 'hope';
  }

  function debounce(fn, delayMs = 150) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delayMs);
    };
  }

  function getCardFullImagePath(card) {
    if (!card) return '';
    const ov = getCardOverride(card);
    const extOverride = ov && typeof ov.photoExt === 'string' ? ov.photoExt.toLowerCase() : '';
    if (extOverride === 'webp' || extOverride === 'jpg') {
      if (card.folder && card.baseFilename) {
        return `assets/cards/${card.folder}/${card.baseFilename}.${extOverride}`;
      }
      if (typeof card.recommendedPath === 'string' && /\.(webp|jpg|jpeg|png)$/i.test(card.recommendedPath)) {
        return card.recommendedPath.replace(/\.(webp|jpg|jpeg|png)$/i, `.${extOverride}`);
      }
    }
    if (typeof card.recommendedPath === 'string' && /\.(webp|jpg|png)$/i.test(card.recommendedPath)) {
      return card.recommendedPath;
    }
    return `assets/cards/${card.folder}/${card.baseFilename}.jpg`;
  }

  function getThumbRepoPath(card) {
    return `assets/thumbs/${card.folder}/${card.baseFilename}.webp`;
  }

  // Default section status filters:
  // - Hope's Moon Girl (1) & Devil Dinosaur (2): default to 'owned'
  // - Kandy's collapsible Chrome Insert subsets (101..129): default to 'owned'
  const defaultStatusFilters = { 1: 'owned', 2: 'owned' };
  CHROME_INSERT_DISPLAYS.forEach(d => { defaultStatusFilters[d.id] = 'owned'; });
  NEON_INSERT_DISPLAYS.forEach(d => { defaultStatusFilters[d.id] = 'owned'; });
  SAPPHIRE_INSERT_DISPLAYS.forEach(d => { defaultStatusFilters[d.id] = 'owned'; });

  function loadInitialAnimPaused() {
    try {
      const saved = localStorage.getItem(ANIM_PREF_KEY);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch (_) {}
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // [DOC §5.1] Single Global In-Memory Application State
  const state = {
    animationsPaused: loadInitialAnimPaused(),
    activeTab: loadInitialActiveTab(),
    valMode: 'mid',           // 'low' | 'mid' | 'high' (used exclusively on Estimated Values tab)
    valOwnerFilter: 'all',    // 'all' (Together - default) | 'Kandy' | 'Hope'
    valSearch: '',
    sectionSort: {},          // displayId -> 'rarity' | 'name' (Hope always locked to 'rarity')
    sectionStatusFilter: defaultStatusFilters,
    collapsedBaseDisplays: {},// displayId -> true/false (D3, D5, D7 optional collapse)
    expandedInserts: {},      // displayId -> true/false (all collapsed by default)
    expandedBios: {},         // bioKey -> true/false (both collapsed by default)
    chromeInsertFilter: 'all',// 'all' | 'with-owned'
    neonInsertFilter: 'all',  // 'all' | 'with-owned'
    sapphireInsertFilter: 'all', // 'all' | 'with-owned'
    insertSearch: { chromeInsertFilter: '', neonInsertFilter: '', sapphireInsertFilter: '' },
    statusOverrides: loadLocalStatusOverrides(),
    remoteStatusOverrides: {},
    remoteStatusLoaded: false,
    customStore: loadLocalCustomStore(),
    remoteCustomStore: { cards: [], deletedIds: [] },
    remoteCustomLoaded: false,
    valuations: null,
    valuationsLoaded: false,
    pendingLocalPhotosCount: 0,
    sessionPhotos: {},
    realPhotoLoaded: {},
    recentUploads: loadRecentUploads(),
    gh: loadGHConfig(),
    stagedCardPhoto: null,
    stagedAddPhoto: null,
    stagedHeroPhoto: null,
    filters: {
      search: '',
      owner: 'all',
      display: 'all',
      set: 'all',
      sort: 'rarity',
      quickTag: 'all'
    }
  };

  function syncCardsArray() {
    const customList = (state.customStore && Array.isArray(state.customStore.cards))
      ? state.customStore.cards
      : [];
    CARDS = [...BASE_CARDS, ...customList];
    CARDS_BY_ID = new Map();
    CARDS_BY_DISPLAY = new Map();
    CARDS.forEach(c => {
      CARDS_BY_ID.set(c.id, c);
      let arr = CARDS_BY_DISPLAY.get(c.display);
      if (!arr) {
        arr = [];
        CARDS_BY_DISPLAY.set(c.display, arr);
      }
      arr.push(c);
    });
  }
  syncCardsArray();

  // ==========================================================================
  // EFFECTIVE CARD ACCESSORS (MERGING BASE DATA + STATUS OVERRIDES)
  // ==========================================================================
  // [DOC §5.1 & §2.2] Effective Card Accessors — ALWAYS use these instead of raw card fields!
  function getCardOverride(c) {
    return state.statusOverrides[c.id] || null;
  }

  function isCardMissing(c) {
    const ov = getCardOverride(c);
    if (ov && typeof ov.missing === 'boolean') return ov.missing;
    return Boolean(c.missing);
  }

  function getCardSerial(c) {
    const ov = getCardOverride(c);
    if (ov && typeof ov.serial === 'string' && ov.serial.trim() !== '') return ov.serial.trim();
    if (isCardMissing(c)) return c.printRun ? `/${c.printRun}` : 'Unnumbered';
    return c.serial;
  }

  function isOverrideManualValue(ov) {
    if (!ov || typeof ov !== 'object') return false;
    if (ov.valManual === true) return true;
    return (typeof ov.valLow === 'number' && ov.valLow > 0) || (typeof ov.valHigh === 'number' && ov.valHigh > 0);
  }

  function getCardValMeta(c) {
    if (isCardMissing(c)) {
      return { low: 0, high: 0, mid: 0, source: 'missing', hasAutoEstimate: false };
    }
    const autoEntry = state.valuations && state.valuations.cards && state.valuations.cards[c.id];
    const hasAutoEstimate = Boolean(autoEntry && ((autoEntry.low || 0) > 0 || (autoEntry.high || 0) > 0));
    const ov = getCardOverride(c);

    if (isOverrideManualValue(ov)) {
      const low = Math.max(0, Number(ov.valLow) || 0);
      const high = Math.max(low, Number(ov.valHigh) || 0);
      return {
        low,
        high,
        mid: Math.round((low + high) / 2),
        source: 'manual',
        basis: 'manual',
        note: 'Manually set by vault owner',
        sourceTitle: 'Manual Override',
        updatedAt: ov.valUpdatedAt || ov.updatedAt || null,
        hasAutoEstimate,
        autoEntry: hasAutoEstimate ? autoEntry : null
      };
    }

    if (hasAutoEstimate) {
      const low = Math.max(0, Number(autoEntry.low) || 0);
      const high = Math.max(low, Number(autoEntry.high) || 0);
      return {
        low,
        high,
        mid: Math.round((low + high) / 2),
        source: 'agent',
        basis: autoEntry.basis || 'estimated',
        note: autoEntry.note || '',
        sourceTitle: autoEntry.sourceTitle || '',
        rationale: autoEntry.rationale || '',
        comps: Array.isArray(autoEntry.comps) ? autoEntry.comps : [],
        updatedAt: autoEntry.updatedAt || (state.valuations && state.valuations.updatedAt) || null,
        hasAutoEstimate: true,
        autoEntry
      };
    }

    const low = Math.max(0, Number(c.valLow) || 0);
    const high = Math.max(low, Number(c.valHigh) || 0);
    return {
      low,
      high,
      mid: Math.round((low + high) / 2),
      source: (low > 0 || high > 0) ? 'base' : 'unpriced',
      basis: (low > 0 || high > 0) ? 'base' : 'unpriced',
      note: (low > 0 || high > 0) ? (c.isCustom ? 'Initial estimate entered in Add Card' : 'Base vault benchmark estimate') : '',
      sourceTitle: c.isCustom ? 'Starting Estimate' : 'Base Catalog',
      updatedAt: c.updatedAt || null,
      hasAutoEstimate: false,
      autoEntry: null
    };
  }

  function getCardValBounds(c) {
    const meta = getCardValMeta(c);
    return { low: meta.low, high: meta.high };
  }

  function buildCompSearchLinks(card) {
    const parts = [
      card.set || '2026 Topps Marvel',
      card.character || '',
      card.cardNum ? String(card.cardNum).replace(/^#/, '') : '',
      card.parallel && !/^base card$/i.test(card.parallel) ? card.parallel : '',
      card.printRun ? `/${card.printRun}` : '',
      card.grade ? String(card.grade).replace(/\s*(Gem Mint|Mint)$/i, '') : ''
    ].filter(Boolean);
    const query = parts.join(' ').replace(/\s+/g, ' ').trim();
    const enc = encodeURIComponent(query);
    return {
      query,
      ebayUkUrl: `https://www.ebay.co.uk/sch/i.html?_nkw=${enc}&LH_Sold=1&LH_Complete=1&_sop=13`,
      priceChartingUrl: `https://www.pricecharting.com/search-products?q=${enc}&type=prices`,
      point130Url: `https://130point.com/sales/`
    };
  }

  const fmtGBP = (n) => '£' + Math.round(n).toLocaleString('en-GB');
  const fmtKB = (bytes) => bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

  const cardVal = (c, mode = state.valMode) => {
    const { low, high } = getCardValBounds(c);
    if (mode === 'low') return low;
    if (mode === 'high') return high;
    return Math.round((low + high) / 2);
  };
  const sumVals = (list, mode = state.valMode) => list.reduce((acc, c) => acc + cardVal(c, mode), 0);

  // Check whether an override entry matches a card's base definition in data.js
  function isOverrideMatchingBase(cardId, ov) {
    const base = BASE_CARDS_BY_ID.get(cardId);
    if (!base || !ov) return false;
    const baseMissing = Boolean(base.missing);
    const ovMissing = typeof ov.missing === 'boolean' ? ov.missing : baseMissing;
    if (ovMissing !== baseMissing) return false;
    if (ovMissing) return true; // Both missing -> redundant
    if (isOverrideManualValue(ov)) return false;
    const baseExt = /\.webp$/i.test(base.recommendedPath || '') ? 'webp' : 'jpg';
    if (ov.photoExt && String(ov.photoExt).toLowerCase() !== baseExt) return false;
    const ovSerial = (ov.serial || '').trim();
    if (ovSerial && ovSerial !== base.serial) return false;
    return true;
  }

  // Build a clean status map with redundant base-matching entries stripped before pushing to GitHub
  function getCleanedStatusMapForGitHub(sourceMap) {
    const clean = {};
    Object.keys(sourceMap || {}).forEach(id => {
      const ov = sourceMap[id];
      if (!isOverrideMatchingBase(id, ov)) {
        clean[id] = ov;
      }
    });
    return clean;
  }

  // [DOC §5.3] Local-vs-GitHub Drift Detection & Remote Overlay Hydration
  function computeLocalGitHubDrift() {
    const driftItems = [];
    if (state.remoteStatusLoaded) {
      const allIds = new Set([
        ...Object.keys(state.statusOverrides || {}),
        ...Object.keys(state.remoteStatusOverrides || {})
      ]);
      allIds.forEach(id => {
        const loc = state.statusOverrides[id];
        const rem = state.remoteStatusOverrides[id];
        const card = CARDS_BY_ID.get(id) || BASE_CARDS_BY_ID.get(id);
        const locMissing = loc && typeof loc.missing === 'boolean' ? loc.missing : (card ? Boolean(card.missing) : false);
        const remMissing = rem && typeof rem.missing === 'boolean' ? rem.missing : (card ? Boolean(card.missing) : false);
        const locSerial = (loc && loc.serial) || (card ? card.serial : '');
        const remSerial = (rem && rem.serial) || (card ? card.serial : '');
        const locManual = isOverrideManualValue(loc);
        const remManual = isOverrideManualValue(rem);
        const locLow = locManual ? (loc.valLow || 0) : 0;
        const remLow = remManual ? (rem.valLow || 0) : 0;
        const locHigh = locManual ? (loc.valHigh || 0) : 0;
        const remHigh = remManual ? (rem.valHigh || 0) : 0;
        const locExt = (loc && loc.photoExt) || '';
        const remExt = (rem && rem.photoExt) || '';
        if (locMissing !== remMissing || (!locMissing && (locSerial !== remSerial || locExt !== remExt || locManual !== remManual || locLow !== remLow || locHigh !== remHigh))) {
          driftItems.push(card ? `${card.character} (${card.parallel})` : id);
        }
      });
    }
    if (state.remoteCustomLoaded) {
      const locMap = new Map((state.customStore.cards || []).map(c => [c.id, c]));
      const remMap = new Map((state.remoteCustomStore.cards || []).map(c => [c.id, c]));
      locMap.forEach((c, id) => {
        if (!remMap.has(id)) {
          driftItems.push(c ? `Added: ${c.character} (${c.cardNum})` : id);
        }
      });
      remMap.forEach((c, id) => {
        if (!locMap.has(id)) {
          driftItems.push(c ? `Removed: ${c.character} (${c.cardNum})` : id);
        }
      });
    }
    if (state.pendingLocalPhotosCount > 0) {
      driftItems.push(`${state.pendingLocalPhotosCount} queued local photo${state.pendingLocalPhotosCount === 1 ? '' : 's'}`);
    }
    return driftItems;
  }

  function updateDriftIndicatorUI() {
    const canEdit = hasGitHubEditPermissions();
    const driftItems = canEdit ? computeLocalGitHubDrift() : [];
    const hasDrift = driftItems.length > 0;

    const driftBtn = document.getElementById('gh-drift-btn');
    if (driftBtn) {
      driftBtn.hidden = !hasDrift;
      if (hasDrift) {
        driftBtn.textContent = `⚠️ Sync ${driftItems.length} Local Change${driftItems.length === 1 ? '' : 's'}`;
      }
    }

    const syncBox = document.getElementById('gh-sync-box');
    const syncTitle = document.getElementById('gh-sync-summary');
    const syncDetail = document.getElementById('gh-sync-detail');
    const pushBtn = document.getElementById('gh-push-local-btn');

    if (syncBox) {
      syncBox.hidden = !canEdit;
      syncBox.classList.toggle('has-drift', hasDrift);
    }
    if (pushBtn) pushBtn.hidden = !hasDrift;
    if (syncTitle && syncDetail) {
      if (hasDrift) {
        syncTitle.textContent = `⚠️ ${driftItems.length} Unsynced Local Change${driftItems.length === 1 ? '' : 's'} Found`;
        const preview = driftItems.slice(0, 3).join(', ') + (driftItems.length > 3 ? ` (+${driftItems.length - 3} more)` : '');
        syncDetail.textContent = `Other browsers won't see these until pushed to GitHub: ${preview}.`;
      } else {
        syncTitle.textContent = '✅ Local browser & GitHub are in sync';
        syncDetail.textContent = 'Every card status and added card matches what visitors see on GitHub Pages.';
      }
    }
  }

  // Pull live js/collection-status.json on boot so status updates saved to GitHub sync across devices
  async function loadRemoteStatusOverrides(opts = {}) {
    try {
      const res = await fetch(`js/collection-status.json?v=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return false;
      const remote = await res.json();
      if (!remote || typeof remote !== 'object') return false;
      state.remoteStatusOverrides = remote;
      state.remoteStatusLoaded = true;

      // Visitors (without GitHub write access) ALWAYS see exact GitHub live data — never stale localStorage
      if (!hasGitHubEditPermissions()) {
        state.statusOverrides = { ...remote };
        saveLocalStatusOverrides(state.statusOverrides);
        if (!opts.skipRender) {
          renderActiveTab();
          updateDriftIndicatorUI();
        }
        return true;
      }

      // GitHub-connected browser: merge newer local edits, but prune redundant entries that match both remote & base
      const merged = { ...remote };
      Object.keys(state.statusOverrides).forEach(id => {
        const loc = state.statusOverrides[id];
        const rem = remote[id];
        if (!rem) {
          // If remote doesn't override this card AND local matches base data.js, drop redundant local entry
          if (!isOverrideMatchingBase(id, loc)) {
            merged[id] = loc;
          }
        } else if ((loc.updatedAt || 0) >= (rem.updatedAt || 0)) {
          merged[id] = loc;
        }
      });

      state.statusOverrides = merged;
      saveLocalStatusOverrides(merged);
      if (!opts.skipRender) {
        renderActiveTab();
        updateDriftIndicatorUI();
      }
      return true;
    } catch (_) {
      // Offline / file:// open — keep localStorage overrides
      return false;
    }
  }

  // Pull live js/valuations.json overlay on boot (written by quarterly / on-demand Gemini valuation agent)
  async function loadRemoteValuations(opts = {}) {
    try {
      const res = await fetch(`js/valuations.json?v=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data || typeof data !== 'object' || !data.cards) return false;
      state.valuations = data;
      state.valuationsLoaded = true;
      if (!opts.skipRender && state.activeTab === 'values') {
        renderValuesTab();
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  // Pull live js/custom-cards.json on boot so added cards saved to GitHub sync across devices
  async function loadRemoteCustomCards(opts = {}) {
    try {
      const res = await fetch(`js/custom-cards.json?v=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return false;
      const raw = await res.json();
      const remoteCards = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.cards) ? raw.cards : []);
      const remoteDeleted = Array.isArray(raw && raw.deletedIds) ? raw.deletedIds : [];
      state.remoteCustomStore = { cards: remoteCards, deletedIds: remoteDeleted };
      state.remoteCustomLoaded = true;

      // Visitors (without GitHub write access) ALWAYS see exact GitHub live custom cards
      if (!hasGitHubEditPermissions()) {
        const delSet = new Set(remoteDeleted);
        state.customStore = {
          cards: remoteCards.filter(c => c && c.id && !delSet.has(c.id)),
          deletedIds: [...remoteDeleted]
        };
        saveLocalCustomStore(state.customStore);
        syncCardsArray();
        if (!opts.skipRender) {
          renderActiveTab();
          updateDriftIndicatorUI();
        }
        return true;
      }

      const allDeleted = new Set([...remoteDeleted, ...(state.customStore.deletedIds || [])]);
      const byId = new Map();
      remoteCards.forEach(c => {
        if (c && c.id && !allDeleted.has(c.id)) byId.set(c.id, c);
      });
      (state.customStore.cards || []).forEach(c => {
        if (!c || !c.id || allDeleted.has(c.id)) return;
        const prev = byId.get(c.id);
        if (!prev || (c.updatedAt || 0) >= (prev.updatedAt || 0)) {
          byId.set(c.id, c);
        }
      });

      state.customStore = {
        cards: [...byId.values()],
        deletedIds: [...allDeleted]
      };
      saveLocalCustomStore(state.customStore);
      syncCardsArray();
      if (!opts.skipRender) {
        renderActiveTab();
        updateDriftIndicatorUI();
      }
      return true;
    } catch (_) {
      // Offline / file:// or js/custom-cards.json not yet created — keep localStorage custom cards
      return false;
    }
  }

  // ==========================================================================
  // SMART SORTING (PULL RARITY / CHECKLIST POSITION / NAME / VALUE [VALUES TAB])
  // ==========================================================================
  // [DOC §7.1] Smart Sorting & Pull-Rarity Ranking Engine (Tier -> Finish -> Card# -> Serial)
  function parseSerialNum(serial) {
    if (!serial || String(serial).toLowerCase() === 'unnumbered') return 999999;
    const m = String(serial).match(/^(\d+)\s*\//);
    return m ? parseInt(m[1], 10) : 999999;
  }

  function compareNaturalCardNum(aNum, bNum) {
    return String(aNum || '').localeCompare(String(bNum || ''), undefined, { numeric: true, sensitivity: 'base' });
  }

  function getRarityTier(c) {
    if (c.printRun !== null && c.printRun !== undefined) return c.printRun;
    const sub = (c.subset || '').toLowerCase();
    const par = (c.parallel || '').toLowerCase();
    const tags = (c.tags || []).map(t => t.toLowerCase());
    if (sub.includes('autograph') || tags.includes('autograph')) return 1000;
    if (tags.includes('case hit')) return 1010;
    if (sub.includes('classic comic')) return 1020;
    if (sub.includes('neon variation') || par.includes('etch')) return 1030;
    if (tags.includes('insert') || ALL_INSERT_IDS.has(c.display)) return 1040;
    if (sub === 'base' || par === 'base card') return 1060;
    return 1050;
  }

  // Exact sub-order within the same 'Numbered to' (same colour):
  // RayWave -> Storm -> X-Fractor -> Shimmer -> Lazer -> Wave -> Base
  function getFinishRank(c) {
    const par = (c.parallel || '').toLowerCase();
    const sub = (c.subset || '').toLowerCase();

    if (par.includes('clawed')) return 0.1;
    if (sub.includes('facsimile autograph')) return 0.2;
    if (sub.includes('artist autograph')) return 0.3;
    if (ALL_INSERT_IDS.has(c.display) || ['marvel icons', 'future stars', 'fanfare', 'manga madness'].includes(sub)) return 0.4;

    if (par.includes('raywave') || par.includes('ray wave')) return 1;
    if (par.includes('storm') || par.includes('lightning')) return 2;
    if (par.includes('x-fractor') || par.includes('xfractor')) return 3;
    if (par.includes('shimmer')) return 4;
    if (par.includes('lazer') || par.includes('laser')) return 5;
    if (par.includes('wave')) return 6;

    if (par.includes('sparkle')) return 6.2;
    if (par.includes('diamante')) return 6.4;

    if (par.includes('sapphire') || sub.includes('sapphire')) return 8;

    if (par === 'base card') return 7.5;
    return 7;
  }

  function comparePullRarity(a, b) {
    const tierDiff = getRarityTier(a) - getRarityTier(b);
    if (tierDiff !== 0) return tierDiff;

    const finishDiff = getFinishRank(a) - getFinishRank(b);
    if (finishDiff !== 0) return finishDiff;

    if (a.printRun == null && b.printRun == null) {
      if (a.subset !== b.subset) return (a.subset || '').localeCompare(b.subset || '');
    }

    // Group cards sharing the same Card Serial # right alongside each other
    const numDiff = compareNaturalCardNum(a.cardNum, b.cardNum);
    if (numDiff !== 0) return numDiff;

    const serDiff = parseSerialNum(getCardSerial(a)) - parseSerialNum(getCardSerial(b));
    if (serDiff !== 0) return serDiff;

    // Owned cards appear directly before any matching empty/missing slot
    const missDiff = (isCardMissing(a) ? 1 : 0) - (isCardMissing(b) ? 1 : 0);
    if (missDiff !== 0) return missDiff;

    return (a.character || '').localeCompare(b.character || '');
  }

  function compareChecklistPosition(a, b) {
    // Primary: natural Card Serial # order so all cards with the same # sit alongside each other
    const numDiff = compareNaturalCardNum(a.cardNum, b.cardNum);
    if (numDiff !== 0) return numDiff;
    // Secondary: owned versions right next to each other before empty/missing slot, rarest first
    const missDiff = (isCardMissing(a) ? 1 : 0) - (isCardMissing(b) ? 1 : 0);
    if (missDiff !== 0) return missDiff;
    return comparePullRarity(a, b);
  }

  function sortCards(list, sortMode) {
    const copy = [...list];
    if (sortMode === 'checklist' || sortMode === 'cardnum') {
      copy.sort(compareChecklistPosition);
    } else if (sortMode === 'val-desc' || sortMode === 'value') {
      copy.sort((a, b) => (cardVal(b) - cardVal(a)) || comparePullRarity(a, b));
    } else if (sortMode === 'alpha' || sortMode === 'name') {
      copy.sort((a, b) => (a.character || '').localeCompare(b.character || '') || compareChecklistPosition(a, b));
    } else {
      copy.sort(comparePullRarity);
    }
    return copy;
  }

  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.remove('show'), 3000);
  }

  // Convert any image Blob/File into an optimised crisp web JPEG (or 400px WebP grid thumbnail)
  // [DOC §6.3] Client-Side Canvas Image Optimiser & UTF-8 Base64 Encoder
  function processImageBlob(blob, optimise = true, opts = {}) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = opts.maxDim || (optimise ? 1000 : 1600);
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (Math.max(w, h) > maxDim) {
            const ratio = maxDim / Math.max(w, h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const mimeType = opts.mimeType || 'image/jpeg';
          const quality = typeof opts.quality === 'number' ? opts.quality : (optimise ? 0.82 : 0.90);
          canvas.toBlob((outBlob) => {
            URL.revokeObjectURL(url);
            if (!outBlob) return reject(new Error('Could not encode image'));
            const reader = new FileReader();
            reader.onloadend = () => {
              const dataUrl = reader.result;
              const base64 = String(dataUrl).split(',')[1];
              resolve({ blob: outBlob, base64, width: w, height: h, mimeType: outBlob.type });
            };
            reader.onerror = () => reject(new Error('Could not read encoded image'));
            reader.readAsDataURL(outBlob);
          }, mimeType, quality);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Invalid or unreadable image file'));
      };
      img.src = url;
    });
  }

  async function uploadCardThumbToGitHub(card, sourceBlob, commitMessage) {
    try {
      const thumb = await processImageBlob(sourceBlob, true, { maxDim: 400, quality: 0.78, mimeType: 'image/webp' });
      if (!thumb || thumb.mimeType !== 'image/webp') return;
      const thumbPath = getThumbRepoPath(card);
      await uploadToGitHub(thumbPath, thumb.base64, commitMessage);
      markRecentUpload(thumbPath);
      state.recentUploads = loadRecentUploads();
    } catch (_) {
      // Non-fatal: grid tiles automatically fall back to the full .jpg if thumbnail upload is skipped
    }
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    const chunkSize = 0x8000;
    let bin = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  // In-memory SHA cache & per-file write queue to eliminate 409 SHA conflicts
  // [DOC §6.2] Prevents stale browser 60s HTTP cache, >1 MB GET 403 cliff & rapid save collisions
  const ghKnownShas = {};
  const ghWriteQueues = {};

  function getShaCacheKey(owner, repo, branch, repoFilePath) {
    return `${owner}/${repo}/${branch}:${repoFilePath}`;
  }

  function enqueueGitHubWrite(repoFilePath, taskFn) {
    const prev = ghWriteQueues[repoFilePath] || Promise.resolve();
    const run = prev.catch(() => {}).then(taskFn);
    ghWriteQueues[repoFilePath] = run;
    return run;
  }

  // Size-safe SHA lookup: reads parent directory listing (or Git Tree if >1000 entries) so files >1 MB never hit Contents GET 403 too_large
  async function fetchGitHubFileSha(owner, repo, targetBranch, repoFilePath, headers) {
    const parts = repoFilePath.split('/').filter(Boolean);
    const fileName = parts[parts.length - 1];
    const parentParts = parts.slice(0, -1);
    const encodedParent = parentParts.map(encodeURIComponent).join('/');
    const dirUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${encodedParent ? '/' + encodedParent : ''}?ref=${encodeURIComponent(targetBranch)}`;

    const dirRes = await fetch(dirUrl, { headers, cache: 'no-store' });
    if (dirRes.status === 404) return null;
    if (dirRes.status === 200) {
      const items = await dirRes.json();
      if (Array.isArray(items)) {
        const match = items.find(it => it && (it.path === repoFilePath || it.name === fileName));
        if (match && match.sha) return match.sha;
        // GitHub directory listings cap at 1,000 items; only fall back to Git Trees if capped
        if (items.length < 1000) return null;
      }
    }

    // Fallback: Git Trees API handles arbitrarily large directories & files up to 100 MB
    const treeSpec = parentParts.length ? `${targetBranch}:${parentParts.join('/')}` : targetBranch;
    const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSpec)}`;
    const treeRes = await fetch(treeUrl, { headers, cache: 'no-store' });
    if (treeRes.status === 404) return null;
    if (treeRes.status === 200) {
      const treeData = await treeRes.json();
      if (treeData && Array.isArray(treeData.tree)) {
        const hit = treeData.tree.find(it => it && it.path === fileName);
        return (hit && hit.sha) ? hit.sha : null;
      }
    }

    const errBody = await dirRes.json().catch(() => ({}));
    throw new Error(errBody.message || `GitHub check failed (${dirRes.status})`);
  }

  // Upload/Overwrite a file directly in GitHub via REST Contents API
  // [DOC §6.2] GitHub REST Contents API (size-safe SHA lookup + 409 auto-retry + write queue)
  async function uploadToGitHub(repoFilePath, base64Content, commitMessage) {
    return enqueueGitHubWrite(repoFilePath, async () => {
      const { owner, repo, branch, token } = state.gh;
      if (!token || !owner || !repo) throw new Error('NOT_CONFIGURED');

      const targetBranch = branch || 'main';
      const shaKey = getShaCacheKey(owner, repo, targetBranch, repoFilePath);
      const encodedPath = repoFilePath.split('/').map(encodeURIComponent).join('/');
      const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
      const headers = {
        'Authorization': `Bearer ${token.trim()}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      };

      const maxAttempts = 3;
      let lastError = null;
      let preferKnownSha = true;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let existingSha = null;
        const known = ghKnownShas[shaKey] || null;
        if (attempt === 1 && preferKnownSha && known) {
          // Use the exact SHA returned by our most recent successful PUT on this file
          existingSha = known;
        } else {
          existingSha = await fetchGitHubFileSha(owner, repo, targetBranch, repoFilePath, headers);
        }

        const payload = {
          message: commitMessage,
          content: base64Content,
          branch: targetBranch
        };
        if (existingSha) payload.sha = existingSha;

        const putRes = await fetch(apiBase, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          cache: 'no-store'
        });

        if (putRes.ok) {
          const putData = await putRes.json();
          if (putData && putData.content && putData.content.sha) {
            ghKnownShas[shaKey] = putData.content.sha;
          }
          return putData;
        }

        const errBody = await putRes.json().catch(() => ({}));
        const errMsg = errBody.message || `GitHub upload failed (${putRes.status})`;
        const isShaConflict = putRes.status === 409 || /does not match/i.test(errMsg);
        lastError = new Error(errMsg);

        if (isShaConflict && attempt < maxAttempts) {
          // Clear stale SHA memory, pause briefly for GitHub edge propagation, then re-fetch live SHA
          delete ghKnownShas[shaKey];
          preferKnownSha = false;
          await new Promise(r => setTimeout(r, 350 * attempt));
          continue;
        }
        throw lastError;
      }

      throw lastError || new Error('GitHub upload failed after retries');
    });
  }

  async function saveStatusOverridesToGitHub(commitMsg) {
    const cleanMap = getCleanedStatusMapForGitHub(state.statusOverrides);
    const jsonText = JSON.stringify(cleanMap) + '\n';
    const result = await uploadToGitHub('js/collection-status.json', utf8ToBase64(jsonText), commitMsg);
    state.statusOverrides = { ...cleanMap };
    state.remoteStatusOverrides = { ...cleanMap };
    state.remoteStatusLoaded = true;
    saveLocalStatusOverrides(state.statusOverrides);
    updateDriftIndicatorUI();
    return result;
  }

  async function saveCustomCardsToGitHub(commitMsg) {
    const jsonText = JSON.stringify(state.customStore) + '\n';
    const result = await uploadToGitHub('js/custom-cards.json', utf8ToBase64(jsonText), commitMsg);
    state.remoteCustomStore = {
      cards: [...(state.customStore.cards || [])],
      deletedIds: [...(state.customStore.deletedIds || [])]
    };
    state.remoteCustomLoaded = true;
    updateDriftIndicatorUI();
    return result;
  }

  function readBlobAsBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const parts = String(reader.result || '').split(',');
        resolve(parts[1] || '');
      };
      reader.onerror = () => reject(new Error('Could not read file bytes'));
      reader.readAsDataURL(blob);
    });
  }

  function isGifFile(file) {
    return Boolean(file && (file.type === 'image/gif' || /\.gif$/i.test(file.name || '')));
  }

  async function deleteFromGitHubIfExists(repoFilePath, commitMessage) {
    return enqueueGitHubWrite(repoFilePath, async () => {
      const { owner, repo, branch, token } = state.gh;
      if (!token || !owner || !repo) return;
      const targetBranch = branch || 'main';
      const shaKey = getShaCacheKey(owner, repo, targetBranch, repoFilePath);
      const encodedPath = repoFilePath.split('/').map(encodeURIComponent).join('/');
      const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
      const headers = {
        'Authorization': `Bearer ${token.trim()}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      };
      const sha = await fetchGitHubFileSha(owner, repo, targetBranch, repoFilePath, headers);
      if (!sha) return;
      const delRes = await fetch(apiBase, {
        method: 'DELETE',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: commitMessage,
          sha,
          branch: targetBranch
        }),
        cache: 'no-store'
      });
      if (delRes.ok) delete ghKnownShas[shaKey];
    });
  }

  // Save Blob locally with exact required filename
  async function saveBlobLocally(blob, exactFilename) {
    const isGif = /\.gif$/i.test(exactFilename || '');
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: exactFilename,
          types: isGif
            ? [{ description: 'Animated GIF', accept: { 'image/gif': ['.gif'] } }]
            : [{ description: 'JPEG Image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }]
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return 'picker';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exactFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return 'download';
  }

  // [DOC §6.1] Security & Permission Gate (Read-Only Visitor vs Connected Owner)
  function hasGitHubEditPermissions() {
    return Boolean(
      state.gh &&
      typeof state.gh.token === 'string' &&
      state.gh.token.trim().length > 0 &&
      state.gh.owner &&
      state.gh.repo &&
      state.gh.hasWrite !== false
    );
  }

  function updateModalPermissionsUI() {
    const canEdit = hasGitHubEditPermissions();
    const modalBox = document.querySelector('#card-modal .modal-box');
    const statusStudio = document.getElementById('modal-status-studio');
    const photoStudio = document.getElementById('photo-studio-zone');
    if (statusStudio) statusStudio.hidden = !canEdit;
    if (photoStudio) photoStudio.hidden = !canEdit;
    if (modalBox) modalBox.classList.toggle('modal-readonly', !canEdit);
  }

  function updateGHButtonState() {
    const btn = document.getElementById('gh-settings-btn');
    const connected = hasGitHubEditPermissions();
    document.body.classList.toggle('gh-can-edit', connected);
    if (btn) {
      btn.textContent = connected ? '✅ GitHub Connected' : '☁️ GitHub Sync';
      btn.classList.toggle('btn-github-connected', connected);
      btn.classList.toggle('btn-soft', !connected);
    }
    updateModalPermissionsUI();
    updateDriftIndicatorUI();
  }

  // Silently re-verify stored GitHub token permissions on startup (handles revoked/read-only tokens)
  async function verifyStoredGitHubPermissions() {
    if (!state.gh || !state.gh.token || !state.gh.owner || !state.gh.repo) {
      if (state.gh && state.gh.hasWrite) {
        state.gh.hasWrite = false;
        saveGHConfig(state.gh);
      }
      updateGHButtonState();
      return;
    }
    try {
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(state.gh.owner)}/${encodeURIComponent(state.gh.repo)}`,
        {
          headers: {
            'Authorization': `Bearer ${state.gh.token.trim()}`,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          },
          cache: 'no-store'
        }
      );
      if (res.ok) {
        const repoData = await res.json();
        const canPush = !(repoData.permissions && repoData.permissions.push === false);
        state.gh.hasWrite = canPush;
        saveGHConfig(state.gh);
        updateGHButtonState();
      } else if (res.status === 401 || res.status === 403 || res.status === 404) {
        state.gh.hasWrite = false;
        saveGHConfig(state.gh);
        updateGHButtonState();
      }
    } catch (_) {
      // Offline / transient network error — keep existing verified local state
    }
  }

  // Hero Photo / Animated GIF auto-loader & uploader
  // [DOC §6.3] Hero Photo / Animated GIF Loader & Dual-Format Uploader
  function initHeroPhoto() {
    const img = document.getElementById('hero-photo');
    const changeBtn = document.getElementById('hero-photo-change-btn');
    if (changeBtn) {
      changeBtn.addEventListener('click', () => {
        document.getElementById('hero-photo-input').click();
      });
    }
    const gifTs = state.recentUploads['assets/photos/kandy-and-hope.gif'] || 0;
    const webpTs = state.recentUploads['assets/photos/kandy-and-hope.webp'] || 0;
    const jpgTs = state.recentUploads['assets/photos/kandy-and-hope.jpg'] || 0;
    const jpgUrl = `assets/photos/kandy-and-hope.jpg${jpgTs ? `?v=${jpgTs}` : ''}`;
    const useCustomGif = gifTs > 0 && gifTs >= webpTs;
    const animUrl = useCustomGif
      ? `assets/photos/kandy-and-hope.gif?v=${gifTs}`
      : `assets/photos/kandy-and-hope.webp${webpTs ? `?v=${webpTs}` : ''}`;
    const staticOverride = jpgTs > 0 && jpgTs > Math.max(gifTs, webpTs);

    if (jpgTs && img.getAttribute('src') !== jpgUrl) {
      img.src = jpgUrl;
    }

    if (!staticOverride) {
      img.classList.add('vault-anim-gif');
      img.dataset.gif = animUrl;
      img.dataset.poster = jpgUrl;
      // Upgrade to animated hero WebP/GIF only when animations are enabled (avoids fetch when paused)
      if (!state.animationsPaused) {
        const probe = new Image();
        probe.onload = () => {
          if (!state.stagedHeroPhoto && !state.animationsPaused) {
            img.src = animUrl;
          }
        };
        probe.onerror = () => {
          img.classList.remove('vault-anim-gif');
          delete img.dataset.gif;
          delete img.dataset.poster;
          img.src = jpgUrl;
        };
        probe.src = animUrl;
      }
    }

    document.getElementById('hero-photo-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (state.stagedHeroPhoto && state.stagedHeroPhoto.previewUrl) {
        URL.revokeObjectURL(state.stagedHeroPhoto.previewUrl);
      }
      const previewUrl = URL.createObjectURL(file);
      img.onerror = null;
      img.onload = null;
      img.classList.remove('vault-anim-gif');
      img.src = previewUrl;
      state.stagedHeroPhoto = { file, previewUrl, isGif: isGifFile(file) };
      document.getElementById('hero-save-actions').classList.add('visible');
      showToast(
        state.stagedHeroPhoto.isGif
          ? 'Previewing your animated GIF! Click "Save to GitHub" or "Save Locally" below it.'
          : 'Previewing your photo! Click "Save to GitHub" or "Save Locally" below it.'
      );
      e.target.value = '';
    });

    document.getElementById('hero-save-gh-btn').addEventListener('click', async () => {
      if (!state.stagedHeroPhoto) return;
      if (!state.gh.token) {
        openGHModal('Paste your GitHub token to save your photo directly to the repo.');
        return;
      }
      const btn = document.getElementById('hero-save-gh-btn');
      btn.disabled = true;
      btn.textContent = '⏳ Saving...';
      try {
        const { file, isGif } = state.stagedHeroPhoto;
        if (isGif) {
          // Upload raw animated GIF bytes untouched (preserves all animation frames!)
          const rawGifBase64 = await readBlobAsBase64(file);
          await uploadToGitHub(
            'assets/photos/kandy-and-hope.gif',
            rawGifBase64,
            'Update hero animated GIF: Kandy & Hope'
          );
          // Also save frame 1 as static JPG poster for Animations: Paused mode
          try {
            const poster = await processImageBlob(file, true);
            await uploadToGitHub(
              'assets/photos/kandy-and-hope.jpg',
              poster.base64,
              'Update hero static poster: Kandy & Hope'
            );
            markRecentUpload('assets/photos/kandy-and-hope.jpg');
          } catch (_) {}
          markRecentUpload('assets/photos/kandy-and-hope.gif');
          state.recentUploads = loadRecentUploads();
          const freshGifUrl = `assets/photos/kandy-and-hope.gif?v=${state.recentUploads['assets/photos/kandy-and-hope.gif']}`;
          const freshJpgUrl = `assets/photos/kandy-and-hope.jpg?v=${state.recentUploads['assets/photos/kandy-and-hope.jpg'] || Date.now()}`;
          img.classList.add('vault-anim-gif');
          img.dataset.gif = freshGifUrl;
          img.dataset.poster = freshJpgUrl;
        } else {
          const processed = await processImageBlob(file, true);
          await uploadToGitHub(
            'assets/photos/kandy-and-hope.jpg',
            processed.base64,
            'Update hero photo: Kandy & Hope'
          );
          // Remove any previous animated hero file so the new static photo takes priority
          await deleteFromGitHubIfExists(
            'assets/photos/kandy-and-hope.gif',
            'Replace hero GIF with static photo'
          ).catch(() => {});
          await deleteFromGitHubIfExists(
            'assets/photos/kandy-and-hope.webp',
            'Replace hero animated WebP with static photo'
          ).catch(() => {});
          markRecentUpload('assets/photos/kandy-and-hope.jpg');
          state.recentUploads = loadRecentUploads();
          img.classList.remove('vault-anim-gif');
          delete img.dataset.gif;
          delete img.dataset.poster;
        }
        document.getElementById('hero-save-actions').classList.remove('visible');
        state.stagedHeroPhoto = null;
        showToast(
          isGif
            ? '✅ Animated hero GIF saved to GitHub! Live site updates in ~30s.'
            : '✅ Kandy & Hope photo saved to GitHub! Live site updates in ~30s.'
        );
        burstConfetti();
      } catch (err) {
        showToast(`Upload error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '☁️ Save to GitHub';
      }
    });

    document.getElementById('hero-save-local-btn').addEventListener('click', async () => {
      if (!state.stagedHeroPhoto) return;
      try {
        const { file, isGif } = state.stagedHeroPhoto;
        if (isGif) {
          const res = await saveBlobLocally(file, 'kandy-and-hope.gif');
          if (res !== 'cancelled') showToast('💾 Saved animated GIF locally as kandy-and-hope.gif!');
        } else {
          const processed = await processImageBlob(file, true);
          const res = await saveBlobLocally(processed.blob, 'kandy-and-hope.jpg');
          if (res !== 'cancelled') showToast('💾 Saved locally as kandy-and-hope.jpg!');
        }
      } catch (err) {
        showToast(`Save error: ${err.message}`);
      }
    });
  }

  function parseGrade(grade) {
    if (!grade) return null;
    const str = String(grade).trim();
    if (!str) return null;
    const brand = /^PSA\b/i.test(str) ? 'PSA' : 'ACE';
    const scoreMatch = str.match(/\b(10|9\.5|9|8\.5|8|7)\b/);
    const score = scoreMatch ? scoreMatch[1] : (str.includes('10') ? '10' : '9');
    const tierClass = score === '10' ? 'ace-10' : 'ace-9';
    return { brand, score, tierClass, label: `${brand} ${score}` };
  }

  // Update Hero KPI Stats & Tab Counts dynamically (ZERO money references!)
  function renderHeroStats() {
    const ownedCards = CARDS.filter(c => !isCardMissing(c));
    const missingCards = CARDS.filter(c => isCardMissing(c));
    const hopeOwned = ownedCards.filter(c => c.owner === 'Hope');
    const kandyOwned = ownedCards.filter(c => c.owner === 'Kandy');
    const kandyChromeOwned = kandyOwned.filter(c => c.display === 3 || CHROME_INSERT_IDS.has(c.display));
    const kandyNeonOwned = kandyOwned.filter(c => c.display === 5 || NEON_INSERT_IDS.has(c.display));
    const kandySapphireOwned = kandyOwned.filter(c => c.display === 7 || SAPPHIRE_INSERT_IDS.has(c.display));
    const slabCounts = { 'ACE 10': 0, 'ACE 9': 0, 'PSA 10': 0, 'PSA 9': 0 };
    let totalSlabs = 0;
    ownedCards.forEach(c => {
      const g = parseGrade(c.grade);
      if (g) {
        totalSlabs++;
        slabCounts[g.label] = (slabCounts[g.label] || 0) + 1;
      }
    });
    const slabParts = Object.entries(slabCounts)
      .filter(([, n]) => n > 0)
      .map(([lbl, n]) => `${n}× ${lbl}`);
    const ultraRare = ownedCards.filter(c => (c.printRun && c.printRun <= 10) || c.tags.includes('Case Hit')).length;

    document.getElementById('stat-total-cards').textContent = ownedCards.length;
    document.getElementById('stat-total-sub').textContent = `${hopeOwned.length} Hope · ${kandyOwned.length} Kandy (+${missingCards.length} tracked)`;
    document.getElementById('stat-slabs').textContent = totalSlabs;
    document.getElementById('stat-slabs-sub').textContent = slabParts.length ? slabParts.join(' · ') : '0 graded slabs';
    document.getElementById('stat-ultra').textContent = ultraRare;

    const hopeTabBtn = document.getElementById('tab-btn-hope');
    if (hopeTabBtn) hopeTabBtn.textContent = `🌈 Hope's Rainbow Room (${hopeOwned.length})`;

    const chromeTabBtn = document.getElementById('tab-btn-chrome');
    if (chromeTabBtn) chromeTabBtn.textContent = `🏆 Kandy's Chrome Vault (${kandyChromeOwned.length})`;

    const neonTabBtn = document.getElementById('tab-btn-neon');
    if (neonTabBtn) neonTabBtn.textContent = `⚡ Kandy's Neon Vault (${kandyNeonOwned.length})`;

    const sapphireTabBtn = document.getElementById('tab-btn-sapphire');
    if (sapphireTabBtn) sapphireTabBtn.textContent = `💎 Kandy's Sapphire Vault (${kandySapphireOwned.length})`;

    const autoCount = ownedCards.filter(c => c.tags.includes('Autograph')).length;
    const hopeOtherCount = hopeOwned.filter(c => c.display === 6).length;
    const needsPhotoCount = ownedCards.filter(c => isCardNeedingPhoto(c)).length;

    const qtagAce = document.getElementById('qtag-ace');
    if (qtagAce) qtagAce.textContent = `💎 Graded Slabs (${totalSlabs})`;
    const qtagAuto = document.getElementById('qtag-auto');
    if (qtagAuto) qtagAuto.textContent = `✍️ Autographs (${autoCount})`;
    const qtagNeedsPhoto = document.getElementById('qtag-needs-photo');
    if (qtagNeedsPhoto) {
      qtagNeedsPhoto.textContent = needsPhotoCount > 0 ? `📷 Needs Photo (${needsPhotoCount})` : '📷 Needs Photo';
    }
    const hopeOtherOpt = document.getElementById('f-display-hope-other');
    if (hopeOtherOpt) hopeOtherOpt.textContent = `Hope: Neon/Sapphire Others (${hopeOtherCount})`;
  }

  function isCardNeedingPhoto(card) {
    if (!card || isCardMissing(card)) return false;
    if (state.sessionPhotos[card.id] || state.realPhotoLoaded[card.id] === true) return false;
    if (state.realPhotoLoaded[card.id] === false) return true;
    if (card.hasPhoto === false) return true;
    const ov = getCardOverride(card);
    return Boolean(ov && ov.needsPhoto);
  }

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  const escSvg = escHtml;

  function generateCustomCardSvgUri(card) {
    const isLand = card.orientation === 'landscape';
    const w = isLand ? 420 : 300;
    const h = isLand ? 300 : 420;
    const isNeon = (card.set || '').toLowerCase().includes('neon');
    const isSapphire = (card.set || '').toLowerCase().includes('sapphire');
    const c1 = isNeon ? '#06b6d4' : (isSapphire ? '#2563eb' : '#ec4899');
    const c2 = isNeon ? '#8b5cf6' : (isSapphire ? '#38bdf8' : '#f59e0b');
    const serial = getCardSerial(card);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#131932"/>
          <stop offset="100%" stop-color="#090d1b"/>
        </linearGradient>
        <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/>
          <stop offset="100%" stop-color="${c2}"/>
        </linearGradient>
      </defs>
      <rect width="${w}" height="${h}" rx="18" fill="url(#bg)"/>
      <rect x="8" y="8" width="${w - 16}" height="${h - 16}" rx="14" fill="none" stroke="url(#rim)" stroke-width="4"/>
      <text x="${w / 2}" y="${isLand ? 58 : 74}" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="13" font-weight="700" letter-spacing="1.2">${escSvg((card.set || '2026 TOPPS MARVEL').toUpperCase())}</text>
      <text x="${w / 2}" y="${isLand ? 132 : 185}" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="24" font-weight="800">${escSvg((card.character || 'New Card').slice(0, 22))}</text>
      <text x="${w / 2}" y="${isLand ? 166 : 220}" text-anchor="middle" fill="${c1}" font-family="sans-serif" font-size="15" font-weight="700">${escSvg((card.parallel || card.subset || '').slice(0, 30))}</text>
      <rect x="${w / 2 - 74}" y="${isLand ? 198 : 262}" width="148" height="34" rx="17" fill="url(#rim)" opacity="0.22"/>
      <text x="${w / 2}" y="${isLand ? 220 : 284}" text-anchor="middle" fill="#facc15" font-family="monospace" font-size="15" font-weight="800">${escSvg(card.cardNum || '#')} · ${escSvg(serial)}</text>
      <text x="${w / 2}" y="${h - 26}" text-anchor="middle" fill="#64748b" font-family="sans-serif" font-size="11" font-weight="700">CLICK CARD TO ADD PHOTO</text>
    </svg>`;
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  }

  // Smart Image Resolver per Card
  // [DOC §6.3] Dual-Tier Smart Image Loader (Session/IDB -> 400px WebP thumb [grid] -> 1000px .jpg [modal/fallback] -> SVG)
  const failedCardImageUrls = new Set();
  let photoCounterTimer = null;

  function clearFailedImageCacheForCard(card) {
    if (!card) return;
    const targets = new Set([
      `assets/cards/${card.folder}/${card.baseFilename}.jpg`,
      `assets/cards/${card.folder}/${card.baseFilename}.webp`,
      getCardFullImagePath(card),
      getThumbRepoPath(card)
    ].filter(Boolean));
    for (const url of [...failedCardImageUrls]) {
      for (const base of targets) {
        if (url === base || url.startsWith(`${base}?`)) {
          failedCardImageUrls.delete(url);
          break;
        }
      }
    }
  }

  function schedulePhotoCounterUpdate() {
    if (photoCounterTimer) return;
    photoCounterTimer = setTimeout(() => {
      photoCounterTimer = null;
      updatePhotoCounter();
    }, 120);
  }

  function attachSmartImage(imgEl, card, tileEl, useThumb = false) {
    if (state.sessionPhotos[card.id]) {
      imgEl.onload = null;
      imgEl.onerror = null;
      imgEl.src = state.sessionPhotos[card.id];
      state.realPhotoLoaded[card.id] = true;
      if (tileEl) tileEl.classList.add('has-real-photo');
      return;
    }
    const fullRepoPath = getCardFullImagePath(card);
    const fullTs = state.recentUploads[fullRepoPath];
    const fullUrl = `${fullRepoPath}${fullTs ? `?v=${fullTs}` : ''}`;
    const thumbRepoPath = getThumbRepoPath(card);
    const thumbTs = state.recentUploads[thumbRepoPath] || fullTs;
    const thumbUrl = useThumb ? `${thumbRepoPath}${thumbTs ? `?v=${thumbTs}` : ''}` : null;
    const fallbackUrl = isCardMissing(card)
      ? 'assets/cards/missing-card-icon.svg'
      : generateCustomCardSvgUri(card);

    const tryFull = () => {
      if (failedCardImageUrls.has(fullUrl)) {
        imgEl.onload = null;
        imgEl.onerror = null;
        imgEl.src = fallbackUrl;
        state.realPhotoLoaded[card.id] = false;
        if (tileEl) tileEl.classList.remove('has-real-photo');
        return;
      }
      imgEl.onload = () => {
        state.realPhotoLoaded[card.id] = true;
        if (tileEl) tileEl.classList.add('has-real-photo');
        schedulePhotoCounterUpdate();
      };
      imgEl.onerror = () => {
        failedCardImageUrls.add(fullUrl);
        imgEl.onload = () => {
          state.realPhotoLoaded[card.id] = false;
          if (tileEl) tileEl.classList.remove('has-real-photo');
          schedulePhotoCounterUpdate();
        };
        imgEl.onerror = null;
        imgEl.src = fallbackUrl;
      };
      imgEl.src = fullUrl;
    };

    if (thumbUrl && !failedCardImageUrls.has(thumbUrl)) {
      imgEl.onload = () => {
        state.realPhotoLoaded[card.id] = true;
        if (tileEl) tileEl.classList.add('has-real-photo');
        schedulePhotoCounterUpdate();
      };
      imgEl.onerror = () => {
        failedCardImageUrls.add(thumbUrl);
        tryFull();
      };
      imgEl.src = thumbUrl;
      return;
    }
    tryFull();
  }

  function updatePhotoCounter() {
    const ownedIds = new Set(CARDS.filter(c => !isCardMissing(c)).map(c => c.id));
    const realCount = Object.entries(state.realPhotoLoaded).filter(([id, ok]) => ok && ownedIds.has(id)).length;
    const badge = document.getElementById('photo-progress-badge');
    if (badge) badge.textContent = `${realCount} / ${ownedIds.size} Real Photos Loaded`;
  }

  // Create a Uniform-Height, Bottom-Aligned 3D Holographic Card Tile (ZERO Money Values!)
  // [DOC §7.2] 3D Holographic Card Tile Factory (Money-Free, Uniform Height, Greyscale Missing)
  function createCardTile(card) {
    const missing = isCardMissing(card);
    const serial = getCardSerial(card);

    const tile = document.createElement('div');
    tile.className = 'card-tile' +
      (card.orientation === 'landscape' ? ' landscape' : '') +
      (missing ? ' is-missing' : '');
    tile.dataset.cardId = card.id;
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.setAttribute('aria-label', `${card.character} — ${card.parallel} (${card.cardNum || card.slot})`);

    const gradeInfo = !missing ? parseGrade(card.grade) : null;
    const isSlab = Boolean(gradeInfo);
    const slabTier = isSlab ? gradeInfo.tierClass : '';
    const slabClass = isSlab ? `is-slab ${slabTier}` : '';

    const cornerBadgeHTML = missing
      ? '<span class="missing-badge">MISSING</span>'
      : (isSlab ? `
          <span class="ace-floating-badge ${slabTier}">
            <span>${escHtml(gradeInfo.brand)}</span>
            <span class="grade-num">${escHtml(gradeInfo.score)}</span>
          </span>` : '');

    const specialEmoji = missing ? '' :
                         card.tags.includes('Alpha #1') ? '🥇 ' :
                         card.tags.includes('Bookend') ? '👑 ' :
                         card.tags.includes('Case Hit') ? '⚡ ' :
                         card.tags.includes('Autograph') ? '✍️ ' : '';

    const isNumbered = serial !== 'Unnumbered';
    const cardNumberLeft = card.cardNum || card.slot;
    const numberedRight = isNumbered ? serial : 'Unnumbered';
    const rightChipClasses = [
      'serial-chip',
      !isNumbered ? 'serial-unnumbered' : '',
      missing ? 'serial-missing' : ''
    ].filter(Boolean).join(' ');

    const subtitleLine = (card.artist && !card.parallel.includes(card.artist) && card.character !== card.artist)
      ? `${card.parallel} · ${card.artist}`
      : card.parallel;

    tile.innerHTML = `
      <div class="card-stage">
        <div class="card-3d ${slabClass}">
          <div class="card-img-wrap">
            ${cornerBadgeHTML}
            <span class="real-photo-dot">✓ Photo</span>
            <img alt="${escHtml(card.character)} - ${escHtml(card.parallel)}" loading="lazy" decoding="async"/>
            <div class="holo-glare"></div>
          </div>
        </div>
      </div>
      <div class="card-caption">
        <div class="card-char" title="${escHtml(card.character)}">${specialEmoji}${escHtml(card.character)}</div>
        <div class="card-par" title="${escHtml(subtitleLine)}">${escHtml(subtitleLine)}</div>
        <div class="card-meta-row">
          <span class="card-num-chip" title="Card ${escHtml(cardNumberLeft)}">${escHtml(cardNumberLeft)}</span>
          <span class="${rightChipClasses}" title="${escHtml(numberedRight)}">${escHtml(numberedRight)}</span>
        </div>
      </div>
    `;

    const imgEl = tile.querySelector('img');
    attachSmartImage(imgEl, card, tile, true);
    return tile;
  }

  // Reusable progressive chunk renderer (keeps initial DOM & paint instant even at 1,000+ cards)
  function renderChunkedCards(gridEl, cards, chunkSize = 60, barHostEl = null) {
    gridEl.innerHTML = '';
    const host = barHostEl || gridEl.parentNode;
    if (host) {
      host.querySelectorAll(':scope > .load-more-bar').forEach(el => el.remove());
    }
    let shown = 0;

    function appendNext(count) {
      const frag = document.createDocumentFragment();
      const slice = cards.slice(shown, shown + count);
      slice.forEach(c => frag.appendChild(createCardTile(c)));
      gridEl.appendChild(frag);
      shown += slice.length;
      updateBar();
    }

    let barEl = null;
    function updateBar() {
      if (shown >= cards.length) {
        if (barEl) barEl.remove();
        barEl = null;
        return;
      }
      if (!barEl) {
        barEl = document.createElement('div');
        barEl.className = 'load-more-bar';
        if (gridEl.nextSibling) gridEl.parentNode.insertBefore(barEl, gridEl.nextSibling);
        else gridEl.parentNode.appendChild(barEl);
      }
      const remaining = cards.length - shown;
      const nextStep = Math.min(chunkSize, remaining);
      barEl.innerHTML = `
        <span class="load-more-info">Showing <strong>${shown}</strong> of <strong>${cards.length}</strong> cards</span>
        <div class="load-more-actions">
          <button type="button" class="btn btn-primary" data-load-next>➕ Load ${nextStep} More</button>
          ${remaining > chunkSize ? `<button type="button" class="btn btn-soft" data-load-all>Show All (${remaining} remaining)</button>` : ''}
        </div>
      `;
      barEl.querySelector('[data-load-next]').addEventListener('click', () => appendNext(chunkSize));
      const allBtn = barEl.querySelector('[data-load-all]');
      if (allBtn) allBtn.addEventListener('click', () => appendNext(cards.length - shown));
    }

    appendNext(chunkSize);
  }

  // Single delegated handler on <main> for all card tiles (replaces thousands of per-tile listeners!)
  function setupDelegatedCardInteractions() {
    const mainEl = document.querySelector('main');
    if (!mainEl) return;

    mainEl.addEventListener('click', (e) => {
      const tile = e.target.closest('.card-tile');
      if (!tile || !tile.dataset.cardId) return;
      const card = CARDS_BY_ID.get(tile.dataset.cardId);
      if (card) openCardModal(card, false);
    });

    mainEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tile = e.target.closest('.card-tile');
      if (!tile || !tile.dataset.cardId) return;
      e.preventDefault();
      const card = CARDS_BY_ID.get(tile.dataset.cardId);
      if (card) openCardModal(card, false);
    });

    const canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (!canHover) return;

    let activeTile = null;
    let activeCard3d = null;
    let activeGlare = null;
    let pendingTiltEvent = null;
    let tiltRafId = 0;

    function resetActiveTilt() {
      if (activeCard3d) {
        activeCard3d.style.transform = '';
      }
      activeTile = null;
      activeCard3d = null;
      activeGlare = null;
    }

    mainEl.addEventListener('pointermove', (e) => {
      if (state.animationsPaused) return;
      const tile = e.target.closest('.card-tile');
      if (!tile) {
        if (activeTile) resetActiveTilt();
        return;
      }
      if (tile !== activeTile) {
        if (activeTile) resetActiveTilt();
        activeTile = tile;
        activeCard3d = tile.querySelector('.card-3d');
        activeGlare = tile.querySelector('.holo-glare');
      }
      pendingTiltEvent = { clientX: e.clientX, clientY: e.clientY };
      if (!tiltRafId) {
        tiltRafId = requestAnimationFrame(() => {
          tiltRafId = 0;
          if (!activeCard3d || !pendingTiltEvent) return;
          const rect = activeCard3d.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const x = (pendingTiltEvent.clientX - rect.left) / rect.width;
          const y = (pendingTiltEvent.clientY - rect.top) / rect.height;
          const rotY = (x - 0.5) * 18;
          const rotX = (0.5 - y) * 18;
          activeCard3d.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg) scale(1.03)`;
          if (activeGlare) {
            activeGlare.style.setProperty('--mx', `${Math.round(x * 100)}%`);
            activeGlare.style.setProperty('--my', `${Math.round(y * 100)}%`);
          }
        });
      }
    });

    mainEl.addEventListener('pointerout', (e) => {
      if (activeTile && (!e.relatedTarget || !activeTile.contains(e.relatedTarget))) {
        resetActiveTilt();
      }
    });
  }

  // Render Collapsible Character Biography Dossier (starts collapsed by default)
  // [DOC §7.3 & §4.5] Lazy Collapsible Character Dossiers (js/bios.js)
  function renderCharacterBioSection(container, bioKey) {
    const bio = BIOS[bioKey];
    if (!bio) return;

    const isOpen = Boolean(state.expandedBios[bioKey]);
    const sec = document.createElement('section');
    sec.className = `bio-accordion ${bio.accentClass || ''}` + (isOpen ? ' is-open' : '');

    const triggerStickerHTML = bio.sticker
      ? `<img src="${escHtml(bio.sticker)}" alt="${escHtml(bio.stickerAlt || bio.title)}" class="comic-sticker bio-trigger-sticker" loading="lazy" />`
      : '';

    sec.innerHTML = `
      <button type="button" class="bio-trigger" aria-expanded="${isOpen ? 'true' : 'false'}">
        <div class="bio-trigger-left">
          <span class="bio-chevron" aria-hidden="true">▸</span>
          ${triggerStickerHTML}
          <div>
            <span class="bio-eyebrow">${escHtml(bio.eyebrow)}</span>
            <span class="bio-heading-title">${escHtml(bio.title)}</span>
            <span class="bio-heading-sub">${escHtml(bio.subtitle)}</span>
          </div>
        </div>
        <div class="bio-trigger-right">
          <span class="bio-toggle-pill">${isOpen ? '📖 Hide Bio' : '📖 ' + escHtml(bio.badgeText)}</span>
        </div>
      </button>
      <div class="bio-body"></div>
    `;

    const trigger = sec.querySelector('.bio-trigger');
    const bodyEl = sec.querySelector('.bio-body');
    const pillEl = sec.querySelector('.bio-toggle-pill');

    function populateBioBody() {
      const factsHTML = (bio.facts || []).map(f => `
        <div class="bio-fact-card">
          <span class="bio-fact-label">${escHtml(f.label)}</span>
          <div class="bio-fact-value">${escHtml(f.value)}</div>
        </div>
      `).join('');

      const originHTML = (bio.originParagraphs || []).map(p => `<p>${p}</p>`).join('');

      const creatorsHTML = (bio.creators || []).map(cr => `
        <div class="bio-creator-card">
          <div class="bio-creator-name">${escHtml(cr.name)}</div>
          <div class="bio-creator-role">${escHtml(cr.role)}</div>
          <p class="bio-creator-detail">${escHtml(cr.detail)}</p>
        </div>
      `).join('');

      const issuesHTML = (bio.seminalIssues || []).map(iss => `
        <div class="bio-issue-card">
          <div class="bio-issue-top">
            <span class="bio-issue-code">${escHtml(iss.issue)}</span>
            <span class="bio-issue-date">${escHtml(iss.date)}</span>
          </div>
          <div class="bio-issue-title">${escHtml(iss.title)}</div>
          <p class="bio-issue-detail">${escHtml(iss.detail)}</p>
        </div>
      `).join('');

      const interactions = bio.interactions || {};
      const alliesHTML = (interactions.allies || []).map(a =>
        `<li><strong>${escHtml(a.name)}:</strong> ${escHtml(a.note)}</li>`
      ).join('');

      const villainsHTML = (interactions.villains || []).map(v =>
        `<li><strong>${escHtml(v.name)}:</strong> ${escHtml(v.note)}</li>`
      ).join('');

      const storiesHTML = (bio.bestStoriesAndArt || []).map(st => `
        <div class="bio-story-card">
          <h5>${escHtml(st.title)}</h5>
          <p>${escHtml(st.detail)}</p>
        </div>
      `).join('');

      const spotlightHTML = bio.spotlightSticker
        ? `<div class="bio-spotlight-row">
             <blockquote class="bio-quote">${escHtml(bio.leadQuote)}</blockquote>
             <div class="bio-spotlight-art">
               <img src="${escHtml(bio.spotlightSticker)}" alt="${escHtml(bio.spotlightStickerAlt || bio.title)}" class="comic-sticker bio-spotlight-sticker" loading="lazy" />
             </div>
           </div>`
        : `<blockquote class="bio-quote">${escHtml(bio.leadQuote)}</blockquote>`;

      bodyEl.innerHTML = `
        ${spotlightHTML}

        <div class="bio-facts-grid">${factsHTML}</div>

        <div class="bio-block">
          <h4 class="bio-block-title">📰 Origin &amp; Comic Book History</h4>
          <div class="bio-prose">${originHTML}</div>
        </div>

        <div class="bio-block">
          <h4 class="bio-block-title">🎨 Creators, Writers &amp; Key Artists</h4>
          <div class="bio-creators-grid">${creatorsHTML}</div>
        </div>

        <div class="bio-block">
          <h4 class="bio-block-title">📚 Seminal Issues &amp; Key Milestones</h4>
          <div class="bio-issues-grid">${issuesHTML}</div>
        </div>

        <div class="bio-block">
          <h4 class="bio-block-title">🤝 Marvel Universe Interactions</h4>
          <div class="bio-relations-grid">
            <div class="bio-rel-col">
              <h5>🦸 Allies, Partners &amp; Team-Ups</h5>
              <ul class="bio-rel-list">${alliesHTML}</ul>
            </div>
            <div class="bio-rel-col">
              <h5>⚡ Villains, Rivals &amp; Cosmic Foes</h5>
              <ul class="bio-rel-list">${villainsHTML}</ul>
            </div>
          </div>
        </div>

        <div class="bio-block">
          <h4 class="bio-block-title">🌟 Best Stories, Iconic Art &amp; Beyond Comics</h4>
          <div class="bio-stories-grid">${storiesHTML}</div>
        </div>
      `;
    }

    if (isOpen) {
      populateBioBody();
    }

    trigger.addEventListener('click', () => {
      const nowOpen = !state.expandedBios[bioKey];
      state.expandedBios[bioKey] = nowOpen;
      sec.classList.toggle('is-open', nowOpen);
      trigger.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
      pillEl.textContent = nowOpen ? '📖 Hide Bio' : '📖 ' + bio.badgeText;
      if (nowOpen && !bodyEl.hasChildNodes()) {
        populateBioBody();
      }
    });

    container.appendChild(sec);
  }

  // Render Standard Display Section (Hope Displays 1, 2, 6 + Kandy Base Numbered 3 + Kandy Neon 5)
  // [DOC §7.3] Standard Display Renderer (Rainbows, Base Sections & D6 Set/Char Groups)
  function renderDisplaySection(container, displayId) {
    const meta = DISPLAYS_BY_ID.get(displayId);
    if (!meta) return;
    const isHopeSection = meta.owner === 'Hope';
    // On Hope's section: locked strictly to Pull Rarity with no sort-by control!
    const sortMode = isHopeSection ? 'rarity' : (state.sectionSort[displayId] || 'rarity');

    const allSectionCards = CARDS_BY_DISPLAY.get(displayId) || [];
    const ownedSectionCards = allSectionCards.filter(c => !isCardMissing(c));
    const missingSectionCards = allSectionCards.filter(c => isCardMissing(c));

    const isRainbowDisplay = displayId === 1 || displayId === 2;
    const isCollapsibleBase = displayId === 3 || displayId === 5 || displayId === 7;
    const isBaseCollapsed = isCollapsibleBase && Boolean(state.collapsedBaseDisplays[displayId]);
    const statusFilter = isRainbowDisplay ? (state.sectionStatusFilter[displayId] || 'owned') : 'all';

    let visibleCards = allSectionCards;
    if (statusFilter === 'owned') visibleCards = ownedSectionCards;
    else if (statusFilter === 'missing') visibleCards = missingSectionCards;

    const sortedCards = sortCards(visibleCards, sortMode);

    const sec = document.createElement('section');
    sec.className = 'display-section';

    let rainbowBar = '';
    if (isRainbowDisplay) {
      const allUnique = new Set(allSectionCards.map(c => c.parallel)).size;
      const ownedUnique = new Set(ownedSectionCards.map(c => c.parallel)).size;
      const missingUnique = Math.max(0, allUnique - ownedUnique);
      const pct = Math.min(100, Math.round((ownedUnique / Math.max(1, allUnique)) * 100));
      rainbowBar = `
        <div class="rainbow-bar-box">
          <div class="rainbow-bar-top">
            <span>🌈 ${meta.shortTitle} Progress — ${ownedUnique} of ${allUnique} Unique 2026 Chrome Parallels Collected (${missingUnique} Missing)</span>
            <span>${pct}% Complete</span>
          </div>
          <div class="rainbow-track"><div class="rainbow-fill" style="width:${pct}%"></div></div>
        </div>`;
    }

    const statusFilterHTML = isRainbowDisplay ? `
      <div class="sort-controls">
        <span class="sort-label">Show:</span>
        <div class="segmented">
          <button class="${statusFilter === 'owned' ? 'active' : ''}" data-sfilter="owned">Owned (${ownedSectionCards.length})</button>
          <button class="${statusFilter === 'all' ? 'active' : ''}" data-sfilter="all">All (${allSectionCards.length})</button>
          <button class="${statusFilter === 'missing' ? 'active' : ''}" data-sfilter="missing">Missing (${missingSectionCards.length})</button>
        </div>
      </div>` : '';

    // Sort controls ONLY on Kandy's sections (Pull Rarity, Card Serial # & Name — removed on Hope's sections)
    const sortControlHTML = !isHopeSection ? `
      <div class="sort-controls">
        <span class="sort-label">Sort by:</span>
        <div class="segmented">
          <button class="${sortMode === 'rarity' ? 'active' : ''}" data-sort="rarity">🎯 Pull Rarity</button>
          <button class="${sortMode === 'cardnum' ? 'active' : ''}" data-sort="cardnum">🔢 Card #</button>
          <button class="${sortMode === 'name' ? 'active' : ''}" data-sort="name">🔤 Name</button>
        </div>
      </div>` : '';

    const countBadgeText = isRainbowDisplay
      ? `${ownedSectionCards.length} Owned · ${missingSectionCards.length} Missing`
      : `${ownedSectionCards.length} Cards`;

    const dispSticker = DISPLAY_STICKERS[displayId] || null;
    const titleBlockHTML = dispSticker
      ? (dispSticker.isGif
          ? `<div class="display-title-with-sticker">
               <button type="button" class="gif-cinema-btn gif-frame-square"
                 data-gif-src="${dispSticker.src}"
                 data-gif-title="${dispSticker.title}"
                 data-gif-caption="${dispSticker.caption}"
                 aria-label="Enlarge ${dispSticker.title} animation">
                 <img class="vault-anim-gif"
                   src="${state.animationsPaused ? dispSticker.poster : dispSticker.src}"
                   data-gif="${dispSticker.src}"
                   data-poster="${dispSticker.poster}"
                   alt="${dispSticker.alt}"
                   width="${dispSticker.width}" height="${dispSticker.height}" loading="lazy" decoding="async" />
                 <span class="gif-zoom-pill" aria-hidden="true">🔍</span>
                 <span class="gif-paused-pill" aria-hidden="true">▶</span>
               </button>
               <div class="display-title-group">
                 <h2>${meta.title}</h2>
                 <p>${meta.subtitle}</p>
               </div>
             </div>`
          : `<div class="display-title-with-sticker">
               <img src="${dispSticker.src}" alt="${dispSticker.alt}" class="comic-sticker section-header-sticker ${dispSticker.cls || ''}" loading="lazy" />
               <div class="display-title-group">
                 <h2>${meta.title}</h2>
                 <p>${meta.subtitle}</p>
               </div>
             </div>`)
      : `<div class="display-title-group">
           <h2>${meta.title}</h2>
           <p>${meta.subtitle}</p>
         </div>`;

    sec.innerHTML = `
      <div class="display-header">
        ${titleBlockHTML}
        <div class="display-badges">
          <span class="pill ${meta.owner === 'Hope' ? 'pill-pink' : 'pill-cyan'}">${countBadgeText}</span>
          ${isCollapsibleBase ? `<button type="button" class="btn btn-soft btn-jump-inserts" data-jump-inserts>⬇ Insert Sets</button>` : ''}
          ${isCollapsibleBase ? `<button type="button" class="btn btn-soft btn-toggle-base" data-toggle-base aria-expanded="${isBaseCollapsed ? 'false' : 'true'}">${isBaseCollapsed ? '▸ Expand Base' : '▾ Collapse'}</button>` : ''}
          <button type="button" class="btn btn-primary btn-add-inline gh-only" data-add-display="${displayId}">➕ Add Card</button>
        </div>
      </div>
      ${rainbowBar}
      <div class="view-bar"${isBaseCollapsed ? ' hidden' : ''}>
        <span style="font-size:0.84rem;color:var(--text-muted);font-weight:600;">💡 ${meta.extraNote}</span>
        <div class="section-toolbar">
          ${statusFilterHTML}
          ${sortControlHTML}
        </div>
      </div>
      <div class="display-body"${isBaseCollapsed ? ' hidden' : ''}></div>
    `;

    const jumpBtn = sec.querySelector('[data-jump-inserts]');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        const target = container.querySelector('.inserts-master-bar');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    const collapseBtn = sec.querySelector('[data-toggle-base]');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        state.collapsedBaseDisplays[displayId] = !state.collapsedBaseDisplays[displayId];
        renderActiveTab();
      });
    }

    sec.querySelectorAll('.segmented button[data-sort]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sectionSort[displayId] = btn.dataset.sort;
        renderActiveTab();
      });
    });

    sec.querySelectorAll('.segmented button[data-sfilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sectionStatusFilter[displayId] = btn.dataset.sfilter;
        renderActiveTab();
      });
    });

    const addInlineBtn = sec.querySelector('[data-add-display]');
    if (addInlineBtn) {
      addInlineBtn.addEventListener('click', () => openAddCardModal(displayId));
    }

    const body = sec.querySelector('.display-body');
    if (isBaseCollapsed) {
      container.appendChild(sec);
      return;
    }

    if (meta.groupedBySetAndChar) {
      const setOrder = ['2026 Topps Chrome Marvel Sapphire', '2026 Topps Neon Marvel'];
      const charOrder = ['Moon Girl', 'Devil Dinosaur'];
      const groupsMap = new Map();

      sortedCards.forEach(c => {
        const key = `${c.set}|||${c.character}`;
        if (!groupsMap.has(key)) groupsMap.set(key, { set: c.set, character: c.character, cards: [] });
        groupsMap.get(key).cards.push(c);
      });

      const orderedGroups = [...groupsMap.values()].sort((a, b) => {
        const sa = setOrder.indexOf(a.set);
        const sb = setOrder.indexOf(b.set);
        if (sa !== sb) return (sa === -1 ? 99 : sa) - (sb === -1 ? 99 : sb);
        const ca = charOrder.indexOf(a.character);
        const cb = charOrder.indexOf(b.character);
        if (ca !== cb) return (ca === -1 ? 99 : ca) - (cb === -1 ? 99 : cb);
        return a.character.localeCompare(b.character);
      });

      orderedGroups.forEach(grp => {
        const grpWrap = document.createElement('div');
        grpWrap.className = 'set-char-group';
        const isSapphire = grp.set.toLowerCase().includes('sapphire');
        grpWrap.innerHTML = `
          <div class="set-char-header">
            <div class="set-char-title">
              <span class="pill ${isSapphire ? 'pill-cyan' : 'pill-pink'}">${escHtml(grp.set)}</span>
              <span>${escHtml(grp.character)}</span>
            </div>
            <div class="display-badges">
              <span class="pill">${grp.cards.length} Card${grp.cards.length === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div class="cards-grid"></div>
        `;
        const grid = grpWrap.querySelector('.cards-grid');
        sortCards(grp.cards, 'rarity').forEach(c => grid.appendChild(createCardTile(c)));
        body.appendChild(grpWrap);
      });
    } else {
      const grid = document.createElement('div');
      grid.className = 'cards-grid';
      if (!sortedCards.length) {
        if (displayId === 7) {
          grid.style.display = 'block';
          grid.innerHTML = `
            <div class="empty-owned-state">
              <span>No numbered <strong>2026 Topps Chrome Sapphire</strong> base parallels logged for Kandy yet. When you pull or pick one up, click <strong>➕ Add Card</strong> above to add it here with full official Sapphire odds!</span>
            </div>`;
        } else {
          grid.innerHTML = '<div style="padding:24px;color:var(--text-muted);font-weight:700;">No cards in this filter view.</div>';
        }
      } else {
        body.appendChild(grid);
        renderChunkedCards(grid, sortedCards, 60, body);
      }
      if (!sortedCards.length) body.appendChild(grid);
    }

    container.appendChild(sec);
  }

  // ==========================================================================
  // KANDY'S COLLAPSIBLE CHROME INSERT SECTIONS
  // - Default to Owned cards
  // - When All is selected, show cards in their exact proper checklist positions!
  // ==========================================================================
  function getSectionChecklistStats(secCards) {
    const ownedCards = secCards.filter(c => !isCardMissing(c));
    const missingCards = secCards.filter(c => isCardMissing(c));
    const uniqueTotal = new Set(secCards.map(c => String(c.cardNum || c.id).toUpperCase())).size;
    const uniqueOwned = new Set(ownedCards.map(c => String(c.cardNum || c.id).toUpperCase())).size;
    const pct = Math.min(100, Math.round((uniqueOwned / Math.max(1, uniqueTotal)) * 100));
    return { ownedCards, missingCards, uniqueTotal, uniqueOwned, pct };
  }

  function populateAccordionBody(bodyEl, meta) {
    const displayId = meta.id;
    const allSectionCards = CARDS_BY_DISPLAY.get(displayId) || [];
    const { ownedCards: ownedSectionCards, missingCards: missingSectionCards, uniqueTotal, uniqueOwned, pct } = getSectionChecklistStats(allSectionCards);
    const statusFilter = state.sectionStatusFilter[displayId] || 'owned';
    // Default: Pull Rarity for Owned, exact Card # Checklist Order for All/Missing (respects user override)
    const explicitSort = state.sectionSort[displayId];
    const effectiveSort = explicitSort || (statusFilter === 'owned' ? 'rarity' : 'cardnum');

    let visibleCards = ownedSectionCards;
    if (statusFilter === 'all') visibleCards = allSectionCards;
    else if (statusFilter === 'missing') visibleCards = missingSectionCards;

    const sortedCards = sortCards(visibleCards, effectiveSort);
    const extraVariantNote = ownedSectionCards.length > uniqueOwned
      ? ` · ${ownedSectionCards.length} Total Owned`
      : '';

    bodyEl.innerHTML = `
      <div class="rainbow-bar-box" style="margin-top:12px;margin-bottom:16px;">
        <div class="rainbow-bar-top">
          <span>✨ ${meta.title} Progress — ${uniqueOwned} of ${uniqueTotal} Checklist Slots Filled${extraVariantNote} (${missingSectionCards.length} Empty Slots)</span>
          <span>${pct}% Complete</span>
        </div>
        <div class="rainbow-track"><div class="rainbow-fill" style="width:${pct}%"></div></div>
      </div>
      <div class="view-bar">
        <span style="font-size:0.82rem;color:var(--text-muted);font-weight:600;">💡 ${meta.extraNote}</span>
        <div class="section-toolbar">
          <div class="sort-controls">
            <span class="sort-label">Show:</span>
            <div class="segmented">
              <button class="${statusFilter === 'owned' ? 'active' : ''}" data-sfilter="owned">Owned (${ownedSectionCards.length})</button>
              <button class="${statusFilter === 'all' ? 'active' : ''}" data-sfilter="all">All (${allSectionCards.length})</button>
              <button class="${statusFilter === 'missing' ? 'active' : ''}" data-sfilter="missing">Missing (${missingSectionCards.length})</button>
            </div>
          </div>
          <div class="sort-controls">
            <span class="sort-label">Sort by:</span>
            <div class="segmented">
              <button class="${effectiveSort === 'cardnum' ? 'active' : ''}" data-sort="cardnum">🔢 Card #</button>
              <button class="${effectiveSort === 'rarity' ? 'active' : ''}" data-sort="rarity">🎯 Pull Rarity</button>
              <button class="${effectiveSort === 'name' ? 'active' : ''}" data-sort="name">🔤 Name</button>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-add-inline gh-only" data-add-sub="${displayId}">➕ Add Card</button>
        </div>
      </div>
      <div class="accordion-cards-host"></div>
    `;

    bodyEl.querySelectorAll('.segmented button[data-sort]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sectionSort[displayId] = btn.dataset.sort;
        populateAccordionBody(bodyEl, meta);
      });
    });

    bodyEl.querySelectorAll('.segmented button[data-sfilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sectionStatusFilter[displayId] = btn.dataset.sfilter;
        // Reset to natural default for All/Missing so proper checklist order kicks in automatically
        if (btn.dataset.sfilter !== 'owned' && state.sectionSort[displayId] === 'rarity') {
          delete state.sectionSort[displayId];
        }
        populateAccordionBody(bodyEl, meta);
      });
    });

    const addSubBtn = bodyEl.querySelector('[data-add-sub]');
    if (addSubBtn) {
      addSubBtn.addEventListener('click', () => openAddCardModal(displayId));
    }

    const host = bodyEl.querySelector('.accordion-cards-host');
    if (!sortedCards.length) {
      if (statusFilter === 'owned') {
        host.innerHTML = `
          <div class="empty-owned-state">
            <span>No cards collected in <strong>${meta.title}</strong> yet. Switch to <strong>All</strong> to browse the full ${allSectionCards.length}-card checklist in proper order.</span>
            <button type="button" class="btn btn-primary" style="padding:7px 14px;font-size:0.8rem;" data-show-all-btn>📋 Show All ${allSectionCards.length} Cards</button>
          </div>`;
        host.querySelector('[data-show-all-btn]').addEventListener('click', () => {
          state.sectionStatusFilter[displayId] = 'all';
          populateAccordionBody(bodyEl, meta);
        });
      } else {
        host.innerHTML = '<div style="padding:20px;color:var(--text-muted);font-weight:700;">No cards match this filter in this insert set.</div>';
      }
    } else {
      const grid = document.createElement('div');
      grid.className = 'cards-grid';
      host.appendChild(grid);
      renderChunkedCards(grid, sortedCards, 60, host);
    }
  }

  // [DOC §7.3] Shared Collapsible Insert/Variation Accordion Engine (Chrome, Neon, Sapphire)
  function renderVaultWithCollapsibleInserts(container, opts) {
    const {
      baseDisplayId,
      insertDisplays,
      insertIds,
      filterStateKey,
      headingText,
      rerenderFn
    } = opts;

    container.innerHTML = '';

    // 1. Top Section: Base Character Cards (Numbered Only)
    renderDisplaySection(container, baseDisplayId);

    // 2. Insert Sets Master Header & Controls (Zero Money Values!)
    const allInsertCards = [];
    insertDisplays.forEach(d => {
      const list = CARDS_BY_DISPLAY.get(d.id) || [];
      for (let i = 0; i < list.length; i++) allInsertCards.push(list[i]);
    });
    const ownedInsertCards = allInsertCards.filter(c => !isCardMissing(c));
    const sectionsWithOwned = insertDisplays.filter(d =>
      (CARDS_BY_DISPLAY.get(d.id) || []).some(c => !isCardMissing(c))
    );

    const activeFilter = state[filterStateKey] || 'all';
    const searchVal = (state.insertSearch && state.insertSearch[filterStateKey]) || '';

    const filterInsertDisplays = (queryStr) => {
      const baseList = activeFilter === 'with-owned' ? sectionsWithOwned : insertDisplays;
      const needle = (queryStr || '').trim().toLowerCase();
      if (!needle) return baseList;
      return baseList.filter(d => {
        if (`${d.title} ${d.subtitle || ''} ${d.extraNote || ''}`.toLowerCase().includes(needle)) return true;
        const secCards = CARDS_BY_DISPLAY.get(d.id) || [];
        return secCards.some(c => `${c.character} ${c.cardNum} ${c.parallel} ${c.artist || ''}`.toLowerCase().includes(needle));
      });
    };

    const masterBar = document.createElement('div');
    masterBar.className = 'inserts-master-bar';
    masterBar.innerHTML = `
      <div class="inserts-master-title">
        <h2>${headingText} (${insertDisplays.length} Sections)</h2>
        <p>${ownedInsertCards.length} of ${allInsertCards.length} checklist cards collected across ${sectionsWithOwned.length} active sets</p>
      </div>
      <div class="inserts-master-actions">
        <input type="search" class="insert-search-input" value="${escHtml(searchVal)}" placeholder="Filter insert set or character..." aria-label="Filter insert sets or character" />
        <div class="segmented">
          <button class="${activeFilter === 'all' ? 'active' : ''}" data-ifilter="all">All Sets (${insertDisplays.length})</button>
          <button class="${activeFilter === 'with-owned' ? 'active' : ''}" data-ifilter="with-owned">With Owned (${sectionsWithOwned.length})</button>
        </div>
        <button type="button" data-expand-all class="btn btn-soft" style="padding:7px 13px;font-size:0.8rem;">⊞ Expand All</button>
        <button type="button" data-collapse-all class="btn btn-soft" style="padding:7px 13px;font-size:0.8rem;">⊟ Collapse All</button>
      </div>
    `;

    const accordionsWrap = document.createElement('div');
    accordionsWrap.className = 'insert-accordions-list';

    function renderAccordionList() {
      accordionsWrap.innerHTML = '';
      const visibleInsertDisplays = filterInsertDisplays(state.insertSearch[filterStateKey]);
      if (!visibleInsertDisplays.length) {
        accordionsWrap.innerHTML = '<div class="empty-owned-state" style="margin-bottom:16px;">No insert sets match that filter.</div>';
        return;
      }
      visibleInsertDisplays.forEach(meta => {
        const secCards = CARDS_BY_DISPLAY.get(meta.id) || [];
        const { ownedCards, uniqueTotal, uniqueOwned, pct } = getSectionChecklistStats(secCards);
        const ownedPillText = ownedCards.length > uniqueOwned
          ? `${ownedCards.length} Owned (${uniqueOwned}/${uniqueTotal})`
          : `${ownedCards.length} / ${uniqueTotal} Owned`;
        const isOpen = Boolean(state.expandedInserts[meta.id]);

        const acc = document.createElement('section');
        acc.className = 'insert-accordion' +
          (ownedCards.length > 0 ? ' has-owned' : '') +
          (isOpen ? ' is-open' : '');

        acc.innerHTML = `
          <button type="button" class="accordion-trigger" aria-expanded="${isOpen ? 'true' : 'false'}">
            <div class="accordion-left">
              <span class="accordion-chevron" aria-hidden="true">▸</span>
              <div class="accordion-heading">
                <span class="accordion-title">${escHtml(meta.title)}</span>
                <span class="accordion-sub">${escHtml(meta.subtitle)}</span>
              </div>
            </div>
            <div class="accordion-right">
              <div class="mini-progress-wrap" title="${pct}% complete">
                <div class="mini-progress-track"><div class="mini-progress-fill" style="width:${pct}%"></div></div>
                <span class="mini-progress-pct">${pct}%</span>
              </div>
              <span class="pill ${ownedCards.length > 0 ? 'pill-owned-hit' : 'pill-zero'}">${ownedPillText}</span>
            </div>
          </button>
          <div class="accordion-body"></div>
        `;

        const trigger = acc.querySelector('.accordion-trigger');
        const bodyEl = acc.querySelector('.accordion-body');

        if (isOpen) {
          populateAccordionBody(bodyEl, meta);
        }

        trigger.addEventListener('click', () => {
          const nowOpen = !state.expandedInserts[meta.id];
          state.expandedInserts[meta.id] = nowOpen;
          acc.classList.toggle('is-open', nowOpen);
          trigger.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
          if (nowOpen && !bodyEl.hasChildNodes()) {
            populateAccordionBody(bodyEl, meta);
          }
        });

        accordionsWrap.appendChild(acc);
      });
    }

    const searchInput = masterBar.querySelector('.insert-search-input');
    const onInsertSearch = debounce(() => {
      state.insertSearch[filterStateKey] = searchInput.value;
      renderAccordionList();
    }, 150);
    searchInput.addEventListener('input', onInsertSearch);

    masterBar.querySelectorAll('button[data-ifilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state[filterStateKey] = btn.dataset.ifilter;
        rerenderFn(container);
      });
    });

    masterBar.querySelector('[data-expand-all]').addEventListener('click', () => {
      filterInsertDisplays(state.insertSearch[filterStateKey]).forEach(d => { state.expandedInserts[d.id] = true; });
      renderAccordionList();
    });

    masterBar.querySelector('[data-collapse-all]').addEventListener('click', () => {
      insertDisplays.forEach(d => { state.expandedInserts[d.id] = false; });
      renderAccordionList();
    });

    container.appendChild(masterBar);
    container.appendChild(accordionsWrap);
    renderAccordionList();
  }

  function renderKandyChromeVault(container) {
    renderVaultWithCollapsibleInserts(container, {
      baseDisplayId: 3,
      insertDisplays: CHROME_INSERT_DISPLAYS,
      insertIds: CHROME_INSERT_IDS,
      filterStateKey: 'chromeInsertFilter',
      headingText: '📚 2026 Topps Chrome Marvel Insert Sets',
      rerenderFn: renderKandyChromeVault
    });
  }

  function renderKandyNeonVault(container) {
    renderVaultWithCollapsibleInserts(container, {
      baseDisplayId: 5,
      insertDisplays: NEON_INSERT_DISPLAYS,
      insertIds: NEON_INSERT_IDS,
      filterStateKey: 'neonInsertFilter',
      headingText: '⚡ 2026 Topps Neon Marvel Insert, Variation & Sketch Sets',
      rerenderFn: renderKandyNeonVault
    });
  }

  function renderKandySapphireVault(container) {
    renderVaultWithCollapsibleInserts(container, {
      baseDisplayId: 7,
      insertDisplays: SAPPHIRE_INSERT_DISPLAYS,
      insertIds: SAPPHIRE_INSERT_IDS,
      filterStateKey: 'sapphireInsertFilter',
      headingText: '💎 2026 Topps Chrome Sapphire Marvel Insert & Autograph Sets',
      rerenderFn: renderKandySapphireVault
    });
  }

  // Render All-Cards Explorer Tab (Zero Money Values!)
  // [DOC §7.4] Master Vault Explorer (Global Search, Multi-Filter & Quick-Tags)
  function renderExplorer() {
    const f = state.filters;
    let list = CARDS.filter(c => {
      const missing = isCardMissing(c);
      if (f.quickTag === 'missing') {
        if (!missing) return false;
      } else {
        if (missing) return false;
      }
      if (f.owner !== 'all' && c.owner !== f.owner) return false;
      if (f.display !== 'all') {
        if (f.display === 'chrome-inserts') {
          if (!CHROME_INSERT_IDS.has(c.display)) return false;
        } else if (f.display === 'neon-inserts') {
          if (!NEON_INSERT_IDS.has(c.display)) return false;
        } else if (f.display === 'sapphire-inserts') {
          if (!SAPPHIRE_INSERT_IDS.has(c.display)) return false;
        } else if (String(c.display) !== f.display) {
          return false;
        }
      }
      if (f.set !== 'all' && c.set !== f.set) return false;
      if (f.quickTag !== 'all' && f.quickTag !== 'missing') {
        if (f.quickTag === 'ace' && !c.grade) return false;
        else if (f.quickTag === 'low10' && !(c.printRun && c.printRun <= 10)) return false;
        else if (f.quickTag === 'auto' && !c.tags.includes('Autograph')) return false;
        else if (f.quickTag === 'casehit' && !c.tags.includes('Case Hit')) return false;
        else if (f.quickTag === 'special' && !(c.tags.includes('Alpha #1') || c.tags.includes('Bookend'))) return false;
        else if (f.quickTag === 'needs-photo' && !isCardNeedingPhoto(c)) return false;
      }
      if (f.search.trim()) {
        const q = f.search.trim().toLowerCase();
        const hay = `${c.character} ${c.parallel} ${c.set} ${c.cardNum} ${getCardSerial(c)} ${c.artist || ''} ${c.subset} ${c.baseFilename}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list = sortCards(list, f.sort);
    const totalOwned = CARDS.filter(c => !isCardMissing(c)).length;

    document.getElementById('explorer-summary').textContent =
      f.quickTag === 'missing'
        ? `Showing ${list.length} Missing Checklist Slots`
        : (f.quickTag === 'needs-photo'
            ? `Showing ${list.length} owned card${list.length === 1 ? '' : 's'} needing a real photo`
            : `Showing ${list.length} of ${totalOwned} owned cards`);

    const grid = document.getElementById('explorer-grid');
    if (grid.parentNode) {
      grid.parentNode.querySelectorAll(':scope > .load-more-bar').forEach(el => el.remove());
    }
    if (!list.length) {
      grid.innerHTML = f.quickTag === 'needs-photo'
        ? '<div style="padding:36px;text-align:center;color:var(--text-muted);font-weight:700;">🎉 Every tracked owned card already has a photo!</div>'
        : '<div style="padding:36px;text-align:center;color:var(--text-muted);font-weight:700;">No cards match those filters—try clearing your search!</div>';
      return;
    }
    renderChunkedCards(grid, list, 60, grid.parentNode);
  }

  // Render Sets, Checklists, Pull Odds & Chase Tracker Tab (Zero Money Values!)
  // [DOC §7.4 & §4.3] Sets, Checklists, Pull Odds & Chase Tracker Tab (Money-Free)
  function renderSetsTab() {
    const setsWrap = document.getElementById('sets-cards-wrap');
    setsWrap.innerHTML = SETS.map(s => `
      <div class="set-card">
        <span class="pill" style="margin-bottom:10px;">Released ${s.releaseDate} · ${s.baseSize}</span>
        <h3>${s.name}</h3>
        <p style="color:var(--text-muted);line-height:1.58;font-size:0.94rem;">${s.summary}</p>
        <strong style="font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;">Box Formats</strong>
        <ul>${s.formats.map(x => `<li>${x}</li>`).join('')}</ul>
        <strong style="font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;">Key Inserts &amp; Chases</strong>
        <ul>${s.inserts.map(x => `<li>${x}</li>`).join('')}</ul>
        <strong style="font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;display:block;margin-bottom:8px;">Full Base &amp; Insert Character Checklists</strong>
        <div class="checklist-links">
          ${s.links.map(l => `<a href="${l.url}" target="_blank" rel="noopener noreferrer"><span>🔗 ${l.label}</span><span>↗</span></a>`).join('')}
        </div>
      </div>
    `).join('');

    const oddsBody = document.getElementById('odds-tbody');
    oddsBody.innerHTML = ODDS.map(o => `
      <tr>
        <td><span class="pill ${o.set === 'Chrome' ? 'pill-gold' : (o.set === 'Sapphire' ? 'pill-sapphire' : 'pill-cyan')}">${o.set}</span></td>
        <td><strong>${o.item}</strong></td>
        <td style="font-family:'JetBrains Mono',monospace;">${o.hobby}</td>
        <td style="font-family:'JetBrains Mono',monospace;">${o.mega}</td>
        <td style="font-family:'JetBrains Mono',monospace;">${o.blaster}</td>
        <td style="color:var(--text-muted);">${o.highlight}</td>
      </tr>
    `).join('');

    const chaseWrap = document.getElementById('chase-grid');
    chaseWrap.innerHTML = CHASES.map(ch => `
      <div class="chase-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="pill ${ch.owner === 'Hope' ? 'pill-pink' : 'pill-gold'}">${ch.owner}'s Chase</span>
          <span style="font-size:0.74rem;font-weight:800;color:var(--pink);">${ch.priority}</span>
        </div>
        <h4 style="margin:0 0 6px;font-size:1.05rem;">${ch.title}</h4>
        <p style="margin:0;font-size:0.86rem;color:var(--text-muted);line-height:1.5;">${ch.detail}</p>
      </div>
    `).join('');
  }

  // ==========================================================================
  // DEDICATED ESTIMATED VALUES TAB (BREAKDOWN + RANKED DESCENDING LIST)
  // ==========================================================================
  // [DOC §7.4 & §1.2] Dedicated Estimated Values Dashboard (ONLY tab rendering £ GBP)
  function renderValuesTab() {
    const ownedAll = CARDS.filter(c => !isCardMissing(c));
    const ownedKandy = ownedAll.filter(c => c.owner === 'Kandy');
    const ownedHope = ownedAll.filter(c => c.owner === 'Hope');
    const mode = state.valMode;

    // 1. Update Estimate Mode Buttons & Column Highlights
    document.querySelectorAll('#val-mode-switcher button').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });

    ['low', 'mid', 'high'].forEach(m => {
      const thBd = document.getElementById(`th-bd-${m}`);
      const thRk = document.getElementById(`th-rk-${m}`);
      if (thBd) thBd.classList.toggle('col-active-val', m === mode);
      if (thRk) thRk.classList.toggle('col-active-val', m === mode);
    });

    // 2. Top KPI Cards
    const grandLow = sumVals(ownedAll, 'low');
    const grandHigh = sumVals(ownedAll, 'high');
    const grandCur = sumVals(ownedAll, mode);
    const kandyCur = sumVals(ownedKandy, mode);
    const hopeCur = sumVals(ownedHope, mode);

    const rankedAll = sortCards(ownedAll, 'val-desc');
    const topCard = rankedAll[0] || null;

    document.getElementById('val-kpi-total').textContent = fmtGBP(grandCur);
    document.getElementById('val-kpi-range').textContent = `Range: ${fmtGBP(grandLow)} – ${fmtGBP(grandHigh)}`;
    document.getElementById('val-kpi-kandy').textContent = fmtGBP(kandyCur);
    document.getElementById('val-kpi-kandy-sub').textContent = `${ownedKandy.length} owned cards (${fmtGBP(sumVals(ownedKandy, 'low'))}–${fmtGBP(sumVals(ownedKandy, 'high'))})`;
    document.getElementById('val-kpi-hope').textContent = fmtGBP(hopeCur);
    document.getElementById('val-kpi-hope-sub').textContent = `${ownedHope.length} owned cards (${fmtGBP(sumVals(ownedHope, 'low'))}–${fmtGBP(sumVals(ownedHope, 'high'))})`;
    document.getElementById('val-kpi-top').textContent = topCard ? fmtGBP(cardVal(topCard, mode)) : '£0';
    document.getElementById('val-kpi-top-sub').textContent = topCard
      ? `${topCard.character} · ${getCardSerial(topCard)}${topCard.grade ? ' · ' + topCard.grade.replace(' Gem Mint', '').replace(' Mint', '') : ''}`
      : '—';

    const unpricedCount = ownedAll.filter(c => cardVal(c, 'mid') <= 0).length;
    const unpricedPill = document.getElementById('val-unpriced-pill');
    if (unpricedPill) {
      unpricedPill.hidden = unpricedCount === 0;
      unpricedPill.textContent = `⚠️ ${unpricedCount} unpriced card${unpricedCount === 1 ? '' : 's'} (£0)`;
    }

    // Dynamic audit metadata & owner valuation agent bar
    const valMetaRoot = state.valuations;
    const hasAgentAudit = Boolean(valMetaRoot && valMetaRoot.asOfDate && Object.keys(valMetaRoot.cards || {}).length > 0);
    const auditDateStr = hasAgentAudit ? formatAuditDateShort(valMetaRoot.asOfDate) : '26 Nov 2026';
    const fxStr = hasAgentAudit && valMetaRoot.fxRateUsdToGbp
      ? `£${Number(valMetaRoot.fxRateUsdToGbp).toFixed(3)} / $1 USD`
      : '£0.763 / $1 USD';

    const valHeaderSub = document.getElementById('val-header-sub');
    if (valHeaderSub) {
      valHeaderSub.innerHTML = hasAgentAudit
        ? `Audited against live PriceCharting &amp; eBay UK/US completed sales (<strong>${escHtml(auditDateStr)} · ${escHtml(fxStr)}</strong>) via Gemini Search Grounding, including ACE 10/9 slab, Chrome Neon Etch &amp; bookend premiums.`
        : `Audited against live PriceCharting &amp; eBay UK/US completed sales (<strong>${escHtml(auditDateStr)} · ${escHtml(fxStr)}</strong>) including ACE 10/9 slab, Chrome Neon Etch &amp; bookend premiums.`;
    }
    const valAuditText = document.getElementById('val-audit-text');
    if (valAuditText) {
      if (hasAgentAudit) {
        const st = valMetaRoot.stats || {};
        const pricedByAgent = Object.keys(valMetaRoot.cards || {}).length;
        valAuditText.innerHTML = `🔍 <strong>Valuation Audit (${escHtml(auditDateStr)}):</strong> ${pricedByAgent} cards priced via <code>valuations.json</code> (${st.verifiedComps || 0} verified comps · ${st.tierComps || 0} tier comps · FX ${escHtml(fxStr)}). Cards £50+ include an <strong>ⓘ Info</strong> breakdown for eBay/buyer comparisons.`;
      } else {
        valAuditText.innerHTML = `🔍 <strong>Valuation Audit (${escHtml(auditDateStr)}):</strong> Benchmarked to eBay UK/US &amp; PriceCharting completed sales (FX ${escHtml(fxStr)}). Added custom cards from <code>custom-cards.json</code> are included live — click any row to inspect or adjust its GBP estimate.`;
      }
    }
    const runUnpricedBtn = document.getElementById('val-run-unpriced-btn');
    if (runUnpricedBtn) {
      runUnpricedBtn.dataset.hasUnpriced = unpricedCount > 0 ? '1' : '0';
      if (!valWorkflowPolling) {
        runUnpricedBtn.textContent = unpricedCount > 0 ? `⚡ Price Unpriced Cards (${unpricedCount})` : '✅ All Cards Priced';
        runUnpricedBtn.disabled = unpricedCount === 0;
      }
    }
    const highValEligibleCount = ownedAll.filter(c => {
      const m = getCardValMeta(c);
      return m.source !== 'manual' && m.mid >= 50;
    }).length;
    const runHighValBtn = document.getElementById('val-run-highval-btn');
    if (runHighValBtn) {
      runHighValBtn.dataset.hasHighVal = highValEligibleCount > 0 ? '1' : '0';
      if (!valWorkflowPolling) {
        runHighValBtn.textContent = highValEligibleCount > 0
          ? `💎 Re-Audit £50+ Cards (${highValEligibleCount})`
          : '💎 Re-Audit £50+ Cards';
        runHighValBtn.disabled = highValEligibleCount === 0;
      }
    }
    const fallbackActionsLink = document.getElementById('val-actions-fallback-link');
    if (fallbackActionsLink && state.gh && state.gh.owner && state.gh.repo) {
      fallbackActionsLink.href = `https://github.com/${encodeURIComponent(state.gh.owner)}/${encodeURIComponent(state.gh.repo)}/actions/workflows/revalue-vault.yml`;
    }

    // 3. Estimated Market Value Breakdown Table
    const summaryRows = [
      { label: 'Hope: Moon Girl Rainbow', owner: 'Hope', filter: c => c.display === 1 },
      { label: 'Hope: Devil Dinosaur Rainbow', owner: 'Hope', filter: c => c.display === 2 },
      { label: 'Hope: Neon/Sapphire Others', owner: 'Hope', filter: c => c.display === 6 },
      { label: "Kandy: Chrome Base (Numbered Only)", owner: 'Kandy', filter: c => c.display === 3 },
      { label: `Kandy: Chrome Insert Sets (${CHROME_INSERT_DISPLAYS.length} Sets)`, owner: 'Kandy', filter: c => CHROME_INSERT_IDS.has(c.display) },
      { label: "Kandy: Neon Base (Numbered Only)", owner: 'Kandy', filter: c => c.display === 5 },
      { label: `Kandy: Neon Insert & Variation Sets (${NEON_INSERT_DISPLAYS.length} Sets)`, owner: 'Kandy', filter: c => NEON_INSERT_IDS.has(c.display) },
      { label: "Kandy: Sapphire Base (Numbered Only)", owner: 'Kandy', filter: c => c.display === 7 },
      { label: `Kandy: Sapphire Insert & Auto Sets (${SAPPHIRE_INSERT_DISPLAYS.length} Sets)`, owner: 'Kandy', filter: c => SAPPHIRE_INSERT_IDS.has(c.display) },
    ];

    const colClass = (m) => m === mode ? 'col-active-val' : '';
    const valBody = document.getElementById('valuation-tbody');
    valBody.innerHTML = summaryRows.map(row => {
      const dc = ownedAll.filter(row.filter);
      return `
        <tr>
          <td><strong>${row.label}</strong></td>
          <td><span class="pill ${row.owner === 'Hope' ? 'pill-pink' : 'pill-cyan'}">${row.owner}</span></td>
          <td>${dc.length}</td>
          <td class="${colClass('low')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(sumVals(dc, 'low'))}</td>
          <td class="${colClass('mid')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(sumVals(dc, 'mid'))}</td>
          <td class="${colClass('high')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(sumVals(dc, 'high'))}</td>
        </tr>
      `;
    }).join('') + `
      <tr style="background:var(--surface-soft);font-weight:800;">
        <td colspan="2">COMBINED VAULT TOTAL (HOPE + KANDY)</td>
        <td>${ownedAll.length}</td>
        <td class="${colClass('low')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(grandLow)}</td>
        <td class="${colClass('mid')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(sumVals(ownedAll, 'mid'))}</td>
        <td class="${colClass('high')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(grandHigh)}</td>
      </tr>
    `;

    // 4. Owner Filter Buttons (Together = Default, Kandy, Hope)
    document.getElementById('val-btn-all').textContent = `✨ Together (${ownedAll.length})`;
    document.getElementById('val-btn-kandy').textContent = `🏆 Kandy's Cards (${ownedKandy.length})`;
    document.getElementById('val-btn-hope').textContent = `🌈 Hope's Cards (${ownedHope.length})`;
    document.querySelectorAll('#val-owner-filter button').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.vowner === state.valOwnerFilter);
    });

    // 5. Filtered & Ranked Descending Card List
    const q = state.valSearch.trim().toLowerCase();
    const filteredList = rankedAll.filter(c => {
      if (state.valOwnerFilter !== 'all' && c.owner !== state.valOwnerFilter) return false;
      if (q) {
        const hay = `${c.character} ${c.parallel} ${c.set} ${c.cardNum} ${getCardSerial(c)} ${c.grade || ''} ${c.artist || ''} ${c.owner}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const filteredSubtotal = sumVals(filteredList, mode);
    const ownerLabel = state.valOwnerFilter === 'all'
      ? "Kandy & Hope Together"
      : `${state.valOwnerFilter}'s Cards`;
    const modeLabel = mode === 'low' ? 'Low' : (mode === 'high' ? 'High' : 'Mid');

    document.getElementById('val-list-summary').textContent =
      `Showing ${filteredList.length} cards (${ownerLabel}) · Sorted highest → lowest (${modeLabel} Est.) · Click any row to inspect`;
    document.getElementById('val-list-subtotal-pill').textContent =
      `Subtotal (${modeLabel}): ${fmtGBP(filteredSubtotal)}`;

    const rankedTbody = document.getElementById('val-ranked-tbody');
    const valTableWrap = rankedTbody.closest('.table-wrap');
    if (valTableWrap && valTableWrap.parentNode) {
      valTableWrap.parentNode.querySelectorAll(':scope > .load-more-bar').forEach(el => el.remove());
    }
    rankedTbody.innerHTML = '';

    if (!filteredList.length) {
      rankedTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--text-muted);font-weight:700;">No cards match your search filter.</td></tr>';
      return;
    }

    const ROW_CHUNK = 100;
    let shownRows = 0;
    let valLoadBar = null;

    function buildValRow(c, idx) {
      const rank = idx + 1;
      const rankClass = rank <= 3 ? `rank-${rank}` : '';
      const serial = getCardSerial(c);
      const valMeta = getCardValMeta(c);
      const { low, high, mid } = valMeta;
      const badge = formatBasisBadge(valMeta);
      const badgeTitle = valMeta.note ? `${badge.label}: ${valMeta.note}` : badge.label;

      const gradeInfo = parseGrade(c.grade);
      const gradeHTML = gradeInfo
        ? `<span class="val-grade-pill ${gradeInfo.score === '9' ? 'ace-9' : ''}">${escHtml(gradeInfo.label)}</span>`
        : '';
      const infoBtnHTML = mid >= 50
        ? `<button type="button" class="btn-val-info" data-val-info-trigger aria-label="Valuation summary for ${escHtml(c.character)} (${escHtml(c.parallel)})" title="View valuation summary for eBay / buyer comparison">ⓘ Info</button>`
        : '';

      const tr = document.createElement('tr');
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', `Inspect #${rank} ${c.character} (${c.parallel}), Mid ${fmtGBP(mid)}`);
      tr.innerHTML = `
        <td><span class="rank-badge ${rankClass}">#${rank}</span></td>
        <td>
          <div class="val-card-cell">
            <div class="val-thumb"><img alt="${escHtml(c.character)}" loading="lazy" decoding="async" /></div>
            <div class="val-card-info">
              <span class="val-card-name">${escHtml(c.character)}${c.artist ? ` <span style="font-weight:600;color:var(--text-muted);font-size:0.78rem;">(${escHtml(c.artist)})</span>` : ''}</span>
              <span class="val-card-sub">
                ${escHtml(c.set)} · ${escHtml(c.parallel)}
                ${mid > 0 ? `<span class="val-basis-chip ${badge.cls}" title="${escHtml(badgeTitle)}">${escHtml(badge.label)}</span>` : ''}
              </span>
            </div>
          </div>
        </td>
        <td><span class="pill ${c.owner === 'Hope' ? 'pill-pink' : 'pill-cyan'}">${escHtml(c.owner)}</span></td>
        <td>
          <div class="val-serial-stack">
            <span class="serial-chip">${escHtml(serial === 'Unnumbered' ? c.cardNum : serial)}</span>
            ${gradeHTML}
          </div>
        </td>
        <td class="${colClass('low')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(low)}</td>
        <td class="${colClass('mid')}" style="font-family:'JetBrains Mono',monospace;">
          <div class="val-mid-cell">
            <span>${fmtGBP(mid)}</span>
            ${infoBtnHTML}
          </div>
        </td>
        <td class="${colClass('high')}" style="font-family:'JetBrains Mono',monospace;">${fmtGBP(high)}</td>
      `;

      const thumbImg = tr.querySelector('.val-thumb img');
      attachSmartImage(thumbImg, c, null, true);
      const infoBtn = tr.querySelector('[data-val-info-trigger]');
      if (infoBtn) {
        infoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openValInfoModal(c);
        });
        infoBtn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            openValInfoModal(c);
          }
        });
      }
      tr.addEventListener('click', () => openCardModal(c, true));
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openCardModal(c, true);
        }
      });
      return tr;
    }

    function appendValRows(count) {
      const frag = document.createDocumentFragment();
      const end = Math.min(filteredList.length, shownRows + count);
      for (let i = shownRows; i < end; i++) {
        frag.appendChild(buildValRow(filteredList[i], i));
      }
      rankedTbody.appendChild(frag);
      shownRows = end;
      updateValBar();
    }

    function updateValBar() {
      if (shownRows >= filteredList.length || !valTableWrap) {
        if (valLoadBar) valLoadBar.remove();
        valLoadBar = null;
        return;
      }
      if (!valLoadBar) {
        valLoadBar = document.createElement('div');
        valLoadBar.className = 'load-more-bar';
        valTableWrap.parentNode.insertBefore(valLoadBar, valTableWrap.nextSibling);
      }
      const remaining = filteredList.length - shownRows;
      const nextStep = Math.min(ROW_CHUNK, remaining);
      valLoadBar.innerHTML = `
        <span class="load-more-info">Showing <strong>${shownRows}</strong> of <strong>${filteredList.length}</strong> ranked cards</span>
        <div class="load-more-actions">
          <button type="button" class="btn btn-primary" data-val-next>➕ Load ${nextStep} More</button>
          ${remaining > ROW_CHUNK ? `<button type="button" class="btn btn-soft" data-val-all>Show All (${remaining} remaining)</button>` : ''}
        </div>
      `;
      valLoadBar.querySelector('[data-val-next]').addEventListener('click', () => appendValRows(ROW_CHUNK));
      const allBtn = valLoadBar.querySelector('[data-val-all]');
      if (allBtn) allBtn.addEventListener('click', () => appendValRows(filteredList.length - shownRows));
    }

    appendValRows(ROW_CHUNK);
  }

  // ==========================================================================
  // £50+ VALUATION SUMMARY INFO POPUP & GITHUB ACTIONS VALUATION AGENT DISPATCH
  // ==========================================================================
  let currentValInfoCard = null;
  let valWorkflowPolling = false;
  let valPollTimer = null;
  let valActiveTargetCardId = '';

  function buildFallbackRationale(card, meta) {
    const serial = getCardSerial(card);
    const parts = [];
    const gradeStr = card.grade ? `graded ${card.grade}` : 'raw (One-Touch condition)';
    parts.push(`${card.set} ${card.cardNum} ${card.character} (${card.parallel}${serial !== 'Unnumbered' ? `, serial ${serial}` : ''}), ${gradeStr}.`);
    if (meta.source === 'manual') {
      parts.push(`This range (${fmtGBP(meta.low)}–${fmtGBP(meta.high)}, Mid ${fmtGBP(meta.mid)}) was manually set by the vault owner based on direct market tracking.`);
    } else if (meta.note) {
      parts.push(`${meta.note}.`);
    }
    const factors = [];
    if (card.printRun && card.printRun <= 50) factors.push(`short print run (/${card.printRun})`);
    if (card.odds && card.odds !== 'Base / Parallel') factors.push(`pull odds ${card.odds}`);
    if (card.grade) factors.push(`${card.grade} slab premium`);
    if (Array.isArray(card.tags) && card.tags.includes('Alpha #1')) factors.push('Alpha #1 serial');
    if (Array.isArray(card.tags) && card.tags.includes('Bookend')) factors.push('Bookend serial');
    if (Array.isArray(card.tags) && card.tags.includes('Autograph')) factors.push('authentic autograph');
    if (Array.isArray(card.tags) && card.tags.includes('Case Hit')) factors.push('SSP case hit');
    if (factors.length) {
      parts.push(`Key value drivers: ${factors.join(', ')}.`);
    }
    return parts.join(' ');
  }

  function buildValuationSummaryText(card) {
    const meta = getCardValMeta(card);
    const serial = getCardSerial(card);
    const dateStr = formatAuditDateShort(meta.updatedAt || (state.valuations && state.valuations.asOfDate)) || 'Latest Audit';
    const fxVal = state.valuations && state.valuations.fxRateUsdToGbp
      ? `£${Number(state.valuations.fxRateUsdToGbp).toFixed(3)}/$1 USD`
      : '£0.763/$1 USD';
    const rationale = meta.rationale || buildFallbackRationale(card, meta);
    const lines = [
      `${card.set} · ${card.cardNum} ${card.character} — ${card.parallel}${serial !== 'Unnumbered' ? ` (${serial})` : ''}${card.grade ? ` [${card.grade}]` : ''}`,
      `Estimated UK Market Value: ${fmtGBP(meta.low)} – ${fmtGBP(meta.high)} (Mid: ${fmtGBP(meta.mid)})`,
      `Basis: ${formatBasisBadge(meta).label}${meta.sourceTitle ? ` (${meta.sourceTitle})` : ''} · Audited ${dateStr} · FX ${fxVal}`,
      '',
      `Valuation Rationale:`,
      rationale
    ];
    if (Array.isArray(meta.comps) && meta.comps.length) {
      lines.push('', 'Comparable References:');
      meta.comps.forEach(comp => lines.push(`- ${comp}`));
    }
    return lines.join('\n');
  }

  function renderValInfoModalContent(card) {
    if (!card) return;
    const meta = getCardValMeta(card);
    const serial = getCardSerial(card);
    const badge = formatBasisBadge(meta);
    const dateStr = formatAuditDateShort(meta.updatedAt || (state.valuations && state.valuations.asOfDate)) || 'Base Benchmark';
    const fxStr = state.valuations && state.valuations.fxRateUsdToGbp
      ? `FX £${Number(state.valuations.fxRateUsdToGbp).toFixed(3)} / $1 USD`
      : 'FX £0.763 / $1 USD';

    document.getElementById('val-info-title').textContent =
      `${card.character}${serial !== 'Unnumbered' ? ` (${serial})` : ''}`;
    document.getElementById('val-info-subtitle').textContent =
      `${card.set} · ${card.cardNum} · ${card.parallel}${card.grade ? ` · ${card.grade}` : ''}`;

    document.getElementById('val-info-prices').innerHTML = `
      <div class="val-info-price-box"><span>Low Est.</span><strong>${fmtGBP(meta.low)}</strong></div>
      <div class="val-info-price-box is-mid"><span>Mid Est.</span><strong>${fmtGBP(meta.mid)}</strong></div>
      <div class="val-info-price-box"><span>High Est.</span><strong>${fmtGBP(meta.high)}</strong></div>
    `;

    document.getElementById('val-info-meta').innerHTML = `
      <span class="val-basis-chip ${badge.cls}">${escHtml(badge.label)}</span>
      ${meta.sourceTitle ? `<span>${escHtml(meta.sourceTitle)}</span>` : ''}
      <span>Audited ${escHtml(dateStr)}</span>
      <span>${escHtml(fxStr)}</span>
    `;

    document.getElementById('val-info-rationale').textContent =
      meta.rationale || buildFallbackRationale(card, meta);

    const compsEl = document.getElementById('val-info-comps');
    if (compsEl) {
      if (Array.isArray(meta.comps) && meta.comps.length) {
        compsEl.hidden = false;
        compsEl.innerHTML = meta.comps.map(c => `<li>${escHtml(c)}</li>`).join('');
      } else {
        compsEl.hidden = true;
        compsEl.innerHTML = '';
      }
    }

    const links = buildCompSearchLinks(card);
    const linksEl = document.getElementById('val-info-links');
    if (linksEl) {
      linksEl.innerHTML = `
        <span class="comp-links-label">Verify Live:</span>
        <a href="${escHtml(links.ebayUkUrl)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip">eBay UK Sold ↗</a>
        <a href="${escHtml(links.priceChartingUrl)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip">PriceCharting ↗</a>
        <a href="${escHtml(links.point130Url)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip" title="Paste: ${escHtml(links.query)}">130point ↗</a>
      `;
    }

    const reauditBtn = document.getElementById('val-info-reaudit-btn');
    if (reauditBtn) {
      reauditBtn.disabled = valWorkflowPolling;
    }
  }

  function openValInfoModal(card) {
    if (!card) return;
    currentValInfoCard = card;
    const modal = document.getElementById('val-info-modal');
    if (!modal) return;

    renderValInfoModalContent(card);

    const reauditStatus = document.getElementById('val-info-reaudit-status');
    if (reauditStatus && (!valWorkflowPolling || valActiveTargetCardId !== card.id)) {
      reauditStatus.hidden = true;
      reauditStatus.textContent = '';
      reauditStatus.className = 'upload-status val-agent-status';
    }

    openModalDialog(modal, closeValInfoModal, document.getElementById('val-info-close-btn'));
  }

  function closeValInfoModal() {
    currentValInfoCard = null;
    closeModalDialog(document.getElementById('val-info-modal'));
  }

  async function copyValuationSummaryForBuyer(card) {
    if (!card) return;
    const text = buildValuationSummaryText(card);
    try {
      await navigator.clipboard.writeText(text);
      showToast('📋 Copied valuation summary for eBay / buyer!');
    } catch (_) {
      showToast('Could not copy automatically — select the rationale text above to copy.');
    }
  }

  function setValuationDispatchButtonsDisabled(dis) {
    const unpricedBtn = document.getElementById('val-run-unpriced-btn');
    const highValBtn = document.getElementById('val-run-highval-btn');
    const fullBtn = document.getElementById('val-run-full-btn');
    const singleBtn = document.getElementById('val-info-reaudit-btn');
    if (unpricedBtn) unpricedBtn.disabled = dis ? true : (unpricedBtn.dataset.hasUnpriced === '0');
    if (highValBtn) highValBtn.disabled = dis ? true : (highValBtn.dataset.hasHighVal === '0');
    if (fullBtn) fullBtn.disabled = dis;
    if (singleBtn) singleBtn.disabled = dis;
  }

  function setValuationStatusBanner(clsSuffix, html, targetCardId = '') {
    const cls = clsSuffix ? `upload-status val-agent-status ${clsSuffix}` : 'upload-status val-agent-status';
    const statusEl = document.getElementById('val-agent-status');
    if (statusEl) {
      statusEl.className = cls;
      statusEl.innerHTML = html;
    }
    const modalStatusEl = document.getElementById('val-info-reaudit-status');
    if (modalStatusEl && targetCardId && currentValInfoCard && currentValInfoCard.id === targetCardId) {
      modalStatusEl.hidden = false;
      modalStatusEl.className = cls;
      modalStatusEl.innerHTML = html;
    }
  }

  function stopValuationPolling() {
    valWorkflowPolling = false;
    valActiveTargetCardId = '';
    clearTimeout(valPollTimer);
    valPollTimer = null;
  }

  async function dispatchValuationWorkflow(mode = 'unpriced', opts = {}) {
    if (!hasGitHubEditPermissions()) {
      openGHModal('Connect GitHub Sync to run the Market Valuation Agent.');
      return;
    }
    const { owner, repo, branch, token } = state.gh;
    const targetBranch = branch || 'main';
    const workflowFile = 'revalue-vault.yml';
    const actionsUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${workflowFile}`;
    const cardId = mode === 'single' ? String(opts.cardId || '').trim() : '';
    const cardLabel = String(opts.cardLabel || '').trim();

    if (mode === 'single' && !cardId) return;

    if (mode === 'full' && typeof confirm === 'function') {
      const ok = confirm('Run a Full Market Re-Audit across all non-manual owned cards? This uses Gemini Search Grounding (~10–15 min) and automatically updates the live site when finished.');
      if (!ok) return;
    }

    const modeTitle = mode === 'full'
      ? 'Full Market Re-Audit'
      : (mode === 'high-value'
          ? '£50+ High-Value Re-Audit'
          : (mode === 'single'
              ? `Single-Card Re-Audit${cardLabel ? ` (${escHtml(cardLabel)})` : ''}`
              : 'Unpriced Card Valuation'));

    valActiveTargetCardId = cardId;
    setValuationDispatchButtonsDisabled(true);
    setValuationStatusBanner('', `⏳ Dispatching ${modeTitle} workflow on GitHub Actions...`, cardId);

    const inputs = { mode };
    if (cardId) inputs.card_id = cardId;

    const dispatchedAt = Date.now();
    try {
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${workflowFile}/dispatches`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token.trim()}`,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ ref: targetBranch, inputs })
        }
      );

      if (res.status === 403 || res.status === 404) {
        valActiveTargetCardId = '';
        setValuationDispatchButtonsDisabled(false);
        setValuationStatusBanner(
          'err',
          `🔒 Token lacks GitHub Actions permission (HTTP ${res.status}). Update your Fine-Grained PAT to enable <strong>Actions: Read and write</strong>, or <a href="${escHtml(actionsUrl)}" target="_blank" rel="noopener noreferrer">run the workflow directly on GitHub Actions ↗</a>.`,
          cardId
        );
        return;
      }

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `HTTP ${res.status}`);
      }

      valWorkflowPolling = true;
      setValuationStatusBanner(
        'ok',
        `✅ ${modeTitle} queued! Polling live progress (<a href="${escHtml(actionsUrl)}" target="_blank" rel="noopener noreferrer">View GitHub Actions ↗</a>)...`,
        cardId
      );
      pollValuationWorkflowRun(dispatchedAt, actionsUrl, { mode, cardId });
    } catch (err) {
      valActiveTargetCardId = '';
      setValuationDispatchButtonsDisabled(false);
      setValuationStatusBanner('err', `❌ Could not start valuation run: ${escHtml(err.message)}`, cardId);
    }
  }

  function pollValuationWorkflowRun(dispatchedAt, actionsUrl, opts = {}) {
    const { owner, repo, branch, token } = state.gh;
    const targetBranch = branch || 'main';
    const workflowFile = 'revalue-vault.yml';
    const mode = opts.mode || 'unpriced';
    const targetCardId = opts.cardId || '';
    const pollIntervalMs = mode === 'single' ? 5000 : 10000;
    const MAX_POLL_MS = 25 * 60 * 1000;

    async function tick() {
      if (!valWorkflowPolling) return;
      if (Date.now() - dispatchedAt > MAX_POLL_MS) {
        stopValuationPolling();
        setValuationDispatchButtonsDisabled(false);
        setValuationStatusBanner(
          '',
          `⏱️ Still running in GitHub Actions — <a href="${escHtml(actionsUrl)}" target="_blank" rel="noopener noreferrer">check progress here ↗</a> and refresh once complete.`,
          targetCardId
        );
        return;
      }

      try {
        const res = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${workflowFile}/runs?branch=${encodeURIComponent(targetBranch)}&per_page=3`,
          {
            headers: {
              'Authorization': `Bearer ${token.trim()}`,
              'Accept': 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28'
            },
            cache: 'no-store'
          }
        );
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          stopValuationPolling();
          setValuationDispatchButtonsDisabled(false);
          setValuationStatusBanner(
            'err',
            `🔒 Could not poll Actions run (HTTP ${res.status}) — check your token's <strong>Actions</strong> permission or <a href="${escHtml(actionsUrl)}" target="_blank" rel="noopener noreferrer">view progress directly on GitHub Actions ↗</a>.`,
            targetCardId
          );
          return;
        }
        if (res.ok) {
          const data = await res.json();
          const runs = Array.isArray(data && data.workflow_runs) ? data.workflow_runs : [];
          const run = runs.find(r => new Date(r.created_at).getTime() >= dispatchedAt - 15000);
          if (run) {
            const runLink = `<a href="${escHtml(run.html_url || actionsUrl)}" target="_blank" rel="noopener noreferrer">View Log ↗</a>`;
            if (run.status === 'completed') {
              stopValuationPolling();
              setValuationDispatchButtonsDisabled(false);
              if (run.conclusion === 'success') {
                await loadRemoteValuations({ skipRender: true });
                if (state.activeTab === 'values') renderValuesTab();
                let manualNote = '';
                if (currentValInfoCard) {
                  renderValInfoModalContent(currentValInfoCard);
                  if (targetCardId && currentValInfoCard.id === targetCardId && getCardValMeta(currentValInfoCard).source === 'manual') {
                    manualNote = ' (Your manual £ override is still active — open Edit Value → Reset to Auto to switch.)';
                  }
                }
                if (currentModalCard && currentModalShowValue) {
                  renderModalDetails(currentModalCard);
                }
                setValuationStatusBanner(
                  'ok',
                  `🎉 Market valuations updated &amp; deployed live!${escHtml(manualNote)} (${runLink})`,
                  targetCardId
                );
                showToast('🎉 Market valuations refreshed from live comps!');
              } else {
                setValuationStatusBanner(
                  'err',
                  `❌ Valuation run ended with status "${escHtml(run.conclusion || 'failed')}" (${runLink}).`,
                  targetCardId
                );
              }
              return;
            }
            const label = run.status === 'queued'
              ? '⏳ Queued on GitHub Actions'
              : (mode === 'single' ? '⚙️ Checking live comps for this card & deploying' : '⚙️ Pricing cards with Gemini Search Grounding & deploying');
            setValuationStatusBanner('', `${label}… (${runLink})`, targetCardId);
          }
        }
      } catch (_) {}

      valPollTimer = setTimeout(tick, pollIntervalMs);
    }

    valPollTimer = setTimeout(tick, 5000);
  }


  // ==========================================================================
  // ACCESSIBLE MODAL DIALOG MANAGER (FOCUS TRAP, RESTORE, SCROLL LOCK, ESCAPE)
  // ==========================================================================
  const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const openModalStack = [];

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    return Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function getModalFocusables(modalEl) {
    if (!modalEl) return [];
    return Array.from(modalEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  function openModalDialog(modalEl, closeFn, initialFocusEl = null) {
    if (!modalEl) return;
    const existingIdx = openModalStack.findIndex(entry => entry.el === modalEl);
    let triggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (existingIdx !== -1) {
      triggerEl = openModalStack[existingIdx].triggerEl;
      openModalStack.splice(existingIdx, 1);
    }
    openModalStack.push({ el: modalEl, closeFn, triggerEl });
    modalEl.classList.add('open');
    document.body.classList.add('modal-open');

    requestAnimationFrame(() => {
      if (!modalEl.classList.contains('open')) return;
      const target = (initialFocusEl && isElementVisible(initialFocusEl))
        ? initialFocusEl
        : (getModalFocusables(modalEl)[0] || modalEl.querySelector('.modal-box'));
      if (target && typeof target.focus === 'function') {
        if (!target.hasAttribute('tabindex') && target.classList.contains('modal-box')) {
          target.setAttribute('tabindex', '-1');
        }
        try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
      }
    });
  }

  function closeModalDialog(modalEl) {
    if (!modalEl) return;
    modalEl.classList.remove('open');
    const idx = openModalStack.findIndex(entry => entry.el === modalEl);
    let restoreEl = null;
    if (idx !== -1) {
      restoreEl = openModalStack[idx].triggerEl;
      openModalStack.splice(idx, 1);
    }
    document.body.classList.toggle('modal-open', openModalStack.length > 0);
    if (openModalStack.length > 0) {
      const top = openModalStack[openModalStack.length - 1];
      const nextFocus = getModalFocusables(top.el)[0];
      if (nextFocus) {
        try { nextFocus.focus({ preventScroll: true }); } catch (_) { nextFocus.focus(); }
      }
    } else if (restoreEl && document.contains(restoreEl) && isElementVisible(restoreEl)) {
      try { restoreEl.focus({ preventScroll: true }); } catch (_) { restoreEl.focus(); }
    }
  }

  // ==========================================================================
  // CARD INSPECTOR MODAL + STATUS TOGGLE + STAGED PHOTO STUDIO
  // ==========================================================================
  let currentModalCard = null;
  let currentModalShowValue = false;
  let pendingModalMissingState = false;
  let modalInitialValLow = 0;
  let modalInitialValHigh = 0;
  let pendingValReset = false;
  let cardModalSession = 0;
  let cardModalStageTimer = null;
  let addModalSession = 0;
  let addModalCloseTimer = null;

  function formatBasisBadge(meta) {
    if (!meta) return { cls: 'is-est', label: '~ Est.' };
    if (meta.source === 'manual') return { cls: 'is-manual', label: '✎ Manual' };
    if (meta.source === 'agent') {
      if (meta.basis === 'verified-comp') return { cls: 'is-comp', label: '✓ Comp' };
      if (meta.basis === 'tier-comp') return { cls: 'is-tier', label: '≈ Tier' };
      return { cls: 'is-est', label: '~ Est.' };
    }
    if (meta.source === 'base') return { cls: 'is-base', label: 'Base Est.' };
    return { cls: 'is-est', label: 'Unpriced' };
  }

  function formatAuditDateShort(tsOrIso) {
    if (!tsOrIso) return '';
    const d = typeof tsOrIso === 'number' ? new Date(tsOrIso) : new Date(String(tsOrIso));
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function renderModalDetails(card) {
    const missing = isCardMissing(card);
    const serial = getCardSerial(card);
    const valMeta = getCardValMeta(card);
    const { low, high, mid } = valMeta;
    const valText = missing
      ? '£0 (Missing from collection)'
      : (low === high ? fmtGBP(low) : `${fmtGBP(low)} – ${fmtGBP(high)} (Mid ${fmtGBP(mid)})`);

    const details = [
      ['Collection Status', missing ? '🔍 Missing (Chasing)' : '✅ Owned in Collection'],
      ['Serial Number', serial],
      ['Print Run', card.printRun ? `/${card.printRun}` : 'Unnumbered'],
      ['Format / Exclusivity', card.format],
      ['Pull Odds', card.odds],
      currentModalShowValue
        ? ['Est. Value (GBP)', valText]
        : ['Card Number', card.cardNum],
      ['Grade / Condition', missing ? 'Not yet acquired' : (card.grade || 'Raw · One-Touch Magnetic Case')],
      ['Subset / Artist', card.artist ? `${card.subset} · ${card.artist}` : card.subset]
    ];
    document.getElementById('modal-details').innerHTML = details.map(([k, v]) => `
      <div class="detail-item"><span>${escHtml(k)}</span><strong>${escHtml(v)}</strong></div>
    `).join('');

    // Valuation provenance + 1-click live comp links (strictly Values context only!)
    const valMetaEl = document.getElementById('modal-val-meta');
    if (valMetaEl) {
      if (currentModalShowValue && !missing) {
        const badge = formatBasisBadge(valMeta);
        const dateStr = formatAuditDateShort(valMeta.updatedAt || (state.valuations && state.valuations.asOfDate));
        const links = buildCompSearchLinks(card);
        const showInfoBtn = mid >= 50;
        valMetaEl.hidden = false;
        valMetaEl.innerHTML = `
          <div class="modal-val-meta-top">
            <span class="val-basis-chip ${badge.cls}">${escHtml(badge.label)}</span>
            ${valMeta.sourceTitle ? `<span class="modal-val-source">${escHtml(valMeta.sourceTitle)}</span>` : ''}
            ${dateStr ? `<span class="modal-val-date">${escHtml(dateStr)}</span>` : ''}
            ${showInfoBtn ? `<button type="button" class="btn-val-info" id="modal-open-val-info-btn">ⓘ Full Breakdown</button>` : ''}
          </div>
          ${valMeta.note ? `<p class="modal-val-note">${escHtml(valMeta.note)}</p>` : ''}
          <div class="comp-links-row">
            <span class="comp-links-label">Live Comps:</span>
            <a href="${escHtml(links.ebayUkUrl)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip">eBay UK Sold ↗</a>
            <a href="${escHtml(links.priceChartingUrl)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip">PriceCharting ↗</a>
            <a href="${escHtml(links.point130Url)}" target="_blank" rel="noopener noreferrer" class="comp-link-chip" title="Paste: ${escHtml(links.query)}">130point ↗</a>
          </div>
        `;
        const infoBtn = document.getElementById('modal-open-val-info-btn');
        if (infoBtn && typeof openValInfoModal === 'function') {
          infoBtn.addEventListener('click', () => openValInfoModal(card));
        }
      } else {
        valMetaEl.hidden = true;
        valMetaEl.innerHTML = '';
      }
    }

    // Apply/remove greyscale filter on modal preview immediately to match status!
    document.getElementById('modal-drop-preview').classList.toggle('is-missing', missing);
  }

  function syncModalStatusUI(card, draftMissing, showEditor = false) {
    pendingModalMissingState = draftMissing;
    const box = document.getElementById('modal-status-studio');
    const pill = document.getElementById('modal-status-pill');
    const toggleBtn = document.getElementById('modal-toggle-status-btn');
    const editValBtn = document.getElementById('modal-edit-val-btn');
    const resetValBtn = document.getElementById('status-reset-val-btn');
    const fields = document.getElementById('status-edit-fields');
    const valueFieldWrap = document.getElementById('status-value-field-wrap');
    const saveRow = document.getElementById('status-save-row');
    const markOwnedWrap = document.getElementById('opt-mark-owned-wrap');

    box.classList.toggle('is-missing', draftMissing);
    box.classList.toggle('is-owned', !draftMissing);
    document.getElementById('modal-drop-preview').classList.toggle('is-missing', draftMissing);

    if (draftMissing) {
      pill.className = 'status-pill-missing';
      pill.textContent = '🔍 Missing from Collection';
      toggleBtn.textContent = '🎉 Mark as Collected!';
      toggleBtn.className = 'btn btn-success';
      toggleBtn.style.padding = '6px 13px';
      toggleBtn.style.fontSize = '0.78rem';
      if (markOwnedWrap) markOwnedWrap.style.display = 'inline-flex';
    } else {
      pill.className = 'status-pill-owned';
      pill.textContent = '✅ Owned in Collection';
      toggleBtn.textContent = '↩️ Mark as Missing';
      toggleBtn.className = 'btn btn-soft';
      toggleBtn.style.padding = '6px 13px';
      toggleBtn.style.fontSize = '0.78rem';
      if (markOwnedWrap) markOwnedWrap.style.display = 'none';
    }

    if (editValBtn) {
      editValBtn.hidden = !(currentModalShowValue && !draftMissing);
      editValBtn.textContent = showEditor ? '✕ Cancel Edit' : '✏️ Edit Value';
    }
    if (resetValBtn) {
      const valMeta = getCardValMeta(card);
      resetValBtn.hidden = !(currentModalShowValue && !draftMissing && valMeta.source === 'manual' && valMeta.hasAutoEstimate && !pendingValReset);
    }

    // Only expose GBP inputs when opened from the Estimated Values tab
    if (valueFieldWrap) {
      valueFieldWrap.style.display = currentModalShowValue ? 'grid' : 'none';
    }
    fields.classList.toggle('single-col', !currentModalShowValue);
    fields.classList.toggle('visible', showEditor && !draftMissing);
    saveRow.classList.toggle('visible', showEditor);
  }

  function clearStagedCardPhoto(restoreImg = false) {
    if (state.stagedCardPhoto && state.stagedCardPhoto.previewUrl) {
      URL.revokeObjectURL(state.stagedCardPhoto.previewUrl);
    }
    state.stagedCardPhoto = null;
    document.getElementById('staged-panel').classList.remove('visible');
    const statusEl = document.getElementById('modal-upload-status');
    statusEl.textContent = '';
    statusEl.className = 'upload-status';
    if (restoreImg && currentModalCard) {
      attachSmartImage(document.getElementById('modal-img'), currentModalCard, null);
    }
  }

  async function stageCardPhotoBlob(blob) {
    if (!currentModalCard || !blob) return;
    const session = cardModalSession;
    const statusEl = document.getElementById('modal-upload-status');
    const sizeInfo = document.getElementById('staged-size-info');
    const optChecked = document.getElementById('opt-web-jpeg').checked;

    const previewUrl = URL.createObjectURL(blob);
    const modalImg = document.getElementById('modal-img');
    modalImg.onload = null;
    modalImg.onerror = null;
    modalImg.src = previewUrl;

    document.getElementById('staged-panel').classList.add('visible');
    statusEl.textContent = 'Preparing photo preview...';
    statusEl.className = 'upload-status';

    try {
      const processed = await processImageBlob(blob, optChecked);
      if (cardModalSession !== session) {
        URL.revokeObjectURL(previewUrl);
        return;
      }
      if (state.stagedCardPhoto && state.stagedCardPhoto.previewUrl) {
        URL.revokeObjectURL(state.stagedCardPhoto.previewUrl);
      }
      state.stagedCardPhoto = {
        rawBlob: blob,
        previewUrl,
        outBlob: processed.blob,
        outBase64: processed.base64
      };
      sizeInfo.textContent = `Preview Ready · ${processed.width}×${processed.height}px (${fmtKB(processed.blob.size)})`;
      statusEl.textContent = 'Looks good? Confirm to save to GitHub or save locally!';
      statusEl.className = 'upload-status ok';
    } catch (err) {
      URL.revokeObjectURL(previewUrl);
      if (cardModalSession === session) {
        statusEl.textContent = `Could not process image: ${err.message}`;
        statusEl.className = 'upload-status err';
      }
    }
  }

  // [DOC §7.5] Card Inspector Modal, Status Toggle & Staged Photo Studio
  function openCardModal(card, showValueContext = false) {
    cardModalSession++;
    clearTimeout(cardModalStageTimer);
    cardModalStageTimer = null;
    currentModalCard = card;
    currentModalShowValue = Boolean(showValueContext || state.activeTab === 'values');
    clearStagedCardPhoto(false);

    const optWebJpeg = document.getElementById('opt-web-jpeg');
    if (optWebJpeg) optWebJpeg.checked = true;

    const modal = document.getElementById('card-modal');
    const img = document.getElementById('modal-img');
    attachSmartImage(img, card, null);

    const dispMeta = DISPLAYS_BY_ID.get(card.display);
    document.getElementById('modal-title').textContent = card.character;
    document.getElementById('modal-subtitle').textContent = `${card.set} · ${card.cardNum} · ${card.parallel}`;
    document.getElementById('modal-owner-badge').textContent =
      `${card.owner}'s Vault · ${dispMeta ? dispMeta.shortTitle : 'Display ' + card.display} (${card.cardNum})`;

    renderModalDetails(card);

    const missing = isCardMissing(card);
    const valBounds = getCardValBounds(card);
    modalInitialValLow = valBounds.low;
    modalInitialValHigh = valBounds.high;
    pendingValReset = false;
    document.getElementById('status-serial-input').value = getCardSerial(card);
    const lowEl = document.getElementById('status-val-low-input');
    const highEl = document.getElementById('status-val-high-input');
    if (lowEl) lowEl.value = valBounds.low;
    if (highEl) highEl.value = valBounds.high;
    const statusMsg = document.getElementById('modal-status-msg');
    statusMsg.textContent = '';
    statusMsg.className = 'upload-status';
    const markOwnedCb = document.getElementById('opt-mark-owned');
    if (markOwnedCb) markOwnedCb.checked = false;
    syncModalStatusUI(card, missing, false);

    document.getElementById('modal-filepath').textContent = getCardFullImagePath(card);
    const customActions = document.getElementById('custom-card-actions');
    if (customActions) customActions.hidden = !Boolean(card.isCustom);
    updateModalPermissionsUI();
    openModalDialog(modal, closeCardModal, document.getElementById('modal-close-btn'));
  }

  function closeCardModal() {
    cardModalSession++;
    clearTimeout(cardModalStageTimer);
    cardModalStageTimer = null;
    clearStagedCardPhoto(false);
    currentModalCard = null;
    pendingValReset = false;
    closeModalDialog(document.getElementById('card-modal'));
  }

  function applyPendingCardStatus(card) {
    const nowMissing = pendingModalMissingState;
    if (nowMissing) {
      state.statusOverrides[card.id] = {
        missing: true,
        serial: card.printRun ? `/${card.printRun}` : 'Unnumbered',
        valLow: 0,
        valHigh: 0,
        updatedAt: Date.now()
      };
    } else {
      const serialInput = (document.getElementById('status-serial-input').value || '').trim();
      const finalSerial = serialInput || (card.printRun ? `/${card.printRun}` : 'Unnumbered');
      const existingOv = getCardOverride(card);
      const hadManualLock = isOverrideManualValue(existingOv);
      let valLow = 0;
      let valHigh = 0;
      let valManual = false;
      let valUpdatedAt = existingOv && existingOv.valUpdatedAt;

      if (pendingValReset) {
        valLow = 0;
        valHigh = 0;
        valManual = false;
        valUpdatedAt = undefined;
      } else if (currentModalShowValue) {
        const lowEl = document.getElementById('status-val-low-input');
        const highEl = document.getElementById('status-val-high-input');
        const inLow = Math.max(0, parseInt((lowEl && lowEl.value) || '0', 10) || 0);
        const inHighRaw = Math.max(0, parseInt((highEl && highEl.value) || '0', 10) || 0);
        const inHigh = Math.max(inLow, inHighRaw);
        const valChanged = inLow !== modalInitialValLow || inHigh !== modalInitialValHigh;
        if (valChanged) {
          valLow = inLow;
          valHigh = inHigh;
          valManual = true;
          valUpdatedAt = Date.now();
        } else if (hadManualLock) {
          valLow = existingOv.valLow || 0;
          valHigh = existingOv.valHigh || 0;
          valManual = true;
        }
      } else if (hadManualLock) {
        valLow = existingOv.valLow || 0;
        valHigh = existingOv.valHigh || 0;
        valManual = true;
      }

      const hadPhotoAlready = Boolean(state.sessionPhotos[card.id] || state.realPhotoLoaded[card.id] === true || (state.stagedCardPhoto && currentModalCard && currentModalCard.id === card.id));
      state.statusOverrides[card.id] = {
        missing: false,
        serial: finalSerial,
        valLow,
        valHigh,
        ...(existingOv && existingOv.photoExt ? { photoExt: existingOv.photoExt } : {}),
        ...(valManual ? { valManual: true, valUpdatedAt: valUpdatedAt || Date.now() } : {}),
        ...(hadPhotoAlready ? {} : { needsPhoto: true }),
        updatedAt: Date.now()
      };
    }
    pendingValReset = false;
    const nextBounds = getCardValBounds(card);
    modalInitialValLow = nextBounds.low;
    modalInitialValHigh = nextBounds.high;
    saveLocalStatusOverrides(state.statusOverrides);
    renderModalDetails(card);
    attachSmartImage(document.getElementById('modal-img'), card, null);
    renderActiveTab();
    updateDriftIndicatorUI();
  }


  // ==========================================================================
  // ADD CARD STUDIO MODAL (SET -> SUB-SECTION -> SERIAL -> PHOTO)
  // ==========================================================================
  function slugifyStr(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/['’"]/g, '')
      .replace(/&/g, 'and')
      .replace(/\//g, '-')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'card';
  }

  function parseNumberedInput(rawText) {
    const cleaned = String(rawText || '').trim();
    if (!cleaned || cleaned.toLowerCase() === 'unnumbered') {
      return { serial: 'Unnumbered', printRun: null };
    }
    const m = cleaned.match(/^(\d*)\s*\/\s*(\d+)$/);
    if (m) {
      const pr = parseInt(m[2], 10);
      const numPart = m[1] ? m[1] : '';
      return { serial: numPart ? `${numPart}/${pr}` : `/${pr}`, printRun: isNaN(pr) ? null : pr };
    }
    return { serial: cleaned, printRun: null };
  }

  function normalizeCardNumInput(rawText) {
    const cleaned = String(rawText || '').trim();
    if (!cleaned) return '';
    return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
  }

  function getDisplaysForSet(setName) {
    if (setName === '2026 Topps Neon Marvel') {
      return DISPLAYS.filter(d => d.id === 5 || d.id === 6 || d.isNeonInsert);
    }
    if (setName === '2026 Topps Chrome Marvel Sapphire') {
      return DISPLAYS.filter(d => d.id === 7 || d.id === 6 || d.isSapphireInsert);
    }
    // 2026 Topps Chrome Marvel
    return DISPLAYS.filter(d => d.id === 1 || d.id === 2 || d.id === 3 || d.isChromeInsert);
  }

  function getDefaultSetForDisplay(displayId) {
    const d = DISPLAYS.find(x => x.id === displayId);
    if (!d) return '2026 Topps Chrome Marvel';
    if (d.id === 5 || d.isNeonInsert) return '2026 Topps Neon Marvel';
    if (d.id === 7 || d.isSapphireInsert) return '2026 Topps Chrome Marvel Sapphire';
    if (d.id === 6) return '2026 Topps Neon Marvel';
    return '2026 Topps Chrome Marvel';
  }

  function populateAddSubsections(setName, preselectDisplayId = null) {
    const sel = document.getElementById('add-subsection');
    const valid = getDisplaysForSet(setName);
    const groups = [];

    const hopeDisps = valid.filter(d => d.owner === 'Hope');
    const kandyBase = valid.filter(d => d.owner === 'Kandy' && !d.isChromeInsert && !d.isNeonInsert && !d.isSapphireInsert);
    const kandyIns = valid.filter(d => d.isChromeInsert || d.isNeonInsert || d.isSapphireInsert);

    if (hopeDisps.length) groups.push({ label: "🌈 Hope's Sections", items: hopeDisps });
    if (kandyBase.length) groups.push({ label: "🏆 Kandy's Base Sections", items: kandyBase });
    if (kandyIns.length) groups.push({ label: `📚 Kandy's Insert & Auto Sub-Sections (${kandyIns.length})`, items: kandyIns });

    sel.innerHTML = groups.map(g => `
      <optgroup label="${g.label}">
        ${g.items.map(d => `<option value="${d.id}">${d.title}</option>`).join('')}
      </optgroup>
    `).join('');

    if (preselectDisplayId && valid.some(d => d.id === Number(preselectDisplayId))) {
      sel.value = String(preselectDisplayId);
    }
    populateAddChecklistAndSuggestions();
  }

  function getOfficialParallelsForForm(setName, displayId) {
    const disp = DISPLAYS.find(d => d.id === displayId);
    if (disp && (disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert)) {
      return (CHECKLIST_REF.insertParallels && CHECKLIST_REF.insertParallels[String(displayId)]) || [];
    }
    return (CHECKLIST_REF.baseParallels && CHECKLIST_REF.baseParallels[setName]) || [];
  }

  function findOfficialParallel(setName, displayId, rawParallel) {
    const target = String(rawParallel || '').trim().toLowerCase();
    if (!target) return null;
    const list = getOfficialParallelsForForm(setName, displayId);
    return list.find(p => p.name.toLowerCase() === target) || null;
  }

  // [DOC §7.5 & §4.4] Add Card Studio Live Validation Engine (VAULT_CHECKLIST_REF)
  function lookupOfficialCharacter(setName, displayId, rawCardNum) {
    const normNum = normalizeCardNumInput(rawCardNum);
    if (!normNum) return null;
    const bare = normNum.replace(/^#/, '').trim();
    const disp = DISPLAYS.find(d => d.id === displayId);

    // 1. Base 1-200 checklist lookup (Chrome, Sapphire, Neon)
    if (disp && !disp.isChromeInsert && !disp.isNeonInsert && !disp.isSapphireInsert && /^\d+$/.test(bare)) {
      const baseMap = CHECKLIST_REF.base && CHECKLIST_REF.base[setName];
      if (baseMap && baseMap[String(parseInt(bare, 10))]) {
        return { character: baseMap[String(parseInt(bare, 10))], source: `${setName} Base Checklist` };
      }
      if (baseMap) {
        return { outOfRange: true, maxBase: 200, source: `${setName} Base Checklist (1–200)` };
      }
    }

    // 2. Insert / Autograph sub-section checklist lookup
    const secMatches = BASE_CARDS.filter(c =>
      c.display === displayId &&
      String(c.cardNum || '').replace(/^#/, '').trim().toLowerCase() === bare.toLowerCase()
    );
    if (secMatches.length > 0) {
      return {
        character: secMatches[0].character,
        artist: secMatches[0].artist || null,
        source: `${disp ? disp.title : 'Sub-Section'} Checklist`
      };
    }
    return null;
  }

  function validateAddCardForm(autoFillBlankChar = false) {
    const setName = document.getElementById('add-set').value;
    const displayId = Number(document.getElementById('add-subsection').value);
    const disp = DISPLAYS.find(d => d.id === displayId);
    const rawNum = (document.getElementById('add-card-num').value || '').trim();
    const charEl = document.getElementById('add-character');
    let charVal = (charEl.value || '').trim();
    const rawNumbered = (document.getElementById('add-numbered').value || '').trim();
    const rawPar = (document.getElementById('add-parallel').value || '').trim();

    const errors = [];
    const warnings = [];
    const infos = [];

    // 1. Official Card # -> Character cross-check
    const charHintEl = document.getElementById('add-char-hint');
    const officialHit = lookupOfficialCharacter(setName, displayId, rawNum);
    if (officialHit && officialHit.outOfRange) {
      errors.push(`Card #${rawNum.replace(/^#/, '')} is outside the official 1–${officialHit.maxBase} range for ${setName}.`);
      if (charHintEl) { charHintEl.hidden = true; charHintEl.innerHTML = ''; }
    } else if (officialHit && officialHit.character) {
      if (autoFillBlankChar && !charVal) {
        charEl.value = officialHit.character;
        charVal = officialHit.character;
        if (officialHit.artist && !document.getElementById('add-artist').value.trim()) {
          document.getElementById('add-artist').value = officialHit.artist;
        }
      }
      const normTyped = charVal.toLowerCase().replace(/\s+/g, ' ');
      const normOfficial = officialHit.character.toLowerCase().replace(/\s+/g, ' ');
      if (charVal && normTyped !== normOfficial) {
        warnings.push(`Checklist mismatch: ${normalizeCardNumInput(rawNum)} is officially "${officialHit.character}" (${officialHit.source}), not "${charVal}".`);
        if (charHintEl) {
          charHintEl.hidden = false;
          charHintEl.className = 'field-validation-hint is-warn';
          charHintEl.innerHTML = `<span>⚠️ Official ${escHtml(normalizeCardNumInput(rawNum))}: <strong>${escHtml(officialHit.character)}</strong></span> <button type="button" class="btn-mini-fix" id="add-apply-official-char">Use Official</button>`;
          const fixBtn = document.getElementById('add-apply-official-char');
          if (fixBtn) {
            fixBtn.addEventListener('click', () => {
              charEl.value = officialHit.character;
              if (officialHit.artist && !document.getElementById('add-artist').value.trim()) {
                document.getElementById('add-artist').value = officialHit.artist;
              }
              updateAddCardPreview();
            });
          }
        }
      } else if (charVal) {
        infos.push(`Matches ${officialHit.source} (${normalizeCardNumInput(rawNum)} = ${officialHit.character}).`);
        if (charHintEl) {
          charHintEl.hidden = false;
          charHintEl.className = 'field-validation-hint is-ok';
          charHintEl.textContent = `✓ Verified in ${officialHit.source}`;
        }
      } else if (charHintEl) {
        charHintEl.hidden = false;
        charHintEl.className = 'field-validation-hint is-info';
        charHintEl.innerHTML = `<span>💡 Official ${escHtml(normalizeCardNumInput(rawNum))}: <strong>${escHtml(officialHit.character)}</strong></span> <button type="button" class="btn-mini-fix" id="add-apply-official-char">Fill</button>`;
        const fixBtn = document.getElementById('add-apply-official-char');
        if (fixBtn) {
          fixBtn.addEventListener('click', () => {
            charEl.value = officialHit.character;
            updateAddCardPreview();
          });
        }
      }
    } else if (charHintEl) {
      charHintEl.hidden = true;
      charHintEl.innerHTML = '';
    }

    // 2. Serial / Numbered format & bounds validation
    const { serial, printRun } = parseNumberedInput(rawNumbered);
    if (rawNumbered && rawNumbered.toLowerCase() !== 'unnumbered') {
      const m = rawNumbered.match(/^(\d*)\s*\/\s*(\d+)$/);
      if (!m) {
        errors.push(`Invalid numbered format "${rawNumbered}". Use e.g. 05/50, /25, or leave blank for Unnumbered.`);
      } else {
        const denom = parseInt(m[2], 10);
        const num = m[1] ? parseInt(m[1], 10) : null;
        if (denom < 1) {
          errors.push(`Print run denominator "/${denom}" must be at least 1.`);
        } else if (num !== null && (num < 1 || num > denom)) {
          errors.push(`Serial "${num}/${denom}" is out of range (must be between 1 and ${denom}).`);
        }
      }
    }

    // 3. Official Parallel / Finish validation & auto-resolved Format + Pull Odds
    const officialPar = findOfficialParallel(setName, displayId, rawPar);
    const resolvedMetaEl = document.getElementById('add-resolved-meta');
    if (officialPar) {
      if (officialPar.printRun !== null && printRun !== null && officialPar.printRun !== printRun) {
        errors.push(`"${officialPar.name}" is officially numbered /${officialPar.printRun}, not /${printRun}.`);
      } else if (officialPar.printRun !== null && printRun === null) {
        warnings.push(`"${officialPar.name}" is officially numbered /${officialPar.printRun} — enter the serial (e.g. 01/${officialPar.printRun}).`);
      } else if (officialPar.printRun === null && printRun !== null) {
        warnings.push(`"${officialPar.name}" is normally unnumbered, but you entered "${serial}".`);
      }
      if (resolvedMetaEl) {
        resolvedMetaEl.hidden = false;
        resolvedMetaEl.innerHTML = `<span>🎯 <strong>${escSvg(officialPar.name)}</strong></span><span>📦 ${escSvg(officialPar.format)}</span><span>🎲 ${escSvg(officialPar.odds)}</span>`;
      }
    } else {
      if (rawPar) {
        warnings.push(`"${rawPar}" is not in the standard official parallel list for ${disp ? disp.title : setName}. Pick from the dropdown for automatic odds & format.`);
      }
      if (resolvedMetaEl) {
        resolvedMetaEl.hidden = true;
        resolvedMetaEl.innerHTML = '';
      }
    }

    // 3b. Duplicate owned-card check in this sub-section
    const normNum = normalizeCardNumInput(rawNum).toUpperCase();
    const effectivePar = (officialPar ? officialPar.name : rawPar).trim().toLowerCase();
    if (normNum && (CARDS_BY_DISPLAY.get(displayId) || []).length > 0) {
      const dupes = (CARDS_BY_DISPLAY.get(displayId) || []).filter(c => {
        if (isCardMissing(c)) return false;
        if (String(c.cardNum || '').toUpperCase() !== normNum) return false;
        if (effectivePar && String(c.parallel || '').trim().toLowerCase() !== effectivePar) return false;
        if (serial !== 'Unnumbered') {
          return getCardSerial(c).toLowerCase() === serial.toLowerCase();
        }
        return true;
      });
      if (dupes.length > 0) {
        const d0 = dupes[0];
        warnings.push(`Possible duplicate: You already own ${d0.character} ${d0.cardNum} (${d0.parallel} · ${getCardSerial(d0)}) in this section.`);
      }
    }

    // 4. Render live validation summary banner
    const valBox = document.getElementById('add-validation-box');
    if (valBox) {
      if (errors.length > 0) {
        valBox.hidden = false;
        valBox.className = 'add-validation-box is-error';
        valBox.innerHTML = errors.map(e => `<div>❌ ${escSvg(e)}</div>`).join('');
      } else if (warnings.length > 0) {
        valBox.hidden = false;
        valBox.className = 'add-validation-box is-warn';
        valBox.innerHTML = warnings.map(w => `<div>⚠️ ${escSvg(w)}</div>`).join('');
      } else if (infos.length > 0 && officialPar) {
        valBox.hidden = false;
        valBox.className = 'add-validation-box is-ok';
        valBox.innerHTML = `<div>✅ Verified: ${escSvg(infos[0])} Official odds &amp; format locked in!</div>`;
      } else {
        valBox.hidden = true;
        valBox.innerHTML = '';
      }
    }

    return { errors, warnings, officialPar, officialHit };
  }

  function populateAddChecklistAndSuggestions() {
    const setName = document.getElementById('add-set').value;
    const displayId = Number(document.getElementById('add-subsection').value);

    // 1. Populate Quick-Fill Checklist dropdown for this sub-section (unique cardNum slots)
    const pickSel = document.getElementById('add-checklist-pick');
    const pickWrap = document.getElementById('add-checklist-wrap');
    const secCards = CARDS.filter(c => c.display === displayId);
    const seenNums = new Map();
    sortCards(secCards, 'cardnum').forEach(c => {
      const key = `${c.cardNum}|||${c.character}`;
      if (!seenNums.has(key)) seenNums.set(key, c);
    });

    const uniqueSlots = [...seenNums.values()];
    if (uniqueSlots.length > 0 && displayId !== 1 && displayId !== 2) {
      pickWrap.style.display = 'block';
      pickSel.innerHTML = '<option value="">— Type manually or pick an existing card # to clone —</option>' +
        uniqueSlots.map(c => {
          const tag = c.artist ? ` (${c.artist})` : '';
          return `<option value="${escHtml(c.id)}">${escHtml(c.cardNum)} — ${escHtml(c.character)}${escHtml(tag)}</option>`;
        }).join('');
    } else {
      pickWrap.style.display = 'none';
      pickSel.innerHTML = '<option value="">—</option>';
    }

    // 2. Smart auto-fill for dedicated character rainbows & horizontal sets
    const numEl = document.getElementById('add-card-num');
    const charEl = document.getElementById('add-character');
    const oriEl = document.getElementById('add-orientation');

    if (displayId === 1) {
      numEl.value = '#138';
      charEl.value = 'Moon Girl';
    } else if (displayId === 2) {
      numEl.value = '#110';
      charEl.value = 'Devil Dinosaur';
    }
    if (displayId === 206) {
      oriEl.value = 'landscape';
    } else if (oriEl.value === 'landscape' && displayId !== 206) {
      oriEl.value = 'portrait';
    }

    refreshAddChecklistDatalists(setName, displayId);
    updateAddCardPreview();
  }

  function refreshAddChecklistDatalists(setName, displayId) {
    // 3. Populate ONLY official parallel suggestions valid for the chosen set & sub-section
    const parList = document.getElementById('vault-parallels-list');
    const officialPars = getOfficialParallelsForForm(setName, displayId);
    parList.innerHTML = officialPars.map(p => {
      const lbl = p.printRun ? `/${p.printRun} · ${p.format}` : p.format;
      return `<option value="${escSvg(p.name)}" label="${escSvg(lbl)}"></option>`;
    }).join('');

    // 4. Populate character autocomplete datalist from official 1-200 checklists + inserts
    const charList = document.getElementById('vault-characters-list');
    if (!charList.hasChildNodes() || (checklistRefLoaded && !charListPopulatedWithChecklist)) {
      const charSet = new Set();
      Object.values(CHECKLIST_REF.base || {}).forEach(mp => {
        Object.values(mp || {}).forEach(ch => charSet.add(ch));
      });
      BASE_CARDS.forEach(c => { if (c.character) charSet.add(c.character); });
      charList.innerHTML = [...charSet].sort().map(ch => `<option value="${escSvg(ch)}"></option>`).join('');
      if (checklistRefLoaded) charListPopulatedWithChecklist = true;
    }
  }

  function buildCardObjectFromAddForm() {
    const setName = document.getElementById('add-set').value;
    const displayId = Number(document.getElementById('add-subsection').value);
    const disp = DISPLAYS.find(d => d.id === displayId) || DISPLAYS[0];
    const cardNum = normalizeCardNumInput(document.getElementById('add-card-num').value) || '#1';
    const character = (document.getElementById('add-character').value || '').trim() || 'New Card';
    const { serial, printRun } = parseNumberedInput(document.getElementById('add-numbered').value);
    const rawPar = (document.getElementById('add-parallel').value || '').trim();
    const isInsert = Boolean(disp.isChromeInsert || disp.isNeonInsert || disp.isSapphireInsert);
    const officialPar = findOfficialParallel(setName, displayId, rawPar);
    const parallel = officialPar
      ? officialPar.name
      : (rawPar || (isInsert ? disp.title : (printRun ? `Numbered Parallel /${printRun}` : 'Base Card')));
    const finalPrintRun = printRun !== null ? printRun : (officialPar ? officialPar.printRun : null);
    const grade = document.getElementById('add-grade').value || null;
    const orientation = document.getElementById('add-orientation').value || 'portrait';
    const artist = (document.getElementById('add-artist').value || '').trim() || null;
    const valLow = Math.max(0, parseInt(document.getElementById('add-val-low').value || '0', 10) || 0);
    const rawHigh = parseInt(document.getElementById('add-val-high').value || '0', 10) || 0;
    const valHigh = Math.max(valLow, rawHigh);

    const tags = [];
    if (setName.includes('Neon')) tags.push('Neon');
    if (setName.includes('Sapphire')) tags.push('Sapphire');
    if (isInsert) tags.push('Insert');
    if (/^Neon (Green|Purple|Gold|Orange|Black|Red) Refractor$|^Chrome Neon Etch$/i.test(parallel)) {
      tags.push('Chrome Neon Etch');
    }
    const parsedGrade = parseGrade(grade);
    if (parsedGrade) tags.push(parsedGrade.label);
    if (finalPrintRun && finalPrintRun <= 10) tags.push('Ultra Rare', `/${finalPrintRun} Hit`);
    else if (finalPrintRun && finalPrintRun <= 25) tags.push('Low Numbered');
    else if (finalPrintRun === 50) tags.push('Gold /50');
    if (serial.startsWith('1/') || serial.startsWith('01/') || serial.startsWith('001/')) tags.push('Alpha #1');
    if (finalPrintRun && serial === `${finalPrintRun}/${finalPrintRun}`) tags.push('Bookend');
    if ((disp.title || '').toLowerCase().includes('autograph') || parallel.toLowerCase().includes('auto')) tags.push('Autograph');
    if (['1-UP', 'Neon Heroines', 'Neon Villains', 'Neon Tarots', 'Marvel Murals', 'Topps Originals', 'Varied Visage AoA', 'Astonishing', 'Marvel Reflections'].includes(disp.title)) {
      tags.push('Case Hit');
    }
    if (orientation === 'landscape') tags.push('Horizontal');

    const folder = disp.folder || 'display-3-chrome-hits';
    const uniqueSuffix = Date.now().toString(36).slice(-5);
    const numSlug = slugifyStr(cardNum);
    const charSlug = slugifyStr(character);
    const parSlug = slugifyStr(parallel).slice(0, 28);
    const serSlug = slugifyStr(serial);
    const baseFilename = `custom_d${displayId}_${numSlug}_${charSlug}_${parSlug}_${serSlug}_${uniqueSuffix}`;

    const isNeonChrome = setName.includes('Neon') && (/^Neon (Green|Purple|Gold|Orange|Black|Red) Refractor$|^Chrome Neon Etch$/i.test(parallel));
    const subset = isInsert
      ? disp.title
      : (isNeonChrome ? 'Base Chrome Neon Etch'
        : (setName.includes('Neon') ? 'Neon Parallel'
          : (setName.includes('Sapphire') ? 'Sapphire Parallel' : 'Base Parallel')));

    const resolvedFormat = officialPar ? officialPar.format : 'All Formats';
    const resolvedOdds = officialPar
      ? officialPar.odds
      : (finalPrintRun ? `Numbered /${finalPrintRun}` : (isInsert ? 'Insert' : 'Base / Parallel'));

    return {
      id: `custom-${displayId}-${uniqueSuffix}-${Math.random().toString(36).slice(2, 6)}`,
      display: displayId,
      row: 98,
      col: 1,
      slot: cardNum.replace(/^#/, ''),
      owner: disp.owner,
      set: setName,
      cardNum,
      character,
      artist,
      subset,
      parallel,
      serial,
      printRun: finalPrintRun,
      format: resolvedFormat,
      odds: resolvedOdds,
      valLow,
      valHigh,
      grade,
      tags: [...new Set(tags)],
      theme: setName.includes('Neon') ? 'neon-cyan' : 'purple',
      pattern: isInsert ? 'insert' : 'smooth',
      orientation,
      folder,
      baseFilename,
      recommendedPath: `assets/cards/${folder}/${baseFilename}.jpg`,
      placeholderSvg: null,
      hasPhoto: Boolean(state.stagedAddPhoto),
      missing: false,
      isCustom: true,
      updatedAt: Date.now()
    };
  }

  function updateAddCardPreview(autoFillBlankChar = false) {
    validateAddCardForm(autoFillBlankChar);
    const draft = buildCardObjectFromAddForm();
    const previewTile = document.getElementById('add-drop-zone');
    const preview3d = document.getElementById('add-preview-3d');
    const imgEl = document.getElementById('add-preview-img');
    const gradeBadge = document.getElementById('add-preview-grade-badge');

    previewTile.classList.toggle('is-landscape', draft.orientation === 'landscape');
    const gradeInfo = parseGrade(draft.grade);
    const isSlab = Boolean(gradeInfo);
    const slabTier = isSlab ? gradeInfo.tierClass : '';
    preview3d.className = 'card-3d' + (isSlab ? ` is-slab ${slabTier}` : '');

    if (isSlab) {
      gradeBadge.style.display = 'inline-flex';
      gradeBadge.className = `ace-floating-badge ${slabTier}`;
      gradeBadge.innerHTML = `<span>${escHtml(gradeInfo.brand)}</span><span class="grade-num">${escHtml(gradeInfo.score)}</span>`;
    } else {
      gradeBadge.style.display = 'none';
    }

    document.getElementById('add-prev-char').textContent = draft.character;
    document.getElementById('add-prev-par').textContent = draft.artist
      ? `${draft.parallel} · ${draft.artist}`
      : draft.parallel;
    document.getElementById('add-prev-num').textContent = draft.cardNum;

    const serEl = document.getElementById('add-prev-serial');
    const isNum = draft.serial !== 'Unnumbered';
    serEl.textContent = draft.serial;
    serEl.className = 'serial-chip' + (isNum ? '' : ' serial-unnumbered');

    if (state.stagedAddPhoto && state.stagedAddPhoto.previewUrl) {
      previewTile.classList.add('has-real-photo');
      imgEl.src = state.stagedAddPhoto.previewUrl;
    } else {
      previewTile.classList.remove('has-real-photo');
      imgEl.src = generateCustomCardSvgUri(draft);
    }
  }

  function clearStagedAddPhoto() {
    if (state.stagedAddPhoto && state.stagedAddPhoto.previewUrl) {
      URL.revokeObjectURL(state.stagedAddPhoto.previewUrl);
    }
    state.stagedAddPhoto = null;
    document.getElementById('add-clear-photo-btn').style.display = 'none';
    document.getElementById('add-photo-meta').innerHTML =
      'Drop an image above, pick from phone/Google Photos, or press <strong>Ctrl+V</strong>. Optional — you can add or swap the photo later too.';
    updateAddCardPreview();
  }

  async function stageAddCardPhotoBlob(blob) {
    if (!blob) return;
    const session = addModalSession;
    const metaEl = document.getElementById('add-photo-meta');
    metaEl.textContent = 'Optimising photo preview...';
    try {
      const processed = await processImageBlob(blob, true);
      if (addModalSession !== session) return;
      if (state.stagedAddPhoto && state.stagedAddPhoto.previewUrl) {
        URL.revokeObjectURL(state.stagedAddPhoto.previewUrl);
      }
      const previewUrl = URL.createObjectURL(processed.blob);
      state.stagedAddPhoto = {
        previewUrl,
        outBlob: processed.blob,
        outBase64: processed.base64
      };
      document.getElementById('add-clear-photo-btn').style.display = 'inline-flex';
      metaEl.textContent = `✅ Photo ready · ${processed.width}×${processed.height}px (${fmtKB(processed.blob.size)})`;
      updateAddCardPreview();
    } catch (err) {
      if (addModalSession === session) {
        metaEl.textContent = `❌ Could not process image: ${err.message}`;
      }
    }
  }

  function openAddCardModal(preselectDisplayId = null) {
    if (!hasGitHubEditPermissions()) {
      openGHModal('Connect GitHub Sync with write permissions to add cards to the vault.');
      return;
    }

    addModalSession++;
    clearTimeout(addModalCloseTimer);
    addModalCloseTimer = null;

    // Reset form cleanly
    document.getElementById('add-card-form').reset();
    clearStagedAddPhoto();
    const st = document.getElementById('add-card-status');
    st.textContent = '';
    st.className = 'upload-status';

    let targetDisplayId = preselectDisplayId;
    if (!targetDisplayId) {
      if (state.activeTab === 'chrome') targetDisplayId = 3;
      else if (state.activeTab === 'neon') targetDisplayId = 5;
      else if (state.activeTab === 'sapphire') targetDisplayId = 7;
      else targetDisplayId = 1;
    }

    const defaultSet = getDefaultSetForDisplay(Number(targetDisplayId));
    document.getElementById('add-set').value = defaultSet;
    populateAddSubsections(defaultSet, targetDisplayId);

    const addModal = document.getElementById('add-card-modal');
    openModalDialog(addModal, closeAddCardModal, document.getElementById('add-card-num'));

    if (!checklistRefLoaded) {
      const openSession = addModalSession;
      ensureChecklistRefLoaded().then(() => {
        if (addModalSession === openSession && addModal.classList.contains('open')) {
          const curSet = document.getElementById('add-set').value;
          const curDisp = Number(document.getElementById('add-subsection').value);
          refreshAddChecklistDatalists(curSet, curDisp);
          validateAddCardForm(false);
        }
      });
    }
  }

  function closeAddCardModal() {
    addModalSession++;
    clearTimeout(addModalCloseTimer);
    addModalCloseTimer = null;
    clearStagedAddPhoto();
    closeModalDialog(document.getElementById('add-card-modal'));
  }

  // [DOC §7.5 & §4.6] Commit Added Custom Card (Appends to custom-cards.json without touching data.js)
  async function commitNewCard(saveToGitHub = false, keepOpen = false) {
    if (!checklistRefLoaded) await ensureChecklistRefLoaded();
    const numVal = (document.getElementById('add-card-num').value || '').trim();
    const charVal = (document.getElementById('add-character').value || '').trim();
    const st = document.getElementById('add-card-status');

    if (!numVal || !charVal) {
      st.textContent = 'Please enter both a Card Serial # (e.g. #FF-46) and Character Name.';
      st.className = 'upload-status err';
      return;
    }

    const valCheck = validateAddCardForm(false);
    if (valCheck.errors.length > 0) {
      st.textContent = `Please fix validation error before saving: ${valCheck.errors[0]}`;
      st.className = 'upload-status err';
      return;
    }

    if (saveToGitHub && !hasGitHubEditPermissions()) {
      openGHModal('Connect your GitHub token to save new cards directly to GitHub!');
      return;
    }

    const newCard = buildCardObjectFromAddForm();
    const session = addModalSession;
    const stagedPhoto = state.stagedAddPhoto;
    const ghBtn = document.getElementById('add-save-gh-btn');
    const anotherBtn = document.getElementById('add-save-another-btn');
    const locBtn = document.getElementById('add-save-local-btn');

    ghBtn.disabled = true;
    if (anotherBtn) anotherBtn.disabled = true;
    locBtn.disabled = true;

    try {
      // 1. If a photo was staged, upload to GitHub first (if requested) before persisting locally
      if (stagedPhoto) {
        if (saveToGitHub) {
          st.textContent = `⏳ Uploading photo (${newCard.recommendedPath}) to GitHub...`;
          st.className = 'upload-status';
          await uploadToGitHub(
            newCard.recommendedPath,
            stagedPhoto.outBase64,
            `Add card photo: ${newCard.character} (${newCard.cardNum} ${newCard.serial})`
          );
          markRecentUpload(newCard.recommendedPath);
          state.recentUploads = loadRecentUploads();
          await uploadCardThumbToGitHub(
            newCard,
            stagedPhoto.outBlob,
            `Add card thumbnail: ${newCard.character} (${newCard.cardNum} ${newCard.serial})`
          );
        }
        setSessionPhoto(newCard.id, stagedPhoto.outBlob);
        state.realPhotoLoaded[newCard.id] = true;
        clearFailedImageCacheForCard(newCard);
        // Tag GitHub-synced blobs with syncedAt so they auto-evict from IndexedDB once live on Cloudflare
        await saveLocalPhotoBlob(newCard.id, stagedPhoto.outBlob, saveToGitHub ? Date.now() : null);
        await refreshPendingLocalPhotosCount();
      }

      // 2. Append card to customStore WITHOUT touching any existing cards or empty slots!
      state.customStore.cards.push(newCard);
      state.customStore.deletedIds = (state.customStore.deletedIds || []).filter(id => id !== newCard.id);
      saveLocalCustomStore(state.customStore);
      syncCardsArray();

      // 3. Commit js/custom-cards.json to GitHub if requested
      if (saveToGitHub) {
        st.textContent = '⏳ Saving js/custom-cards.json to GitHub...';
        st.className = 'upload-status';
        await saveCustomCardsToGitHub(
          `Add card to vault: ${newCard.character} (${newCard.cardNum} ${newCard.serial})`
        );
      }

      // Expand the target accordion automatically if it's an insert section so Kandy sees his new card immediately!
      if (ALL_INSERT_IDS.has(newCard.display)) {
        state.expandedInserts[newCard.display] = true;
      }

      renderActiveTab();
      updatePhotoCounter();
      burstConfetti();

      const msg = saveToGitHub
        ? `✅ Added ${newCard.character} (${newCard.cardNum} · ${newCard.serial}) & saved to GitHub!`
        : `💾 Added ${newCard.character} (${newCard.cardNum} · ${newCard.serial}) locally!`;
      if (addModalSession === session) {
        if (keepOpen) {
          const keepDetails = Boolean(document.getElementById('add-keep-details')?.checked);
          document.getElementById('add-card-num').value = '';
          document.getElementById('add-character').value = '';
          document.getElementById('add-numbered').value = '';
          document.getElementById('add-val-low').value = '';
          document.getElementById('add-val-high').value = '';
          const pickSel = document.getElementById('add-checklist-pick');
          if (pickSel) pickSel.value = '';
          if (!keepDetails) {
            document.getElementById('add-parallel').value = '';
            document.getElementById('add-grade').value = '';
            document.getElementById('add-artist').value = '';
          }
          clearStagedAddPhoto();
          st.textContent = `${msg} Ready for your next card!`;
          st.className = 'upload-status ok';
          document.getElementById('add-card-num').focus();
        } else {
          st.textContent = msg;
          st.className = 'upload-status ok';
          clearTimeout(addModalCloseTimer);
          addModalCloseTimer = setTimeout(() => {
            if (addModalSession === session) closeAddCardModal();
          }, 1050);
        }
      }
      showToast(msg);
    } catch (err) {
      if (addModalSession === session) {
        st.textContent = `❌ Could not save card: ${err.message}`;
        st.className = 'upload-status err';
      }
    } finally {
      ghBtn.disabled = false;
      if (anotherBtn) anotherBtn.disabled = false;
      locBtn.disabled = false;
    }
  }

  async function deleteCustomCard(card) {
    if (!card || !card.isCustom) return;
    if (!confirm(`Remove added card "${card.character} (${card.cardNum} · ${getCardSerial(card)})" from the vault?`)) return;

    const fullImagePath = getCardFullImagePath(card);
    state.customStore.cards = (state.customStore.cards || []).filter(c => c.id !== card.id);
    if (!state.customStore.deletedIds) state.customStore.deletedIds = [];
    if (!state.customStore.deletedIds.includes(card.id)) state.customStore.deletedIds.push(card.id);
    saveLocalCustomStore(state.customStore);
    clearSessionPhoto(card.id);
    delete state.realPhotoLoaded[card.id];
    if (state.statusOverrides[card.id]) {
      delete state.statusOverrides[card.id];
      saveLocalStatusOverrides(state.statusOverrides);
    }
    await deleteLocalPhotoBlob(card.id);
    await refreshPendingLocalPhotosCount();

    syncCardsArray();
    renderActiveTab();
    updatePhotoCounter();

    if (hasGitHubEditPermissions()) {
      try {
        await saveCustomCardsToGitHub(`Remove custom card: ${card.character} (${card.cardNum})`);
        if (fullImagePath) {
          await deleteFromGitHubIfExists(
            fullImagePath,
            `Remove deleted card photo: ${card.character} (${card.cardNum})`
          ).catch(() => {});
          await deleteFromGitHubIfExists(
            getThumbRepoPath(card),
            `Remove deleted card thumbnail: ${card.character} (${card.cardNum})`
          ).catch(() => {});
        }
        showToast(`☁️ Removed ${card.character} & synced to GitHub.`);
      } catch (err) {
        showToast(`Removed locally (GitHub sync error: ${err.message})`);
      }
    } else {
      showToast(`Removed ${card.character} locally.`);
    }
    closeCardModal();
  }

  // ==========================================================================
  // GITHUB SYNC SETTINGS MODAL
  // ==========================================================================
  function openGHModal(hintMsg = '') {
    document.getElementById('gh-owner').value = state.gh.owner || 'devkss';
    document.getElementById('gh-repo').value = state.gh.repo || 'kandy-and-hope-marvel-vault';
    document.getElementById('gh-branch').value = state.gh.branch || 'main';
    document.getElementById('gh-token').value = state.gh.token || '';
    const st = document.getElementById('gh-test-status');
    st.textContent = hintMsg;
    st.className = 'upload-status';
    openModalDialog(document.getElementById('gh-modal'), closeGHModal, document.getElementById('gh-token'));
  }

  function closeGHModal() {
    closeModalDialog(document.getElementById('gh-modal'));
  }

  function openAboutModal() {
    const verEl = document.getElementById('about-version-num');
    if (verEl) verEl.textContent = APP_VERSION;
    openModalDialog(document.getElementById('about-modal'), closeAboutModal, document.getElementById('about-close-btn'));
    syncAnimationsState();
  }

  function closeAboutModal() {
    closeModalDialog(document.getElementById('about-modal'));
    syncAnimationsState();
  }

  function syncAnimationsState() {
    const paused = Boolean(state.animationsPaused);
    document.body.classList.toggle('anims-paused', paused);
    const btn = document.getElementById('anim-toggle-btn');
    if (btn) {
      btn.textContent = paused ? '▶️ Animations: Paused' : '🎬 Animations: On';
      btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    }
    document.querySelectorAll('img.vault-anim-gif').forEach(img => {
      const panel = img.closest('.tab-panel');
      const modal = img.closest('.modal-backdrop');
      const isVisible = (!panel || panel.classList.contains('active')) && (!modal || modal.classList.contains('open'));
      const target = (!paused && isVisible) ? img.dataset.gif : img.dataset.poster;
      if (target && img.getAttribute('src') !== target) {
        img.setAttribute('src', target);
      }
    });
    document.querySelectorAll('video.vault-anim-video').forEach(vid => {
      const panel = vid.closest('.tab-panel');
      const modal = vid.closest('.modal-backdrop');
      const isVisible = (!panel || panel.classList.contains('active')) && (!modal || modal.classList.contains('open'));
      if (isVisible && !vid.getAttribute('poster') && vid.dataset.poster) {
        vid.setAttribute('poster', vid.dataset.poster);
      }
      if (!paused && isVisible) {
        const targetSrc = vid.dataset.src;
        if (targetSrc && vid.getAttribute('src') !== targetSrc) {
          vid.setAttribute('src', targetSrc);
          vid.load();
        }
        vid.muted = true;
        const playPromise = vid.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {});
        }
      } else if (!vid.paused) {
        vid.pause();
      }
    });
  }

  function openGifLightbox(mediaSrc, title, caption) {
    if (!mediaSrc) return;
    const modal = document.getElementById('gif-lightbox-modal');
    const img = document.getElementById('gif-lightbox-img');
    const vid = document.getElementById('gif-lightbox-video');
    document.getElementById('gif-lightbox-title').textContent = title || 'Vault Animation';
    document.getElementById('gif-lightbox-caption').textContent = caption || '';
    const isVideo = /\.mp4($|\?)/i.test(mediaSrc);
    if (isVideo && vid) {
      if (img) {
        img.hidden = true;
        img.removeAttribute('src');
      }
      vid.hidden = false;
      vid.setAttribute('aria-label', title || 'Vault animation');
      vid.src = mediaSrc;
      vid.load();
      const playPromise = vid.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    } else {
      if (vid) {
        vid.pause();
        vid.hidden = true;
        vid.removeAttribute('src');
        vid.load();
      }
      if (img) {
        img.hidden = false;
        img.src = mediaSrc;
        img.alt = title || 'Vault animation';
      }
    }
    openModalDialog(modal, closeGifLightbox, document.getElementById('gif-lightbox-close-btn'));
  }

  function closeGifLightbox() {
    const modal = document.getElementById('gif-lightbox-modal');
    closeModalDialog(modal);
    const vid = document.getElementById('gif-lightbox-video');
    if (vid) {
      vid.pause();
      vid.hidden = true;
      vid.removeAttribute('src');
      vid.load();
    }
    const img = document.getElementById('gif-lightbox-img');
    if (img) {
      img.hidden = true;
      img.removeAttribute('src');
    }
  }

  // ==========================================================================
  // V1.15 VAULT SPREADSHEET EXPORT & AUTOMATED DATA AUDIT ENGINE
  // ==========================================================================
  // [DOC §7.5 & §2.2] Automated Vault Data Audit & Date-Safe CSV/TSV Spreadsheet Export
  function auditCardRecord(card) {
    const flags = [];
    const disp = DISPLAYS.find(d => d.id === card.display);
    const bareNum = String(card.cardNum || '').replace(/^#/, '').trim();
    const serial = getCardSerial(card);
    const pr = card.printRun;

    // 1. Base Card # vs Official 1-200 Checklist
    if (disp && !disp.isChromeInsert && !disp.isNeonInsert && !disp.isSapphireInsert && /^\d+$/.test(bareNum)) {
      const baseMap = CHECKLIST_REF.base && CHECKLIST_REF.base[card.set];
      if (baseMap) {
        const official = baseMap[String(parseInt(bareNum, 10))];
        if (!official) {
          flags.push(`Card #${bareNum} not in ${card.set} 1-200 checklist`);
        } else if (official.toLowerCase() !== String(card.character || '').trim().toLowerCase()) {
          flags.push(`Card #${bareNum} is officially "${official}"`);
        }
      }
    }

    // 2. Serial vs PrintRun consistency
    const sm = String(serial).match(/^(\d*)\s*\/\s*(\d+)$/);
    if (sm) {
      const denom = parseInt(sm[2], 10);
      const num = sm[1] ? parseInt(sm[1], 10) : null;
      if (pr !== denom) flags.push(`Serial /${denom} != printRun /${pr}`);
      if (num !== null && (num < 1 || num > denom)) flags.push(`Serial ${num}/${denom} out of range`);
    } else if (serial !== 'Unnumbered') {
      flags.push(`Unusual serial "${serial}"`);
    } else if (pr !== null && pr !== undefined) {
      flags.push(`Unnumbered but printRun=/${pr}`);
    }

    // 3. Official Parallel Name check (Base sections)
    if (disp && !disp.isChromeInsert && !disp.isNeonInsert && !disp.isSapphireInsert && card.display !== 6) {
      const validPars = (CHECKLIST_REF.baseParallels && CHECKLIST_REF.baseParallels[card.set]) || [];
      if (validPars.length > 0 && !validPars.some(p => p.name.toLowerCase() === String(card.parallel || '').toLowerCase())) {
        flags.push(`Non-standard parallel "${card.parallel}"`);
      }
    }

    return flags.length === 0 ? 'OK' : `Review: ${flags.join('; ')}`;
  }

  function getExportFilteredCards(scope) {
    let list = CARDS;
    if (scope === 'owned') list = CARDS.filter(c => !isCardMissing(c));
    else if (scope === 'missing') list = CARDS.filter(c => isCardMissing(c));
    else if (scope === 'custom') list = CARDS.filter(c => Boolean(c.isCustom));
    return [...list].sort((a, b) => {
      if (a.owner !== b.owner) return a.owner.localeCompare(b.owner);
      if (a.display !== b.display) return a.display - b.display;
      return compareChecklistPosition(a, b);
    });
  }

  function buildExportTableData() {
    const scope = (document.getElementById('export-scope') && document.getElementById('export-scope').value) || 'owned';
    const includeAudit = Boolean(document.getElementById('export-opt-audit') && document.getElementById('export-opt-audit').checked);
    const safeSerial = Boolean(document.getElementById('export-opt-safe-serial') && document.getElementById('export-opt-safe-serial').checked);

    const list = getExportFilteredCards(scope);
    const headers = [
      'Owner', 'Set', 'Section', 'Status', 'Source', 'Card #', 'Character', 'Artist',
      'Subset', 'Parallel / Finish', 'Serial', 'Print Run', 'Grade', 'Format', 'Pull Odds',
      'Val Low (£)', 'Val Mid (£)', 'Val High (£)', 'Real Photo Loaded', 'Photo Path'
    ];
    if (includeAudit) headers.push('Data Audit Check');

    let reviewCount = 0;
    const rows = list.map(c => {
      const disp = DISPLAYS.find(d => d.id === c.display);
      const missing = isCardMissing(c);
      const serial = getCardSerial(c);
      const { low, high } = getCardValBounds(c);
      const mid = Math.round((low + high) / 2);
      const auditText = auditCardRecord(c);
      if (auditText !== 'OK') reviewCount++;

      const serialCell = (safeSerial && /^\d+\s*\/\s*\d+$/.test(serial))
        ? `="${serial}"`
        : serial;

      const row = [
        c.owner || '',
        c.set || '',
        disp ? disp.title : `Display ${c.display}`,
        missing ? 'Missing' : 'Owned',
        c.isCustom ? 'Added Custom' : 'Base Vault',
        c.cardNum || '',
        c.character || '',
        c.artist || '',
        c.subset || '',
        c.parallel || '',
        serialCell,
        c.printRun != null ? c.printRun : '',
        missing ? '' : (c.grade || 'Raw'),
        c.format || '',
        c.odds || '',
        low,
        mid,
        high,
        state.realPhotoLoaded[c.id] ? 'Yes' : 'No',
        getCardFullImagePath(c) || ''
      ];
      if (includeAudit) row.push(auditText);
      return row;
    });

    return { headers, rows, total: list.length, reviewCount, scope };
  }

  function updateExportPreview() {
    const { total, reviewCount, scope } = buildExportTableData();
    const pill = document.getElementById('export-summary-pill');
    const preview = document.getElementById('export-audit-preview');
    const scopeLabel = scope === 'owned' ? 'owned cards' : (scope === 'missing' ? 'missing slots' : (scope === 'custom' ? 'added custom cards' : 'tracked cards'));
    if (pill) pill.textContent = `${total} ${scopeLabel}`;
    if (preview) {
      if (total === 0) {
        preview.className = 'export-audit-preview is-warn';
        preview.textContent = 'No cards match this export filter.';
      } else if (reviewCount === 0) {
        preview.className = 'export-audit-preview is-ok';
        preview.textContent = `✅ Automated Audit: All ${total} ${scopeLabel} passed official checklist, serial, and parallel verification (0 anomalies).`;
      } else {
        preview.className = 'export-audit-preview is-warn';
        preview.textContent = `⚠️ Automated Audit: ${reviewCount} of ${total} ${scopeLabel} flagged for review in the "Data Audit Check" column.`;
      }
    }
  }

  function openExportModal() {
    if (!hasGitHubEditPermissions()) {
      openGHModal('Connect GitHub Sync to export your vault spreadsheet.');
      return;
    }
    const st = document.getElementById('export-status-msg');
    if (st) { st.textContent = ''; st.className = 'upload-status'; }
    const exportModal = document.getElementById('export-modal');
    openModalDialog(exportModal, closeExportModal, document.getElementById('export-scope'));
    if (!checklistRefLoaded) {
      const preview = document.getElementById('export-audit-preview');
      if (preview) {
        preview.className = 'export-audit-preview';
        preview.textContent = '⏳ Loading official checklist reference for automated audit...';
      }
      ensureChecklistRefLoaded().then(() => {
        if (exportModal.classList.contains('open')) updateExportPreview();
      });
    } else {
      updateExportPreview();
    }
  }

  function closeExportModal() {
    closeModalDialog(document.getElementById('export-modal'));
  }

  function csvEscapeCell(val) {
    const str = String(val === null || val === undefined ? '' : val);
    if (/^[="]/.test(str) && str.startsWith('="')) return str;
    if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  }

  async function downloadVaultCsv() {
    if (!checklistRefLoaded) await ensureChecklistRefLoaded();
    const { headers, rows, total, scope } = buildExportTableData();
    const st = document.getElementById('export-status-msg');
    if (!total) {
      st.textContent = 'Nothing to export in this filter.';
      st.className = 'upload-status err';
      return;
    }
    const lines = [headers.map(csvEscapeCell).join(',')];
    rows.forEach(r => lines.push(r.map(csvEscapeCell).join(',')));
    // UTF-8 BOM so £ and em-dashes display perfectly in Excel & Google Sheets
    const csvBlob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const today = new Date().toISOString().slice(0, 10);
    const filename = `kandy-hope-marvel-vault-${scope}-${today}.csv`;

    try {
      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: 'CSV Spreadsheet (Google Sheets / Excel)', accept: { 'text/csv': ['.csv'] } }]
          });
          const writable = await handle.createWritable();
          await writable.write(csvBlob);
          await writable.close();
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          throw err;
        }
      } else {
        const url = URL.createObjectURL(csvBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      st.textContent = `✅ Saved ${total} cards to ${filename}! Upload or import into Google Sheets (File → Import → Upload).`;
      st.className = 'upload-status ok';
      showToast(`📊 Exported ${total} cards to ${filename}!`);
    } catch (err) {
      st.textContent = `❌ Export error: ${err.message}`;
      st.className = 'upload-status err';
    }
  }

  async function copyVaultTsvForSheets() {
    if (!checklistRefLoaded) await ensureChecklistRefLoaded();
    const { headers, rows, total } = buildExportTableData();
    const st = document.getElementById('export-status-msg');
    if (!total) {
      st.textContent = 'Nothing to copy in this filter.';
      st.className = 'upload-status err';
      return;
    }
    const cleanTsv = (v) => String(v === null || v === undefined ? '' : v).replace(/[\t\r\n]+/g, ' ');
    const tsv = [headers.map(cleanTsv).join('\t'), ...rows.map(r => r.map(cleanTsv).join('\t'))].join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      st.textContent = `✅ Copied ${total} cards! Click "Open New Google Sheet ↗" and press Ctrl+V in cell A1.`;
      st.className = 'upload-status ok';
      showToast(`📋 Copied ${total} rows for Google Sheets!`);
    } catch (_) {
      st.textContent = 'Could not access clipboard automatically — click "Save Spreadsheet Locally (.csv)" instead.';
      st.className = 'upload-status err';
    }
  }

  // Batch Folder Photo Loader
  function handleFolderUpload(files) {
    let matched = 0;
    const mapByStem = {};
    CARDS.forEach(c => { mapByStem[c.baseFilename.toLowerCase()] = c; });

    Array.from(files).forEach(file => {
      const ext = file.name.split('.').pop().toLowerCase();
      if (!['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return;
      const stem = file.name.replace(/\.[^.]+$/, '').toLowerCase();
      if (stem === 'kandy-and-hope') {
        const heroImg = document.getElementById('hero-photo');
        heroImg.onerror = null;
        heroImg.src = URL.createObjectURL(file);
        matched++;
        return;
      }
      const card = mapByStem[stem];
      if (card) {
        setSessionPhoto(card.id, file);
        state.realPhotoLoaded[card.id] = true;
        clearFailedImageCacheForCard(card);
        matched++;
      }
    });

    if (matched > 0) {
      renderActiveTab();
      updatePhotoCounter();
      showToast(`🎉 Loaded ${matched} real photo${matched === 1 ? '' : 's'} into the vault!`);
      burstConfetti();
    } else {
      showToast('No matching filenames found — open any card to check its exact filename.');
    }
  }

  function setActiveTab(tabName, updateHash = true) {
    const nextTab = VALID_TABS.has(tabName) ? tabName : 'hope';
    state.activeTab = nextTab;
    if (updateHash && window.location.hash !== `#${nextTab}`) {
      try { history.replaceState(null, '', `#${nextTab}`); } catch (_) {}
    }
    renderActiveTab();
  }

  // Render active tab
  // [DOC §7.3] Central Tab Router (unmounts inactive tab DOMs + renders only active tab for low memory & fast switching)
  function renderActiveTab() {
    renderHeroStats();
    updateGHButtonState();
    document.querySelectorAll('.tab-btn').forEach(b => {
      const isActive = b.dataset.tab === state.activeTab;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      b.tabIndex = isActive ? 0 : -1;
    });
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${state.activeTab}`));

    // Clear heavy inactive tab DOM containers so nodes never accumulate across tab switches
    const tabContainers = {
      hope: 'hope-displays-wrap',
      chrome: 'chrome-displays-wrap',
      neon: 'neon-displays-wrap',
      sapphire: 'sapphire-displays-wrap',
      explorer: 'explorer-grid',
      values: 'val-ranked-tbody'
    };
    Object.entries(tabContainers).forEach(([tabKey, elId]) => {
      if (tabKey !== state.activeTab) {
        const el = document.getElementById(elId);
        if (el && el.hasChildNodes()) el.innerHTML = '';
        if (el && el.parentNode) {
          el.parentNode.querySelectorAll(':scope > .load-more-bar').forEach(b => b.remove());
        }
      }
    });

    if (state.activeTab === 'hope') {
      const wrap = document.getElementById('hope-displays-wrap');
      wrap.innerHTML = '';
      renderCharacterBioSection(wrap, 'moon-girl');
      renderDisplaySection(wrap, 1);
      renderCharacterBioSection(wrap, 'devil-dinosaur');
      renderDisplaySection(wrap, 2);
      renderDisplaySection(wrap, 6);
    } else if (state.activeTab === 'chrome') {
      const wrap = document.getElementById('chrome-displays-wrap');
      renderKandyChromeVault(wrap);
    } else if (state.activeTab === 'neon') {
      const wrap = document.getElementById('neon-displays-wrap');
      renderKandyNeonVault(wrap);
    } else if (state.activeTab === 'sapphire') {
      const wrap = document.getElementById('sapphire-displays-wrap');
      renderKandySapphireVault(wrap);
    } else if (state.activeTab === 'explorer') {
      renderExplorer();
    } else if (state.activeTab === 'sets') {
      renderSetsTab();
    } else if (state.activeTab === 'values') {
      renderValuesTab();
    }
    syncAnimationsState();
  }

  // Confetti Celebration (respects Animations: Paused and prefers-reduced-motion; prevents overlapping rAF loops)
  let confettiRafId = 0;
  function burstConfetti() {
    const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (state.animationsPaused || reducedMotion) return;
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (confettiRafId) {
      cancelAnimationFrame(confettiRafId);
      confettiRafId = 0;
    }
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const colors = ['#ec4899', '#facc15', '#06b6d4', '#8b5cf6', '#22c55e', '#f97316'];
    const particles = Array.from({ length: 110 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * 140,
      vx: (Math.random() - 0.5) * 7,
      vy: 3 + Math.random() * 5.5,
      size: 6 + Math.random() * 7,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
      shape: Math.random() > 0.5 ? 'rect' : 'star'
    }));
    let frame = 0;
    function tick() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      particles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.08;
        p.rot += p.vrot;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === 'rect') ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
        else { ctx.beginPath(); ctx.arc(0, 0, p.size * 0.45, 0, Math.PI * 2); ctx.fill(); }
        ctx.restore();
      });
      frame++;
      if (frame < 130) confettiRafId = requestAnimationFrame(tick);
      else {
        confettiRafId = 0;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    tick();
  }


  // [DOC §5.3 & §6.1] Application Bootstrap & DOM Event Wiring
  document.addEventListener('DOMContentLoaded', () => {
    initHeroPhoto();
    updateGHButtonState();

    // Sync version labels & About modal controls
    const topVerPill = document.getElementById('app-version-pill');
    const modalVerNum = document.getElementById('about-version-num');
    if (topVerPill) topVerPill.textContent = APP_VERSION;
    if (modalVerNum) modalVerNum.textContent = APP_VERSION;

    document.getElementById('about-btn').addEventListener('click', openAboutModal);
    document.getElementById('add-card-btn').addEventListener('click', () => openAddCardModal(null));
    document.getElementById('export-sheet-btn').addEventListener('click', openExportModal);
    document.getElementById('export-close-btn').addEventListener('click', closeExportModal);
    document.getElementById('export-modal').addEventListener('click', (e) => { if (e.target.id === 'export-modal') closeExportModal(); });
    ['export-scope', 'export-opt-audit', 'export-opt-safe-serial'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', updateExportPreview);
    });
    document.getElementById('export-download-csv-btn').addEventListener('click', downloadVaultCsv);
    document.getElementById('export-copy-tsv-btn').addEventListener('click', copyVaultTsvForSheets);
    document.getElementById('add-card-close-btn').addEventListener('click', closeAddCardModal);
    document.getElementById('add-card-modal').addEventListener('click', (e) => {
      if (e.target.id === 'add-card-modal') closeAddCardModal();
    });

    document.getElementById('add-set').addEventListener('change', (e) => {
      populateAddSubsections(e.target.value, null);
    });
    document.getElementById('add-subsection').addEventListener('change', populateAddChecklistAndSuggestions);

    document.getElementById('add-checklist-pick').addEventListener('change', (e) => {
      const pickedId = e.target.value;
      if (!pickedId) return;
      const src = CARDS.find(c => c.id === pickedId);
      if (!src) return;
      document.getElementById('add-card-num').value = src.cardNum || '';
      document.getElementById('add-character').value = src.character || '';
      if (src.artist) document.getElementById('add-artist').value = src.artist;
      document.getElementById('add-orientation').value = src.orientation || 'portrait';
      updateAddCardPreview();
    });

    ['add-card-num', 'add-character', 'add-numbered', 'add-parallel', 'add-grade', 'add-orientation', 'add-artist'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => updateAddCardPreview(id === 'add-card-num'));
        el.addEventListener('change', () => updateAddCardPreview(id === 'add-card-num'));
      }
    });

    document.getElementById('add-choose-photo-btn').addEventListener('click', () => {
      document.getElementById('add-card-photo-input').click();
    });
    document.getElementById('add-card-photo-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) stageAddCardPhotoBlob(file);
      e.target.value = '';
    });
    document.getElementById('add-clear-photo-btn').addEventListener('click', clearStagedAddPhoto);

    document.getElementById('add-paste-photo-btn').addEventListener('click', async () => {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        showToast('Press Ctrl+V on your keyboard to paste the copied photo!');
        return;
      }
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find(t => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            await stageAddCardPhotoBlob(blob);
            return;
          }
        }
        showToast('No image found on clipboard — copy an image first, then click Paste!');
      } catch (_) {
        showToast('Tip: Press Ctrl+V on your keyboard to paste your copied image!');
      }
    });

    const addDropZone = document.getElementById('add-drop-zone');
    addDropZone.addEventListener('dragover', (e) => {
      if (!hasGitHubEditPermissions()) return;
      e.preventDefault();
      addDropZone.classList.add('drag-over');
    });
    addDropZone.addEventListener('dragleave', () => addDropZone.classList.remove('drag-over'));
    addDropZone.addEventListener('drop', (e) => {
      if (!hasGitHubEditPermissions()) return;
      e.preventDefault();
      addDropZone.classList.remove('drag-over');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && file.type.startsWith('image/')) stageAddCardPhotoBlob(file);
    });

    document.getElementById('add-save-gh-btn').addEventListener('click', () => commitNewCard(true, false));
    const addSaveAnotherBtn = document.getElementById('add-save-another-btn');
    if (addSaveAnotherBtn) {
      addSaveAnotherBtn.addEventListener('click', () => commitNewCard(true, true));
    }
    document.getElementById('add-save-local-btn').addEventListener('click', () => commitNewCard(false, false));
    document.getElementById('add-card-form').addEventListener('submit', (e) => {
      e.preventDefault();
      commitNewCard(hasGitHubEditPermissions(), true);
    });
    document.getElementById('modal-delete-custom-btn').addEventListener('click', () => deleteCustomCard(currentModalCard));
    if (topVerPill) topVerPill.addEventListener('click', openAboutModal);
    document.getElementById('about-close-btn').addEventListener('click', closeAboutModal);
    document.getElementById('about-modal').addEventListener('click', (e) => {
      if (e.target.id === 'about-modal') closeAboutModal();
    });

    // Tabs (with URL hash persistence & ARIA tablist Left/Right/Home/End keyboard navigation)
    const navTabsEl = document.querySelector('.nav-tabs');
    const tabButtons = Array.from(document.querySelectorAll('.tab-btn'));
    tabButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        setActiveTab(btn.dataset.tab, true);
        if (navTabsEl && navTabsEl.scrollWidth > navTabsEl.clientWidth) {
          btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
        }
      });
    });
    if (navTabsEl && tabButtons.length) {
      navTabsEl.addEventListener('keydown', (e) => {
        const currentIdx = tabButtons.indexOf(document.activeElement);
        if (currentIdx === -1) return;
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % tabButtons.length;
        else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + tabButtons.length) % tabButtons.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabButtons.length - 1;
        if (nextIdx !== -1) {
          e.preventDefault();
          const nextBtn = tabButtons[nextIdx];
          setActiveTab(nextBtn.dataset.tab, true);
          nextBtn.focus();
          nextBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
      });
    }
    window.addEventListener('hashchange', () => {
      const tabFromHash = loadInitialActiveTab();
      if (tabFromHash !== state.activeTab) {
        setActiveTab(tabFromHash, false);
      }
    });

    // Single delegated interaction handler for all card tiles
    setupDelegatedCardInteractions();

    // Floating Back-to-Top button
    const backToTopBtn = document.getElementById('back-to-top-btn');
    if (backToTopBtn) {
      const updateBackToTop = () => {
        backToTopBtn.classList.toggle('visible', window.scrollY > 550);
      };
      window.addEventListener('scroll', updateBackToTop, { passive: true });
      backToTopBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      updateBackToTop();
    }

    // Estimated Values tab controls
    document.querySelectorAll('#val-mode-switcher button').forEach(btn => {
      btn.addEventListener('click', () => {
        state.valMode = btn.dataset.mode;
        renderValuesTab();
      });
    });

    document.querySelectorAll('#val-owner-filter button').forEach(btn => {
      btn.addEventListener('click', () => {
        state.valOwnerFilter = btn.dataset.vowner;
        renderValuesTab();
      });
    });

    const onValSearch = debounce((val) => {
      state.valSearch = val;
      renderValuesTab();
    }, 150);
    document.getElementById('val-search').addEventListener('input', (e) => {
      onValSearch(e.target.value);
    });

    // Valuation Agent Trigger & £50+ Summary Info Modal controls
    const valRunUnpricedBtn = document.getElementById('val-run-unpriced-btn');
    if (valRunUnpricedBtn) {
      valRunUnpricedBtn.addEventListener('click', () => dispatchValuationWorkflow('unpriced'));
    }
    const valRunHighValBtn = document.getElementById('val-run-highval-btn');
    if (valRunHighValBtn) {
      valRunHighValBtn.addEventListener('click', () => dispatchValuationWorkflow('high-value'));
    }
    const valRunFullBtn = document.getElementById('val-run-full-btn');
    if (valRunFullBtn) {
      valRunFullBtn.addEventListener('click', () => dispatchValuationWorkflow('full'));
    }
    const valInfoCloseBtn = document.getElementById('val-info-close-btn');
    if (valInfoCloseBtn) valInfoCloseBtn.addEventListener('click', closeValInfoModal);
    const valInfoModal = document.getElementById('val-info-modal');
    if (valInfoModal) {
      valInfoModal.addEventListener('click', (e) => { if (e.target.id === 'val-info-modal') closeValInfoModal(); });
    }
    const valInfoCopyBtn = document.getElementById('val-info-copy-btn');
    if (valInfoCopyBtn) {
      valInfoCopyBtn.addEventListener('click', () => copyValuationSummaryForBuyer(currentValInfoCard));
    }
    const valInfoReauditBtn = document.getElementById('val-info-reaudit-btn');
    if (valInfoReauditBtn) {
      valInfoReauditBtn.addEventListener('click', () => {
        if (!currentValInfoCard) return;
        const ser = getCardSerial(currentValInfoCard);
        const label = `${currentValInfoCard.character}${ser !== 'Unnumbered' ? ` (${ser})` : ''}`;
        dispatchValuationWorkflow('single', { cardId: currentValInfoCard.id, cardLabel: label });
      });
    }
    window.addEventListener('beforeunload', stopValuationPolling);

    // Animations Play/Pause toggle (accessible + reduced-motion friendly)
    document.getElementById('anim-toggle-btn').addEventListener('click', () => {
      state.animationsPaused = !state.animationsPaused;
      try { localStorage.setItem(ANIM_PREF_KEY, String(state.animationsPaused)); } catch (_) {}
      syncAnimationsState();
      showToast(state.animationsPaused ? '⏸️ Animations paused (click any scene to watch!)' : '🎬 Vault animations playing!');
    });

    // Delegated click handler for all Animated Cinema Frames (including dynamic Display 6)
    document.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.gif-cinema-btn');
      if (!btn) return;
      openGifLightbox(btn.dataset.gifSrc, btn.dataset.gifTitle, btn.dataset.gifCaption);
    });

    document.getElementById('gif-lightbox-close-btn').addEventListener('click', closeGifLightbox);
    document.getElementById('gif-lightbox-modal').addEventListener('click', (e) => {
      if (e.target.id === 'gif-lightbox-modal') closeGifLightbox();
    });

    // Theme switcher (persisted in localStorage)
    const themeToggleBtn = document.getElementById('theme-toggle');
    const syncThemeButtonLabel = () => {
      const isDark = document.body.classList.contains('dark-vault');
      themeToggleBtn.textContent = isDark ? '🌈 Bubble Pop Mode' : '🌙 Dark Vault Mode';
    };
    syncThemeButtonLabel();
    themeToggleBtn.addEventListener('click', () => {
      document.body.classList.toggle('dark-vault');
      const isDark = document.body.classList.contains('dark-vault');
      try { localStorage.setItem(THEME_PREF_KEY, isDark ? 'dark' : 'light'); } catch (_) {}
      syncThemeButtonLabel();
    });

    // Sparkle button
    document.getElementById('sparkle-btn').addEventListener('click', () => {
      const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (state.animationsPaused || reducedMotion) {
        showToast('✨ Rainbow Sparkle Mode! (Turn Animations On to see confetti)');
      } else {
        burstConfetti();
        showToast('✨ Boom! Hope & Kandy Rainbow Sparkle Mode!');
      }
    });

    // Folder batch loader
    const folderInput = document.getElementById('folder-upload-input');
    document.getElementById('load-folder-btn').addEventListener('click', () => folderInput.click());
    folderInput.addEventListener('change', (e) => handleFolderUpload(e.target.files));

    // Explorer Filters (debounced search)
    const onExplorerSearch = debounce((val) => {
      state.filters.search = val;
      renderExplorer();
    }, 150);
    document.getElementById('f-search').addEventListener('input', e => { onExplorerSearch(e.target.value); });
    document.getElementById('f-owner').addEventListener('change', e => { state.filters.owner = e.target.value; renderExplorer(); });
    document.getElementById('f-display').addEventListener('change', e => { state.filters.display = e.target.value; renderExplorer(); });
    document.getElementById('f-set').addEventListener('change', e => { state.filters.set = e.target.value; renderExplorer(); });
    document.getElementById('f-sort').addEventListener('change', e => { state.filters.sort = e.target.value; renderExplorer(); });

    document.querySelectorAll('.qtag').forEach(btn => {
      btn.addEventListener('click', () => {
        state.filters.quickTag = btn.dataset.qtag;
        document.querySelectorAll('.qtag').forEach(b => b.classList.toggle('active', b === btn));
        renderExplorer();
      });
    });

    // GitHub Sync Modal controls
    document.getElementById('gh-settings-btn').addEventListener('click', () => openGHModal());
    document.getElementById('gh-drift-btn').addEventListener('click', () => openGHModal('Review and push your local changes so all browsers stay in sync!'));

    document.getElementById('gh-push-local-btn').addEventListener('click', async () => {
      if (!hasGitHubEditPermissions()) return;
      const btn = document.getElementById('gh-push-local-btn');
      const st = document.getElementById('gh-test-status');
      btn.disabled = true;
      btn.textContent = '⏳ Pushing...';
      st.textContent = 'Checking for queued local photos & changes...';
      st.className = 'upload-status';
      try {
        const pendingPhotos = await getPendingLocalPhotoEntries();
        for (let i = 0; i < pendingPhotos.length; i++) {
          const { cardId, blob, card } = pendingPhotos[i];
          st.textContent = `⏳ Uploading queued local photo ${i + 1} / ${pendingPhotos.length}: ${card.character}...`;
          const b64 = await readBlobAsBase64(blob);
          const fullPath = getCardFullImagePath(card);
          await uploadToGitHub(
            fullPath,
            b64,
            `Sync queued local card photo: ${card.character} (${card.cardNum} ${getCardSerial(card)})`
          );
          markRecentUpload(fullPath);
          state.recentUploads = loadRecentUploads();
          await uploadCardThumbToGitHub(
            card,
            blob,
            `Sync queued local card thumbnail: ${card.character} (${card.cardNum} ${getCardSerial(card)})`
          );
          await saveLocalPhotoBlob(cardId, blob, Date.now());
          clearFailedImageCacheForCard(card);
          if (card.isCustom) card.hasPhoto = true;
          if (state.statusOverrides[cardId] && state.statusOverrides[cardId].needsPhoto) {
            delete state.statusOverrides[cardId].needsPhoto;
            saveLocalStatusOverrides(state.statusOverrides);
          }
        }
        await refreshPendingLocalPhotosCount();

        st.textContent = '⏳ Syncing card statuses & custom cards to GitHub...';
        await saveStatusOverridesToGitHub('Sync local card statuses to GitHub');
        await saveCustomCardsToGitHub('Sync local custom cards to GitHub');
        renderActiveTab();
        const photoNote = pendingPhotos.length ? ` (including ${pendingPhotos.length} queued photo${pendingPhotos.length === 1 ? '' : 's'})` : '';
        st.textContent = `✅ All local changes${photoNote} synced to GitHub! Live site updates in ~30s.`;
        st.className = 'upload-status ok';
        showToast(`✅ Local changes${photoNote} pushed to GitHub!`);
      } catch (err) {
        st.textContent = `❌ Sync failed: ${err.message}`;
        st.className = 'upload-status err';
      } finally {
        btn.disabled = false;
        btn.textContent = '☁️ Push Local Changes to GitHub';
      }
    });

    document.getElementById('gh-reset-local-btn').addEventListener('click', async () => {
      const st = document.getElementById('gh-test-status');
      if (!state.remoteStatusLoaded || !state.remoteCustomLoaded) {
        st.textContent = '⏳ Fetching latest data from server before resetting...';
        st.className = 'upload-status';
        await Promise.allSettled([
          loadRemoteStatusOverrides({ skipRender: true }),
          loadRemoteCustomCards({ skipRender: true })
        ]);
      }
      if (!state.remoteStatusLoaded || !state.remoteCustomLoaded) {
        st.textContent = '❌ Cannot reset local cache while offline — server data could not be loaded.';
        st.className = 'upload-status err';
        return;
      }
      if (!confirm('Reset local browser status & custom card cache to match live GitHub/Cloudflare data exactly?')) return;
      state.statusOverrides = { ...state.remoteStatusOverrides };
      saveLocalStatusOverrides(state.statusOverrides);
      state.customStore = {
        cards: [...(state.remoteCustomStore.cards || [])],
        deletedIds: [...(state.remoteCustomStore.deletedIds || [])]
      };
      saveLocalCustomStore(state.customStore);
      syncCardsArray();
      renderActiveTab();
      updateDriftIndicatorUI();
      st.textContent = '🔄 Local cache reset to match live data exactly.';
      st.className = 'upload-status ok';
      showToast('🔄 Local browser cache synced with live data!');
    });
    document.getElementById('gh-close-btn').addEventListener('click', closeGHModal);
    document.getElementById('gh-modal').addEventListener('click', (e) => { if (e.target.id === 'gh-modal') closeGHModal(); });

    document.getElementById('gh-save-btn').addEventListener('click', async () => {
      const owner = document.getElementById('gh-owner').value.trim();
      const repo = document.getElementById('gh-repo').value.trim();
      const branch = document.getElementById('gh-branch').value.trim() || 'main';
      const token = document.getElementById('gh-token').value.trim();
      const st = document.getElementById('gh-test-status');

      if (!owner || !repo || !token) {
        st.textContent = 'Please enter Username, Repository Name, and Token.';
        st.className = 'upload-status err';
        return;
      }

      st.textContent = '⏳ Testing connection to GitHub...';
      st.className = 'upload-status';
      try {
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          }
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.message || `HTTP ${res.status}`);
        }
        const repoData = await res.json();
        if (repoData.permissions && repoData.permissions.push === false) {
          throw new Error('Token connected, but lacks Contents Read & Write permission.');
        }
        state.gh = { owner, repo, branch, token, hasWrite: true };
        saveGHConfig(state.gh);
        updateGHButtonState();
        st.textContent = `✅ Connected to ${owner}/${repo} (${branch})! You can now save photos & status directly to GitHub.`;
        st.className = 'upload-status ok';
        showToast('✅ GitHub Direct Upload connected!');
        setTimeout(() => closeGHModal(), 1100);
      } catch (err) {
        st.textContent = `❌ Connection failed: ${err.message}`;
        st.className = 'upload-status err';
      }
    });

    document.getElementById('gh-clear-btn').addEventListener('click', () => {
      state.gh.token = '';
      state.gh.hasWrite = false;
      saveGHConfig(state.gh);
      document.getElementById('gh-token').value = '';
      updateGHButtonState();
      if (state.remoteStatusLoaded) {
        state.statusOverrides = { ...state.remoteStatusOverrides };
        saveLocalStatusOverrides(state.statusOverrides);
      }
      if (state.remoteCustomLoaded) {
        state.customStore = {
          cards: [...(state.remoteCustomStore.cards || [])],
          deletedIds: [...(state.remoteCustomStore.deletedIds || [])]
        };
        saveLocalCustomStore(state.customStore);
        syncCardsArray();
      }
      renderActiveTab();
      const st = document.getElementById('gh-test-status');
      st.textContent = 'Token cleared from this browser.';
      st.className = 'upload-status';
      showToast('GitHub token disconnected.');
    });

    // Card Modal: Status Toggle, Direct Value Edit & Reset controls
    const editValBtn = document.getElementById('modal-edit-val-btn');
    if (editValBtn) {
      editValBtn.addEventListener('click', () => {
        if (!currentModalCard || !currentModalShowValue) return;
        const fields = document.getElementById('status-edit-fields');
        const nextOpen = !fields.classList.contains('visible');
        pendingValReset = false;
        const curBounds = getCardValBounds(currentModalCard);
        modalInitialValLow = curBounds.low;
        modalInitialValHigh = curBounds.high;
        const lowEl = document.getElementById('status-val-low-input');
        const highEl = document.getElementById('status-val-high-input');
        if (lowEl) lowEl.value = curBounds.low;
        if (highEl) highEl.value = curBounds.high;
        syncModalStatusUI(currentModalCard, pendingModalMissingState, nextOpen);
        const msg = document.getElementById('modal-status-msg');
        msg.textContent = nextOpen
          ? 'Adjust Est. Low / High (£) to lock a manual override, or edit Serial # only — then click Save.'
          : '';
        msg.className = 'upload-status';
        if (nextOpen && lowEl) lowEl.focus();
      });
    }

    const resetValBtn = document.getElementById('status-reset-val-btn');
    if (resetValBtn) {
      resetValBtn.addEventListener('click', () => {
        if (!currentModalCard) return;
        const meta = getCardValMeta(currentModalCard);
        if (!meta.hasAutoEstimate || !meta.autoEntry) return;
        pendingValReset = true;
        const lowEl = document.getElementById('status-val-low-input');
        const highEl = document.getElementById('status-val-high-input');
        if (lowEl) lowEl.value = meta.autoEntry.low;
        if (highEl) highEl.value = meta.autoEntry.high;
        syncModalStatusUI(currentModalCard, pendingModalMissingState, true);
        const msg = document.getElementById('modal-status-msg');
        msg.textContent = `Auto estimate (${fmtGBP(meta.autoEntry.low)}–${fmtGBP(meta.autoEntry.high)}) staged — click Save to GitHub or Save Locally to unlock manual override.`;
        msg.className = 'upload-status ok';
      });
    }

    ['status-val-low-input', 'status-val-high-input'].forEach(id => {
      const inp = document.getElementById(id);
      if (inp) {
        inp.addEventListener('input', () => {
          if (pendingValReset && currentModalCard) {
            pendingValReset = false;
            syncModalStatusUI(currentModalCard, pendingModalMissingState, true);
          }
        });
      }
    });

    document.getElementById('modal-toggle-status-btn').addEventListener('click', () => {
      if (!currentModalCard) return;
      const nextMissing = !pendingModalMissingState;
      syncModalStatusUI(currentModalCard, nextMissing, true);
      const msg = document.getElementById('modal-status-msg');
      msg.textContent = nextMissing
        ? 'Click Save below to mark this card as Missing (greyscale).'
        : (currentModalShowValue
            ? 'Enter the card serial # & estimated value (optional), then click Save!'
            : 'Enter the card serial # (optional), then click Save to unlock full colour!');
      msg.className = 'upload-status';
    });

    document.getElementById('status-save-local-btn').addEventListener('click', () => {
      if (!currentModalCard) return;
      const wasMissing = isCardMissing(currentModalCard);
      applyPendingCardStatus(currentModalCard);
      const nowMissing = isCardMissing(currentModalCard);
      const newlyCollected = wasMissing && !nowMissing;
      syncModalStatusUI(currentModalCard, nowMissing, false);
      const msg = document.getElementById('modal-status-msg');
      msg.textContent = nowMissing
        ? '💾 Saved locally as Missing.'
        : (newlyCollected ? '🎉 Marked as Collected & saved locally!' : '💾 Value & details updated locally.');
      msg.className = 'upload-status ok';
      showToast(nowMissing
        ? 'Marked as Missing'
        : (newlyCollected ? `🎉 ${currentModalCard.character} (${currentModalCard.parallel}) marked as Collected!` : `💾 Updated ${currentModalCard.character} locally`));
      if (newlyCollected) burstConfetti();
    });

    document.getElementById('status-save-gh-btn').addEventListener('click', async () => {
      const targetCard = currentModalCard;
      const session = cardModalSession;
      if (!targetCard) return;
      if (!state.gh.token) {
        openGHModal('Paste your GitHub token once to sync collection status to GitHub!');
        return;
      }
      const wasMissing = isCardMissing(targetCard);
      applyPendingCardStatus(targetCard);
      const nowMissing = isCardMissing(targetCard);
      const newlyCollected = wasMissing && !nowMissing;
      const btn = document.getElementById('status-save-gh-btn');
      const msg = document.getElementById('modal-status-msg');
      btn.disabled = true;
      btn.textContent = '⏳ Syncing...';
      msg.textContent = 'Saving js/collection-status.json to GitHub...';
      msg.className = 'upload-status';
      try {
        await saveStatusOverridesToGitHub(
          nowMissing
            ? `Update card status (Missing): ${targetCard.character} ${targetCard.parallel}`
            : (newlyCollected
                ? `Update card status (Collected): ${targetCard.character} ${targetCard.parallel}`
                : `Update card details/value: ${targetCard.character} ${targetCard.parallel}`)
        );
        if (cardModalSession === session) {
          syncModalStatusUI(targetCard, nowMissing, false);
          msg.textContent = newlyCollected
            ? '✅ Status saved to GitHub! Live site updates in ~30 seconds.'
            : '✅ Value & details saved to GitHub! Live site updates in ~30 seconds.';
          msg.className = 'upload-status ok';
        }
        showToast(nowMissing
          ? '☁️ Saved as Missing on GitHub'
          : (newlyCollected ? `☁️ Marked ${targetCard.character} as Collected on GitHub!` : `☁️ Updated ${targetCard.character} on GitHub!`));
        if (newlyCollected) burstConfetti();
      } catch (err) {
        if (cardModalSession === session) {
          msg.textContent = `❌ GitHub sync failed (saved locally instead): ${err.message}`;
          msg.className = 'upload-status err';
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '☁️ Save Status to GitHub';
      }
    });

    // Card Modal close & unified topmost-modal Escape / Tab focus trap
    document.getElementById('modal-close-btn').addEventListener('click', closeCardModal);
    document.getElementById('card-modal').addEventListener('click', (e) => { if (e.target.id === 'card-modal') closeCardModal(); });
    document.addEventListener('keydown', (e) => {
      if (openModalStack.length === 0) return;
      const top = openModalStack[openModalStack.length - 1];
      if (e.key === 'Escape') {
        e.preventDefault();
        if (top && typeof top.closeFn === 'function') top.closeFn();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getModalFocusables(top.el);
        if (!focusables.length) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !top.el.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !top.el.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    document.getElementById('modal-copy-btn').addEventListener('click', () => {
      if (!currentModalCard) return;
      const fullPath = getCardFullImagePath(currentModalCard);
      const fn = fullPath.split('/').pop() || `${currentModalCard.baseFilename}.jpg`;
      navigator.clipboard?.writeText(fn);
      showToast(`Copied filename: ${fn}`);
    });

    // Choose Photo
    document.getElementById('modal-choose-btn').addEventListener('click', () => {
      document.getElementById('modal-photo-input').click();
    });
    document.getElementById('modal-photo-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) stageCardPhotoBlob(file);
      e.target.value = '';
    });

    // Paste from Google Photos button + Ctrl+V listener
    document.getElementById('modal-paste-btn').addEventListener('click', async () => {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        showToast('Press Ctrl+V on your keyboard to paste the copied photo!');
        return;
      }
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find(t => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            await stageCardPhotoBlob(blob);
            return;
          }
        }
        showToast('No image found on clipboard — right-click a photo in Google Photos and click "Copy image" first!');
      } catch (_) {
        showToast('Tip: Press Ctrl+V on your keyboard to paste your copied Google Photos image!');
      }
    });

    window.addEventListener('paste', (e) => {
      if (!hasGitHubEditPermissions()) return;
      const isCardOpen = document.getElementById('card-modal').classList.contains('open');
      const isAddOpen = document.getElementById('add-card-modal').classList.contains('open');
      if (!isCardOpen && !isAddOpen) return;
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            if (isAddOpen) stageAddCardPhotoBlob(blob);
            else stageCardPhotoBlob(blob);
            return;
          }
        }
      }
    });

    // Drag & Drop onto Photo Studio or Card Preview (only active when GitHub write permissions are connected)
    ['photo-studio-zone', 'modal-drop-preview'].forEach(elId => {
      const zone = document.getElementById(elId);
      zone.addEventListener('dragover', (e) => {
        if (!hasGitHubEditPermissions()) return;
        e.preventDefault();
        document.getElementById('photo-studio-zone').classList.add('drag-over');
      });
      zone.addEventListener('dragleave', () => {
        if (!hasGitHubEditPermissions()) return;
        document.getElementById('photo-studio-zone').classList.remove('drag-over');
      });
      zone.addEventListener('drop', (e) => {
        if (!hasGitHubEditPermissions()) return;
        e.preventDefault();
        document.getElementById('photo-studio-zone').classList.remove('drag-over');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file && file.type.startsWith('image/')) stageCardPhotoBlob(file);
      });
    });

    document.getElementById('opt-web-jpeg').addEventListener('change', () => {
      if (state.stagedCardPhoto && state.stagedCardPhoto.rawBlob) {
        stageCardPhotoBlob(state.stagedCardPhoto.rawBlob);
      }
    });

    document.getElementById('modal-cancel-stage-btn').addEventListener('click', () => {
      clearStagedCardPhoto(true);
    });

    // Save Staged Photo Directly to GitHub
    document.getElementById('modal-save-gh-btn').addEventListener('click', async () => {
      const targetCard = currentModalCard;
      const staged = state.stagedCardPhoto;
      const session = cardModalSession;
      if (!targetCard || !staged) return;
      if (!state.gh.token) {
        openGHModal('Paste your GitHub Personal Access Token once to enable direct saving to GitHub!');
        return;
      }

      const btn = document.getElementById('modal-save-gh-btn');
      const statusEl = document.getElementById('modal-upload-status');
      const shouldAlsoMarkOwned = isCardMissing(targetCard) && document.getElementById('opt-mark-owned').checked;
      const prevFullPath = getCardFullImagePath(targetCard);
      const uploadPath = prevFullPath.replace(/\.webp$/i, '.jpg');

      btn.disabled = true;
      btn.textContent = '⏳ Uploading to GitHub...';
      statusEl.textContent = `Committing ${uploadPath} to GitHub...`;
      statusEl.className = 'upload-status';

      try {
        await uploadToGitHub(
          uploadPath,
          staged.outBase64,
          `Update card photo: ${targetCard.character} (${targetCard.cardNum} ${getCardSerial(targetCard)})`
        );
        await uploadCardThumbToGitHub(
          targetCard,
          staged.outBlob,
          `Update card thumbnail: ${targetCard.character} (${targetCard.cardNum} ${getCardSerial(targetCard)})`
        );

        let customCardDirty = false;
        let recommendedPathChanged = false;
        if (targetCard.isCustom && targetCard.hasPhoto === false) {
          targetCard.hasPhoto = true;
          customCardDirty = true;
        }
        if (targetCard.isCustom && /\.webp$/i.test(targetCard.recommendedPath || '')) {
          targetCard.recommendedPath = uploadPath;
          targetCard.hasPhoto = true;
          targetCard.updatedAt = Date.now();
          customCardDirty = true;
          recommendedPathChanged = true;
        }
        if (customCardDirty) {
          saveLocalCustomStore(state.customStore);
          const customSyncPromise = saveCustomCardsToGitHub(`Update custom card photo metadata: ${targetCard.character} (${targetCard.cardNum})`);
          if (recommendedPathChanged) {
            await customSyncPromise;
          } else {
            await customSyncPromise.catch(() => {});
          }
        }

        let statusDirty = false;
        if (state.statusOverrides[targetCard.id] && state.statusOverrides[targetCard.id].needsPhoto) {
          delete state.statusOverrides[targetCard.id].needsPhoto;
          saveLocalStatusOverrides(state.statusOverrides);
        }
        if (state.statusOverrides[targetCard.id] && state.statusOverrides[targetCard.id].photoExt) {
          delete state.statusOverrides[targetCard.id].photoExt;
          state.statusOverrides[targetCard.id].updatedAt = Date.now();
          saveLocalStatusOverrides(state.statusOverrides);
          statusDirty = true;
        }

        if (shouldAlsoMarkOwned) {
          pendingModalMissingState = false;
          applyPendingCardStatus(targetCard);
          if (state.statusOverrides[targetCard.id] && state.statusOverrides[targetCard.id].photoExt) {
            delete state.statusOverrides[targetCard.id].photoExt;
            saveLocalStatusOverrides(state.statusOverrides);
          }
          await saveStatusOverridesToGitHub(
            `Mark collected with new photo: ${targetCard.character} ${targetCard.parallel}`
          );
          if (cardModalSession === session) {
            syncModalStatusUI(targetCard, false, false);
          }
        } else if (statusDirty) {
          await saveStatusOverridesToGitHub(
            `Update card photo extension (.jpg): ${targetCard.character} (${targetCard.cardNum})`
          );
        }

        const keepUrl = setSessionPhoto(targetCard.id, staged.outBlob);
        state.realPhotoLoaded[targetCard.id] = true;
        clearFailedImageCacheForCard(targetCard);
        // Update IndexedDB with the new photo (syncedAt auto-evicts after 10 min so old photos never resurrect!)
        await saveLocalPhotoBlob(targetCard.id, staged.outBlob, Date.now());
        await refreshPendingLocalPhotosCount();
        markRecentUpload(uploadPath);
        state.recentUploads = loadRecentUploads();

        if (cardModalSession === session) {
          document.getElementById('modal-img').src = keepUrl;
          document.getElementById('modal-filepath').textContent = getCardFullImagePath(targetCard);
        }
        renderActiveTab();
        updatePhotoCounter();

        if (cardModalSession === session) {
          statusEl.textContent = shouldAlsoMarkOwned
            ? '✅ Photo saved & card marked as Collected on GitHub!'
            : '✅ Saved to GitHub! Your live site updates automatically in ~30 seconds.';
          statusEl.className = 'upload-status ok';
          clearTimeout(cardModalStageTimer);
          cardModalStageTimer = setTimeout(() => {
            if (cardModalSession === session && state.stagedCardPhoto === staged) {
              if (state.stagedCardPhoto.previewUrl) {
                URL.revokeObjectURL(state.stagedCardPhoto.previewUrl);
              }
              state.stagedCardPhoto = null;
              document.getElementById('staged-panel').classList.remove('visible');
            }
          }, 1800);
        }
        showToast(`☁️ Saved ${targetCard.character} to GitHub!`);
        burstConfetti();
      } catch (err) {
        if (cardModalSession === session) {
          statusEl.textContent = `❌ Upload failed: ${err.message}`;
          statusEl.className = 'upload-status err';
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '☁️ Confirm & Save to GitHub';
      }
    });

    // Save Staged Photo Locally (Auto-Renamed)
    document.getElementById('modal-save-local-btn').addEventListener('click', async () => {
      const targetCard = currentModalCard;
      const staged = state.stagedCardPhoto;
      const session = cardModalSession;
      if (!targetCard || !staged) return;
      const prevFullPath = getCardFullImagePath(targetCard);
      const exactFilename = (prevFullPath.split('/').pop() || `${targetCard.baseFilename}.jpg`).replace(/\.webp$/i, '.jpg');
      const statusEl = document.getElementById('modal-upload-status');
      const shouldAlsoMarkOwned = isCardMissing(targetCard) && document.getElementById('opt-mark-owned').checked;
      try {
        const res = await saveBlobLocally(staged.outBlob, exactFilename);
        if (res === 'cancelled') return;

        if (state.statusOverrides[targetCard.id] && state.statusOverrides[targetCard.id].photoExt) {
          delete state.statusOverrides[targetCard.id].photoExt;
          state.statusOverrides[targetCard.id].updatedAt = Date.now();
          saveLocalStatusOverrides(state.statusOverrides);
        }
        if (targetCard.isCustom && /\.webp$/i.test(targetCard.recommendedPath || '')) {
          targetCard.recommendedPath = prevFullPath.replace(/\.webp$/i, '.jpg');
          targetCard.updatedAt = Date.now();
          saveLocalCustomStore(state.customStore);
        }

        if (shouldAlsoMarkOwned) {
          pendingModalMissingState = false;
          applyPendingCardStatus(targetCard);
          if (cardModalSession === session) {
            syncModalStatusUI(targetCard, false, false);
          }
        }

        const keepUrl = setSessionPhoto(targetCard.id, staged.outBlob);
        state.realPhotoLoaded[targetCard.id] = true;
        clearFailedImageCacheForCard(targetCard);
        await saveLocalPhotoBlob(targetCard.id, staged.outBlob, null);
        await refreshPendingLocalPhotosCount();
        updateDriftIndicatorUI();
        if (cardModalSession === session) {
          document.getElementById('modal-img').src = keepUrl;
          document.getElementById('modal-filepath').textContent = getCardFullImagePath(targetCard);
          statusEl.textContent = `💾 Saved locally as ${exactFilename}! (Put in assets/cards/${targetCard.folder}/)`;
          statusEl.className = 'upload-status ok';
        }
        renderActiveTab();
        updatePhotoCounter();
        showToast(`💾 Saved as ${exactFilename}`);
      } catch (err) {
        if (cardModalSession === session) {
          statusEl.textContent = `❌ Local save failed: ${err.message}`;
          statusEl.className = 'upload-status err';
        }
      }
    });

    const importBtn = document.getElementById('open-import-studio-btn');
    if (importBtn) {
      importBtn.addEventListener('click', async () => {
        if (!hasGitHubEditPermissions()) {
          openGHModal('Connect GitHub Sync with write permissions to open Import Studio.');
          return;
        }
        const prevText = importBtn.textContent;
        importBtn.disabled = true;
        importBtn.textContent = '⏳ Opening Studio...';
        try {
          const ver = encodeURIComponent(APP_VERSION.replace(/^V/i, ''));
          const mod = await import('./js/importer/studio.js?v=' + ver);
          if (mod && typeof mod.openImportStudio === 'function') {
            await mod.openImportStudio();
          } else {
            throw new Error('Import Studio module did not export openImportStudio()');
          }
        } catch (err) {
          showToast(`Could not load Import Studio: ${err.message}`);
        } finally {
          importBtn.disabled = false;
          importBtn.textContent = prevText;
        }
      });
    }

    // Initial render + batched remote sync (verifies token first, fetches overlays in parallel, hydrates IDB, then 1 single re-render)
    renderActiveTab();
    (async function bootRemoteSync() {
      await verifyStoredGitHubPermissions();
      await Promise.allSettled([
        loadRemoteStatusOverrides({ skipRender: true }),
        loadRemoteCustomCards({ skipRender: true }),
        loadRemoteValuations({ skipRender: true })
      ]);
      await hydrateLocalPhotoBlobs({ skipRender: true });
      renderActiveTab();
      updateDriftIndicatorUI();
      updatePhotoCounter();
    })();
  });

  // Strict money-free bridge for lazy-loaded Batch Card Auto-Import Studio (js/importer/studio.js)
  let repoCommitLockDepth = 0;

  async function withRepoCommitLock(taskFn) {
    const keys = ['js/custom-cards.json', 'js/collection-status.json', 'js/import-manifest.json'];
    const gate = Promise.all(keys.map(k => (ghWriteQueues[k] || Promise.resolve()).catch(() => {})));
    const run = gate.then(async () => {
      repoCommitLockDepth++;
      try {
        return await taskFn();
      } finally {
        repoCommitLockDepth--;
      }
    });
    const tail = run.catch(() => {});
    keys.forEach(k => { ghWriteQueues[k] = tail; });
    return run;
  }

  function isSameStatusOverrideEntry(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    const aManual = isOverrideManualValue(a);
    const bManual = isOverrideManualValue(b);
    return (
      Boolean(a.missing) === Boolean(b.missing) &&
      (a.serial || '') === (b.serial || '') &&
      (a.photoExt || '') === (b.photoExt || '') &&
      aManual === bManual &&
      (aManual ? (a.valLow || 0) : 0) === (bManual ? (b.valLow || 0) : 0) &&
      (aManual ? (a.valHigh || 0) : 0) === (bManual ? (b.valHigh || 0) : 0) &&
      (a.updatedAt || 0) === (b.updatedAt || 0)
    );
  }

  window.VAULT_IMPORT_BRIDGE = {
    async getCatalogSnapshot() {
      const checklistRef = await ensureChecklistRefLoaded();
      return {
        checklistRef,
        displays: DISPLAYS,
        baseCards: BASE_CARDS,
        cards: CARDS,
        customStore: state.customStore,
        statusOverrides: state.statusOverrides
      };
    },
    async loadImportManifest() {
      try {
        const res = await fetch(`js/import-manifest.json?v=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} };
        const data = await res.json();
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} };
        }
        return {
          version: 1,
          updatedAt: Number.isFinite(data.updatedAt) ? data.updatedAt : 0,
          sourceHashes: data.sourceHashes && typeof data.sourceHashes === 'object' ? data.sourceHashes : {},
          cropDHashes: data.cropDHashes && typeof data.cropDHashes === 'object' ? data.cropDHashes : {}
        };
      } catch (_) {
        return { version: 1, updatedAt: 0, sourceHashes: {}, cropDHashes: {} };
      }
    },
    hasGitHubEditPermissions,
    hasPendingLocalDrift() {
      return computeLocalGitHubDrift().length > 0;
    },
    getGitHubConfig() {
      return {
        owner: state.gh.owner,
        repo: state.gh.repo,
        branch: state.gh.branch || 'main',
        token: state.gh.token
      };
    },
    withRepoCommitLock,
    async applyCommittedBatch({ updatedCustomStore, updatedStatusOverrides, uploadedImagePaths = [], sessionBlobs = null } = {}) {
      const runApply = async () => {
        if (updatedCustomStore && typeof updatedCustomStore === 'object') {
          const prevLocalCards = Array.isArray(state.customStore?.cards) ? state.customStore.cards : [];
          const prevRemoteCustomIds = new Set((state.remoteCustomStore?.cards || []).map(c => c && c.id).filter(Boolean));
          const prevRemoteCustomLoaded = Boolean(state.remoteCustomLoaded);

          const nextRemoteCards = Array.isArray(updatedCustomStore.cards) ? updatedCustomStore.cards.map(c => ({ ...c })) : [];
          const nextRemoteDeleted = Array.isArray(updatedCustomStore.deletedIds) ? [...updatedCustomStore.deletedIds] : [];
          const nextRemoteCardIds = new Set(nextRemoteCards.map(c => c && c.id).filter(Boolean));
          const nextRemoteDeletedSet = new Set(nextRemoteDeleted);

          // Preserve unsynced local-only custom cards not touched or deleted by the committed batch.
          const preservedLocalCards = prevLocalCards
            .filter(c => c && c.id && !nextRemoteCardIds.has(c.id) && !nextRemoteDeletedSet.has(c.id) && (!prevRemoteCustomLoaded || !prevRemoteCustomIds.has(c.id)))
            .map(c => ({ ...c }));

          state.remoteCustomStore = { cards: nextRemoteCards.map(c => ({ ...c })), deletedIds: [...nextRemoteDeleted] };
          state.remoteCustomLoaded = true;
          state.customStore = { cards: [...nextRemoteCards, ...preservedLocalCards], deletedIds: [...nextRemoteDeleted] };
          saveLocalCustomStore(state.customStore);
        }
        if (updatedStatusOverrides && typeof updatedStatusOverrides === 'object') {
          const prevLocalStatus = state.statusOverrides && typeof state.statusOverrides === 'object' ? state.statusOverrides : {};
          const prevRemoteStatus = state.remoteStatusOverrides && typeof state.remoteStatusOverrides === 'object' ? state.remoteStatusOverrides : {};
          const prevRemoteStatusLoaded = Boolean(state.remoteStatusLoaded);

          const nextRemote = {};
          Object.keys(updatedStatusOverrides).forEach(id => {
            if (updatedStatusOverrides[id] && typeof updatedStatusOverrides[id] === 'object') {
              nextRemote[id] = { ...updatedStatusOverrides[id] };
            }
          });
          const mergedLocal = Object.fromEntries(Object.entries(nextRemote).map(([k, v]) => [k, { ...v }]));

          // Preserve unsynced local status overrides for cards not updated by this batch.
          Object.keys(prevLocalStatus).forEach(id => {
            const loc = prevLocalStatus[id];
            if (!loc || typeof loc !== 'object') return;
            const prevRem = prevRemoteStatusLoaded ? prevRemoteStatus[id] : undefined;
            const newRem = nextRemote[id];
            if (prevRemoteStatusLoaded) {
              const touchedByBatch = !isSameStatusOverrideEntry(prevRem, newRem);
              const differsFromPrevRemote = !isSameStatusOverrideEntry(loc, prevRem);
              if (!touchedByBatch && differsFromPrevRemote) {
                mergedLocal[id] = { ...loc };
              }
            } else if (!newRem) {
              mergedLocal[id] = { ...loc };
            }
          });

          state.remoteStatusOverrides = nextRemote;
          state.remoteStatusLoaded = true;
          state.statusOverrides = mergedLocal;
          saveLocalStatusOverrides(state.statusOverrides);
        }

        const owner = state.gh.owner;
        const repo = state.gh.repo;
        const branch = state.gh.branch || 'main';
        if (owner && repo) {
          ['js/custom-cards.json', 'js/collection-status.json', 'js/import-manifest.json'].forEach(p => {
            delete ghKnownShas[getShaCacheKey(owner, repo, branch, p)];
          });
          (uploadedImagePaths || []).forEach(p => {
            delete ghKnownShas[getShaCacheKey(owner, repo, branch, p)];
          });
        }

        const uploadedSet = new Set(uploadedImagePaths || []);
        uploadedSet.forEach(p => {
          if (p) markRecentUpload(p);
        });
        state.recentUploads = loadRecentUploads();

        syncCardsArray();

        if (uploadedSet.size > 0) {
          CARDS.forEach(c => {
            if (uploadedSet.has(getCardFullImagePath(c)) || uploadedSet.has(getThumbRepoPath(c))) {
              clearFailedImageCacheForCard(c);
            }
          });
        }

        if (sessionBlobs) {
          const entries = sessionBlobs instanceof Map
            ? [...sessionBlobs.entries()]
            : Object.entries(sessionBlobs);
          const syncedAt = Date.now();
          for (const [cardId, blob] of entries) {
            if (!cardId || !blob) continue;
            setSessionPhoto(cardId, blob);
            state.realPhotoLoaded[cardId] = true;
            const card = CARDS_BY_ID.get(cardId);
            if (card) clearFailedImageCacheForCard(card);
            await saveLocalPhotoBlob(cardId, blob, syncedAt);
          }
          await refreshPendingLocalPhotosCount();
        }

        renderActiveTab();
        updatePhotoCounter();
        updateDriftIndicatorUI();
        burstConfetti();
      };

      return repoCommitLockDepth > 0 ? runApply() : withRepoCommitLock(runApply);
    },
    dispatchUnpricedRevaluation() {
      return dispatchValuationWorkflow('unpriced');
    },
    openModalDialog,
    closeModalDialog,
    showToast,
    burstConfetti,
    getCardFullImagePath,
    getThumbRepoPath,
    getCardSerial,
    isCardMissing,
    attachSmartImage,
    ensureChecklistRefLoaded
  };
})();

export const STORAGE_KEYS = {
  WARDROBE: 'wada_wardrobe_items_v1',
  COMBOS_CACHE: 'wada_combos_unified_cache_v5',
  OOTD_LOGS: 'wada_ootd_logs_v1',
  SAVED_OUTFITS: 'wada_saved_outfits_v1',
  HKO_DISTRICT: 'wada_hko_district_v1',
  API_KEY: 'wada_gemini_api_key_v1',
  PREFS: 'wada_user_prefs_v1'
};

export const WardrobeDB = (() => {
  const DB_NAME = 'ColorWardrobeDB';
  const DB_VERSION = 1;
  const STORE = 'kv';
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function get(key) {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : undefined;
      } catch (e) { return undefined; }
    }
  }

  async function set(key, value) {
    try {
      const db = await open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch (err) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (e) { return false; }
    }
  }

  async function del(key) {
    try {
      const db = await open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {}
    try { localStorage.removeItem(key); } catch (e) {}
  }

  async function migrateFromLocalStorage(key) {
    const existing = await get(key);
    if (existing !== undefined) return existing;
    try {
      const legacyRaw = localStorage.getItem(key);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw);
        const ok = await set(key, parsed);
        if (ok) localStorage.removeItem(key);
        return parsed;
      }
    } catch (e) {}
    return undefined;
  }

  async function getStatusText() {
    let idbOk = false;
    try { await open(); idbOk = true; } catch (e) {}
    let quotaStr = '';
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate();
        const usageMB = (usage / (1024 * 1024)).toFixed(2);
        const quotaMB = quota > 1024 * 1024 * 1024
          ? `${(quota / (1024 * 1024 * 1024)).toFixed(1)} GB`
          : `${Math.round(quota / (1024 * 1024))} MB`;
        quotaStr = `已使用 ${usageMB} MB / 可用配額約 ${quotaMB}`;
      } catch (e) {}
    }
    const swReady = ('serviceWorker' in navigator && navigator.serviceWorker.controller) ? '已啟用離線快取' : '線上模式（部署於 HTTPS 後自動啟用離線快取）';
    return `
      <div class="flex justify-between"><span>• 儲存引擎：</span><span class="font-mono font-medium text-ink">${idbOk ? 'IndexedDB (大容量)' : 'localStorage (後備)'}</span></div>
      ${quotaStr ? `<div class="flex justify-between"><span>• 空間用量：</span><span class="font-mono">${quotaStr}</span></div>` : ''}
      <div class="flex justify-between"><span>• 離線 PWA：</span><span class="font-medium text-ink">${swReady}</span></div>
      <div class="flex justify-between"><span>• 圖片格式：</span><span class="font-mono text-ink">WebP 自動壓縮（JPEG 後備）</span></div>
      <div class="flex justify-between"><span>• 色差演算法：</span><span class="font-mono text-ink">CIEDE2000 (ΔE₀₀)</span></div>
    `;
  }

  return { open, get, set, del, migrateFromLocalStorage, getStatusText };
})();

export function debounce(fn, wait = 180) {
  let timer = null;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

export function renderIcons(rootEl = document) {
  if (typeof window.lucide === 'undefined') return;
  const scope = rootEl || document;
  const targets = scope.querySelectorAll('[data-lucide]');
  if (!targets.length) return;
  if (scope !== document && typeof window.lucide.createElement === 'function' && window.lucide.icons) {
    let allOk = true;
    targets.forEach(el => {
      const raw = el.getAttribute('data-lucide');
      if (!raw) return;
      const pascal = raw.split('-').map(s => s ? s[0].toUpperCase() + s.slice(1) : '').join('');
      const iconDef = window.lucide.icons[pascal];
      if (!iconDef) { allOk = false; return; }
      const svg = window.lucide.createElement(iconDef);
      for (const attr of el.attributes) {
        if (attr.name === 'data-lucide') continue;
        if (attr.name === 'class') {
          svg.setAttribute('class', `${svg.getAttribute('class') || ''} ${attr.value}`.trim());
        } else {
          svg.setAttribute(attr.name, attr.value);
        }
      }
      el.replaceWith(svg);
    });
    if (allOk) return;
  }
  window.lucide.createIcons();
}

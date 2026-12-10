import { STORAGE_KEYS, WardrobeDB, debounce, renderIcons } from './db.js';
import {
  FALLBACK_COMBOS, CATEGORY_META, SOURCE_BADGE_PALETTES, AREA_RATIOS, ROLE_LABELS,
  rgbToHex, hexToRgb, rgbToLab, deltaE, labToLch, getWarmthScore, classifyComboStyle,
  formatCmyk, getContrastTextColor, getSwatchPrimaryName, shortenSourceLabel,
  normalizeCombo, getShoppingColorTerm
} from './color.js';
import {
  GeminiModelManager, normalizeAiCategory, normalizeAiMaterial, normalizeAiSeasons
} from './gemini.js';
import {
  encodeCanvasToOptimalDataUrl, renderCroppedSquare, extractDominantColorFromCanvas,
  generateGarmentSvgDataUrl
} from './image.js';
import {
  matchDistinctWardrobeToCombo, recommendMissingPiece as _recommendMissingPiece,
  openExternalShop
} from './radar.js';

function recommendMissingPiece(swatch, ownedPairs = []) {
  return _recommendMissingPiece(swatch, ownedPairs, state.prefs.season, state.wardrobe);
}

    const state = {
      combinations: [],
      swatches: [],
      sourcesMap: new Map(), // sourceKey -> { key, label, shortLabel, count, badgeClass }
      isFullDataset: false,
      wardrobe: [],
      activeTab: 'wardrobe',
      prefs: { undertone: 'all', season: 'all', source: 'all' },
      // 新增衣物暫存
      draftImageBase64: null,
      draftRgb: { r: 13, g: 43, b: 82 },
      draftMatchedSwatch: null,
      draftDeltaE: 0,
      editingItemId: null,
      lastDeleted: null,
      draftSourceEl: null,
      draftSourceW: 0,
      draftSourceH: 0,
      cropZoom: 1,
      cropEditorialFrame: false,
      batchQueue: [],
      sandboxIds: [],
      sandboxLastPayload: null,
      // 鏡頭串流控制
      cameraStream: null,
      cameraFacing: 'environment',
      // 晨間配搭狀態
      selectedAnchorId: null,
      activeStyleTab: 'harmonious',
      rotationOffsets: {},
      dictLimit: 36,
      activeShoppingCard: null,
      // 網購試襯暫存狀態
      tryonImageBase64: null,
      tryonRgb: { r: 150, g: 191, b: 230 },
      tryonMatchedSwatch: null,
      tryonDeltaE: 0,
      tryonTopMatches: [],
      // 新功能狀態：OOTD 日誌、收藏、天文台天氣、膠囊衣櫃、色票百科、數碼測色布、雜誌平鋪圖
      quickpickSubTab: 'match',
      dictSubTab: 'combos',
      ootdLogs: [],
      savedOutfits: [],
      hkoWeather: null,
      hkoDistrict: '香港天文台',
      swatchLimit: 60,
      drapingMode: 'compare',
      drapingWarmSwatch: null,
      drapingCoolSwatch: null,
      drapingSingleSwatch: null,
      lastMagazineDataUrl: null,
      lastMagazineFilename: 'outfit-flatlay.png'
    };

    function findNearestSwatch(lab) {
      const pool = state.prefs.source === 'all'
        ? state.swatches
        : state.swatches.filter(sw => sw.source === state.prefs.source);
      const searchPool = pool.length ? pool : state.swatches;
      if (!searchPool.length) return { swatch: null, distance: 999 };
      let best = searchPool[0];
      let minDist = Infinity;
      for (const sw of searchPool) {
        const d = deltaE(lab, sw.lab);
        if (d < minDist) { minDist = d; best = sw; }
      }
      return { swatch: best, distance: minDist };
    }

    function getActiveCombinations() {
      if (state.prefs.source === 'all') return state.combinations;
      return state.combinations.filter(c => c.source === state.prefs.source);
    }

    function getSourceBadgeHTML(sourceKey, customLabel) {
      const meta = state.sourcesMap.get(sourceKey);
      const cls = meta ? meta.badgeClass : SOURCE_BADGE_PALETTES[0];
      const text = customLabel || (meta ? meta.shortLabel : sourceKey);
      return `<span class="text-[10px] px-1.5 py-0.5 rounded border font-medium ${cls}">${text}</span>`;
    }

    // =========================================================================
    // 4. 多來源資料庫初始化、動態選單建構與合併匯入
    // =========================================================================
    function rebuildSourcesMetadata() {
      const map = new Map();
      let colorIdx = 0;
      for (const combo of state.combinations) {
        if (!map.has(combo.source)) {
          const badgeClass = (combo.source === 'wada' || combo.source === 'wada1')
            ? SOURCE_BADGE_PALETTES[0]
            : (combo.source === 'guozhise' || combo.source === 'gzs')
              ? SOURCE_BADGE_PALETTES[1]
              : SOURCE_BADGE_PALETTES[(colorIdx + 2) % SOURCE_BADGE_PALETTES.length];
          map.set(combo.source, {
            key: combo.source,
            label: combo.source_label,
            shortLabel: shortenSourceLabel(combo.source_label, combo.source),
            count: 0,
            badgeClass
          });
          colorIdx++;
        }
        map.get(combo.source).count++;
      }
      state.sourcesMap = map;

      // 動態更新頂部與圖鑑兩個來源下拉選單
      const optionsHTML = `<option value="all">全部圖鑑來源 (${state.combinations.length})</option>` +
        Array.from(map.values()).map(m => `<option value="${m.key}">${m.shortLabel} (${m.count})</option>`).join('');

      const globalSel = document.getElementById('global-source');
      const dictSel = document.getElementById('dict-filter-source');
      globalSel.innerHTML = optionsHTML;
      dictSel.innerHTML = optionsHTML;

      if (state.prefs.source !== 'all' && !map.has(state.prefs.source)) {
        state.prefs.source = 'all';
      }
      globalSel.value = state.prefs.source;
      dictSel.value = state.prefs.source;

      // 更新設定彈窗中的來源清單
      const summaryEl = document.getElementById('settings-sources-summary');
      if (summaryEl) {
        summaryEl.innerHTML = `<div class="font-medium text-ink mb-1">目前已載入 ${map.size} 個配色來源（共 ${state.combinations.length} 組・${state.swatches.length} 獨立色票）：</div>` +
          Array.from(map.values()).map(m => `<div class="flex justify-between"><span>• ${m.label} (<code class="font-mono">${m.key}</code>)</span><span class="font-mono">${m.count} 組</span></div>`).join('');
      }
    }

    function extractUniqueSwatches(combos) {
      const map = new Map();
      for (const combo of combos) {
        for (const c of combo.colors) {
          const uniqKey = `${c.source}::${c.swatch_id}`;
          if (!map.has(uniqKey)) {
            map.set(uniqKey, c);
          }
        }
      }
      return Array.from(map.values());
    }

    function setCombinationsData(rawCombos, isFull, loadNote) {
      state.combinations = rawCombos.map((c, i) => normalizeCombo(c, i));
      state.swatches = extractUniqueSwatches(state.combinations);
      state.isFullDataset = isFull;
      rebuildSourcesMetadata();

      const statusEl = document.getElementById('dataset-status');
      const bannerEl = document.getElementById('json-import-banner');
      const sourceBreakdown = Array.from(state.sourcesMap.values()).map(m => `${m.shortLabel} ${m.count}`).join(' + ');

      if (isFull) {
        statusEl.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-emerald-600"></span>已載入 ${state.combinations.length} 組（${sourceBreakdown}）・${state.swatches.length} 色票 (${loadNote})`;
        bannerEl.classList.add('hidden');
      } else {
        statusEl.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-amber-500"></span>預覽模式（${state.combinations.length} 組）— 請匯入完整 JSON 資料庫`;
        bannerEl.classList.remove('hidden');
      }

      updateDraftColorUI(state.draftRgb);
      renderAllViews();
    }

    function isSwatchArray(data) {
      return Array.isArray(data) && data.length > 0 && typeof data[0]?.hex === 'string' && !Array.isArray(data[0]?.colors) && !Array.isArray(data[0]?.swatch_ids);
    }

    function isNormalizedComboArray(data) {
      return Array.isArray(data) && data.length > 0 && Array.isArray(data[0]?.swatch_ids) && data[0].swatch_ids.length > 0;
    }

    function isEmbeddedComboArray(data) {
      return Array.isArray(data) && data.length > 0 && Array.isArray(data[0]?.colors) && data[0].colors.length > 0;
    }

    function isValidPaletteArray(data) {
      return isEmbeddedComboArray(data) || isNormalizedComboArray(data);
    }

    /** 將分離式 swatches.json + combinations.json 與傳統內嵌式 JSON 統一展開合併 */
    function resolveAndMergeDatasets(rawDatasets) {
      const swatchDict = new Map();

      // 1. 先收集所有獨立色票檔（swatches.json）
      for (const data of rawDatasets) {
        if (!isSwatchArray(data)) continue;
        for (const sw of data) {
          const rgb = sw.rgb || (sw.hex ? hexToRgb(sw.hex) : { r: 128, g: 128, b: 128 });
          const lab = sw.lab || rgbToLab(rgb.r, rgb.g, rgb.b);
          const normSw = { ...sw, rgb, lab };
          if (sw.id) swatchDict.set(String(sw.id), normSw);
          if (sw.source && sw.swatch_id) swatchDict.set(`${sw.source}:${sw.swatch_id}`, normSw);
          if (sw.swatch_id && !swatchDict.has(String(sw.swatch_id))) swatchDict.set(String(sw.swatch_id), normSw);
        }
      }

      // 2. 合併所有配色方案（支援 swatch_ids 外鍵關聯與傳統 colors 內嵌格式）
      const mergedMap = new Map();
      for (const data of rawDatasets) {
        if (isEmbeddedComboArray(data)) {
          for (let i = 0; i < data.length; i++) {
            const norm = normalizeCombo(data[i], i);
            mergedMap.set(`${norm.source}::${norm.id}`, norm);
          }
        } else if (isNormalizedComboArray(data)) {
          for (let i = 0; i < data.length; i++) {
            const item = data[i];
            const resolvedColors = item.swatch_ids
              .map(sid => swatchDict.get(String(sid)) || swatchDict.get(`${item.source}:${sid}`))
              .filter(Boolean);
            if (!resolvedColors.length) continue;
            const norm = normalizeCombo({ ...item, colors: resolvedColors }, i);
            mergedMap.set(`${norm.source}::${norm.id}`, norm);
          }
        }
      }
      return Array.from(mergedMap.values());
    }

    /** 動態掃描目前目錄內所有 .json 檔案（不寫死任何檔名）：支援伺服器目錄列表與 GitHub Pages API */
    async function discoverJsonUrlsInDirectory() {
      const urls = new Set();

      // 策略 1：嘗試讀取目前目錄的 HTTP Directory Listing（如 python http.server / Nginx / Apache / Live Server）
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        try {
          const res = await fetch('./');
          if (res.ok) {
            const contentType = res.headers.get('content-type') || '';
            const text = await res.text();
            if (contentType.includes('text/html') || text.includes('<a ')) {
              const doc = new DOMParser().parseFromString(text, 'text/html');
              doc.querySelectorAll('a[href]').forEach(a => {
                const href = a.getAttribute('href');
                if (href && /\.json(\?.*)?$/i.test(href) && !href.startsWith('http') && !href.includes('..')) {
                  urls.add(href);
                }
              });
            }
          }
        } catch (err) {}

        // 策略 2：透過 GitHub Contents API 自動列出同目錄所有 .json 檔（支援自訂網域 anon.hk 與 *.github.io）
        if (urls.size === 0) {
          try {
            const CUSTOM_REPO = 'awch2000-ai/colorwardrobe';
            const pathParts = location.pathname.split('/').filter(Boolean);
            const dirParts = [...pathParts];
            if (dirParts.length && dirParts[dirParts.length - 1].includes('.')) dirParts.pop();

            const repoName = CUSTOM_REPO.split('/')[1] || '';
            const customDirParts = (dirParts[0] === repoName) ? dirParts.slice(1) : dirParts;
            const apiCandidates = [
              `https://api.github.com/repos/${CUSTOM_REPO}/contents/${customDirParts.join('/')}`
            ];

            if (location.hostname.endsWith('.github.io')) {
              const owner = location.hostname.split('.')[0];
              if (pathParts.length > 0 && !pathParts[0].includes('.')) {
                const subDir = dirParts.slice(1).join('/');
                apiCandidates.push(`https://api.github.com/repos/${owner}/${pathParts[0]}/contents/${subDir}`);
              }
              apiCandidates.push(`https://api.github.com/repos/${owner}/${owner}.github.io/contents/${dirParts.join('/')}`);
            }

            for (const apiUrl of apiCandidates) {
              const apiRes = await fetch(apiUrl);
              if (!apiRes.ok) continue;
              const items = await apiRes.json();
              if (Array.isArray(items)) {
                items.forEach(item => {
                  if (item.type === 'file' && /\.json$/i.test(item.name)) {
                    urls.add(`./${item.name}`);
                  }
                });
                if (urls.size > 0) break;
              }
            }
          } catch (err) {}
        }
      }

      return Array.from(urls);
    }

    async function loadDataset() {
      // 1. 動態掃描同目錄內的所有 .json 檔案（自動識別色票檔與配色檔並關聯）
      const jsonUrls = await discoverJsonUrlsInDirectory();
      if (jsonUrls.length > 0) {
        const rawDatasets = [];
        let validFiles = 0;
        await Promise.all(jsonUrls.map(async (url) => {
          try {
            const r = await fetch(url);
            if (!r.ok) return;
            const data = await r.json();
            if (isSwatchArray(data) || isValidPaletteArray(data)) {
              rawDatasets.push(data);
              validFiles++;
            }
          } catch (e) {}
        }));

        const merged = resolveAndMergeDatasets(rawDatasets);
        if (merged.length > 0) {
          await WardrobeDB.set(STORAGE_KEYS.COMBOS_CACHE, merged);
          setCombinationsData(merged, true, `自動掃描 ${validFiles} 個 JSON`);
          return;
        }
      }

      // 2. 若目錄不可列出（或目前為離線狀態），改查 IndexedDB 本機快取
      try {
        const cached = await WardrobeDB.migrateFromLocalStorage(STORAGE_KEYS.COMBOS_CACHE);
        if (cached && isValidPaletteArray(cached)) {
          setCombinationsData(cached, true, 'IndexedDB 離線快取');
          return;
        }
      } catch (e) {}

      // 3. 退回預覽模式並顯示「掃描資料夾」橫幅
      setCombinationsData(FALLBACK_COMBOS, false, '預覽模式');
    }

    async function handleJsonFilesUpload(fileList, mode = 'replace') {
      const files = Array.from(fileList || []).filter(f => /\.json$/i.test(f.name));
      if (!files.length) {
        showToast('未在選取範圍內找到任何 .json 檔案');
        return;
      }

      const rawDatasets = [];
      let validFileCount = 0;

      for (const file of files) {
        try {
          const text = await file.text();
          const data = JSON.parse(text);
          if (isSwatchArray(data) || isValidPaletteArray(data)) {
            rawDatasets.push(data);
            validFileCount++;
          }
        } catch (e) {}
      }

      if (!rawDatasets.length) {
        showToast('找不到有效的色票或配色 JSON');
        return;
      }

      const datasetsToMerge = (mode === 'append' && state.combinations.length)
        ? [state.combinations, state.swatches, ...rawDatasets]
        : rawDatasets;

      const merged = resolveAndMergeDatasets(datasetsToMerge);
      if (!merged.length) {
        showToast('已讀取色票檔，請同時選取對應的配色方案 JSON（combinations.json）');
        return;
      }
      const savedCache = await WardrobeDB.set(STORAGE_KEYS.COMBOS_CACHE, merged);
      if (!savedCache) {
        console.warn('IndexedDB 寫入失敗，僅載入至記憶體');
      }

      setCombinationsData(merged, true, `已掃描 ${validFileCount} 個 JSON`);
      showToast(`已成功掃描並載入 ${validFileCount} 個 JSON 檔，共 ${merged.length} 組配色！`);
    }

    // =========================================================================
    // 5. 軌道 A：Canvas 取色 + 即時相機拍照（WebRTC + 原生相機）
    // =========================================================================
    const canvas = document.getElementById('garment-canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const loupe = document.getElementById('eyedropper-loupe');

    function drawSourceToGarmentCanvas(sourceEl, srcW, srcH, preserveCrop = false) {
      state.draftSourceEl = sourceEl;
      state.draftSourceW = srcW;
      state.draftSourceH = srcH;
      if (!preserveCrop) {
        state.cropZoom = 1;
        const zEl = document.getElementById('crop-zoom-range');
        if (zEl) zEl.value = '1';
      }
      state.draftImageBase64 = renderCroppedSquare(canvas, sourceEl, srcW, srcH, {
        size: 380,
        zoom: state.cropZoom,
        editorialFrame: state.cropEditorialFrame
      });
      document.getElementById('upload-placeholder').classList.add('hidden');
      document.getElementById('canvas-container').classList.remove('hidden');

      if (!preserveCrop) {
        const domRgb = extractDominantColorFromCanvas(canvas);
        updateDraftColorUI(domRgb);
      }
    }

    function refreshCropPreview() {
      if (!state.draftSourceEl) return;
      state.draftImageBase64 = renderCroppedSquare(canvas, state.draftSourceEl, state.draftSourceW, state.draftSourceH, {
        size: 380,
        zoom: state.cropZoom,
        editorialFrame: state.cropEditorialFrame
      });
    }

    function loadGarmentImageFile(file) {
      if (!file || !file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => drawSourceToGarmentCanvas(img, img.width, img.height);
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    }

    // ---- WebRTC 即時鏡頭拍照控制 ----
    function stopCameraStream() {
      if (state.cameraStream) {
        state.cameraStream.getTracks().forEach(t => t.stop());
        state.cameraStream = null;
      }
      const video = document.getElementById('camera-video');
      if (video) video.srcObject = null;
    }

    async function startCameraModal() {
      // 若瀏覽器完全不支援 mediaDevices，直接呼叫手機原生相機 input
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        document.getElementById('garment-camera-input').click();
        return;
      }

      const modal = document.getElementById('camera-modal');
      const video = document.getElementById('camera-video');
      const errMsg = document.getElementById('camera-error-msg');
      const captureBtn = document.getElementById('btn-capture-photo');

      modal.classList.remove('hidden');
      errMsg.classList.add('hidden');
      video.classList.remove('hidden');
      captureBtn.disabled = false;
      stopCameraStream();

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: state.cameraFacing }, width: { ideal: 1280 }, height: { ideal: 960 } },
          audio: false
        });
        state.cameraStream = stream;
        video.srcObject = stream;
      } catch (err) {
        // 鏡頭權限被拒或非安全上下文，顯示提示並允許一鍵切至原生相機
        video.classList.add('hidden');
        errMsg.classList.remove('hidden');
        captureBtn.disabled = true;
      }
      renderIcons(modal);
    }

    function captureFromCamera() {
      const video = document.getElementById('camera-video');
      if (!video || !video.videoWidth) {
        showToast('鏡頭尚未就緒，請稍候再試');
        return;
      }
      drawSourceToGarmentCanvas(video, video.videoWidth, video.videoHeight);
      stopCameraStream();
      document.getElementById('camera-modal').classList.add('hidden');
      showToast('已拍攝衣物照片並自動提取主色！');
    }

    function pickColorAtPointer(evt, commit) {
      const rect = canvas.getBoundingClientRect();
      const clientX = evt.touches ? evt.touches[0].clientX : evt.clientX;
      const clientY = evt.touches ? evt.touches[0].clientY : evt.clientY;
      const relX = clientX - rect.left;
      const relY = clientY - rect.top;

      if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) {
        loupe.style.display = 'none';
        return;
      }

      const x = Math.min(canvas.width - 1, Math.max(0, Math.floor((relX / rect.width) * canvas.width)));
      const y = Math.min(canvas.height - 1, Math.max(0, Math.floor((relY / rect.height) * canvas.height)));
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      const rgb = { r: pixel[0], g: pixel[1], b: pixel[2] };
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);

      loupe.style.display = 'flex';
      loupe.style.left = `${relX}px`;
      loupe.style.top = `${relY}px`;
      loupe.style.backgroundColor = hex;

      if (commit) {
        updateDraftColorUI(rgb);
        showToast(`已吸取色彩 ${hex}`);
      }
    }

    function updateDraftColorUI(rgb) {
      state.draftRgb = rgb;
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      const lab = rgbToLab(rgb.r, rgb.g, rgb.b);
      const { swatch, distance } = findNearestSwatch(lab);

      state.draftMatchedSwatch = swatch;
      state.draftDeltaE = distance;

      document.getElementById('extracted-swatch').style.backgroundColor = hex;
      document.getElementById('extracted-hex').textContent = hex;
      document.getElementById('extracted-lab').textContent = `L:${Math.round(lab.l)} a:${Math.round(lab.a)} b:${Math.round(lab.b)}`;
      document.getElementById('manual-color-picker').value = hex;

      if (swatch) {
        document.getElementById('matched-swatch').style.backgroundColor = swatch.hex;
        document.getElementById('matched-primary').textContent = getSwatchPrimaryName(swatch);
        document.getElementById('matched-en').textContent = swatch.name_en;
        document.getElementById('matched-cmyk').textContent = formatCmyk(swatch.cmyk);
        document.getElementById('matched-de').textContent = `ΔE₀₀ ${distance.toFixed(1)}`;
        const srcMeta = state.sourcesMap.get(swatch.source);
        document.getElementById('matched-source-tag').textContent = srcMeta ? srcMeta.shortLabel : shortenSourceLabel(swatch.source_label, swatch.source);
      }
    }

    function flashUpdatedField(el) {
      if (!el) return;
      el.classList.remove('ai-updated');
      void el.offsetWidth;
      el.classList.add('ai-updated');
    }

    async function analyzeGarmentWithGemini() {
      if (!state.draftImageBase64) {
        showToast('請先「開啟相機拍照」或「上傳衣物照片」，再點擊 AI 自動辨識');
        return;
      }
      const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (!apiKey) {
        showToast('請先於設定面板填入 Gemini API Key');
        document.getElementById('settings-modal').classList.remove('hidden');
        return;
      }

      const btn = document.getElementById('btn-ai-analyze');
      const origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> AI 辨識中...`;
      renderIcons(btn);

      const draftMime = state.draftImageBase64.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
      const base64Data = state.draftImageBase64.split(',')[1];
      const prompt = `你是一位專業時尚造型師與紡織色彩專家。請仔細觀察這張衣物圖片，排除背景干擾，全面辨識衣物的名稱、種類、布料肌理、適用季節與主色，並嚴格以純 JSON 格式回覆（不可包含任何 Markdown 標記）：
{
  "name": "具體且簡潔的繁體中文衣物名稱（例如：深藍雙排扣羊毛大衣、米白粗針織圓領冷衫）",
  "category": "必須嚴格從以下六項選一：外套、上衣、下身、連身/套裝、鞋履、配飾",
  "material": "必須嚴格從以下八項選一：棉、麻、針織、丹寧、皮革、絲綢、羊毛、其他",
  "seasons": ["根據衣物厚度與款式，從 春、夏、秋、冬 中選出 1 至 4 個適用季節"],
  "dominant_hex": "#RRGGBB 格式的衣物真實主色",
  "style_note": "20字以內的繁體中文材質肌理與版型觀察筆記"
}`;

      let resultJson = null;
      let usedModel = '';
      let lastError = null;

      try {
        const res = await GeminiModelManager.generateJson(apiKey, {
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: draftMime, data: base64Data } }
            ]
          }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
        });
        resultJson = res.data;
        usedModel = res.model;
      } catch (err) {
        lastError = err.message;
      }

      btn.disabled = false;
      btn.innerHTML = origHtml;
      renderIcons(btn);

      if (!resultJson) {
        showToast(`AI 辨識失敗：${lastError || '請檢查 API Key 或網路連線'}`);
        return;
      }

      // 全面套用 5 大辨識屬性並高亮回饋
      const nameInput = document.getElementById('garment-name');
      const catSelect = document.getElementById('garment-category');
      const matSelect = document.getElementById('garment-material');
      const seasonBox = document.getElementById('season-checkboxes');

      const finalName = resultJson.name || '未命名單品';
      const finalCat = normalizeAiCategory(resultJson.category);
      const finalMat = normalizeAiMaterial(resultJson.material);
      const finalSeasons = normalizeAiSeasons(resultJson.seasons);

      nameInput.value = finalName;
      catSelect.value = finalCat;
      matSelect.value = finalMat;
      seasonBox.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        cb.checked = finalSeasons.includes(cb.value);
      });

      if (resultJson.dominant_hex && /^#[0-9A-Fa-f]{6}$/.test(resultJson.dominant_hex)) {
        updateDraftColorUI(hexToRgb(resultJson.dominant_hex));
      }

      [nameInput, catSelect, matSelect, seasonBox].forEach(flashUpdatedField);

      const banner = document.getElementById('ai-result-banner');
      document.getElementById('ai-result-summary').textContent =
        `名稱：${finalName} ｜ 種類：${finalCat} ｜ 肌理：${finalMat} ｜ 適用季節：${finalSeasons.join('、')}` +
        (resultJson.style_note ? `（${resultJson.style_note}）` : '');
      banner.classList.remove('hidden');
      renderIcons(banner);
      showToast(`AI (${usedModel}) 已完整辨識名稱、種類、肌理、季節與主色！`);
    }

    // =========================================================================
    // 7. 示範衣櫃生成與衣櫃 CRUD
    // =========================================================================
    function loadDemoWardrobe() {
      const demos = [
        { name: '深縹羊毛大衣', category: '外套', material: '羊毛', seasons: ['秋', '冬'], hex: '#0D2B52' },
        { name: '白茶粗針織冷衫', category: '上衣', material: '針織', seasons: ['春', '秋', '冬'], hex: '#EBD999' },
        { name: '焦茶燈芯絨長褲', category: '下身', material: '棉', seasons: ['秋', '冬'], hex: '#362304' },
        { name: '天青牛津恤衫', category: '上衣', material: '棉', seasons: ['春', '夏', '秋'], hex: '#C3E0E7' },
        { name: '海松色工裝外套', category: '外套', material: '棉', seasons: ['春', '秋'], hex: '#405416' },
        { name: '茜色皮革斜揹袋', category: '配飾', material: '皮革', seasons: ['春', '夏', '秋', '冬'], hex: '#BF3B53' },
        { name: '石板色直筒西褲', category: '下身', material: '羊毛', seasons: ['春', '秋', '冬'], hex: '#1B3644' },
        { name: '銀鼠極簡帆布鞋', category: '鞋履', material: '棉', seasons: ['春', '夏', '秋'], hex: '#B5D1CC' }
      ];

      const newItems = demos.map((d, i) => {
        const rgb = hexToRgb(d.hex);
        const lab = rgbToLab(rgb.r, rgb.g, rgb.b);
        const { swatch, distance } = findNearestSwatch(lab);
        return {
          id: 'demo_' + Date.now() + '_' + i,
          name: d.name,
          category: d.category,
          material: d.material,
          seasons: d.seasons,
          image: generateGarmentSvgDataUrl(d.category, d.hex),
          rgb, hex: d.hex, lab,
          swatch: swatch || { swatch_id: '000', source: 'custom', source_label: '自訂色票', name_en: 'Custom', name_jp: null, name_zh: null, category: 'Achromatic', hex: d.hex, rgb, cmyk: { c:0,m:0,y:0,k:0 }, lab },
          deltaE: Number(distance.toFixed(1))
        };
      });

      state.wardrobe = [...newItems, ...state.wardrobe];
      saveWardrobe();
      renderAllViews();
      showToast('已成功載入 8 件示範衣物！');
    }

    async function saveWardrobe() {
      const ok = await WardrobeDB.set(STORAGE_KEYS.WARDROBE, state.wardrobe);
      if (!ok) {
        showToast('本機儲存空間不足，建議先匯出備份並清理舊資料');
      }
    }

    async function loadWardrobe() {
      try {
        const data = await WardrobeDB.migrateFromLocalStorage(STORAGE_KEYS.WARDROBE);
        state.wardrobe = Array.isArray(data) ? data : [];
      } catch (e) {
        state.wardrobe = [];
      }
    }

    function getSeasonFilteredWardrobe() {
      if (state.prefs.season === 'all') return state.wardrobe;
      return state.wardrobe.filter(item => item.seasons.includes(state.prefs.season));
    }

    // =========================================================================
    // 8. 畫面渲染：模組 1（我的衣櫃）
    // =========================================================================
    function renderWardrobe() {
      const grid = document.getElementById('wardrobe-grid');
      const catFilter = document.getElementById('filter-wardrobe-cat').value;
      const colorFilter = document.getElementById('filter-wardrobe-color').value;
      const seasonList = getSeasonFilteredWardrobe();

      document.getElementById('wardrobe-count-badge').textContent = `${seasonList.length} 件`;

      const distBar = document.getElementById('color-dist-bar');
      const distLegend = document.getElementById('color-dist-legend');
      const counts = { Red: 0, Yellow: 0, Green: 0, Blue: 0, Violet: 0, Achromatic: 0 };
      seasonList.forEach(item => {
        const c = item.swatch?.category || 'Achromatic';
        if (counts[c] !== undefined) counts[c]++;
      });

      distBar.innerHTML = '';
      distLegend.innerHTML = '';
      if (seasonList.length > 0) {
        Object.entries(counts).forEach(([cat, cnt]) => {
          if (cnt === 0) return;
          const pct = ((cnt / seasonList.length) * 100).toFixed(1);
          distBar.innerHTML += `<div style="width:${pct}%; background-color:${CATEGORY_META[cat].color}" title="${CATEGORY_META[cat].label}: ${cnt}件 (${pct}%)"></div>`;
          distLegend.innerHTML += `<span class="inline-flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background:${CATEGORY_META[cat].color}"></span>${CATEGORY_META[cat].label} ${cnt}</span>`;
        });
      } else {
        distLegend.innerHTML = `<span>尚未有衣物資料</span>`;
      }

      const sortMode = document.getElementById('filter-wardrobe-sort')?.value || 'newest';
      const searchQ = (document.getElementById('filter-wardrobe-search')?.value || '').trim().toLowerCase();
      const filtered = seasonList.filter(item => {
        if (catFilter !== 'all' && item.category !== catFilter) return false;
        if (colorFilter !== 'all' && item.swatch?.category !== colorFilter) return false;
        if (searchQ) {
          const hit = (item.name || '').toLowerCase().includes(searchQ) ||
                      (item.material || '').toLowerCase().includes(searchQ) ||
                      (getSwatchPrimaryName(item.swatch) || '').toLowerCase().includes(searchQ) ||
                      (item.swatch?.name_en || '').toLowerCase().includes(searchQ);
          if (!hit) return false;
        }
        return true;
      });
      if (sortMode === 'most-worn') {
        filtered.sort((a, b) => (b.wearCount || 0) - (a.wearCount || 0));
      } else if (sortMode === 'cold-palace') {
        filtered.sort((a, b) => (a.wearCount || 0) - (b.wearCount || 0));
      }

      if (filtered.length === 0) {
        grid.innerHTML = `
          <div class="col-span-full editorial-card rounded-xl p-8 text-center space-y-2">
            <p class="font-serif font-bold text-sm text-ink">目前沒有符合條件的衣物</p>
            <p class="text-xs text-ink-muted">請在左側拍攝或上傳您的衣服，或點擊右上方「載入 8 件示範衣物」快速體驗。</p>
          </div>`;
        return;
      }

      grid.innerHTML = filtered.map(item => {
        const sw = item.swatch;
        const primary = getSwatchPrimaryName(sw);
        const srcShort = shortenSourceLabel(sw.source_label, sw.source);
        return `
          <div class="editorial-card rounded-xl overflow-hidden flex flex-col group">
            <div class="relative aspect-square bg-washi overflow-hidden">
              <img src="${item.image}" alt="${item.name}" loading="lazy" decoding="async" class="w-full h-full object-cover" />
              <div class="absolute top-2 left-2 px-2 py-0.5 rounded bg-white/90 backdrop-blur text-[10px] font-medium text-ink shadow-xs">
                ${item.category}
              </div>
              <div class="absolute top-2 right-2 flex items-center gap-1 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition">
                <button onclick="startEditGarment('${item.id}')" class="p-1.5 rounded-full bg-white/90 text-ink-muted hover:text-accent-indigo shadow-xs" title="編輯單品">
                  <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
                </button>
                <button onclick="deleteGarment('${item.id}')" class="p-1.5 rounded-full bg-white/90 text-ink-muted hover:text-red-700 shadow-xs" title="刪除">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              </div>
              <button onclick="jumpToQuickPick('${item.id}')" class="absolute bottom-2 right-2 px-2.5 py-1 rounded-md bg-ink/90 hover:bg-ink text-white text-[10px] font-medium opacity-90 group-hover:opacity-100 transition flex items-center gap-1 shadow-sm">
                <i data-lucide="sparkles" class="w-3 h-3"></i> 配搭
              </button>
            </div>
            <div class="p-3 space-y-2 flex-1 flex flex-col justify-between">
              <div>
                <div class="font-medium text-xs text-ink truncate" title="${item.name}">${item.name}</div>
                <div class="flex items-center justify-between gap-1 text-[10px] text-ink-muted mt-0.5">
                  <span class="truncate">${item.material}・${item.seasons.join('/')}</span>
                  <span class="shrink-0 font-mono text-[9px] px-1.5 py-0.2 rounded ${(item.wearCount || 0) === 0 ? 'bg-sky-50 text-sky-700' : 'bg-warm-surface text-ink-muted'}" title="累積穿著次數與單次穿著成本">${item.price > 0 ? ((item.wearCount || 0) > 0 ? `HK$${Math.round(item.price / item.wearCount)}/次 · ` : `HK$${item.price} · `) : ''}著過 ${item.wearCount || 0} 次</span>
                </div>
              </div>
              <div class="flex items-center gap-2 pt-2 border-t border-warm-border/70">
                <span class="w-5 h-5 rounded border border-black/10 shrink-0" style="background:${sw.hex}"></span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-baseline justify-between gap-1 truncate">
                    <span class="font-serif font-bold text-[11px] text-ink truncate">${primary}</span>
                    <span class="text-[9px] text-ink-muted shrink-0">${srcShort}</span>
                  </div>
                  <div class="font-mono text-[9px] text-ink-muted truncate">${sw.hex} · ${formatCmyk(sw.cmyk)}</div>
                </div>
              </div>
            </div>
          </div>`;
      }).join('');
      renderIcons(grid);
    }

    window.deleteGarment = function(id) {
      const idx = state.wardrobe.findIndex(i => i.id === id);
      if (idx === -1) return;
      const [removed] = state.wardrobe.splice(idx, 1);
      state.lastDeleted = { item: removed, index: idx };
      if (state.selectedAnchorId === id) state.selectedAnchorId = null;
      if (state.editingItemId === id) cancelEditGarment();
      saveWardrobe();
      renderAllViews();
      showToast(`已移除「${removed.name}」`, {
        label: '復原',
        duration: 5000,
        onClick: () => {
          if (!state.lastDeleted) return;
          const { item, index } = state.lastDeleted;
          state.wardrobe.splice(Math.min(index, state.wardrobe.length), 0, item);
          state.lastDeleted = null;
          saveWardrobe();
          renderAllViews();
          showToast(`已復原「${item.name}」`);
        }
      });
    };

    window.startEditGarment = function(id) {
      const item = state.wardrobe.find(i => i.id === id);
      if (!item) return;
      state.editingItemId = id;

      document.getElementById('garment-form-title').querySelector('span').textContent = '編輯衣櫃單品';
      document.getElementById('garment-form-subtitle').textContent = `正在修改：${item.name}（可直接改名、種類、季節或重新取色）`;
      document.getElementById('btn-cancel-edit').classList.remove('hidden');
      const submitBtn = document.getElementById('btn-submit-garment');
      submitBtn.innerHTML = `<i data-lucide="save" class="w-4 h-4"></i><span>儲存變更</span>`;

      openGarmentDrawer();
      document.getElementById('garment-name').value = item.name;
      const priceEl = document.getElementById('garment-price');
      if (priceEl) priceEl.value = item.price > 0 ? item.price : '';
      document.getElementById('garment-category').value = item.category;
      document.getElementById('garment-material').value = item.material;
      document.querySelectorAll('#season-checkboxes input[type="checkbox"]').forEach(cb => {
        cb.checked = (item.seasons || []).includes(cb.value);
      });

      updateDraftColorUI(item.rgb || hexToRgb(item.hex));

      // 載入原圖至預覽（若為真實相片）
      if (item.image && !item.image.startsWith('data:image/svg+xml')) {
        const img = new Image();
        img.onload = () => {
          const maxDim = 360;
          let w = img.width, h = img.height;
          if (w > h && w > maxDim) { h = Math.round(h * maxDim / w); w = maxDim; }
          else if (h >= w && h > maxDim) { w = Math.round(w * maxDim / h); h = maxDim; }
          canvas.width = w; canvas.height = h;
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          state.draftImageBase64 = item.image;
          document.getElementById('upload-placeholder').classList.add('hidden');
          document.getElementById('canvas-container').classList.remove('hidden');
        };
        img.src = item.image;
      } else {
        state.draftImageBase64 = null;
        document.getElementById('canvas-container').classList.add('hidden');
        document.getElementById('upload-placeholder').classList.remove('hidden');
      }

      renderIcons(submitBtn);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast(`已載入「${item.name}」進入編輯模式`);
    };

    function cancelEditGarment() {
      state.editingItemId = null;
      document.getElementById('garment-form-title').querySelector('span').textContent = '新增衣櫃單品';
      document.getElementById('garment-form-subtitle').textContent = '支援即時拍照、吸管取色與 AI 全屬性辨識';
      document.getElementById('btn-cancel-edit').classList.add('hidden');
      const submitBtn = document.getElementById('btn-submit-garment');
      submitBtn.innerHTML = `<i data-lucide="plus" class="w-4 h-4"></i><span>存入智能衣櫃</span>`;
      document.getElementById('garment-form').reset();
      const priceEl = document.getElementById('garment-price');
      if (priceEl) priceEl.value = '';
      document.getElementById('btn-clear-image').click();
      closeGarmentDrawer();
      renderIcons(submitBtn);
    }

    function openGarmentDrawer() {
      const drawer = document.getElementById('garment-form-drawer');
      if (drawer && window.innerWidth < 1024) {
        drawer.classList.add('mobile-sheet-open');
        renderIcons(drawer);
      }
    }

    function closeGarmentDrawer() {
      const drawer = document.getElementById('garment-form-drawer');
      if (drawer) drawer.classList.remove('mobile-sheet-open');
    }

    window.jumpToQuickPick = function(id) {
      state.selectedAnchorId = id;
      switchTab('quickpick');
    };

    // =========================================================================
    // 9. 畫面渲染：模組 2 & 3（晨間配搭 + 面積比例模擬器）
    // =========================================================================
    function renderQuickPick() {
      const items = getSeasonFilteredWardrobe();
      const selector = document.getElementById('anchor-selector');
      const resultsWrap = document.getElementById('quickpick-results-wrapper');
      const emptyWrap = document.getElementById('quickpick-empty');

      const undertoneHint = document.getElementById('undertone-hint');
      if (state.prefs.undertone === 'warm') {
        undertoneHint.innerHTML = `<span class="text-amber-700 font-medium">暖調優先：</span>自動將暖色票配置於上衣／外套（靠近臉部）`;
      } else if (state.prefs.undertone === 'cool') {
        undertoneHint.innerHTML = `<span class="text-sky-800 font-medium">冷調優先：</span>自動將冷色票配置於上衣／外套（靠近臉部）`;
      } else {
        undertoneHint.textContent = `個人色彩：不限（可在右上角設定暖／冷膚色加權）`;
      }

      if (items.length === 0) {
        selector.innerHTML = `<p class="text-xs text-ink-muted py-2">目前季節下沒有衣物單品。</p>`;
        resultsWrap.classList.add('hidden');
        emptyWrap.classList.remove('hidden');
        return;
      }

      if (!state.selectedAnchorId || !items.some(i => i.id === state.selectedAnchorId)) {
        state.selectedAnchorId = items[0].id;
      }

      selector.innerHTML = items.map(item => {
        const active = item.id === state.selectedAnchorId;
        return `
          <button onclick="selectAnchor('${item.id}')" class="shrink-0 w-28 rounded-xl p-2 border text-left transition ${active ? 'border-ink bg-white ring-2 ring-ink/15 shadow-sm' : 'border-warm-border bg-washi hover:bg-white'}">
            <div class="aspect-square rounded-lg overflow-hidden bg-warm-surface mb-1.5 relative">
              <img src="${item.image}" loading="lazy" decoding="async" class="w-full h-full object-cover" />
              <span class="absolute bottom-1 right-1 w-3.5 h-3.5 rounded-full border border-white shadow-xs" style="background:${item.swatch.hex}"></span>
            </div>
            <div class="text-[11px] font-medium truncate text-ink">${item.name}</div>
            <div class="text-[10px] text-ink-muted truncate">${getSwatchPrimaryName(item.swatch)}</div>
          </button>`;
      }).join('');

      const anchor = items.find(i => i.id === state.selectedAnchorId);
      if (!anchor) return;

      resultsWrap.classList.remove('hidden');
      emptyWrap.classList.add('hidden');

      const qpCacheKey = `${anchor.id}|${anchor.hex}|${state.prefs.source}|${state.combinations.length}`;
      let grouped;
      if (state._qpCache && state._qpCache.key === qpCacheKey) {
        grouped = state._qpCache.grouped;
      } else {
        const matchedCombos = [];
        for (const combo of getActiveCombinations()) {
          let bestIdx = -1;
          let minDist = Infinity;
          for (let idx = 0; idx < combo.colors.length; idx++) {
            const c = combo.colors[idx];
            const d = (c.swatch_id === anchor.swatch.swatch_id && c.source === anchor.swatch.source) ? 0 : deltaE(anchor.lab, c.lab);
            if (d < minDist) { minDist = d; bestIdx = idx; }
          }
          if (minDist < 12.5) {
            matchedCombos.push({
              combo,
              anchorColorIdx: bestIdx,
              anchorDist: minDist,
              style: classifyComboStyle(combo.colors)
            });
          }
        }
        grouped = {
          harmonious: matchedCombos.filter(m => m.style === 'harmonious'),
          soft: matchedCombos.filter(m => m.style === 'soft'),
          bold: matchedCombos.filter(m => m.style === 'bold')
        };
        state._qpCache = { key: qpCacheKey, grouped };
      }

      document.querySelectorAll('.style-tab-btn').forEach(btn => {
        const st = btn.dataset.style;
        btn.querySelector('.style-count').textContent = `(${grouped[st].length})`;
        if (st === state.activeStyleTab) {
          btn.classList.add('bg-ink', 'text-white');
          btn.classList.remove('text-ink-muted', 'hover:text-ink');
        } else {
          btn.classList.remove('bg-ink', 'text-white');
          btn.classList.add('text-ink-muted', 'hover:text-ink');
        }
      });

      const list = grouped[state.activeStyleTab].slice(0, 12);
      const cardsEl = document.getElementById('quickpick-cards');

      if (list.length === 0) {
        cardsEl.innerHTML = `
          <div class="col-span-full editorial-card rounded-xl p-8 text-center text-xs text-ink-muted">
            此單品在目前篩選條件下暫無匹配方案，請切換其他風格分頁或「全部圖鑑來源」。
          </div>`;
        return;
      }

      window.__quickpickRendered = [];
      cardsEl.innerHTML = list.map((entry, idx) => buildOutfitCardHTML(entry, anchor, items, idx)).join('');
      renderIcons(cardsEl);
    }

    function buildOutfitCardHTML(entry, anchor, wardrobeItems, cardIdx = 0) {
      const { combo } = entry;
      const n = combo.colors.length;
      const offset = state.rotationOffsets[combo.id] || 0;

      const rotatedColors = combo.colors.map((_, i) => combo.colors[(i + offset) % n]);
      const ratios = AREA_RATIOS[n] || [50, 50];
      const roleNames = ROLE_LABELS[n] || [];

      let faceFriendlyIdx = 0;
      if (state.prefs.undertone !== 'all') {
        let bestScore = -Infinity;
        rotatedColors.forEach((c, idx) => {
          const w = getWarmthScore(c.lab);
          const score = state.prefs.undertone === 'warm' ? w : -w;
          if (score > bestScore) { bestScore = score; faceFriendlyIdx = idx; }
        });
      }

      const usedItemIds = new Set([anchor.id]);
      const usedCategories = new Set([anchor.category]);

      let anchorSlotIdx = 0;
      let bestAnchorD = Infinity;
      rotatedColors.forEach((c, idx) => {
        const d = deltaE(anchor.lab, c.lab);
        if (d < bestAnchorD) { bestAnchorD = d; anchorSlotIdx = idx; }
      });

      const slotMatches = rotatedColors.map((c, idx) => {
        if (idx === anchorSlotIdx) {
          return { color: c, ratio: ratios[idx], role: roleNames[idx], item: anchor, isAnchor: true, dist: bestAnchorD };
        }
        const isNearFacePreferred = (state.prefs.undertone !== 'all' && idx === faceFriendlyIdx);
        const preferredCats = idx === 0
          ? (isNearFacePreferred ? ['外套', '上衣', '連身/套裝'] : ['下身', '外套', '連身/套裝'])
          : (idx === n - 1 && n >= 3 ? ['配飾', '鞋履', '上衣'] : (isNearFacePreferred ? ['上衣', '外套'] : ['上衣', '下身', '鞋履']));

        let bestItem = null;
        let bestScore = Infinity;
        for (const wItem of wardrobeItems) {
          if (usedItemIds.has(wItem.id)) continue;
          const d = deltaE(wItem.lab, c.lab);
          if (d > 17) continue;
          const total = d + (usedCategories.has(wItem.category) ? 10 : 0) + (preferredCats.includes(wItem.category) ? -4 : 0);
          if (total < bestScore) { bestScore = total; bestItem = wItem; }
        }
        if (bestItem) {
          usedItemIds.add(bestItem.id);
          usedCategories.add(bestItem.category);
        }
        return {
          color: c, ratio: ratios[idx], role: roleNames[idx], item: bestItem, isAnchor: false,
          faceTag: isNearFacePreferred ? (state.prefs.undertone === 'warm' ? '適合暖膚上身' : '適合冷膚上身') : null
        };
      });

      const areaBarHTML = slotMatches.map(s => `
        <div style="width:${s.ratio}%; background-color:${s.color.hex}; color:${getContrastTextColor(s.color.hex)}" class="h-9 flex flex-col items-center justify-center text-[10px] font-mono font-semibold transition-all duration-300 px-1 truncate" title="${getSwatchPrimaryName(s.color)} ${s.color.name_en} (${s.ratio}%)">
          <span>${s.ratio}%</span>
        </div>`).join('');

      const slotsHTML = slotMatches.map(s => {
        const sw = s.color;
        const primary = getSwatchPrimaryName(sw);
        if (s.item) {
          return `
            <div class="rounded-lg border ${s.isAnchor ? 'border-ink bg-washi/60' : 'border-warm-border bg-white'} p-2 flex items-center gap-2.5">
              <img src="${s.item.image}" loading="lazy" decoding="async" class="w-11 h-11 rounded-md object-cover border border-warm-border shrink-0" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1">
                  <span class="text-[10px] px-1.5 py-0.2 rounded bg-warm-surface text-ink-muted">${s.ratio}%</span>
                  ${s.isAnchor ? `<span class="text-[9px] px-1 rounded bg-ink text-white">核心</span>` : ''}
                  ${s.faceTag ? `<span class="text-[9px] px-1 rounded bg-amber-100 text-amber-900">${s.faceTag}</span>` : ''}
                </div>
                <div class="text-xs font-medium text-ink truncate mt-0.5">${s.item.name}</div>
                <div class="text-[10px] text-ink-muted truncate flex items-center gap-1">
                  <span class="inline-block w-2.5 h-2.5 rounded-xs border border-black/10" style="background:${sw.hex}"></span>
                  <span class="font-serif font-bold text-ink">${primary}</span>
                  <span class="truncate">${sw.name_en !== primary ? sw.name_en : ''}</span>
                </div>
              </div>
            </div>`;
        } else {
          return `
            <div class="rounded-lg border border-dashed border-warm-border bg-washi/40 p-2 flex items-center gap-2.5">
              <div class="w-11 h-11 rounded-md border border-black/10 shrink-0 flex items-center justify-center text-[10px] font-mono" style="background:${sw.hex}; color:${getContrastTextColor(sw.hex)}">
                ${s.ratio}%
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-[10px] text-accent-vermilion font-medium">衣櫃缺件</span>
                  <button type="button" onclick="openDirectShopCard('${combo.id}', '${sw.swatch_id}', '${anchor.id}')" class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-warm-border hover:bg-ink hover:text-white text-ink transition">去搵款</button>
                </div>
                <div class="text-xs font-medium text-ink truncate"><span class="font-serif font-bold">${primary}</span> <span class="text-[11px] text-ink-muted">${sw.name_en !== primary ? sw.name_en : ''}</span></div>
                <div class="font-mono text-[10px] text-ink-muted">${sw.hex}</div>
              </div>
            </div>`;
        }
      }).join('');

      const outfitPayload = {
        comboId: combo.id,
        source: combo.source,
        source_label: combo.source_label,
        name: combo.name,
        description: combo.description,
        colors: rotatedColors,
        ratios,
        slots: slotMatches.map(s => ({
          ratio: s.ratio,
          color: s.color,
          itemId: s.item?.id || null,
          itemName: s.item?.name || null,
          itemCategory: s.item?.category || null,
          itemImage: s.item?.image || null
        }))
      };
      if (window.__quickpickRendered) window.__quickpickRendered[cardIdx] = outfitPayload;
      const isSaved = state.savedOutfits.some(o => o.comboId === combo.id && o.slots.map(x => x.itemId).join(',') === outfitPayload.slots.map(x => x.itemId).join(','));

      return `
        <div class="editorial-card rounded-xl p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-ink text-white">${combo.id}</span>
                ${getSourceBadgeHTML(combo.source)}
                <span class="text-[11px] text-ink-muted">${combo.color_count} 色</span>
              </div>
              <h3 class="font-serif font-bold text-sm text-ink truncate" title="${combo.name}">${combo.name}</h3>
            </div>
            <button onclick="rotateComboRoles('${combo.id}')" class="shrink-0 inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-md bg-washi border border-warm-border hover:bg-warm-surface text-ink font-medium transition">
              <i data-lucide="refresh-cw" class="w-3 h-3"></i>
              輪換主輔色
            </button>
          </div>

          <div class="rounded-lg overflow-hidden flex border border-black/10 shadow-xs">
            ${areaBarHTML}
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            ${slotsHTML}
          </div>

          <p class="text-[11px] text-ink-muted bg-washi rounded-lg px-3 py-2 border border-warm-border/70 leading-relaxed">
            <span class="font-serif font-bold text-ink mr-1">簡介｜</span>${combo.description}
          </p>

          <!-- 互動操作列：今日著呢套 / 收藏 / 匯出雜誌風平鋪圖 -->
          <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-warm-border/70">
            <button type="button" onclick="logQuickPickOotd(${cardIdx})" class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink hover:bg-neutral-800 text-white text-xs font-medium transition">
              <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i>
              今日著呢套
            </button>
            <button type="button" onclick="toggleSaveQuickPickOutfit(${cardIdx})" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-medium transition ${isSaved ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-white border-warm-border hover:bg-warm-surface text-ink'}">
              <i data-lucide="bookmark" class="w-3.5 h-3.5"></i>
              ${isSaved ? '已收藏' : '收藏'}
            </button>
            <button type="button" onclick="exportQuickPickMagazine(${cardIdx})" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-washi border border-warm-border hover:bg-warm-surface text-ink text-xs font-medium transition" title="匯出 IG Story / WhatsApp 雜誌風平鋪圖">
              <i data-lucide="image" class="w-3.5 h-3.5"></i>
              雜誌平鋪圖
            </button>
          </div>
        </div>`;
    }

    window.selectAnchor = function(id) { state.selectedAnchorId = id; renderQuickPick(); };
    window.rotateComboRoles = function(comboId) {
      state.rotationOffsets[comboId] = (state.rotationOffsets[comboId] || 0) + 1;
      renderQuickPick();
    };

    // =========================================================================
    // 10. 畫面渲染：模組 4（缺件採購雷達 + 購物色卡生成）
    // =========================================================================
    function renderRadar() {
      const items = getSeasonFilteredWardrobe();
      const listEl = document.getElementById('radar-list');
      const summaryEl = document.getElementById('radar-summary');

      if (items.length < 2) {
        summaryEl.textContent = '至少需要 2 件衣物';
        listEl.innerHTML = `
          <div class="col-span-full editorial-card rounded-xl p-10 text-center space-y-2">
            <p class="font-serif font-bold text-sm">衣櫃單品不足，尚未啟動採購雷達</p>
            <p class="text-xs text-ink-muted">請先於「我的衣櫃」新增至少 2 件衣服，或點擊「載入 8 件示範衣物」。</p>
          </div>`;
        return;
      }

      const radarSig = `${state.prefs.source}|${state.prefs.season}|${state.combinations.length}|${items.map(i => `${i.id}:${i.hex}:${i.category}`).join(',')}`;
      let enriched;
      if (state._radarCache && state._radarCache.key === radarSig) {
        enriched = state._radarCache.enriched;
      } else {
        const missingMap = new Map();
        for (const combo of getActiveCombinations()) {
          if (combo.color_count < 3) continue;
          const { ownedPairs, missingColors } = matchDistinctWardrobeToCombo(combo.colors, items, 12.5);

          if (missingColors.length === 1 && ownedPairs.length === combo.color_count - 1) {
            const miss = missingColors[0];
            const key = `${miss.source}::${miss.swatch_id}`;
            const entry = missingMap.get(key) || { swatch: miss, unlocks: [] };
            entry.unlocks.push({ comboId: combo.id, comboName: combo.name, colorCount: combo.color_count, ownedPairs });
            missingMap.set(key, entry);
          }
        }
        enriched = Array.from(missingMap.values())
          .sort((a, b) => b.unlocks.length - a.unlocks.length)
          .map(entry => {
            const rec = recommendMissingPiece(entry.swatch, entry.unlocks[0]?.ownedPairs || []);
            return { ...entry, rec, selectedKeyword: rec.searchKeyword };
          });
        state._radarCache = { key: radarSig, enriched };
      }

      const targetFilter = document.getElementById('filter-radar-target')?.value || 'all';

      const ranked = targetFilter === 'all'
        ? enriched
        : enriched.filter(e => e.rec.targetCategory === targetFilter);

      summaryEl.textContent = targetFilter === 'all'
        ? `發現 ${ranked.length} 種高潛力缺件色`
        : `缺${targetFilter}：${ranked.length} 種推薦`;

      if (ranked.length === 0) {
        listEl.innerHTML = `
          <div class="col-span-full editorial-card rounded-xl p-10 text-center space-y-2">
            <p class="font-serif font-bold text-sm">暫未偵測到符合條件的 N-1 缺件組合</p>
            <p class="text-xs text-ink-muted">建議切換「全部建議部位」、「全部圖鑑來源」或新增更多不同色系的衣物。</p>
          </div>`;
        return;
      }

      window.__radarData = ranked;

      listEl.innerHTML = ranked.slice(0, 20).map((entry, idx) => {
        const sw = entry.swatch;
        const rec = entry.rec;
        const primary = getSwatchPrimaryName(sw);
        const sample = entry.unlocks[0];
        const comboNames = entry.unlocks.slice(0, 3).map(u => `${u.comboId} ${u.comboName}`).join(' ／ ');
        const ownedText = sample.ownedPairs.map(p => `【${getSwatchPrimaryName(p.color)}】${p.item.name}（${p.item.category}）`).join(' 與 ');

        return `
          <div class="editorial-card rounded-xl p-4 flex flex-col justify-between gap-3.5">
            <div class="flex gap-3.5">
              <div class="w-20 h-24 rounded-lg border border-black/10 shrink-0 flex flex-col justify-between p-2 shadow-xs" style="background:${sw.hex}; color:${getContrastTextColor(sw.hex)}">
                <span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-black/20 backdrop-blur-xs self-start">缺${rec.targetCategory}</span>
                <span class="font-mono text-[10px] font-bold">${sw.hex}</span>
              </div>
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <div class="truncate">
                    <span class="font-serif font-bold text-base text-ink mr-1">${primary}</span>
                    <span class="text-xs font-medium text-ink-muted">${sw.name_en !== primary ? sw.name_en : ''}</span>
                  </div>
                  <span class="shrink-0 text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold">可解鎖 ${entry.unlocks.length} 套</span>
                </div>
                <div class="flex items-center gap-1.5 flex-wrap">
                  ${getSourceBadgeHTML(sw.source)}
                  <span class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-accent-indigo border border-indigo-200 font-medium">建議補購：${rec.targetCategory}（${rec.primaryItems.slice(0, 2).join('／')}）</span>
                  <span class="font-mono text-[10px] text-ink-muted">${formatCmyk(sw.cmyk)}</span>
                </div>
                <p class="text-xs text-ink leading-relaxed">
                  你已有 ${ownedText}，${rec.actionPhrase}，即可解鎖 <span class="font-medium">${comboNames}</span>。
                </p>
              </div>
            </div>

            <!-- 所見即所得：可點選的具體網購搜尋關鍵字 -->
            <div class="bg-washi rounded-lg px-2.5 py-2 border border-warm-border/80 space-y-1.5">
              <div class="text-[10px] text-ink-muted flex items-center gap-1">
                <i data-lucide="search" class="w-3 h-3"></i>
                點擊切換搜尋詞（拼多多／淘寶將直接搜尋選中項目）：
              </div>
              <div class="flex flex-wrap gap-1.5" id="radar-chips-${idx}">
                ${rec.keywords.slice(0, 3).map((kw, kIdx) => `
                  <button type="button" onclick="selectRadarKeyword(${idx}, ${kIdx})" class="radar-chip-${idx} text-[11px] px-2 py-0.5 rounded-full border transition ${kIdx === 0 ? 'bg-ink text-white border-ink font-medium' : 'bg-white text-ink border-warm-border hover:bg-warm-surface'}">
                    ${kw}
                  </button>`).join('')}
              </div>
            </div>

            <div class="pt-2 border-t border-warm-border/70">
              <div class="flex items-center justify-between gap-2">
                <div class="flex -space-x-2">
                  ${sample.ownedPairs.map(p => `<img src="${p.item.image}" title="${p.item.name}（${p.item.category}）" loading="lazy" decoding="async" class="w-8 h-8 rounded-full border-2 border-white object-cover shadow-xs" />`).join('')}
                </div>
                <div class="flex items-center gap-1.5">
                  <button onclick="quickShopRadar(${idx}, 'pdd')" class="px-2.5 py-1 rounded bg-red-50 hover:bg-red-600 text-red-700 hover:text-white border border-red-200 text-[11px] font-medium transition" title="以選中關鍵字於拼多多搜尋">拼多多</button>
                  <button onclick="quickShopRadar(${idx}, 'taobao')" class="px-2.5 py-1 rounded bg-orange-50 hover:bg-orange-500 text-orange-700 hover:text-white border border-orange-200 text-[11px] font-medium transition" title="以選中關鍵字於淘寶搜尋">淘寶</button>
                  <button onclick="openShoppingCard(${idx})" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-ink hover:bg-neutral-800 text-white text-[11px] font-medium transition">
                    <i data-lucide="credit-card" class="w-3 h-3"></i>
                    色卡／AI 搵款
                  </button>
                </div>
              </div>
            </div>
          </div>`;
      }).join('');
      renderIcons(listEl);
    }

    window.openShoppingCard = function(radarIdx) {
      const entry = window.__radarData?.[radarIdx];
      if (!entry) return;
      populateShoppingCardModal(entry);
    };

    function downloadShoppingCardPng() {
      const entry = state.activeShoppingCard;
      if (!entry) return;
      const sw = entry.swatch;
      const c = document.createElement('canvas');
      c.width = 720; c.height = 960;
      const g = c.getContext('2d');

      g.fillStyle = '#FAF8F5';
      g.fillRect(0, 0, 720, 960);

      g.fillStyle = sw.hex;
      g.fillRect(48, 48, 624, 540);
      g.strokeStyle = 'rgba(0,0,0,0.08)';
      g.lineWidth = 2;
      g.strokeRect(48, 48, 624, 540);

      g.fillStyle = '#1E1E1E';
      g.font = 'bold 44px serif';
      g.fillText(getSwatchPrimaryName(sw), 48, 660);

      g.fillStyle = '#6B665E';
      g.font = '24px sans-serif';
      g.fillText(`${sw.name_en}  ·  ${sw.source_label || sw.source}`, 48, 708);

      g.fillStyle = '#1E1E1E';
      g.font = 'bold 24px monospace';
      g.fillText(`${sw.hex}   |   ${formatCmyk(sw.cmyk)}`, 48, 765);

      const comboIds = entry.unlocks.slice(0, 4).map(u => `${u.comboId}`).join('  ');
      g.fillStyle = '#6B665E';
      g.font = '20px sans-serif';
      g.fillText(`可解鎖經典配色：${comboIds}`, 48, 825);
      g.fillText('配色衣櫃 | 東方色彩圖鑑智能衣櫃 購物色卡', 48, 905);

      const link = document.createElement('a');
      link.download = `swatch-${sw.swatch_id}-${sw.name_en.replace(/\s+/g, '_')}.png`;
      link.href = c.toDataURL('image/png');
      link.click();
      showToast('已下載購物色卡 PNG！');
    }

    // =========================================================================
    // 10.5 導購關鍵字引擎（拼多多 PDD / 淘寶）+ 網購試襯雷達（買前試襯）
    // =========================================================================
    window.selectRadarKeyword = function(radarIdx, kwIdx) {
      const entry = window.__radarData?.[radarIdx];
      if (!entry) return;
      const kw = entry.rec.keywords[kwIdx];
      if (!kw) return;
      entry.selectedKeyword = kw;
      document.querySelectorAll(`.radar-chip-${radarIdx}`).forEach((btn, i) => {
        const active = i === kwIdx;
        btn.classList.toggle('bg-ink', active);
        btn.classList.toggle('text-white', active);
        btn.classList.toggle('border-ink', active);
        btn.classList.toggle('font-medium', active);
        btn.classList.toggle('bg-white', !active);
        btn.classList.toggle('text-ink', !active);
        btn.classList.toggle('border-warm-border', !active);
        btn.classList.toggle('hover:bg-warm-surface', !active);
      });
    };

    window.quickShopRadar = function(radarIdx, platform) {
      const entry = window.__radarData?.[radarIdx];
      if (!entry) return;
      openExternalShop(platform, entry.selectedKeyword || entry.rec?.searchKeyword);
    };

    window.launchShopFromModal = function(platform) {
      const kw = document.getElementById('sc-search-input')?.value?.trim();
      openExternalShop(platform, kw);
    };

    function renderModalKeywordChips(keywords) {
      const chipsEl = document.getElementById('sc-keyword-chips');
      const inputEl = document.getElementById('sc-search-input');
      if (!chipsEl || !inputEl) return;
      if (keywords.length) inputEl.value = keywords[0];
      chipsEl.innerHTML = keywords.map((kw, idx) => `
        <button type="button" onclick="selectModalKeyword('${kw.replace(/'/g, "\'")}')" class="text-[11px] px-2.5 py-1 rounded-full border transition ${idx === 0 ? 'bg-ink text-white border-ink' : 'bg-washi text-ink border-warm-border hover:bg-warm-surface'}">
          ${kw}
        </button>`).join('');
    }

    window.selectModalKeyword = function(kw) {
      document.getElementById('sc-search-input').value = kw;
      document.querySelectorAll('#sc-keyword-chips button').forEach(b => {
        const active = b.textContent.trim() === kw;
        b.classList.toggle('bg-ink', active);
        b.classList.toggle('text-white', active);
        b.classList.toggle('border-ink', active);
        b.classList.toggle('bg-washi', !active);
        b.classList.toggle('text-ink', !active);
        b.classList.toggle('border-warm-border', !active);
        b.classList.toggle('hover:bg-warm-surface', !active);
      });
    };

    /** 從晨間配搭的缺件槽直接開啟導購色卡 */
    window.openDirectShopCard = function(comboId, swatchId, anchorId) {
      const combo = state.combinations.find(c => c.id === comboId);
      const anchor = state.wardrobe.find(w => w.id === anchorId);
      if (!combo) return;
      const sw = combo.colors.find(c => c.swatch_id === swatchId) || combo.colors[0];
      const fakeEntry = {
        swatch: sw,
        unlocks: [{
          comboId: combo.id,
          comboName: combo.name,
          colorCount: combo.color_count,
          ownedPairs: anchor ? [{ color: anchor.swatch, item: anchor }] : []
        }]
      };
      populateShoppingCardModal(fakeEntry);
    };

    function populateShoppingCardModal(entry) {
      state.activeShoppingCard = entry;
      const sw = entry.swatch;
      const primary = getSwatchPrimaryName(sw);
      const sample = entry.unlocks[0];
      const rec = entry.rec || recommendMissingPiece(sw, sample.ownedPairs);
      const comboIds = entry.unlocks.slice(0, 4).map(u => `${u.comboId} ${u.comboName}`).join(' ／ ');
      const ownedText = sample.ownedPairs.length
        ? sample.ownedPairs.map(p => `【${getSwatchPrimaryName(p.color)}】${p.item.name}（${p.item.category}）`).join(' 與 ')
        : '現有單品';

      document.getElementById('sc-hero').style.backgroundColor = sw.hex;
      document.getElementById('sc-source-pill').textContent = `購物色卡 · 建議補購${rec.targetCategory}`;
      document.getElementById('sc-primary').textContent = primary;
      document.getElementById('sc-en').textContent = sw.name_en;
      document.getElementById('sc-hex').textContent = sw.hex;
      document.getElementById('sc-cmyk').textContent = formatCmyk(sw.cmyk);
      document.getElementById('sc-advice').textContent = `你已有 ${ownedText}，${rec.actionPhrase}，即可解鎖 ${comboIds}。`;

      document.getElementById('sc-owned-preview').innerHTML = sample.ownedPairs.map(p => `
        <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-warm-border text-[11px]">
          <span class="w-3 h-3 rounded-full border border-black/10" style="background:${p.color.hex}"></span>
          <span>${p.item.name}</span>
        </div>`).join('');

      document.getElementById('sc-ai-reason').classList.add('hidden');
      renderModalKeywordChips(rec.keywords);
      if (entry.selectedKeyword) selectModalKeyword(entry.selectedKeyword);

      const scModal = document.getElementById('shopping-card-modal');
      scModal.classList.remove('hidden');
      renderIcons(scModal);
    }

    async function generateAiKeywordsForModal() {
      const entry = state.activeShoppingCard;
      if (!entry) return;
      const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (!apiKey) {
        showToast('請先於右上角「設定」填入 Gemini API Key，即可啟用 AI 精準關鍵字');
        document.getElementById('settings-modal').classList.remove('hidden');
        return;
      }

      const btn = document.getElementById('btn-sc-ai-keywords');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="w-3 h-3 animate-spin"></i> 生成中...`;
      renderIcons(btn);

      const sw = entry.swatch;
      const ownedDesc = (entry.unlocks[0]?.ownedPairs || []).map(p => `${p.item.name}（${p.item.category}、${p.item.material}、${p.item.seasons.join('/')}）`).join('、');
      const prompt = `你是一位香港專業穿搭買手。用戶已擁有：${ownedDesc || '日常百搭基本款'}。
現在想添購一件色碼為 ${sw.hex}（色名：${getSwatchPrimaryName(sw)} / ${sw.name_en}）的單品來配襯成套。
請提供 4 組最適合在拼多多（PDD）或淘寶搜尋的商品關鍵字（要包含日常色詞＋具體款式材質，例如「霧霾藍 寬鬆針織開衫」、「焦糖棕 皮革斜揹袋」），並附一句 30 字以內的配搭理由。
嚴格以純 JSON 回覆：
{"keywords": ["關鍵字1", "關鍵字2", "關鍵字3", "關鍵字4"], "reason": "配搭理由"}`;

      let parsed = null;
      let usedModel = '';
      try {
        const res = await GeminiModelManager.generateJson(apiKey, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.4 }
        });
        parsed = res.data;
        usedModel = res.model;
      } catch (e) {}

      btn.disabled = false;
      btn.innerHTML = orig;
      renderIcons(btn);

      if (parsed && Array.isArray(parsed.keywords) && parsed.keywords.length) {
        renderModalKeywordChips(parsed.keywords);
        if (parsed.reason) {
          const rEl = document.getElementById('sc-ai-reason');
          rEl.textContent = `AI 買手建議（${usedModel}）：${parsed.reason}`;
          rEl.classList.remove('hidden');
        }
        showToast(`已透過 ${usedModel} 生成 AI 精準網購搜尋詞！`);
      } else {
        showToast('AI 生成失敗，已保留預設搜尋詞');
      }
    }

    // ---- 網購試襯雷達（Try-Before-Buy）核心邏輯 ----
    const tryonCanvas = document.getElementById('tryon-canvas');
    const tryonCtx = tryonCanvas ? tryonCanvas.getContext('2d', { willReadFrequently: true }) : null;

    function loadTryonImageFile(file) {
      if (!file || !file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 360;
          let w = img.width, h = img.height;
          if (w > h && w > maxDim) { h = Math.round(h * maxDim / w); w = maxDim; }
          else if (h >= w && h > maxDim) { w = Math.round(w * maxDim / h); h = maxDim; }
          tryonCanvas.width = w;
          tryonCanvas.height = h;
          tryonCtx.clearRect(0, 0, w, h);
          tryonCtx.drawImage(img, 0, 0, w, h);

          state.tryonImageBase64 = encodeCanvasToOptimalDataUrl(tryonCanvas, 0.78);
          document.getElementById('tryon-placeholder').classList.add('hidden');
          document.getElementById('tryon-canvas-wrap').classList.remove('hidden');
          document.getElementById('tryon-ai-verdict').classList.add('hidden');

          // 提取中央主色
          const imgData = tryonCtx.getImageData(0, 0, w, h).data;
          const corners = [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]];
          let bgR = 0, bgG = 0, bgB = 0;
          for (const [cx, cy] of corners) {
            const idx = (Math.max(0, cy) * w + Math.max(0, cx)) * 4;
            bgR += imgData[idx]; bgG += imgData[idx + 1]; bgB += imgData[idx + 2];
          }
          bgR /= 4; bgG /= 4; bgB /= 4;
          const buckets = new Map();
          const step = Math.max(1, Math.floor((w * h) / 12000));
          for (let y = Math.floor(h * 0.2); y < Math.floor(h * 0.8); y += step) {
            for (let x = Math.floor(w * 0.2); x < Math.floor(w * 0.8); x += step) {
              const idx = (y * w + x) * 4;
              if (imgData[idx + 3] < 128) continue;
              const r = imgData[idx], g = imgData[idx + 1], b = imgData[idx + 2];
              if (Math.hypot(r - bgR, g - bgG, b - bgB) < 28) continue;
              const key = `${r >> 4},${g >> 4},${b >> 4}`;
              const prev = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
              prev.count++; prev.r += r; prev.g += g; prev.b += b;
              buckets.set(key, prev);
            }
          }
          let rgb;
          if (buckets.size === 0) {
            const mid = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
            rgb = { r: imgData[mid], g: imgData[mid + 1], b: imgData[mid + 2] };
          } else {
            let top = null;
            for (const b of buckets.values()) if (!top || b.count > top.count) top = b;
            rgb = { r: Math.round(top.r / top.count), g: Math.round(top.g / top.count), b: Math.round(top.b / top.count) };
          }
          updateTryonColorAndMatch(rgb);
          showToast('已讀取商品截圖，自動配對衣櫃完成！');
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    }

    function updateTryonColorAndMatch(rgb) {
      state.tryonRgb = rgb;
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      const lab = rgbToLab(rgb.r, rgb.g, rgb.b);
      const { swatch, distance } = findNearestSwatch(lab);
      state.tryonMatchedSwatch = swatch;
      state.tryonDeltaE = distance;

      document.getElementById('tryon-extracted-swatch').style.backgroundColor = hex;
      document.getElementById('tryon-extracted-hex').textContent = hex;
      document.getElementById('tryon-color-picker').value = hex;
      if (swatch) {
        document.getElementById('tryon-matched-swatch').style.backgroundColor = swatch.hex;
        document.getElementById('tryon-matched-name').textContent = getSwatchPrimaryName(swatch);
        document.getElementById('tryon-matched-de').textContent = `ΔE₀₀ ${distance.toFixed(1)}`;
        const m = state.sourcesMap.get(swatch.source);
        document.getElementById('tryon-matched-src').textContent = m ? m.shortLabel : shortenSourceLabel(swatch.source_label, swatch.source);
      }
      renderTryonResults();
    }

    function renderTryonResults() {
      const items = getSeasonFilteredWardrobe();
      const grid = document.getElementById('tryon-matches-grid');
      const scoreNumEl = document.getElementById('tryon-score-num');
      const scoreBadgeEl = document.getElementById('tryon-score-badge');
      const statItemsEl = document.getElementById('tryon-stat-items');
      const statCombosEl = document.getElementById('tryon-stat-combos');

      if (!items.length) {
        scoreNumEl.textContent = '--';
        scoreBadgeEl.textContent = '衣櫃未有單品';
        statItemsEl.textContent = '0';
        statCombosEl.textContent = '0';
        grid.innerHTML = `<div class="editorial-card rounded-xl p-8 text-center text-xs text-ink-muted">請先去「我的衣櫃」新增衣物或載入 8 件示範衣物，系統即可幫你模擬買前試襯。</div>`;
        return;
      }

      const tryonLab = rgbToLab(state.tryonRgb.r, state.tryonRgb.g, state.tryonRgb.b);
      const tryonHex = rgbToHex(state.tryonRgb.r, state.tryonRgb.g, state.tryonRgb.b);
      const tryonCat = document.getElementById('tryon-category').value;
      const tryonName = document.getElementById('tryon-name').value.trim() || `待購${tryonCat}`;
      const tryonImg = state.tryonImageBase64 || generateGarmentSvgDataUrl(tryonCat, tryonHex);

      // 掃描所有配色方案，找出包含待購單品色票 AND 同時能配對到用戶現有衣櫃單品的組合
      const matchedSets = [];
      const uniquePairedItemIds = new Set();

      for (const combo of getActiveCombinations()) {
        // 1. 檢查待購單品是否吻合 combo 其中一個色位
        let tryonSlotIdx = -1;
        let minTryonD = Infinity;
        combo.colors.forEach((c, idx) => {
          const d = deltaE(tryonLab, c.lab);
          if (d < minTryonD) { minTryonD = d; tryonSlotIdx = idx; }
        });
        if (minTryonD >= 13.5) continue;

        // 2. 檢查其餘色位能配對到幾件衣櫃實物（優先配不同種類，例如待購上衣配現有下身／外套）
        const pairedWardrobe = [];
        const usedIds = new Set();
        combo.colors.forEach((c, idx) => {
          if (idx === tryonSlotIdx) return;
          let bestW = null;
          let bestScore = Infinity;
          for (const wItem of items) {
            if (usedIds.has(wItem.id)) continue;
            const d = deltaE(wItem.lab, c.lab);
            if (d > 16) continue;
            const sameCatPenalty = wItem.category === tryonCat ? 14 : 0;
            if (d + sameCatPenalty < bestScore) { bestScore = d + sameCatPenalty; bestW = wItem; }
          }
          if (bestW) {
            usedIds.add(bestW.id);
            pairedWardrobe.push({ color: c, item: bestW });
          }
        });

        if (pairedWardrobe.length > 0) {
          const isComplete = (pairedWardrobe.length + 1) === combo.color_count;
          pairedWardrobe.forEach(p => uniquePairedItemIds.add(p.item.id));
          matchedSets.push({
            combo,
            tryonSlotIdx,
            tryonDist: minTryonD,
            pairedWardrobe,
            isComplete,
            coverage: (pairedWardrobe.length + 1) / combo.color_count
          });
        }
      }

      // 排序：完整成套優先 -> 配對單品數多優先 -> 色差細優先
      matchedSets.sort((a, b) => (b.isComplete - a.isComplete) || (b.pairedWardrobe.length - a.pairedWardrobe.length) || (a.tryonDist - b.tryonDist));
      state.tryonTopMatches = matchedSets.slice(0, 10);

      // 計算「入手指數」（0–100）
      const completeCount = matchedSets.filter(m => m.isComplete).length;
      const rawScore = Math.min(99, Math.round(
        Math.min(45, uniquePairedItemIds.size * 11) +
        Math.min(35, completeCount * 7) +
        Math.min(20, matchedSets.length * 1.5)
      ));

      scoreNumEl.textContent = matchedSets.length ? `${rawScore}分` : '25分';
      statItemsEl.textContent = uniquePairedItemIds.size;
      statCombosEl.textContent = matchedSets.length;

      if (rawScore >= 80) {
        scoreBadgeEl.textContent = '🔥 強烈推薦入手・極百搭';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-semibold';
      } else if (rawScore >= 55) {
        scoreBadgeEl.textContent = '✨ 值得考慮・多套可襯';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold';
      } else if (matchedSets.length > 0) {
        scoreBadgeEl.textContent = '🎨 特色點綴款・可襯少數單品';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-900 font-semibold';
      } else {
        scoreBadgeEl.textContent = '⚠️ 與現有衣櫃較難配對';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-900 font-semibold';
      }

      if (!matchedSets.length) {
        grid.innerHTML = `<div class="editorial-card rounded-xl p-8 text-center text-xs text-ink-muted">呢個顏色同你目前衣櫃入面嘅單品暫時未搵到高吻合度配色方案，建議試下「全部圖鑑來源」或考慮更百搭嘅色調。</div>`;
        return;
      }

      grid.innerHTML = state.tryonTopMatches.map(m => {
        const ratios = AREA_RATIOS[m.combo.color_count] || [50, 50];
        return `
          <div class="editorial-card rounded-xl p-4 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-ink text-white">${m.combo.id}</span>
                ${getSourceBadgeHTML(m.combo.source)}
                <span class="font-serif font-bold text-xs text-ink truncate">${m.combo.name}</span>
              </div>
              <span class="shrink-0 text-[10px] px-2 py-0.5 rounded-full font-medium ${m.isComplete ? 'bg-emerald-100 text-emerald-900' : 'bg-warm-surface text-ink-muted'}">
                ${m.isComplete ? '買咗即成套！' : `已吻合 ${m.pairedWardrobe.length + 1}/${m.combo.color_count} 色`}
              </span>
            </div>

            <div class="h-7 rounded-md overflow-hidden flex border border-black/10">
              ${m.combo.colors.map((c, i) => `<div style="width:${ratios[i]}%; background:${c.hex}" title="${getSwatchPrimaryName(c)}"></div>`).join('')}
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <!-- 待購網購單品 -->
              <div class="rounded-lg border-2 border-accent-vermilion/60 bg-orange-50/40 p-2 flex items-center gap-2">
                <img src="${tryonImg}" loading="lazy" decoding="async" class="w-10 h-10 rounded object-cover border border-warm-border shrink-0" />
                <div class="min-w-0">
                  <span class="text-[9px] px-1 rounded bg-accent-vermilion text-white font-medium">待購網購</span>
                  <div class="text-xs font-medium text-ink truncate mt-0.5">${tryonName}</div>
                </div>
              </div>
              <!-- 衣櫃現有配搭單品 -->
              ${m.pairedWardrobe.map(p => `
                <div class="rounded-lg border border-warm-border bg-white p-2 flex items-center gap-2">
                  <img src="${p.item.image}" loading="lazy" decoding="async" class="w-10 h-10 rounded object-cover border border-warm-border shrink-0" />
                  <div class="min-w-0">
                    <span class="text-[9px] px-1 rounded bg-warm-surface text-ink-muted">${p.item.category}</span>
                    <div class="text-xs font-medium text-ink truncate mt-0.5">${p.item.name}</div>
                  </div>
                </div>`).join('')}
            </div>
          </div>`;
      }).join('');
      renderIcons(grid);
    }

    async function analyzeTryonWithGemini() {
      if (!state.tryonImageBase64) {
        showToast('請先貼上或選取商品截圖，再點擊 AI 試襯點評');
        return;
      }
      const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (!apiKey) {
        showToast('請先於設定面板填入 Gemini API Key');
        document.getElementById('settings-modal').classList.remove('hidden');
        return;
      }

      const btn = document.getElementById('btn-tryon-ai');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> 點評中...`;
      renderIcons(btn);

      const tryonMime = state.tryonImageBase64.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
      const base64Data = state.tryonImageBase64.split(',')[1];
      const matchedItemsText = Array.from(new Set(
        state.tryonTopMatches.flatMap(m => m.pairedWardrobe.map(p => `${p.item.name}（${p.item.category}・${p.item.material}）`))
      )).slice(0, 6).join('、');

      const prompt = `你是一位幽默又專業的香港造型師。請分析圖中呢件用戶考慮喺拼多多／淘寶入手嘅商品，並參考用戶衣櫃入面可以配搭嘅現有衣物（${matchedItemsText || '基本日常衣櫃'}），提供買前建議。
嚴格以純 JSON 回覆：
{
  "name": "簡潔繁體中文商品名稱（如：淺藍色寬鬆牛仔恤衫）",
  "category": "外套、上衣、下身、連身/套裝、鞋履、配飾 其中一項",
  "dominant_hex": "#RRGGBB 衣物主色",
  "verdict": "用自然港式繁體中文寫 50–80 字點評：分析版型材質同現有衣物襯唔襯、值唔值得買，以及實戰穿搭貼士。"
}`;

      let parsed = null;
      let usedModel = '';
      let lastError = null;
      try {
        const res = await GeminiModelManager.generateJson(apiKey, {
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: tryonMime, data: base64Data } }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3 }
        });
        parsed = res.data;
        usedModel = res.model;
      } catch (e) {
        lastError = e.message;
      }

      btn.disabled = false;
      btn.innerHTML = orig;
      renderIcons(btn);

      if (!parsed) {
        showToast(`AI 點評失敗：${lastError || '請檢查 API Key 或網路'}`);
        return;
      }
      if (parsed.name) document.getElementById('tryon-name').value = parsed.name;
      if (parsed.category) document.getElementById('tryon-category').value = normalizeAiCategory(parsed.category);
      if (parsed.dominant_hex && /^#[0-9A-Fa-f]{6}$/.test(parsed.dominant_hex)) {
        updateTryonColorAndMatch(hexToRgb(parsed.dominant_hex));
      } else {
        renderTryonResults();
      }
      if (parsed.verdict) {
        document.getElementById('tryon-ai-verdict-text').textContent = parsed.verdict;
        document.getElementById('tryon-ai-verdict').classList.remove('hidden');
      }
      showToast(`AI (${usedModel}) 買前試襯點評完成！`);
    }

    // =========================================================================
    // 11. 畫面渲染：模組 5（多來源配色圖鑑：必顯示名稱與簡介）
    // =========================================================================
    function renderDictionary() {
      const q = document.getElementById('dict-search').value.trim().toLowerCase();
      const srcF = document.getElementById('dict-filter-source').value;
      const typeF = document.getElementById('dict-filter-type').value;
      const catF = document.getElementById('dict-filter-cat').value;

      const filtered = state.combinations.filter(combo => {
        if (srcF !== 'all' && combo.source !== srcF) return false;
        if (typeF !== 'all' && combo.type !== typeF) return false;
        if (catF !== 'all' && !combo.colors.some(c => c.category === catF)) return false;
        if (q) {
          const hitId = combo.id.toLowerCase().includes(q);
          const hitMeta = (combo.name && combo.name.toLowerCase().includes(q)) ||
                          (combo.description && combo.description.toLowerCase().includes(q)) ||
                          (combo.source_label && combo.source_label.toLowerCase().includes(q));
          const hitColor = combo.colors.some(c =>
            (c.name_en && c.name_en.toLowerCase().includes(q)) ||
            (c.name_jp && c.name_jp.toLowerCase().includes(q)) ||
            (c.name_zh && c.name_zh.toLowerCase().includes(q)) ||
            c.hex.toLowerCase().includes(q)
          );
          if (!hitId && !hitMeta && !hitColor) return false;
        }
        return true;
      });

      document.getElementById('dict-count').textContent = `共 ${filtered.length} 組`;
      const visible = filtered.slice(0, state.dictLimit);
      const grid = document.getElementById('dict-grid');

      grid.innerHTML = visible.map(combo => {
        const ratios = AREA_RATIOS[combo.color_count] || [50, 50];
        return `
          <div class="editorial-card rounded-xl p-4 space-y-3 flex flex-col justify-between">
            <div class="space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="font-mono text-xs font-bold text-ink shrink-0">${combo.id}</span>
                  ${getSourceBadgeHTML(combo.source)}
                </div>
                <span class="text-[10px] px-2 py-0.5 rounded bg-washi border border-warm-border text-ink-muted shrink-0">${combo.color_count} 色</span>
              </div>

              <!-- 配色名稱 -->
              <h3 class="font-serif font-bold text-sm text-ink truncate" title="${combo.name}">${combo.name}</h3>

              <!-- 比例色條 -->
              <div class="h-14 rounded-lg overflow-hidden flex border border-black/10">
                ${combo.colors.map((c, i) => `<div style="width:${ratios[i]}%; background:${c.hex}" title="${getSwatchPrimaryName(c)} ${c.name_en}"></div>`).join('')}
              </div>

              <!-- 色票明細 -->
              <div class="space-y-1.5">
                ${combo.colors.map(c => {
                  const primary = getSwatchPrimaryName(c);
                  return `
                    <div class="flex items-center justify-between gap-2 text-[11px]">
                      <div class="flex items-center gap-1.5 min-w-0">
                        <span class="w-3 h-3 rounded-xs border border-black/10 shrink-0" style="background:${c.hex}"></span>
                        <span class="font-serif font-bold text-ink shrink-0">${primary}</span>
                        <span class="text-ink-muted truncate">${c.name_en !== primary ? c.name_en : ''}</span>
                      </div>
                      <span class="font-mono text-[10px] text-ink-muted shrink-0">${c.hex} · ${formatCmyk(c.cmyk)}</span>
                    </div>`;
                }).join('')}
              </div>
            </div>

            <!-- 配色簡介（必顯示） -->
            <p class="text-[11px] text-ink-muted pt-2 border-t border-warm-border/70 leading-relaxed line-clamp-2" title="${combo.description}">
              ${combo.description}
            </p>
          </div>`;
      }).join('');

      document.getElementById('dict-load-more-wrap').classList.toggle('hidden', filtered.length <= state.dictLimit);
    }

    // =========================================================================
    // 11.5 新功能模組：天文台天氣・OOTD 日誌・膠囊衣櫃・色票百科・數碼測色布・雜誌平鋪圖
    // =========================================================================

    // ---------- (A) 香港天文台即時天氣連動 ----------
    async function fetchHkoWeather(silent = false) {
      const adviceEl = document.getElementById('hko-advice-text');
      const tempEl = document.getElementById('hko-temp-badge');
      const humEl = document.getElementById('hko-hum-badge');
      const distSel = document.getElementById('hko-district-select');

      try {
        const res = await fetch('https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc');
        if (!res.ok) throw new Error('HKO HTTP ' + res.status);
        const data = await res.json();

        const tempList = data?.temperature?.data || [];
        if (tempList.length && distSel) {
          const prev = state.hkoDistrict || '香港天文台';
          distSel.innerHTML = tempList.map(t => `<option value="${t.place}">${t.place}</option>`).join('');
          if (tempList.some(t => t.place === prev)) distSel.value = prev;
          else distSel.value = tempList[0].place;
          state.hkoDistrict = distSel.value;
        }

        const chosen = tempList.find(t => t.place === state.hkoDistrict) || tempList[0];
        const temp = chosen ? Number(chosen.value) : null;
        const hum = data?.humidity?.data?.[0]?.value ?? null;
        const rainData = data?.rainfall?.data || [];
        const maxRain = rainData.reduce((mx, r) => Math.max(mx, Number(r.max || 0)), 0);
        const warnings = Array.isArray(data?.warningMessage) ? data.warningMessage : (data?.warningMessage ? [data.warningMessage] : []);

        let recSeason = '秋';
        let thicknessAdvice = '早晚微涼，適合長袖恤衫加針織冷衫或薄外套';
        if (temp !== null) {
          if (temp <= 16) {
            recSeason = '冬';
            thicknessAdvice = '天氣偏冷，建議配搭厚羊毛大衣、羽絨或針織疊穿';
          } else if (temp <= 21) {
            recSeason = '秋';
            thicknessAdvice = '清涼舒適，建議針織衫、衛衣或薄風衣外套';
          } else if (temp <= 26) {
            recSeason = '春';
            thicknessAdvice = '和暖宜人，適合透氣棉麻恤衫或單穿長袖上衣';
          } else {
            recSeason = '夏';
            thicknessAdvice = '氣溫偏熱，建議輕薄透氣短袖單品（自動避開厚重冬裝）';
          }
        }
        if (maxRain > 0) thicknessAdvice += '；有降雨紀錄，建議避開淺色易髒下身並帶備雨具';

        state.hkoWeather = { temp, hum, maxRain, place: state.hkoDistrict, recSeason, thicknessAdvice, warnings };

        if (tempEl) tempEl.textContent = temp !== null ? `${temp}°C` : '--°C';
        if (humEl) humEl.textContent = hum !== null ? `濕度 ${hum}%` : '';
        if (adviceEl) {
          const warnBadge = warnings.length ? `<span class="text-amber-800 font-medium">【氣象提示】</span>` : '';
          adviceEl.innerHTML = `${warnBadge}建議季節：<strong>${recSeason}季</strong> — ${thicknessAdvice}`;
        }
        if (!silent) showToast(`已更新${state.hkoDistrict}即時氣溫 ${temp}°C`);
      } catch (err) {
        if (adviceEl) adviceEl.textContent = '暫無法連線香港天文台（可能處於離線模式），可手動於右上角切換季節。';
      }
    }

    // ---------- (B) 「今日著呢套」OOTD 穿搭日誌與收藏 ----------
    async function loadOotdData() {
      try {
        const logs = await WardrobeDB.get(STORAGE_KEYS.OOTD_LOGS);
        const saved = await WardrobeDB.get(STORAGE_KEYS.SAVED_OUTFITS);
        state.ootdLogs = Array.isArray(logs) ? logs : [];
        state.savedOutfits = Array.isArray(saved) ? saved : [];
      } catch (e) {
        state.ootdLogs = [];
        state.savedOutfits = [];
      }
    }

    async function saveOotdData() {
      await WardrobeDB.set(STORAGE_KEYS.OOTD_LOGS, state.ootdLogs);
      await WardrobeDB.set(STORAGE_KEYS.SAVED_OUTFITS, state.savedOutfits);
    }

    async function recordOotdPayload(payload) {
      if (!payload) return;
      const today = new Date().toISOString().slice(0, 10);
      const wornIds = payload.slots.map(s => s.itemId).filter(Boolean);

      // 累加衣櫃單品穿著次數
      let updated = 0;
      for (const item of state.wardrobe) {
        if (wornIds.includes(item.id)) {
          item.wearCount = (item.wearCount || 0) + 1;
          item.lastWorn = today;
          updated++;
        }
      }
      await saveWardrobe();

      state.ootdLogs.unshift({
        logId: 'ootd_' + Date.now(),
        date: today,
        temp: state.hkoWeather?.temp ?? null,
        outfit: payload
      });
      await saveOotdData();
      renderAllViews();
      showToast(`已記錄今日 OOTD「${payload.name}」，並更新 ${updated} 件衣物著用次數！`);
    }

    window.logQuickPickOotd = function(cardIdx) {
      recordOotdPayload(window.__quickpickRendered?.[cardIdx]);
    };

    window.toggleSaveQuickPickOutfit = async function(cardIdx) {
      const payload = window.__quickpickRendered?.[cardIdx];
      if (!payload) return;
      const sig = payload.comboId + '::' + payload.slots.map(x => x.itemId).join(',');
      const idx = state.savedOutfits.findIndex(o => (o.comboId + '::' + o.slots.map(x => x.itemId).join(',')) === sig);
      if (idx >= 0) {
        state.savedOutfits.splice(idx, 1);
        showToast('已取消收藏此造型');
      } else {
        state.savedOutfits.unshift({ ...payload, savedId: 'sav_' + Date.now(), savedAt: new Date().toISOString().slice(0, 10) });
        showToast(`已收藏造型「${payload.name}」！`);
      }
      await saveOotdData();
      renderQuickPick();
    };

    window.logSavedOutfit = function(savedId) {
      const found = state.savedOutfits.find(o => o.savedId === savedId);
      if (found) recordOotdPayload(found);
    };

    window.removeSavedOutfit = async function(savedId) {
      state.savedOutfits = state.savedOutfits.filter(o => o.savedId !== savedId);
      await saveOotdData();
      renderOotdView();
      showToast('已移除收藏造型');
    };

    window.removeOotdLog = async function(logId) {
      state.ootdLogs = state.ootdLogs.filter(l => l.logId !== logId);
      await saveOotdData();
      renderOotdView();
      showToast('已刪除此筆穿搭記錄');
    };

    function renderOotdView() {
      // 1. 收藏造型
      const savedEl = document.getElementById('saved-outfits-list');
      document.getElementById('saved-outfits-count').textContent = `${state.savedOutfits.length} 套`;
      if (!state.savedOutfits.length) {
        savedEl.innerHTML = `<div class="col-span-full text-xs text-ink-muted py-6 text-center bg-washi rounded-lg border border-dashed border-warm-border">尚未收藏任何造型，可於「今日配搭」點擊「收藏」保存心水配搭。</div>`;
      } else {
        savedEl.innerHTML = state.savedOutfits.map((o, i) => `
          <div class="rounded-xl border border-warm-border bg-washi/50 p-3 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0 flex items-center gap-1.5">
                <span class="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-ink text-white">${o.comboId}</span>
                <span class="font-serif font-bold text-xs truncate">${o.name}</span>
              </div>
              <button onclick="removeSavedOutfit('${o.savedId}')" class="text-ink-muted hover:text-red-700"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
            </div>
            <div class="h-4 rounded overflow-hidden flex border border-black/10">
              ${o.colors.map((c, ci) => `<div style="width:${o.ratios[ci] || 33}%; background:${c.hex}"></div>`).join('')}
            </div>
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              ${o.slots.filter(s => s.itemImage).map(s => `<img src="${s.itemImage}" title="${s.itemName}" loading="lazy" decoding="async" class="w-10 h-10 rounded-md object-cover border border-warm-border shrink-0" />`).join('')}
            </div>
            <div class="flex gap-1.5 pt-1">
              <button onclick="logSavedOutfit('${o.savedId}')" class="flex-1 py-1.5 rounded bg-ink text-white text-[11px] font-medium hover:bg-neutral-800 transition">今日著呢套</button>
              <button onclick="exportSavedMagazine('${o.savedId}')" class="px-2.5 py-1.5 rounded bg-white border border-warm-border text-[11px] hover:bg-warm-surface transition">平鋪圖</button>
            </div>
          </div>`).join('');
      }

      // 2. OOTD 時間軸
      const logEl = document.getElementById('ootd-timeline');
      document.getElementById('ootd-logs-count').textContent = `${state.ootdLogs.length} 筆記錄`;
      if (!state.ootdLogs.length) {
        logEl.innerHTML = `<div class="text-xs text-ink-muted py-6 text-center bg-washi rounded-lg border border-dashed border-warm-border">未有穿搭記錄，點擊「今日著呢套」即可開始累積你的 OOTD 檔案。</div>`;
      } else {
        logEl.innerHTML = state.ootdLogs.slice(0, 20).map(log => {
          const o = log.outfit;
          return `
            <div class="rounded-xl border border-warm-border bg-white p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div class="space-y-1.5 min-w-0 flex-1">
                <div class="flex items-center gap-2 text-xs">
                  <span class="font-mono font-bold text-accent-indigo">${log.date}</span>
                  ${log.temp !== null ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 text-sky-900 font-mono">${log.temp}°C</span>` : ''}
                  <span class="font-serif font-bold text-ink truncate">${o.name}</span>
                </div>
                <div class="flex items-center gap-1.5">
                  ${o.slots.filter(s => s.itemImage).map(s => `<img src="${s.itemImage}" title="${s.itemName}" loading="lazy" decoding="async" class="w-9 h-9 rounded object-cover border border-warm-border" />`).join('')}
                </div>
              </div>
              <button onclick="removeOotdLog('${log.logId}')" class="p-1.5 text-ink-muted hover:text-red-700"><i data-lucide="x" class="w-4 h-4"></i></button>
            </div>`;
        }).join('');
      }

      // 3. 衣櫃冷宮榜 & 最常著排行榜
      const coldEl = document.getElementById('cold-palace-list');
      const hotEl = document.getElementById('most-worn-list');
      if (!state.wardrobe.length) {
        coldEl.innerHTML = hotEl.innerHTML = `<p class="text-xs text-ink-muted">尚無衣物資料</p>`;
      } else {
        const byLeast = [...state.wardrobe].sort((a, b) => (a.wearCount || 0) - (b.wearCount || 0)).slice(0, 5);
        const byMost = [...state.wardrobe].sort((a, b) => (b.wearCount || 0) - (a.wearCount || 0)).filter(x => (x.wearCount || 0) > 0).slice(0, 5);

        coldEl.innerHTML = byLeast.map(item => `
          <div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-washi border border-warm-border/80">
            <div class="flex items-center gap-2 min-w-0">
              <img src="${item.image}" loading="lazy" decoding="async" class="w-9 h-9 rounded object-cover border border-warm-border shrink-0" />
              <div class="min-w-0">
                <div class="text-xs font-medium truncate">${item.name}</div>
                <div class="text-[10px] text-ink-muted">${item.lastWorn ? `上次著：${item.lastWorn}` : '從未著過'}${item.price > 0 ? ` · HK$${item.price}` : ''}</div>
              </div>
            </div>
            <button onclick="jumpToQuickPick('${item.id}')" class="shrink-0 text-[10px] px-2 py-1 rounded bg-white border border-warm-border hover:bg-ink hover:text-white transition">去配搭</button>
          </div>`).join('');

        hotEl.innerHTML = byMost.length ? byMost.map(item => `
          <div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-washi border border-warm-border/80">
            <div class="flex items-center gap-2 min-w-0">
              <img src="${item.image}" loading="lazy" decoding="async" class="w-9 h-9 rounded object-cover border border-warm-border shrink-0" />
              <div class="min-w-0">
                <div class="text-xs font-medium truncate">${item.name}</div>
                <div class="text-[10px] text-ink-muted">${item.category}${item.price > 0 ? ` · CPW HK$${Math.round(item.price / Math.max(1, item.wearCount))}/次` : ''}</div>
              </div>
            </div>
            <span class="shrink-0 font-mono text-xs font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-900">${item.wearCount} 次</span>
          </div>`).join('') : `<p class="text-xs text-ink-muted">未有穿著記錄，快去「今日配搭」打卡！</p>`;
      }
      renderIcons(document.getElementById('qpanel-ootd'));
    }

    // ---------- (C) 旅行執衫 / 膠囊衣櫃生成器 ----------
    function generateCapsuleWardrobe() {
      const days = Number(document.getElementById('capsule-days').value);
      const season = document.getElementById('capsule-season').value;
      const maxItems = Number(document.getElementById('capsule-size').value);

      const pool = season === 'all' ? [...state.wardrobe] : state.wardrobe.filter(i => i.seasons.includes(season));
      if (pool.length < 3) {
        showToast('此季節衣櫃單品不足 3 件，建議先切換「不限季節」或載入示範衣物');
        return;
      }

      const activeCombos = getActiveCombinations();

      // 1. 預先計算每件衣物所匹配的組合集合（CIEDE2000 < 15）
      const itemComboSets = new Map();
      for (const item of pool) {
        const matched = new Set();
        for (const c of activeCombos) {
          if (c.colors.some(col => deltaE(item.lab, col.lab) < 15)) {
            matched.add(c.id);
          }
        }
        itemComboSets.set(item.id, matched);
      }

      // 2. 依旅行天數與件數決定種類配額
      const needOuter = (season === '冬' || season === '秋' || season === 'all');
      const quotas = maxItems <= 6
        ? { '外套': needOuter ? 1 : 0, '上衣': 2, '下身': 2, '鞋履': 1, '配飾': 1, '連身/套裝': 1 }
        : maxItems <= 8
          ? { '外套': needOuter ? 2 : 1, '上衣': 3, '下身': 2, '鞋履': 1, '配飾': 1, '連身/套裝': 1 }
          : { '外套': needOuter ? 2 : 1, '上衣': 4, '下身': 3, '鞋履': 2, '配飾': 2, '連身/套裝': 1 };

      // 3. 貪婪演算法：挑選與已選清單「共同命中最多經典配色」的單品
      const selected = [];
      const selectedIds = new Set();
      const catCounts = { '外套': 0, '上衣': 0, '下身': 0, '連身/套裝': 0, '鞋履': 0, '配飾': 0 };

      const targetOrder = ['下身', '上衣', '外套', '上衣', '下身', '鞋履', '配飾', '上衣', '外套', '上衣'];

      for (const desiredCat of targetOrder) {
        if (selected.length >= maxItems) break;
        if ((catCounts[desiredCat] || 0) >= (quotas[desiredCat] || 0)) continue;
        const candidates = pool.filter(i => !selectedIds.has(i.id) && i.category === desiredCat);
        if (!candidates.length) continue;

        let best = candidates[0];
        let bestScore = -1;
        for (const cand of candidates) {
          const cSet = itemComboSets.get(cand.id) || new Set();
          let synergy = cSet.size * 0.2;
          for (const prev of selected) {
            if (prev.category === cand.category) continue;
            const pSet = itemComboSets.get(prev.id) || new Set();
            let shared = 0;
            for (const cid of cSet) if (pSet.has(cid)) shared++;
            synergy += shared;
          }
          if (synergy > bestScore) { bestScore = synergy; best = cand; }
        }
        selected.push(best);
        selectedIds.add(best.id);
        catCounts[desiredCat] = (catCounts[desiredCat] || 0) + 1;
      }

      // 若未達件數且仍有剩餘單品，補齊高相容度單品
      while (selected.length < Math.min(maxItems, pool.length)) {
        const rem = pool.filter(i => !selectedIds.has(i.id));
        if (!rem.length) break;
        selected.push(rem[0]);
        selectedIds.add(rem[0].id);
      }

      // 4. 用這批精選膠囊單品生成可交叉變換的穿搭組合
      const capsuleOutfits = [];
      const seenKey = new Set();
      for (const combo of activeCombos) {
        const matchedItems = [];
        const usedIds = new Set();
        const usedCats = new Set();
        for (const col of combo.colors) {
          let best = null;
          let minD = Infinity;
          for (const item of selected) {
            if (usedIds.has(item.id)) continue;
            const d = deltaE(item.lab, col.lab);
            if (d < 16 && d < minD) { minD = d; best = item; }
          }
          if (best) {
            usedIds.add(best.id);
            usedCats.add(best.category);
            matchedItems.push({ color: col, item: best });
          }
        }
        if (matchedItems.length >= 2 && usedCats.size >= 2) {
          const key = matchedItems.map(m => m.item.id).sort().join('|');
          if (!seenKey.has(key)) {
            seenKey.add(key);
            capsuleOutfits.push({ combo, matchedItems });
          }
        }
        if (capsuleOutfits.length >= Math.max(days + 3, 8)) break;
      }

      document.getElementById('capsule-result-area').classList.remove('hidden');
      document.getElementById('capsule-stats-pill').textContent = `${selected.length} 件 → 解鎖 ${capsuleOutfits.length} 套造型`;
      document.getElementById('capsule-combos-count').textContent = `涵蓋 ${days} 日行程所需`;

      document.getElementById('capsule-checklist').innerHTML = selected.map(item => `
        <label class="flex items-center gap-3 p-2.5 rounded-lg bg-washi border border-warm-border cursor-pointer hover:bg-warm-surface/60 transition">
          <input type="checkbox" class="w-4 h-4 accent-ink rounded" />
          <img src="${item.image}" loading="lazy" decoding="async" class="w-10 h-10 rounded object-cover border border-warm-border shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-ink truncate">${item.name}</div>
            <div class="text-[10px] text-ink-muted">${item.category}・${item.material}・${getSwatchPrimaryName(item.swatch)}</div>
          </div>
          <span class="w-4 h-4 rounded-full border border-black/15 shrink-0" style="background:${item.swatch.hex}"></span>
        </label>`).join('');

      document.getElementById('capsule-outfits-grid').innerHTML = capsuleOutfits.length ? capsuleOutfits.map((o, idx) => `
        <div class="rounded-xl border border-warm-border bg-washi/40 p-3 space-y-2">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-ink text-white">Day ${idx + 1}</span>
            <span class="font-serif font-bold text-xs truncate flex-1 ml-1">${o.combo.name}</span>
          </div>
          <div class="h-3 rounded overflow-hidden flex border border-black/10">
            ${o.combo.colors.map(c => `<div class="flex-1" style="background:${c.hex}"></div>`).join('')}
          </div>
          <div class="flex flex-wrap gap-1.5">
            ${o.matchedItems.map(m => `
              <div class="flex items-center gap-1.5 bg-white border border-warm-border rounded-md p-1 pr-2">
                <img src="${m.item.image}" loading="lazy" decoding="async" class="w-7 h-7 rounded object-cover" />
                <span class="text-[10px] font-medium truncate max-w-[85px]">${m.item.name}</span>
              </div>`).join('')}
          </div>
        </div>`).join('') : `<div class="col-span-full text-xs text-ink-muted py-6 text-center">此批衣物配色差異較大，建議改選「不限季節」或增加件數上限。</div>`;
      renderIcons(document.getElementById('capsule-result-area'));
      showToast(`已生成 ${days} 日旅行膠囊清單（${selected.length} 件單品）！`);
    }

    // ---------- (D) 獨立「色票百科」 ----------
    function renderSwatchEncyclopedia() {
      const q = (document.getElementById('swatch-search')?.value || '').trim().toLowerCase();
      const catF = document.getElementById('swatch-filter-cat')?.value || 'all';
      const toneF = document.getElementById('swatch-filter-tone')?.value || 'all';

      const filtered = state.swatches.filter(sw => {
        if (state.prefs.source !== 'all' && sw.source !== state.prefs.source) return false;
        if (catF !== 'all' && sw.category !== catF) return false;
        const warmth = getWarmthScore(sw.lab);
        if (toneF === 'warm' && warmth < 2) return false;
        if (toneF === 'cool' && warmth >= 2) return false;
        if (q) {
          const hit = (sw.name_zh && sw.name_zh.toLowerCase().includes(q)) ||
                      (sw.name_jp && sw.name_jp.toLowerCase().includes(q)) ||
                      (sw.name_en && sw.name_en.toLowerCase().includes(q)) ||
                      sw.hex.toLowerCase().includes(q) ||
                      String(sw.swatch_id).toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      });

      document.getElementById('swatch-count').textContent = `共 ${filtered.length} 顆色票`;
      const visible = filtered.slice(0, state.swatchLimit);
      const grid = document.getElementById('swatch-grid');

      grid.innerHTML = visible.map(sw => {
        const primary = getSwatchPrimaryName(sw);
        const isWarm = getWarmthScore(sw.lab) >= 2;
        return `
          <div class="editorial-card rounded-xl overflow-hidden flex flex-col">
            <div class="h-24 w-full p-2.5 flex flex-col justify-between cursor-pointer" style="background:${sw.hex}; color:${getContrastTextColor(sw.hex)}" onclick="copyHexQuick('${sw.hex}')" title="點擊複製 HEX">
              <div class="flex items-center justify-between text-[9px] font-mono opacity-85">
                <span>${sw.swatch_id}</span>
                <span>${isWarm ? '暖 Warm' : '冷 Cool'}</span>
              </div>
              <span class="font-mono text-[11px] font-bold">${sw.hex}</span>
            </div>
            <div class="p-2.5 space-y-1.5 flex-1 flex flex-col justify-between bg-white">
              <div>
                <div class="font-serif font-bold text-xs text-ink truncate" title="${primary}">${primary}</div>
                <div class="text-[10px] text-ink-muted truncate">${sw.name_en !== primary ? sw.name_en : ''}</div>
              </div>
              <div class="flex items-center justify-between gap-1 pt-1.5 border-t border-warm-border/70">
                ${getSourceBadgeHTML(sw.source)}
                <button type="button" onclick="searchCombosBySwatch('${primary.replace(/'/g, "\'")}')" class="text-[10px] text-accent-indigo hover:underline font-medium">睇配色</button>
              </div>
            </div>
          </div>`;
      }).join('');

      document.getElementById('swatch-load-more-wrap').classList.toggle('hidden', filtered.length <= state.swatchLimit);
    }

    window.copyHexQuick = function(hex) {
      navigator.clipboard?.writeText(hex);
      showToast(`已複製色碼 ${hex}`);
    };

    window.searchCombosBySwatch = function(name) {
      document.getElementById('dict-search').value = name;
      switchDictSubTab('combos');
    };

    // ---------- (E) 數碼測色布（Personal Color Draping） ----------
    const CURATED_WARM_HEXES = ['#DE4500', '#FF8C00', '#EBD999', '#B85E00', '#C3A55C', '#98A100', '#F4A135', '#DB9846'];
    const CURATED_COOL_HEXES = ['#0D2B52', '#29BDAD', '#96BFE6', '#BF3B53', '#C3E0E7', '#6E318E', '#B5D1CC', '#004EA2'];

    function pickDrapingSwatches(hexList, fallbackWarm) {
      const result = [];
      for (const h of hexList) {
        const lab = rgbToLab(...Object.values(hexToRgb(h)));
        const { swatch } = findNearestSwatch(lab);
        if (swatch && !result.some(r => r.hex === swatch.hex)) result.push(swatch);
      }
      if (result.length < 8) {
        for (const sw of state.swatches) {
          const w = getWarmthScore(sw.lab);
          if ((fallbackWarm && w > 12) || (!fallbackWarm && w < -8)) {
            if (!result.some(r => r.hex === sw.hex)) result.push(sw);
          }
          if (result.length >= 8) break;
        }
      }
      return result.slice(0, 8);
    }

    function renderDrapingView() {
      const warmList = pickDrapingSwatches(CURATED_WARM_HEXES, true);
      const coolList = pickDrapingSwatches(CURATED_COOL_HEXES, false);
      if (!state.drapingWarmSwatch && warmList.length) state.drapingWarmSwatch = warmList[0];
      if (!state.drapingCoolSwatch && coolList.length) state.drapingCoolSwatch = coolList[0];
      if (!state.drapingSingleSwatch && coolList.length) state.drapingSingleSwatch = coolList[0];

      window.__drapeWarmList = warmList;
      window.__drapeCoolList = coolList;

      const warmGrid = document.getElementById('drape-warm-palette');
      const coolGrid = document.getElementById('drape-cool-palette');

      warmGrid.innerHTML = warmList.map((sw, idx) => `
        <button type="button" onclick="selectDrapeSwatch('warm', ${idx})" class="rounded-lg p-1.5 border text-left transition ${state.drapingWarmSwatch?.hex === sw.hex ? 'border-ink ring-2 ring-amber-400' : 'border-warm-border hover:border-ink/40'} bg-white">
          <div class="h-10 rounded-md border border-black/10" style="background:${sw.hex}"></div>
          <div class="font-serif font-bold text-[10px] truncate mt-1 text-ink">${getSwatchPrimaryName(sw)}</div>
        </button>`).join('');

      coolGrid.innerHTML = coolList.map((sw, idx) => `
        <button type="button" onclick="selectDrapeSwatch('cool', ${idx})" class="rounded-lg p-1.5 border text-left transition ${state.drapingCoolSwatch?.hex === sw.hex ? 'border-ink ring-2 ring-sky-400' : 'border-warm-border hover:border-ink/40'} bg-white">
          <div class="h-10 rounded-md border border-black/10" style="background:${sw.hex}"></div>
          <div class="font-serif font-bold text-[10px] truncate mt-1 text-ink">${getSwatchPrimaryName(sw)}</div>
        </button>`).join('');

      updateDrapeStage();
    }

    function updateDrapeStage() {
      const splitEl = document.getElementById('drape-bg-split');
      const singleEl = document.getElementById('drape-bg-single');
      const isCompare = state.drapingMode === 'compare';

      splitEl.classList.toggle('hidden', !isCompare);
      singleEl.classList.toggle('hidden', isCompare);

      const w = state.drapingWarmSwatch;
      const c = state.drapingCoolSwatch;
      const s = state.drapingSingleSwatch || c || w;

      if (w) {
        document.getElementById('drape-left-panel').style.backgroundColor = w.hex;
        document.getElementById('drape-left-label').textContent = `${getSwatchPrimaryName(w)} ${w.hex}`;
      }
      if (c) {
        document.getElementById('drape-right-panel').style.backgroundColor = c.hex;
        document.getElementById('drape-right-label').textContent = `${getSwatchPrimaryName(c)} ${c.hex}`;
      }
      if (s) {
        const isW = getWarmthScore(s.lab) >= 2;
        singleEl.style.backgroundColor = s.hex;
        document.getElementById('drape-single-tone').textContent = isW ? '暖調 Warm' : '冷調 Cool';
        document.getElementById('drape-single-label').textContent = `${getSwatchPrimaryName(s)} ${s.name_en} ${s.hex}`;
      }
    }

    window.selectDrapeSwatch = function(tone, idx) {
      const sw = tone === 'warm' ? window.__drapeWarmList?.[idx] : window.__drapeCoolList?.[idx];
      if (!sw) return;
      if (tone === 'warm') state.drapingWarmSwatch = sw;
      else state.drapingCoolSwatch = sw;
      state.drapingSingleSwatch = sw;
      renderDrapingView();
    };

    window.applyUndertoneResult = function(tone) {
      state.prefs.undertone = tone;
      document.getElementById('global-undertone').value = tone;
      localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify(state.prefs));
      renderAllViews();
      showToast(`已將個人色彩基調設為「${tone === 'warm' ? '暖調 Warm' : '冷調 Cool'}」！`);
    };

    // ---------- (F) 一鍵匯出「雜誌風穿搭平鋪圖」（1080×1920 IG Story / WhatsApp 分享卡） ----------
    function loadImageAsync(src) {
      return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });
    }

    function drawRoundedRect(g, x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    }

    function wrapCanvasText(g, text, x, y, maxWidth, lineHeight, maxLines = 3) {
      const chars = Array.from(text || '');
      let line = '';
      let lineCount = 0;
      for (let i = 0; i < chars.length; i++) {
        const test = line + chars[i];
        if (g.measureText(test).width > maxWidth && line) {
          lineCount++;
          if (lineCount >= maxLines) {
            g.fillText(line.slice(0, -1) + '…', x, y);
            return;
          }
          g.fillText(line, x, y);
          line = chars[i];
          y += lineHeight;
        } else {
          line = test;
        }
      }
      if (line) g.fillText(line, x, y);
    }

    async function generateMagazineFlatlay(outfit) {
      if (!outfit) return;
      showToast('正在排版高畫質雜誌風平鋪圖...');

      const W = 1080, H = 1920;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const g = c.getContext('2d');

      // 1. 和紙底色與雜誌外框
      g.fillStyle = '#FAF8F5';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = '#E5E0D8';
      g.lineWidth = 3;
      g.strokeRect(44, 44, W - 88, H - 88);

      // 2. 頂部雜誌刊頭（使用網站專屬圖示）
      const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
      const brandIconImg = await loadImageAsync('./icon-192.png');
      if (brandIconImg) {
        g.drawImage(brandIconImg, 88, 96, 68, 68);
      } else {
        g.fillStyle = '#0D2B52';
        g.fillRect(88, 96, 68, 68);
        g.fillStyle = '#FAF8F5';
        g.font = 'bold 38px "Noto Serif TC", serif';
        g.textAlign = 'center';
        g.fillText('配', 122, 144);
        g.textAlign = 'left';
      }

      g.fillStyle = '#1E1E1E';
      g.font = 'bold 34px "Noto Serif TC", serif';
      g.fillText('配色衣櫃 · EDITORIAL OOTD', 176, 128);

      g.fillStyle = '#6B665E';
      g.font = '22px "Noto Sans TC", sans-serif';
      const weatherTag = state.hkoWeather?.temp !== null && state.hkoWeather?.temp !== undefined ? `  ·  香港 ${state.hkoWeather.temp}°C` : '';
      g.fillText(`${todayStr}  ·  ${outfit.source_label || '東方色彩圖鑑'}${weatherTag}`, 176, 162);

      // 分隔線
      g.strokeStyle = '#1E1E1E';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(88, 198); g.lineTo(W - 88, 198); g.stroke();

      // 3. 配色主標題
      g.fillStyle = '#1E1E1E';
      g.font = 'bold 54px "Noto Serif TC", serif';
      g.fillText(outfit.name, 88, 276);

      g.fillStyle = '#6B665E';
      g.font = 'bold 24px monospace';
      g.fillText(`NO. ${outfit.comboId}   |   ${outfit.colors.length}-COLOR HARMONY`, 88, 322);

      // 4. 比例色條（70 / 20 / 10）
      const barX = 88, barY = 358, barW = W - 176, barH = 92;
      g.save();
      drawRoundedRect(g, barX, barY, barW, barH, 16);
      g.clip();
      let curX = barX;
      outfit.colors.forEach((col, i) => {
        const segW = barW * ((outfit.ratios[i] || (100 / outfit.colors.length)) / 100);
        g.fillStyle = col.hex;
        g.fillRect(curX, barY, segW + 1, barH);
        g.fillStyle = getContrastTextColor(col.hex);
        g.font = 'bold 26px monospace';
        g.textAlign = 'center';
        g.fillText(`${outfit.ratios[i]}%`, curX + segW / 2, barY + 55);
        curX += segW;
      });
      g.restore();
      g.textAlign = 'left';

      // 5. 衣物平鋪卡片網格（2 欄排版）
      const slots = outfit.slots || [];
      const loadedImgs = await Promise.all(slots.map(s => s.itemImage ? loadImageAsync(s.itemImage) : Promise.resolve(null)));

      const gridTop = 496;
      const gap = 32;
      const cardW = (W - 176 - gap) / 2;
      const cardH = slots.length <= 2 ? 640 : 490;

      slots.forEach((s, idx) => {
        const colIdx = idx % 2;
        const rowIdx = Math.floor(idx / 2);
        const cx = 88 + colIdx * (cardW + gap);
        const cy = gridTop + rowIdx * (cardH + gap);

        // 卡片底色與邊框
        g.save();
        drawRoundedRect(g, cx, cy, cardW, cardH, 22);
        g.fillStyle = '#FFFFFF';
        g.fill();
        g.strokeStyle = '#E5E0D8';
        g.lineWidth = 2;
        g.stroke();

        // 圖片區
        const imgPad = 20;
        const imgW = cardW - imgPad * 2;
        const imgH = cardH - 150;
        drawRoundedRect(g, cx + imgPad, cy + imgPad, imgW, imgH, 14);
        g.save();
        g.clip();

        const imgObj = loadedImgs[idx];
        if (imgObj) {
          g.fillStyle = '#FAF8F5';
          g.fillRect(cx + imgPad, cy + imgPad, imgW, imgH);
          const scale = Math.max(imgW / imgObj.width, imgH / imgObj.height);
          const dw = imgObj.width * scale;
          const dh = imgObj.height * scale;
          g.drawImage(imgObj, cx + imgPad + (imgW - dw) / 2, cy + imgPad + (imgH - dh) / 2, dw, dh);
        } else {
          // 缺件色票卡
          g.fillStyle = s.color.hex;
          g.fillRect(cx + imgPad, cy + imgPad, imgW, imgH);
          g.fillStyle = getContrastTextColor(s.color.hex);
          g.font = 'bold 28px "Noto Sans TC", sans-serif';
          g.textAlign = 'center';
          g.fillText('建議補購點綴色', cx + cardW / 2, cy + imgPad + imgH / 2);
          g.textAlign = 'left';
        }
        g.restore();

        // 比例標籤
        drawRoundedRect(g, cx + imgPad + 14, cy + imgPad + 14, 86, 36, 18);
        g.fillStyle = 'rgba(255,255,255,0.92)';
        g.fill();
        g.fillStyle = '#1E1E1E';
        g.font = 'bold 20px monospace';
        g.textAlign = 'center';
        g.fillText(`${s.ratio}%`, cx + imgPad + 57, cy + imgPad + 39);
        g.textAlign = 'left';

        // 底部文字資訊
        const infoY = cy + imgPad + imgH + 42;
        g.fillStyle = '#1E1E1E';
        g.font = 'bold 26px "Noto Sans TC", sans-serif';
        const titleStr = s.itemName || `${getSwatchPrimaryName(s.color)}（待補購）`;
        g.fillText(titleStr.length > 12 ? titleStr.slice(0, 12) + '…' : titleStr, cx + imgPad, infoY);

        // 色票圓點 + 名稱與 HEX
        g.fillStyle = s.color.hex;
        g.fillRect(cx + imgPad, infoY + 20, 28, 28);
        g.strokeStyle = 'rgba(0,0,0,0.12)';
        g.strokeRect(cx + imgPad, infoY + 20, 28, 28);

        g.fillStyle = '#1E1E1E';
        g.font = 'bold 22px "Noto Serif TC", serif';
        g.fillText(getSwatchPrimaryName(s.color), cx + imgPad + 40, infoY + 42);

        g.fillStyle = '#6B665E';
        g.font = '19px monospace';
        g.fillText(s.color.hex, cx + imgPad, infoY + 76);
        g.restore();
      });

      // 6. 底部雜誌策展筆記與頁尾
      const noteY = 1565;
      drawRoundedRect(g, 88, noteY, W - 176, 185, 18);
      g.fillStyle = '#FFFFFF';
      g.fill();
      g.strokeStyle = '#E5E0D8';
      g.lineWidth = 2;
      g.stroke();

      g.fillStyle = '#0D2B52';
      g.font = 'bold 24px "Noto Serif TC", serif';
      g.fillText('色彩策展筆記 · COLOR NOTE', 120, noteY + 48);

      g.fillStyle = '#4A4640';
      g.font = '24px "Noto Sans TC", sans-serif';
      wrapCanvasText(g, outfit.description || '', 120, noteY + 94, W - 240, 36, 3);

      g.fillStyle = '#6B665E';
      g.font = '20px monospace';
      g.textAlign = 'center';
      g.fillText('COLOR WARDROBE · ANON.HK · CIEDE2000 ORIENTAL PALETTE ENGINE', W / 2, H - 86);
      g.textAlign = 'left';

      state.lastMagazineDataUrl = c.toDataURL('image/png');
      state.lastMagazineFilename = `ootd-${outfit.comboId}-${todayStr}.png`;
      document.getElementById('magazine-preview-img').src = state.lastMagazineDataUrl;
      const magModal = document.getElementById('magazine-modal');
      magModal.classList.remove('hidden');
      renderIcons(magModal);
    }

    window.exportQuickPickMagazine = function(cardIdx) {
      generateMagazineFlatlay(window.__quickpickRendered?.[cardIdx]);
    };

    window.exportSavedMagazine = function(savedId) {
      const found = state.savedOutfits.find(o => o.savedId === savedId);
      if (found) generateMagazineFlatlay(found);
    };


    // ---------- (G) 多圖批量上傳與 AI 自動排隊入庫 (#5) ----------
    async function handleBatchFilesSelected(fileList) {
      const files = Array.from(fileList || []).filter(f => f.type.startsWith('image/')).slice(0, 12);
      if (!files.length) return;
      state.batchQueue = [];
      const tmpCanvas = document.createElement('canvas');

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const dataUrl = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = (e) => resolve(e.target.result);
          r.readAsDataURL(file);
        });
        const img = await loadImageAsync(dataUrl);
        if (!img) continue;
        const webpUrl = renderCroppedSquare(tmpCanvas, img, img.width, img.height, { size: 380, zoom: 1, editorialFrame: false });
        const domRgb = extractDominantColorFromCanvas(tmpCanvas);
        const hex = rgbToHex(domRgb.r, domRgb.g, domRgb.b);
        const lab = rgbToLab(domRgb.r, domRgb.g, domRgb.b);
        const { swatch, distance } = findNearestSwatch(lab);
        const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 16) || `${getSwatchPrimaryName(swatch)}單品`;
        state.batchQueue.push({
          tempId: 'b_' + Date.now() + '_' + i,
          image: webpUrl,
          rgb: domRgb, hex, lab, swatch,
          deltaE: Number(distance.toFixed(1)),
          name: baseName,
          category: '上衣',
          material: '棉',
          seasons: ['春', '秋'],
          price: 0,
          aiStatus: 'pending'
        });
      }

      renderBatchModal();
      const modal = document.getElementById('batch-modal');
      modal.classList.remove('hidden');
      renderIcons(modal);
    }

    function renderBatchModal() {
      const listEl = document.getElementById('batch-items-list');
      const statusEl = document.getElementById('batch-status-text');
      const doneCnt = state.batchQueue.filter(b => b.aiStatus === 'done').length;
      statusEl.textContent = `已載入 ${state.batchQueue.length} 張相片（WebP 壓縮）${doneCnt ? ` · AI 已辨識 ${doneCnt} 件` : ''}`;

      listEl.innerHTML = state.batchQueue.map((b, idx) => `
        <div class="rounded-xl bg-white border border-warm-border p-3 flex gap-3 items-start">
          <div class="relative shrink-0">
            <img src="${b.image}" class="w-20 h-20 rounded-lg object-cover border border-warm-border" />
            <span class="absolute bottom-1 right-1 w-4 h-4 rounded-full border-2 border-white shadow-xs" style="background:${b.swatch?.hex || b.hex}" title="${getSwatchPrimaryName(b.swatch)}"></span>
          </div>
          <div class="flex-1 min-w-0 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <input type="text" value="${b.name}" oninput="updateBatchField(${idx}, 'name', this.value)" class="flex-1 px-2.5 py-1 text-xs font-medium bg-washi border border-warm-border rounded-md focus:outline-none focus:border-ink" placeholder="衣物名稱" />
              <span class="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0 ${b.aiStatus === 'done' ? 'bg-emerald-100 text-emerald-900' : b.aiStatus === 'running' ? 'bg-amber-100 text-amber-900' : 'bg-warm-surface text-ink-muted'}">
                ${b.aiStatus === 'done' ? 'AI 完成' : b.aiStatus === 'running' ? '辨識中...' : getSwatchPrimaryName(b.swatch)}
              </span>
              <button type="button" onclick="removeBatchItem(${idx})" class="text-ink-muted hover:text-red-700"><i data-lucide="x" class="w-4 h-4"></i></button>
            </div>
            <div class="grid grid-cols-3 gap-1.5 text-xs">
              <select onchange="updateBatchField(${idx}, 'category', this.value)" class="px-2 py-1 bg-washi border border-warm-border rounded text-[11px]">
                ${['外套','上衣','下身','連身/套裝','鞋履','配飾'].map(c => `<option value="${c}" ${b.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
              <select onchange="updateBatchField(${idx}, 'material', this.value)" class="px-2 py-1 bg-washi border border-warm-border rounded text-[11px]">
                ${['棉','麻','針織','丹寧','皮革','絲綢','羊毛','其他'].map(m => `<option value="${m}" ${b.material === m ? 'selected' : ''}>${m}</option>`).join('')}
              </select>
              <input type="number" min="0" value="${b.price || ''}" oninput="updateBatchField(${idx}, 'price', Number(this.value || 0))" placeholder="HK$ 價錢" class="px-2 py-1 bg-washi border border-warm-border rounded text-[11px] font-mono" />
            </div>
          </div>
        </div>`).join('');
      renderIcons(listEl);
    }

    window.updateBatchField = function(idx, field, val) {
      if (state.batchQueue[idx]) state.batchQueue[idx][field] = val;
    };
    window.removeBatchItem = function(idx) {
      state.batchQueue.splice(idx, 1);
      if (!state.batchQueue.length) document.getElementById('batch-modal').classList.add('hidden');
      else renderBatchModal();
    };

    async function runBatchAiQueue() {
      const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (!apiKey) {
        showToast('請先於設定面板填入 Gemini API Key');
        document.getElementById('settings-modal').classList.remove('hidden');
        return;
      }
      const btn = document.getElementById('btn-batch-ai-all');
      const orig = btn.innerHTML;
      btn.disabled = true;

      const prompt = `請辨識這張衣物圖片，嚴格以純 JSON 回覆：
{"name":"簡潔繁體中文衣物名稱","category":"外套、上衣、下身、連身/套裝、鞋履、配飾 選一","material":"棉、麻、針織、丹寧、皮革、絲綢、羊毛、其他 選一","seasons":["春","秋"],"dominant_hex":"#RRGGBB"}`;

      for (let i = 0; i < state.batchQueue.length; i++) {
        const b = state.batchQueue[i];
        if (b.aiStatus === 'done') continue;
        b.aiStatus = 'running';
        btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> 辨識中 (${i + 1}/${state.batchQueue.length})...`;
        renderBatchModal();
        try {
          const mime = b.image.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
          const base64Data = b.image.split(',')[1];
          const res = await GeminiModelManager.generateJson(apiKey, {
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: base64Data } }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
          });
          const d = res.data;
          if (d.name) b.name = d.name;
          if (d.category) b.category = normalizeAiCategory(d.category);
          if (d.material) b.material = normalizeAiMaterial(d.material);
          if (d.seasons) b.seasons = normalizeAiSeasons(d.seasons);
          if (d.dominant_hex && /^#[0-9A-Fa-f]{6}$/.test(d.dominant_hex)) {
            b.rgb = hexToRgb(d.dominant_hex);
            b.hex = d.dominant_hex.toUpperCase();
            b.lab = rgbToLab(b.rgb.r, b.rgb.g, b.rgb.b);
            const m = findNearestSwatch(b.lab);
            b.swatch = m.swatch;
            b.deltaE = Number(m.distance.toFixed(1));
          }
          b.aiStatus = 'done';
        } catch (err) {
          b.aiStatus = 'error';
        }
        renderBatchModal();
      }
      btn.disabled = false;
      btn.innerHTML = orig;
      renderIcons(btn);
      showToast('批量 AI 辨識佇列完成！可微調後按「一鍵全部存入衣櫃」');
    }

    function saveBatchQueueToWardrobe() {
      if (!state.batchQueue.length) return;
      const now = Date.now();
      const newItems = state.batchQueue.map((b, i) => ({
        id: 'item_' + now + '_' + i,
        name: b.name || '未命名單品',
        price: b.price || 0,
        category: b.category,
        material: b.material,
        seasons: b.seasons?.length ? b.seasons : ['春', '秋'],
        image: b.image,
        rgb: b.rgb, hex: b.hex, lab: b.lab, swatch: b.swatch, deltaE: b.deltaE
      }));
      state.wardrobe = [...newItems, ...state.wardrobe];
      state.batchQueue = [];
      saveWardrobe();
      document.getElementById('batch-modal').classList.add('hidden');
      renderAllViews();
      showToast(`已成功批量存入 ${newItems.length} 件衣物！`);
    }

    // ---------- (H) 自由配搭沙盒（自選實物即時評分 #7） ----------
    function renderSandboxView() {
      const items = getSeasonFilteredWardrobe();
      const pickerEl = document.getElementById('sandbox-picker-grid');
      if (!items.length) {
        pickerEl.innerHTML = `<div class="col-span-full text-xs text-ink-muted py-6 text-center">目前季節衣櫃內未有單品。</div>`;
        return;
      }

      // 過濾掉已刪除的 ID
      state.sandboxIds = state.sandboxIds.filter(id => items.some(i => i.id === id));

      pickerEl.innerHTML = items.map(item => {
        const selected = state.sandboxIds.includes(item.id);
        return `
          <button type="button" onclick="toggleSandboxItem('${item.id}')" class="rounded-lg p-1.5 border text-left transition ${selected ? 'border-ink bg-washi ring-2 ring-accent-vermilion/60' : 'border-warm-border bg-white hover:border-ink/40'}">
            <div class="relative aspect-square rounded overflow-hidden bg-warm-surface">
              <img src="${item.image}" loading="lazy" decoding="async" class="w-full h-full object-cover" />
              ${selected ? `<span class="absolute top-1 right-1 w-4 h-4 rounded-full bg-ink text-white text-[10px] flex items-center justify-center font-bold">✓</span>` : ''}
            </div>
            <div class="text-[10px] font-medium truncate mt-1 text-ink">${item.name}</div>
          </button>`;
      }).join('');

      evaluateSandboxSelection(items);
    }

    window.toggleSandboxItem = function(id) {
      const idx = state.sandboxIds.indexOf(id);
      if (idx >= 0) {
        state.sandboxIds.splice(idx, 1);
      } else {
        if (state.sandboxIds.length >= 4) {
          showToast('自由配搭沙盒最多同時選擇 4 件單品');
          return;
        }
        state.sandboxIds.push(id);
      }
      document.getElementById('sandbox-ai-box').classList.add('hidden');
      renderSandboxView();
    };

    function evaluateSandboxSelection(items) {
      const chosen = state.sandboxIds.map(id => items.find(i => i.id === id)).filter(Boolean);
      const previewEl = document.getElementById('sandbox-selected-preview');
      const scoreNumEl = document.getElementById('sandbox-score-num');
      const scoreBadgeEl = document.getElementById('sandbox-score-badge');
      const ratioBarEl = document.getElementById('sandbox-ratio-bar');
      const infoEl = document.getElementById('sandbox-match-info');
      const actionsEl = document.getElementById('sandbox-actions');

      previewEl.innerHTML = chosen.map(item => `
        <div class="rounded-lg border border-warm-border bg-washi/60 p-2 flex items-center gap-2">
          <img src="${item.image}" class="w-10 h-10 rounded object-cover border border-warm-border shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-ink truncate">${item.name}</div>
            <div class="text-[10px] text-ink-muted flex items-center gap-1">
              <span class="w-2.5 h-2.5 rounded-xs border border-black/10" style="background:${item.swatch.hex}"></span>
              <span>${getSwatchPrimaryName(item.swatch)}</span>
            </div>
          </div>
          <button type="button" onclick="toggleSandboxItem('${item.id}')" class="text-ink-muted hover:text-red-700"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
        </div>`).join('');

      if (chosen.length < 2) {
        scoreNumEl.textContent = '--';
        scoreBadgeEl.textContent = `已選 ${chosen.length} 件，請至少選 2 件`;
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-warm-surface text-ink-muted font-medium';
        ratioBarEl.classList.add('hidden');
        actionsEl.classList.add('hidden');
        state.sandboxLastPayload = null;
        infoEl.textContent = '從左側點選 2 至 4 件衣物（例如上衣＋下身＋外套／鞋履），系統將立即比對 808 組東方色彩圖鑑並給予建議。';
        renderIcons(previewEl);
        return;
      }

      // 找出最接近這組實物的經典圖鑑方案
      let bestCombo = null;
      let bestAvgD = Infinity;
      for (const combo of getActiveCombinations()) {
        if (combo.color_count < chosen.length) continue;
        let totalD = 0;
        const usedColorIdx = new Set();
        for (const item of chosen) {
          let minD = Infinity, bestCi = -1;
          combo.colors.forEach((c, ci) => {
            if (usedColorIdx.has(ci)) return;
            const d = deltaE(item.lab, c.lab);
            if (d < minD) { minD = d; bestCi = ci; }
          });
          if (bestCi >= 0) { usedColorIdx.add(bestCi); totalD += minD; }
          else totalD += 50;
        }
        const avgD = totalD / chosen.length;
        if (avgD < bestAvgD) { bestAvgD = avgD; bestCombo = combo; }
      }

      const harmonyScore = Math.max(40, Math.min(99, Math.round(100 - bestAvgD * 2.1)));
      const ratios = AREA_RATIOS[chosen.length] || [50, 50];
      scoreNumEl.textContent = `${harmonyScore}分`;

      if (harmonyScore >= 82) {
        scoreBadgeEl.textContent = '✨ 黃金配色・高度和諧';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-semibold';
      } else if (harmonyScore >= 68) {
        scoreBadgeEl.textContent = '👍 日常耐看・平衡自然';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold';
      } else {
        scoreBadgeEl.textContent = '🎨 撞色實驗・建議控制比例';
        scoreBadgeEl.className = 'text-xs px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-900 font-semibold';
      }

      ratioBarEl.classList.remove('hidden');
      ratioBarEl.innerHTML = chosen.map((item, i) => `
        <div style="width:${ratios[i]}%; background:${item.swatch.hex}; color:${getContrastTextColor(item.swatch.hex)}" class="flex items-center justify-center font-mono text-[10px] font-bold">
          ${ratios[i]}%
        </div>`).join('');

      infoEl.innerHTML = bestCombo
        ? `最接近圖鑑方案：<strong class="text-ink">${bestCombo.id} ${bestCombo.name}</strong>（平均色差 ΔE₀₀ ${bestAvgD.toFixed(1)}）。<br/><span class="text-ink-muted">${bestCombo.description}</span>`
        : '這是一組獨特的個人色彩配搭，建議依照上方色條面積比例控制主輔色。';

      state.sandboxLastPayload = {
        comboId: bestCombo ? bestCombo.id : 'CUSTOM',
        source: bestCombo ? bestCombo.source : 'custom',
        source_label: bestCombo ? bestCombo.source_label : '自由配搭沙盒',
        name: chosen.map(i => getSwatchPrimaryName(i.swatch)).join(' × '),
        description: bestCombo ? bestCombo.description : '由自由配搭沙盒自選組合而成的個人造型。',
        colors: chosen.map(i => i.swatch),
        ratios,
        slots: chosen.map((item, i) => ({
          ratio: ratios[i],
          color: item.swatch,
          itemId: item.id,
          itemName: item.name,
          itemCategory: item.category,
          itemImage: item.image
        }))
      };

      actionsEl.classList.remove('hidden');
      renderIcons(document.getElementById('qpanel-sandbox'));
    }

    async function analyzeSandboxWithGemini() {
      if (!state.sandboxLastPayload) { showToast('請先選擇至少 2 件衣物'); return; }
      const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (!apiKey) {
        showToast('請先於設定面板填入 Gemini API Key');
        document.getElementById('settings-modal').classList.remove('hidden');
        return;
      }
      const btn = document.getElementById('btn-sandbox-ai');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i> 點評中...`;
      renderIcons(btn);

      const itemsDesc = state.sandboxLastPayload.slots.map(s => `${s.itemName}（${s.itemCategory}・${getSwatchPrimaryName(s.color)} ${s.color.hex}）`).join('＋');
      const prompt = `你是一位專業香港時尚造型師。用戶喺「自由配搭沙盒」揀咗呢套衫：${itemsDesc}。請用自然港式繁體中文寫 60–90 字點評：分析色彩層次、材質配搭同面積比例，並給予 1 個實用微調建議。嚴格以純 JSON 回覆：{"comment":"你的點評"}`;

      try {
        const res = await GeminiModelManager.generateJson(apiKey, {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.4 }
        });
        if (res.data?.comment) {
          document.getElementById('sandbox-ai-text').textContent = res.data.comment;
          document.getElementById('sandbox-ai-box').classList.remove('hidden');
          showToast(`AI (${res.model}) 造型點評完成！`);
        }
      } catch (e) {
        showToast('AI 點評失敗：' + e.message);
      }
      btn.disabled = false;
      btn.innerHTML = orig;
      renderIcons(btn);
    }

    function switchQuickPickSubTab(sub) {
      state.quickpickSubTab = sub;
      ['match', 'ootd', 'sandbox', 'capsule'].forEach(k => {
        document.getElementById(`qpanel-${k}`).classList.toggle('hidden', k !== sub);
      });
      document.querySelectorAll('.qsub-btn').forEach(btn => {
        const active = btn.dataset.qsub === sub;
        btn.classList.toggle('bg-ink', active);
        btn.classList.toggle('text-white', active);
        btn.classList.toggle('text-ink-muted', !active);
      });
      if (sub === 'match') renderQuickPick();
      if (sub === 'ootd') renderOotdView();
      if (sub === 'sandbox') renderSandboxView();
      renderIcons(document.getElementById(`qpanel-${sub}`));
    }

    function switchDictSubTab(sub) {
      state.dictSubTab = sub;
      ['combos', 'swatches', 'draping'].forEach(k => {
        document.getElementById(`dpanel-${k}`).classList.toggle('hidden', k !== sub);
      });
      document.querySelectorAll('.dsub-btn').forEach(btn => {
        const active = btn.dataset.dsub === sub;
        btn.classList.toggle('bg-ink', active);
        btn.classList.toggle('text-white', active);
        btn.classList.toggle('text-ink-muted', !active);
      });
      if (sub === 'combos') renderDictionary();
      if (sub === 'swatches') renderSwatchEncyclopedia();
      if (sub === 'draping') renderDrapingView();
      renderIcons(document.getElementById(`dpanel-${sub}`));
    }

    // =========================================================================
    // 12. 頁籤切換與事件綁定
    // =========================================================================
    function switchTab(tabName) {
      state.activeTab = tabName;
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      document.getElementById(`tab-${tabName}`).classList.remove('hidden');

      document.querySelectorAll('.nav-btn').forEach(btn => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle('bg-white', active);
        btn.classList.toggle('text-ink', active);
        btn.classList.toggle('shadow-xs', active);
        btn.classList.toggle('text-ink-muted', !active);
      });

      document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle('text-ink', active);
        btn.classList.toggle('font-bold', active);
        btn.classList.toggle('text-ink-muted', !active);
      });

      if (tabName === 'quickpick') switchQuickPickSubTab(state.quickpickSubTab);
      if (tabName === 'tryon') updateTryonColorAndMatch(state.tryonRgb);
      if (tabName === 'radar') renderRadar();
      if (tabName === 'dictionary') switchDictSubTab(state.dictSubTab);
      const fab = document.getElementById('btn-mobile-fab-add');
      if (fab) fab.classList.toggle('hidden', tabName !== 'wardrobe');
      renderIcons(document.getElementById(`tab-${tabName}`));
    }

    function renderAllViews() {
      renderWardrobe();
      if (state.activeTab === 'quickpick') {
        if (state.quickpickSubTab === 'match') renderQuickPick();
        if (state.quickpickSubTab === 'ootd') renderOotdView();
      }
      if (state.activeTab === 'tryon') updateTryonColorAndMatch(state.tryonRgb);
      if (state.activeTab === 'radar') renderRadar();
      if (state.activeTab === 'dictionary') {
        if (state.dictSubTab === 'combos') renderDictionary();
        if (state.dictSubTab === 'swatches') renderSwatchEncyclopedia();
        if (state.dictSubTab === 'draping') renderDrapingView();
      }
    }

    let toastTimer = null;
    function showToast(msg, action = null) {
      const el = document.getElementById('toast');
      const msgEl = document.getElementById('toast-msg');
      const actEl = document.getElementById('toast-action');
      if (msgEl) msgEl.textContent = msg;
      else el.textContent = msg;

      if (actEl) {
        if (action && action.label && typeof action.onClick === 'function') {
          actEl.textContent = action.label;
          actEl.classList.remove('hidden');
          actEl.onclick = () => {
            clearTimeout(toastTimer);
            el.classList.add('hidden');
            action.onClick();
          };
        } else {
          actEl.classList.add('hidden');
          actEl.onclick = null;
        }
      }

      el.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.add('hidden'), action?.duration || 3000);
    }

    function bindEvents() {
      document.querySelectorAll('.nav-btn, .mobile-nav-btn').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
      });

      document.getElementById('global-source').addEventListener('change', (e) => {
        state.prefs.source = e.target.value;
        document.getElementById('dict-filter-source').value = e.target.value;
        localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify(state.prefs));
        updateDraftColorUI(state.draftRgb);
        renderAllViews();
      });
      document.getElementById('global-undertone').addEventListener('change', (e) => {
        state.prefs.undertone = e.target.value;
        localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify(state.prefs));
        renderAllViews();
      });
      document.getElementById('global-season').addEventListener('change', (e) => {
        state.prefs.season = e.target.value;
        localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify(state.prefs));
        renderAllViews();
      });

      // 拍照與檔案上傳互動
      const dropzone = document.getElementById('upload-dropzone');
      const fileInput = document.getElementById('garment-file-input');
      const cameraInput = document.getElementById('garment-camera-input');

      document.getElementById('btn-open-camera').addEventListener('click', (e) => { e.stopPropagation(); startCameraModal(); });
      document.getElementById('btn-retake-camera').addEventListener('click', (e) => { e.stopPropagation(); startCameraModal(); });
      document.getElementById('btn-pick-file').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });

      fileInput.addEventListener('change', (e) => loadGarmentImageFile(e.target.files[0]));
      cameraInput.addEventListener('change', (e) => {
        loadGarmentImageFile(e.target.files[0]);
        stopCameraStream();
        document.getElementById('camera-modal').classList.add('hidden');
      });

      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('border-ink'); });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('border-ink'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('border-ink');
        loadGarmentImageFile(e.dataTransfer.files[0]);
      });

      document.getElementById('btn-clear-image').addEventListener('click', (e) => {
        e.stopPropagation();
        state.draftImageBase64 = null;
        fileInput.value = '';
        cameraInput.value = '';
        document.getElementById('canvas-container').classList.add('hidden');
        document.getElementById('upload-placeholder').classList.remove('hidden');
        document.getElementById('ai-result-banner').classList.add('hidden');
      });

      // 相機彈窗控制
      document.getElementById('btn-close-camera').addEventListener('click', () => {
        stopCameraStream();
        document.getElementById('camera-modal').classList.add('hidden');
      });
      document.getElementById('btn-capture-photo').addEventListener('click', captureFromCamera);
      document.getElementById('btn-switch-facing').addEventListener('click', () => {
        state.cameraFacing = state.cameraFacing === 'environment' ? 'user' : 'environment';
        startCameraModal();
      });
      document.getElementById('btn-native-camera').addEventListener('click', () => {
        stopCameraStream();
        document.getElementById('camera-modal').classList.add('hidden');
        cameraInput.click();
      });

      // Canvas 吸管
      canvas.addEventListener('mousemove', (e) => pickColorAtPointer(e, false));
      canvas.addEventListener('mouseleave', () => { loupe.style.display = 'none'; });
      canvas.addEventListener('click', (e) => pickColorAtPointer(e, true));
      canvas.addEventListener('touchstart', (e) => { e.preventDefault(); pickColorAtPointer(e, true); }, { passive: false });

      document.getElementById('manual-color-picker').addEventListener('input', debounce((e) => {
        updateDraftColorUI(hexToRgb(e.target.value));
      }, 50));

      // AI 辨識
      document.getElementById('btn-ai-analyze').addEventListener('click', analyzeGarmentWithGemini);
      document.getElementById('btn-dismiss-ai-banner').addEventListener('click', () => {
        document.getElementById('ai-result-banner').classList.add('hidden');
      });

      // 儲存新衣物或更新編輯中的衣物
      document.getElementById('btn-cancel-edit').addEventListener('click', cancelEditGarment);
      document.getElementById('garment-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = document.getElementById('garment-name').value.trim();
        const priceVal = Number(document.getElementById('garment-price')?.value || 0);
        const price = priceVal > 0 ? Math.round(priceVal) : 0;
        const category = document.getElementById('garment-category').value;
        const material = document.getElementById('garment-material').value;
        const seasons = Array.from(document.querySelectorAll('#season-checkboxes input:checked')).map(c => c.value);
        if (!seasons.length) seasons.push('春', '秋');

        const hex = rgbToHex(state.draftRgb.r, state.draftRgb.g, state.draftRgb.b);
        const lab = rgbToLab(state.draftRgb.r, state.draftRgb.g, state.draftRgb.b);
        const sw = state.draftMatchedSwatch || findNearestSwatch(lab).swatch;

        if (state.editingItemId) {
          const idx = state.wardrobe.findIndex(i => i.id === state.editingItemId);
          if (idx !== -1) {
            const prev = state.wardrobe[idx];
            state.wardrobe[idx] = {
              ...prev,
              name, price, category, material, seasons,
              image: state.draftImageBase64 || (prev.image && !prev.image.startsWith('data:image/svg+xml') ? prev.image : generateGarmentSvgDataUrl(category, hex)),
              rgb: { ...state.draftRgb }, hex, lab, swatch: sw,
              deltaE: Number(state.draftDeltaE.toFixed(1))
            };
          }
          saveWardrobe();
          cancelEditGarment();
          renderAllViews();
          showToast(`已更新「${name}」！`);
        } else {
          state.wardrobe.unshift({
            id: 'item_' + Date.now(),
            name, price, category, material, seasons,
            image: state.draftImageBase64 || generateGarmentSvgDataUrl(category, hex),
            rgb: { ...state.draftRgb }, hex, lab, swatch: sw,
            deltaE: Number(state.draftDeltaE.toFixed(1))
          });

          saveWardrobe();
          e.target.reset();
          document.getElementById('btn-clear-image').click();
          closeGarmentDrawer();
          renderAllViews();
          showToast(`已將「${name}」存入衣櫃！`);
        }
      });

      document.getElementById('filter-wardrobe-search')?.addEventListener('input', debounce(renderWardrobe, 160));
      document.getElementById('filter-wardrobe-cat').addEventListener('change', renderWardrobe);
      document.getElementById('filter-wardrobe-color').addEventListener('change', renderWardrobe);

      // 晨間配搭：隨機抽取今日核心單品
      document.getElementById('btn-random-anchor')?.addEventListener('click', () => {
        const items = getSeasonFilteredWardrobe();
        if (!items.length) { showToast('目前季節衣櫃內未有衣物'); return; }
        const pool = items.length > 1 ? items.filter(i => i.id !== state.selectedAnchorId) : items;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        state.selectedAnchorId = pick.id;
        renderQuickPick();
        showToast(`今日靈感核心單品：${pick.name}`);
      });

      // 全域彈窗體驗優化：點擊遮罩背景或按 Esc 鍵即可關閉
      const modalIds = ['settings-modal', 'shopping-card-modal', 'magazine-modal', 'camera-modal', 'batch-modal'];
      modalIds.forEach(mid => {
        const mEl = document.getElementById(mid);
        if (!mEl) return;
        mEl.addEventListener('click', (e) => {
          if (e.target === mEl) {
            if (mid === 'camera-modal') stopCameraStream();
            mEl.classList.add('hidden');
          }
        });
      });
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        modalIds.forEach(mid => {
          const mEl = document.getElementById(mid);
          if (mEl && !mEl.classList.contains('hidden')) {
            if (mid === 'camera-modal') stopCameraStream();
            mEl.classList.add('hidden');
          }
        });
      });
      document.getElementById('filter-radar-target')?.addEventListener('change', renderRadar);
      document.getElementById('btn-seed-demo').addEventListener('click', loadDemoWardrobe);

      document.querySelectorAll('.style-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => { state.activeStyleTab = btn.dataset.style; renderQuickPick(); });
      });

      document.getElementById('dict-search').addEventListener('input', debounce(() => { state.dictLimit = 36; renderDictionary(); }, 180));
      ['dict-filter-source', 'dict-filter-type', 'dict-filter-cat'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => { state.dictLimit = 36; renderDictionary(); });
      });
      document.getElementById('btn-dict-load-more').addEventListener('click', () => { state.dictLimit += 48; renderDictionary(); });

      // 動態掃描資料夾與多檔 JSON 匯入
      document.getElementById('banner-folder-input').addEventListener('change', (e) => handleJsonFilesUpload(e.target.files, 'replace'));
      document.getElementById('banner-json-input').addEventListener('change', (e) => handleJsonFilesUpload(e.target.files, 'replace'));
      document.getElementById('modal-folder-input').addEventListener('change', (e) => handleJsonFilesUpload(e.target.files, 'replace'));
      document.getElementById('modal-json-input').addEventListener('change', (e) => handleJsonFilesUpload(e.target.files, 'replace'));
      document.getElementById('modal-json-append-input').addEventListener('change', (e) => handleJsonFilesUpload(e.target.files, 'append'));

      // 設定彈窗（桌面與手機端共用）
      const openSettingsModal = async () => {
        document.getElementById('gemini-api-key').value = localStorage.getItem(STORAGE_KEYS.API_KEY) || '';
        document.getElementById('settings-modal').classList.remove('hidden');
        const stEl = document.getElementById('settings-storage-status');
        if (stEl) stEl.innerHTML = await WardrobeDB.getStatusText();
        GeminiModelManager.refreshStatusUI(false);
      };
      document.getElementById('btn-open-settings').addEventListener('click', openSettingsModal);
      document.getElementById('btn-open-settings-mobile')?.addEventListener('click', openSettingsModal);
      document.getElementById('btn-close-settings').addEventListener('click', () => {
        document.getElementById('settings-modal').classList.add('hidden');
      });
      document.getElementById('btn-save-apikey').addEventListener('click', async () => {
        const key = document.getElementById('gemini-api-key').value.trim();
        GeminiModelManager.clearCache();
        if (key) {
          localStorage.setItem(STORAGE_KEYS.API_KEY, key);
          showToast('已儲存 Gemini API Key，正在掃描可用模型...');
          await GeminiModelManager.refreshStatusUI(true);
        } else {
          localStorage.removeItem(STORAGE_KEYS.API_KEY);
          GeminiModelManager.refreshStatusUI(false);
          showToast('已移除 Gemini API Key');
        }
      });
      document.getElementById('btn-rescan-gemini-models')?.addEventListener('click', async () => {
        const key = localStorage.getItem(STORAGE_KEYS.API_KEY);
        if (!key) { showToast('請先輸入並儲存 Gemini API Key'); return; }
        await GeminiModelManager.refreshStatusUI(true);
        showToast('已重新掃描並排序可用模型！');
      });
      document.getElementById('btn-clear-json-cache').addEventListener('click', async () => {
        await WardrobeDB.del(STORAGE_KEYS.COMBOS_CACHE);
        showToast('已清除 IndexedDB 快取，將重新掃描目錄');
        loadDataset();
      });

      document.getElementById('btn-export-wardrobe').addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(state.wardrobe, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `wardrobe-backup-${new Date().toISOString().slice(0,10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });
      document.getElementById('import-wardrobe-input').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          try {
            const items = JSON.parse(ev.target.result);
            if (!Array.isArray(items)) throw new Error();
            state.wardrobe = items;
            saveWardrobe();
            renderAllViews();
            showToast(`成功匯入 ${items.length} 件衣物！`);
          } catch { showToast('衣櫃備份檔案格式不正確'); }
        };
        reader.readAsText(file);
      });
      document.getElementById('btn-reset-wardrobe').addEventListener('click', () => {
        if (!confirm('確定要清空衣櫃內所有衣物嗎？此操作無法復原。')) return;
        state.wardrobe = [];
        state.selectedAnchorId = null;
        saveWardrobe();
        renderAllViews();
        showToast('已清空所有衣物');
      });

      document.getElementById('btn-close-sc').addEventListener('click', () => {
        document.getElementById('shopping-card-modal').classList.add('hidden');
      });
      document.getElementById('btn-download-sc').addEventListener('click', downloadShoppingCardPng);
      document.getElementById('btn-copy-sc-hex').addEventListener('click', () => {
        if (!state.activeShoppingCard) return;
        navigator.clipboard?.writeText(state.activeShoppingCard.swatch.hex);
        showToast(`已複製色碼 ${state.activeShoppingCard.swatch.hex}`);
      });
      document.getElementById('btn-sc-ai-keywords').addEventListener('click', generateAiKeywordsForModal);

      // ---- 網購試襯雷達事件綁定 ----
      const tryonFileInput = document.getElementById('tryon-file-input');
      const tryonDropzone = document.getElementById('tryon-dropzone');

      document.getElementById('btn-tryon-pick').addEventListener('click', () => tryonFileInput.click());
      tryonFileInput.addEventListener('change', (e) => loadTryonImageFile(e.target.files[0]));

      document.getElementById('btn-tryon-paste').addEventListener('click', async () => {
        try {
          const clipItems = await navigator.clipboard.read();
          for (const item of clipItems) {
            const imgType = item.types.find(t => t.startsWith('image/'));
            if (imgType) {
              const blob = await item.getType(imgType);
              loadTryonImageFile(blob);
              return;
            }
          }
          showToast('剪貼簿內未偵測到圖片，請先截圖或複製圖片再試');
        } catch (err) {
          showToast('請直接按 Ctrl+V / Cmd+V 貼上圖片，或點擊「選取商品截圖」');
        }
      });

      // 全域 Ctrl+V 貼上支援（於網購試襯分頁自動生效）
      window.addEventListener('paste', (e) => {
        if (state.activeTab !== 'tryon') return;
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) { loadTryonImageFile(file); e.preventDefault(); return; }
          }
        }
      });

      tryonDropzone.addEventListener('dragover', (e) => { e.preventDefault(); tryonDropzone.classList.add('border-ink'); });
      tryonDropzone.addEventListener('dragleave', () => tryonDropzone.classList.remove('border-ink'));
      tryonDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        tryonDropzone.classList.remove('border-ink');
        loadTryonImageFile(e.dataTransfer.files[0]);
      });

      document.getElementById('btn-tryon-clear').addEventListener('click', () => {
        state.tryonImageBase64 = null;
        tryonFileInput.value = '';
        document.getElementById('tryon-canvas-wrap').classList.add('hidden');
        document.getElementById('tryon-placeholder').classList.remove('hidden');
        document.getElementById('tryon-ai-verdict').classList.add('hidden');
      });

      const pickTryonColor = (e) => {
        const rect = tryonCanvas.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        const x = Math.min(tryonCanvas.width - 1, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * tryonCanvas.width)));
        const y = Math.min(tryonCanvas.height - 1, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * tryonCanvas.height)));
        const px = tryonCtx.getImageData(x, y, 1, 1).data;
        updateTryonColorAndMatch({ r: px[0], g: px[1], b: px[2] });
        showToast(`已微調取色 ${rgbToHex(px[0], px[1], px[2])}`);
      };
      tryonCanvas.addEventListener('click', pickTryonColor);
      tryonCanvas.addEventListener('touchstart', (e) => { e.preventDefault(); pickTryonColor(e); }, { passive: false });

      document.getElementById('tryon-color-picker').addEventListener('input', debounce((e) => updateTryonColorAndMatch(hexToRgb(e.target.value)), 80));
      document.getElementById('tryon-category').addEventListener('change', renderTryonResults);
      document.getElementById('tryon-name').addEventListener('input', debounce(renderTryonResults, 180));
      document.getElementById('btn-tryon-ai').addEventListener('click', analyzeTryonWithGemini);

      document.getElementById('btn-tryon-save').addEventListener('click', () => {
        const cat = document.getElementById('tryon-category').value;
        const hex = rgbToHex(state.tryonRgb.r, state.tryonRgb.g, state.tryonRgb.b);
        const lab = rgbToLab(state.tryonRgb.r, state.tryonRgb.g, state.tryonRgb.b);
        const sw = state.tryonMatchedSwatch || findNearestSwatch(lab).swatch;
        const name = document.getElementById('tryon-name').value.trim() || `${getSwatchPrimaryName(sw)}${cat}`;
        state.wardrobe.unshift({
          id: 'item_' + Date.now(),
          name, category: cat, material: '棉', seasons: ['春', '秋'],
          image: state.tryonImageBase64 || generateGarmentSvgDataUrl(cat, hex),
          rgb: { ...state.tryonRgb }, hex, lab, swatch: sw,
          deltaE: Number(state.tryonDeltaE.toFixed(1))
        });
        saveWardrobe();
        renderAllViews();
        showToast(`已將「${name}」正式存入我的衣櫃！`);
      });

      // ---- 新增 5 大功能事件綁定 ----
      document.getElementById('filter-wardrobe-sort').addEventListener('change', renderWardrobe);

      document.querySelectorAll('.qsub-btn').forEach(btn => {
        btn.addEventListener('click', () => switchQuickPickSubTab(btn.dataset.qsub));
      });
      document.querySelectorAll('.dsub-btn').forEach(btn => {
        btn.addEventListener('click', () => switchDictSubTab(btn.dataset.dsub));
      });

      // 天文台天氣連動
      document.getElementById('hko-district-select').addEventListener('change', (e) => {
        state.hkoDistrict = e.target.value;
        localStorage.setItem(STORAGE_KEYS.HKO_DISTRICT, state.hkoDistrict);
        fetchHkoWeather(false);
      });
      document.getElementById('btn-refresh-hko').addEventListener('click', () => fetchHkoWeather(false));
      document.getElementById('btn-apply-hko').addEventListener('click', () => {
        if (!state.hkoWeather?.recSeason) { showToast('尚未取得天文台氣溫數據'); return; }
        state.prefs.season = state.hkoWeather.recSeason;
        document.getElementById('global-season').value = state.prefs.season;
        localStorage.setItem(STORAGE_KEYS.PREFS, JSON.stringify(state.prefs));
        renderAllViews();
        showToast(`已依香港天文台氣溫（${state.hkoWeather.temp}°C）切換至「${state.prefs.season}季」衣櫃！`);
      });

      // 旅行膠囊衣櫃生成
      document.getElementById('btn-generate-capsule').addEventListener('click', generateCapsuleWardrobe);

      // 色票百科篩選
      document.getElementById('swatch-search').addEventListener('input', debounce(() => { state.swatchLimit = 60; renderSwatchEncyclopedia(); }, 180));
      ['swatch-filter-cat', 'swatch-filter-tone'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => { state.swatchLimit = 60; renderSwatchEncyclopedia(); });
      });
      document.getElementById('btn-swatch-load-more').addEventListener('click', () => { state.swatchLimit += 60; renderSwatchEncyclopedia(); });

      // 數碼測色布
      document.getElementById('btn-drape-compare').addEventListener('click', () => {
        state.drapingMode = 'compare';
        document.getElementById('btn-drape-compare').className = 'px-2.5 py-1 rounded bg-ink text-white font-medium transition';
        document.getElementById('btn-drape-single').className = 'px-2.5 py-1 rounded text-ink-muted hover:text-ink font-medium transition';
        updateDrapeStage();
      });
      document.getElementById('btn-drape-single').addEventListener('click', () => {
        state.drapingMode = 'single';
        document.getElementById('btn-drape-single').className = 'px-2.5 py-1 rounded bg-ink text-white font-medium transition';
        document.getElementById('btn-drape-compare').className = 'px-2.5 py-1 rounded text-ink-muted hover:text-ink font-medium transition';
        updateDrapeStage();
      });
      document.getElementById('draping-file-input').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          const imgEl = document.getElementById('draping-selfie-img');
          imgEl.src = ev.target.result;
          imgEl.classList.remove('hidden');
          document.getElementById('draping-selfie-placeholder').classList.add('hidden');
          showToast('已載入自拍！點選右側色塊即可測色');
        };
        reader.readAsDataURL(file);
      });
      document.getElementById('btn-drape-random').addEventListener('click', () => {
        const wList = window.__drapeWarmList || [];
        const cList = window.__drapeCoolList || [];
        if (wList.length) state.drapingWarmSwatch = wList[Math.floor(Math.random() * wList.length)];
        if (cList.length) state.drapingCoolSwatch = cList[Math.floor(Math.random() * cList.length)];
        state.drapingSingleSwatch = Math.random() > 0.5 ? state.drapingWarmSwatch : state.drapingCoolSwatch;
        renderDrapingView();
      });


      // 手機端「＋ 新增衣物」浮動按鈕與抽屜關閉 (#4)
      document.getElementById('btn-mobile-fab-add')?.addEventListener('click', () => {
        if (state.editingItemId) cancelEditGarment();
        openGarmentDrawer();
      });
      document.getElementById('btn-close-garment-sheet')?.addEventListener('click', closeGarmentDrawer);
      document.getElementById('garment-form-drawer')?.addEventListener('click', (e) => {
        if (e.target.id === 'garment-form-drawer') closeGarmentDrawer();
      });

      // 1:1 裁切縮放與雜誌白框 (#6)
      document.getElementById('crop-zoom-range')?.addEventListener('input', (e) => {
        state.cropZoom = Number(e.target.value || 1);
        refreshCropPreview();
      });
      document.getElementById('crop-editorial-frame')?.addEventListener('change', (e) => {
        state.cropEditorialFrame = e.target.checked;
        refreshCropPreview();
      });

      // 多圖批量上傳與 AI 佇列 (#5)
      document.getElementById('batch-upload-input')?.addEventListener('change', (e) => {
        handleBatchFilesSelected(e.target.files);
        e.target.value = '';
      });
      document.getElementById('btn-close-batch')?.addEventListener('click', () => document.getElementById('batch-modal').classList.add('hidden'));
      document.getElementById('btn-batch-cancel')?.addEventListener('click', () => document.getElementById('batch-modal').classList.add('hidden'));
      document.getElementById('btn-batch-ai-all')?.addEventListener('click', runBatchAiQueue);
      document.getElementById('btn-batch-save-all')?.addEventListener('click', saveBatchQueueToWardrobe);

      // 自由配搭沙盒 (#7)
      document.getElementById('btn-sandbox-clear')?.addEventListener('click', () => {
        state.sandboxIds = [];
        document.getElementById('sandbox-ai-box').classList.add('hidden');
        renderSandboxView();
      });
      document.getElementById('btn-sandbox-ai')?.addEventListener('click', analyzeSandboxWithGemini);
      document.getElementById('btn-sandbox-ootd')?.addEventListener('click', () => recordOotdPayload(state.sandboxLastPayload));
      document.getElementById('btn-sandbox-magazine')?.addEventListener('click', () => generateMagazineFlatlay(state.sandboxLastPayload));

      // 雜誌風穿搭平鋪圖彈窗
      document.getElementById('btn-close-magazine').addEventListener('click', () => {
        document.getElementById('magazine-modal').classList.add('hidden');
      });
      document.getElementById('btn-download-magazine').addEventListener('click', () => {
        if (!state.lastMagazineDataUrl) return;
        const a = document.createElement('a');
        a.download = state.lastMagazineFilename;
        a.href = state.lastMagazineDataUrl;
        a.click();
        showToast('已下載 9:16 雜誌風穿搭平鋪圖！');
      });
      document.getElementById('btn-share-magazine').addEventListener('click', async () => {
        if (!state.lastMagazineDataUrl) return;
        try {
          const blob = await (await fetch(state.lastMagazineDataUrl)).blob();
          const file = new File([blob], state.lastMagazineFilename, { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ title: '配色衣櫃 · 今日穿搭', files: [file] });
            return;
          }
        } catch (err) {}
        document.getElementById('btn-download-magazine').click();
      });
    }

    // =========================================================================
    // 13. PWA Service Worker 註冊、桌面安裝提示與離線偵測
    // =========================================================================
    let deferredPwaPrompt = null;

    function initPWA() {
      const installBtns = [
        document.getElementById('btn-install-pwa'),
        document.getElementById('btn-install-pwa-mobile')
      ].filter(Boolean);

      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPwaPrompt = e;
        installBtns.forEach(b => b.classList.remove('hidden'));
      });

      installBtns.forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!deferredPwaPrompt) return;
          deferredPwaPrompt.prompt();
          const { outcome } = await deferredPwaPrompt.userChoice;
          if (outcome === 'accepted') {
            showToast('已開始安裝「配色衣櫃」至您的桌面！');
          }
          deferredPwaPrompt = null;
          installBtns.forEach(b => b.classList.add('hidden'));
        });
      });

      window.addEventListener('appinstalled', () => {
        deferredPwaPrompt = null;
        installBtns.forEach(b => b.classList.add('hidden'));
        showToast('「配色衣櫃」已成功安裝，現在可於離線環境使用！');
      });

      window.addEventListener('offline', () => showToast('目前處於離線模式，將自動使用本機快取資料'));
      window.addEventListener('online', () => showToast('網路連線已恢復'));

      // 僅在 HTTPS 或 localhost 環境註冊 Service Worker（避免 file:// 報錯）
      const isSecureContextForSW = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
      if ('serviceWorker' in navigator && isSecureContextForSW) {
        window.addEventListener('load', () => {
          navigator.serviceWorker.register('./sw.js').catch((err) => {
            console.warn('Service Worker 註冊失敗:', err);
          });
        });
      }
    }

    // =========================================================================
    // 14. 應用程式啟動（非同步載入 IndexedDB 與配色資料庫）
    // =========================================================================
    (async function init() {
      try {
        const savedPrefs = JSON.parse(localStorage.getItem(STORAGE_KEYS.PREFS) || '{}');
        if (savedPrefs.undertone) state.prefs.undertone = savedPrefs.undertone;
        if (savedPrefs.season) state.prefs.season = savedPrefs.season;
        if (savedPrefs.source) state.prefs.source = savedPrefs.source;
      } catch (e) {}

      document.getElementById('global-undertone').value = state.prefs.undertone;
      document.getElementById('global-season').value = state.prefs.season;

      const savedDist = localStorage.getItem(STORAGE_KEYS.HKO_DISTRICT);
      if (savedDist) state.hkoDistrict = savedDist;

      initPWA();
      await loadWardrobe();
      await loadOotdData();
      bindEvents();
      switchTab('wardrobe');
      await loadDataset();
      fetchHkoWeather(true);
      lucide.createIcons();
    })();
  
import { STORAGE_KEYS } from './db.js';

export const GeminiModelManager = (() => {
  const CACHE_TTL_MS = 30 * 60 * 1000;
  const STATIC_FALLBACK = [
    'gemini-3-flash-preview',
    'gemini-3-pro-preview',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash'
  ];
  let cache = { apiKey: null, models: null, scannedAt: 0, source: 'static' };

  function isEligibleModel(m) {
    const methods = m?.supportedGenerationMethods || [];
    if (!methods.includes('generateContent')) return false;
    const id = String(m?.name || '').replace(/^models\//, '').toLowerCase();
    if (!id.startsWith('gemini-')) return false;
    const excluded = /(embedding|aqa|imagen|veo|tts|audio|image|live|robotics|computer-use|deep-research|bisociate|customtools|gemma|learnlm|nano)/i;
    if (excluded.test(id)) return false;
    return true;
  }

  function scoreModel(id) {
    let score = 0;
    const lower = id.toLowerCase();
    const verMatch = lower.match(/^gemini-(\d+)(?:\.(\d+))?/);
    const major = verMatch ? parseInt(verMatch[1], 10) : 1;
    const minor = verMatch && verMatch[2] ? parseInt(verMatch[2], 10) : 0;
    score += (major * 1000) + (minor * 100);
    if (lower.includes('flash-lite')) score += 20;
    else if (lower.includes('flash')) score += 60;
    else if (lower.includes('pro')) score += 45;
    else score += 10;
    if (lower.includes('-latest')) score += 8;
    if (lower.includes('preview')) score -= 6;
    if (lower.includes('exp')) score -= 12;
    if (/-\d{3,}$|-\d{2}-\d{2,4}/.test(lower)) score -= 15;
    if (lower.includes('thinking')) score -= 5;
    return score;
  }

  async function discoverModels(apiKey, forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cache.apiKey === apiKey && cache.models?.length && (now - cache.scannedAt) < CACHE_TTL_MS) {
      return { models: cache.models, source: cache.source };
    }
    try {
      const allModels = [];
      let pageToken = '';
      let guard = 0;
      do {
        const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
        const res = await fetch(url);
        if (!res.ok) {
          if (res.status === 400 || res.status === 401 || res.status === 403) {
            throw new Error(`API Key 無效或權限不足 (HTTP ${res.status})`);
          }
          break;
        }
        const data = await res.json();
        if (Array.isArray(data.models)) allModels.push(...data.models);
        pageToken = data.nextPageToken || '';
        guard++;
      } while (pageToken && guard < 3);

      const eligible = allModels.filter(isEligibleModel).map(m => String(m.name).replace(/^models\//, ''));
      const unique = Array.from(new Set(eligible));
      if (unique.length > 0) {
        unique.sort((a, b) => scoreModel(b) - scoreModel(a));
        const ranked = unique.slice(0, 8);
        cache = { apiKey, models: ranked, scannedAt: now, source: 'live' };
        return { models: ranked, source: 'live' };
      }
    } catch (err) {
      console.warn('Gemini 動態模型掃描失敗，將使用內建後備清單:', err);
      if (/API Key 無效/.test(err.message)) throw err;
    }
    cache = { apiKey, models: [...STATIC_FALLBACK], scannedAt: now, source: 'fallback' };
    return { models: [...STATIC_FALLBACK], source: 'fallback' };
  }

  async function generateJson(apiKey, requestBody) {
    const { models } = await discoverModels(apiKey, false);
    let lastError = null;
    for (const model of models) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody)
        });
        if (!response.ok) {
          lastError = `HTTP ${response.status} (${model})`;
          if (response.status === 401 || response.status === 403) {
            throw new Error(`API Key 無效或無權限 (HTTP ${response.status})`);
          }
          continue;
        }
        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const textPart = parts.find(p => p.text && !p.thought) || parts[parts.length - 1];
        const text = textPart?.text;
        if (!text) { lastError = `空回應 (${model})`; continue; }
        const cleaned = text.replace(/```json|```/gi, '').trim();
        const parsed = JSON.parse(cleaned);
        return { data: parsed, model };
      } catch (err) {
        if (/API Key 無效/.test(err.message)) throw err;
        lastError = `${err.message} (${model})`;
      }
    }
    throw new Error(lastError || '所有可用模型均無法回應，請檢查網路或 API 配額');
  }

  function clearCache() {
    cache = { apiKey: null, models: null, scannedAt: 0, source: 'static' };
  }

  async function refreshStatusUI(forceRefresh = false) {
    const el = document.getElementById('settings-gemini-models');
    if (!el) return;
    const apiKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
    if (!apiKey) { el.textContent = '尚未設定 API Key'; return; }
    el.textContent = '正在掃描可用模型...';
    try {
      const { models, source } = await discoverModels(apiKey, forceRefresh);
      const tag = source === 'live' ? '即時掃描' : '內建後備';
      const chain = models.slice(0, 3).join(' → ') + (models.length > 3 ? ` 等 ${models.length} 個` : '');
      el.innerHTML = `<span class="font-medium text-ink">${tag}首選：</span><code class="font-mono text-accent-indigo">${models[0]}</code> <span class="text-[10px] opacity-80">(${chain})</span>`;
      el.title = `完整降級序列：${models.join(' → ')}`;
    } catch (err) {
      el.innerHTML = `<span class="text-red-700">${err.message}</span>`;
    }
  }

  return { discoverModels, generateJson, clearCache, refreshStatusUI };
})();

export function normalizeAiCategory(raw) {
  if (!raw) return '上衣';
  const s = String(raw);
  if (/外套|大衣|夾克|西裝|風衣|羽絨|開襟|衛衣外套|coat|jacket|blazer/i.test(s)) return '外套';
  if (/下身|褲|裙|牛仔褲|西褲|短褲|半身裙|pants|trousers|skirt|jeans/i.test(s)) return '下身';
  if (/連身|套裝|洋裝|連衣裙|吊帶裙|dress|jumpsuit|suit/i.test(s)) return '連身/套裝';
  if (/鞋|靴|涼鞋|波鞋|皮鞋|運動鞋|shoe|boot|sneaker/i.test(s)) return '鞋履';
  if (/配飾|袋|包|帽|圍巾|領帶|皮帶|眼鏡|飾品|襪|bag|hat|scarf|accessory/i.test(s)) return '配飾';
  if (/上衣|恤衫|襯衫|T恤|毛衣|衛衣|針織衫|背心|top|shirt|tee|sweater/i.test(s)) return '上衣';
  return '上衣';
}

export function normalizeAiMaterial(raw) {
  if (!raw) return '其他';
  const s = String(raw);
  if (/丹寧|牛仔|denim/i.test(s)) return '丹寧';
  if (/針織|毛線|粗針|細針|羅紋|knit/i.test(s)) return '針織';
  if (/羊毛|羊絨|呢絨|毛呢|格紋毛|wool|cashmere/i.test(s)) return '羊毛';
  if (/皮革|真皮|仿皮|麂皮|皮質|leather|suede/i.test(s)) return '皮革';
  if (/絲綢|真絲|緞面|雪紡|絲質|silk|satin/i.test(s)) return '絲綢';
  if (/亞麻|苧麻|麻質|棉麻|麻|linen/i.test(s)) return '麻';
  if (/棉|帆布|燈芯絨|法蘭絨|牛津布|cotton|canvas/i.test(s)) return '棉';
  return '其他';
}

export function normalizeAiSeasons(raw) {
  const valid = ['春', '夏', '秋', '冬'];
  const text = Array.isArray(raw) ? raw.join(',') : String(raw || '');
  const result = [];
  if (/春|spring/i.test(text)) result.push('春');
  if (/夏|summer/i.test(text)) result.push('夏');
  if (/秋|autumn|fall/i.test(text)) result.push('秋');
  if (/冬|winter/i.test(text)) result.push('冬');
  if (/四季|全年|all/i.test(text)) return [...valid];
  return result.length ? result : ['春', '秋'];
}

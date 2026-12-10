import { deltaE, rgbToLab, labToLch, getShoppingColorTerm } from './color.js';

export function matchDistinctWardrobeToCombo(comboColors, wardrobeItems, threshold = 12.5) {
  const n = comboColors.length;
  const candLists = comboColors.map(c => {
    const list = [];
    for (const wItem of wardrobeItems) {
      const d = deltaE(wItem.lab, c.lab);
      if (d < threshold) list.push({ item: wItem, d });
    }
    list.sort((a, b) => a.d - b.d);
    return list.slice(0, n);
  });

  let bestMatchCount = -1;
  let bestScore = Infinity;
  let bestAssignment = new Array(n).fill(null);

  const usedIds = new Set();
  const usedCats = new Map();
  const current = new Array(n).fill(null);

  function dfs(idx, matched, score) {
    if (matched + (n - idx) < bestMatchCount) return;
    if (idx === n) {
      if (matched > bestMatchCount || (matched === bestMatchCount && score < bestScore)) {
        bestMatchCount = matched;
        bestScore = score;
        bestAssignment = [...current];
      }
      return;
    }

    for (const cand of candLists[idx]) {
      if (usedIds.has(cand.item.id)) continue;
      const catCnt = usedCats.get(cand.item.category) || 0;
      usedIds.add(cand.item.id);
      usedCats.set(cand.item.category, catCnt + 1);
      current[idx] = cand.item;

      dfs(idx + 1, matched + 1, score + cand.d + (catCnt > 0 ? 4 : 0));

      current[idx] = null;
      usedIds.delete(cand.item.id);
      if (catCnt === 0) usedCats.delete(cand.item.category);
      else usedCats.set(cand.item.category, catCnt);
    }

    dfs(idx + 1, matched, score);
  }

  dfs(0, 0, 0);

  const ownedPairs = [];
  const missingColors = [];
  for (let i = 0; i < n; i++) {
    if (bestAssignment[i]) ownedPairs.push({ color: comboColors[i], item: bestAssignment[i] });
    else missingColors.push(comboColors[i]);
  }
  return { ownedPairs, missingColors };
}

export function recommendMissingPiece(swatch, ownedPairs = [], prefsSeason = 'all', fullWardrobe = []) {
  const shopColor = getShoppingColorTerm(swatch);
  const lab = swatch.lab || rgbToLab(swatch.rgb.r, swatch.rgb.g, swatch.rgb.b);
  const lch = labToLch(lab);
  const ownedItems = ownedPairs.map(p => p.item).filter(Boolean);
  const ownedCats = new Set(ownedItems.map(i => i.category));
  const ownedMats = new Set(ownedItems.map(i => i.material));

  let season = prefsSeason;
  if (season === 'all' && ownedItems.length) {
    const sCounts = { '春': 0, '夏': 0, '秋': 0, '冬': 0 };
    ownedItems.forEach(i => (i.seasons || []).forEach(s => { if (sCounts[s] !== undefined) sCounts[s]++; }));
    const topS = Object.entries(sCounts).sort((a, b) => b[1] - a[1])[0];
    if (topS && topS[1] > 0) season = topS[0];
  }
  const seasonPrefix = (season && season !== 'all') ? `${season}季 ` : '';

  const hasSkirtStyle = fullWardrobe.some(w => w.category === '連身/套裝' || /裙/.test(w.name || ''));
  const isSmartTexture = ownedMats.has('羊毛') || ownedMats.has('絲綢') || ownedMats.has('皮革');
  const isVividAccent = (lch.c > 56 && lab.l > 50);

  let targetCategory = '配飾';
  if (ownedCats.has('連身/套裝')) {
    targetCategory = (!ownedCats.has('外套') && season !== '夏') ? '外套' : (!ownedCats.has('鞋履') ? '鞋履' : '配飾');
  } else if (!ownedCats.has('上衣') && (ownedCats.has('下身') || ownedCats.has('外套') || ownedCats.has('鞋履'))) {
    targetCategory = '上衣';
  } else if (!ownedCats.has('下身') && (ownedCats.has('上衣') || ownedCats.has('外套') || ownedCats.has('鞋履'))) {
    targetCategory = (isVividAccent && !ownedCats.has('配飾')) ? '配飾' : '下身';
  } else if (!ownedCats.has('外套') && season !== '夏') {
    targetCategory = '外套';
  } else if (!ownedCats.has('鞋履')) {
    targetCategory = '鞋履';
  } else {
    targetCategory = '配飾';
  }

  const catalogByCat = {
    '上衣': season === '夏'
      ? ['純棉短袖T恤', '亞麻短袖恤衫', '針織Polo衫']
      : season === '冬'
        ? ['高領針織冷衫', '羊毛圓領毛衣', '重磅長袖衛衣']
        : (isSmartTexture ? ['針織上衣', '牛津長袖恤衫', '細針織冷衫'] : ['寬鬆針織上衣', '牛津恤衫', '重磅衛衣']),
    '下身': season === '夏'
      ? (hasSkirtStyle ? ['棉麻寬褲', '休閒短褲', '半身裙'] : ['棉麻直筒褲', '寬鬆休閒短褲', '薄款西褲'])
      : season === '冬'
        ? (hasSkirtStyle ? ['羊毛直筒西褲', '燈芯絨長褲', '毛呢半身裙'] : ['燈芯絨長褲', '羊毛直筒西褲', '厚磅工裝褲'])
        : (hasSkirtStyle ? ['直筒休閒長褲', '高腰西褲', '半身裙'] : (isSmartTexture ? ['直筒休閒西褲', '燈芯絨長褲', '直筒卡其褲'] : ['直筒休閒長褲', '工裝長褲', '寬鬆牛仔褲'])),
    '外套': season === '冬'
      ? ['羊毛大衣', '夾棉工裝外套', '針織開衫外套']
      : season === '夏'
        ? ['薄款襯衫外套', '輕薄針織開衫', '亞麻防曬外套']
        : ['開衫針織外套', '工裝夾克', '短款風衣外套'],
    '鞋履': isSmartTexture
      ? ['皮革樂福鞋', '麂皮德訓鞋', '極簡波鞋']
      : ['簡約帆布鞋', '復古德訓鞋', '休閒波鞋'],
    '配飾': (season === '冬' || season === '秋')
      ? ['皮革斜揹袋', '羊毛圍巾', '針織冷帽']
      : ['皮革斜揹袋', '帆布托特包', '棒球帽']
  };

  const primaryItems = catalogByCat[targetCategory] || ['百搭單品'];
  const keywords = primaryItems.map((item, i) =>
    (i === 0 && (targetCategory === '上衣' || targetCategory === '外套'))
      ? `${shopColor} ${seasonPrefix}${item}`.trim()
      : `${shopColor} ${item}`
  );

  const secondaryCats = ['上衣', '下身', '外套', '配飾', '鞋履'].filter(c => c !== targetCategory && !ownedCats.has(c));
  for (const sc of secondaryCats.slice(0, 2)) {
    const scItem = (catalogByCat[sc] || [])[0];
    if (scItem) keywords.push(`${shopColor} ${scItem}`);
  }

  const uniqueKeywords = Array.from(new Set(keywords)).slice(0, 5);
  const actionPhrase = isVividAccent && targetCategory === '配飾'
    ? `此色明度與飽和度較高，建議以小面積「${targetCategory}」（如 ${shopColor}${primaryItems[0]} 或 ${primaryItems[1]}）作亮點點綴`
    : `只需補購一件此色「${targetCategory}」（如 ${shopColor}${primaryItems[0]} 或 ${primaryItems[1]}）`;

  return {
    targetCategory,
    shopColor,
    primaryItems,
    searchKeyword: uniqueKeywords[0],
    keywords: uniqueKeywords,
    actionPhrase
  };
}

export function openExternalShop(platform, keyword, onEmpty) {
  const q = (keyword || '').trim();
  if (!q) { if (onEmpty) onEmpty(); return; }
  const enc = encodeURIComponent(q);
  const urls = {
    pdd: `https://mobile.yangkeduo.com/search_result.html?search_key=${enc}`,
    taobao: `https://s.taobao.com/search?q=${enc}`
  };
  window.open(urls[platform] || urls.pdd, '_blank', 'noopener,noreferrer');
}

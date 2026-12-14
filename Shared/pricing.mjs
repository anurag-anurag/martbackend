export const WHOLE_UNITS = Object.freeze([
  'piece',
  'sachet',
  'mala',
  'strip',
  'packet',
  'pair',
  'dozen',
  'box',
  'carton',
  'bundle',
  'bottle',
]);

export const FRACTIONAL_UNITS = Object.freeze([
  'kilogram',
  'gram',
  'litre',
  'millilitre',
]);

export const ALL_UNITS = Object.freeze([...WHOLE_UNITS, ...FRACTIONAL_UNITS]);

export const isWholeUnit = (unit = 'piece') => !FRACTIONAL_UNITS.includes(String(unit).toLowerCase());

export const divider = (value, numer, denom) =>
  Number((BigInt(value) * BigInt(numer) + BigInt(denom) / 2n) / BigInt(denom));

export const retailDay = (date = new Date(), zone = 'Asia/Kolkata') =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

export const offerActive = (product, day = retailDay()) =>
  (!product.offerStart || product.offerStart <= day) &&
  (!product.offerEnd || product.offerEnd >= day);

const ruleActiveOn = (rule, day) =>
  rule &&
  rule.active !== false &&
  (!rule.startDate || rule.startDate <= day) &&
  (!rule.endDate || rule.endDate >= day);

export const VARIANT_TYPES = Object.freeze([
  'design',
  'model',
  'character',
  'colour',
  'shade',
  'size',
  'fragrance',
  'material',
  'pattern',
  'finish',
  'custom',
]);

const VARIANT_LABELS = {
  design: ['Design', 'डिज़ाइन'],
  model: ['Model', 'मॉडल'],
  character: ['Character', 'कैरेक्टर'],
  colour: ['Colour', 'रंग'],
  color: ['Colour', 'रंग'],
  shade: ['Shade', 'शेड'],
  size: ['Size', 'साइज़'],
  fragrance: ['Fragrance', 'खुशबू'],
  material: ['Material', 'मटेरियल'],
  pattern: ['Pattern', 'पैटर्न'],
  finish: ['Finish', 'फ़िनिश'],
};

const VARIANT_PREFIXES = {
  design: 'D',
  character: 'D',
  model: 'M',
  colour: 'C',
  color: 'C',
  shade: 'S',
  size: 'Z',
  fragrance: 'F',
  material: 'T',
  pattern: 'P',
  finish: 'N',
};

export function variantTypeSlug(product) {
  if (!product) return 'design';
  if (product.variantType) return String(product.variantType).trim().toLowerCase();
  const list = (product.variants || []).filter(v => v && !v.archived && v.active !== false);
  if (list.length > 0 && list.every(v => v.images?.length)) return 'design';
  if (list.some(v => v.color)) return 'shade';
  if (list.some(v => v.images?.length)) return 'design';
  if (list.length > 0) return 'size';
  return 'design';
}

export function variantTypeLabel(product, locale = 'en') {
  const raw = String(product?.variantType || '').trim();
  const slug = variantTypeSlug(product);
  if (VARIANT_LABELS[slug]) return locale === 'hi' ? VARIANT_LABELS[slug][1] : VARIANT_LABELS[slug][0];
  return raw || (locale === 'hi' ? 'विकल्प' : 'Variant');
}

export function variantSkuPrefix(variantType = '') {
  return VARIANT_PREFIXES[String(variantType || '').trim().toLowerCase()] || 'V';
}

export function activeProductVariants(product) {
  return (product?.variants || []).filter(v => v && !v.archived && v.active !== false);
}

const NON_PHOTO_VARIANT_TYPES = new Set(['shade', 'size']);

export function isPhotoVariantProduct(product) {
  const active = activeProductVariants(product);
  if (!active.length || isSharedShadeProduct(product)) return false;
  if (!active.some(v => (v.images?.length || 0) > 0)) return false;
  const slug = variantTypeSlug(product);
  if (!product?.variantType && active.some(v => v.color && !(v.images?.length))) return false;
  return !NON_PHOTO_VARIANT_TYPES.has(slug);
}

export function hasMultiAttributes(product) {
  const attrs = product?.variantAttributes || [];
  if (attrs.length < 2) return false;
  const active = activeProductVariants(product);
  return active.some(v => (v.attributes?.length || 0) >= 2);
}

export function productActiveSellingUnits(product, variantKey = '', policy = {}) {
  if (policy?.multiUnitSelling === false || !product?.multiUnitEnabled) return [];
  const all = (product.sellingUnits || []).filter(unit => unit.active !== false);
  if (!product.variantSpecificUnits || !variantKey) return all;
  const matchedVariant = (product.variants || []).find(row => row.key === variantKey);
  if (!matchedVariant || !Array.isArray(matchedVariant.allowedUnitKeys)) return all;
  const allowed = new Set(matchedVariant.allowedUnitKeys);
  return all.filter(unit => allowed.has(unit.key));
}

export function isSharedShadeProduct(product) {
  const active = activeProductVariants(product);
  if (!active.length) return false;
  if (product?.variantType && String(product.variantType).toLowerCase() !== 'shade') return false;
  const hasVariantStock = active.some(v => (product?.stock?.[v.key] || 0) > 0);
  const hasImages = active.some(v => (v.images?.length || 0) > 0);
  return !hasVariantStock && !hasImages && active.every(v => Boolean(v.color)) && (product?.stock?.base || 0) > 0;
}

export function requiresVariantSelection(product) {
  const active = activeProductVariants(product);
  if (!active.length) return false;
  return product?.variantSelectionRequired === true;
}

export const effectiveStockVariant = (product, variant = '') => {
  if (!variant) return '';
  const match = product?.variants?.find(row => row.key === variant);
  const type = String(product?.variantType || '').toLowerCase();
  const shadeEligible = (!type || type === 'shade') && Boolean(match?.color) && !(match?.images?.length);
  if (shadeEligible && !(product?.stock?.[variant] > 0) && (product?.stock?.base || 0) > 0) return '';
  return variant;
};

export function baseUnitQuote(product, variant = '', day = retailDay()) {
  const matchedVariant = product.variants?.find(row => row.key === variant);
  const variantPrice = matchedVariant?.price;
  const variantMrp = matchedVariant?.mrp;
  const base = variantPrice ?? product.price;
  if (!Number.isSafeInteger(base) || base < 0) return null;
  const parentMrp = Number.isSafeInteger(product.mrp) && product.mrp > 0 ? product.mrp : 0;
  let mrp = Number.isSafeInteger(variantMrp) && variantMrp > 0 ? variantMrp : 0;
  const direct = product.pricingMode === 'selling';
  const active = offerActive(product, day);
  const legacyRate = direct ? 0 : Math.max(0, product.discount || 0);
  if (!mrp && parentMrp > 0) {
    if (variantPrice === undefined || parentMrp > base) {
      mrp = parentMrp;
    } else if (direct && Number.isSafeInteger(product.price) && product.price > 0 && parentMrp > product.price) {
      const scaledMrp = divider(base, parentMrp, product.price);
      if (scaledMrp > base) mrp = scaledMrp;
    }
  }
  const saleUnit = direct ? (active || !mrp ? base : mrp) : base - divider(base, legacyRate, 10000);
  const originalUnit = mrp > saleUnit ? mrp : saleUnit;
  return {
    base,
    mrp,
    direct,
    legacyRate,
    saleUnit,
    originalUnit,
    offerTitle: active && originalUnit > saleUnit ? product.offerTitle : undefined,
    offerEnd: active && originalUnit > saleUnit ? product.offerEnd : undefined,
  };
}

export function resolveSellingUnit(product, variant = '', sellUnitKey = '', policy = {}, day = retailDay()) {
  const baseQuote = baseUnitQuote(product, variant, day);
  if (!baseQuote) return null;
  const multiAllowed = policy.multiUnitSelling !== false && product.multiUnitEnabled === true;
  const matchedVariant = variant ? product.variants?.find(row => row.key === variant) : null;
  const variantAllowedUnits = product.variantSpecificUnits && Array.isArray(matchedVariant?.allowedUnitKeys)
    ? new Set(matchedVariant.allowedUnitKeys)
    : null;
  if (sellUnitKey && multiAllowed) {
    const unit = product.sellingUnits?.find(row =>
      row.key === sellUnitKey && row.active !== false && (!variantAllowedUnits || variantAllowedUnits.has(row.key)),
    );
    if (unit) {
      const packPrice = unit.price;
      const conversion = unit.conversion;
      const baseNormal = divider(baseQuote.originalUnit, conversion, 1000);
      const unitMrp = Number.isSafeInteger(unit.mrp) && unit.mrp > 0 ? unit.mrp : 0;
      const originalUnit = Math.max(packPrice, unitMrp, baseNormal);
      return {
        key: unit.key,
        name: unit.name,
        nameHi: unit.nameHi || unit.name,
        conversion,
        unitPrice: packPrice,
        saleUnit: packPrice,
        originalUnit,
        mrp: unitMrp,
        purchasePrice: unit.purchasePrice,
        barcode: unit.barcode || '',
        autoConvert: unit.autoConvert !== false,
        isBase: false,
      };
    }
  }
  return {
    key: '',
    name: product.unit || 'piece',
    nameHi: product.unit || 'piece',
    conversion: 1000,
    unitPrice: baseQuote.base,
    saleUnit: baseQuote.saleUnit,
    originalUnit: baseQuote.originalUnit,
    mrp: baseQuote.mrp,
    purchasePrice: product.purchasePrice,
    barcode: product.barcode || '',
    autoConvert: false,
    isBase: true,
    legacyDirect: baseQuote.direct,
    legacyRate: baseQuote.legacyRate,
    offerTitle: baseQuote.offerTitle,
    offerEnd: baseQuote.offerEnd,
  };
}

function buildCandidates(product, unitInfo, day, policy) {
  const unitKey = unitInfo.key;
  const singlePrice = unitInfo.saleUnit;
  const candidates = [];

  const allowAutoPack =
    unitKey === '' &&
    unitInfo.isBase &&
    product.multiUnitEnabled === true &&
    product.autoPackPricing === true &&
    policy.multiUnitSelling !== false &&
    policy.autoPackConversion !== false;

  if (allowAutoPack && Array.isArray(product.sellingUnits)) {
    for (const unit of product.sellingUnits) {
      if (unit.active === false || unit.autoConvert === false) continue;
      if (unit.conversion <= 1000 || unit.conversion % 1000 !== 0) continue;
      const packUnits = unit.conversion / 1000;
      if (unit.price >= 0 && unit.price < singlePrice * packUnits) {
        candidates.push({
          size: packUnits,
          cost: unit.price,
          repeatable: true,
          kind: 'pack',
          title: `1 ${unit.name} (${packUnits} ${product.unit})`,
        });
      }
    }
  }

  const allowOffers =
    policy.autoQuantityOffers !== false &&
    product.quantityOffersEnabled === true &&
    Array.isArray(product.quantityRules);

  const tierCandidates = [];
  if (allowOffers) {
    for (const rule of product.quantityRules) {
      if (!ruleActiveOn(rule, day)) continue;
      if ((rule.unitKey || '') !== unitKey) continue;
      if (rule.minQuantity < 1000 || rule.minQuantity % 1000 !== 0) continue;
      const size = rule.minQuantity / 1000;
      if (rule.offerType === 'bundle-total') {
        if (rule.value >= 0 && rule.value < singlePrice * size) {
          candidates.push({
            size,
            cost: rule.value,
            repeatable: rule.repeatable !== false,
            kind: 'rule',
            title: rule.title || `Buy ${size} for ₹${(rule.value / 100).toFixed(rule.value % 100 ? 2 : 0)}`,
          });
        }
      } else if (rule.offerType === 'per-unit') {
        if (rule.value >= 0 && rule.value < singlePrice) {
          if (rule.repeatable !== false) {
            candidates.push({
              size,
              cost: rule.value * size,
              repeatable: true,
              kind: 'rule',
              title: rule.title || `${size}+ @ ₹${(rule.value / 100).toFixed(rule.value % 100 ? 2 : 0)}`,
            });
          } else {
            tierCandidates.push({
              minSize: size,
              totalFor: qty => qty * rule.value,
              title: rule.title || `${size}+ @ ₹${(rule.value / 100).toFixed(rule.value % 100 ? 2 : 0)}`,
            });
          }
        }
      } else if (rule.offerType === 'percent') {
        const bps = Math.max(0, Math.min(10000, rule.value || 0));
        if (bps > 0) {
          if (rule.repeatable !== false) {
            const full = size * singlePrice;
            const discounted = full - divider(full, bps, 10000);
            if (discounted < full) {
              candidates.push({
                size,
                cost: discounted,
                repeatable: true,
                kind: 'rule',
                title: rule.title || `${Math.round(bps / 100)}% off on ${size}`,
              });
            }
          } else {
            tierCandidates.push({
              minSize: size,
              totalFor: qty => {
                const full = qty * singlePrice;
                return full - divider(full, bps, 10000);
              },
              title: rule.title || `${Math.round(bps / 100)}% off on ${size}+`,
            });
          }
        }
      }
    }
  }
  return { candidates, tierCandidates };
}

function solveBoundedDp(wholeQty, singlePrice, candidates) {
  const nonRepeatable = candidates.filter(c => !c.repeatable && c.size <= wholeQty);
  const repeatable = candidates.filter(c => c.repeatable && c.size <= wholeQty);

  const DP_LIMIT = 2000;
  let prefixCount = 0;
  let prefixCost = 0;
  let prefixTitle = '';
  let remQty = wholeQty;

  if (remQty > DP_LIMIT && repeatable.length > 0) {
    let bestBulk = null;
    for (const rule of repeatable) {
      if (
        !bestBulk ||
        BigInt(rule.cost) * BigInt(bestBulk.size) < BigInt(bestBulk.cost) * BigInt(rule.size)
      ) {
        bestBulk = rule;
      }
    }
    if (bestBulk && BigInt(bestBulk.cost) < BigInt(singlePrice) * BigInt(bestBulk.size)) {
      const keep = Math.min(DP_LIMIT - 200, remQty);
      const count = Math.floor((remQty - keep) / bestBulk.size);
      if (count > 0) {
        prefixCount = count;
        prefixCost = count * bestBulk.cost;
        prefixTitle = bestBulk.title;
        remQty -= count * bestBulk.size;
      }
    }
  }

  if (remQty > DP_LIMIT) {
    return { total: wholeQty * singlePrice, appliedOffer: undefined };
  }

  const dp = new Array(remQty + 1);
  const choice = new Array(remQty + 1).fill(null);
  for (let q = 0; q <= remQty; q++) dp[q] = q * singlePrice;

  for (const rule of nonRepeatable) {
    if (rule.size > remQty) continue;
    for (let q = remQty; q >= rule.size; q--) {
      const next = dp[q - rule.size] + rule.cost;
      if (next < dp[q]) {
        dp[q] = next;
        choice[q] = { prev: q - rule.size, rule };
      }
    }
  }

  for (const rule of repeatable) {
    for (let q = rule.size; q <= remQty; q++) {
      const next = dp[q - rule.size] + rule.cost;
      if (next < dp[q]) {
        dp[q] = next;
        choice[q] = { prev: q - rule.size, rule };
      }
    }
  }

  const used = [];
  let cur = remQty;
  while (cur > 0 && choice[cur]) {
    used.push(choice[cur].rule.title);
    cur = choice[cur].prev;
  }
  if (prefixCount > 0 && prefixTitle) used.unshift(prefixTitle);
  const uniqueTitles = [...new Set(used.filter(Boolean))];
  return {
    total: prefixCost + dp[remQty],
    appliedOffer: uniqueTitles.length ? uniqueTitles.join(' + ') : undefined,
  };
}

export function solveQuantityOffers({ product, unitInfo, wholeQty, day, policy = {} }) {
  const singlePrice = unitInfo.saleUnit;
  if (wholeQty <= 0) return { total: 0, appliedOffer: undefined };
  const { candidates, tierCandidates } = buildCandidates(product, unitInfo, day, policy);
  let best = solveBoundedDp(wholeQty, singlePrice, candidates);

  for (const tier of tierCandidates) {
    if (wholeQty >= tier.minSize) {
      const total = tier.totalFor(wholeQty);
      if (total < best.total) {
        best = { total, appliedOffer: tier.title };
      }
    }
  }
  return best;
}

export function priceLine(
  product,
  variant = '',
  quantity = 1000,
  taxRate = 0,
  manual = 0,
  day = retailDay(),
  options = {},
) {
  const policy = options.policy || {};
  const unitInfo = resolveSellingUnit(product, variant, options.sellUnit || '', policy, day);
  if (!unitInfo) return null;

  const hasSellQty = options.unitQuantity !== undefined;
  const sellQuantity = hasSellQty
    ? options.unitQuantity
    : unitInfo.isBase
      ? quantity
      : divider(quantity, 1000, unitInfo.conversion);
  const baseQuantity = hasSellQty
    ? divider(sellQuantity, unitInfo.conversion, 1000)
    : quantity;

  const isWholeSell = sellQuantity > 0 && sellQuantity % 1000 === 0;
  const wholeQty = isWholeSell ? sellQuantity / 1000 : 0;

  let retailNet;
  let appliedOffer = unitInfo.offerTitle;
  const original = divider(unitInfo.originalUnit, sellQuantity, 1000);
  const gross = unitInfo.isBase && !unitInfo.legacyDirect
    ? divider(unitInfo.unitPrice, sellQuantity, 1000)
    : original;

  if (unitInfo.isBase && !unitInfo.legacyDirect && unitInfo.legacyRate > 0) {
    retailNet = gross - divider(gross, unitInfo.legacyRate, 10000);
  } else if (isWholeSell) {
    const solved = solveQuantityOffers({ product, unitInfo, wholeQty, day, policy });
    retailNet = solved.total;
    if (solved.appliedOffer) appliedOffer = solved.appliedOffer;
  } else {
    retailNet = divider(unitInfo.saleUnit, sellQuantity, 1000);
  }

  const manualNet = manual > 0 ? gross - divider(gross, manual, 10000) : gross;
  const net = Math.min(retailNet, manualNet);
  const discount = Math.max(0, gross - net);
  const gst = divider(net, taxRate, 10000);
  const effectiveUnitPrice = sellQuantity > 0 ? divider(net, 1000, sellQuantity) : unitInfo.saleUnit;
  const effectiveBaseUnitPrice = baseQuantity > 0 ? divider(net, 1000, baseQuantity) : unitInfo.saleUnit;
  const savings = Math.max(0, original - net);
  const percent = original <= 0 ? 0 : divider(savings, 100, original);
  const discountPercent = original <= 0 ? 0 : Math.round((savings * 10000) / original) / 100;

  return {
    unitPrice: unitInfo.unitPrice,
    sellingPrice: effectiveUnitPrice,
    effectiveBasePrice: effectiveBaseUnitPrice,
    originalUnit: unitInfo.originalUnit,
    original,
    gross,
    discount,
    net,
    gst,
    tax: gst,
    total: net + gst,
    savings,
    percent,
    discountPercent,
    sellUnit: unitInfo.key,
    sellUnitName: unitInfo.name,
    sellQuantity,
    baseQuantity,
    conversion: unitInfo.conversion,
    appliedOffer: savings > 0 ? appliedOffer : undefined,
    offerTitle: savings > 0 ? (appliedOffer || unitInfo.offerTitle) : undefined,
    offerEnd: unitInfo.offerEnd,
  };
}

export function packMetrics(singlePrice = 0, singleCost = 0, unit = {}) {
  const conversionUnits = (unit.conversion || 0) / 1000;
  const packPrice = unit.price || 0;
  const packCost = unit.purchasePrice ?? Math.round((singleCost || 0) * conversionUnits);
  const normalValue = Math.round((singlePrice || 0) * conversionUnits);
  const discountAmount = Math.max(0, normalValue - packPrice);
  const discountPercent = normalValue > 0 ? Math.round((discountAmount * 10000) / normalValue) / 100 : 0;
  const effectiveUnitPrice = conversionUnits > 0 ? packPrice / conversionUnits : 0;
  const effectiveUnitCost = conversionUnits > 0 ? packCost / conversionUnits : 0;
  const grossProfit = packPrice - packCost;
  const grossMarginPercent = packPrice > 0 ? Math.round((grossProfit * 10000) / packPrice) / 100 : 0;
  return {
    normalValue,
    packPrice,
    packCost,
    savings: discountAmount,
    discountAmount,
    discountPercent,
    effectiveUnitPrice,
    effectiveUnitCost,
    grossProfit,
    grossMarginPercent,
  };
}

export function offerHint(product, sellUnitKey = '', currentSellQty = 1000, availableBaseQty = 0, day = retailDay(), policy = {}) {
  if (policy.showOfferSuggestions === false) return null;
  const unitInfo = resolveSellingUnit(product, '', sellUnitKey, policy, day);
  if (!unitInfo) return null;
  const currentWhole = currentSellQty % 1000 === 0 ? currentSellQty / 1000 : 0;
  if (!currentWhole) return null;

  const { candidates, tierCandidates } = buildCandidates(product, unitInfo, day, policy);
  const currentSolved = solveQuantityOffers({ product, unitInfo, wholeQty: currentWhole, day, policy });

  const candidatesToTest = [];
  for (const rule of candidates) {
    const nextQty = rule.repeatable
      ? Math.ceil((currentWhole + 0.0001) / rule.size) * rule.size
      : rule.size;
    if (nextQty > currentWhole && nextQty * unitInfo.conversion <= availableBaseQty) {
      candidatesToTest.push({ targetQty: nextQty, label: rule.title, kind: rule.kind });
    }
  }
  for (const tier of tierCandidates) {
    if (tier.minSize > currentWhole && tier.minSize * unitInfo.conversion <= availableBaseQty) {
      candidatesToTest.push({ targetQty: tier.minSize, label: tier.title, kind: 'rule' });
    }
  }

  let bestHint = null;
  for (const item of candidatesToTest) {
    const atTarget = solveQuantityOffers({ product, unitInfo, wholeQty: item.targetQty, day, policy });
    const normalAtTarget = currentSolved.total + (item.targetQty - currentWhole) * unitInfo.saleUnit;
    const extraSavings = normalAtTarget - atTarget.total;
    if (extraSavings > 0 && (!bestHint || item.targetQty < bestHint.targetQty || (item.targetQty === bestHint.targetQty && extraSavings > bestHint.savings))) {
      bestHint = {
        targetQty: item.targetQty,
        addQty: item.targetQty - currentWhole,
        savings: extraSavings,
        label: item.label,
        kind: item.kind,
      };
    }
  }
  return bestHint;
}

export function normalizeVariantSnapshot(variant, product) {
  if (!variant && !product) return null;
  const src = typeof variant === 'string'
    ? (product?.variants || []).find(v => v.key === variant)
    : variant;
  if (!src) return null;
  return {
    variant: src.key || src.variant || '',
    variantSku: src.sku || src.variantSku || '',
    variantName: src.name || src.variantName || '',
    variantType: src.variantType || product?.variantType || '',
    variantShadeNumber: src.shadeNumber || src.variantShadeNumber || '',
    variantColor: src.color || src.variantColor || '',
    variantFinish: src.finish || src.variantFinish || '',
    variantSize: src.size || src.variantSize || '',
    variantAttributes: Array.isArray(src.attributes || src.variantAttributes)
      ? (src.attributes || src.variantAttributes)
        .filter(a => a?.name && a?.value)
        .map(a => ({ name: String(a.name).trim(), value: String(a.value).trim() }))
      : [],
    variantImage: src.images?.[0] || src.variantImage || product?.images?.[0] || '',
  };
}

export function formatVariantDetails(item, { locale = 'en', includeSku = true, includeColor = false } = {}) {
  if (!item) return { headline: '', details: [], summary: '', color: '', sku: '' };
  const rawName = String(item.variantName || (typeof item.name === 'string' && !item.product ? item.name : '') || item.variant || '').trim();
  const rawType = String(item.variantType || '').trim();
  const shadeNo = String(item.variantShadeNumber || item.shadeNumber || '').trim();
  const finish = String(item.variantFinish || item.finish || '').trim();
  const size = String(item.variantSize || item.size || '').trim();
  const color = String(item.variantColor || item.color || '').trim();
  const sku = String(item.variantSku || (!item.product && item.variant ? item.sku : '') || '').trim();
  const attrs = Array.isArray(item.variantAttributes || item.attributes)
    ? (item.variantAttributes || item.attributes).filter(a => a?.name && a?.value)
    : [];

  const typeText = rawType ? variantTypeLabel({ variantType: rawType }, locale) : '';
  const nameHasShade = shadeNo && rawName.toLowerCase().includes(shadeNo.toLowerCase());
  const numberedName = rawName
    ? (shadeNo && !nameHasShade ? `#${shadeNo} ${rawName}` : rawName)
    : (shadeNo ? `#${shadeNo}` : '');
  const headline = numberedName
    ? (typeText && typeText.toLowerCase() !== 'variant' ? `${typeText}: ${numberedName}` : numberedName)
    : '';

  const details = [];
  const lowerCombined = `${rawName} ${headline}`.toLowerCase();
  const lowerName = rawName.toLowerCase();
  for (const attr of attrs) {
    const pair = `${attr.name}: ${attr.value}`;
    const attrValLower = String(attr.value).toLowerCase();
    if (attrs.length > 1 || (lowerName !== attrValLower && !lowerCombined.includes(pair.toLowerCase()))) {
      details.push(pair);
    }
  }
  if (finish && !lowerCombined.includes(finish.toLowerCase())) {
    details.push(`${locale === 'hi' ? 'फिनिश' : 'Finish'}: ${finish}`);
  }
  if (size && !lowerCombined.includes(size.toLowerCase())) {
    details.push(`${locale === 'hi' ? 'आकार' : 'Size'}: ${size}`);
  }
  if (includeColor && color) {
    details.push(`${locale === 'hi' ? 'रंग' : 'Color'}: ${color.toUpperCase()}`);
  }
  if (includeSku && sku) {
    details.push(`SKU ${sku}`);
  }

  return {
    headline,
    details,
    summary: [headline, ...details].filter(Boolean).join(' · '),
    color,
    sku,
  };
}

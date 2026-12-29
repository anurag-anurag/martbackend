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
  if (!product.variantSpecificUnits) return all;
  const keys = variantKey
    ? (product.variants || []).find(row => row.key === variantKey)?.allowedUnitKeys
    : product.baseAllowedUnitKeys;
  if (!Array.isArray(keys)) return hasGroupedSizes(product) ? [] : all;
  const allowed = new Set(keys);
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
  return product?.variantSelectionRequired === true || hasGroupedSizes(product);
}

export function hasSeparateBaseSize(product) {
  return variantTypeSlug(product) === 'size' && Number(product?.netQuantity) > 0
    && Boolean(product?.netUnit) && activeProductVariants(product).length > 0;
}

export function hasGroupedSizes(product) {
  return variantTypeSlug(product) === 'size' && activeProductVariants(product).some(variant => Boolean(variant.sizeGroup?.trim()));
}

export function hasIndividualVariantStock(product) {
  const active = activeProductVariants(product);
  if (!active.length) return false;
  return active.some(v => (product?.stock?.[v.key] || 0) > 0);
}

export function defaultSelectableVariantKey(product, availableFn) {
  const active = activeProductVariants(product);
  if (!active.length) return '';
  if (!hasIndividualVariantStock(product) || (product?.stock?.base || 0) > 0) return '';
  const hasStock = v => (availableFn ? availableFn(product, v.key) : (product?.stock?.[v.key] || 0)) > 0;
  const def = active.find(v => v.isDefault && hasStock(v));
  if (def) return def.key;
  const firstInStock = active.find(hasStock);
  return firstInStock?.key || active[0]?.key || '';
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
  if (sellUnitKey) {
    const unit = productActiveSellingUnits(product, variant, policy).find(row => row.key === sellUnitKey);
    if (unit) {
      const packPrice = unit.price;
      const conversion = unit.conversion;
      const baseNormal = divider(baseQuote.originalUnit, conversion, 1000);
      const unitMrp = Number.isSafeInteger(unit.mrp) && unit.mrp > 0 ? unit.mrp : 0;
      const originalUnit = Math.max(packPrice, unitMrp, baseNormal);
      return {
        key: unit.key,
        variantKey: variant,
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
    variantKey: variant,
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

  if (allowAutoPack) {
    for (const unit of productActiveSellingUnits(product, unitInfo.variantKey, policy)) {
      if (unit.autoConvert === false) continue;
      if (unit.conversion <= 1000 || unit.conversion % 1000 !== 0) continue;
      const packUnits = unit.conversion / 1000;
      if (unit.price >= 0 && unit.price < singlePrice * packUnits) {
        candidates.push({
          size: packUnits,
          cost: unit.price,
          repeatable: true,
          kind: 'pack',
          title: unit.name.toLowerCase() === product.unit?.toLowerCase() ? `Pack of ${packUnits}` : unit.name,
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
    const variantKey = unitInfo.variantKey || '';
    const sizeGroup = product.variants?.find(variant => variant.key === variantKey)?.sizeGroup?.toLowerCase();
    for (const rule of product.quantityRules) {
      if (!ruleActiveOn(rule, day)) continue;
      if ((rule.unitKey || '') !== unitKey) continue;
      if (rule.variantKey !== undefined && rule.variantKey !== variantKey) continue;
      if (rule.sizeGroup && rule.sizeGroup.toLowerCase() !== sizeGroup) continue;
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
  let original = divider(unitInfo.originalUnit, sellQuantity, 1000);
  let gross = unitInfo.isBase && !unitInfo.legacyDirect
    ? divider(unitInfo.unitPrice, sellQuantity, 1000)
    : original;
  let batchSplits;

  const batchTiers = (() => {
    if (!product?.batchTiers) return null;
    const directKey = variant || 'base';
    if (Array.isArray(product.batchTiers[directKey]) && product.batchTiers[directKey].length > 1) {
      return product.batchTiers[directKey];
    }
    if (!variant && !requiresVariantSelection(product) && !product.batchTiers.base?.length) {
      const defKey = defaultSelectableVariantKey(product);
      if (defKey && Array.isArray(product.batchTiers[defKey]) && product.batchTiers[defKey].length > 1) {
        return product.batchTiers[defKey];
      }
    }
    return null;
  })();

  if (batchTiers && baseQuantity > batchTiers[0].quantity) {
    let remainingBase = baseQuantity;
    let totalOriginal = 0;
    let totalGross = 0;
    let totalNet = 0;
    const splits = [];
    const basePackDenom = batchTiers[0].price > 0 ? batchTiers[0].price : unitInfo.saleUnit;
    for (let idx = 0; idx < batchTiers.length && remainingBase > 0; idx++) {
      const tier = batchTiers[idx];
      const isLast = idx === batchTiers.length - 1;
      const takeBase = isLast ? remainingBase : Math.min(remainingBase, tier.quantity);
      if (takeBase <= 0) continue;
      remainingBase -= takeBase;
      const tierBasePrice = tier.price >= 0 ? tier.price : unitInfo.saleUnit;
      const tierBaseMrp = tier.mrp > tierBasePrice ? tier.mrp : tierBasePrice;
      const sliceSellQty = unitInfo.conversion === 1000 ? takeBase : divider(takeBase, 1000, unitInfo.conversion);
      let sliceOriginal;
      let sliceGross;
      let sliceSale;
      if (unitInfo.isBase) {
        sliceOriginal = divider(tierBaseMrp, takeBase, 1000);
        sliceGross = unitInfo.legacyDirect ? sliceOriginal : divider(tierBasePrice, takeBase, 1000);
        const baseSale = unitInfo.legacyDirect
          ? divider(tierBasePrice, takeBase, 1000)
          : (unitInfo.legacyRate > 0 ? sliceGross - divider(sliceGross, unitInfo.legacyRate, 10000) : sliceGross);
        sliceSale = baseSale;
      } else {
        const packUnitPrice = basePackDenom > 0
          ? divider(unitInfo.saleUnit, tierBasePrice, basePackDenom)
          : unitInfo.saleUnit;
        const packMrpUnit = basePackDenom > 0
          ? divider(unitInfo.originalUnit, tierBaseMrp, basePackDenom)
          : unitInfo.originalUnit;
        sliceSale = divider(packUnitPrice, sliceSellQty, 1000);
        sliceOriginal = Math.max(sliceSale, divider(packMrpUnit, sliceSellQty, 1000));
        sliceGross = sliceOriginal;
      }
      totalOriginal += sliceOriginal;
      totalGross += sliceGross;
      totalNet += sliceSale;
      splits.push({
        quantity: takeBase,
        sellQuantity: sliceSellQty,
        price: unitInfo.isBase ? tierBasePrice : (sliceSellQty > 0 ? divider(sliceSale, 1000, sliceSellQty) : tierBasePrice),
        mrp: unitInfo.isBase ? tierBaseMrp : (sliceSellQty > 0 ? divider(sliceOriginal, 1000, sliceSellQty) : tierBaseMrp),
        subtotal: sliceSale,
      });
    }
    original = totalOriginal;
    gross = totalGross;
    retailNet = totalNet;
    if (splits.length > 1) batchSplits = splits;
  } else if (unitInfo.isBase && !unitInfo.legacyDirect && unitInfo.legacyRate > 0) {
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
    ...(batchSplits ? { batchSplits } : {}),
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

export function offerHint(product, sellUnitKey = '', currentSellQty = 1000, availableBaseQty = 0, day = retailDay(), policy = {}, variant = '') {
  if (policy.showOfferSuggestions === false) return null;
  const unitInfo = resolveSellingUnit(product, variant, sellUnitKey, policy, day);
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

export function formatVariantDetails(item, { includeSku = false } = {}) {
  if (!item) return { headline: '', details: [], summary: '', color: '', sku: '' };
  const rawName = String(item.variantName || (typeof item.name === 'string' && !item.product ? item.name : '') || item.variant || '').trim();
  const color = String(item.variantColor || item.color || '').trim();
  const sku = String(item.variantSku || (!item.product && item.variant ? item.sku : '') || '').trim();
  const details = includeSku && sku ? [`SKU ${sku}`] : [];
  return {
    headline: rawName,
    details,
    summary: [rawName, ...details].filter(Boolean).join(' · '),
    color,
    sku,
  };
}

const MRP_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function sortBatchesFifo(batches = []) {
  return [...batches]
    .filter(batch => (batch?.quantity || 0) > 0)
    .sort(
      (a, b) =>
        ((a.expiresAt ? +new Date(a.expiresAt) : Infinity) - (b.expiresAt ? +new Date(b.expiresAt) : Infinity))
        || ((a.createdAt ? +new Date(a.createdAt) : 0) - (b.createdAt ? +new Date(b.createdAt) : 0)),
    );
}

function summarizeBatchQueue(sorted, fallbackMrp, fallbackPrice, previousMrp, mrpUpdatedAt, now = Date.now()) {
  const first = sorted[0];
  const currentMrp = Number.isSafeInteger(first?.mrp) && first.mrp > 0 ? first.mrp : (Number.isSafeInteger(fallbackMrp) ? fallbackMrp : 0);
  const currentPrice = Number.isSafeInteger(first?.price) && first.price >= 0 ? first.price : (Number.isSafeInteger(fallbackPrice) ? fallbackPrice : currentMrp);
  if (!sorted.length) {
    return { currentMrp, currentPrice, mrpUpdate: null };
  }
  const differing = sorted.find(batch => {
    const bMrp = Number.isSafeInteger(batch.mrp) && batch.mrp > 0 ? batch.mrp : currentMrp;
    const bPrice = Number.isSafeInteger(batch.price) && batch.price >= 0 ? batch.price : currentPrice;
    return bMrp !== currentMrp || (batch.mrp != null && bPrice !== currentPrice);
  });
  if (!differing) {
    // All old-MRP stock is sold out; suppress notifications cleanly
    return { currentMrp, currentPrice, mrpUpdate: null };
  }
  const updatedAt = differing.createdAt || mrpUpdatedAt || null;
  const noticeWithinWeek = !updatedAt || (now - +new Date(updatedAt)) <= MRP_NOTICE_WINDOW_MS;
  if (!noticeWithinWeek) {
    return { currentMrp, currentPrice, mrpUpdate: null };
  }
  const currentQty = sorted
    .filter(batch => (Number.isSafeInteger(batch.mrp) && batch.mrp > 0 ? batch.mrp : currentMrp) === currentMrp)
    .reduce((sum, batch) => sum + (batch.quantity || 0), 0);
  const totalQty = sorted.reduce((sum, batch) => sum + (batch.quantity || 0), 0);
  const upcomingMrp = Number.isSafeInteger(differing.mrp) && differing.mrp > 0 ? differing.mrp : currentMrp;
  const upcomingPrice = Number.isSafeInteger(differing.price) && differing.price >= 0 ? differing.price : currentPrice;
  return {
    currentMrp,
    currentPrice,
    mrpUpdate: {
      hasPendingMrp: true,
      recentlyUpdated: false,
      currentMrp,
      currentPrice,
      currentQty,
      totalQty,
      upcomingMrp,
      upcomingPrice,
      upcomingQty: differing.quantity || 0,
      updatedAt,
    },
  };
}

function buildMergedTiers(sorted, fallbackMrp, fallbackPrice) {
  const merged = [];
  for (const batch of sorted) {
    const qtyVal = batch.quantity || 0;
    if (qtyVal <= 0) continue;
    const bPrice = Number.isSafeInteger(batch.price) && batch.price >= 0 ? batch.price : (Number.isSafeInteger(fallbackPrice) ? fallbackPrice : 0);
    const bMrp = Number.isSafeInteger(batch.mrp) && batch.mrp > 0 ? Math.max(batch.mrp, bPrice) : Math.max(fallbackMrp || 0, bPrice);
    const prev = merged[merged.length - 1];
    if (prev && prev.mrp === bMrp && prev.price === bPrice) {
      prev.quantity += qtyVal;
    } else {
      merged.push({ quantity: qtyVal, mrp: bMrp, price: bPrice });
    }
  }
  return merged;
}

export function applyBatchMrpToProduct(product, batches = [], now = Date.now()) {
  if (!product) return product;
  const byVariant = new Map();
  for (const batch of batches || []) {
    if (!batch || (batch.quantity || 0) <= 0) continue;
    const vk = batch.variant || '';
    if (!byVariant.has(vk)) byVariant.set(vk, []);
    byVariant.get(vk).push(batch);
  }
  const next = { ...product };
  const batchTiers = Object.create(null);
  const baseSorted = sortBatchesFifo(byVariant.get('') || []);
  const baseSummary = summarizeBatchQueue(baseSorted, product.mrp, product.price, product.previousMrp, product.mrpUpdatedAt, now);
  if (baseSorted.length > 0 && (baseSorted[0].mrp != null || baseSorted[0].price != null)) {
    if (baseSummary.currentMrp > 0) next.mrp = baseSummary.currentMrp;
    if (baseSummary.currentPrice >= 0) next.price = baseSummary.currentPrice;
    if (next.pricingMode === 'selling') {
      next.discount = next.mrp > next.price && next.mrp > 0
        ? divider(next.mrp - next.price, 10000, next.mrp)
        : 0;
    }
  }
  const baseMerged = buildMergedTiers(baseSorted, product.mrp, product.price);
  if (baseMerged.length > 1) batchTiers.base = baseMerged;
  let topMrpUpdate = baseSummary.mrpUpdate;
  if (Array.isArray(product.variants) && product.variants.length) {
    const mrpUpdateByVariant = Object.create(null);
    next.variants = product.variants.map(variant => {
      const vSorted = sortBatchesFifo(byVariant.get(variant.key) || []);
      if (!vSorted.length) return variant;
      const fallbackMrp = Number.isSafeInteger(variant.mrp) && variant.mrp > 0 ? variant.mrp : next.mrp;
      const fallbackPrice = Number.isSafeInteger(variant.price) && variant.price >= 0 ? variant.price : next.price;
      const vSummary = summarizeBatchQueue(vSorted, fallbackMrp, fallbackPrice, product.previousMrp, product.mrpUpdatedAt, now);
      const vMerged = buildMergedTiers(vSorted, fallbackMrp, fallbackPrice);
      if (vMerged.length > 1) batchTiers[variant.key] = vMerged;
      if (vSummary.mrpUpdate) {
        mrpUpdateByVariant[variant.key] = vSummary.mrpUpdate;
        if (!topMrpUpdate) topMrpUpdate = vSummary.mrpUpdate;
      }
      if (vSorted[0].mrp == null && vSorted[0].price == null) return variant;
      return {
        ...variant,
        ...(vSummary.currentMrp > 0 ? { mrp: vSummary.currentMrp } : {}),
        ...(vSummary.currentPrice >= 0 ? { price: vSummary.currentPrice } : {}),
      };
    });
    if (Object.keys(mrpUpdateByVariant).length) next.mrpUpdateByVariant = mrpUpdateByVariant;
  }
  if (Object.keys(batchTiers).length) next.batchTiers = batchTiers;
  if (topMrpUpdate) next.mrpUpdate = topMrpUpdate;
  return next;
}

export function productForRemainingCart(product, variant = '', consumedBaseQty = 0) {
  if (!product || !consumedBaseQty || consumedBaseQty <= 0 || !product.batchTiers) return product;
  const directKey = variant || 'base';
  let tierKey = Array.isArray(product.batchTiers[directKey]) && product.batchTiers[directKey].length ? directKey : '';
  if (!tierKey && !variant && !requiresVariantSelection(product) && !product.batchTiers.base?.length) {
    const defKey = defaultSelectableVariantKey(product);
    if (defKey && Array.isArray(product.batchTiers[defKey]) && product.batchTiers[defKey].length) {
      tierKey = defKey;
    }
  }
  if (!tierKey) return product;
  const tiers = product.batchTiers[tierKey];
  let rem = consumedBaseQty;
  const remainingTiers = [];
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    if (rem >= tier.quantity) {
      rem -= tier.quantity;
      continue;
    }
    remainingTiers.push({ ...tier, quantity: tier.quantity - rem });
    rem = 0;
  }
  if (!remainingTiers.length) {
    remainingTiers.push({ ...tiers[tiers.length - 1] });
  }
  const head = remainingTiers[0];
  const next = {
    ...product,
    batchTiers: {
      ...product.batchTiers,
      [tierKey]: remainingTiers,
    },
  };
  if (tierKey === 'base' || (!variant && tierKey !== 'base')) {
    if (head.mrp > 0) next.mrp = head.mrp;
    if (head.price >= 0) next.price = head.price;
    if (next.pricingMode === 'selling') {
      next.discount = next.mrp > next.price && next.mrp > 0
        ? divider(next.mrp - next.price, 10000, next.mrp)
        : 0;
    }
  }
  if (Array.isArray(next.variants) && tierKey !== 'base') {
    next.variants = next.variants.map(v =>
      v.key === tierKey
        ? { ...v, ...(head.mrp > 0 ? { mrp: head.mrp } : {}), ...(head.price >= 0 ? { price: head.price } : {}) }
        : v,
    );
  }
  return next;
}

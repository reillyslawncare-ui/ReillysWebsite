// Reilly's Tree Service — instant estimate pricing.
// Edit the numbers in PRICES to change what the website quotes. Amounts are in US dollars.
// Base prices are typical (average) Nashville-area market prices, averaging published
// Nashville cost data: small trees about $380–$450, medium about $745–$1,000,
// large about $2,130–$2,200, stump grinding about $225–$250.
// Trimming prices are set at the HIGH end of published cost ranges by tree height:
// small trees top out about $415–$500, medium about $790–$900, large about $1,800.

const PRICES = {
  // Tree removal everywhere except LOW_PRICE_AREAS: typical (average) Nashville prices.
  removal: {
    small: 425,   // under 30 ft
    medium: 875,  // 30–60 ft
    large: 2150,  // 60–80 ft
  },
  // LOW-end removal prices, used only for addresses in LOW_PRICE_AREAS below.
  removalLow: {
    small: 380,   // under 30 ft
    medium: 745,  // 30–60 ft
    large: 2130,  // 60–80 ft
  },
  // Trees taller than this (in feet) get "we need to see this one" instead of a price.
  maxQuoteHeightFt: 80,

  // Extra charge as a share of the base price (0.25 = +25%).
  adders: {
    nearStructure: 0.25,   // within reach of the house, garage, shed, fence or deck
    powerLines: 0.30,      // limbs touching or near the service line to the house
    limitedAccess: 0.20,   // backyard / no truck or equipment access
    deadOrHazard: 0.10,    // dead, rotten, cracked or leaning
    largeTrunk: 0.15,      // trunk wider than 30 inches
  },

  stump: {
    standard: 235,   // trunk up to 24 inches
    large: 350,      // trunk over 24 inches
  },

  minimumJob: 300,

  // ---- Tree trimming (price per tree, includes cleanup and haul-away) ----
  trimming: {
    small: 450,   // under 30 ft
    medium: 850,  // 30–60 ft
    large: 1800,  // 60–80 ft
  },
  // Extra charge for trimming as a share of the base price (0.20 = +20%).
  trimAdders: {
    nearStructure: 0.20,   // limbs over or touching the house, garage, shed, fence or deck
    powerLines: 0.30,      // limbs touching or near the service line to the house
    limitedAccess: 0.15,   // backyard / no truck or equipment access
    deadOrHazard: 0.10,    // lots of dead, broken or hanging limbs
  },
  trimMinimum: 250,
  // MEDIUM trimming prices, used only for addresses in MEDIUM_TRIM_AREAS below.
  trimmingMedium: {
    small: 375,   // under 30 ft
    medium: 700,  // 30–60 ft
    large: 1500,  // 60–80 ft
  },
};

// Tree REMOVAL (incl. Nashville) is quoted at the low prices above when the customer's address is in one of
// these ZIP codes or towns. Trimming is not affected.
const LOW_PRICE_AREAS = {
  zips: ["37188", "37049", "37148", "37141", "37172", "37115", "37116",
    // Nashville ZIPs
    "37201", "37202", "37203", "37204", "37205", "37206", "37207", "37208", "37209", "37210", "37211", "37212", "37213", "37214", "37215", "37216", "37217", "37218", "37219", "37220", "37221", "37228", "37240",
    // Franklin, KENTUCKY (not Franklin, TN, which stays at typical prices)
    "42134", "42135"],
  towns: ["white house", "cross plains", "portland", "orlinda", "springfield", "madison, tn", "madison tn", "madison, tennessee", "nashville",
    // "franklin" is matched only with KY after it, so Franklin, TN does not count.
    "franklin, ky", "franklin ky", "franklin, kentucky", "franklin kentucky"],
};

// Tree TRIMMING is quoted at the medium prices (PRICES.trimmingMedium) in these areas,
// and at the high prices (PRICES.trimming) everywhere else.
const MEDIUM_TRIM_AREAS = {
  zips: ["37188", "37141", "37049", "37148", "37172", "42101", "42102", "42103", "42104", "37040", "37041", "37042", "37043", "37044", "37115", "37116"],
  // "madison" is matched only with TN after it, so a Madison St/Ave address elsewhere doesn't count.
  towns: ["white house", "orlinda", "cross plains", "portland", "springfield", "bowling green", "clarksville", "madison, tn", "madison tn", "madison, tennessee"],
};

function inArea(address, area) {
  if (typeof address !== "string" || !address.trim()) return false;
  const a = address.toLowerCase();
  const zips = a.match(/\b\d{5}\b/g) || [];
  if (zips.some((z) => area.zips.includes(z))) return true;
  return area.towns.some((t) => a.includes(t));
}
const isLowPriceArea = (address) => inArea(address, LOW_PRICE_AREAS);
const isMediumTrimArea = (address) => inArea(address, MEDIUM_TRIM_AREAS);

const ADDER_LABELS = {
  nearStructure: "Close to a house or structure",
  powerLines: "Near power lines",
  limitedAccess: "Limited equipment access",
  deadOrHazard: "Dead, damaged or leaning",
  largeTrunk: "Very large trunk",
};

function roundTo(n, step = 25) {
  return Math.round(n / step) * step;
}

/**
 * ai: { is_tree, height_ft, trunk_diameter_in, near_structure, power_lines,
 *       limited_access, dead_or_hazard, confidence }
 * opts: { stump: boolean, service: "removal" | "trimming", address: string }
 */
function priceEstimate(ai, opts = {}) {
  if (opts.service === "trimming") return priceTrim(ai, opts.address);
  if (!ai || !ai.is_tree) {
    return { ok: false, reason: "no_tree" };
  }
  const h = Number(ai.height_ft) || 0;
  const d = Number(ai.trunk_diameter_in) || 0;
  if (h > PRICES.maxQuoteHeightFt) return { ok: false, reason: "too_large" };
  if (ai.confidence === "low") return { ok: false, reason: "low_confidence" };

  const size = h < 30 ? "small" : h < 60 ? "medium" : "large";
  const lowArea = isLowPriceArea(opts.address);
  const base = (lowArea ? PRICES.removalLow : PRICES.removal)[size];

  const applied = [];
  const flags = {
    nearStructure: !!ai.near_structure,
    powerLines: !!ai.power_lines,
    limitedAccess: !!ai.limited_access,
    deadOrHazard: !!ai.dead_or_hazard,
    largeTrunk: d > 30,
  };
  let factor = 1;
  for (const [key, on] of Object.entries(flags)) {
    if (on) {
      factor += PRICES.adders[key];
      applied.push({ key, label: ADDER_LABELS[key], amount: roundTo(base * PRICES.adders[key]) });
    }
  }

  const removal = Math.max(PRICES.minimumJob, roundTo(base * factor));
  const stumpPrice = d > 24 ? PRICES.stump.large : PRICES.stump.standard;
  const total = removal + (opts.stump ? stumpPrice : 0);

  return {
    ok: true,
    service: "removal",
    work: removal,
    size,
    base,
    lowArea,
    adders: applied,
    removal,
    stumpPrice,
    includeStump: !!opts.stump,
    total,
  };
}

// Tree trimming: same size groups as removal, priced from PRICES.trimming.
function priceTrim(ai, address) {
  if (!ai || !ai.is_tree) return { ok: false, reason: "no_tree" };
  const h = Number(ai.height_ft) || 0;
  if (h > PRICES.maxQuoteHeightFt) return { ok: false, reason: "too_large" };
  if (ai.confidence === "low") return { ok: false, reason: "low_confidence" };

  const size = h < 30 ? "small" : h < 60 ? "medium" : "large";
  const base = (isMediumTrimArea(address) ? PRICES.trimmingMedium : PRICES.trimming)[size];
  const flags = {
    nearStructure: !!ai.near_structure,
    powerLines: !!ai.power_lines,
    limitedAccess: !!ai.limited_access,
    deadOrHazard: !!ai.dead_or_hazard,
  };
  const applied = [];
  let factor = 1;
  for (const [key, on] of Object.entries(flags)) {
    if (on) {
      factor += PRICES.trimAdders[key];
      applied.push({ key, label: ADDER_LABELS[key], amount: roundTo(base * PRICES.trimAdders[key]) });
    }
  }
  const work = Math.max(PRICES.trimMinimum, roundTo(base * factor));
  return { ok: true, service: "trimming", size, base, adders: applied, work, stumpPrice: 0, includeStump: false, total: work };
}

module.exports = { PRICES, priceEstimate, isLowPriceArea, isMediumTrimArea };

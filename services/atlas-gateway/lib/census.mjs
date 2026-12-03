/**
 * lib/census.mjs — GET /api/census/profile?fips=48113
 *
 * Live ACS 5-year figures for a county. The Census Data API requires a key as
 * of 2026, so this connector is explicit about it: without CENSUS_API_KEY it
 * returns 503 `census_key_required` rather than serving stale numbers as if
 * they were live. The studio then keeps its seeded example and says "seeded".
 *
 * Figures: median household income, population, rent burden (gross rent as a
 * share of income), median home value, median gross rent. Population growth is
 * computed from two 5-year vintages when both are available.
 */

const FIELDS = {
  medianIncome: "B19013_001E",
  population: "B01003_001E",
  rentBurdenPct: "B25071_001E",
  medianHomeValue: "B25077_001E",
  medianRent: "B25064_001E",
};

const ACS_YEAR = 2023;
const GROWTH_BASE_YEAR = 2019;

const num = (value) => {
  const n = Number(value);
  // The Census API encodes missing values as large negative sentinels.
  return Number.isFinite(n) && n > -100000 ? n : null;
};

/** rows: [header[], ...rows] from the Census API. */
export function normaliseCensus(rows, { year = ACS_YEAR, basePopulation = null } = {}) {
  const header = rows?.[0] || [];
  const row = rows?.[1] || [];
  const at = (field) => {
    const index = header.indexOf(field);
    return index >= 0 ? row[index] : null;
  };
  const population = num(at(FIELDS.population));
  const base = num(basePopulation);
  const growthPct = population !== null && base !== null && base > 0 ? ((population - base) / base) * 100 : null;

  return {
    name: row[header.indexOf("NAME")] ?? null,
    medianIncome: num(at(FIELDS.medianIncome)),
    population,
    rentBurdenPct: num(at(FIELDS.rentBurdenPct)),
    medianHomeValue: num(at(FIELDS.medianHomeValue)),
    medianRent: num(at(FIELDS.medianRent)),
    populationGrowthPct: growthPct === null ? null : Number(growthPct.toFixed(2)),
    acsYear: year,
    growthBaseYear: base === null ? null : basePopulation?.year ?? GROWTH_BASE_YEAR,
  };
}

const cache = new Map();
const CACHE_MS = 24 * 60 * 60 * 1000;

export async function censusProfile({ fips, apiKey, now = Date.now() }) {
  if (!/^\d{5}$/.test(String(fips || ""))) {
    return { ok: false, status: 400, body: { error: "fips_required", detail: "Provide a 5-digit county FIPS, e.g. 48113." } };
  }
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      body: {
        error: "census_key_required",
        detail: "The Census Data API requires a key. Set CENSUS_API_KEY to serve live ACS figures.",
        howTo: "https://api.census.gov/data/key_signup.html",
        fallback: "The studio keeps its seeded example and labels it 'seeded'.",
      },
    };
  }

  const cached = cache.get(fips);
  if (cached && now - cached.at < CACHE_MS) {
    return { ok: true, status: 200, body: { ...cached.body, cached: true } };
  }

  const state = fips.slice(0, 2);
  const county = fips.slice(2);
  const vars = Object.values(FIELDS).join(",");
  const url = (year) =>
    `https://api.census.gov/data/${year}/acs/acs5?get=NAME,${vars}&for=county:${county}&in=state:${state}&key=${apiKey}`;

  try {
    const [current, base] = await Promise.all([
      fetch(url(ACS_YEAR), { signal: AbortSignal.timeout(15_000) }),
      fetch(url(GROWTH_BASE_YEAR), { signal: AbortSignal.timeout(15_000) }),
    ]);
    if (!current.ok) {
      return {
        ok: false,
        status: 502,
        body: { error: "census_upstream", detail: `Census API responded ${current.status}` },
      };
    }
    const rows = await current.json();
    let baseRows = null;
    try {
      baseRows = base.ok ? await base.json() : null;
    } catch {
      baseRows = null;
    }
    const basePop = baseRows ? baseRows[1]?.[baseRows[0]?.indexOf(FIELDS.population) ?? -1] : null;
    const body = {
      ...normaliseCensus(rows, { year: ACS_YEAR, basePopulation: basePop }),
      fips,
      source: "census:acs5",
      retrievedAt: new Date(now).toISOString(),
    };
    cache.set(fips, { at: now, body });
    return { ok: true, status: 200, body: { ...body, cached: false } };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      body: { error: "census_unreachable", detail: String(err && err.message ? err.message : err) },
    };
  }
}

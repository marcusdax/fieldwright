/**
 * lib/roof.mjs — roof measurement and estimating arithmetic.
 *
 * Two jobs:
 *   1. Turn a footprint (a polygon in lat/lng) plus a pitch into the numbers a
 *      roofer quotes from: planar area, sloped area, squares, waste-adjusted
 *      squares, and — for simple rectangular hip/gable roofs — ridge, hip, rake
 *      and eave lengths.
 *   2. Pick a provider. A polygon the user traced needs no vendor. Otherwise the
 *      chain is Google Solar API (roof geometry + imagery, needs a key) and then
 *      a local Sunroof/segmentation model. If neither is available the route
 *      fails with an explicit `roof_provider_required` instead of inventing a
 *      roof.
 *
 * Everything here is pure except `measureRoof`, which takes an injectable
 * `fetchImpl` so the provider chain is testable without network or keys.
 */

const FT_PER_DEG_LAT = 364_000;
const ftPerDegLng = (lat) => 364_000 * Math.cos((lat * Math.PI) / 180);

/** Shoelace area of a lat/lng ring, in square feet, near the ring's latitude. */
export function polygonAreaSqFt(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const lat = points.reduce((a, p) => a + p.lat, 0) / points.length;
  const sx = ftPerDegLng(lat);
  const sy = FT_PER_DEG_LAT;
  const xy = points.map((p) => ({ x: p.lng * sx, y: p.lat * sy }));
  let twice = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i];
    const b = xy[(i + 1) % xy.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

/** Closed polygon perimeter in feet. */
export function perimeterFt(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const lat = points.reduce((a, p) => a + p.lat, 0) / points.length;
  const sx = ftPerDegLng(lat);
  const sy = FT_PER_DEG_LAT;
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = (b.lng - a.lng) * sx;
    const dy = (b.lat - a.lat) * sy;
    total += Math.hypot(dx, dy);
  }
  return total;
}

/** Pitch multiplier: 6/12 → 1.118. */
export const pitchMultiplier = (pitch) => Math.sqrt(1 + Math.pow(Number(pitch) / 12, 2));

/** Axis-aligned rectangle in feet, or null. Tolerates ~2° of skew. */
export function rectangleFeet(points) {
  if (!Array.isArray(points) || points.length !== 4) return null;
  const lat = points.reduce((a, p) => a + p.lat, 0) / points.length;
  const sx = ftPerDegLng(lat);
  const sy = FT_PER_DEG_LAT;
  const xy = points.map((p) => ({ x: p.lng * sx, y: p.lat * sy }));
  const xs = xy.map((p) => p.x);
  const ys = xy.map((p) => p.y);
  const w = Math.max(...xs) - Math.min(...xs);
  const d = Math.max(...ys) - Math.min(...ys);
  if (w <= 0 || d <= 0) return null;
  // The traced ring must use the full bounding box, otherwise it is not a rectangle.
  const area = polygonAreaSqFt(points);
  if (Math.abs(area - w * d) / (w * d) > 0.05) return null;
  return { width: w, depth: d };
}

/**
 * Full measurement. `shape` is "hip" | "gable" for the ridge/hip estimate.
 * Anything that is not a rectangle returns null for ridge/hip/rake with a reason,
 * because those lengths cannot be inferred from a footprint alone.
 */
export function roofMetrics(input) {
  const {
    points,
    pitch = 4,
    overhangFt = 0,
    wastePct = 10,
    shape = "hip",
    steep = pitch > 8,
  } = input || {};

  if (!Array.isArray(points) || points.length < 3) {
    const err = new Error("points must be a ring of at least three {lat,lng} vertices");
    err.code = "invalid_footprint";
    throw err;
  }

  const planarSqFt = polygonAreaSqFt(points);
  const perimeter = perimeterFt(points);
  const mult = pitchMultiplier(pitch);
  const slopedSqFt = planarSqFt * mult;
  const squares = slopedSqFt / 100;
  const squaresWithWaste = squares * (1 + Number(wastePct) / 100);
  const wasteSquares = squaresWithWaste - squares;

  const rect = rectangleFeet(points);
  let ridgeFt = null;
  let hipFt = null;
  let rakeFt = null;
  let eaveFt = perimeter;
  let ridgeReason = null;

  if (rect) {
    const long = Math.max(rect.width, rect.depth);
    const short = Math.min(rect.width, rect.depth);
    const rise = (short / 2) * (Number(pitch) / 12);
    if (shape === "gable") {
      ridgeFt = long;
      rakeFt = 2 * Math.hypot(short / 2, rise);
      eaveFt = 2 * long;
    } else {
      hipFt = 4 * Math.hypot(short / 2, rise);
      ridgeFt = Math.abs(long - short);
      rakeFt = 0;
    }
  } else {
    ridgeReason = "ridge/hip/rake need a roof model (Google Solar or Sunroof); a footprint alone is not enough";
  }

  return {
    pitch,
    shape,
    steep,
    multiplier: Number(mult.toFixed(4)),
    planarSqFt: Number(planarSqFt.toFixed(1)),
    slopedSqFt: Number(slopedSqFt.toFixed(1)),
    squares: Number(squares.toFixed(2)),
    wastePct: Number(wastePct),
    wasteSquares: Number(wasteSquares.toFixed(2)),
    squaresWithWaste: Number(squaresWithWaste.toFixed(2)),
    perimeterFt: Number(perimeter.toFixed(1)),
    eaveFt: Number(eaveFt.toFixed(1)),
    ridgeFt: ridgeFt === null ? null : Number(ridgeFt.toFixed(1)),
    hipFt: hipFt === null ? null : Number(hipFt.toFixed(1)),
    rakeFt: rakeFt === null ? null : Number(rakeFt.toFixed(1)),
    ridgeReason,
    materials: {
      shingleBundles: Math.ceil(squaresWithWaste / 3.33),
      underlaymentRolls: Math.ceil(squaresWithWaste / 4),
      dripEdgeFt: Math.ceil(eaveFt + (rakeFt || 0) + (hipFt || 0)),
      ridgeCapFt: Math.ceil((ridgeFt || 0) + (hipFt || 0)),
      nailBoxes: Math.ceil((squaresWithWaste * 320) / 5000),
    },
    note: "Quantities are estimating guidance, not a shingle order. Verify with the manufacturer's coverage and a site walk.",
  };
}

/* ── Provider chain ─────────────────────────────────────────────────────── */

export const ROOF_PROVIDERS = [
  {
    id: "footprint",
    label: "Traced footprint",
    kind: "local",
    needsKey: false,
    gives: ["area", "squares", "perimeter", "pitch-adjusted area"],
  },
  {
    id: "google_solar",
    label: "Google Solar API",
    kind: "api",
    env: "GOOGLE_MAPS_API_KEY",
    needsKey: true,
    gives: ["roof segments", "pitch per plane", "imagery", "solar potential"],
    docs: "https://developers.google.com/maps/documentation/solar",
  },
  {
    id: "sunroof",
    label: "Sunroof / segmentation model (local)",
    kind: "local-model",
    env: "SUNROOF_MODEL_DIR",
    needsKey: false,
    gives: ["roof mask", "plane segmentation"],
    docs: "https://github.com/google/sunroof",
  },
];

/**
 * @param {{points?: Array<{lat:number,lng:number}>, lat?: number, lng?: number,
 *          pitch?: number, overhangFt?: number, wastePct?: number, shape?: string,
 *          apiKey?: string, fetchImpl?: typeof fetch}} input
 */
export async function measureRoof(input = {}) {
  const { points, apiKey, fetchImpl = fetch } = input;

  if (Array.isArray(points) && points.length >= 3) {
    return { ok: true, status: 200, provider: "footprint", body: roofMetrics(input) };
  }

  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      body: {
        error: "roof_provider_required",
        detail: "Send a footprint polygon, or set GOOGLE_MAPS_API_KEY for Google Solar roof geometry.",
        options: ROOF_PROVIDERS.map((p) => ({ id: p.id, label: p.label, env: p.env || null, needsKey: p.needsKey })),
      },
    };
  }

  if (typeof input.lat !== "number" || typeof input.lng !== "number") {
    return {
      ok: false,
      status: 400,
      body: { error: "location_required", detail: "Provide lat and lng when no footprint is supplied." },
    };
  }

  try {
    const url =
      "https://solar.googleapis.com/v1/buildingInsights:findClosest" +
      `?location.latitude=${input.lat}&location.longitude=${input.lng}&requiredQuality=HIGH&key=${apiKey}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      return {
        ok: false,
        status: 502,
        body: { error: "solar_upstream", detail: `Google Solar responded ${res.status}` },
      };
    }
    const data = await res.json();
    return { ok: true, status: 200, provider: "google_solar", body: normaliseSolar(data, input) };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      body: { error: "solar_unreachable", detail: String(err?.message || err) },
    };
  }
}

/** Google Solar's segmentation → our metric shape, with honest gaps. */
export function normaliseSolar(data, input) {
  const segments = data?.solarPotential?.roofSegmentStats || [];
  const planes = segments.map((s, i) => ({
    id: `plane_${i + 1}`,
    pitchDegrees: s.pitchDegrees ?? null,
    pitch: s.pitchDegrees ? Number((Math.tan((s.pitchDegrees * Math.PI) / 180) * 12).toFixed(1)) : null,
    azimuthDegrees: s.azimuthDegrees ?? null,
    areaSqFt: s.stats?.areaMeters2 ? Number((s.stats.areaMeters2 * 10.7639).toFixed(1)) : null,
  }));
  const slopedSqFt = planes.reduce((a, p) => a + (p.areaSqFt || 0), 0);
  const squares = slopedSqFt / 100;
  return {
    provider: "google_solar",
    imageryDate: data?.imageryDate ?? null,
    regionCode: data?.regionCode ?? null,
    maxArrayPanels: data?.solarPotential?.maxArrayPanelsCount ?? null,
    planes,
    slopedSqFt: Number(slopedSqFt.toFixed(1)),
    squares: Number(squares.toFixed(2)),
    squaresWithWaste: Number((squares * 1.1).toFixed(2)),
    pitch: input.pitch ?? null,
    note: "Areas come from Google's roof segments; verify pitch and waste before ordering.",
  };
}

/**
 * lib/inspect.mjs — the inspection planner and the signed rule set.
 *
 * The planner is where the evidence stops being a datasheet and becomes a job:
 * given a material, an age, a storm and a forecast, it returns an ordered list of
 * tasks with the threshold that triggered each one, the tool to bring and the
 * claim that justifies it.
 *
 * The rule table is exported so it can be hashed and signed (the gateway's
 * receipt signer does that), which makes "which threshold version decided this"
 * answerable later.
 */

import { canonicalJson } from "./upstream.mjs";

export const RULESET_ID = "auctum.atlas.inspection.rules";
export const RULESET_VERSION = "1.0.0";

/* ── Thresholds ──────────────────────────────────────────────────────────── */

export const WIND_RULES = {
  asphalt_shingle: { ratedMph: 60, note: "3-tab minimum; architectural products are often 110 mph rated (ASTM D7158/D3161)." },
  metal: { ratedMph: 140, note: "Standing seam ratings vary by clip and panel; verify the manufacturer's report." },
  tpo: { ratedMph: 90, note: "Membrane rating depends on fastening and edge metal." },
  epdm: { ratedMph: 90, note: "Ballasted and adhered systems behave differently in uplift." },
  modified_bitumen: { ratedMph: 90, note: "Cap sheet and fastener pattern govern uplift." },
  clay_tile: { ratedMph: 110, note: "Tile is brittle; uplift and breakage are separate failure modes." },
};

export const ICE_DAM_RISK_F = 28;

/** The complete table that gets hashed and signed. */
export function ruleTable() {
  return {
    rulesetId: RULESET_ID,
    version: RULESET_VERSION,
    hysteresis: "bands are inclusive of the lower bound, exclusive of the upper",
    wind: WIND_RULES,
    iceDamRiskF: ICE_DAM_RISK_F,
    materials: ["asphalt_shingle", "metal", "tpo", "epdm", "modified_bitumen", "clay_tile"],
    provenance: "thresholds are inspection heuristics drawn from the forensic literature and manufacturer test standards; not a coverage decision",
  };
}

/** Stable digest of the rule table, independent of key order. */
export function ruleDigest(table = ruleTable()) {
  return canonicalJson(table);
}

/* ── Planner ─────────────────────────────────────────────────────────────── */

const mm = (min) => min;

/**
 * @param {{material:string, ageYears?:number, hailInches?:number, windMph?:number,
 *          forecastLowF?:number, storm?:{event?:string,severity?:string}, lat?:number, lng?:number}} input
 */
export function buildInspectionPlan(input = {}) {
  const material = input.material;
  const wind = WIND_RULES[material];
  if (!wind) {
    const err = new Error(`unknown material: ${material}`);
    err.code = "unknown_material";
    throw err;
  }

  const ageYears = Number(input.ageYears ?? 0);
  const hail = Number(input.hailInches ?? 0);
  const gust = Number(input.windMph ?? 0);
  const low = input.forecastLowF === undefined ? null : Number(input.forecastLowF);
  const tasks = [];

  tasks.push({
    id: "safety",
    title: "Perimeter and access check",
    priority: 1,
    why: "Ladder, roof edge and weather safety before any inspection.",
    tools: ["ladder stabilizer", "harness", "chalk", "camera"],
    minutes: mm(15),
    evidence: [],
  });

  if (hail >= 0.75) {
    tasks.push({
      id: "hail-scan",
      title: "Hail impact scan",
      priority: hail >= 1 ? 1 : 2,
      why: `${hail} in stones are at or above the damage band for ${material}.`,
      tools: ["ruler", "chalk", "scale card", "camera"],
      minutes: mm(30),
      evidence: [{ rule: "hail", value: hail, basis: "material impact thresholds" }],
    });
  }

  if (gust >= 40) {
    tasks.push({
      id: "wind-uplift",
      title: "Wind uplift and edge metal",
      priority: gust >= 60 ? 1 : 2,
      why: `${gust} mph observed; ${material} is typically rated to ${wind.ratedMph} mph.`,
      tools: ["binoculars", "camera", "sealant probe"],
      minutes: mm(25),
      evidence: [{ rule: "wind", value: gust, rated: wind.ratedMph, basis: wind.note }],
    });
  }

  if (material === "asphalt_shingle" && ageYears >= 15) {
    tasks.push({
      id: "granule-aging",
      title: "Granule loss and mat exposure",
      priority: 2,
      why: "Aged shingles embrittle; granule loss is the leading indicator of hail damage.",
      tools: ["camera", "scraper", "tape measure"],
      minutes: mm(20),
      evidence: [{ rule: "age", value: ageYears }],
    });
  }

  if (material === "metal") {
    tasks.push({
      id: "fasteners",
      title: "Fasteners, clips and edge metal",
      priority: 2,
      why: "Metal failures start at the fastening line and edge metal before the panel itself.",
      tools: ["camera", "sealant probe", "screwdriver"],
      minutes: mm(20),
      evidence: [{ rule: "material", value: material, basis: wind.note }],
    });
  }

  if (["tpo", "epdm", "modified_bitumen"].includes(material)) {
    tasks.push({
      id: "seams",
      title: "Seam and fastener inspection",
      priority: 2,
      why: "Seam integrity is the failure path on single-ply and mod-bit assemblies.",
      tools: ["seam probe", "camera"],
      minutes: mm(25),
      evidence: [{ rule: "material", value: material }],
    });
  }

  if (low !== null && low <= ICE_DAM_RISK_F) {
    tasks.push({
      id: "ice-dam",
      title: "Ice dam and attic ventilation check",
      priority: 2,
      why: `Forecast low ${low}°F is at or below the ${ICE_DAM_RISK_F}°F ice-dam risk line.`,
      tools: ["flashlight", "moisture meter"],
      minutes: mm(20),
      evidence: [{ rule: "forecast", value: low }],
    });
  }

  tasks.push({
    id: "photograph",
    title: "Sealed capture set",
    priority: 1,
    why: "Every finding needs a scaled photo and a hash in the packet.",
    tools: ["phone with AUCTUM capture", "scale card"],
    minutes: mm(15),
    evidence: [{ rule: "capture", basis: "scale card + timestamp + hash" }],
  });

  const ordered = tasks.sort((a, b) => a.priority - b.priority || a.minutes - b.minutes);
  return {
    material,
    materialLabel: material.replace("_", " "),
    inputs: { hailInches: hail, windMph: gust, ageYears, forecastLowF: low },
    storm: input.storm ?? null,
    tasks: ordered,
    minutes: ordered.reduce((a, t) => a + t.minutes, 0),
    whatWouldChangeTheCall: [
      hail >= 1 ? "A confirmed stone measurement below 0.75 in would drop the hail task." : "A confirmed stone measurement at or above 1 in would add a hail task.",
      gust >= 60 ? "Manufacturer uplift paperwork could move wind from priority 1 to documentation-only." : "Any missing shingle or lifted edge metal raises wind priority.",
      low !== null ? "An attic inspection showing sealed ventilation reduces the ice-dam concern." : "A forecast below 28°F adds an ice-dam task.",
    ],
    ruleset: { id: RULESET_ID, version: RULESET_VERSION },
    notAClaimDecision: true,
    note: "Ordered inspection guidance. Coverage and repair scope remain an adjuster's and contractor's judgement.",
  };
}

/* ── Calibration ─────────────────────────────────────────────────────────── */

/**
 * Propose threshold shifts from confirmed outcomes. Never applies them.
 * Each observation: { material, hailInches, confirmed: boolean }.
 */
export function proposeCalibration(observations) {
  const byMaterial = {};
  for (const o of observations || []) {
    if (!o || typeof o.hailInches !== "number" || typeof o.confirmed !== "boolean") continue;
    (byMaterial[o.material] ||= []).push(o);
  }

  const proposals = [];
  for (const [material, rows] of Object.entries(byMaterial)) {
    const sorted = rows.slice().sort((a, b) => a.hailInches - b.hailInches);
    // The boundary that best separates confirmed from unconfirmed.
    let best = { cut: null, error: Infinity };
    for (const row of sorted) {
      const cut = row.hailInches;
      const error =
        rows.filter((r) => r.hailInches < cut && r.confirmed).length +
        rows.filter((r) => r.hailInches >= cut && !r.confirmed).length;
      if (error < best.error) best = { cut, error };
    }
    const rate = rows.length ? best.error / rows.length : 0;
    proposals.push({
      material,
      observations: rows.length,
      suggestedBoundaryIn: best.cut,
      misclassificationRate: Number(rate.toFixed(3)),
      action:
        rows.length < 8
          ? "insufficient sample — no proposal"
          : rate > 0.2
            ? "review — the published boundary disagrees with these outcomes"
            : "consistent with outcomes — no change proposed",
      applied: false,
    });
  }

  return {
    proposals,
    minimumSample: 8,
    applied: false,
    note: "Proposals only. A threshold moves through a dated deviation after review, never automatically.",
  };
}

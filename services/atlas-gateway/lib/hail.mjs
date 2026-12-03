/**
 * lib/hail.mjs — hail damage assessment from material, stone size and roof age.
 *
 * This is what the evidence pipeline feeds. Each material has impact thresholds
 * drawn from the forensic and standards literature, and every band carries its
 * basis so an adjuster can see why 1.25 in matters for metal and 1.0 in matters
 * for an aged shingle roof.
 *
 * The rules are deterministic. They are not a coverage decision, and the output
 * says so: `notAClaimDecision: true`.
 */

export const MATERIALS = {
  asphalt_shingle: {
    label: "Asphalt shingle (3-tab / architectural)",
    thresholds: [
      { below: 0.75, band: "none" },
      { below: 1.0, band: "possible" },
      { below: 1.5, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0.25,
    tests: ["UL 2218 Class 4 impact", "ASTM D3161 wind", "ASTM D7158 wind"],
    basis:
      "Granule loss and mat fracture on asphalt shingles are the classic hail indicators; 1 in is the common inspection threshold, with impact-rated (Class 4) products specified for higher resistance.",
  },
  metal: {
    label: "Metal (standing seam / exposed fastener)",
    thresholds: [
      { below: 1.0, band: "none" },
      { below: 1.25, band: "cosmetic" },
      { below: 2.0, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0,
    tests: ["UL 2218 Class 4 impact", "FM 4470"],
    basis:
      "Metal roofs dent and oil-can at larger stone sizes than shingles; cosmetic dents are commonly distinguished from functional damage, so the bands separate the two.",
  },
  tpo: {
    label: "TPO single-ply membrane",
    thresholds: [
      { below: 0.75, band: "none" },
      { below: 1.0, band: "possible" },
      { below: 1.5, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0,
    tests: ["ASTM D6878", "seam peel (ASTM D751)"],
    basis:
      "Single-ply membranes bruise and crack at seams; seam integrity is the failure path, so seam inspection is part of the protocol rather than optional.",
  },
  epdm: {
    label: "EPDM single-ply membrane",
    thresholds: [
      { below: 0.75, band: "none" },
      { below: 1.0, band: "possible" },
      { below: 1.75, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0,
    tests: ["ASTM D4637", "seam peel (ASTM D751)"],
    basis:
      "EPDM is elastic and tolerates small stones; punctures and seam separation at larger sizes are the damage modes to document.",
  },
  modified_bitumen: {
    label: "Modified bitumen",
    thresholds: [
      { below: 0.75, band: "none" },
      { below: 1.0, band: "possible" },
      { below: 1.5, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0,
    tests: ["ASTM D6162", "ASTM D6163"],
    basis:
      "Modified bitumen surfaces bruise and fracture; granule loss and mat exposure are the documented indicators.",
  },
  clay_tile: {
    label: "Clay / concrete tile",
    thresholds: [
      { below: 1.0, band: "none" },
      { below: 1.25, band: "possible" },
      { below: 2.0, band: "likely" },
      { below: 99, band: "severe" },
    ],
    class4BoostIn: 0,
    tests: ["ASTM C1167", "freeze-thaw (ASTM C67)"],
    basis:
      "Tile is brittle: breakage and spalling are the damage modes, and hairline cracks should be photographed wet to be visible.",
  },
};

export const BAND_ORDER = ["none", "possible", "cosmetic", "likely", "severe"];

const ENTRY = [
  "Record the date, time and reported storm; capture the NWS alert id or report.",
  "Measure at least ten hailstones (or the largest available) against a ruler in the same photo.",
  "Photograph each slope separately, with a scale and a wide shot for orientation.",
  "Document granule loss, mat exposure, fractures, dents, seam separation and punctures — whichever apply to the material.",
  "Keep the sealed capture chain intact: hashes and timestamps are part of the packet, not an afterthought.",
];

/**
 * @param {{material: keyof typeof MATERIALS, hailInches: number, ageYears?: number,
 *          impactClass?: 1|2|3|4}} input
 */
export function assessHail(input = {}) {
  const material = MATERIALS[input.material];
  if (!material) {
    const err = new Error(`unknown material: ${input.material}`);
    err.code = "unknown_material";
    err.materials = Object.keys(MATERIALS);
    throw err;
  }
  const hailInches = Number(input.hailInches);
  if (!Number.isFinite(hailInches) || hailInches < 0 || hailInches > 8) {
    const err = new Error("hailInches must be between 0 and 8");
    err.code = "invalid_hail_size";
    throw err;
  }

  const ageYears = Number(input.ageYears ?? 0);
  const impactClass = Number(input.impactClass ?? 0);
  const modifiers = [];

  // Class 4 products are tested against larger impacts; raise the effective size.
  const effective = impactClass === 4 && material.class4BoostIn ? hailInches + material.class4BoostIn : hailInches;
  if (effective !== hailInches) {
    modifiers.push({
      kind: "impact_class",
      effect: `Class 4 product credited: +${material.class4BoostIn} in effective resistance`,
    });
  }

  // Aged asphalt embrittles; lower the first damage band by a quarter inch.
  if (input.material === "asphalt_shingle" && ageYears >= 15) {
    modifiers.push({
      kind: "age",
      effect: "roof age ≥ 15 years: treated as aged shingle, first damage band lowered by 0.25 in",
    });
  }

  const adjusted = material.thresholds.map((t) => ({
    ...t,
    below: input.material === "asphalt_shingle" && ageYears >= 15 && t.band !== "none" ? Math.max(0.25, t.below - 0.25) : t.below,
  }));
  const band = adjusted.find((t) => effective < t.below)?.band || "severe";

  return {
    material: input.material,
    materialLabel: material.label,
    hailInches,
    effectiveHailInches: Number(effective.toFixed(2)),
    ageYears,
    impactClass: impactClass || null,
    band,
    bandIndex: BAND_ORDER.indexOf(band),
    thresholds: adjusted.map((t) => ({ below: t.below, band: t.band })),
    modifiers,
    tests: material.tests,
    protocol: ENTRY,
    basis: material.basis,
    confidence: hailInches >= 1 ? "medium" : "low",
    notAClaimDecision: true,
    note: "Damage likelihood only. Coverage depends on the policy, the storm verification and a licensed adjuster's inspection.",
  };
}

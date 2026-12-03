/**
 * lib/estimating.mjs — line items with risk multipliers that cite their basis.
 *
 * Every multiplier names the condition that triggered it. Composition is additive
 * and capped, and the cap is reported — a steep, aged, two-layer winter roof does
 * not scale to +80% by accident.
 */

export const LINE_ITEMS = {
  tear_off: { label: "Tear-off and disposal", unit: "sq", rate: 85 },
  underlayment: { label: "Synthetic underlayment", unit: "sq", rate: 45 },
  shingles: { label: "Shingle field", unit: "sq", rate: 140 },
  flashing: { label: "Flashing and counterflashing", unit: "lf", rate: 14 },
  ridge_cap: { label: "Ridge / hip cap", unit: "lf", rate: 12 },
  drip_edge: { label: "Drip edge", unit: "lf", rate: 6 },
  vents: { label: "Ventilation", unit: "each", rate: 95 },
};

export const RISK_MULTIPLIERS = [
  { id: "steep", when: (r) => r.pitch >= 8, add: 0.12, basis: "pitch ≥ 8/12: steep-slope labour and fall protection" },
  { id: "very_steep", when: (r) => r.pitch >= 10, add: 0.06, basis: "pitch ≥ 10/12: additional staging" },
  { id: "aged", when: (r) => (r.conditionPct ?? 100) < 50, add: 0.08, basis: "condition < 50%: brittle decking and fastener removal risk" },
  { id: "second_layer", when: (r) => (r.layers ?? 1) >= 2, add: 0.1, basis: "two or more layers: extra tear-off and disposal" },
  { id: "height", when: (r) => (r.stories ?? 1) >= 2, add: 0.05, basis: "two or more storeys: material handling" },
  { id: "winter", when: (r) => (r.forecastLowF ?? 60) <= 35, add: 0.06, basis: "forecast low ≤ 35 °F: sealant and schedule risk" },
  { id: "specialty", when: (r) => ["metal", "clay_tile"].includes(r.material), add: 0.08, basis: "specialty material: skilled labour" },
];

export const MAX_RISK = 0.45;

/**
 * @param {{squares:number, linearFeet?:number, items?:string[], roof?:object}} input
 */
export function estimateLineItems(input = {}) {
  const squares = Number(input.squares);
  if (!Number.isFinite(squares) || squares <= 0) {
    const err = new Error("squares must be a positive number");
    err.code = "invalid_squares";
    throw err;
  }
  const linearFeet = Number(input.linearFeet ?? squares * 4);
  const roof = input.roof || {};
  const requested = input.items || Object.keys(LINE_ITEMS);

  const factors = RISK_MULTIPLIERS.filter((m) => m.when(roof)).map((m) => ({
    id: m.id,
    add: m.add,
    basis: m.basis,
  }));
  const rawRisk = factors.reduce((a, f) => a + f.add, 0);
  const risk = Math.min(MAX_RISK, rawRisk);
  const capped = rawRisk > MAX_RISK;

  const lines = requested
    .filter((id) => LINE_ITEMS[id])
    .map((id) => {
      const item = LINE_ITEMS[id];
      const quantity = item.unit === "sq" ? squares : item.unit === "lf" ? linearFeet : Math.max(1, Math.round(squares / 4));
      const base = quantity * item.rate;
      const adjusted = base * (1 + risk);
      return {
        id,
        label: item.label,
        unit: item.unit,
        quantity: Number(quantity.toFixed(1)),
        rate: item.rate,
        base: Number(base.toFixed(2)),
        riskMultiplier: Number((1 + risk).toFixed(3)),
        total: Number(adjusted.toFixed(2)),
      };
    });

  const baseTotal = lines.reduce((a, l) => a + l.base, 0);
  const total = lines.reduce((a, l) => a + l.total, 0);

  return {
    squares,
    linearFeet: Number(linearFeet.toFixed(1)),
    risk,
    riskPct: Number((risk * 100).toFixed(1)),
    capped,
    cap: MAX_RISK,
    factors,
    lines,
    baseTotal: Number(baseTotal.toFixed(2)),
    total: Number(total.toFixed(2)),
    overheadNote: "Labour and material only. Permits, dumpsters, overhead and profit are quoted separately.",
  };
}

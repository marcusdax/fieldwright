/**
 * lib/durability.mjs — material aging curves and remaining life.
 *
 * A roof's condition is a decay curve, not a guess. Each material carries a
 * nominal service life and sensitivity to UV, freeze-thaw and hail; exposure
 * accelerates effective age, and the curve returns a condition percentage, a
 * remaining-life estimate and the grade a client would recognise.
 *
 * Deterministic, and explicit about what it does not know: no inspection history
 * means lower confidence, and the output says so.
 */

export const MATERIAL_LIFE = {
  asphalt_shingle: { label: "Asphalt shingle", lifeYears: 20, uv: 1.0, freeze: 0.9, hail: 1.2 },
  metal: { label: "Metal", lifeYears: 45, uv: 0.3, freeze: 0.2, hail: 0.6 },
  tpo: { label: "TPO", lifeYears: 20, uv: 1.2, freeze: 0.6, hail: 0.9 },
  epdm: { label: "EPDM", lifeYears: 25, uv: 1.1, freeze: 0.5, hail: 0.8 },
  modified_bitumen: { label: "Modified bitumen", lifeYears: 18, uv: 1.3, freeze: 0.8, hail: 1.0 },
  clay_tile: { label: "Clay / concrete tile", lifeYears: 50, uv: 0.2, freeze: 1.0, hail: 1.1 },
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const gradeOf = (condition) =>
  condition >= 85 ? "A" : condition >= 70 ? "B" : condition >= 55 ? "C" : condition >= 35 ? "D" : "F";

/**
 * @param {{material:string, ageYears:number, freezeThawDays?:number, uvIndex?:number,
 *          hailEvents?:number, maintenance?:'none'|'occasional'|'documented'}} input
 */
export function remainingLife(input = {}) {
  const mat = MATERIAL_LIFE[input.material];
  if (!mat) {
    const err = new Error(`unknown material: ${input.material}`);
    err.code = "unknown_material";
    err.materials = Object.keys(MATERIAL_LIFE);
    throw err;
  }
  const age = Number(input.ageYears);
  if (!Number.isFinite(age) || age < 0 || age > 120) {
    const err = new Error("ageYears must be between 0 and 120");
    err.code = "invalid_age";
    throw err;
  }

  const freeze = Number(input.freezeThawDays ?? 0);
  const uv = Number(input.uvIndex ?? 5);
  const hail = Number(input.hailEvents ?? 0);
  const maintenance = input.maintenance ?? "none";

  const factors = [];
  let exposure = 1;

  const uvFactor = clamp((uv / 11) * mat.uv * 0.18, 0, 0.35);
  if (uvFactor > 0.01) {
    exposure += uvFactor;
    factors.push({ kind: "uv", effect: `+${(uvFactor * 100).toFixed(0)}% effective age from UV exposure`, value: uv });
  }
  const freezeFactor = clamp((freeze / 60) * mat.freeze * 0.25, 0, 0.4);
  if (freezeFactor > 0.01) {
    exposure += freezeFactor;
    factors.push({ kind: "freeze_thaw", effect: `+${(freezeFactor * 100).toFixed(0)}% from ${freeze} freeze-thaw days`, value: freeze });
  }
  const hailFactor = clamp((hail / 3) * mat.hail * 0.3, 0, 0.45);
  if (hailFactor > 0.01) {
    exposure += hailFactor;
    factors.push({ kind: "hail", effect: `+${(hailFactor * 100).toFixed(0)}% from ${hail} hail events`, value: hail });
  }
  if (maintenance === "documented") {
    exposure -= 0.1;
    factors.push({ kind: "maintenance", effect: "−10% for documented maintenance", value: "documented" });
  } else if (maintenance === "occasional") {
    exposure -= 0.04;
    factors.push({ kind: "maintenance", effect: "−4% for occasional repair", value: "occasional" });
  }
  exposure = clamp(exposure, 0.6, 2.5);

  const effectiveAge = age * exposure;
  const ratio = clamp(effectiveAge / mat.lifeYears, 0, 1.4);
  const condition = clamp(100 * Math.exp(-Math.pow(ratio, 1.35) * Math.LN2), 0, 100);
  const remainingYears = Math.max(0, mat.lifeYears - effectiveAge);

  const curve = [0, 5, 10, 15, 20, 25, 30, 35]
    .filter((y) => y <= mat.lifeYears + 5)
    .map((y) => {
      const r = clamp((y * exposure) / mat.lifeYears, 0, 1.4);
      return { ageYears: y, condition: Number(clamp(100 * Math.exp(-Math.pow(r, 1.35) * Math.LN2), 0, 100).toFixed(1)) };
    });

  return {
    material: input.material,
    materialLabel: mat.label,
    nominalLifeYears: mat.lifeYears,
    ageYears: age,
    exposureFactor: Number(exposure.toFixed(3)),
    effectiveAgeYears: Number(effectiveAge.toFixed(1)),
    conditionPct: Number(condition.toFixed(1)),
    grade: gradeOf(condition),
    remainingYears: Number(remainingYears.toFixed(1)),
    endOfLifeImminent: remainingYears <= 2 || condition < 35,
    factors,
    curve,
    confidence: age > 0 && (freeze > 0 || hail > 0 || input.maintenance) ? "medium" : "low",
    note: "A model, not an inspection. Condition depends on the actual assembly, ventilation and repair history.",
  };
}

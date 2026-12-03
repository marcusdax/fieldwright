import test from "node:test";
import assert from "node:assert/strict";
import { remainingLife, MATERIAL_LIFE } from "../services/atlas-gateway/lib/durability.mjs";
import { estimateLineItems, MAX_RISK } from "../services/atlas-gateway/lib/estimating.mjs";
import { buildPlaybook } from "../services/atlas-gateway/lib/playbook.mjs";
import { assignTasks, matchCrews } from "../services/atlas-gateway/lib/crew.mjs";
import { buildDisputePack } from "../services/atlas-gateway/lib/dispute.mjs";

/* ── Durability ──────────────────────────────────────────────────────────── */

test("a new roof is near full condition and a 20-year shingle at 20 years is not", () => {
  const fresh = remainingLife({ material: "asphalt_shingle", ageYears: 1 });
  assert.ok(fresh.conditionPct > 90);
  assert.ok(fresh.remainingYears > 15);

  const old = remainingLife({ material: "asphalt_shingle", ageYears: 20 });
  assert.ok(old.conditionPct < 55);
  assert.ok(old.remainingYears < 2);
});

test("climate exposure accelerates effective age", () => {
  const mild = remainingLife({ material: "asphalt_shingle", ageYears: 10 });
  const harsh = remainingLife({ material: "asphalt_shingle", ageYears: 10, freezeThawDays: 60, hailEvents: 3, uvIndex: 10 });
  assert.ok(harsh.exposureFactor > mild.exposureFactor);
  assert.ok(harsh.effectiveAgeYears > mild.effectiveAgeYears);
  assert.ok(harsh.conditionPct < mild.conditionPct);
  assert.ok(harsh.factors.length >= 3);
});

test("documented maintenance slows the decay", () => {
  const plain = remainingLife({ material: "asphalt_shingle", ageYears: 12 });
  const kept = remainingLife({ material: "asphalt_shingle", ageYears: 12, maintenance: "documented" });
  assert.ok(kept.conditionPct > plain.conditionPct);
});

test("metal outlasts shingle at the same age", () => {
  const shingle = remainingLife({ material: "asphalt_shingle", ageYears: 15 });
  const metal = remainingLife({ material: "metal", ageYears: 15 });
  assert.ok(metal.remainingYears > shingle.remainingYears);
  assert.equal(Object.keys(MATERIAL_LIFE).length, 6);
});

test("bad input is refused", () => {
  assert.throws(() => remainingLife({ material: "slate", ageYears: 5 }), /unknown material/);
  assert.throws(() => remainingLife({ material: "metal", ageYears: -1 }), /between 0 and 120/);
});

/* ── Estimating ──────────────────────────────────────────────────────────── */

test("a flat, young roof carries no risk premium", () => {
  const e = estimateLineItems({ squares: 20, roof: { pitch: 4, conditionPct: 90, layers: 1, stories: 1 } });
  assert.equal(e.risk, 0);
  assert.equal(e.total, e.baseTotal);
  assert.ok(e.lines.length >= 5);
});

test("steep, aged, two-layer roofs stack risk up to the cap", () => {
  const e = estimateLineItems({
    squares: 20,
    roof: { pitch: 11, conditionPct: 40, layers: 2, stories: 2, forecastLowF: 20, material: "metal" },
  });
  assert.ok(e.risk > 0.3);
  assert.equal(e.capped, true);
  assert.equal(e.risk, MAX_RISK);
  const ids = e.factors.map((f) => f.id);
  assert.ok(ids.includes("steep") && ids.includes("aged") && ids.includes("second_layer"));
});

test("every line carries the multiplier and basis", () => {
  const e = estimateLineItems({ squares: 10, roof: { pitch: 9 } });
  assert.ok(e.lines.every((l) => l.riskMultiplier > 1));
  assert.ok(e.factors.every((f) => f.basis.length > 10));
  assert.ok(e.total > e.baseTotal);
});

test("invalid squares are refused", () => {
  assert.throws(() => estimateLineItems({ squares: 0 }), /positive/);
});

/* ── Playbook ────────────────────────────────────────────────────────────── */

test("a severe event adds tarping and orders four phases", () => {
  const p = buildPlaybook({ cell: "8826a1d", severity: "Severe", roofCount: 40, crewsAvailable: 4, certifiedCrews: 2 });
  assert.equal(p.phases.length, 4);
  const tarp = p.phases.flatMap((x) => x.tasks).find((t) => t.id === "tarp");
  assert.ok(tarp);
  assert.ok(p.demandHours > 0);
  assert.equal(p.notADispatchOrder, true);
});

test("a moderate event does not tarp", () => {
  const p = buildPlaybook({ cell: "8826a1d", severity: "Moderate", roofCount: 5, crewsAvailable: 2 });
  assert.ok(!p.phases.flatMap((x) => x.tasks).some((t) => t.id === "tarp"));
});

test("capacity shortfall is named, not hidden", () => {
  const p = buildPlaybook({ cell: "8826a1d", severity: "Severe", roofCount: 400, crewsAvailable: 1, certifiedCrews: 1 });
  assert.equal(p.bottleneck, "capacity");
  assert.match(p.capacityNote, /capacity/);
});

test("a cell is required", () => {
  assert.throws(() => buildPlaybook({ roofCount: 3 }), /cell/);
});

/* ── Crew matching ───────────────────────────────────────────────────────── */

const CREWS = [
  { id: "c1", name: "Alpha", modules: ["T1-02", "T3-02", "T3-01"], verified: true },
  { id: "c2", name: "Bravo", modules: ["T1-02"], verified: true },
  { id: "c3", name: "Charlie", modules: ["T1-02", "T3-02"], verified: true },
];

test("hail scan needs capture and scoring; partial crews keep their missing module", () => {
  const m = matchCrews({ taskType: "hail_scan", crews: CREWS });
  assert.equal(m.eligible.length, 2);
  const bravo = m.partial.find((c) => c.id === "c2");
  assert.deepEqual(bravo.missing, ["T3-02"]);
});

test("assignment respects verification and balances load", () => {
  const a = assignTasks({
    tasks: [
      { id: "t1", type: "hail_scan" },
      { id: "t2", type: "hail_scan" },
      { id: "t3", type: "capture" },
    ],
    crews: CREWS,
  });
  assert.equal(a.assignments.length, 3);
  assert.equal(a.unassigned.length, 0);
  assert.ok(Object.values(a.load).every((n) => n <= 2));
});

test("unassignable work carries the shortest fix", () => {
  const a = assignTasks({
    tasks: [{ id: "t1", type: "attest" }],
    crews: [{ id: "c9", modules: ["T1-02"], verified: true }],
  });
  assert.equal(a.assignments.length, 0);
  assert.equal(a.unassigned[0].shortestFix, "T4-01");
});

/* ── Dispute pack ────────────────────────────────────────────────────────── */

const PACK_INPUT = {
  claim: { carrier: "Example Mutual", claimNumber: "CLM-1", denialReason: "no storm damage, wear and tear", paidAmount: 4000, requestedAmount: 12400 },
  roof: { address: "2318 Elmwood Blvd" },
  hail: { materialLabel: "asphalt shingle", hailInches: 1.25, band: "likely" },
  durability: { conditionPct: 62, grade: "C", remainingYears: 6.2, effectiveAgeYears: 12.1 },
  estimate: {
    total: 12400,
    lines: [{ label: "Shingle field", quantity: 14.8, unit: "sq", rate: 140, total: 2300, riskMultiplier: 1.2 }],
    factors: [{ id: "steep", add: 0.12, basis: "pitch ≥ 8/12" }],
  },
  evidence: [{ title: "Hail Damage Assessments to Low-Sloped Roof Systems", doi: "10.1201/9781003189305-4", year: 2021, claims: [{ value: "1.25 in", quote: "Hail impact damage is commonly reported for asphalt-composition shingle roof assemblies." }] }],
};

test("the dispute pack rebuts the denial with thresholds, condition and quantities", () => {
  const p = buildDisputePack(PACK_INPUT);
  const ids = p.rebuttals.map((r) => r.id);
  assert.ok(ids.includes("D1"));
  assert.ok(ids.includes("D2"));
  assert.ok(ids.includes("D3"));
  assert.ok(ids.includes("D4"));
  assert.match(p.rebuttals[0].text, /1\.25 in/);
  assert.match(p.markdown, /## Rebuttals/);
  assert.match(p.markdown, /## Quantities/);
  assert.equal(p.notALegalFiling, true);
});

test("a paid-in-full claim produces no quantity rebuttal", () => {
  const p = buildDisputePack({ ...PACK_INPUT, claim: { ...PACK_INPUT.claim, paidAmount: 20000 } });
  assert.ok(!p.rebuttals.some((r) => r.id === "D3"));
});

test("a pack without evidence says so instead of inventing cites", () => {
  const p = buildDisputePack({ ...PACK_INPUT, evidence: [] });
  assert.ok(p.sections.find((s) => s.heading === "Evidence").lines[0].includes("No evidence"));
});

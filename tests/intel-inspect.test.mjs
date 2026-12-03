import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInspectionPlan,
  proposeCalibration,
  ruleDigest,
  ruleTable,
  RULESET_VERSION,
} from "../services/atlas-gateway/lib/inspect.mjs";

test("the rule digest is stable and key-order independent", () => {
  const a = ruleDigest(ruleTable());
  const b = ruleDigest(ruleTable());
  assert.equal(a, b);
  const shuffled = { ...ruleTable() };
  shuffled.wind = Object.fromEntries(Object.entries(shuffled.wind).reverse());
  assert.equal(ruleDigest(shuffled), a);
});

test("a hail-and-wind storm produces an ordered plan with the triggers named", () => {
  const plan = buildInspectionPlan({
    material: "asphalt_shingle",
    ageYears: 18,
    hailInches: 1.25,
    windMph: 65,
    forecastLowF: 20,
    storm: { event: "Severe Thunderstorm Warning", severity: "Severe" },
  });
  const ids = plan.tasks.map((t) => t.id);
  assert.ok(ids.includes("hail-scan"));
  assert.ok(ids.includes("wind-uplift"));
  assert.ok(ids.includes("granule-aging"));
  assert.ok(ids.includes("ice-dam"));
  assert.equal(ids[0], "safety");
  // Priority 1 tasks come before priority 2.
  const firstPriority2 = plan.tasks.findIndex((t) => t.priority === 2);
  const lastPriority1 = plan.tasks.map((t) => t.priority).lastIndexOf(1);
  assert.ok(firstPriority2 === -1 || lastPriority1 < firstPriority2);
  assert.ok(plan.minutes >= 60);
  assert.equal(plan.ruleset.version, RULESET_VERSION);
  assert.equal(plan.notAClaimDecision, true);
});

test("a calm day on metal does not invent hail or ice tasks", () => {
  const plan = buildInspectionPlan({ material: "metal", ageYears: 5, hailInches: 0, windMph: 10 });
  const ids = plan.tasks.map((t) => t.id);
  assert.ok(!ids.includes("hail-scan"));
  assert.ok(!ids.includes("ice-dam"));
  assert.ok(ids.includes("fasteners"));
  assert.ok(ids.includes("photograph"));
});

test("wind triggers at 40 mph and escalates at 60", () => {
  const light = buildInspectionPlan({ material: "asphalt_shingle", windMph: 30 });
  assert.ok(!light.tasks.some((t) => t.id === "wind-uplift"));
  const strong = buildInspectionPlan({ material: "asphalt_shingle", windMph: 65 });
  const task = strong.tasks.find((t) => t.id === "wind-uplift");
  assert.equal(task.priority, 1);
  assert.match(task.why, /rated to 60 mph/);
});

test("what would change the call is specific, not boilerplate", () => {
  const plan = buildInspectionPlan({ material: "asphalt_shingle", hailInches: 1.2, windMph: 65, forecastLowF: 20 });
  assert.equal(plan.whatWouldChangeTheCall.length, 3);
  assert.match(plan.whatWouldChangeTheCall[0], /below 0\.75 in/);
});

test("unknown materials are refused with a code", () => {
  assert.throws(() => buildInspectionPlan({ material: "slate" }), /unknown material/);
});

test("calibration proposes a boundary only when the outcomes disagree", () => {
  const clean = Array.from({ length: 10 }, (_, i) => ({
    material: "asphalt_shingle",
    hailInches: i < 5 ? 0.5 : 1.5,
    confirmed: i >= 5,
  }));
  const cleanResult = proposeCalibration(clean);
  const cleanProposal = cleanResult.proposals.find((p) => p.material === "asphalt_shingle");
  assert.equal(cleanProposal.applied, false);
  assert.match(cleanProposal.action, /consistent|insufficient/);

  const inverted = Array.from({ length: 10 }, (_, i) => ({
    material: "asphalt_shingle",
    hailInches: i < 5 ? 0.5 : 1.5,
    confirmed: i < 5, // damage at the small stones, none at the large ones
  }));
  const bad = proposeCalibration(inverted).proposals.find((p) => p.material === "asphalt_shingle");
  assert.equal(bad.applied, false);
  assert.ok(bad.misclassificationRate > 0.2);
  assert.match(bad.action, /review/);
});

test("calibration ignores malformed observations and never applies a change", () => {
  const result = proposeCalibration([{ material: "asphalt_shingle", hailInches: "1", confirmed: true }, null, {}]);
  assert.equal(result.proposals.length, 0);
  assert.equal(result.applied, false);
});

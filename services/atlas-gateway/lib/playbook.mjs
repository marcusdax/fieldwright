/**
 * lib/playbook.mjs — a per-cell, time-phased storm response plan.
 *
 * Inputs: the event and severity, the material mix and roof count in the cell,
 * the crews and how many are certified. Output: phases with tasks, the skill each
 * task needs, and an explicit capacity check — if demand exceeds capacity, the
 * plan says where it breaks instead of pretending.
 */

const HOURS_PER_CREW_DAY = 8;

export const PHASES = [
  { id: "immediate", label: "0–2 hours", windowHours: 2 },
  { id: "triage", label: "2–24 hours", windowHours: 22 },
  { id: "inspection", label: "24–72 hours", windowHours: 48 },
  { id: "recovery", label: "3–14 days", windowHours: 240 },
];

/**
 * @param {{cell:string, event?:string, severity?:string, roofCount?:number,
 *          materialMix?:Record<string,number>, crewsAvailable?:number,
 *          certifiedCrews?:number}} input
 */
export function buildPlaybook(input = {}) {
  const cell = input.cell;
  if (!cell || typeof cell !== "string") {
    const err = new Error("cell (H3) is required");
    err.code = "cell_required";
    throw err;
  }
  const severity = input.severity || "Moderate";
  const event = input.event || "Severe Thunderstorm";
  const roofCount = Math.max(0, Number(input.roofCount ?? 0));
  const crews = Math.max(0, Number(input.crewsAvailable ?? 0));
  const certified = Math.min(crews, Math.max(0, Number(input.certifiedCrews ?? 0)));
  const mix = input.materialMix || {};

  const severe = severity === "Severe" || severity === "Extreme";

  const tasks = (phase) => {
    if (phase === "immediate") {
      return [
        { id: "alerts", title: "Confirm alerts and cell boundary", role: "dispatcher", requires: [], minutes: 15, why: `${event} · ${severity} in ${cell}` },
        { id: "safety", title: "Safety stand-down and tarp queue", role: "crew_lead", requires: ["T3-01"], minutes: 45, why: "Active damage; roof access only with fall protection" },
        { id: "notify", title: "Notify active customers in cell", role: "dispatcher", requires: [], minutes: 20, why: "Clients with open jobs need a status message" },
      ];
    }
    if (phase === "triage") {
      return [
        { id: "canvass", title: "Canvass and damage triage", role: "field_operator", requires: ["T1-02", "T3-02"], minutes: Math.max(30, roofCount * 6), why: `${roofCount} roofs in cell; triage ranks them before dispatch` },
        { id: "capture", title: "Sealed photo capture per roof", role: "field_operator", requires: ["T1-02"], minutes: Math.max(20, roofCount * 4), why: "Every finding needs a hashed capture" },
        ...(severe
          ? [{ id: "tarp", title: "Emergency tarp deployment", role: "crew_lead", requires: ["T3-01"], minutes: Math.max(60, roofCount * 8), why: "Severe event: water intrusion risk" }]
          : []),
      ];
    }
    if (phase === "inspection") {
      const hailHeavy = (mix.asphalt_shingle || 0) + (mix.modified_bitumen || 0) > (mix.metal || 0);
      return [
        { id: "hail", title: "Hail assessment per material", role: "inspector", requires: ["T3-02"], minutes: Math.max(30, roofCount * 12), why: hailHeavy ? "Shingle-heavy mix: granule loss is the leading indicator" : "Metal-heavy mix: dent depth and cosmetic distinction" },
        { id: "estimate", title: "Line-item estimates with risk factors", role: "estimator", requires: ["T2-02"], minutes: Math.max(20, roofCount * 10), why: "Quantities before negotiation" },
        { id: "packet", title: "Seal decision packets", role: "inspector", requires: ["T4-01"], minutes: Math.max(15, roofCount * 6), why: "A released packet is what a carrier can audit" },
      ];
    }
    return [
      { id: "supplement", title: "Supplement and dispute packs", role: "estimator", requires: ["T4-01"], minutes: Math.max(30, roofCount * 12), why: "Negotiate from quantities and evidence, not from memory" },
      { id: "schedule", title: "Repair scheduling by crew skill", role: "dispatcher", requires: [], minutes: Math.max(20, roofCount * 3), why: "Match the qualification to the task" },
      { id: "close", title: "Outcome capture and calibration", role: "reviewer", requires: ["T4-01"], minutes: Math.max(20, roofCount * 3), why: "Outcomes are what moves thresholds later" },
    ];
  };

  const phases = PHASES.map((p) => {
    const phaseTasks = tasks(p.id);
    return {
      ...p,
      tasks: phaseTasks,
      minutes: phaseTasks.reduce((a, t) => a + t.minutes, 0),
    };
  });

  const totalMinutes = phases.flatMap((p) => p.tasks).reduce((a, t) => a + t.minutes, 0);
  const demandHours = Number((totalMinutes / 60).toFixed(1));
  const capacityHours = Number((crews * HOURS_PER_CREW_DAY).toFixed(1));
  const bottleneck = demandHours > capacityHours ? "capacity" : certified < Math.ceil(crews / 3) ? "certification" : null;

  return {
    cell,
    event,
    severity,
    roofCount,
    materialMix: mix,
    crews,
    certifiedCrews: certified,
    phases,
    demandHours,
    capacityHours,
    bottleneck,
    capacityNote:
      bottleneck === "capacity"
        ? `${demandHours} h of work against ${capacityHours} h of crew-day capacity: stage the inspection phase or bring crews.`
        : bottleneck === "certification"
          ? "Too few certified crews for the high-tier tasks; pair uncertified crews with a commander."
          : "Demand fits within capacity for the window.",
    notADispatchOrder: true,
    note: "Planning aid. Dispatch still depends on live safety, access and customer consent.",
  };
}

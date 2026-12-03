/**
 * lib/crew.mjs — match a task to verified skills, not to a person's name.
 *
 * Tasks declare the modules they need; crews declare the modules they hold
 * (T1-02 capture, T3-01 access, T3-02 hail scoring, T2-02 estimating, T4-01
 * attestation). A crew without a required module is not silently assigned — it
 * comes back with the exact missing module, which is the ShortestFix.
 */

export const TASK_SKILLS = {
  hail_scan: { label: "Hail impact scan", requires: ["T1-02", "T3-02"], tier: 3 },
  roof_access: { label: "Roof access and tarp", requires: ["T3-01"], tier: 3 },
  capture: { label: "Sealed photo capture", requires: ["T1-02"], tier: 1 },
  measure: { label: "Roof measurement", requires: ["T1-02", "T2-02"], tier: 2 },
  verbal_pin: { label: "Counterparty PIN and custody", requires: ["T2-01"], tier: 2 },
  estimate: { label: "Line-item estimating", requires: ["T2-02"], tier: 2 },
  attest: { label: "Packet attestation", requires: ["T4-01"], tier: 4 },
  thermal: { label: "Thermal / moisture scan", requires: ["T3-04"], tier: 3 },
};

/**
 * @param {{crews:Array<{id:string,name?:string,modules:string[],verified?:boolean,cell?:string}>,
 *          taskType:keyof TASK_SKILLS}} input
 */
export function matchCrews(input = {}) {
  const task = TASK_SKILLS[input.taskType];
  if (!task) {
    const err = new Error(`unknown task type: ${input.taskType}`);
    err.code = "unknown_task";
    err.tasks = Object.keys(TASK_SKILLS);
    throw err;
  }
  const crews = Array.isArray(input.crews) ? input.crews : [];
  const scored = crews.map((crew) => {
    const modules = Array.isArray(crew.modules) ? crew.modules : [];
    const missing = task.requires.filter((m) => !modules.includes(m));
    const held = task.requires.length - missing.length;
    return {
      id: crew.id,
      name: crew.name || crew.id,
      verified: Boolean(crew.verified),
      held,
      required: task.requires.length,
      missing,
      score: task.requires.length ? Number((held / task.requires.length).toFixed(2)) : 1,
    };
  });

  return {
    taskType: input.taskType,
    taskLabel: task.label,
    requires: task.requires,
    eligible: scored.filter((c) => c.missing.length === 0 && (c.verified || c.verified === false)).sort((a, b) => a.name.localeCompare(b.name)),
    unverified: scored.filter((c) => c.missing.length === 0 && !c.verified),
    partial: scored.filter((c) => c.missing.length > 0).sort((a, b) => b.score - a.score),
    note: "A crew without the required module is listed with its missing module — that is the unlock path, not a rejection.",
  };
}

/**
 * Greedy assignment: each task goes to a verified, fully-qualified crew with the
 * fewest assignments so far. Unassigned tasks keep the reason.
 */
export function assignTasks(input = {}) {
  const tasks = Array.isArray(input.tasks) ? input.tasks : [];
  const crews = Array.isArray(input.crews) ? input.crews : [];
  const load = new Map(crews.map((c) => [c.id, 0]));
  const assignments = [];
  const unassigned = [];

  for (const task of tasks) {
    const result = matchCrews({ taskType: task.type, crews });
    const candidates = result.eligible
      .filter((c) => c.verified)
      .sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0));
    if (!candidates.length) {
      unassigned.push({
        taskId: task.id,
        type: task.type,
        reason: result.partial.length ? "no fully-qualified verified crew" : "no verified crew",
        shortestFix: result.partial[0]?.missing[0] ?? null,
      });
      continue;
    }
    const chosen = candidates[0];
    load.set(chosen.id, (load.get(chosen.id) ?? 0) + 1);
    assignments.push({ taskId: task.id, type: task.type, crewId: chosen.id, crewName: chosen.name });
  }

  return { assignments, unassigned, load: Object.fromEntries(load), note: "Assignments respect verified modules only." };
}

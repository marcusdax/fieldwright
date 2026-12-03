# The Job Desk — five features over one rule set

Five capabilities that turn the roof/storm/evidence stack into a day of work.
All deterministic, all exposed over the gateway, all with tests.

| Feature | Endpoint | What it answers |
| --- | --- | --- |
| Material durability | `POST /api/v1/roof/durability` | How much life is left, and why |
| Estimating risk | `POST /api/v1/estimate/line-items` | What the work costs, and which risks moved it |
| Storm playbook | `POST /api/v1/storm/playbook` | What the cell does in the next 14 days |
| Crew matching | `POST /api/v1/crew/match`, `/assign` | Who is qualified, and what they are missing |
| Dispute pack | `POST /api/v1/dispute/pack` | How to argue the supplement, with cites |

---

## 1 · Durability index

`remainingLife({ material, ageYears, freezeThawDays, uvIndex, hailEvents, maintenance })`

- Nominal life per material (shingle 20 y, metal 45 y, tile 50 y, mod-bit 18 y).
- Exposure multiplier from UV, freeze-thaw and hail, weighted per material
  (metal barely cares about freeze-thaw; asphalt does).
- Condition = `100 · exp(−(effectiveAge/life)^1.35 · ln2)`, grade A–F, remaining
  years, and a curve at 5-year marks.
- Documented maintenance discounts effective age by 10%.

An 18-year shingle roof with 20 freeze-thaw days and one hail event lands at
**43.3% condition, grade D, 0 years remaining, 22.9 years effective age** — the
honest answer for a roof that has already outlived its service life.

## 2 · Estimating risk multipliers

Seven rules, each with a written basis: steep (+12%), very steep (+6%), aged
(+8%), second layer (+10%), height (+5%), winter (+6%), specialty material (+8%).
Composition is **additive and capped at +45%**, and `capped: true` is reported.

Line items: tear-off, underlayment, shingle field, flashing, ridge cap, drip edge,
ventilation. The demo estimate (14.8 squares, 9/12, two layers, two storeys, aged)
carries **+35%** across the board and totals **$7,145**.

## 3 · Storm playbook

Inputs: cell, event/severity, roof count, material mix, crews, certified crews.
Four phases (0–2 h, 2–24 h, 24–72 h, 3–14 d), each task carrying the skill it
requires and its minutes. Severe events add tarping.

Capacity is computed, not assumed: **44 h of demand against 32 h of crew-day
capacity**, and the output names the bottleneck instead of implying the plan fits.

## 4 · Crew matching by verified skill

`TASK_SKILLS` maps task types to modules (hail scan → T1-02 + T3-02, access →
T3-01, estimating → T2-02, attestation → T4-01). Matching returns:

- **eligible** — holds every required module and is verified
- **partial** — with the exact missing module, which is the unlock path
- `assign` — greedy, verified-only, balanced by load; unassignable tasks carry
  the shortest fix (e.g. `T4-01`).

## 5 · Dispute pack

`buildDisputePack({ claim, roof, hail, durability, estimate, evidence })` produces
numbered rebuttals and a markdown sheet:

- **D1** threshold: stone size vs material band, with the measurement
- **D2** condition: grade and remaining life vs an "end of life" denial
- **D3** quantities: line-item total vs paid, with the risk factors named
- **D4** evidence: the peer-reviewed basis, quoted

Sections: Summary · Rebuttals · Evidence · Quantities · Requested resolution.
It is explicitly **not a legal filing**, and a pack without evidence says so
rather than inventing a citation.

## Honest limits

- Durability is a model, not an inspection; confidence drops to `low` without
  exposure or maintenance history.
- Estimating rates are placeholders until a real price book is loaded; the
  multipliers are the durable part.
- Playbook demand is a planning estimate; safety, access and consent still gate
  dispatch.
- Crew matching trusts declared module completion; revocation is only as good as
  the registry sync.
- Dispute packs are negotiation aids; a carrier is not bound by them.

## Verified

`tests/intel-suite.test.mjs` — 19 tests covering decay curves, climate
acceleration, the risk cap, basis on every multiplier, phase composition,
capacity shortfall, partial-crew matching, load balancing, shortest-fix
assignment, and the four dispute rebuttals.

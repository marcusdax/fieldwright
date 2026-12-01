/**
 * lib/dispute.mjs — turn a packet into a supplement rebuttal sheet.
 *
 * A dispute is an argument with quantities, thresholds and citations, not
 * adjectives. Each rebuttal names its basis (a rule id) and its cites (DOIs with
 * the quoted claim), and the output is both structured and markdown so it can be
 * pasted into an email or attached to a claim file.
 */

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

/**
 * @param {{claim:{carrier?:string, claimNumber?:string, denialReason?:string, paidAmount?:number, requestedAmount?:number},
 *          roof?:object, hail?:object, durability?:object, estimate?:object,
 *          evidence?:Array<{title:string,doi?:string,venue?:string,year?:number,claims?:Array<{value:string,quote:string}>}>}} input
 */
export function buildDisputePack(input = {}) {
  const claim = input.claim || {};
  const roof = input.roof || {};
  const hail = input.hail || {};
  const durability = input.durability || {};
  const estimate = input.estimate || {};
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const reason = String(claim.denialReason || "").toLowerCase();

  const rebuttals = [];

  if ((hail.band === "likely" || hail.band === "severe") && /no damage|wear|maintenance|not storm/.test(reason)) {
    rebuttals.push({
      id: "D1",
      title: "Documented hail size exceeds the material threshold",
      text: `Stones measured ${hail.hailInches} in against a ${hail.materialLabel} threshold that places ${hail.band} damage at this size. The assessment records the measurement and the capture chain.`,
      basis: "hail band rule",
      cites: [
        { label: `${hail.materialLabel} impact threshold`, ref: `${hail.band} at ${hail.hailInches} in` },
      ],
    });
  }

  if (durability.conditionPct !== undefined && /wear|age|end of life|deteriorat/.test(reason)) {
    const grade = durability.grade || "?";
    rebuttals.push({
      id: "D2",
      title: "Condition does not support an end-of-life denial",
      text: `Modelled condition is ${durability.conditionPct}% (grade ${grade}) with ${durability.remainingYears} years of nominal life remaining. Wear and tear explains aging, not the measured impact damage.`,
      basis: "durability curve",
      cites: [{ label: "Remaining life", ref: `${durability.remainingYears} y at ${durability.effectiveAgeYears} y effective age` }],
    });
  }

  if (estimate.total && Number(claim.paidAmount) > 0 && estimate.total > Number(claim.paidAmount)) {
    const delta = estimate.total - Number(claim.paidAmount);
    rebuttals.push({
      id: "D3",
      title: "Payment is below the line-item total",
      text: `Line items total ${money(estimate.total)} against ${money(claim.paidAmount)} paid — a delta of ${money(delta)}. Risk factors applied: ${(estimate.factors || []).map((f) => `${f.id} (+${(f.add * 100).toFixed(0)}%)`).join(", ") || "none"}.`,
      basis: "line-item estimate",
      cites: (estimate.factors || []).map((f) => ({ label: f.id, ref: f.basis })),
    });
  }

  if (evidence.length) {
    const first = evidence.find((c) => c.claims?.length);
    if (first) {
      rebuttals.push({
        id: "D4",
        title: "Peer-reviewed basis for the inspection protocol",
        text: `The inspection follows the published forensic method, not an opinion: ${first.claims[0].quote.slice(0, 180)}`,
        basis: "evidence card",
        cites: [{ label: first.title, ref: first.doi || "no DOI", quote: first.claims[0].quote }],
      });
    }
  }

  const sections = [
    {
      heading: "Summary",
      lines: [
        `Carrier: ${claim.carrier || "unknown"} · Claim ${claim.claimNumber || "unknown"}`,
        `Property: ${roof.address || "address on file"}`,
        `Requested: ${money(claim.requestedAmount || estimate.total)} · Paid: ${money(claim.paidAmount || 0)}`,
        `Denial basis cited: ${claim.denialReason || "not stated"}`,
      ],
    },
    { heading: "Rebuttals", lines: rebuttals.map((r) => `${r.id}. ${r.title} — ${r.text}`) },
    {
      heading: "Evidence",
      lines: evidence.length
        ? evidence.map(
            (c) =>
              `${c.title}${c.venue ? ` · ${c.venue}` : ""}${c.year ? ` · ${c.year}` : ""}${c.doi ? ` · ${c.doi}` : ""}`
          )
        : ["No evidence cards attached to this packet."],
    },
    {
      heading: "Quantities",
      lines: estimate.lines
        ? [
            ...estimate.lines.map((l) => `${l.label}: ${l.quantity} ${l.unit} × $${l.rate} = ${money(l.total)} (risk ×${l.riskMultiplier})`),
            `Total: ${money(estimate.total)} (risk +${(estimate.riskPct || 0).toFixed(1)}%${estimate.capped ? ", capped" : ""})`,
          ]
        : ["No estimate attached."],
    },
    {
      heading: "Requested resolution",
      lines: [
        `Reinspect with the sealed capture set and the threshold evidence above.`,
        `Adjust the line items to ${money(estimate.total || claim.requestedAmount || 0)} or issue the supplement delta.`,
      ],
    },
  ];

  const markdown = [
    `# Supplement rebuttal — ${claim.claimNumber || "claim"}`,
    "",
    ...sections.flatMap((s) => [`## ${s.heading}`, "", ...s.lines.map((l) => `- ${l}`), ""]),
    `_Generated from the sealed packet. Thresholds and quantities are reproducible; the adjuster still decides._`,
  ].join("\n");

  return {
    title: `Supplement rebuttal — ${claim.claimNumber || "claim"}`,
    generatedAt: new Date().toISOString(),
    claim: { carrier: claim.carrier || null, claimNumber: claim.claimNumber || null },
    rebuttals,
    sections,
    markdown,
    notALegalFiling: true,
    note: "A negotiation aid built from the packet. It is not legal advice and does not bind the carrier.",
  };
}

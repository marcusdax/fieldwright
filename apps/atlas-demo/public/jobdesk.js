const $ = (id) => document.getElementById(id);

/* ── Job desk: lifecycle, dispute, playbook ─────────────────────────────── */
let lastLife = null;
let lastEstimate = null;

function lifeInputs() {
  return {
    material: $("life-material").value,
    ageYears: Number($("life-age").value),
    pitch: Number($("life-pitch").value),
    layers: Number($("life-layers").value),
    stories: Number($("life-stories").value),
    freezeThawDays: Number($("life-freeze").value),
    hailEvents: Number($("life-hail").value),
  };
}

async function runLife() {
  const i = lifeInputs();
  $("life-out").innerHTML = `<div class="note">Modelling…</div>`;
  try {
    const [durRes, estRes] = await Promise.all([
      fetch("/api/v1/roof/durability", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ material: i.material, ageYears: i.ageYears, freezeThawDays: i.freezeThawDays, hailEvents: i.hailEvents }),
      }),
      fetch("/api/v1/estimate/line-items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          squares: window.__lastSquares || 14.8,
          roof: { pitch: i.pitch, conditionPct: lastLife?.conditionPct ?? 60, layers: i.layers, stories: i.stories, material: i.material },
        }),
      }),
    ]);
    const dur = await durRes.json();
    const est = await estRes.json();
    if (!durRes.ok) throw new Error(dur.detail || dur.error);
    if (!estRes.ok) throw new Error(est.detail || est.error);
    lastLife = dur;
    lastEstimate = est;

    const gradeClass = dur.grade === "A" ? "none" : dur.grade === "B" ? "none" : dur.grade === "C" ? "possible" : "likely";
    const lines = est.lines
      .slice(0, 6)
      .map((l) => `<tr><td>${l.label}</td><td class="num">${l.quantity} ${l.unit}</td><td class="num">$${l.total.toLocaleString()}</td></tr>`)
      .join("");
    $("life-out").innerHTML = `
      <div style="margin-top:12px"><span class="chip ${gradeClass}">grade ${dur.grade} · ${dur.conditionPct}%</span>
        <span class="note" style="display:inline;margin-left:8px">${dur.materialLabel} · ${dur.remainingYears} y remaining · effective ${dur.effectiveAgeYears} y</span></div>
      <div class="note">${dur.factors.map((f) => f.effect).join(" · ") || "No climate exposure recorded."}</div>
      <table class="bands"><thead><tr><th>Line</th><th class="num">Qty</th><th class="num">Total</th></tr></thead><tbody>${lines}</tbody>
        <tfoot><tr><td colspan="2">Risk +${est.riskPct}%${est.capped ? " (capped)" : ""} · ${est.factors.length} factors</td><td class="num">$${est.total.toLocaleString()}</td></tr></tfoot></table>
      <div class="note">${dur.note}</div>`;
  } catch (err) {
    $("life-out").innerHTML = `<div class="warn">Model failed: ${String(err.message || err)}</div>`;
  }
}

async function runDispute() {
  if (!lastLife || !lastEstimate) await runLife();
  if (!lastLife || !lastEstimate) return;
  const hailBody = {
    material: $("life-material").value,
    hailInches: Number($("hail-size").value),
    ageYears: Number($("life-age").value),
  };
  $("disp-out").innerHTML = `<div class="note">Assembling…</div>`;
  try {
    const hailRes = await fetch("/api/v1/hail/assess", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hailBody),
    });
    const hail = await hailRes.json();
    const evidence = (window.__briefCards || []).map((c) => ({
      title: c.title,
      doi: c.doi,
      year: c.year,
      venue: c.venue,
      claims: c.claims,
    }));
    const res = await fetch("/api/v1/dispute/pack", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        claim: {
          carrier: $("claim-carrier").value,
          claimNumber: $("claim-number").value,
          paidAmount: Number($("claim-paid").value),
          denialReason: $("claim-reason").value,
          requestedAmount: lastEstimate.total,
        },
        roof: { address: "Elmwood duplex (demo)" },
        hail,
        durability: lastLife,
        estimate: lastEstimate,
        evidence,
      }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    $("disp-out").innerHTML = `
      <div class="note" style="margin-top:10px">${d.rebuttals.length} rebuttals · ${d.sections.find((s) => s.heading === "Evidence").lines.length} evidence entries</div>
      <pre style="max-height:280px;overflow:auto;background:#fbf9f2;border:1px solid var(--rule-soft);border-radius:8px;padding:10px;font-size:10.5px;line-height:1.5;white-space:pre-wrap">${d.markdown.replace(/[<>&]/g, (m) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[m]))}</pre>`;
  } catch (err) {
    $("disp-out").innerHTML = `<div class="warn">Pack failed: ${String(err.message || err)}</div>`;
  }
}

async function runPlaybook() {
  $("pb-out").innerHTML = `<div class="note">Planning…</div>`;
  try {
    const roofs = Number($("pb-roofs").value);
    const res = await fetch("/api/v1/storm/playbook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cell: $("pb-cell").value,
        event: "Severe Thunderstorm",
        severity: "Severe",
        roofCount: roofs,
        materialMix: { asphalt_shingle: Math.round(roofs * 0.8), metal: Math.round(roofs * 0.2) },
        crewsAvailable: Number($("pb-crews").value),
        certifiedCrews: Number($("pb-cert").value),
      }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    const phases = d.phases
      .map(
        (p) => `<div class="brief"><b>${p.label} · ${p.tasks.length} tasks · ${p.minutes} min</b>
        <div class="meta">${p.tasks.map((t) => `${t.title}${t.requires.length ? ` (${t.requires.join(", ")})` : ""}`).join(" · ")}</div></div>`
      )
      .join("");
    $("pb-out").innerHTML = `<div class="note" style="margin-top:10px">${d.demandHours} h demand · ${d.capacityHours} h capacity</div>${phases}
      <div class="note"><b>${d.bottleneck ? "Bottleneck: " + d.bottleneck : "Fits capacity"}</b> — ${d.capacityNote}</div>`;
  } catch (err) {
    $("pb-out").innerHTML = `<div class="warn">Playbook failed: ${String(err.message || err)}</div>`;
  }
}

$("life-run").onclick = runLife;
$("disp-run").onclick = runDispute;
$("pb-run").onclick = runPlaybook;

// Demo: fill the job desk on load.
setTimeout(() => { if (window.__lastSquares) runLife(); }, 400);
setTimeout(() => { if (lastLife && lastEstimate) runDispute(); }, 900);
setTimeout(() => { runPlaybook(); }, 1200);

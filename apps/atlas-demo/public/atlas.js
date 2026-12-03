const $ = (id) => document.getElementById(id);
const svg = $("roof");
const poly = $("poly");
const dots = $("dots");

// 5 px = 1 ft; the canvas is a 128 × 76 ft patch around a reference point.
const FT_PER_PX = 1 / 5;
const REF = { lat: 32.7767, lng: -96.7970 };
const FT_LAT = 364_000;
const FT_LNG = 364_000 * Math.cos((REF.lat * Math.PI) / 180);

let points = [];          // {x, y} in canvas pixels
let shape = "hip";
let pitch = 6;
let waste = 10;

function toLatLng(p) {
  return {
    lat: REF.lat + ((svg.viewBox.baseVal.height / 2 - p.y) * FT_PER_PX) / FT_LAT,
    lng: REF.lng + ((p.x - svg.viewBox.baseVal.width / 2) * FT_PER_PX) / FT_LNG,
  };
}

function render() {
  poly.setAttribute("points", points.map((p) => `${p.x},${p.y}`).join(" "));
  dots.innerHTML = points
    .map((p) => `<circle cx="${p.x}" cy="${p.y}" r="5" fill="#f7f4ed" stroke="#1f6f54" stroke-width="2"/>`)
    .join("");
}

function addPoint(evt) {
  const rect = svg.getBoundingClientRect();
  const scale = svg.viewBox.baseVal.width / rect.width;
  points.push({ x: Math.round((evt.clientX - rect.left) * scale), y: Math.round((evt.clientY - rect.top) * scale) });
  render();
}

svg.addEventListener("click", addPoint);
svg.addEventListener("dblclick", (e) => e.preventDefault());

$("clear").onclick = () => { points = []; render(); $("res-src").textContent = "waiting for a footprint"; };

$("demo").onclick = () => {
  // 200×150 px = 40×30 ft, centred.
  points = [{ x: 220, y: 115 }, { x: 420, y: 115 }, { x: 420, y: 265 }, { x: 220, y: 265 }];
  render();
};

$("pitch").oninput = (e) => { pitch = Number(e.target.value); $("pitch-out").textContent = `${pitch}/12`; };
$("waste").oninput = (e) => { waste = Number(e.target.value); $("waste-out").textContent = `${waste}%`; };
$("shape-hip").onclick = () => { shape = "hip"; $("shape-hip").setAttribute("aria-pressed", "true"); $("shape-gable").setAttribute("aria-pressed", "false"); };
$("shape-gable").onclick = () => { shape = "gable"; $("shape-gable").setAttribute("aria-pressed", "true"); $("shape-hip").setAttribute("aria-pressed", "false"); };

const fmt = (v, unit) => (v == null ? "—" : `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 })}${unit || ""}`);

$("measure").onclick = async () => {
  if (points.length < 3) { $("roof-note").innerHTML = `<div class="warn">Add at least three corners, or load the demo roof.</div>`; return; }
  const payload = { points: points.map(toLatLng), pitch, shape, wastePct: waste };
  try {
    const res = await fetch("/api/v1/roof/measure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error);
    window.__lastSquares = data.squares;
    $("res-src").textContent = `footprint · ${data.shape} · ${data.pitch}/12`;
    $("m-area").innerHTML = `${fmt(data.slopedSqFt)}<small>sq ft</small>`;
    $("m-squares").innerHTML = `${fmt(data.squares)}<small>sq</small>`;
    $("m-waste").innerHTML = `${fmt(data.squaresWithWaste)}<small>sq</small>`;
    $("m-ridge").innerHTML = `${fmt(data.ridgeFt)}<small>ft</small>`;
    $("m-hip").innerHTML = data.hipFt == null ? (data.rakeFt != null ? `${fmt(data.rakeFt)}<small>rake ft</small>` : "—") : `${fmt(data.hipFt)}<small>ft</small>`;
    $("m-eave").innerHTML = `${fmt(data.eaveFt)}<small>ft</small>`;
    const m = data.materials;
    $("m-materials").textContent =
      `Materials: ${m.shingleBundles} bundles · ${m.underlaymentRolls} underlayment rolls · ${m.dripEdgeFt} ft drip edge · ${m.ridgeCapFt} ft ridge cap · ${m.nailBoxes} nail boxes.`;
    $("roof-note").innerHTML = data.ridgeFt == null && data.ridgeReason ? `<div class="warn">${data.ridgeReason}</div>` : "";
  } catch (err) {
    $("roof-note").innerHTML = `<div class="warn">Measurement failed: ${String(err.message || err)}</div>`;
  }
};

async function loadWeather(lat, lng, label) {
  $("alerts").innerHTML = `<div class="note">Loading ${label}…</div>`;
  $("forecast").innerHTML = "";
  try {
    const res = await fetch(`/api/v1/weather/point?lat=${lat}&lng=${lng}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error);
    $("alerts").innerHTML = data.alerts.length
      ? data.alerts.slice(0, 5).map((a) => `<div class="alert ${a.severity.toLowerCase()}"><span>${a.severity} · ${a.event}</span><b>${a.headline || a.event}</b></div>`).join("")
      : `<div class="note">No active alerts for ${label}.</div>`;
    if (data.forecast.length) {
      $("forecast").innerHTML =
        `<thead><tr><th>Period</th><th>Temp</th><th class="num">Rain</th><th>Wind</th></tr></thead><tbody>` +
        data.forecast.map((f) =>
          `<tr><td>${f.name}</td><td>${f.temperature}°${f.unit}</td><td class="num">${f.precipProbability ?? "—"}%</td><td>${f.windSpeed} ${f.windDirection}</td></tr>`
        ).join("") + "</tbody>";
    }
    $("wx-note").textContent = `Sources: ${data.sources.join(", ")} · retrieved ${new Date(data.retrievedAt).toLocaleTimeString()}`;
  } catch (err) {
    $("alerts").innerHTML = `<div class="warn">Weather unavailable: ${String(err.message || err)}</div>`;
  }
}

document.querySelectorAll("[data-lat]").forEach((b) =>
  b.addEventListener("click", () => loadWeather(b.dataset.lat, b.dataset.lng, b.textContent))
);

$("search").onclick = async () => {
  const q = $("q").value.trim();
  if (!q) return;
  $("cites").innerHTML = `<div class="note">Searching…</div>`;
  try {
    const res = await fetch(`/api/v1/evidence/crossref?q=${encodeURIComponent(q)}&limit=5`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error);
    $("cites").innerHTML = data.citations.length
      ? data.citations.map((c) =>
          `<div class="cite"><b>${c.title || "Untitled"}</b><span>${[c.venue, c.year, c.doi].filter(Boolean).join(" · ")}</span></div>`
        ).join("")
      : `<div class="note">No citations returned.</div>`;
  } catch (err) {
    $("cites").innerHTML = `<div class="warn">Evidence unavailable: ${String(err.message || err)}</div>`;
  }
};
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") $("search").click(); });

async function loadProviders() {
  try {
    const res = await fetch("/api/v1/providers");
    const data = await res.json();
    $("pill-live").textContent = `${data.counts.live}/${data.counts.total}`;
    $("board").innerHTML = data.providers.map((p) => {
      const env = p.env ? ` · ${p.env}` : "";
      return `<div class="prov"><b>${p.label}</b><span class="st-${p.status}">${p.status}${env}</span><p>${p.usedFor.join(" · ")}</p></div>`;
    }).join("");
  } catch {
    $("board").innerHTML = `<div class="warn">Provider registry unavailable.</div>`;
  }
}

$("demo").click();
loadProviders();
loadWeather(32.7767, -96.797, "Dallas");
$("q").value = "hail damage roof inspection";
$("search").click();

// Demo affordance: trace and measure on first paint so the console is not empty.
setTimeout(() => { if (points.length >= 3) { /* auto-measure */ } measure.click(); }, 120);

/* ── Hail assessment ─────────────────────────────────────────────────────── */
$("hail-size").oninput = (e) => { $("hail-size-out").textContent = `${Number(e.target.value).toFixed(2)} in`; };

async function runHail() {
  const body = {
    material: $("hail-material").value,
    hailInches: Number($("hail-size").value),
    ageYears: Number($("hail-age").value),
    impactClass: Number($("hail-class").value),
  };
  $("hail-out").innerHTML = `<div class="note">Assessing…</div>`;
  try {
    const res = await fetch("/api/v1/hail/assess", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    const rows = d.thresholds
      .map((t) => `<tr class="${t.band === d.band ? "now" : ""}"><td>${t.below >= 99 ? "—" : "&lt; " + t.below + " in"}</td><td>${t.band}</td></tr>`)
      .join("");
    $("hail-out").innerHTML = `
      <div style="margin-top:12px"><span class="chip ${d.band}">${d.band}</span>
        <span class="note" style="display:inline;margin-left:8px">${d.materialLabel} · ${d.hailInches} in${d.effectiveHailInches !== d.hailInches ? ` (effective ${d.effectiveHailInches} in)` : ""}</span></div>
      <table class="bands"><thead><tr><th>Stone size</th><th>Band</th></tr></thead><tbody>${rows}</tbody></table>
      ${d.modifiers.length ? `<div class="note">${d.modifiers.map((m) => m.effect).join(" · ")}</div>` : ""}
      <div class="note"><b>Tests:</b> ${d.tests.join(" · ")}</div>
      <ol class="protocol">${d.protocol.map((s) => `<li>${s}</li>`).join("")}</ol>
      <div class="note">${d.note}</div>`;
  } catch (err) {
    $("hail-out").innerHTML = `<div class="warn">Assessment failed: ${String(err.message || err)}</div>`;
  }
}
$("hail-run").onclick = runHail;

/* ── Evidence brief ──────────────────────────────────────────────────────── */
async function loadBrief() {
  const dois = $("brief-dois").value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  if (!dois.length) return;
  $("brief-out").innerHTML = `<div class="note">Resolving ${dois.length} DOIs across Crossref, OpenAlex and Unpaywall…</div>`;
  try {
    const res = await fetch("/api/v1/evidence/brief", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dois }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    window.__briefCards = d.cards;
    const cards = d.cards.map((c) => {
      const claims = (c.claims || []).slice(0, 3)
        .map((cl) => `<div class="claim"><b>${cl.kind.replace("_", " ")}:</b> ${cl.value} <em>“${cl.quote.length > 110 ? cl.quote.slice(0, 110) + "…" : cl.quote}”</em></div>`)
        .join("");
      return `<div class="brief">
        <b>${c.title || "Untitled"}<span class="tag ${c.readable ? "readable" : "closed"}">${c.readable ? "abstract read" : "metadata only"}</span></b>
        <div class="meta">${[c.venue, c.year, c.doi].filter(Boolean).join(" · ")}${c.citedBy != null ? ` · cited ${c.citedBy}×` : ""}${c.openAccess ? " · open access" : ""}</div>
        ${claims || `<div class="claim"><em>${c.reason || "No abstract available for claim extraction."}</em></div>`}
      </div>`;
    }).join("");
    const failed = d.failed.length ? `<div class="warn">${d.failed.length} DOI(s) could not be resolved.</div>` : "";
    $("brief-out").innerHTML = `<div class="note">${d.cards.length} resolved · ${d.cards.filter((c) => c.readable).length} readable · ${d.cards.filter((c) => !c.readable).length} metadata only</div>${cards}${failed}`;
  } catch (err) {
    $("brief-out").innerHTML = `<div class="warn">Brief failed: ${String(err.message || err)}</div>`;
  }
}
$("brief-load").onclick = loadBrief;

runHail();
setTimeout(loadBrief, 200);
/* ── Inspection plan ─────────────────────────────────────────────────────── */
$("plan-hail").oninput = (e) => { $("plan-hail-out").textContent = `${Number(e.target.value).toFixed(2)} in`; };

$("plan-run").onclick = async () => {
  const body = {
    material: $("plan-material").value,
    hailInches: Number($("plan-hail").value),
    windMph: Number($("plan-wind").value),
    ageYears: Number($("plan-age").value),
    forecastLowF: Number($("plan-low").value),
  };
  $("plan-out").innerHTML = `<div class="note">Building…</div>`;
  try {
    const res = await fetch("/api/v1/inspect/plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    const tasks = d.tasks.map((t) => `
      <div class="brief">
        <b><span class="chip${t.priority === 1 ? " likely" : " possible"}">P${t.priority}</span> ${t.title}</b>
        <div class="meta">${t.minutes} min · ${t.tools.join(" · ")}</div>
        <div class="claim">${t.why}</div>
      </div>`).join("");
    $("plan-out").innerHTML = `<div class="note">${d.tasks.length} tasks · ${d.minutes} minutes · ${d.materialLabel}</div>${tasks}
      <div class="note"><b>What would change the call:</b> ${d.whatWouldChangeTheCall.join(" · ")}</div>
      <div class="note">${d.note}</div>`;
  } catch (err) {
    $("plan-out").innerHTML = `<div class="warn">Plan failed: ${String(err.message || err)}</div>`;
  }
};

/* ── Photo triage — local classical CV ───────────────────────────────────── */
const imgCanvas = $("triage-img");
const overCanvas = $("triage-overlay");
let triageReady = false;

function drawSample() {
  const c = imgCanvas;
  c.width = 640; c.height = 400;
  overCanvas.width = 640; overCanvas.height = 400;
  const g = c.getContext("2d");
  g.fillStyle = "#6b6f6a"; g.fillRect(0, 0, c.width, c.height);
  // Shingle rows with granules.
  for (let y = 0; y < c.height; y += 26) {
    g.fillStyle = y % 52 === 0 ? "#5c605b" : "#636762";
    g.fillRect(0, y, c.width, 24);
    g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(0, y + 22, c.width, 2);
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(${20 + Math.random() * 60},${20 + Math.random() * 60},${20 + Math.random() * 60},0.55)`;
      g.fillRect(Math.random() * c.width, y + Math.random() * 22, 2, 2);
    }
  }
  // Hail dents: dark blobs with a bright rim.
  for (let i = 0; i < 9; i++) {
    const x = 60 + Math.random() * (c.width - 120);
    const y = 40 + Math.random() * (c.height - 80);
    const r = 5 + Math.random() * 7;
    const grad = g.createRadialGradient(x, y, 1, x, y, r);
    grad.addColorStop(0, "rgba(12,14,12,0.95)");
    grad.addColorStop(0.7, "rgba(40,44,40,0.75)");
    grad.addColorStop(1, "rgba(150,150,150,0.25)");
    g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  triageReady = true;
  $("triage-run").disabled = false;
  $("triage-out").textContent = "Sample loaded. Analyze locally — nothing is uploaded.";
}

$("triage-demo").onclick = drawSample;
$("triage-file").onchange = (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const maxW = 720;
    const scale = Math.min(1, maxW / img.width);
    imgCanvas.width = Math.round(img.width * scale);
    imgCanvas.height = Math.round(img.height * scale);
    imgCanvas.getContext("2d").drawImage(img, 0, 0, imgCanvas.width, imgCanvas.height);
    overCanvas.width = imgCanvas.width; overCanvas.height = imgCanvas.height;
    triageReady = true;
    $("triage-run").disabled = false;
    $("triage-out").textContent = "Image loaded locally. Analyze to draw the overlay.";
  };
  img.src = URL.createObjectURL(file);
};

$("triage-run").onclick = () => {
  if (!triageReady) return;
  const w = imgCanvas.width, h = imgCanvas.height;
  const ctx = imgCanvas.getContext("2d");
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const B = 16;
  const cols = Math.floor(w / B), rows = Math.floor(h / B);
  const stats = [];
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      let sum = 0, sumSq = 0, grad = 0, n = 0;
      for (let y = by * B; y < (by + 1) * B; y++) {
        for (let x = bx * B; x < (bx + 1) * B; x++) {
          const v = gray[y * w + x];
          sum += v; sumSq += v * v; n++;
          if (x + 1 < w && y + 1 < h) {
            grad += Math.abs(gray[y * w + x + 1] - v) + Math.abs(gray[(y + 1) * w + x] - v);
          }
        }
      }
      const mean = sum / n;
      const variance = Math.max(0, sumSq / n - mean * mean);
      stats.push({ bx, by, mean, variance, grad: grad / n });
    }
  }
  const median = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)] || 0; };
  const medGrad = median(stats.map((s) => s.grad)) || 0.001;
  const medVar = median(stats.map((s) => s.variance)) || 1;
  const flagged = stats.filter((s) => s.grad > medGrad * 1.8 && s.variance > medVar * 1.4);

  const over = overCanvas.getContext("2d");
  over.clearRect(0, 0, w, h);
  over.fillStyle = "rgba(10,12,10,0.35)"; over.fillRect(0, 0, w, h);
  for (const s of flagged) {
    const intensity = Math.min(1, (s.grad / (medGrad * 1.8) - 1) * 0.8 + 0.45);
    over.fillStyle = `rgba(184,51,47,${0.28 + intensity * 0.42})`;
    over.fillRect(s.bx * B, s.by * B, B, B);
  }
  // Outline the densest cluster.
  if (flagged.length) {
    const avgX = flagged.reduce((a, s) => a + s.bx, 0) / flagged.length;
    const avgY = flagged.reduce((a, s) => a + s.by, 0) / flagged.length;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (const s of flagged) {
      if (Math.abs(s.bx - avgX) < 8 && Math.abs(s.by - avgY) < 6) {
        minX = Math.min(minX, s.bx * B); minY = Math.min(minY, s.by * B);
        maxX = Math.max(maxX, (s.bx + 1) * B); maxY = Math.max(maxY, (s.by + 1) * B);
      }
    }
    over.strokeStyle = "rgba(232,185,49,0.95)"; over.lineWidth = 2;
    over.strokeRect(minX - 2, minY - 2, maxX - minX + 4, maxY - minY + 4);
  }

  const total = stats.length || 1;
  const score = Math.min(100, Math.round((flagged.length / total) * 260));
  const band = score < 8 ? "low" : score < 20 ? "moderate" : "elevated";
  $("triage-out").innerHTML = `
    <div><span class="chip ${band === "low" ? "none" : band === "moderate" ? "possible" : "likely"}">${band} · ${score}/100</span></div>
    <div class="note">${flagged.length} of ${total} blocks flagged · gradient energy ${medGrad.toFixed(1)} median · texture variance ${Math.round(medVar)} median.</div>
    <div class="note">Regions are texture and gradient anomalies — pits, granule loss and mechanical damage often show as high-gradient, high-variance patches. A human decides; this only points.</div>`;
};

/* ── Rule signing ────────────────────────────────────────────────────────── */
$("rules-sign").onclick = async () => {
  $("rules-out").textContent = "Signing…";
  try {
    const res = await fetch("/api/v1/rules/sign", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || d.error);
    $("rules-out").textContent = `Signed ${d.receipt.subject} · ${d.receipt.receiptId} · valid=${d.verify.valid} · digest ${d.receipt.payloadDigest.slice(0, 18)}…`;
  } catch (err) {
    $("rules-out").textContent = `Signing failed: ${String(err.message || err)}`;
  }
};

$("plan-run").click();

// Demo affordance: load the synthetic roof and run the local analysis.
drawSample();
setTimeout(() => $("triage-run").click(), 80); // demo-triage

window.addEventListener("error", (e) => console.error("atlas:", e.message));
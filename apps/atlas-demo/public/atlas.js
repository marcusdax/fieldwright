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

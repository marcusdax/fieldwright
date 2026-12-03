/**
 * lib/weather.mjs — live weather, storm alerts and forecast.
 *
 * Sources, all keyless:
 *   - NWS (api.weather.gov): active alerts and the 7-day forecast. NWS asks for a
 *     descriptive User-Agent; we send one.
 *   - Open-Meteo: hourly forecast, used as the fallback when NWS is down.
 *
 * `fetchImpl` is injectable so the normalisers are testable without network.
 */

const UA = "AUCTUM.Atlas/1.0 (roof + storm intelligence; contact: ops@auctum.local)";

export const SEVERITY_ORDER = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"];

export function normaliseAlert(feature) {
  const p = feature?.properties || {};
  return {
    id: p.id || feature?.id || null,
    event: p.event || "Unknown",
    severity: p.severity || "Unknown",
    urgency: p.urgency || "Unknown",
    certainty: p.certainty || "Unknown",
    headline: p.headline || null,
    areaDesc: p.areaDesc || null,
    onset: p.onset || null,
    expires: p.expires || null,
    sender: p.senderName || null,
  };
}

export function normaliseForecast(data) {
  const periods = data?.properties?.periods || [];
  return periods.slice(0, 7).map((p) => ({
    name: p.name,
    startTime: p.startTime,
    temperature: p.temperature,
    unit: p.temperatureUnit,
    windSpeed: p.windSpeed,
    windDirection: p.windDirection,
    shortForecast: p.shortForecast,
    precipProbability: p.probabilityOfPrecipitation?.value ?? null,
  }));
}

export async function weatherPoint({ lat, lng, fetchImpl = fetch }) {
  if (typeof lat !== "number" || typeof lng !== "number") {
    return { ok: false, status: 400, body: { error: "location_required", detail: "lat and lng are required." } };
  }

  const headers = { "user-agent": UA, accept: "application/geo+json" };
  const out = { latitude: lat, longitude: lng, alerts: [], forecast: [], sources: [] };

  try {
    const alertsRes = await fetchImpl(`https://api.weather.gov/alerts/active?point=${lat},${lng}`, {
      headers,
      signal: AbortSignal.timeout(12_000),
    });
    if (alertsRes.ok) {
      const alerts = await alertsRes.json();
      out.alerts = (alerts?.features || []).map(normaliseAlert);
      out.sources.push("nws:alerts");
    }
  } catch {
    /* alerts are best-effort */
  }

  try {
    const pointRes = await fetchImpl(`https://api.weather.gov/points/${lat},${lng}`, {
      headers,
      signal: AbortSignal.timeout(12_000),
    });
    if (pointRes.ok) {
      const point = await pointRes.json();
      const forecastUrl = point?.properties?.forecast;
      if (forecastUrl) {
        const fc = await fetchImpl(forecastUrl, { headers, signal: AbortSignal.timeout(12_000) });
        if (fc.ok) {
          out.forecast = normaliseForecast(await fc.json());
          out.sources.push("nws:forecast");
          out.office = point?.properties?.gridId ?? null;
        }
      }
    }
  } catch {
    /* fall through to Open-Meteo */
  }

  if (out.forecast.length === 0) {
    try {
      const om = await fetchImpl(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
          "&hourly=temperature_2m,precipitation_probability,wind_speed_10m&forecast_days=3&timezone=auto",
        { signal: AbortSignal.timeout(12_000) }
      );
      if (om.ok) {
        const data = await om.json();
        const times = data?.hourly?.time || [];
        out.hourly = times.slice(0, 24).map((t, i) => ({
          time: t,
          temperature: data.hourly.temperature_2m?.[i] ?? null,
          precipProbability: data.hourly.precipitation_probability?.[i] ?? null,
          windSpeed: data.hourly.wind_speed_10m?.[i] ?? null,
        }));
        out.sources.push("open-meteo:hourly");
      }
    } catch {
      /* nothing else to try */
    }
  }

  const worst = out.alerts
    .slice()
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))[0];

  return {
    ok: true,
    status: 200,
    body: {
      ...out,
      worstAlert: worst || null,
      stormRelevant: out.alerts.some((a) => /storm|hail|wind|tornado|thunder/i.test(a.event)),
      retrievedAt: new Date().toISOString(),
    },
  };
}

/** Storm-oriented summary for the Atlas console. */
export function stormSummary(alerts) {
  const byEvent = {};
  for (const a of alerts) byEvent[a.event] = (byEvent[a.event] || 0) + 1;
  return {
    total: alerts.length,
    byEvent,
    severeOrWorse: alerts.filter((a) => a.severity === "Severe" || a.severity === "Extreme").length,
  };
}

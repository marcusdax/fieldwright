import test from "node:test";
import assert from "node:assert/strict";
import { normaliseAlert, normaliseForecast, stormSummary, weatherPoint } from "../services/atlas-gateway/lib/weather.mjs";
import { providerRegistry } from "../services/atlas-gateway/lib/providers.mjs";

const alert = (over = {}) => ({
  properties: {
    id: "urn:test:1",
    event: "Severe Thunderstorm Warning",
    severity: "Severe",
    urgency: "Immediate",
    certainty: "Likely",
    headline: "Severe storms with hail",
    areaDesc: "Dallas County",
    onset: "2026-12-01T18:00:00Z",
    expires: "2026-12-01T21:00:00Z",
    senderName: "NWS Fort Worth",
    ...over,
  },
});

test("alerts normalise into the fields the console paints", () => {
  const a = normaliseAlert(alert());
  assert.equal(a.event, "Severe Thunderstorm Warning");
  assert.equal(a.severity, "Severe");
  assert.equal(a.headline, "Severe storms with hail");
  assert.equal(a.sender, "NWS Fort Worth");
});

test("forecast periods are trimmed to a week", () => {
  const data = {
    properties: {
      periods: Array.from({ length: 10 }, (_, i) => ({
        name: `Day ${i}`,
        startTime: "2026-12-01T12:00:00Z",
        temperature: 70 + i,
        temperatureUnit: "F",
        windSpeed: "10 mph",
        windDirection: "S",
        shortForecast: "Sunny",
        probabilityOfPrecipitation: { value: 5 },
      })),
    },
  };
  const f = normaliseForecast(data);
  assert.equal(f.length, 7);
  assert.equal(f[0].precipProbability, 5);
});

test("weatherPoint marks storm relevance and orders the worst alert first", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("/alerts/active")) {
      return {
        ok: true,
        json: async () => ({
          features: [
            alert({ severity: "Moderate", event: "Wind Advisory" }),
            alert({ severity: "Extreme", event: "Tornado Warning" }),
          ],
        }),
      };
    }
    if (String(url).includes("/points/")) {
      return { ok: true, json: async () => ({ properties: { forecast: "https://api.weather.gov/x", gridId: "FWD" } }) };
    }
    return { ok: true, json: async () => ({ properties: { periods: [{ name: "Today", temperature: 70, temperatureUnit: "F", windSpeed: "5 mph", windDirection: "N", shortForecast: "Sunny" }] } }) };
  };
  const r = await weatherPoint({ lat: 32.7, lng: -96.8, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.body.worstAlert.event, "Tornado Warning");
  assert.equal(r.body.stormRelevant, true);
  assert.deepEqual(r.body.sources, ["nws:alerts", "nws:forecast"]);
  assert.equal(r.body.office, "FWD");
});

test("when NWS is down the Open-Meteo fallback carries the forecast", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("weather.gov")) return { ok: false, status: 503, json: async () => ({}) };
    return {
      ok: true,
      json: async () => ({
        hourly: { time: ["2026-12-01T00:00", "2026-12-01T01:00"], temperature_2m: [60, 59], precipitation_probability: [10, 20], wind_speed_10m: [5, 6] },
      }),
    };
  };
  const r = await weatherPoint({ lat: 30, lng: -97, fetchImpl });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body.sources, ["open-meteo:hourly"]);
  assert.equal(r.body.hourly.length, 2);
});

test("storm summary counts by event and severity", () => {
  const s = stormSummary([normaliseAlert(alert()), normaliseAlert(alert({ event: "Hail", severity: "Minor" }))]);
  assert.equal(s.total, 2);
  assert.equal(s.severeOrWorse, 1);
  assert.deepEqual(s.byEvent, { "Severe Thunderstorm Warning": 1, Hail: 1 });
});

test("the provider registry reports live versus key-gated honestly", () => {
  const empty = providerRegistry({});
  const byId = Object.fromEntries(empty.providers.map((p) => [p.id, p]));
  assert.equal(byId.nws.status, "live");
  assert.equal(byId.google_solar.status, "needs_key");
  assert.equal(byId.google_solar.env, "GOOGLE_MAPS_API_KEY");
  assert.equal(byId.huggingface.env, "HF_TOKEN");
  assert.equal(empty.counts.total, 12);

  const keyed = providerRegistry({ GOOGLE_MAPS_API_KEY: "x", HF_TOKEN: "y" });
  const k = Object.fromEntries(keyed.providers.map((p) => [p.id, p]));
  assert.equal(k.google_solar.status, "configured");
  assert.equal(k.huggingface.status, "configured");
  assert.ok(keyed.counts.live > empty.counts.live);
});

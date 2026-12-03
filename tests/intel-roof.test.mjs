import test from "node:test";
import assert from "node:assert/strict";
import {
  measureRoof,
  normaliseSolar,
  pitchMultiplier,
  polygonAreaSqFt,
  rectangleFeet,
  roofMetrics,
} from "../services/atlas-gateway/lib/roof.mjs";

const LAT = 32.7767;
const FT_LAT = 364_000;
const ftLng = 364_000 * Math.cos((LAT * Math.PI) / 180);

/** A lat/lng rectangle measured in feet, anchored at LAT. */
function rect(widthFt, depthFt) {
  const dlng = widthFt / ftLng;
  const dlat = depthFt / FT_LAT;
  return [
    { lat: LAT, lng: -96.797 },
    { lat: LAT, lng: -96.797 + dlng },
    { lat: LAT + dlat, lng: -96.797 + dlng },
    { lat: LAT + dlat, lng: -96.797 },
  ];
}

test("pitch multiplier matches the rafter tables", () => {
  assert.equal(Number(pitchMultiplier(0).toFixed(4)), 1);
  assert.equal(Number(pitchMultiplier(4).toFixed(4)), 1.0541);
  assert.equal(Number(pitchMultiplier(6).toFixed(4)), 1.118);
  assert.equal(Number(pitchMultiplier(12).toFixed(4)), 1.4142);
});

test("a 100 ft square is 100 squares before waste", () => {
  const points = rect(100, 100);
  assert.ok(Math.abs(polygonAreaSqFt(points) - 10_000) / 10_000 < 0.005);
  const m = roofMetrics({ points, pitch: 0, wastePct: 10 });
  assert.equal(m.planarSqFt, 10_000);
  assert.equal(m.squares, 100);
  assert.equal(m.squaresWithWaste, 110);
  assert.equal(m.perimeterFt, 400);
});

test("a 40x30 hip roof gets ridge, hips and eaves", () => {
  const m = roofMetrics({ points: rect(40, 30), pitch: 6, shape: "hip" });
  assert.ok(Math.abs(m.planarSqFt - 1200) < 5);
  assert.ok(Math.abs(m.squares - 13.42) < 0.05);
  assert.ok(Math.abs(m.ridgeFt - 10) < 0.5);
  assert.ok(Math.abs(m.hipFt - 67.1) < 1);
  assert.ok(Math.abs(m.eaveFt - 140) < 1);
  assert.equal(m.rakeFt, 0);
});

test("a 40x30 gable roof gets ridge and rakes instead of hips", () => {
  const m = roofMetrics({ points: rect(40, 30), pitch: 6, shape: "gable" });
  assert.ok(Math.abs(m.ridgeFt - 40) < 0.5);
  assert.equal(m.hipFt, null);
  assert.ok(Math.abs(m.rakeFt - 33.5) < 1);
  assert.ok(Math.abs(m.eaveFt - 80) < 1);
});

test("a non-rectangular footprint reports area but refuses to invent ridges", () => {
  const points = rect(40, 30);
  points.splice(2, 0, { lat: LAT + 10 / FT_LAT, lng: -96.797 + 15 / ftLng });
  const m = roofMetrics({ points, pitch: 4 });
  assert.equal(rectangleFeet(points), null);
  assert.equal(m.ridgeFt, null);
  assert.equal(m.hipFt, null);
  assert.match(m.ridgeReason, /roof model/);
});

test("materials scale with waste-adjusted squares", () => {
  const m = roofMetrics({ points: rect(100, 100), pitch: 6, wastePct: 10 });
  assert.equal(m.materials.shingleBundles, Math.ceil(m.squaresWithWaste / 3.33));
  assert.equal(m.materials.underlaymentRolls, Math.ceil(m.squaresWithWaste / 4));
  assert.ok(m.materials.dripEdgeFt >= 400);
});

test("invalid footprints are refused", () => {
  assert.throws(() => roofMetrics({ points: [{ lat: 1, lng: 2 }] }), /at least three/);
});

test("without a footprint or key the route fails closed with provider options", async () => {
  const r = await measureRoof({ lat: 32.7, lng: -96.8 });
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "roof_provider_required");
  assert.ok(r.body.options.some((o) => o.id === "google_solar"));
  assert.ok(r.body.options.some((o) => o.id === "footprint"));
});

test("a traced footprint needs no vendor", async () => {
  const r = await measureRoof({ points: rect(30, 20), pitch: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.provider, "footprint");
  assert.ok(r.body.squares > 0);
});

test("Google Solar segments normalise to planes and squares", () => {
  const solar = {
    imageryDate: { year: 2025, month: 4, day: 2 },
    regionCode: "us",
    solarPotential: {
      maxArrayPanelsCount: 24,
      roofSegmentStats: [
        { pitchDegrees: 26.57, azimuthDegrees: 180, stats: { areaMeters2: 50 } },
        { pitchDegrees: 26.57, azimuthDegrees: 0, stats: { areaMeters2: 30 } },
      ],
    },
  };
  const n = normaliseSolar(solar, { pitch: 6 });
  assert.equal(n.planes.length, 2);
  assert.ok(Math.abs(n.planes[0].pitch - 6) < 0.1);
  assert.ok(Math.abs(n.slopedSqFt - 80 * 10.7639) < 1);
  assert.equal(n.squaresWithWaste, Number((n.squares * 1.1).toFixed(2)));
});

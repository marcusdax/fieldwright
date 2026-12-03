/**
 * lib/macro.mjs — GET /api/v1/macro/snapshot
 *
 * Wraps trust-core's /api/v1/macro into a shape a UI can paint: one series per
 * figure, each with its own provenance and a freshness state. If trust-core is
 * down the snapshot fails with 503 — macro figures are never invented.
 */

import { createHash } from "node:crypto";
import { canonicalJson, devToken, freshness, getJson } from "./upstream.mjs";

const sha3 = (text) => createHash("sha3-256").update(text).digest("hex");

/**
 * Pure normaliser: trust-core macro payload → series with freshness.
 * Exported so the contract is tested without a live service.
 */
export function normaliseMacro(d, now = Date.now()) {
  const p = d.provenance || {};
  const series = (id, label, value, unit, provenance, asOf) => {
    const fresh = freshness(asOf, provenance?.retrievedAt, provenance?.staleAfterSeconds, now);
    return {
      id,
      label,
      value: value === null || value === undefined ? null : Number(value),
      unit,
      source: provenance?.source || null,
      sourceUrl: provenance?.sourceUrl || null,
      license: provenance?.license || null,
      method: provenance?.method || null,
      ...fresh,
    };
  };

  return {
    retrievedAt: new Date(now).toISOString(),
    series: [
      series("cpi", "CPI-U, year over year", d.inflation?.latestYoyPct, "%", p.inflation || d.inflation?.provenance, d.inflation?.asOf),
      series("dgs10", "10-year Treasury", d.rates?.tenYearPct, "%", p.tenYear, d.rates?.curveDate),
      series("dgs2", "2-year Treasury", d.rates?.twoYearPct, "%", p.twoYear, d.rates?.curveDate),
      series("breakeven10y", "10-year breakeven", d.rates?.breakeven10yPct, "%", p.breakeven, d.rates?.curveDate),
      series("real10y", "10-year real yield", d.rates?.realYield10yPct, "%", p.breakeven, d.rates?.curveDate),
      series("spread10y2y", "10Y–2Y spread", d.rates?.spread10y2yPct, "pp", p.curve, d.rates?.curveDate),
    ],
    inverted: Boolean(d.rates?.inverted),
  };
}

export async function macroSnapshot({ trustCoreUrl, now = Date.now() }) {
  if (!trustCoreUrl) {
    return { ok: false, status: 503, body: { error: "macro_unconfigured", detail: "Set TRUST_CORE_URL." } };
  }

  const token = await devToken({ baseUrl: trustCoreUrl, scopes: ["calc:read"], name: "macro-snapshot" });
  if (!token) {
    return {
      ok: false,
      status: 503,
      body: { error: "trust_core_auth_unavailable", detail: "No dev token from trust-core." },
    };
  }

  const upstream = await getJson(`${trustCoreUrl}/api/v1/macro`, {
    timeoutMs: 25_000,
    headers: { authorization: `Bearer ${token}` },
  });
  if (!upstream.ok || !upstream.data) {
    return {
      ok: false,
      status: 502,
      body: {
        error: "macro_unavailable",
        detail: upstream.error || `trust-core responded ${upstream.status}`,
        upstreamStatus: upstream.status,
      },
    };
  }

  const body = normaliseMacro(upstream.data, now);
  return {
    ok: true,
    status: 200,
    body: {
      ...body,
      upstreamLatencyMs: upstream.latencyMs,
      provenance: {
        mode: "trust-core",
        endpoint: "/api/v1/macro",
        digest: sha3(canonicalJson(body)),
        generatedAt: new Date(now).toISOString(),
      },
    },
  };
}

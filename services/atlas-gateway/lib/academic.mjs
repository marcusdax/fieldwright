/**
 * lib/academic.mjs — GET /api/masternex/academic/search
 *
 * Citations with provenance, two tiers:
 *   1. MASTERNEX `POST /v1/connectors/academic/search` — Nature (Crossref 10.1038),
 *      OpenAlex, arXiv and PubMed, hash-chained inside its ACP ledger.
 *   2. Crossref directly (`api.crossref.org/works`) when MASTERNEX is not
 *      reachable. Free, no key, DOI-registered metadata.
 *
 * Failing open: an unreachable tier returns an empty citation list plus the
 * reason. It never fabricates a citation and never presents an unlabelled list.
 */

import { createHash } from "node:crypto";
import { canonicalJson, getJson } from "./upstream.mjs";

const sha3 = (text) => createHash("sha3-256").update(text).digest("hex");
const CROSSREF = "https://api.crossref.org/works";
const UA = "auctum-atlas/0.1 (ecosystem evidence connector)";

const clean = (value, max = 300) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

export function normaliseMasternex(data, query) {
  const citations = [];
  for (const [source, result] of Object.entries(data?.results || {})) {
    for (const rec of result?.records || []) {
      if (!rec || rec.status) continue; // offline_fallback markers are not citations
      const title = clean(rec.title);
      if (!title) continue;
      citations.push({
        title,
        doi: clean(rec.doi, 200),
        url: clean(rec.url, 400),
        year: Number.isFinite(Number(rec.year)) ? Number(rec.year) : null,
        venue: clean(rec.venue || rec.journal, 160),
        source: clean(source, 40) || "masternex",
      });
    }
  }
  return { citations, query };
}

export function normaliseCrossref(data, query) {
  const citations = [];
  for (const item of data?.message?.items || []) {
    const title = clean(Array.isArray(item.title) ? item.title[0] : item.title);
    if (!title) continue;
    const rawYear = item.issued?.["date-parts"]?.[0]?.[0];
    const year = Number.isFinite(Number(rawYear)) && Number(rawYear) > 1000 ? Number(rawYear) : null;
    citations.push({
      title,
      doi: clean(item.DOI, 200),
      url: item.DOI ? `https://doi.org/${item.DOI}` : "",
      year,
      venue: clean(Array.isArray(item["container-title"]) ? item["container-title"][0] : item["container-title"], 160),
      authors: (item.author || []).slice(0, 6).map((a) => clean([a.given, a.family].filter(Boolean).join(" "), 80)),
      source: "crossref",
    });
  }
  return { citations, query };
}

export async function academicSearch({ masternexUrl, query, limit = 6, timeoutMs = 20_000 }) {
  const q = clean(query, 200);
  if (!q) {
    return { ok: false, status: 400, body: { error: "query_required", detail: "Provide ?q=…" } };
  }
  const rows = Math.min(Math.max(Number(limit) || 6, 1), 20);
  const degraded = [];

  // Tier 1 — MASTERNEX (adds the ACP ledger provenance)
  if (masternexUrl) {
    const res = await getJson(`${masternexUrl.replace(/\/$/, "")}/v1/connectors/academic/search`, {
      method: "POST",
      timeoutMs,
      body: {
        query: q,
        // Two sources keep the drawer responsive; MASTERNEX queries them sequentially.\n        sources: ["nature", "openalex"],
        rows_per_source: Math.max(1, Math.ceil(rows / 4)),
      },
    });
    if (res.ok && res.data) {
      const { citations } = normaliseMasternex(res.data, q);
      return {
        ok: true,
        status: 200,
        body: {
          query: q,
          citations: citations.slice(0, rows),
          totalRecords: res.data.total_records ?? citations.length,
          provenance: {
            mode: "masternex",
            endpoint: "/v1/connectors/academic/search",
            sources: res.data.sources || [],
            retrievedAt: new Date().toISOString(),
            digest: sha3(canonicalJson(citations.slice(0, rows))),
            complete: true,
          },
        },
      };
    }
    degraded.push(`masternex_${res.status || "unreachable"}`);
  } else {
    degraded.push("masternex_unconfigured");
  }

  // Tier 2 — Crossref directly
  const url = `${CROSSREF}?query.bibliographic=${encodeURIComponent(q)}&rows=${rows}&select=DOI,title,author,issued,container-title,type`;
  const res = await getJson(url, { timeoutMs, headers: { "user-agent": UA } });
  if (res.ok && res.data) {
    const { citations } = normaliseCrossref(res.data, q);
    return {
      ok: true,
      status: 200,
      body: {
        query: q,
        citations: citations.slice(0, rows),
        provenance: {
          mode: "crossref",
          endpoint: "/works",
          retrievedAt: new Date().toISOString(),
          digest: sha3(canonicalJson(citations.slice(0, rows))),
          complete: degraded.length === 0,
          notes: degraded,
        },
      },
    };
  }

  return {
    ok: true,
    status: 200,
    body: {
      query: q,
      citations: [],
      degraded: [...degraded, `crossref_${res.status || "unreachable"}`].join("; "),
      provenance: { mode: "none", retrievedAt: new Date().toISOString(), complete: false },
    },
  };
}

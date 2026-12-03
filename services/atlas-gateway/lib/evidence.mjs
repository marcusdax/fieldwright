/**
 * lib/evidence.mjs — DOI → readable evidence → structured claims.
 *
 * The point is not to cite a paper. It is to turn a paper into something an
 * engine can act on, with the sentence it came from attached:
 *
 *   Crossref  → title, venue, year, authors, DOI
 *   OpenAlex  → abstract (reconstructed from its inverted index), citation count,
 *               open-access location
 *   Unpaywall → whether the full text is legally open (optional)
 *
 * Paywalled book chapters yield a metadata-only card and say so (`readable:false`,
 * `reason:"publisher closed"`). Nothing is inferred from a title.
 */

const OPENALEX = "https://api.openalex.org/works/doi:";
const CROSSREF = "https://api.crossref.org/works/";
const UNPAYWALL = "https://api.unpaywall.org/v2/";

/** OpenAlex stores abstracts as {word: [positions]}; rebuild the sentence order. */
export function reconstructAbstract(inverted) {
  if (!inverted || typeof inverted !== "object") return null;
  const slots = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions || []) slots[pos] = word;
  }
  const text = slots.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  return text || null;
}

const uniq = (values) => Array.from(new Set(values));

/** Pull actionable claims out of an abstract, each with its supporting sentence. */
export function extractClaims(text) {
  if (!text || typeof text !== "string") return [];
  const claims = [];
  // Sentence boundaries are ". " / "? " / "! " or end of text — not the decimal
  // point in "1.25 in", which is exactly the kind of value we are quoting.
  const sentenceFor = (index) => {
    const before = text.slice(0, index);
    const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("? "), before.lastIndexOf("! ")) + 1;
    const after = text.slice(index);
    const end = after.search(/[.?!](?=\s|$)/);
    return text.slice(start, end === -1 ? Math.min(text.length, index + 160) : index + end + 1).trim();
  };
  const push = (kind, value, index) => {
    const quote = sentenceFor(index);
    if (claims.some((c) => c.kind === kind && c.value.toLowerCase() === value.toLowerCase())) return;
    claims.push({ kind, value, quote });
  };

  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in\.?|")\s*(?:of\s*)?(?:hail|hailstones?|diameter)?/gi)) {
    const n = Number(m[1]);
    if (n > 0 && n <= 6) push("hail_size_in", `${n} in`, m.index ?? 0);
  }
  for (const m of text.matchAll(/\b(UL\s*2218(?:\s*Class\s*[1-4])?|ASTM\s*[A-Z]?\d{2,4}(?:-\d{2})?|FM\s*4470|Miami-Dade\s*NOA)\b/gi)) {
    push("standard", m[1].replace(/\s+/g, " "), m.index ?? 0);
  }
  for (const m of text.matchAll(
    /\b(asphalt(?:-composition)?\s+shingles?|TPO|EPDM|PVC|modified\s+bitumen|metal\s+roof(?:ing)?|standing\s+seam|clay\s+tile|concrete\s+tile|wood\s+shake)\b/gi
  )) {
    push("material", m[1].replace(/\s+/g, " ").toLowerCase(), m.index ?? 0);
  }
  for (const m of text.matchAll(/\b(granule\s+loss|fractur\w*|punctur\w*|dent(?:ing|s)?|seams?|bruis\w*|crack\w*|spall\w*|hail\s+impact)\b/gi)) {
    push("finding", m[1].toLowerCase(), m.index ?? 0);
  }

  return claims.slice(0, 24);
}

/** Normalise the two APIs into one card. */
export function buildEvidenceCard({ doi, crossref, openalex, unpaywall }) {
  const cr = crossref?.message || {};
  const oa = openalex || {};
  const abstract = reconstructAbstract(oa.abstract_inverted_index) || cr.abstract || null;
  const year =
    oa.publication_year ||
    cr.issued?.["date-parts"]?.[0]?.[0] ||
    null;
  const oaLocation = oa.best_oa_location || oa.primary_location || null;
  const openAccess = unpaywall?.is_oa ?? Boolean(oa.open_access?.is_oa);
  const oaUrl = unpaywall?.best_oa_location?.url_for_pdf || oaLocation?.pdf_url || oaLocation?.landing_page_url || null;

  return {
    doi: (oa.doi || cr.DOI || doi || "").replace(/^https?:\/\/doi\.org\//, ""),
    title: (cr.title?.[0] || oa.title || "").replace(/\s+/g, " ").trim(),
    year,
    venue: cr["container-title"]?.[0] || oa.primary_location?.source?.display_name || null,
    authors: (cr.author || []).slice(0, 6).map((a) => [a.given, a.family].filter(Boolean).join(" ")),
    abstract,
    claims: extractClaims(abstract || ""),
    citedBy: oa.cited_by_count ?? null,
    openAccess,
    oaUrl,
    readable: Boolean(abstract),
    reason: abstract ? null : "publisher closed and no open abstract indexed — metadata only",
    sources: uniq([crossref ? "crossref" : null, openalex ? "openalex" : null, unpaywall ? "unpaywall" : null].filter(Boolean)),
  };
}

const getJson = async (fetchImpl, url, headers = {}) => {
  const res = await fetchImpl(url, {
    headers: { accept: "application/json", ...headers },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, data: await res.json() };
};

/** Resolve one DOI across the sources. Every source is best-effort. */
export async function resolveEvidence(doi, { fetchImpl = fetch, email = "ops@auctum.local" } = {}) {
  const clean = String(doi || "").replace(/^https?:\/\/doi\.org\//, "").trim();
  if (!/^10\.\d{4,9}\//.test(clean)) {
    return { ok: false, status: 400, body: { error: "invalid_doi", detail: "Expected a DOI such as 10.1038/s41598-025-00997-1." } };
  }

  const [cr, oa] = await Promise.all([
    getJson(fetchImpl, CROSSREF + encodeURIComponent(clean)).catch(() => ({ ok: false })),
    getJson(fetchImpl, OPENALEX + encodeURIComponent(clean)).catch(() => ({ ok: false })),
  ]);
  const up = await getJson(fetchImpl, `${UNPAYWALL}${encodeURIComponent(clean)}?email=${encodeURIComponent(email)}`).catch(() => ({ ok: false }));

  if (!cr.ok && !oa.ok) {
    return { ok: false, status: 502, body: { error: "evidence_unavailable", detail: `No metadata for ${clean}` } };
  }
  return { ok: true, status: 200, body: buildEvidenceCard({ doi: clean, crossref: cr.ok ? cr.data : null, openalex: oa.ok ? oa.data : null, unpaywall: up.ok ? up.data : null }) };
}

/** A brief over several DOIs, at most ten at a time. */
export async function evidenceBrief(dois, { fetchImpl = fetch, email } = {}) {
  const list = (Array.isArray(dois) ? dois : []).slice(0, 10);
  if (list.length === 0) return { ok: false, status: 400, body: { error: "dois_required", detail: "Send { dois: [ … ] }" } };
  const cards = await Promise.all(list.map((d) => resolveEvidence(d, { fetchImpl, email })));
  return {
    ok: true,
    status: 200,
    body: {
      cards: cards.filter((c) => c.ok).map((c) => c.body),
      failed: cards.filter((c) => !c.ok).map((c) => c.body),
      retrievedAt: new Date().toISOString(),
      note: "Cards marked readable:false are metadata only; no claim is extracted from a title.",
    },
  };
}

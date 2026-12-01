# From research to features — the evidence pipeline

The question: *how do we read those reports and create something new?*

The answer is a repeatable chain, not a reading list:

```
DOI ─► readable layer ─► structured claims ─► rule ─► decision artefact ─► outcome
      (Crossref/OpenAlex)   (extractClaims)   (hail.mjs)   (assess + protocol)   (packet)
```

Each arrow is wired today, except the outcome loop, which needs the Decision
Packet kernel from Sprint 4.

---

## The worked example: five forensic papers → a hail assessment protocol

The five DOIs from the earlier Crossref search:

| DOI | Venue | Readable |
| --- | --- | --- |
| `10.1201/b14052-10` | Forensic Engineering, 2017 | metadata only — publisher closed |
| `10.1201/9781003189305-4` | Forensic Engineering, 2021 | **abstract read**, 2 claims |
| `10.1201/b14052-5` | Forensic Engineering, 2013 | metadata only — publisher closed |
| `10.1201/b14052-9` | Forensic Engineering, 2017 | metadata only — publisher closed |
| `10.1201/9781003189305-3` | Forensic Engineering, 2021 | **abstract read**, 1 claim |

Add `10.1061/9780784485798.107` (ASCE, *Simulation of Small Hail Impacts to
Asphalt-Composition Shingles*) and three of six yield abstracts with claims.

**What was extracted, verbatim:** materials (`asphalt shingles`, `metal`
panels), findings (`granule loss`, `fracture`, `dent`), sizes (`0.75 in`,
`1.25 in`) and standards (`UL 2218 Class 4`). Each claim keeps the sentence it
came from. Nothing is inferred from a title; a closed chapter produces a card
that says `readable: false`.

**What that became:** [`lib/hail.mjs`](../services/atlas-gateway/lib/hail.mjs) —
per-material impact thresholds, Class 4 credit, an age modifier for shingles
≥ 15 years, the tests to demand, and a five-step capture protocol. This is the
new feature: *"Hail Damage Assessment & Test Protocol"*, not another citation list.

```
POST /api/v1/hail/assess { material: "asphalt_shingle", hailInches: 1.25, ageYears: 18 }
→ band: severe · tests: UL 2218 Class 4, ASTM D3161/D7158
  protocol: measure stones, photograph scales, document granule loss…
  note: damage likelihood only — not a coverage decision
```

## Resource → new feature, and where each one stands

| Resource | New feature it makes possible | Status |
| --- | --- | --- |
| Crossref + OpenAlex + Unpaywall | **Evidence cards**: DOI → metadata, abstract, citation count, OA status; claims extracted with quotes | **Wired** (`/api/v1/evidence/resolve`, `/api/v1/evidence/brief`) |
| The forensic literature | **Hail assessment protocol** by material, size, age, impact class | **Wired** (`/api/v1/hail/assess`) |
| NWS + Open-Meteo | **Storm triggers**: alerts at a point, severity ordering, forecast for inspection scheduling | **Wired** (`/api/v1/weather/point`) |
| Google Solar | **Per-plane roof geometry** for irregular roofs | Needs `GOOGLE_MAPS_API_KEY` (client + normaliser built and tested) |
| HuggingFace | **Damage triage overlay** on photos; embeddings for semantic memory | Needs `HF_TOKEN` |
| K-Dense | **Method templates / frozen analysis plans** behind a recommendation | Needs `K_DENSE_DIR` |
| MASTERNEX | **Receipts over derived rules**: the rule set itself gets a signed digest | Configured (`MASTERNEX_URL`), receipts already shipped |
| Firecrawl | **Code and permit capture**: building codes, permit portals, listing disclosures → structured facts | Needs a service (`FIRECRAWL_URL`) |
| LiDAR / photogrammetry | **Measured slopes and penetrations** that survive an adjuster's challenge | Deferred — needs a device and an accuracy story |
| Outcome records | **Calibration**: which rules predicted damage that was later confirmed | Needs the packet outcome loop |

## What makes these "new features" rather than integrations

1. **Rules with provenance.** `hail.mjs` is not a table someone guessed; every
   band points at a material class and a literature basis, and the evidence cards
   carry the sentence. A reviewer can disagree with a threshold and trace it.
2. **Composition across sources.** A storm trigger (NWS) + roof geometry (Solar or
   footprint) + material rule (literature) + a sealed capture (MASTERNEX) is one
   decision packet. Each source alone is a datasheet; together they answer
   "should this roof be inspected today, and what should the inspector measure?"
3. **Explicit refusal.** Closed papers yield metadata-only cards; unknown
   materials throw; a footprint without geometry refuses to invent ridge lengths.
   The system's value is that its gaps are visible.

## Honest limits

- **Abstracts, not full text.** The pipeline reads what Crossref and OpenAlex
  expose. A closed chapter's findings are not read; the card says so.
- **Extraction is lexical.** `extractClaims` finds sizes, standards, materials and
  findings in sentences. It does not interpret causation. A Gemini or HF model
  could summarise, but then the summary needs its own provenance and a licence
  review.
- **Rules are guidance.** Thresholds are inspection heuristics; coverage is a
  policy and adjuster decision. The response says `notAClaimDecision: true`.
- **No licence laundering.** Paywalled full text is not fetched, and Nature stays
  an evidence source under publisher terms.

## Next moves that follow from this

1. **Sign the rule set.** Hash the `hail.mjs` rule table and issue a receipt via
   the gateway signer, so a rule version is auditable.
2. **Calibrate from outcomes.** When a packet records an outcome, compare the
   predicted band against the confirmed damage; adjust thresholds only with
   evidence, and keep every revision as a dated deviation.
3. **Semantic search over the cards.** With `HF_TOKEN`, embed the abstracts and
   let an inspector ask "has anyone documented granule loss on aged three-tab at
   0.75 in?" — the cards are the corpus.

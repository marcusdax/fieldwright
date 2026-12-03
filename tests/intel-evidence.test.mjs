import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEvidenceCard,
  evidenceBrief,
  extractClaims,
  reconstructAbstract,
  resolveEvidence,
} from "../services/atlas-gateway/lib/evidence.mjs";
import { assessHail, MATERIALS } from "../services/atlas-gateway/lib/hail.mjs";

const ABSTRACT =
  "Small hail of 0.75 in produced granule loss on aged asphalt shingles, while 1.25-in hailstones fractured the mat. " +
  "Impact-rated products meeting UL 2218 Class 4 resisted 1.5-in impacts. Metal panels dented at 1.25 in.";

test("OpenAlex's inverted abstract is rebuilt in sentence order", () => {
  const text = reconstructAbstract({ Hail: [0], damages: [1], shingles: [2], at: [3], "1-in": [4] });
  assert.equal(text, "Hail damages shingles at 1-in");
});

test("claims are extracted with the sentence that supports them", () => {
  const claims = extractClaims(ABSTRACT);
  const kinds = new Set(claims.map((c) => c.kind));
  assert.ok(kinds.has("hail_size_in"));
  assert.ok(kinds.has("standard"));
  assert.ok(kinds.has("material"));
  assert.ok(kinds.has("finding"));
  const oneTwentyFive = claims.find((c) => c.kind === "hail_size_in" && c.value === "1.25 in");
  assert.ok(oneTwentyFive);
  assert.match(oneTwentyFive.quote, /1\.25\s?-?(in|in\.)/i);
  const class4 = claims.find((c) => c.kind === "standard");
  assert.match(class4.value, /UL 2218/);
});

test("a card marks readable only when an abstract exists", () => {
  const withAbstract = buildEvidenceCard({
    doi: "10.1061/x",
    crossref: { message: { DOI: "10.1061/x", title: ["Simulation of small hail"], "container-title": ["Forensic Engineering"], issued: { "date-parts": [[2017]] } } },
    openalex: { abstract_inverted_index: { Hail: [0], test: [1] }, cited_by_count: 12, open_access: { is_oa: false } },
  });
  assert.equal(withAbstract.readable, true);
  assert.equal(withAbstract.year, 2017);
  assert.equal(withAbstract.citedBy, 12);
  assert.deepEqual(withAbstract.sources, ["crossref", "openalex"]);

  const closed = buildEvidenceCard({
    doi: "10.1201/b14052-10",
    crossref: { message: { DOI: "10.1201/b14052-10", title: ["Hail Damage Assessments to Low-Sloped Roof Systems"], "container-title": ["Forensic Engineering"], issued: { "date-parts": [[2017]] } } },
    openalex: null,
  });
  assert.equal(closed.readable, false);
  assert.match(closed.reason, /metadata only/);
  assert.deepEqual(closed.claims, []);
});

test("resolveEvidence rejects a malformed DOI and degrades to one source", async () => {
  const bad = await resolveEvidence("not-a-doi");
  assert.equal(bad.status, 400);

  const fetchImpl = async (url) => {
    if (String(url).includes("api.crossref.org")) {
      return { ok: true, json: async () => ({ message: { DOI: "10.1/x", title: ["A paper"], issued: { "date-parts": [[2020]] } } }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const r = await resolveEvidence("10.1000/x", { fetchImpl });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body.sources, ["crossref"]);
  assert.equal(r.body.readable, false);
});

test("a brief returns cards and keeps failures separate", async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const r = await evidenceBrief(["10.1000/a", "10.1000/b"], { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.body.cards.length, 0);
  assert.equal(r.body.failed.length, 2);
});

test("asphalt thresholds move with stone size", () => {
  assert.equal(assessHail({ material: "asphalt_shingle", hailInches: 0.5 }).band, "none");
  assert.equal(assessHail({ material: "asphalt_shingle", hailInches: 0.8 }).band, "possible");
  assert.equal(assessHail({ material: "asphalt_shingle", hailInches: 1.2 }).band, "likely");
  assert.equal(assessHail({ material: "asphalt_shingle", hailInches: 2 }).band, "severe");
});

test("an aged shingle roof is treated as more vulnerable", () => {
  const fresh = assessHail({ material: "asphalt_shingle", hailInches: 0.9 });
  const aged = assessHail({ material: "asphalt_shingle", hailInches: 0.9, ageYears: 20 });
  assert.equal(fresh.band, "possible");
  assert.equal(aged.band, "likely");
  assert.ok(aged.modifiers.some((m) => m.kind === "age"));
});

test("Class 4 products earn a resistance credit", () => {
  const plain = assessHail({ material: "asphalt_shingle", hailInches: 0.9 });
  const class4 = assessHail({ material: "asphalt_shingle", hailInches: 0.9, impactClass: 4 });
  assert.equal(plain.effectiveHailInches, 0.9);
  assert.equal(class4.effectiveHailInches, 1.15);
  assert.equal(class4.band, "likely");
});

test("metal separates cosmetic dents from likely damage", () => {
  assert.equal(assessHail({ material: "metal", hailInches: 1.1 }).band, "cosmetic");
  assert.equal(assessHail({ material: "metal", hailInches: 1.3 }).band, "likely");
});

test("assessments carry protocol, tests and a non-claim disclaimer", () => {
  const a = assessHail({ material: "tpo", hailInches: 1.2 });
  assert.ok(a.tests.length >= 1);
  assert.ok(a.protocol.length >= 4);
  assert.equal(a.notAClaimDecision, true);
  assert.match(a.note, /licensed adjuster/);
  assert.equal(Object.keys(MATERIALS).length, 6);
});

test("unknown materials and bad sizes are refused", () => {
  assert.throws(() => assessHail({ material: "slate", hailInches: 1 }), /unknown material/);
  assert.throws(() => assessHail({ material: "metal", hailInches: 12 }), /between 0 and 8/);
});

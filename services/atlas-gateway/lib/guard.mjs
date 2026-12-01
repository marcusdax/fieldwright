/**
 * lib/guard.mjs — POST /api/masternex/guard
 *
 * The runtime twin of the copy linter: promissory language is blocked, and PII
 * is redacted before text leaves the gateway for any model call. It reuses the
 * same lexicon rules as `@auctum/lexicon`, so the pre-flight check and the
 * runtime gate cannot drift.
 *
 * Blocking findings fail closed (allow: false). PII is always redacted, whether
 * or not the copy passes, so a caller can still log the redacted text.
 */

import { lintCopy } from "../../../packages/auctum-lexicon/src/lexicon.js";

const PII_RULES = [
  { type: "ssn", re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { type: "email", re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
  { type: "phone", re: /\b(?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}\b/g },
  { type: "account", re: /\b\d{9,17}\b/g },
];

export function redactPii(text) {
  let redacted = String(text ?? "");
  const redactions = [];
  for (const rule of PII_RULES) {
    const matches = redacted.match(rule.re);
    if (matches && matches.length) {
      redactions.push({ type: rule.type, count: matches.length });
      redacted = redacted.replace(rule.re, (m) => `[redacted:${rule.type}:${m.length}]`);
    }
  }
  return { redacted, redactions };
}

/**
 * @param {string} text
 * @param {{audience?: "household"|"advisor"}} [opts]
 */
export function screenCopy(text, { audience = "household" } = {}) {
  const source = String(text ?? "");
  if (!source.trim()) {
    return { allow: false, findings: [], redactions: [], redactedText: "", reasons: ["empty_input"] };
  }
  const findings = lintCopy(source, { audience });
  const { redacted, redactions } = redactPii(source);
  const blocking = findings.filter((f) => f.severity === "error");
  return {
    allow: blocking.length === 0,
    findings,
    redactions,
    redactedText: redacted,
    reasons: blocking.map((f) => `${f.id}: "${f.match}"`),
    piiPresent: redactions.length > 0,
  };
}

/**
 * lib/share.mjs — signed, expiring share links.
 *
 *   POST /api/share        → { url, expiresAt, id }
 *   GET  /share/:token     → a printable HTML sheet, or 410 when expired
 *
 * A share is a payload stored server-side plus an HMAC-signed token carrying its
 * id and expiry. The signature is checked with a constant-time comparison and
 * the expiry is enforced on every read — a link cannot outlive the record, and
 * editing the token invalidates it.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_PAYLOAD_BYTES = 512 * 1024;
const DEFAULT_TTL_DAYS = 7;

const escapeHtml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function createShareStore(stateDir, { now = () => Date.now() } = {}) {
  mkdirSync(stateDir, { recursive: true });
  const keyFile = join(stateDir, "share-key.bin");
  const storeFile = join(stateDir, "shares.json");

  let key;
  try {
    key = readFileSync(keyFile);
    if (key.length < 32) throw new Error("short key");
  } catch {
    key = randomBytes(32);
    writeFileSync(keyFile, key, { mode: 0o600 });
  }

  const load = () => {
    try {
      return JSON.parse(readFileSync(storeFile, "utf8"));
    } catch {
      return { shares: {} };
    }
  };
  const save = (db) => writeFileSync(storeFile, JSON.stringify(db), { mode: 0o600 });

  const sign = (body) => createHmac("sha256", key).update(body).digest("base64url");

  function create({ subject, payload, ttlDays = DEFAULT_TTL_DAYS, kind = "report" }) {
    if (!subject || typeof subject !== "string" || subject.length > 200) {
      const e = new Error("subject must be a non-empty string of at most 200 characters");
      e.code = "invalid_subject";
      throw e;
    }
    if (!payload || typeof payload !== "object") {
      const e = new Error("payload must be a JSON object");
      e.code = "invalid_payload";
      throw e;
    }
    const json = JSON.stringify(payload);
    if (Buffer.byteLength(json, "utf8") > MAX_PAYLOAD_BYTES) {
      const e = new Error("payload too large");
      e.code = "payload_too_large";
      throw e;
    }

    const id = randomBytes(12).toString("hex");
    const days = Math.min(Math.max(Number(ttlDays) || DEFAULT_TTL_DAYS, 1), 90);
    const exp = now() + days * 24 * 3600 * 1000;
    const body = b64url(JSON.stringify({ id, exp }));
    const token = `${body}.${sign(body)}`;

    const db = load();
    db.shares[id] = { subject, kind, payload, exp, createdAt: new Date(now()).toISOString() };
    save(db);

    return { id, token, url: `/share/${token}`, expiresAt: new Date(exp).toISOString(), ttlDays: days };
  }

  function resolve(token) {
    if (!token || typeof token !== "string" || !token.includes(".")) {
      return { ok: false, status: 404, error: "not_found" };
    }
    const [body, sig] = token.split(".");
    const expected = sign(body);
    const given = Buffer.from(String(sig || ""));
    const want = Buffer.from(expected);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      return { ok: false, status: 401, error: "bad_signature" };
    }
    let claims;
    try {
      claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return { ok: false, status: 400, error: "bad_token" };
    }
    if (!claims?.id || !claims?.exp) return { ok: false, status: 400, error: "bad_token" };
    if (now() > Number(claims.exp)) return { ok: false, status: 410, error: "expired", expiresAt: new Date(Number(claims.exp)).toISOString() };

    const record = load().shares?.[claims.id];
    if (!record) {
      return { ok: false, status: 404, error: "not_found", detail: "This link's record no longer exists." };
    }
    return { ok: true, status: 200, record: { ...record, id: claims.id, expiresAt: new Date(Number(claims.exp)).toISOString() } };
  }

  return { create, resolve, render: renderSharePage };
}

/** A printable one-sheet. No scripts, no external requests except our own CSS. */
export function renderSharePage(record) {
  const p = record.payload || {};
  const rows = Array.isArray(p.rows) ? p.rows : [];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(record.subject)} — shared report</title>
<link rel="stylesheet" href="/design/index.css">
<style>
  body { max-width: 820px; margin: 0 auto; padding: 48px 28px; font-family: var(--ws-font-body); color: var(--ws-ink); }
  .sheet { background: #fff; border: 1px solid var(--ws-rule); border-radius: 12px; padding: 34px 38px; box-shadow: var(--ws-lift-1); }
  h1 { font-family: var(--ws-font-display); font-size: 26px; letter-spacing: -0.02em; margin: 0 0 4px; }
  .meta { font-family: var(--ws-font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ws-muted); }
  table { width: 100%; border-collapse: collapse; margin: 18px 0; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--ws-rule-soft); }
  th { font-family: var(--ws-font-mono); font-size: 9.5px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ws-muted); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .disclosure { margin-top: 22px; font-size: 10.5px; line-height: 1.6; color: var(--ws-muted); }
  .expiry { margin-top: 14px; font-family: var(--ws-font-mono); font-size: 10px; color: var(--ws-crit); }
  @media print { body { padding: 0; } .sheet { box-shadow: none; border: 0; } }
</style>
</head>
<body>
  <div class="sheet">
    <p class="meta">${escapeHtml(record.kind || "report")} · shared ${escapeHtml(record.createdAt)}</p>
    <h1>${escapeHtml(record.subject)}</h1>
    <p class="meta">Expires ${escapeHtml(record.expiresAt)}</p>
    ${p.summary ? `<p style="font-size:13px;color:var(--ws-ink-2)">${escapeHtml(p.summary)}</p>` : ""}
    ${
      rows.length
        ? (() => {
            // A two-column report reads Metric → Value regardless of JSON key
            // order, and the value column is right-aligned by name, not by
            // sniffing whether a string happens to start with a digit.
            const first = rows[0];
            const keys =
              "Metric" in first && "Value" in first
                ? ["Metric", "Value"]
                : Object.keys(first);
            const numeric = (k) => /value|amount|price|rate|score|dscr|equity|yield|cost/i.test(k);
            return `<table><thead><tr>${keys
              .map((k) => `<th${numeric(k) ? ' class="num"' : ""}>${escapeHtml(k)}</th>`)
              .join("")}</tr></thead><tbody>${rows
              .map(
                (r) =>
                  `<tr>${keys
                    .map((k) => `<td${numeric(k) ? ' class="num"' : ""}>${escapeHtml(r[k] ?? "")}</td>`)
                    .join("")}</tr>`
              )
              .join("")}</tbody></table>`;
          })()
        : ""
    }
    <p class="disclosure">${escapeHtml(p.disclosure || "Illustrative material. Not investment, tax or legal advice. A licensed professional must verify every figure before any decision.")}</p>
    <p class="expiry">This link stops working at the date above. Ask the sender for a fresh one.</p>
  </div>
</body>
</html>`;
}

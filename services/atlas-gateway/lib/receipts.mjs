/**
 * lib/receipts.mjs — POST /api/masternex/receipts
 *
 * A receipt binds a payload digest to a subject and signs it twice:
 * Ed25519 (classical) and ML-DSA-87 (NIST FIPS 204, post-quantum). Both are
 * native in Node 24 / OpenSSL 3.5, so this is a genuine hybrid signature —
 * not a PQ badge stuck on a classical one.
 *
 * Failing closed: if the key material cannot be loaded or any signature throws,
 * no receipt is returned. There is no unsigned fallback.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./upstream.mjs";

export const ENGINE = "atlas-gateway/0.1.0";
export const MAX_PAYLOAD_BYTES = 256 * 1024;
const VERSION = "auctum.receipt.v1";

const sha3 = (text) => createHash("sha3-256").update(text).digest("hex");

/** Load the hybrid keypair, creating it once on first use (0600 file). */
export function loadKeys(stateDir) {
  const file = join(stateDir, "receipt-keys.json");
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return {
      createdAt: saved.createdAt,
      ed25519: createPrivateKey(saved.ed25519),
      mlDsa87: createPrivateKey(saved.mlDsa87),
      generated: false,
    };
  } catch {
    const ed = generateKeyPairSync("ed25519");
    const pq = generateKeyPairSync("ml-dsa-87");
    const doc = {
      createdAt: new Date().toISOString(),
      note: "Hybrid receipt identity for the Atlas gateway. Private keys never leave this file.",
      ed25519: ed.privateKey.export({ format: "pem", type: "pkcs8" }),
      mlDsa87: pq.privateKey.export({ format: "pem", type: "pkcs8" }),
    };
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(file, JSON.stringify(doc, null, 2), { mode: 0o600 });
    return {
      createdAt: doc.createdAt,
      ed25519: createPrivateKey(doc.ed25519),
      mlDsa87: createPrivateKey(doc.mlDsa87),
      generated: true,
    };
  }
}

export const publicKeys = (keys) => ({
  ed25519: createPublicKey(keys.ed25519).export({ format: "der", type: "spki" }).toString("base64"),
  mlDsa87: createPublicKey(keys.mlDsa87).export({ format: "der", type: "spki" }).toString("base64"),
});

/**
 * Sign a payload. Throws on any failure so the caller can fail closed.
 * @param {{subject: string, payload: unknown, keys: ReturnType<typeof loadKeys>, subjectKind?: string}} args
 */
export function createReceipt({ subject, payload, keys, subjectKind = "generic" }) {
  if (!subject || typeof subject !== "string" || subject.length > 200) {
    const err = new Error("subject must be a non-empty string of at most 200 characters");
    err.code = "invalid_subject";
    throw err;
  }
  if (payload === null || typeof payload !== "object") {
    const err = new Error("payload must be a JSON object");
    err.code = "invalid_payload";
    throw err;
  }

  const payloadJson = canonicalJson(payload);
  const bytes = Buffer.byteLength(payloadJson, "utf8");
  if (bytes > MAX_PAYLOAD_BYTES) {
    const err = new Error(`payload is ${bytes} bytes; the limit is ${MAX_PAYLOAD_BYTES}`);
    err.code = "payload_too_large";
    throw err;
  }

  const core = {
    version: VERSION,
    receiptId: `rcpt_${randomUUID()}`,
    subject,
    subjectKind,
    payloadDigest: sha3(payloadJson),
    payloadBytes: bytes,
    issuedAt: new Date().toISOString(),
    engine: ENGINE,
  };
  const message = Buffer.from(canonicalJson(core), "utf8");

  const ed25519 = sign(null, message, keys.ed25519).toString("base64");
  const mlDsa87 = sign(null, message, keys.mlDsa87).toString("base64");

  return {
    ...core,
    algorithms: ["Ed25519", "ML-DSA-87"],
    pqEnabled: true,
    signatures: { ed25519, mlDsa87 },
    publicKeys: publicKeys(keys),
    verify: {
      method: "POST /api/masternex/receipts/verify",
      message: "canonical JSON of the receipt core fields",
    },
  };
}

/**
 * Verify a receipt, optionally against the original payload.
 * @returns {{valid: boolean, checks: Record<string, boolean>, reason?: string}}
 */
export function verifyReceipt(receipt, payload) {
  const checks = { ed25519: false, mlDsa87: false, digest: null, schema: false };
  try {
    if (!receipt || receipt.version !== VERSION || !receipt.signatures || !receipt.publicKeys) {
      return { valid: false, checks, reason: "receipt schema not recognised" };
    }
    checks.schema = true;

    const core = {
      version: receipt.version,
      receiptId: receipt.receiptId,
      subject: receipt.subject,
      subjectKind: receipt.subjectKind,
      payloadDigest: receipt.payloadDigest,
      payloadBytes: receipt.payloadBytes,
      issuedAt: receipt.issuedAt,
      engine: receipt.engine,
    };
    const message = Buffer.from(canonicalJson(core), "utf8");

    const edKey = createPublicKey({ key: Buffer.from(receipt.publicKeys.ed25519, "base64"), format: "der", type: "spki" });
    const pqKey = createPublicKey({ key: Buffer.from(receipt.publicKeys.mlDsa87, "base64"), format: "der", type: "spki" });

    checks.ed25519 = verify(null, message, edKey, Buffer.from(receipt.signatures.ed25519, "base64"));
    checks.mlDsa87 = verify(null, message, pqKey, Buffer.from(receipt.signatures.mlDsa87, "base64"));

    if (payload !== undefined && payload !== null) {
      checks.digest = sha3(canonicalJson(payload)) === receipt.payloadDigest;
    }

    const valid = checks.ed25519 && checks.mlDsa87 && (checks.digest === null || checks.digest === true);
    return { valid, checks, reason: valid ? undefined : "signature or digest mismatch" };
  } catch (err) {
    return { valid: false, checks, reason: String(err && err.message ? err.message : err) };
  }
}

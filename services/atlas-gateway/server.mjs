#!/usr/bin/env node
/**
 * AUCTUM Atlas Gateway
 *
 * One process, zero dependencies. It does three jobs:
 *   1. serves every surface of the monorepo from a single origin, so the apps
 *      share one design system, one lexicon, and one set of cross-links;
 *   2. aggregates the health of the services behind those surfaces into
 *      /api/status, which the portal board renders;
 *   3. proxies MASTERNEX.os behind /api/masternex/* so the cognitive core is
 *      wired into the ecosystem without any surface having to know its address.
 *
 * Why a dependency-free gateway: the trust-core kernel beside it is
 * dependency-free on purpose, and a regulated calculation surface should not
 * inherit a transitive tree just to serve files.
 *
 * Environment
 *   PORT                default 8080
 *   WEB_URL            household/advisor app   default http://localhost:5173
 *   API_URL            fiduciary-os backend    default http://localhost:3001
 *   TRUST_CORE_URL     trust-core service      default http://localhost:3002
 *   MASTERNEX_URL      MASTERNEX.os FastAPI    default http://localhost:8090
 *   STATUS_TTL_MS      health cache            default 8000
 *   PROXY_TIMEOUT_MS   MASTERNEX proxy budget  default 8000
 */

import { createServer } from "node:http";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { macroSnapshot } from "./lib/macro.mjs";
import { academicSearch, normaliseCrossref } from "./lib/academic.mjs";
import { measureRoof } from "./lib/roof.mjs";
import { weatherPoint } from "./lib/weather.mjs";
import { providerRegistry } from "./lib/providers.mjs";
import { resolveEvidence, evidenceBrief } from "./lib/evidence.mjs";
import { assessHail, MATERIALS } from "./lib/hail.mjs";
import { buildInspectionPlan, proposeCalibration, ruleTable, ruleDigest } from "./lib/inspect.mjs";
import { remainingLife } from "./lib/durability.mjs";
import { estimateLineItems } from "./lib/estimating.mjs";
import { buildPlaybook } from "./lib/playbook.mjs";
import { matchCrews, assignTasks } from "./lib/crew.mjs";
import { buildDisputePack } from "./lib/dispute.mjs";
import { createReceipt, loadKeys, verifyReceipt, MAX_PAYLOAD_BYTES } from "./lib/receipts.mjs";
import { screenCopy } from "./lib/guard.mjs";
import { censusProfile } from "./lib/census.mjs";
import { createShareStore } from "./lib/share.mjs";
import { getJson } from "./lib/upstream.mjs";

const HERE = resolve(fileURLToPath(new URL(".", import.meta.url)));
const REPO = resolve(HERE, "../..");

// Minimal .env loader: dropping a key into .env beats editing the environment by
// hand (CENSUS_API_KEY, HF_TOKEN, API_URL…). Existing process env always wins,
// so compose and CI still control the runtime.
for (const envFile of [".env.local", ".env"]) {
  try {
    const text = readFileSync(join(REPO, envFile), "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(raw.trim());
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    /* no env file is normal */
  }
}

const PORT = Number(process.env.PORT || 8080);
const WEB_URL = process.env.WEB_URL || "http://localhost:5173";
const API_URL = process.env.API_URL || "http://127.0.0.1:3001";
const TRUST_CORE_URL = process.env.TRUST_CORE_URL || "http://localhost:3002";
const MASTERNEX_URL = process.env.MASTERNEX_URL || "http://127.0.0.1:8090";
const STATUS_TTL_MS = Number(process.env.STATUS_TTL_MS || 8000);
const PROXY_TIMEOUT_MS = Number(process.env.PROXY_TIMEOUT_MS || 8000);
const STARTED = Date.now();
const STATE_DIR = join(HERE, ".state");
let receiptKeys = null;
let shareStore = null;
const ruleSignatures = [];
const shares = () => (shareStore ||= createShareStore(STATE_DIR));

const BUILD = Object.freeze({
  app: "auctum-atlas-gateway@0.1.0",
  design: "@auctum/design@0.1.0",
  node: process.version,
});

/* ── Mounts: URL prefix → directory on disk ─────────────────────────────── */
const MOUNTS = [
  { prefix: "/insights", dir: join(REPO, "apps/atlas-insights/public"), label: "AUCTUM.Insights studio" },
  { prefix: "/vivella", dir: join(REPO, "apps/vivella/public"), label: "Vivella property intelligence prototype" },
  { prefix: "/video", dir: join(REPO, "apps/video/public"), label: "HyperFrames storyboard" },
  { prefix: "/atlas", dir: join(REPO, "apps/atlas-demo/public"), label: "Atlas Intelligence console" },
  { prefix: "/legacy", dir: join(REPO, "apps/atlas-insights/legacy"), label: "Legacy Dusk dashboard" },
  { prefix: "/portal", dir: join(REPO, "apps/portal/public"), label: "Ecosystem portal assets" },
  { prefix: "/design", dir: join(REPO, "packages/auctum-design/src"), label: "Design system" },
  { prefix: "/packages", dir: join(REPO, "packages"), label: "Workspace packages" },
  { prefix: "/docs", dir: join(REPO, "docs"), label: "Documentation" },
];
const HOME_DIR = join(REPO, "apps/portal/public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

/* ── Health ─────────────────────────────────────────────────────────────── */
async function probe(url, timeout = 1400) {
  if (!url) return { state: "unconfigured", latencyMs: null };
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    // Not application/json: static servers only fall back to index.html for a
    // navigation-style Accept, so a JSON probe gets a 404 from the SPA host.
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "*/*" } });
    clearTimeout(timer);
    return {
      state: res.ok ? "up" : "down",
      latencyMs: Math.round(performance.now() - started),
      httpStatus: res.status,
    };
  } catch {
    clearTimeout(timer);
    return { state: "down", latencyMs: null, httpStatus: null };
  }
}

const SERVICES = [
  {
    id: "gateway",
    name: "Atlas gateway",
    role: "Serves every surface, aggregates health, proxies MASTERNEX.",
    url: null,
    openUrl: "/",
  },
  {
    id: "insights",
    name: "AUCTUM.Insights",
    role: "Property underwriting and renovation value engineering studio.",
    url: null,
    openUrl: "/insights/",
  },
  {
    id: "web",
    name: "Household & advisor app",
    role: "React workspace: your financial picture, plan pages, advisor command centre.",
    url: WEB_URL ? `${WEB_URL}/` : null,
    openUrl: `${WEB_URL}/#/workspace`,
  },
  {
    id: "api",
    name: "Wealth Symphony API",
    role: "Express API: auth, planning actions, calculations, workspace state.",
    url: `${API_URL}/health`,
    openUrl: WEB_URL,
  },
  {
    id: "trust-core",
    name: "Trust core",
    role: "Deterministic calculators, provenance bus, hash-chained evidence ledger.",
    url: `${TRUST_CORE_URL}/health`,
    openUrl: null,
  },
  {
    id: "masternex",
    name: "MASTERNEX.os",
    role: "Cognitive core behind the AUCTUM fiduciary evaluation and audit endpoints.",
    url: `${MASTERNEX_URL}/health`,
    openUrl: null,
  },
];

const SURFACES = [
  {
    id: "portal",
    name: "Ecosystem portal",
    glyph: "◈",
    desc: "The front door: every surface, the live service board, and how the monorepo is wired.",
    tags: ["Monorepo", "Status"],
    href: "/",
    dependsOn: "gateway",
  },
  {
    id: "insights",
    name: "AUCTUM.Insights",
    glyph: "⌂",
    desc: "Underwrite a property, price the renovation work, and read the submarket evidence that has to support the rent.",
    tags: ["Property", "Underwriting", "Renovation"],
    href: "/insights/",
    dependsOn: "insights",
  },
  {
    id: "household",
    name: "Household workspace",
    glyph: "⬡",
    desc: "The consumer surface: Your Financial Picture, goals, calculators, the Family Document Binder.",
    tags: ["B2C", "Planning"],
    href: `${WEB_URL}/#/workspace`,
    dependsOn: "web",
  },
  {
    id: "advisor",
    name: "Advisor command",
    glyph: "◉",
    desc: "The advisor surface: trigger-ranked queue, CRM and outreach, research hub, proof of every recommendation.",
    tags: ["B2B", "CRM"],
    href: `${WEB_URL}/#/advisor`,
    dependsOn: "web",
  },
  {
    id: "trust",
    name: "Trust core",
    glyph: "◇",
    desc: "Deterministic tax, retirement, annuity and suitability engines with provenance on every value.",
    tags: ["Engine", "Provenance"],
    href: "/api/status",
    dependsOn: "trust-core",
  },
  {
    id: "legacy",
    name: "Dusk dashboard (legacy)",
    glyph: "◐",
    desc: "The original PropertyInsight AI Dusk dashboard, preserved unchanged for comparison and print.",
    tags: ["Archive"],
    href: "/legacy/",
    dependsOn: "gateway",
  },
  {
    id: "video",
    name: "Property reel",
    glyph: "▶",
    desc: "A nine-second vertical storyboard authored in HTML for HyperFrames: property, coverage, proof.",
    tags: ["Marketing", "Video"],
    href: "/video/reel.html",
    dependsOn: "gateway",
  },
  {
    id: "vivella",
    name: "Vivella",
    glyph: "◱",
    desc: "Property intelligence: one living property record read four ways — Marketing Studio, Market, Renovate and Invest.",
    tags: ["Property", "Marketing", "Renovation", "Invest"],
    href: "/vivella/",
    dependsOn: "gateway",
  },
];

const REPO_MAP = {
  apps: [
    { name: "portal", role: "Ecosystem front door + live status board" },
    { name: "atlas-insights", role: "Property & tangible asset studio (chrome circuit)" },
    { name: "vivella", role: "Property intelligence prototype: marketing, market, renovate, invest" },
    { name: "video", role: "HyperFrames storyboard for video marketing" },
    { name: "atlas-insights/legacy", role: "Preserved Dusk dashboard" },
    { name: "fiduciary-os/frontend", role: "Household + advisor React app" },
    { name: "fiduciary-os/backend", role: "Express API on PostgreSQL + Prisma" },
  ],
  packages: [
    { name: "@auctum/design", role: "Tokens, chrome primitives, circuit substrate" },
    { name: "@auctum/lexicon", role: "Plain-language lexicon + copy linter" },
  ],
  services: [
    { name: "atlas-gateway", role: "This process: static, status, MASTERNEX proxy" },
    { name: "trust-core", role: "Deterministic engines + evidence ledger" },
    { name: "postgres", role: "State: households, workspace records, provenance" },
    { name: "redis", role: "Cache and session bus" },
  ],
};

let statusCache = { at: 0, body: null };

async function buildStatus() {
  const now = Date.now();
  if (statusCache.body && now - statusCache.at < STATUS_TTL_MS) return statusCache.body;

  const probes = await Promise.all(
    SERVICES.map(async (svc) => {
      if (svc.id === "gateway" || svc.id === "insights") {
        return { ...svc, state: "up", latencyMs: 0 };
      }
      const result = await probe(svc.url);
      return { ...svc, ...result };
    })
  );

  const byId = Object.fromEntries(probes.map((p) => [p.id, p]));
  const surfaces = SURFACES.map((s) => ({
    ...s,
    state: byId[s.dependsOn]?.state === "up" ? "current" : byId[s.dependsOn]?.state === "unconfigured" ? "illustrative" : "down",
  }));

  const body = {
    generatedAt: new Date().toISOString(),
    uptimeSeconds: Math.round((Date.now() - STARTED) / 1000),
    build: BUILD,
    services: probes,
    surfaces,
    repo: REPO_MAP,
    routes: {
      insights: "/insights/",
      legacy: "/legacy/",
      design: "/design/index.css",
      packages: "/packages/",
      status: "/api/status",
      masternex: "/api/masternex/*",
    },
  };
  statusCache = { at: now, body };
  return body;
}

/* ── MASTERNEX proxy ────────────────────────────────────────────────────── */
async function proxyMasternex(req, res, rest) {
  if (!MASTERNEX_URL) {
    return json(res, 503, { error: "masternex_unconfigured", detail: "Set MASTERNEX_URL to enable the cognitive core." });
  }
  const target = `${MASTERNEX_URL.replace(/\/$/, "")}/${rest}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) {
        clearTimeout(timer);
        return json(res, 413, { error: "payload_too_large", detail: "MASTERNEX proxy accepts up to 1 MB." });
      }
      chunks.push(chunk);
    }
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const upstream = await fetch(target, {
      method: req.method,
      signal: controller.signal,
      headers: {
        accept: "application/json",
        "content-type": req.headers["content-type"] || "application/json",
      },
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    clearTimeout(timer);
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-atlas-proxy": "masternex",
    });
    res.end(text);
  } catch (err) {
    clearTimeout(timer);
    json(res, 502, {
      error: "masternex_unreachable",
      detail: String(err && err.message ? err.message : err),
      hint: "The ecosystem still works without the cognitive core; this call degrades to a local answer.",
    });
  }
}

/* ── Static ─────────────────────────────────────────────────────────────── */
function isInside(child, parent) {
  const c = normalize(child).toLowerCase();
  const p = normalize(parent).toLowerCase().replace(/[\\/]+$/, "");
  return c === p || c.startsWith(p + sep.toLowerCase()) || c.startsWith(p + "/");
}

async function serveStatic(req, res, urlPath) {
  let mount = MOUNTS.find((m) => urlPath === m.prefix || urlPath.startsWith(`${m.prefix}/`));
  let relative = "";
  let baseDir = HOME_DIR;

  if (mount) {
    baseDir = mount.dir;
    relative = urlPath.slice(mount.prefix.length);
  } else if (urlPath === "/" || urlPath === "") {
    relative = "/index.html";
  } else {
    return notFound(res, urlPath);
  }

  if (relative === "" || relative === "/") relative = "/index.html";
  // "/insights" (no slash) must not resolve to the parent directory index
  const decoded = decodeURIComponent(relative.split("?")[0]);
  const target = resolve(baseDir, `.${decoded}`);

  if (!isInside(target, baseDir)) return json(res, 403, { error: "path_traversal" });

  let info;
  try {
    info = await stat(target);
  } catch {
    return notFound(res, urlPath);
  }

  let file = target;
  if (info.isDirectory()) {
    file = join(target, "index.html");
    try {
      info = await stat(file);
    } catch {
      return notFound(res, urlPath);
    }
  }

  const ext = extname(file).toLowerCase();
  const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { etag, "cache-control": cacheFor(ext) });
    return res.end();
  }

  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "content-length": info.size,
    "cache-control": cacheFor(ext),
    etag,
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

function cacheFor(ext) {
  if (ext === ".html") return "no-cache";
  if (ext === ".css" || ext === ".js" || ext === ".mjs" || ext === ".svg") return "public, max-age=300";
  return "public, max-age=3600";
}

/* ── Capability map ──────────────────────────────────────────────────────── */
/**
 * docs/capabilities.json is the audit's data. Serving it (with a summary) turns
 * a static document into something the portal board and any agent can query:
 * what could run, on which surface, at what effort, under which licence.
 */
const CAPABILITIES_PATH = join(REPO, "docs/capabilities.json");
let capabilityCache = { mtimeMs: 0, body: null };

function capabilities() {
  const info = statSync(CAPABILITIES_PATH);
  if (capabilityCache.body && capabilityCache.mtimeMs === info.mtimeMs) return capabilityCache.body;

  const raw = JSON.parse(readFileSync(CAPABILITIES_PATH, "utf8"));
  const tally = (list, field) =>
    list.reduce((acc, item) => {
      const k = field(item);
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});

  const body = {
    ...raw,
    summary: {
      capabilities: raw.capabilities.length,
      adopted: raw.capabilities.filter((c) => c.verdict === "adopt").length,
      piloted: raw.capabilities.filter((c) => c.verdict === "pilot").length,
      deferred: raw.capabilities.filter((c) => c.verdict === "defer").length,
      rejected: raw.rejected.length,
      byWave: tally(raw.capabilities, (c) => c.wave),
      bySurface: tally(
        raw.capabilities.flatMap((c) => c.targets.map((t) => ({ t }))),
        (x) => x.t
      ),
      bySource: tally(raw.capabilities, (c) => c.source.split(" ")[0]),
    },
    source: { path: "docs/capabilities.json", mtime: new Date(info.mtimeMs).toISOString() },
  };
  capabilityCache = { mtimeMs: info.mtimeMs, body };
  return body;
}

/* ── Receipts ───────────────────────────────────────────────────────────── */
async function readJsonBody(req, limit = MAX_PAYLOAD_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return { ok: false, status: 413, error: "payload_too_large" };
    chunks.push(chunk);
  }
  try {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    if (!body || typeof body !== "object") return { ok: false, status: 400, error: "json_object_required" };
    return { ok: true, body };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

async function handleReceipts(req, res) {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
  try {
    // Failing closed: key load and both signatures must succeed, or no receipt.
    if (!receiptKeys) receiptKeys = loadKeys(STATE_DIR);
    const receipt = createReceipt({
      subject: parsed.body.subject,
      payload: parsed.body.payload,
      subjectKind: parsed.body.subjectKind || "generic",
      keys: receiptKeys,
    });
    return json(res, 201, receipt);
  } catch (err) {
    const code = err.code || "receipt_unavailable";
    const status = code === "payload_too_large" ? 413 : code.startsWith("invalid_") ? 400 : 503;
    return json(res, status, { error: code, detail: String(err.message || err) });
  }
}

async function handleReceiptVerify(req, res) {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
  const result = verifyReceipt(parsed.body.receipt, parsed.body.payload);
  return json(res, 200, result);
}
/* ── Responses ──────────────────────────────────────────────────────────── */
function json(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

function notFound(res, urlPath) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Not on this board</title>
  <link rel="stylesheet" href="/design/index.css"></head>
  <body class="ws-board" style="padding:48px;font-family:var(--ws-font-body)">
  <h1 style="font-family:var(--ws-font-display)">404 · not on this board</h1>
  <p><code>${String(urlPath).replace(/[<>&]/g, "")}</code> is not served by the gateway.</p>
  <p><a href="/">Back to the portal</a> · <a href="/insights/">Property studio</a> · <a href="/api/status">Status JSON</a></p>
  </body></html>`;
  res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(html);
}

/* ── Server ─────────────────────────────────────────────────────────────── */
const server = createServer(async (req, res) => {
  const started = performance.now();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const path = url.pathname;

  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  res.setHeader("x-frame-options", "SAMEORIGIN");
  // Surfaces we serve as-authored (the archived Dusk dashboard, the Vivella
  // prototype) ship their own inline scripts and styles, so those routes keep a
  // looser policy. Everything we author stays strict.
  const isArchivedSurface = path.startsWith("/legacy") || path.startsWith("/vivella");
  res.setHeader(
    "content-security-policy",
    isArchivedSurface
      ? "default-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; connect-src 'self' https:; base-uri 'none'"
      : "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'self'"
  );

  try {
    if (path === "/health" || path === "/api/health") {
      return json(res, 200, { status: "ok", service: BUILD.app, uptimeSeconds: Math.round((Date.now() - STARTED) / 1000) });
    }
    if (path === "/api/status") {
      return json(res, 200, await buildStatus());
    }
    if (path === "/api/capabilities") {
      return json(res, 200, capabilities());
    }
    if (path === "/api/v1/macro/snapshot") {
      const snapshot = await macroSnapshot({ trustCoreUrl: TRUST_CORE_URL });
      return json(res, snapshot.status, snapshot.body);
    }
    if (path === "/api/masternex/academic/search") {
      const found = await academicSearch({
        masternexUrl: MASTERNEX_URL,
        query: url.searchParams.get("q") || "",
        limit: url.searchParams.get("limit") || 6,
      });
      return json(res, found.status, found.body);
    }
    if (path === "/api/masternex/guard" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      const result = screenCopy(parsed.body.text, { audience: parsed.body.audience === "advisor" ? "advisor" : "household" });
      // Blocked copy returns 422 so a caller cannot treat a refusal as success.
      return json(res, result.allow ? 200 : 422, result);
    }
    if (path === "/api/v1/memory/search") {
      const q = url.searchParams.get("q") || "";
      if (!q) return json(res, 400, { error: "query_required", detail: "Provide ?q=…" });
      const upstream = await getJson(`${API_URL}/api/v1/intelligence/search`, {
        method: "POST",
        timeoutMs: 12_000,
        body: {
          query: q,
          limit: Math.min(Number(url.searchParams.get("limit")) || 5, 20),
          entityType: url.searchParams.get("type") || undefined,
        },
      });
      return json(
        res,
        upstream.ok ? 200 : 502,
        upstream.ok
          ? upstream.data
          : { error: "memory_unavailable", detail: upstream.error || `API ${upstream.status}` }
      );
    }
    if (path === "/api/v1/memory/documents" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      const upstream = await getJson(`${API_URL}/api/v1/intelligence/embed`, {
        method: "POST",
        timeoutMs: 12_000,
        body: {
          entityType: parsed.body.entityType || "planning_note",
          entityId: parsed.body.entityId,
          content: parsed.body.content,
        },
      });
      return json(
        res,
        upstream.ok ? 201 : 502,
        upstream.ok
          ? upstream.data
          : { error: "memory_write_failed", detail: upstream.error || `API ${upstream.status}` }
      );
    }
    if (path === "/api/v1/providers") {
      return json(res, 200, providerRegistry());
    }
    if (path === "/api/v1/roof/measure" && req.method === "POST") {
      const parsed = await readJsonBody(req, 128 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      const result = await measureRoof({ ...parsed.body, apiKey: process.env.GOOGLE_MAPS_API_KEY });
      return json(res, result.status, result.body);
    }
    if (path === "/api/v1/weather/point") {
      const lat = Number(url.searchParams.get("lat"));
      const lng = Number(url.searchParams.get("lng"));
      const result = await weatherPoint({ lat, lng });
      return json(res, result.status, result.body);
    }
    if (path === "/api/v1/evidence/crossref") {
      const q = url.searchParams.get("q") || "";
      if (!q) return json(res, 400, { error: "query_required", detail: "Provide ?q=…" });
      const limit = Math.min(Number(url.searchParams.get("limit")) || 5, 20);
      const upstream = await getJson(
        `https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=${limit}` +
          "&select=DOI,title,issued,container-title,author,URL",
        { timeoutMs: 15_000, headers: { accept: "application/json" } }
      );
      if (!upstream.ok) {
        return json(res, 502, { error: "crossref_unavailable", detail: upstream.error || `HTTP ${upstream.status}` });
      }
      const { citations } = normaliseCrossref(upstream.data, q);
      return json(res, 200, {
        query: q,
        citations,
        provenance: { mode: "crossref", retrievedAt: new Date().toISOString() },
      });
    }
    if (path === "/api/v1/geo/geocode") {
      const q = url.searchParams.get("q") || "";
      if (!q) return json(res, 400, { error: "query_required", detail: "Provide ?q=…" });
      const upstream = await getJson(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=5`,
        {
          timeoutMs: 12_000,
          headers: {
            "user-agent": "AUCTUM.Atlas/1.0 (roof + storm intelligence; contact: ops@auctum.local)",
            accept: "application/json",
          },
        }
      );
      if (!upstream.ok) {
        return json(res, 502, { error: "geocode_unavailable", detail: upstream.error || `HTTP ${upstream.status}` });
      }
      return json(res, 200, {
        query: q,
        results: (upstream.data || []).map((r) => ({
          label: r.display_name,
          lat: Number(r.lat),
          lng: Number(r.lon),
          type: r.type,
        })),
        provenance: { mode: "nominatim", retrievedAt: new Date().toISOString() },
      });
    }
    if (path === "/api/v1/hail/materials") {
      return json(res, 200, {
        materials: Object.entries(MATERIALS).map(([id, m]) => ({
          id,
          label: m.label,
          thresholds: m.thresholds,
          tests: m.tests,
          basis: m.basis,
        })),
        note: "Thresholds are inspection guidance, not a coverage decision.",
      });
    }
    if (path === "/api/v1/hail/assess" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, assessHail(parsed.body));
      } catch (err) {
        return json(res, 400, {
          error: err.code || "hail_assessment_failed",
          detail: String(err.message || err),
          materials: err.materials || undefined,
        });
      }
    }
    if (path === "/api/v1/evidence/resolve") {
      const doi = url.searchParams.get("doi") || "";
      const result = await resolveEvidence(doi, { email: process.env.EVIDENCE_CONTACT_EMAIL || "ops@auctum.local" });
      return json(res, result.status, result.body);
    }
    if (path === "/api/v1/evidence/brief" && req.method === "POST") {
      const parsed = await readJsonBody(req, 32 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      const result = await evidenceBrief(parsed.body.dois, {
        email: process.env.EVIDENCE_CONTACT_EMAIL || "ops@auctum.local",
      });
      return json(res, result.status, result.body);
    }
    if (path === "/api/v1/rules/current") {
      const table = ruleTable();
      return json(res, 200, {
        table,
        digest: ruleDigest(table),
        rulesetId: table.rulesetId,
        version: table.version,
        signatures: ruleSignatures.slice(-5),
      });
    }
    if (path === "/api/v1/rules/sign" && req.method === "POST") {
      if (!receiptKeys) receiptKeys = loadKeys(STATE_DIR);
      const table = ruleTable();
      const payload = {
        rulesetId: table.rulesetId,
        version: table.version,
        digest: ruleDigest(table),
        table,
      };
      const receipt = createReceipt({
        subject: `${table.rulesetId}@${table.version}`,
        subjectKind: "ruleset",
        payload,
        keys: receiptKeys,
      });
      const verify = verifyReceipt(receipt, payload);
      ruleSignatures.push({ receiptId: receipt.receiptId, issuedAt: receipt.issuedAt, digest: payload.digest, valid: verify.valid });
      return json(res, 201, { receipt, verify });
    }
    if (path === "/api/v1/rules/calibrate" && req.method === "POST") {
      const parsed = await readJsonBody(req, 256 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      return json(res, 200, proposeCalibration(parsed.body.observations));
    }
    if (path === "/api/v1/inspect/plan" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, buildInspectionPlan(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "plan_failed", detail: String(err.message || err) });
      }
    }
    if (path === "/api/v1/roof/durability" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, remainingLife(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "durability_failed", detail: String(err.message || err), materials: err.materials });
      }
    }
    if (path === "/api/v1/estimate/line-items" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, estimateLineItems(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "estimate_failed", detail: String(err.message || err) });
      }
    }
    if (path === "/api/v1/storm/playbook" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, buildPlaybook(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "playbook_failed", detail: String(err.message || err) });
      }
    }
    if (path === "/api/v1/crew/match" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, matchCrews(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "match_failed", detail: String(err.message || err) });
      }
    }
    if (path === "/api/v1/crew/assign" && req.method === "POST") {
      const parsed = await readJsonBody(req, 64 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        return json(res, 200, assignTasks(parsed.body));
      } catch (err) {
        return json(res, 400, { error: err.code || "assign_failed", detail: String(err.message || err) });
      }
    }
    if (path === "/api/v1/dispute/pack" && req.method === "POST") {
      const parsed = await readJsonBody(req, 256 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      return json(res, 200, buildDisputePack(parsed.body));
    }
    if (path === "/api/share" && req.method === "POST") {
      const parsed = await readJsonBody(req, 512 * 1024);
      if (!parsed.ok) return json(res, parsed.status, { error: parsed.error });
      try {
        const link = shares().create({
          subject: parsed.body.subject,
          payload: parsed.body.payload,
          ttlDays: parsed.body.ttlDays,
          kind: parsed.body.kind || "report",
        });
        return json(res, 201, link);
      } catch (err) {
        const code = err.code || "share_unavailable";
        const status = code === "payload_too_large" ? 413 : code.startsWith("invalid_") ? 400 : 503;
        return json(res, status, { error: code, detail: String(err.message || err) });
      }
    }
    if (path.startsWith("/share/")) {
      const result = shares().resolve(path.slice("/share/".length));
      if (!result.ok) {
        const title = result.status === 410 ? "This link has expired" : "This link is not valid";
        res.writeHead(result.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(
          `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>` +
            `<link rel="stylesheet" href="/design/index.css"></head>` +
            `<body class="ws-board" style="padding:64px;font-family:var(--ws-font-body)">` +
            `<h1 style="font-family:var(--ws-font-display)">${title}</h1>` +
            `<p style="color:var(--ws-muted)">The sender can issue a fresh link; expired links are not resurrected.</p>` +
            `<p><a href="/">Ecosystem portal</a></p></body></html>`
        );
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(shares().render(result.record));
    }
    if (path === "/api/census/profile") {
      const profile = await censusProfile({
        fips: url.searchParams.get("fips") || "",
        apiKey: process.env.CENSUS_API_KEY || "",
      });
      return json(res, profile.status, profile.body);
    }
    if (path === "/api/masternex/receipts" && req.method === "POST") {
      return handleReceipts(req, res);
    }
    if (path === "/api/masternex/receipts/verify" && req.method === "POST") {
      return handleReceiptVerify(req, res);
    }
    if (path.startsWith("/api/masternex")) {
      return proxyMasternex(req, res, path.replace(/^\/api\/masternex\/?/, ""));
    }
    if (path === "/insights") {
      res.writeHead(302, { location: "/insights/" });
      return res.end();
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return json(res, 405, { error: "method_not_allowed" });
    }
    return serveStatic(req, res, path);
  } catch (err) {
    json(res, 500, { error: "gateway_error", detail: String(err && err.message ? err.message : err) });
  } finally {
    if (process.env.LOG_REQUESTS !== "0") {
      const ms = Math.round(performance.now() - started);
      process.stdout.write(`${req.method} ${path} ${res.statusCode} ${ms}ms\n`);
    }
  }
});

server.listen(PORT, "0.0.0.0", () => {
  process.stdout.write(`auctum-atlas-gateway on http://0.0.0.0:${PORT}\n`);
  process.stdout.write(`  repo        ${REPO}\n`);
  process.stdout.write(`  surfaces    /  /insights/  /legacy/  /design/  /packages/\n`);
  process.stdout.write(`  status      /api/status\n`);
  process.stdout.write(`  masternex   ${MASTERNEX_URL || "(unconfigured)"} via /api/masternex/*\n`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    process.stdout.write(`\nshutting down on ${signal}\n`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

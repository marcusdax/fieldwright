/**
 * lib/upstream.mjs — small upstream helpers shared by the three contracts.
 *
 * Everything here fails honestly: a timeout, a 401 or a missing service returns
 * a reason, never a plausible-looking empty success.
 */

/** Fetch JSON with a hard timeout and a JSON content check. */
export async function getJson(url, { timeoutMs = 8000, headers = {}, method = "GET", body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      signal: controller.signal,
      headers: {
        accept: "application/json",
        // FastAPI/Pydantic rejects a JSON body without this header (422).
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      text,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      text: "",
      latencyMs: Date.now() - started,
      error: String(err && err.message ? err.message : err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Deterministic JSON: sorted keys, no whitespace drift. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/**
 * Dev-token cache. trust-core and MASTERNEX both issue short-lived bearer
 * tokens in development; the gateway fetches one when needed and refreshes it
 * before expiry. Production replaces this with a service identity.
 */
const tokenCache = new Map();

export async function devToken({ baseUrl, scopes, ttlSeconds = 3600, name }) {
  const key = `${baseUrl}|${scopes.join(",")}`;
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;

  const res = await getJson(`${baseUrl}/api/v1/auth/token`, {
    method: "POST",
    body: { sub: `atlas-gateway/${name || "contract"}`, scopes, ttlSeconds },
    timeoutMs: 5000,
  });
  const token = res.data?.token || res.data?.access_token;
  if (!res.ok || !token) return null;
  const ttl = Number(res.data?.expiresIn || ttlSeconds) * 1000;
  tokenCache.set(key, { token, expiresAt: Date.now() + ttl });
  return token;
}

/** Per-series freshness, mirroring the design system's readout vocabulary. */
export function freshness(asOf, retrievedAt, staleAfterSeconds, now = Date.now()) {
  const retrieved = retrievedAt ? Date.parse(retrievedAt) : NaN;
  const ageSeconds = Number.isFinite(retrieved) ? Math.max(0, Math.round((now - retrieved) / 1000)) : null;
  const limit = Number(staleAfterSeconds) > 0 ? Number(staleAfterSeconds) : 12 * 3600;
  const state =
    ageSeconds === null ? "illustrative" : ageSeconds <= limit * 0.5 ? "current" : ageSeconds <= limit ? "aging" : "stale";
  return { asOf: asOf || null, retrievedAt: retrievedAt || null, ageSeconds, staleAfterSeconds: limit, state };
}

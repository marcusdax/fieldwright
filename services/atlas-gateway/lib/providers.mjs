/**
 * lib/providers.mjs — what the Atlas console can actually reach right now.
 *
 * The rule: a provider is only `live` when it needs no credential, or when its
 * credential is present. Everything else is `needs_key` with the exact variable
 * and the official signup link. The console renders this as a status board so
 * nobody wonders why a feature is dark.
 */

import { existsSync } from "node:fs";

export function providerRegistry(env = process.env) {
  const configured = (name) => Boolean(env[name] && String(env[name]).trim());

  const providers = [
    {
      id: "nws",
      label: "National Weather Service",
      kind: "api",
      needsKey: false,
      status: "live",
      usedFor: ["storm alerts", "7-day forecast", "hail/wind events"],
      docs: "https://www.weather.gov/documentation/services-web-api",
    },
    {
      id: "open_meteo",
      label: "Open-Meteo",
      kind: "api",
      needsKey: false,
      status: "live",
      usedFor: ["hourly forecast fallback", "wind and rain probability"],
      docs: "https://open-meteo.com/en/docs",
    },
    {
      id: "crossref",
      label: "Crossref",
      kind: "api",
      needsKey: false,
      status: "live",
      usedFor: ["academic evidence by DOI"],
      docs: "https://api.crossref.org",
    },
    {
      id: "nominatim",
      label: "OpenStreetMap Nominatim",
      kind: "api",
      needsKey: false,
      status: "live",
      usedFor: ["address geocoding"],
      docs: "https://nominatim.org/release-docs/latest/api/Overview/",
      note: "Usage policy requires an identifying User-Agent and low volume.",
    },
    {
      id: "footprint",
      label: "Traced footprint (local geometry)",
      kind: "local",
      needsKey: false,
      status: "live",
      usedFor: ["roof area", "squares", "pitch-adjusted quantities", "ridge/hip for rectangles"],
    },
    {
      id: "google_solar",
      label: "Google Solar API",
      kind: "api",
      needsKey: true,
      env: "GOOGLE_MAPS_API_KEY",
      status: configured("GOOGLE_MAPS_API_KEY") ? "configured" : "needs_key",
      usedFor: ["roof plane segmentation", "pitch per plane", "imagery", "solar potential"],
      docs: "https://developers.google.com/maps/documentation/solar",
    },
    {
      id: "google_maps",
      label: "Google Maps Platform",
      kind: "api",
      needsKey: true,
      env: "GOOGLE_MAPS_API_KEY",
      status: configured("GOOGLE_MAPS_API_KEY") ? "configured" : "needs_key",
      usedFor: ["maps", "geocoding", "photorealistic 3D tiles", "elevation"],
      docs: "https://developers.google.com/maps",
    },
    {
      id: "gemini",
      label: "Gemini API",
      kind: "api",
      needsKey: true,
      env: "GEMINI_API_KEY",
      status: configured("GEMINI_API_KEY") ? "configured" : "needs_key",
      usedFor: ["advisory copy", "photo triage explanations (never sealed evidence)"],
      docs: "https://ai.google.dev",
    },
    {
      id: "huggingface",
      label: "HuggingFace Inference",
      kind: "api",
      needsKey: true,
      env: "HF_TOKEN",
      status: configured("HF_TOKEN") ? "configured" : "needs_key",
      usedFor: ["damage segmentation", "embeddings", "image classification"],
      docs: "https://huggingface.co/docs/api-inference",
    },
    {
      id: "masternex",
      label: "MASTERNEX.os",
      kind: "sidecar",
      needsKey: false,
      env: "MASTERNEX_URL",
      status: configured("MASTERNEX_URL") ? "configured" : "needs_service",
      usedFor: ["receipts", "academic connectors", "ledger provenance"],
    },
    {
      id: "kdense",
      label: "K-Dense skills",
      kind: "local",
      needsKey: false,
      env: "K_DENSE_DIR",
      status: configured("K_DENSE_DIR") && existsSync(env.K_DENSE_DIR) ? "configured" : "needs_service",
      usedFor: ["research method notes", "frozen analysis plans"],
    },
    {
      id: "firecrawl",
      label: "Firecrawl",
      kind: "service",
      needsKey: true,
      env: "FIRECRAWL_URL",
      status: configured("FIRECRAWL_URL") ? "configured" : "needs_service",
      usedFor: ["listing and disclosure capture as markdown"],
      docs: "https://github.com/firecrawl/firecrawl",
      note: "AGPL: consume as a service only, never vendor.",
    },
  ];

  const live = providers.filter((p) => p.status === "live" || p.status === "configured");
  return {
    providers,
    counts: {
      total: providers.length,
      live: live.length,
      needsKey: providers.filter((p) => p.status === "needs_key").length,
      needsService: providers.filter((p) => p.status === "needs_service").length,
    },
  };
}

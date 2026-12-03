# Atlas Intelligence — roof, storm and evidence console

**Live at** `http://localhost:8099/atlas/` (gateway). One page, four working
surfaces: trace a roof and get quantities, read live NWS weather, search
Crossref evidence, and see which providers are actually available.

The rule behind it: a number is only shown when something computed it. No key, no
roof. No data, no forecast — the console says so instead of decorating a guess.

---

## Endpoints

| Method | Path | Key needed | What it returns |
| --- | --- | --- | --- |
| `GET` | `/api/v1/providers` | — | 12 providers with `live` / `configured` / `needs_key` / `needs_service`, the env var, and what each unlocks |
| `POST` | `/api/v1/roof/measure` | — | Footprint → planar area, sloped area, squares, waste, ridge/hips/rakes (rectangles), material quantities. With `GOOGLE_MAPS_API_KEY`, falls back to Google Solar roof planes instead |
| `GET` | `/api/v1/weather/point?lat=&lng=` | — | Active NWS alerts, 7-day NWS forecast, Open-Meteo hourly fallback, `worstAlert`, `stormRelevant` |
| `GET` | `/api/v1/evidence/crossref?q=&limit=` | — | Citations with title, venue, year, DOI |
| `GET` | `/api/v1/geo/geocode?q=` | — | Nominatim results (identifying User-Agent, low volume) |

## Roof measurement

Given a ring of `{lat,lng}` vertices:

1. **Area** — shoelace on a local equirectangular projection (feet), scale from
   the ring's mean latitude.
2. **Pitch** — `multiplier = √(1 + (pitch/12)²)`; 6/12 → 1.118.
3. **Squares** — sloped area ÷ 100; waste applied per the input percentage.
4. **Ridge/hip/rake** — computed **only** for a rectangular footprint (checked
   against its bounding box within 5%). A traced rectangle at 40 × 30 ft, 6/12:
   ridge 10 ft, hips 67.1 ft, eaves 140 ft, 13.4 squares → 14.8 with 10% waste.
5. **Materials** — bundles (3.33 squares/bundle), underlayment rolls (4
   squares/roll), drip edge, ridge cap, nail boxes. Rounding is explicit.

A non-rectangular footprint still gets area and squares, but `ridge/hip/rake` come
back `null` with `ridgeReason`: those lengths need a roof model (Google Solar or
Sunroof plane segmentation), not a footprint. The interface refuses to invent
them.

Without a footprint and without a key, the route returns **503
`roof_provider_required`** with the provider options — never a made-up roof.

## Weather and storm intelligence

- **NWS** (`api.weather.gov`): active alerts for the point and the 7-day forecast.
  A descriptive User-Agent is sent, as the service asks.
- **Open-Meteo**: hourly temperature, rain probability and wind, used when the NWS
  forecast is unavailable.
- Normalised fields: `event`, `severity`, `certainty`, `headline`, `areaDesc`,
  `onset`, `expires`, plus `worstAlert` (severity-ordered) and `stormRelevant`
  (storm/hail/wind/tornado/thunder in the event name).

## Providers — what a key buys

| Provider | Env | Adds |
| --- | --- | --- |
| Google Solar API | `GOOGLE_MAPS_API_KEY` | Roof plane segmentation, per-plane pitch, imagery, solar potential |
| Google Maps Platform | `GOOGLE_MAPS_API_KEY` | Maps, geocoding, photorealistic 3D tiles, elevation |
| Gemini API | `GEMINI_API_KEY` | Advisory copy and photo-triage explanations — **never** sealed evidence |
| HuggingFace Inference | `HF_TOKEN` | Damage segmentation, embeddings, image classification |
| MASTERNEX.os | `MASTERNEX_URL` | Receipts, academic connectors, ledger provenance |
| K-Dense skills | `K_DENSE_DIR` | Research method notes, frozen analysis plans |
| Firecrawl | `FIRECRAWL_URL` | Listing and disclosure capture (AGPL: service only) |

Drop any of these into `.env` at the repo root; the gateway loads it on restart and
the console's provider board turns amber (`configured`) with no code change.

## Honesty rules enforced here

- Roof numbers come from a footprint or a provider; otherwise 503.
- Quantities are labelled *estimating guidance, not a shingle order*.
- Forecast rows carry their source and retrieval time.
- Citations carry DOI and venue; nothing is paraphrased into a claim.
- The provider board lists what is *not* available rather than hiding it.

## Tests

`tests/intel-roof.test.mjs` (10) and `tests/intel-weather.test.mjs` (6) cover the
rafter-table multipliers, square/rectangle cases, the refusal to invent ridges,
materials scaling, the 503 provider requirement, Google Solar normalisation, alert
normalisation and severity ordering, the Open-Meteo fallback, and the registry's
key-gated states.

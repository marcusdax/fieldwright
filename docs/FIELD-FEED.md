# The Field Feed — a social layer where every post carries proof

**Status:** concept, with the schema and endpoints defined for V0.
**Applies to:** Fieldwright (Android), Vanguard (Android + web), AUCTUM.atlas, and
AUCTUM.coffee — one feed contract, four lenses.

The existing products already have the ingredient a normal social app does not: a
**sealed artifact** behind every completed job — a roof capture, a hail assessment,
a lot passport, a claim packet, each with a digest and a receipt. The feed exists
to distribute that proof, not to harvest attention.

---

## 1 · What makes it different, stated plainly

| Ordinary feed | Field Feed |
| --- | --- |
| Engagement-optimised ranking | **Verified-work ranking**: recency × neighbourhood × colleague graph. No paid reach, no like-weighting |
| Posts are claims | A post attaches an **artifact digest** (`packetId` / capture digest). "Show me the proof" is one tap |
| Location is a growth lever | **H3 res-8 cell** only — never an exact address |
| AI images blur into the feed | Synthetic media is **labelled** and never treated as evidence |
| Reach is bought | Boosts are **prohibited** in fiduciary contexts and absent everywhere else |

## 2 · Post types

| Kind | What it holds | Who posts |
| --- | --- | --- |
| `proof` | A sealed job: roof measurements, hail band, photos digest, receipt id | Fieldwright operators, Atlas crews |
| `progress` | A phase of work (tear-off, decking, final) tied to a job | Crews, contractors |
| `question` | A field question with a photo and a material | Operators, inspectors |
| `offer` | Availability or a crew need, scoped to an H3 cell | Contractors, commanders |
| `learn` | A completed academy module tied to a real job | Operators (shows the credential, not a badge) |
| `lot` | A coffee lot passport: origin cell, cupping score, custody events | Auctions, roasters, farmers |

## 3 · Data model

```sql
CREATE TABLE feed_post (
  id            TEXT PRIMARY KEY,
  author_id     TEXT NOT NULL,
  org_id        TEXT,
  kind          TEXT NOT NULL,
  body          TEXT NOT NULL CHECK (char_length(body) <= 800),
  h3_cell       TEXT,                      -- res 8 only
  artifact_kind TEXT,                      -- packet | capture | lot | invoice
  artifact_id   TEXT,
  artifact_digest TEXT,                    -- sha3:…, required for proof/progress
  receipt_id    TEXT,
  synthetic     BOOLEAN NOT NULL DEFAULT FALSE,
  visibility    TEXT NOT NULL DEFAULT 'cell', -- public | cell | crew | private
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at     TIMESTAMPTZ
);

CREATE TABLE feed_reaction (
  id        BIGSERIAL PRIMARY KEY,
  post_id   TEXT NOT NULL REFERENCES feed_post(id) ON DELETE CASCADE,
  actor_id  TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('confirm','useful','thanks')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (post_id, actor_id, kind)
);

CREATE TABLE feed_comment (
  id        TEXT PRIMARY KEY,
  post_id   TEXT NOT NULL REFERENCES feed_post(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  body      TEXT NOT NULL CHECK (char_length(body) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ
);
```

Reactions are **confirm / useful / thanks** — no "like". A confirm on a `proof`
post is a lightweight peer signal; it never substitutes for a review.

## 4 · Ranking (deliberately boring)

```
score = 0.45 * recency(hours)
      + 0.35 * cell_affinity(viewer_h3, post_h3)     // same cell > neighbour cell
      + 0.20 * colleague_affinity(viewer, author)    // crews, firms, prior jobs
```

No engagement term. A post with 400 reactions does not outrank a proof posted
twenty minutes ago in the viewer's cell. The ranking function is published, not
tuned per session.

## 5 · Trust rules

1. **`proof` and `progress` require an `artifact_digest`.** A post without one is
   rejected (422 `artifact_required`).
2. **Receipts are attachable, not optional metadata.** If a `receipt_id` is given,
   it must verify on read; the UI shows the verify result, never a green badge by
   default.
3. **Synthetic media** must set `synthetic: true`; the client labels it. In a
   damage context it is `illustrative`, never evidence.
4. **PII**: bodies run through the same guard as the chatbot (`lib/guard.mjs`);
   phone numbers, plates and faces are rejected or redacted at post time.
5. **One proof per artifact.** Duplicate posts of the same digest collapse into
   the first; this removes the incentive to spam a good capture.
6. **Edits create a revision**; a removed post leaves a tombstone so a claim
   cannot silently disappear after being cited.

## 6 · Endpoints (V0)

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/v1/feed/posts` | body, kind, cell, artifact; digest required for proof/progress |
| `GET` | `/api/v1/feed?cell=&kinds=&cursor=` | ranked, cursor-paged, visibility-filtered |
| `GET` | `/api/v1/feed/posts/:id` | post + artifact summary + verify result |
| `POST` | `/api/v1/feed/posts/:id/reactions` | confirm/useful/thanks, idempotent |
| `POST` | `/api/v1/feed/posts/:id/comments` | guard-screened, moderation hooks |
| `POST` | `/api/v1/feed/posts/:id/report` | reason codes; creates a moderation item |

Public proof pages reuse the **existing signed share links** (`/share/:token`), so
a homeowner or adjuster can open a verified job page **without an account** — the
zero-login behaviour the current products already have.

## 7 · Four lenses, one contract

| Lens | Feed emphasis | Example |
| --- | --- | --- |
| Fieldwright | `proof`, `progress`, `offer` — crews and bounties | "Hail capture complete, 14.8 squares, armber cluster" |
| Vanguard | `progress`, `learn`, `question` — neighbourhood | "Neighbourhood care visit, PIN confirmed" |
| Atlas | `proof`, `progress` — client-facing | "Elmwood duplex: QC passed, packet sealed" |
| Coffee | `lot` — provenance and sensory | "2026 lot, 86.5 cupping, EUDR polygon attached" |

The same post can appear in several lenses when the artifact is relevant; visibility
decides who sees it.

## 8 · What this is not

- It is not a marketplace. Offers are availability signals, not listings with
  prices and settlement.
- It is not an engagement product. There is no infinite scroll metric, no boosted
  post, no notification loop engineered for return visits.
- It is not evidence. A post *points at* a sealed artifact; the artifact is the
  record.

## 9 · Phasing

| Phase | Scope | Exit |
| --- | --- | --- |
| F0 | `proof` + `progress` posts, cell feed, artifact verification on read | A crew posts a completed roof capture and a neighbour opens the public proof page |
| F1 | Reactions, comments, revisions, report flow | A dispute is resolvable without deleting a claim |
| F2 | Coffee `lot` lens and cross-app visibility | One feed, four products, one artifact contract |
| F3 | Reputation signals from confirmed proofs (no paid rank) | A crew's history is portable and earned |

## 10 · Honest risks

- **Moderation at scale** is the hard cost; the guard covers PII and promissory
  language, not harassment or misinformation.
- **Feed + fiduciary** can look like advisor marketing; the rule is no boosts, no
  paid placement, and every advice-adjacent post needs the education framing.
- **Cold start**: a feed with no posts is dead weight. Ship it only where a crew
  already posts — Atlas jobs first, not all four lenses at once.

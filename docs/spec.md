# Maralys Meta — spec

Test assignment for the Maralys team: a web service that inspects and removes
metadata (EXIF/XMP/IPTC, PDF info, DOCX properties) from user files — entirely
in the browser.

## Problem

Files people share every day leak more than they show: GPS coordinates of home,
camera serial numbers, author names, revision history, un-cropped embedded
thumbnails. Existing tools either upload files to a server (a privacy tool that
takes your files is privacy theater), or dump raw tag tables that mean nothing
to a non-specialist.

## Target audience

Anyone who shares files with strangers: sellers on marketplaces (photos of items
shot at home), job applicants (DOCX/PDF resumes with author/revision trails),
bloggers and community members, journalists and their sources. No technical
background assumed.

## Core scenario (must work end-to-end, polished)

1. Drag & drop one or many files (JPEG/PNG/WebP/PDF/DOCX).
2. Parsing happens in a Web Worker; no bytes leave the browser.
3. Per file: a risk summary in human language ("this photo reveals a home
   address", "this document names its author and 14 revisions"), not a raw tag
   dump. Raw view available behind a toggle for experts.
4. GPS shown on a map (local tiles/static rendering — no coordinates sent out).
5. "Clean all" → stripped copies; single file → direct download, batch → ZIP.
6. Before/after diff per file: which fields existed, proof they are gone.

## Differentiators (grounded in competitor analysis, see below)

- **Explain and prove, not just strip.** The defensible niche after the
  open-source survey: narrative risk explanations ("this reveals a home
  address", "this document names its author and 14 revisions") across ALL
  formats incl. PDF/DOCX — existing tools either dump raw tags, flag
  survivors dev-style, or explain images only. Before/after diff as a
  first-class product feature, backed by an actual re-scan of the output.
- **Consequences, not tags.** Nobody on the market translates metadata into
  outcomes ("when your house is empty"). Closest competitors show a GPS pin at
  best (commercial) or explain images only (metascrub).
- **Verifiably client-side + API-first core.** Top-traffic incumbents (jimpl,
  verexif, metadata2go, pic2map) are server-side; jimpl retains files 24h;
  pic2map puts uploads in a public gallery by default. We never transmit a
  byte by default — and the same core is exposed as opt-in REST for
  developers and Maralys ecosystem integration.
- **Honest PDF/DOCX cleaning.** Windows' built-in removal leaves string values;
  ExifTool-based tools only "mark" PDF metadata as deleted. We actually rewrite
  the containers and prove it with the diff.
- **Real batch + privacy.** Server tools have batch without privacy; client
  tools cap at 20–50 files. Album-scale batch, mixed types, one ZIP.
- **ru/en localization.** None of the surveyed competitors have Russian.

## Competitor summary

### Open source (GitHub) — key findings 2026-07-19

- **iAnonymous3000/metadata-remover** (MIT, active Jul 2026): client-side
  Rust→WASM, huge format matrix incl. PDF/DOCX/PPTX/XLSX, batch+ZIP, workers,
  post-clean re-scan verification. Covers ~90% of the naive product plan —
  the reason our positioning shifts to the explanatory layer.
- **Skytuhua/metascrub** (MIT, Jun 2026): the risk-explanation UX (GPS on
  offline map, before/after diff, plain-language exposure) — but image-only.
- **Nobody combines** format breadth × client-side × narrative risk
  explanations with diff-proof. That intersection + product polish + ru/en
  is our niche.
- Architecture ideas adopted from them: lossless segment/chunk rewriting (no
  pixel re-encode), lazy WASM loading for HEIC, re-scan of output as proof,
  recursive cleaning of images embedded in OPC packages (DOCX etc.).
- Licensing: mat2 (LGPL) is a checklist of what to strip per format, never a
  code source; MIT repos above are safe to learn from.

### Commercial web tools

| Tool | Side | Batch | Explains risk | Weakness |
|---|---|---|---|---|
| jimpl.com | server | no | partly | retains files 24h |
| verexif.com | server | no | GPS map only | 20 MB, single file |
| metadata2go.com | server | yes | partly | ads, upsell, hedged removal |
| pic2map.com | server | no | GPS map | public-by-default gallery |
| exif.tools | client | no | no (raw dump) | forensic UX |
| metaclean.app | client (WASM) | 50 files | yes | closest competitor |
| exifremover.com | client (WASM) | 20 files | yes | closest competitor |
| ExifCleaner (desktop) | local | yes | before/after diff | install required; PDF "mark only" |

Full analysis: 11 tools verified by fetching their live pages (2026-07-19).

## Architecture: API-first via isomorphic core

The privacy promise ("files never leave the browser") rules out a classic
upload-to-REST design for the web product. Instead, the boundary is the
processing core, not an HTTP hop:

- `packages/core` — all logic (parse, risk mapping, strip, verify) as pure
  isomorphic TypeScript(+WASM): bytes in → `MetadataReport` / cleaned bytes
  out. No DOM, no Next.js imports. Report schema defined once in zod and
  versioned — this schema IS the project's API contract.
- `apps/web` — consumer #1: Next.js UI calling the core in a Web Worker.
  Default path is fully in-browser.
- `app/api/v1/*` — consumer #2: the same core mounted as stateless REST
  (`POST /inspect` → report JSON, `POST /clean` → cleaned file) for
  automation and ecosystem integration. Opt-in by design; stores nothing.

Ecosystem integration paths: other Maralys services either import the core as
an npm package in their own frontend (still client-side, e.g. share.maralys.com
offering "clean metadata?" on upload), or call REST from server-side scenarios.

v1 ships both REST endpoints in minimal form + a `/developers` page.
Constraint to verify at library selection: core (incl. WASM) must run in the
Node runtime, not only in the browser.

## Technical decisions

- Next.js 16 (App Router) + TypeScript strict + Tailwind 4 — assignment
  requires Next.js + TS; scaffolded with create-next-app.
- All parsing/stripping client-side in Web Workers. No backend for file
  processing at all; the server only serves static/SSR pages.
- i18n: ru + en, localized routes (`/ru/...`, `/en/...`) for SEO.
- SEO pages: landing, per-format explainers ("what is EXIF"), FAQ — public,
  indexable, localized.
- Deploy: Vercel.
- Libraries: TBD — pending library research (read: exifr vs exifreader;
  strip: manual JPEG APP-segment / PNG chunk filtering, pdf-lib, fflate for
  DOCX+ZIP). Decision recorded here once verified.

## Format support (v1)

| Format | Read | Strip | Notes |
|---|---|---|---|
| JPEG | yes | yes, lossless | drop APP1/APP13 segments, keep image bytes |
| PNG | yes | yes, lossless | filter tEXt/zTXt/iTXt/eXIf chunks |
| WebP | yes | yes, lossless | filter EXIF/XMP RIFF chunks |
| PDF | yes | yes | Info dict + XMP stream via pdf-lib |
| DOCX/XLSX/PPTX | yes | yes | rewrite docProps/*.xml in OPC package |
| HEIC | TBD | TBD | pending library research |
| Video | no | no | out of scope v1, listed in roadmap |

## Non-goals (v1)

- Accounts, persistence, server-side anything for user files.
- Metadata *editing* (only viewing and removal).
- Video and RAW formats.

## State

- [x] Idea chosen, competitor analysis done (2026-07-19)
- [x] Next.js scaffold on Arch (~/maralys-meta), git baseline
- [ ] Library research → pin exact packages
- [ ] Design tokens from paste/share.maralys.com
- [ ] Core: parse worker + risk mapping + UI
- [ ] Strip engines per format + before/after diff
- [ ] Batch ZIP, i18n, SEO pages, error/empty states
- [ ] README, screenshots, demo video, deploy

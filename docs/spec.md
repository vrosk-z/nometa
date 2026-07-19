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
  processing at all; the server only serves static/SSR pages and the opt-in
  REST endpoints (same core).
- i18n: ru + en, localized routes (`/ru/...`, `/en/...`) for SEO.
- SEO pages: landing, per-format explainers ("what is EXIF"), FAQ — public,
  indexable, localized.
- Deploy: Vercel.

### Libraries (verified via registry.npmjs.org / api.github.com, 2026-07-19)

- **Read (all formats): `exifreader@4.41.3`** — published 2026-07-18, the
  only actively maintained reader; JPEG/PNG/WebP/HEIC/AVIF/TIFF/GIF with
  EXIF/GPS/IPTC/XMP/ICC + thumbnails; browser-native, isomorphic, ~4KB
  tree-shaken. (exifr is faster but npm-stale since 2021; piexifjs is
  EXIF-only and dead.)
- **Strip JPEG/PNG/WebP: own byte-surgery, no library** — lossless
  container-level filtering (JPEG APP-segment walk, PNG chunk keep-list,
  WebP RIFF filter with VP8X-flag + RIFF-size fixup). Allow-list based so
  unknown segments (e.g. C2PA) are dropped too. Canvas re-encode is the
  anti-pattern: recompression, orientation flips, breaks Node reuse.
- **PDF: `pdf-lib@1.17.1`** — lossless object-graph rewrite. Known traps:
  `setProducer('')` mandatory (re-injects "pdf-lib" otherwise); XMP requires
  explicit `/Metadata` deletion from the catalog, load+save is not enough.
- **OPC (DOCX/XLSX/PPTX) + ZIP output: `fflate@0.8.3`** — active, streaming,
  typed-array native. Cleaned files go into the ZIP with ZipPassThrough
  (stored, no re-deflate). OPC sanitize covers docProps/*, comments, RSIDs,
  tracked-change authors incl. headers/footers; note: accepted tracked
  changes remain in document.xml — blanking authors ≠ removing text (document
  this honestly in UI).
- **Reverse geocoding: `offline-geocode-city`** — fully offline embedded
  dataset (~217KB), country+city precision; a network geocode of user GPS
  would leak exactly what the app protects. Version to confirm at install.
- **Workers:** pool of `hardwareConcurrency` (cap 4-8), transfer the File
  handle into the worker, `.arrayBuffer()` there; pure buffer→buffer strip
  routines. Streaming ZIP: peak memory ≈ pool_size × file_size.
- **Saving:** File System Access API on Chromium, `<a download>` + ZIP
  fallback elsewhere (FSA is Chromium-only, 2026).

### Format verdicts (from library research)

- HEIC: read + risk display in v1 (exifreader); strip only via explicit lossy
  "convert to clean JPEG" with a warning — in-place ISOBMFF box surgery
  deferred to roadmap.
- Video (MP4/MOV): out of v1 — ffmpeg.wasm is 31MB + needs COOP/COEP, and
  iPhone MOV GPS can survive copy-mode. Roadmap: mp4box.js atom surgery.
- MP3/FLAC/SVG/GIF: cheap adds, in scope if time permits, else roadmap.

## Format support (v1)

| Format | Read + risks | Strip | Notes |
|---|---|---|---|
| JPEG | yes | yes, lossless | APP-segment allow-list walk |
| PNG | yes | yes, lossless | chunk keep-list (keep tRNS!; XMP hides in iTXt) |
| WebP | yes | yes, lossless | RIFF filter + VP8X/size fixup |
| PDF | yes | yes, lossless | Info dict + /Metadata delete via pdf-lib |
| DOCX/XLSX/PPTX | yes | yes, lossless | OPC repack via fflate, recursive embedded images |
| HEIC | yes | lossy opt-in | "convert to clean JPEG" with explicit warning |
| Video | no | no | out of scope v1, in roadmap (mp4box.js) |

## Non-goals (v1)

- Accounts, persistence, server-side anything for user files.
- Metadata *editing* (only viewing and removal).
- Video and RAW formats.

## State

- [x] Idea chosen, competitor analysis done (2026-07-19)
- [x] Next.js scaffold on Arch (~/maralys-meta), git baseline
- [x] Library research → packages pinned (see Technical decisions)
- [x] Design tokens from paste/share.maralys.com → docs/design.md
- [ ] **Awaiting user approval of implementation plan (gate: no code before)**
- [ ] Core: parse worker + risk mapping + UI
- [ ] Strip engines per format + before/after diff (re-scan proof)
- [ ] Batch ZIP, i18n, SEO pages, error/empty states
- [ ] REST /api/v1 (inspect, clean) + /developers page
- [ ] README, screenshots, demo video, deploy

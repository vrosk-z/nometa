# NoMeta: spec

Earlier demo web service that inspects and removes
metadata (EXIF/XMP/IPTC, PDF info, DOCX properties) from user files: entirely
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
4. GPS shown on a map (local tiles/static rendering: no coordinates sent out).
5. "Clean all" → stripped copies; single file → direct download, batch → ZIP.
6. Before/after diff per file: which fields existed, proof they are gone.

## Differentiators (grounded in competitor analysis, see below)

- **Explain and prove, not just strip.** The defensible niche after the
  open-source survey: narrative risk explanations ("this reveals a home
  address", "this document names its author and 14 revisions") across ALL
  formats incl. PDF/DOCX: existing tools either dump raw tags, flag
  survivors dev-style, or explain images only. Before/after diff as a
  first-class product feature, backed by an actual re-scan of the output.
- **Consequences, not tags.** Nobody on the market translates metadata into
  outcomes ("when your house is empty"). Closest competitors show a GPS pin at
  best (commercial) or explain images only (metascrub).
- **Verifiably client-side + API-first core.** Top-traffic incumbents (jimpl,
  verexif, metadata2go, pic2map) are server-side; jimpl retains files 24h;
  pic2map puts uploads in a public gallery by default. We never transmit a
  byte by default: and the same core is exposed as opt-in REST for
  developers and external service integration.
- **Honest PDF/DOCX cleaning.** Windows' built-in removal leaves string values;
  ExifTool-based tools only "mark" PDF metadata as deleted. We actually rewrite
  the containers and prove it with the diff.
- **Real batch + privacy.** Server tools have batch without privacy; client
  tools cap at 20-50 files. Album-scale batch, mixed types, one ZIP.
- **ru/en localization.** None of the surveyed competitors have Russian.

## Competitor summary

### Open source (GitHub): key findings 2026-07-19

- **iAnonymous3000/metadata-remover** (MIT, active Jul 2026): client-side
  Rust→WASM, huge format matrix incl. PDF/DOCX/PPTX/XLSX, batch+ZIP, workers,
  post-clean re-scan verification. Covers ~90% of the naive product plan : 
  the reason our positioning shifts to the explanatory layer.
- **Skytuhua/metascrub** (MIT, Jun 2026): the risk-explanation UX (GPS on
  offline map, before/after diff, plain-language exposure): but image-only.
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

- `packages/core`: all logic (parse, risk mapping, strip, verify) as pure
  isomorphic TypeScript(+WASM): bytes in → `MetadataReport` / cleaned bytes
  out. No DOM, no Next.js imports. Report schema defined once in zod and
  versioned: this schema IS the project's API contract.
- `apps/web`: consumer #1: Next.js UI calling the core in a Web Worker.
  Default path is fully in-browser.
- `app/api/v1/*`: consumer #2: the same core mounted as stateless REST
  (`POST /inspect` → report JSON, `POST /clean` → cleaned file) for
  automation and ecosystem integration. Opt-in by design; stores nothing.
  **Honest limit:** Vercel functions cap request/response bodies at 4.5 MB : 
  the deployed API is a clearly-labeled demo (≤4 MB, 413 beyond, rate-limited,
  no batch); `/developers` documents the limit and that self-hosting lifts it.
  Node runtime (`runtime = 'nodejs'`), raw binary body over multipart.

Integration paths: other services either import the core as
an npm package in their own frontend (still client-side, offering "clean
metadata?" on upload), or call REST from server-side scenarios.

v1 ships both REST endpoints in minimal form + a `/developers` page.
Constraint to verify at library selection: core (incl. WASM) must run in the
Node runtime, not only in the browser.

## Technical decisions

- Next.js 16 (App Router) + TypeScript strict + Tailwind 4: scaffolded with
  create-next-app.
- All parsing/stripping client-side in Web Workers. No backend for file
  processing at all; the server only serves static/SSR pages and the opt-in
  REST endpoints (same core).
- i18n: ru + en on clean prefix-free URLs with cookie/Accept-Language resolution and hreflang alternates for SEO; legacy `/ru/...` and `/en/...` redirect to clean routes.
- SEO pages: landing, per-format explainers ("what is EXIF"), FAQ: public,
  indexable, localized.
- Delivery (decided 2026-07-21, replaces the earlier Vercel plan): self-hosted,
  one-command local launch: `docker compose up` as the primary path (multi-stage
  Dockerfile, Next standalone output) plus plain `npm install && npm run build
  && npm start` as the no-docker alternative. The hosted-API 4 MB/rate limits
  remain documented as demo limits that self-hosting lifts.

### Libraries (verified via registry.npmjs.org / api.github.com, 2026-07-19)

- **Read (all formats): `exifreader@4.41.3`**: published 2026-07-18, the
  only actively maintained reader; JPEG/PNG/WebP/HEIC/AVIF/TIFF/GIF with
  EXIF/GPS/IPTC/XMP/ICC + thumbnails; browser-native, isomorphic, ~4KB
  tree-shaken. (exifr is faster but npm-stale since 2021; piexifjs is
  EXIF-only and dead.)
- **Strip JPEG/PNG/WebP: own byte-surgery, no library**: lossless
  container-level filtering (JPEG APP-segment walk, PNG chunk keep-list,
  WebP RIFF filter with VP8X-flag + RIFF-size fixup) governed by the
  sanitization policy below: NOT a blind "drop everything unknown" filter.
  Canvas re-encode is the anti-pattern: recompression, orientation flips,
  breaks Node reuse.
- **PDF: `pdf-lib@1.17.1`**: content-preserving rewrite (pages not
  rasterized), NOT "lossless": full reserialization, invalidates signatures.
  Correct procedure: load with `updateMetadata: false` (else pdf-lib injects
  Producer/ModDate itself), explicitly delete every Info dict entry (keeping
  CreationDate/ModDate only when keepTimestamps is set), unlink every XMP
  `/Metadata` reference anywhere in the object graph, and delete every metadata
  stream object (`/Type /Metadata`), including unkeyed or orphaned streams
  (else pdf-lib serializes the orphan anyway); bare `/Subtype /XML` streams
  (XFA forms, XML data) are not metadata and stay intact. Scrub annotation
  metadata (author, contents, subject, dates, name) and AcroForm field
  tooltip/mapping-name fields while preserving annotation geometry and form
  structure, then garbage-collect unreachable indirect objects before saving so
  orphaned Info values and streams cannot leak. Encrypted/signed PDFs: detect
  and reject/flag, not silently mangle. v1 covers all Info dictionary keys, every
  XMP metadata stream in the object graph, and annotation/form-field metadata;
  metadata inside attachments and embedded images is documented as out of
  scope.
- **OPC (DOCX/XLSX/PPTX) + ZIP output: `fflate@0.8.3`**: active, streaming,
  typed-array native. Cleaned files go into the ZIP with ZipPassThrough
  (stored, no re-deflate). OPC sanitize covers docProps/*, comments, RSIDs,
  tracked-change authors incl. headers/footers; note: accepted tracked
  changes remain in document.xml: blanking authors ≠ removing text (document
  this honestly in UI).
- **Reverse geocoding: `offline-geocode-city`**: fully offline embedded
  dataset (~217KB), country+city precision; a network geocode of user GPS
  would leak exactly what the app protects. Version to confirm at install.
- **Workers:** pool of `hardwareConcurrency` (cap 4-8), transfer the File
  handle into the worker, `.arrayBuffer()` there; pure buffer→buffer strip
  routines. Streaming ZIP: peak memory ≈ pool_size × file_size.
- **Saving:** File System Access API on Chromium, `<a download>` + ZIP
  fallback elsewhere (FSA is Chromium-only, 2026).

### Format verdicts (from library research)

- HEIC: read + risk display in v1 (exifreader); strip only via explicit lossy
  "convert to clean JPEG" with a warning: in-place ISOBMFF box surgery
  deferred to roadmap.
- Video (MP4/MOV): out of v1: ffmpeg.wasm is 31MB + needs COOP/COEP, and
  iPhone MOV GPS can survive copy-mode. Roadmap: mp4box.js atom surgery.
- MP3/FLAC/SVG/GIF: cheap adds, in scope if time permits, else roadmap.

## Sanitization policy (v1): the cleaning contract

"Remove metadata" is underspecified; this policy is what we promise instead
of "all metadata is mathematically absent":

1. **Privacy metadata: removed:** GPS, device make/model/serial, author/
   company/software identity, XMP/IPTC descriptive fields, document
   properties, comment & tracked-change *author identities*, timestamps
   (user-selectable), embedded thumbnails.
2. **Rendering metadata: preserved:** orientation (kept as a minimal EXIF
   stub when ≠ default, disclosed in the receipt: stripping it visibly
   rotates photos), ICC/color profiles, HDR/animation data.
3. **Provenance (C2PA): explicit:** detected and shown; removed only with
   an explicit user choice, never silently as "unknown segment".
4. **Content-changing operations: opt-in only:** removing comments,
   accepting/rejecting tracked changes (DOCX "accepted" changes remain in
   XML across body, note, comment, and glossary parts: blanking authors ≠
   removing text; UI says so honestly).
5. **Unknown segments/chunks: removed but disclosed** in the report by name.
6. **Cleaning receipt:** every cleaned file gets a report of removed fields,
   retained fields *with reasons*, warnings, and the verification result;
   schema- and policy-versioned.

UI claim wording: "supported privacy metadata removed and verified", not
"proof nothing remains". Risk copy states facts + consequences ("contains
exact coordinates near Kazan: a recipient can map the exact point"), never
overclaims inference ("your home address").

## Format support (v1: committed, nothing "if time permits")

| Format | Read + risks | Strip | Notes |
|---|---|---|---|
| JPEG | yes | yes, lossless | APP-segment walk per policy |
| PNG | yes | yes, lossless | chunk keep-list (keep tRNS; XMP hides in iTXt) |
| WebP | yes | yes, lossless | RIFF filter + VP8X/size fixup |
| PDF | yes | yes, content-preserving | all Info keys, all XMP streams in object graph, annotation/form metadata; signed/encrypted → flagged |
| DOCX | yes | yes, lossless | OPC repack; document/headers/footers/footnotes/endnotes/comments/glossary authors + rsid elements/attributes; embedded images reported; comments/changes opt-in |
| HEIC | no | no | never implemented in v1 (registry has no heic module); inspect + strip → roadmap |

Roadmap (explicitly out of committed v1): XLSX/PPTX, HEIC conversion,
MP3/FLAC/GIF/SVG, video (mp4box.js atom surgery), in-place HEIF box surgery.

## Verification & safety

- **Independent oracle in CI:** cleaned outputs cross-checked with ExifTool
  (runs on the Arch host), not only our own parser: same-parser re-scan is
  circular. Fixtures carry unique sentinel values grepped in raw output bytes.
- **Content invariants:** image payload byte-identity (scan/IDAT segments),
  decode checks, PDF/DOCX open checks; corpus includes malformed, truncated,
  signed, encrypted, animated, color-profiled samples.
- **Hostile input handling:** magic-byte sniffing (not extensions), OPC
  zip-bomb limits (expanded size / entry count / ratio), worker deadlines +
  cancellation, per-file failure isolation (one bad file ≠ dead batch),
  safe filename rendering.
- **Memory model:** worker pool starts at 2 (cap 4), queue backpressure,
  per-file and aggregate byte limits, cleaned ArrayBuffers transferred (not
  cloned) back; streaming ZIP to FSA writable on Chromium, capped blob
  fallback elsewhere; `showSaveFilePicker()` called inside the user gesture.
- **Privacy guarantees as tests:** E2E asserts zero network requests carrying
  file bytes; strict CSP; no analytics with filenames/coordinates/metadata.
- **Licensing:** ExifReader is MPL-2.0 (notice obligations); verify
  offline-geocode-city bundled-dataset redistribution terms before adopting : 
  if unclear, embed a directly-licensed smaller dataset (Natural Earth).
- **Known engineering risk:** Next 16.2 Turbopack has an open regression with
  `new Worker(new URL(...))` in production builds: phase 1 starts with a
  production worker spike; pin the working patch version, `next build
  --webpack` as documented fallback. ExifReader XMP in workers/Node needs an
  injected XML parser (@xmldom/xmldom).

## GPS visualization (offline, hard requirement)

Coarse offline context map: bundled Natural Earth country outlines (public
domain) + local pin (not a street map; no tile servers, coordinates never
leave the browser). Textual coordinates + city as the accessible alternative.

Nearest-city naming: own mini-geocoder instead of offline-geocode-city: that
package's MIT license explicitly covers code only, and its bundled UN/LOCODE
dataset carries no stated redistribution terms (verified 2026-07-20). We embed
a trimmed GeoNames cities15000 subset (name, lat/lon, country; ~200 KB gzip,
lazy-loaded only when a file actually contains GPS) under CC-BY 4.0 with
attribution in the README and the privacy page, plus a ~50-line grid-index
nearest-neighbor lookup.

## Non-goals (v1)

- Accounts, persistence, server-side anything for user files.
- Video and RAW formats.
- Editing of container-level or opaque fields: embedded thumbnails, unknown chunks/segments, C2PA packets, raw profile blobs, PDF annotations/form objects, DOCX comment/revision text, and embedded-image metadata.

## State

- [x] Idea chosen, competitor analysis done (2026-07-19)
- [x] Next.js scaffold, git baseline
- [x] Library research → packages pinned (see Technical decisions)
- [x] Initial design tokens (later replaced by Warm Atelier; old docs/design.md removed)
- [x] Cross-model architecture review (GPT-5.6, 2026-07-19): verdict "ship
      with changes": sanitization policy added, PDF procedure fixed, v1
      narrowed to 5 formats, REST reduced to honest demo, verification
      de-circularized, vertical-slice phasing adopted
- [x] User approved the implementation plan (2026-07-19)
- [x] Phase 1 complete:
      - Production worker spike: Turbopack bundles/executes module workers in
        `next build` (Playwright-verified); no webpack fallback needed.
      - Design tokens + responsive app shell (dark-first, WCAG nits fixed).
      - `FormatModule` interface + magic-byte registry dispatch: formats plug
        in as `src/<fmt>/index.ts`, `inspect`/`clean` route by signature.
      - JPEG core (inspect/clean/verify): lossless segment-surgery per the
        sanitization policy; orientation stub; C2PA detect.
      - Test corpus (7 generated + 8 real-camera fixtures, sentinels) + an
        independent ExifTool oracle. 67/67 green. Two real bugs the corpus
        caught: XMP `dc:creator` lowercase local-name, orientation=1 receipt.
- [x] Phase 2 complete: PNG / WebP / PDF / DOCX modules wired into the registry,
      each with fixtures + independent oracle (ExifTool / qpdf / xmldom).
      162 tests green. Notable catches during review: APNG chunks preserved
      (animation is content), PDF signature listed as retained not removed,
      pdf-lib orphan XMP stream deletion, "unsupported" retain reason added,
      fflate ZIP mtime pinned to 1980 (no wall-clock leak).
- [x] Phase 3: full UI (batch dropzone → worker → report → clean → download),
      receipt diff, batch ZIP, offline GPS map + GeoNames geocoder, states,
      i18n (ru/en), SEO pages. Later additions: metadata EDITOR (inline per-row
      pencil/keep model, edit=clean+write semantics), all-fields raw view,
      4-level severity scale, working theme toggle with completed light tokens.
- [x] Phase 4: demo REST (4 MB cap + global 60/min backstop) + /developers,
      a11y (Lighthouse 100), perf 99 / best-practices 100 / SEO 100 in prod
      conditions (92 locally: canonical points at the public origin, correct).
- [x] Phase 5 (delivery, 2026-07-23): one-command local launch (docker compose,
      304 MB image + npm path), verified README + LICENSE (MIT) + GeoNames/
      Natural Earth attribution, screenshots in docs/media/, demo video via
      Playwright recording. Final polish day: Fable audits (UI matrix, i18n
      terminology, test suite via mutation testing) → 226 tests total incl.
      API-route suite and negative verify oracles; live systemd demo on :3100.
      NO cloud deploy by owner decision.
- [x] Published to GitHub (`vrosk-z/nometa`) with live demo at
      `https://nometa.vrosk.duckdns.org`.

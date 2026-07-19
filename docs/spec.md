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

- **Verifiably client-side.** Top-traffic incumbents (jimpl, verexif,
  metadata2go, pic2map) are server-side; jimpl retains files 24h; pic2map puts
  uploads in a public gallery by default. We never transmit a byte — provable
  in the network tab.
- **Consequences, not tags.** Nobody on the market translates metadata into
  outcomes ("when your house is empty"). Closest competitors show a GPS pin at
  best.
- **Honest PDF/DOCX cleaning.** Windows' built-in removal leaves string values;
  ExifTool-based tools only "mark" PDF metadata as deleted. We actually rewrite
  the containers and prove it with the diff.
- **Real batch + privacy.** Server tools have batch without privacy; client
  tools cap at 20–50 files. Album-scale batch, mixed types, one ZIP.
- **ru/en localization.** None of the surveyed competitors have Russian.

## Competitor summary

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

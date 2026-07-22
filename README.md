# Maralys Meta

See what your files reveal. Remove it here.

Inspect, edit, and clean metadata in JPEG, PNG, WebP, PDF, and DOCX files entirely in your browser — no upload, no server, no guessing. Every cleaned file comes with a verified diff receipt proving what was removed and what was kept.

## Features

- Drag-and-drop workspace: single files or batches, mixed formats
- Plain-language risk explanations ("contains exact coordinates near Kazan") — not raw tag dumps
- GPS shown on an offline map; coordinates never leave the browser
- Metadata editor: write back selected fields (author, GPS, timestamps, title) after cleaning
- Before/after diff receipt, backed by an independent re-scan of the cleaned output
- Lossless cleaning for JPEG/PNG/WebP; content-preserving rewrite for PDF; OPC repack for DOCX
- HEIC: inspect and risk display (in-place strip on roadmap)
- ru/en localization
- REST API for automation (4 MB demo; self-host to lift limits)
- One-command Docker deploy

## Quick start

### npm (recommended)

```bash
git clone https://github.com/maralys/maralys-meta
cd maralys-meta
npm install
npm run build
npm start
```

Open http://localhost:3000

### Docker (optional — for self-hosted API without limits)

```bash
docker compose up
```

Custom port: `MARALYS_PORT=8080 docker compose up`

## Supported formats

| Format | Inspect | Edit | Clean | Notes |
|--------|---------|------|-------|-------|
| JPEG | ✓ | ✓ | ✓ lossless | APP-segment walk per sanitization policy |
| PNG | ✓ | ✓ | ✓ lossless | chunk keep-list; XMP in iTXt |
| WebP | ✓ | ✓ | ✓ lossless | RIFF filter + VP8X flag + size fixup |
| PDF | ✓ | — | ✓ content-preserving | Info dict + catalog XMP; signed/encrypted → flagged |
| DOCX | ✓ | ✓ | ✓ lossless | OPC repack; comment/tracked-change authors opt-in |
| HEIC | ✓ | — | — (v1) | inspect + risk display only |

## REST API

The same core that runs in the browser is available as a stateless REST API. Files are processed in memory and never stored.

```bash
# Inspect — returns a JSON MetadataReport
curl -X POST http://localhost:3000/api/v1/inspect \
  -F file=@photo.jpg

# Clean — returns the cleaned file bytes
curl -X POST http://localhost:3000/api/v1/clean \
  -F file=@photo.jpg \
  -o photo-clean.jpg
```

Response headers on `/clean`: `X-Maralys-Verified` (true/false) and `X-Maralys-Removed-Count`.

Hosted demo limits: 4 MB per request, 20 requests/min per IP, in-memory rate limiter (resets on restart). Self-hosting lifts all of these. See `/developers` for full endpoint docs, error codes, and the MetadataReport schema.

## Architecture

`packages/core` is an isomorphic TypeScript library (no DOM, no Next.js imports) that exposes `inspect`, `clean`, and `edit` over a `FormatModule` registry dispatched by magic bytes. In the browser, the web app calls the core inside a Web Worker pool — no bytes reach the server. The REST routes (`src/app/api/v1/`) mount the same functions in Node. The `MetadataReport` and `CleanReceipt` schemas (zod, versioned) are the API contract for both paths.

Full architecture, sanitization policy, and library decisions: [docs/spec.md](docs/spec.md).

## Tests

```bash
npm test
```

187 tests across 6 test files. Cleaned outputs are cross-checked with an independent ExifTool oracle (not the same parser used for cleaning), an xmldom oracle for DOCX XML structure, and qpdf for PDF structural integrity.

## Competitor analysis

| Tool | Side | Batch | Explains risk | Weakness |
|------|------|-------|---------------|---------|
| jimpl.com | server | no | partly | retains files 24 h |
| metaclean.app | client (WASM) | 50 files | yes | closest commercial competitor |
| ExifCleaner (desktop) | local | yes | before/after diff | install required; PDF "mark only" |
| iAnonymous3000/metadata-remover | client (WASM) | yes | no | format breadth without explanatory UX |

The OSS analog (iAnonymous3000/metadata-remover) covers format breadth and client-side batch, but does not translate metadata into plain-language consequences or produce a verified diff receipt. That intersection — explanatory UX + diff proof + ru/en — is the niche.

## Roadmap

- HEIC in-place strip (currently inspect-only)
- Video metadata (mp4box.js atom surgery)
- XLSX / PPTX
- Audio (MP3/FLAC ID3)
- Accounts + history (optional)

## License

MIT

# Maralys Meta

See what your files reveal. Remove it here.

Inspect, edit, and clean metadata in JPEG, PNG, WebP, PDF, and DOCX files entirely in your browser — files are parsed in Web Workers and never uploaded. Every cleaned file comes with a before/after diff receipt, verified by re-scanning the cleaned bytes.

![Workspace: drop files to inspect](docs/media/landing-dark.png)

<table>
<tr>
<td width="33%" valign="top"><img src="docs/media/report.png" alt="Metadata report with plain-language risks and offline GPS map"><br><sub><b>Report</b> — plain-language risk explanations, GPS on an offline map</sub></td>
<td width="33%" valign="top"><img src="docs/media/receipt-diff.png" alt="Cleaning receipt with before/after diff and verification banner"><br><sub><b>Receipt</b> — before/after diff, verification re-scan of the output</sub></td>
<td width="33%" valign="top"><img src="docs/media/editor-inline.png" alt="Inline metadata editor with per-row keep/write/remove states"><br><sub><b>Editor</b> — per-row inline editing: keep, rewrite, or remove each field</sub></td>
</tr>
</table>

## Features

- Drag-and-drop workspace: single files or batches, mixed formats; batch results download as one ZIP
- Plain-language risk explanations ("a recipient can map the point where this was taken") instead of raw tag dumps — with an all-fields raw view for experts
- GPS shown on an offline map with nearest-city naming; map outlines and the city dataset are bundled, so coordinates never leave the browser
- Metadata editor: write back selected fields (author, copyright, description, timestamps, GPS, title/subject/keywords) into the cleaned copy
- Before/after diff receipt per file, backed by a re-scan of the cleaned bytes
- Lossless cleaning for JPEG/PNG/WebP; content-preserving rewrite for PDF; OPC repack for DOCX
- ru/en localization
- The same core exposed as a stateless REST API (inspect + clean)
- One-command Docker deploy

## Quick start

### npm

Verified on Node 26:

```bash
git clone https://github.com/vrosk-z/maralys-meta-demo.git
cd maralys-meta-demo
npm install
npm run build
npm start
```

Open http://localhost:3000 (redirects to `/en` or `/ru` by browser language).

### Docker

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
| PDF | ✓ | ✓ | ✓ content-preserving | Info dict + catalog XMP; encrypted → rejected, signatures surfaced |
| DOCX | ✓ | ✓ | ✓ lossless | OPC repack; comment/tracked-change authors opt-in |

Format detection is by magic bytes, never by filename or MIME type. Anything else — HEIC included — is rejected as unsupported (see Roadmap).

## REST API

The same core that runs in the browser is mounted as stateless REST routes. Files are processed in memory and never stored.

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

Demo limits: 4 MB per request (413 beyond), 20 requests/min per IP plus a global 60/min backstop (429), tracked by an in-memory limiter that resets on restart. The limits are constants in `src/app/api/v1/_shared.ts` — adjust them when self-hosting. Editing is browser-only; the API exposes inspect and clean. See the `/developers` page of a running instance for endpoint docs, error codes, and the MetadataReport schema.

## Architecture

```
   browser (Web Worker pool)        REST (src/app/api/v1/{inspect,clean})
              \                        /
               v                      v
            @maralys/core  (packages/core)
   FormatModule registry, dispatched by magic bytes:
        jpeg | png | webp | pdf | docx
   inspect() / clean() / edit(), verify re-scan of output
                      |
                      v
   MetadataReport / CleanReceipt — zod schemas, versioned
```

`packages/core` is an isomorphic TypeScript library (no DOM, no Next.js imports). Adding a format means one `FormatModule` plus one registry line. The zod-versioned `MetadataReport` and `CleanReceipt` schemas are the contract shared by the browser path and the REST path.

Full architecture, sanitization policy, and library decisions: [docs/spec.md](docs/spec.md).

## Privacy model

- The default path is fully client-side: parsing, cleaning, and editing run in a Web Worker pool in your browser; file bytes are never transmitted.
- GPS is rendered on bundled Natural Earth outlines with a local nearest-city lookup over a bundled GeoNames subset — no tile servers, no geocoding requests.
- No analytics and no requests to third-party origins: fonts are a local system stack; map outlines and the city dataset ship with the app.
- The REST API is the opt-in exception: it receives the file, processes it in memory, and returns the result without persisting anything.

## Tests

```bash
npm test
```

Runs the `@maralys/core` vitest suite: per-format inspect/clean/edit tests plus a manifest-driven corpus whose fixtures carry sentinel values that must be absent from cleaned bytes. Cleaned outputs are additionally cross-checked against independent oracles — an ExifTool re-scan of every cleaned fixture and qpdf structural checks for PDF — when those binaries are installed (the oracle suites skip gracefully otherwise); DOCX packages are re-opened and validated with an XML DOM parser. Real-camera fixtures are fetched by `packages/core/test/fixtures/fetch-external.sh` (not committed); tests skip them when absent.

## Limitations

- HEIC and other unlisted formats are rejected, not inspected.
- PDF cleaning is a content-preserving rewrite (pages intact), not byte-lossless: it invalidates digital signatures, which are surfaced in the report. Encrypted PDFs are rejected. Metadata inside attachments and embedded images is out of scope for v1.
- DOCX: blanking comment/tracked-change author names does not remove accepted revision text from the document body; content-changing operations are opt-in.
- Orientation is preserved as a minimal EXIF stub (stripping it would visibly rotate photos) and ICC profiles are kept — both disclosed in the receipt.
- The claim is "supported privacy metadata removed and verified", not "no metadata mathematically remains" — see the sanitization policy in [docs/spec.md](docs/spec.md).

## Competitor analysis

| Tool | Side | Batch | Explains risk | Weakness |
|------|------|-------|---------------|---------|
| jimpl.com | server | no | partly | retains files 24 h |
| metaclean.app | client (WASM) | 50 files | yes | closest commercial competitor |
| ExifCleaner (desktop) | local | yes | before/after diff | install required; PDF "mark only" |
| iAnonymous3000/metadata-remover | client (WASM) | yes | no | format breadth without explanatory UX |

The OSS analog (iAnonymous3000/metadata-remover) covers format breadth and client-side batch, but does not translate metadata into plain-language consequences or produce a verified diff receipt. That intersection — explanatory UX + diff proof + ru/en — is the niche. Full survey: [docs/spec.md](docs/spec.md).

## Roadmap

- HEIC: inspect + strip (currently rejected as unsupported)
- Video metadata (mp4box.js atom surgery)
- XLSX / PPTX
- Audio (MP3/FLAC ID3)

## License

MIT — see [LICENSE](LICENSE).

Bundled data: nearest-city dataset derived from [GeoNames](https://www.geonames.org/) (CC BY 4.0), map outlines from [Natural Earth](https://www.naturalearthdata.com/) (public domain). Metadata parsing uses [ExifReader](https://github.com/mattiasw/ExifReader) (MPL-2.0). External real-camera test fixtures (CC BY-SA 4.0) are downloaded by script, not redistributed.

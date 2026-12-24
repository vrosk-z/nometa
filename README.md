# nometa

Inspect, edit, and clean metadata from JPEG, PNG, WebP, PDF, and DOCX files in the browser. Files run inside Web Workers and never leave the device. Every cleaned file produces a before/after diff receipt backed by a re-scan of the cleaned bytes.

Earlier demo built with AI assistance, UI refreshed. Published under MIT.

Live demo: [nometa.vrosk.duckdns.org](https://nometa.vrosk.duckdns.org/#blue)

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/landing-en-dark.png" alt="NoMeta workspace in English (dark theme)"><br><sub>EN · Dark</sub></td>
<td width="50%" valign="top"><img src="docs/media/landing-en-light.png" alt="NoMeta workspace in English (light theme)"><br><sub>EN · Light</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/landing-ru-dark.png" alt="NoMeta workspace in Russian (dark theme)"><br><sub>RU · Dark</sub></td>
<td width="50%" valign="top"><img src="docs/media/landing-ru-light.png" alt="NoMeta workspace in Russian (light theme)"><br><sub>RU · Light</sub></td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><img src="docs/media/report.png" alt="Metadata report with risk explanations"><br><sub><b>Report</b>: risk explanations and raw tag inventory</sub></td>
<td width="33%" valign="top"><img src="docs/media/receipt-diff.png" alt="Cleaning receipt with before and after diff"><br><sub><b>Receipt</b>: before/after diff and verification re-scan</sub></td>
<td width="33%" valign="top"><img src="docs/media/editor-inline.png" alt="Inline metadata editor"><br><sub><b>Editor</b>: keep, rewrite, or remove fields per row</sub></td>
</tr>
</table>

Screenshots above use the default blue theme; `docs/media/` also holds orange and green variants for every landing locale and polarity.

## Features

- Single-file or batch drag-and-drop workspace; batch results download as one ZIP
- Plain-language risk explanations alongside the raw tag list
- Offline GPS map built from bundled Natural Earth outlines and a GeoNames subset (no external tile or geocoding requests)
- Inline editor for every simple metadata field: camera/device make/model/lens/serials and software; author, copyright, title, subject/keywords, headline, credit, source, contact, location, timestamps, GPS; image comment/disclaimer; PDF creator/producer and custom Info keys; DOCX core/extended/custom properties
- Before/after diff receipt verified by re-scanning the cleaned bytes
- Stateless REST API (`/api/v1/inspect`, `/api/v1/clean`) powered by `@nometa/core`
- i18n `ru/en` on clean URLs (no `/en` or `/ru` prefix; locale via cookie/Accept-Language with legacy prefix redirects), light/dark modes, three color themes (`orange`, `blue`, `green`; default `blue`), shareable `/#orange`, `/#blue`, `/#green` links

## Supported formats

| Format | Inspect | Edit | Clean | Notes |
| --- | --- | --- | --- | --- |
| JPEG | yes | yes | lossless | APP-segment walk per sanitization policy |
| PNG | yes | yes | lossless | Chunk keep-list; XMP in `iTXt` |
| WebP | yes | yes | lossless | RIFF filter, VP8X flag, size fixup |
| PDF | yes | yes | content-preserving | all Info keys, XMP streams anywhere in the object graph, annotation and form-field metadata; unreferenced objects dropped; encrypted rejected, signatures surfaced |
| DOCX | yes | yes | lossless | OPC repack; authors and rsid metadata stripped across WordprocessingML parts; comments/tracked-change content opt-in |

Format detection inspects magic bytes rather than extensions or MIME types. Unlisted formats (including HEIC) are rejected.

## Architecture

```text
browser (Web Worker pool)        REST (src/app/api/v1/{inspect,clean})
           \                        /
            v                      v
         @nometa/core  (packages/core)
  jpeg | png | webp | pdf | docx (magic-byte dispatch)
  inspect() / clean() / edit() + verification re-scan
                   |
                   v
  MetadataReport / CleanReceipt (versioned Zod schemas)
```

Stack: TypeScript, Next.js 16, React 19, Web Workers, Zod, Docker. `packages/core` has no DOM or Next.js imports. Design notes: [docs/spec.md](docs/spec.md).

## Run

### Local development

Requires Node.js 26 and npm:

```bash
npm install
npm run dev   # http://localhost:3000 (clean URLs; locale from cookie/Accept-Language)
```

### Docker or Podman

```bash
docker compose up -d --build
```

Uses `docker.io/library/node:26-alpine`, binds `127.0.0.1:4175` to container port `3000`, runs read-only as the unprivileged `nextjs` user with dropped capabilities and no host volumes. Override the host port with `NOMETA_PORT=8080 docker compose up -d --build`. Terminate HTTPS in Caddy or Nginx in front of `127.0.0.1:4175`.

For standalone deployment without containers, run `npm ci && npm run build`, copy `public/` and `.next/static/` into `.next/standalone/`, and start `node .next/standalone/server.js`.

## REST API

Files are processed in memory and never stored:

```bash
curl -X POST http://localhost:3000/api/v1/inspect -F file=@photo.jpg
curl -X POST http://localhost:3000/api/v1/clean -F file=@photo.jpg -o photo-clean.jpg
```

`/clean` returns `X-NoMeta-Verified` (`true`/`false`) and `X-NoMeta-Removed-Count`. Default limits in `src/app/api/v1/_shared.ts`: 4 MB max request body (`413`), 20 req/min per IP and 60 req/min global (`429`). API docs live at `/developers` (Russian via the locale cookie or `Accept-Language`; legacy `/ru/*` URLs redirect here).

## Checks

```bash
npm run typecheck
npm run lint
npm test
```

Optional real-camera fixtures can be downloaded with `packages/core/test/fixtures/fetch-external.sh` (not committed). When `exiftool` and `qpdf` are found via `PATH` (or `EXIFTOOL`/`QPDF` env overrides), oracle suites cross-check cleaned outputs against both tools; otherwise those cases skip.

`npm test` includes fast-check property tests and a short deterministic mutational fuzz pass. For a longer run:

```bash
npm run fuzz                              # 1500 mutations
FUZZ_ITERATIONS=10000 FUZZ_SEED=42 npm run fuzz
```

## Limitations

- HEIC and unlisted formats are rejected.
- PDF cleaning rewrites the file while keeping pages intact and invalidates digital signatures (surfaced in the report). Encrypted PDFs are rejected. Metadata inside attachments and embedded images is out of scope.
- DOCX cleaning covers document, headers/footers, footnotes, endnotes, comments, glossary, and other WordprocessingML parts for author identities, tracked changes, and rsid metadata. Author blanking does not remove revision text, and embedded-image metadata is reported but not cleaned.
- Minimal EXIF orientation stubs and ICC profiles are kept so images render properly; both are reported in the receipt.

## Links and license

Profile: [github.com/vrosk-z](https://github.com/vrosk-z) | Portfolio: [vrosk-z.github.io](https://vrosk-z.github.io/) | License: [MIT](LICENSE).

Bundled data: GeoNames subset ([GeoNames](https://www.geonames.org/), CC BY 4.0), Natural Earth outlines ([Natural Earth](https://www.naturalearthdata.com/), public domain). Parsing uses [ExifReader](https://github.com/mattiasw/ExifReader) (MPL-2.0).

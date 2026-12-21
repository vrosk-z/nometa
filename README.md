# Maralys Meta

Inspect, edit, and clean metadata from JPEG, PNG, WebP, PDF, and DOCX files in the browser. Files are parsed in Web Workers and never uploaded to a server. Every cleaned file produces a before/after diff receipt backed by a re-scan of the cleaned bytes.

Earlier demo built with AI assistance, UI refreshed with the Warm Atelier design system (borderless tonal surfaces, soft-square radii, local `@fontsource` fonts). Published under MIT.

Live demo: [meta.xook.duckdns.org](https://meta.xook.duckdns.org)

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/landing-en-dark.png" alt="Maralys Meta workspace in English (dark theme)"><br><sub>EN · Dark</sub></td>
<td width="50%" valign="top"><img src="docs/media/landing-en-light.png" alt="Maralys Meta workspace in English (light theme)"><br><sub>EN · Light</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/landing-ru-dark.png" alt="Maralys Meta workspace in Russian (dark theme)"><br><sub>RU · Dark</sub></td>
<td width="50%" valign="top"><img src="docs/media/landing-ru-light.png" alt="Maralys Meta workspace in Russian (light theme)"><br><sub>RU · Light</sub></td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><img src="docs/media/report.png" alt="Metadata report with risk explanations"><br><sub><b>Report</b>: risk explanations and raw tag inventory</sub></td>
<td width="33%" valign="top"><img src="docs/media/receipt-diff.png" alt="Cleaning receipt with before and after diff"><br><sub><b>Receipt</b>: before/after diff and verification re-scan</sub></td>
<td width="33%" valign="top"><img src="docs/media/editor-inline.png" alt="Inline metadata editor"><br><sub><b>Editor</b>: keep, rewrite, or remove fields per row</sub></td>
</tr>
</table>

## Features

- Single-file or batch drag-and-drop workspace; batch results download as one ZIP
- Plain-language risk explanations alongside a raw tag list
- Offline GPS map built from bundled Natural Earth outlines and a GeoNames subset (zero external tile or geocoding requests)
- Inline metadata editor for author, copyright, description, timestamps, GPS, and document title/subject/keywords
- Before/after diff receipt verified by re-scanning cleaned output bytes
- Lossless cleaning for JPEG, PNG, and WebP; content-preserving rewrite for PDF; OPC repack for DOCX
- EN and RU localization, dark and light themes
- Stateless REST API (`/api/v1/inspect` and `/api/v1/clean`) powered by `@maralys/core`

## Supported formats

| Format | Inspect | Edit | Clean | Notes |
| --- | --- | --- | --- | --- |
| JPEG | yes | yes | lossless | APP-segment walk per sanitization policy |
| PNG | yes | yes | lossless | Chunk keep-list; XMP in `iTXt` |
| WebP | yes | yes | lossless | RIFF filter, VP8X flag, size fixup |
| PDF | yes | yes | content-preserving | Info dict and catalog XMP; encrypted rejected, signatures surfaced |
| DOCX | yes | yes | lossless | OPC repack; comment/revision authors opt-in |

Format detection checks magic bytes rather than extensions or MIME types. Unlisted formats (including HEIC) are rejected.

## Run with Docker or Podman

```bash
git clone https://github.com/vrosk-z/maralys-meta-demo.git
cd maralys-meta-demo
docker compose up -d --build
```

The Dockerfile uses fully-qualified `docker.io/library/node:26-alpine` so it builds cleanly in both Docker and Podman. By default Compose binds `127.0.0.1:4175` to container port `3000`, runs as the unprivileged `nextjs` user with a read-only root filesystem, drops all Linux capabilities, and mounts no host volumes. Override the port with `MARALYS_PORT=8080 docker compose up -d --build`.

Put Caddy or Nginx with HTTPS in front of `127.0.0.1:4175`.

Rebuild after base image or dependency updates:

```bash
docker compose build --pull && docker compose up -d
```

## Run on Debian (without Docker)

Requires Node.js 26 and npm:

```bash
sudo useradd --system --home /opt/maralys-meta-demo --shell /usr/sbin/nologin maralys
sudo mkdir -p /opt/maralys-meta-demo
sudo chown maralys:maralys /opt/maralys-meta-demo
sudo -u maralys git clone https://github.com/vrosk-z/maralys-meta-demo.git /opt/maralys-meta-demo
cd /opt/maralys-meta-demo
sudo -u maralys npm ci
sudo -u maralys npm run build
sudo -u maralys cp -r public .next/standalone/public
sudo -u maralys cp -r .next/static .next/standalone/.next/static
```

Because `next.config.ts` uses `output: "standalone"`, run `.next/standalone/server.js` directly with `node` rather than `next start`.

Create `/etc/systemd/system/maralys-meta-demo.service`:

```ini
[Unit]
Description=Maralys Meta Demo
After=network.target

[Service]
Type=simple
User=maralys
Group=maralys
WorkingDirectory=/opt/maralys-meta-demo/.next/standalone
Environment=NODE_ENV=production
Environment=NEXT_TELEMETRY_DISABLED=1
Environment=HOSTNAME=127.0.0.1
Environment=PORT=4175
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
```

Enable and verify:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now maralys-meta-demo
curl -fsS http://127.0.0.1:4175/en >/dev/null
```

Proxy `127.0.0.1:4175` through Caddy or Nginx with HTTPS.

## Local development

Verified on Node 26:

```bash
npm install
npm run dev
```

Open `http://localhost:3000` (redirects to `/en` or `/ru`).

## REST API

Files are processed in memory and never stored:

```bash
curl -X POST http://localhost:3000/api/v1/inspect -F file=@photo.jpg
curl -X POST http://localhost:3000/api/v1/clean -F file=@photo.jpg -o photo-clean.jpg
```

Response headers on `/clean`: `X-Maralys-Verified` (`true`/`false`) and `X-Maralys-Removed-Count`. Default limits in `src/app/api/v1/_shared.ts`: 4 MB max request body (`413`), 20 req/min per IP and 60 req/min global (`429`). Endpoint docs live at `/en/developers` and `/ru/developers` (linked as `API` in the header).

## Architecture

```text
browser (Web Worker pool)        REST (src/app/api/v1/{inspect,clean})
           \                        /
            v                      v
         @maralys/core  (packages/core)
  jpeg | png | webp | pdf | docx (magic-byte dispatch)
  inspect() / clean() / edit() + verification re-scan
                   |
                   v
  MetadataReport / CleanReceipt (versioned Zod schemas)
```

`packages/core` has no DOM or Next.js imports. Full design notes: [docs/spec.md](docs/spec.md).

## Checks and tests

```bash
npm run typecheck
npm run lint
npm test
```

Latest verified run (without optional `exiftool`, `qpdf`, or external camera fixtures):
- `@maralys/core`: `153 passed, 57 skipped` (210 total)
- `test/api`: `19 passed`

Optional real-camera fixtures can be downloaded with `packages/core/test/fixtures/fetch-external.sh` (not committed). When `exiftool` and `qpdf` are installed, oracle suites cross-check cleaned outputs against both tools.

## Limitations

- HEIC and unlisted formats are rejected.
- PDF cleaning rewrites the file while keeping pages intact; it invalidates digital signatures (surfaced in the report). Encrypted PDFs are rejected. Metadata inside attachments and embedded images is out of scope.
- DOCX author blanking does not remove accepted revision text from the document body.
- Minimal EXIF orientation stubs and ICC profiles are kept so images render correctly; both are disclosed in the receipt.

## Author, contacts, and license

Contacts and other projects are on the [GitHub profile](https://github.com/vrosk-z) and [portfolio](https://vrosk-z.github.io/). Licensed under [MIT](LICENSE).

Bundled data: GeoNames subset ([GeoNames](https://www.geonames.org/), CC BY 4.0), Natural Earth outlines ([Natural Earth](https://www.naturalearthdata.com/), public domain). Metadata parsing uses [ExifReader](https://github.com/mattiasw/ExifReader) (MPL-2.0).

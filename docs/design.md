# Maralys design language — extracted tokens

Source: live CSS of paste.maralys.com and share.maralys.com (fetched
2026-07-19). Both are Next.js App Router apps sharing one design system.
Dark theme is default (`<html data-theme="dark">`); light is a full sibling
theme via `[data-theme=light]`. Originals use hand-authored semantic CSS (no
Tailwind); we reproduce the same tokens through Tailwind 4 `@theme` — visual
parity is what matters, not the authoring method.

## Color tokens

| Token | Dark | Light |
|---|---|---|
| `--bg` | `#000` | `#f4f4f5` |
| `--surface` | `#09090a` | `#fff` |
| `--surface-2` | `#111113` | `#e9e9eb` |
| `--surface-3` | `#1a1a1d` | `#dedee1` |
| `--surface-hover` | `#202024` | `#d5d5d8` |
| `--text` | `#f4f4f5` | `#151519` |
| `--muted` | `#f4f4f599` | `#151519a3` |
| `--faint` | `#f4f4f557` | `#1515196b` |
| `--line` | `#1515191f` | `#d2d2d7` |
| `--line-strong` | `#15151938` | `#b9bbc3` |
| `--accent` | `#2f6bff` | `#0074e4` |
| `--accent-hover` | `#4d7cf4` | `#0869c6` |
| `--accent-soft` | `#2f6bff2e` | `#0074e41a` |
| `--accent-text` | `#fff` | `#fff` |
| `--accent-strong` | `#1f56df` | — |
| `--secondary` | `#f4f4f5` | — |
| `--secondary-text` | `#08080a` | — |
| `--secondary-hover` | `#dedee2` | — |
| `--success` | `#48d597` | `#188657` |
| `--warning` | `#f4c15d` | `#9a6800` |
| `--danger` | `#ff6868` | `#d63d3d` |
| `--code-bg` | `#030303` | — |
| `--code-surface` | `#080809` | — |
| `--code-text` | `#d9d9df` | — |

Notes: neutrals are a pure zinc ramp anchored on `#f4f4f5`/`#151519`; muted
text and hairlines are alpha-hex overlays of the anchors, not separate solids.
Accent is a single saturated cobalt blue (paste uses `#356df3`, share
`#2f6bff` — we take share's).

## Typography

- Sans: `"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI",
  sans-serif`
- Mono: `"JetBrains Mono", "SFMono-Regular", Consolas, monospace`
- No @font-face on the originals (system/named stacks). Weights: 400 body,
  500 headings/UI — hierarchy via size + 500, no heavy weights.

## Layout & shape

- Content column: `min(1280px, calc(100vw - 48px))`.
- Radius scale (share's formalized set): compact 10px, control 13–14px,
  card 17–20px, shell 22–28px, pill 999px, small 8px.
- Shadows: dark theme is flat (`--shadow: none`) with hairline borders; light
  theme uses soft wide low-opacity shadows (`0 24px 70px #1919201c`,
  panel `0 22px 54px #0f172a12`).
- Transitions: uniform ~150ms on background/color/transform; no scale-pops.
- Focus ring: `0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent)` —
  translucent accent halo, not a hard border.

## Components

- Buttons: primary = filled accent, white text, hover → `--accent-hover`;
  secondary = light surface `#f4f4f5` with near-black text; square
  icon-buttons in header.
- Inputs/cards: `--surface`/`--surface-2` fills, `--line` hairline borders,
  theme radius; elevation only in light theme.
- Header: brand wordmark + nav + icon actions incl. language switcher
  (Lucide `languages`). Substantial footer with link groups and stat callouts.
- Icons: Lucide throughout.

## Copy & i18n

- Tone: terse, benefit-first, technically confident. Precise feature nouns,
  no marketing fluff or exclamation hype.
- Primary locale Russian (`lang="ru"`), full English at `/en`, switcher in
  header. Both languages equally terse.

## Application to Meta

Adopt paste's core tokens + share's radius scale and shadow conventions.
Dark-first. Lucide icons. 150ms transitions. RU-default/EN.

Meta completes the unspecified light tokens with `--accent-strong: #005bb0`,
`--secondary: #151519`, `--secondary-text: #f4f4f5`,
`--secondary-hover: #26262b`, `--code-bg: #ececee`,
`--code-surface: #f7f7f8`, and `--code-text: #26262b`. For WCAG AA on
tinted status surfaces, Meta uses darker light-theme semantic colors:
`--success: #14754b`, `--warning: #875a00`, and `--danger: #bb2e2e`.
Essential control borders and focus rings are also stronger than the extracted
source values; decorative hairlines remain deliberately subtle.

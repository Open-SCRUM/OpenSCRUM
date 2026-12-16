# OpenSCRUM Brand Identity

**Creative North Star:** *"The Quiet Room, with a Moment"*  
**Tagline:** *Calm ceremonies. Clear verdicts.*

OpenSCRUM is an open-source, self-hostable workspace for running every SCRUM ceremony — planning poker, refinement, sprint reviews, retrospectives, health checks, daily stand-ups and capacity planning. Its visual identity carries the same architectural restraint as the product itself (`apps/web/DESIGN.md`): dark-first cool slate neutrals, 1px hairlines, gently squared corners, zero gamification, and one intentional moment of focus.

---

## The Mark: *Open Cadence*

The OpenSCRUM mark replaces the original plain `"OS"` initials tile with an ownable geometric symbol engineered on a `32 × 32` grid:

- **Outer silhouette (`O`):** A gently squared `24 × 24` frame (`R = 5.5`, stroke `4.2`, concentric inner radius `r = 1.3`) echoing OpenSCRUM's 6–8px UI corner grammar.
- **Internal path (`S`):** Two 180°-symmetrical open arches weave into an unmistakable `S` cadence, left open on opposite edges to express *open-source* and continuous iteration.
- **The Reveal Seam (45°):** A single crisp `45°` diagonal cut splits the centre bar at `(16, 16)` with a `3.1`-unit perpendicular negative-space channel — the geometric expression of cards turning into alignment to produce a clear verdict.
- **Single-colour & luminance-safe:** Pure flat 2-path vector geometry (`fill="currentColor"`). Inside the app, the glyph sits on any organisation's custom `--primary` accent and automatically switches between white and black ink via OpenSCRUM's WCAG luminance rule (`Y = 0.1791`), holding ≥ 4.5:1 contrast across all 177+ accent colours and down to `16 × 16` favicons.

---

## Colour System

Every colour aligns 1:1 with `apps/web/src/index.css` and `apps/web/DESIGN.md`.

### Neutral Ramp (Cool Blue-Grey, OKLCH Hue `265`)

| Token | Dark (Default) | Light | Role |
| --- | --- | --- | --- |
| `ground` | `oklch(0.17 0.007 265)` (`#0F1014`) | `oklch(0.982 0.002 265)` (`#F8F9FB`) | Page canvas |
| `panel` | `oklch(0.205 0.009 265)` (`#17181E`) | `oklch(1 0 0)` (`#FFFFFF`) | Cards, menus, dialogs |
| `raised` | `oklch(0.24 0.011 265)` (`#20222A`) | `oklch(0.958 0.004 265)` (`#EFF0F5`) | Active nav, secondary buttons |
| `hairline` | `oklch(0.29 0.013 265)` (`#2B2E38`) | `oklch(0.905 0.006 265)` (`#DCDFE8`) | 1px borders and dividers |
| `fg-muted` | `oklch(0.68 0.014 265)` | `oklch(0.5 0.014 265)` | Hints, metadata, breadcrumbs |
| `fg` | `oklch(0.94 0.005 265)` (`#ECEEF2`) | `oklch(0.2 0.012 265)` (`#14161D`) | Primary ink |

### Default Brand Accent & Ceremony Spectrum

- **Default Accent:** Indigo `#6366F1` — fills the standalone brand tile, primary CTAs, and default app workspace. Organisations may override `--brand` at runtime.
- **Ceremony Hues** (used strictly to identify meeting types and as the thin 2–4px architectural top edge on meeting bars and social banners):
  - **Planning:** `oklch(0.55 0.16 258)` (Blue)
  - **Refinement:** `oklch(0.54 0.19 295)` (Violet)
  - **Sprint Review:** `oklch(0.54 0.15 225)` (Cerulean)
  - **Retrospective:** `oklch(0.58 0.17 45)` (Orange)
  - **Health Check:** `oklch(0.55 0.2 325)` (Magenta)
  - **Stand-up:** `oklch(0.56 0.19 355)` (Pink)
  - **Capacity:** `oklch(0.53 0.09 195)` (Teal)
- **State colours** (Green, Amber, Red) are reserved exclusively for semantic state (agreed verdicts, warnings, errors/time-up) and never used decoratively in branding.

---

## Typography

- **Wordmark & UI:** `Geist Variable` (weight `600` Semibold, letter-spacing `-0.025em` for `OpenSCRUM`, `-0.02em` for display headlines). Exact capitalisation is always **`OpenSCRUM`**.
- **Figures & Technical Labels:** `Geist Mono Variable` with tabular numerals and slashed zero (`font-variant-numeric: tabular-nums slashed-zero`) for estimates, timers, counts and metadata.

---

## Usage Rules

- **Minimum sizes:** `16 × 16px` for favicons and micro-marks; `24 × 24px` (`size-6`) for the in-app header tile.
- **Clear space:** Maintain at least `25%` of the tile width as breathing room around lockups.
- **Do:** Use the pure monochrome `openscrum-mark.svg` on dark, light, or custom org-accent backgrounds; keep flat surfaces and 1px hairlines.
- **Don't:** Add gradients, drop shadows, or neon glows inside the mark; distort the 45° reveal angle; recolour the two halves in clashing colours; or add gamified decorations (confetti, playing card suits, mascots).

---

## Asset Inventory

| File | Purpose |
| --- | --- |
| `brand/openscrum-mark.svg` | Monochrome vector mark (`currentColor`, `32 × 32`) |
| `brand/openscrum-tile.svg` | Indigo rounded-square brand tile (`64 × 64`) |
| `brand/openscrum-tile-dark.svg` | Matte dark-slate tile with hairline border (`64 × 64`) |
| `brand/openscrum-icon-512.png` | High-resolution `512 × 512` PNG app icon |
| `brand/openscrum-lockup-dark.svg` | Horizontal lockup for dark backgrounds |
| `brand/openscrum-lockup-light.svg` | Horizontal lockup for light backgrounds |
| `brand/openscrum-og.svg` / `openscrum-og.png` | Open Graph / social preview card (`1200 × 630`) |
| `brand/brand-board.html` | Interactive 3 × 3 brand-kit presentation board |
| `apps/web/src/ui.tsx` | `<LogoMark />`, `<Logo />`, and `<Wordmark />` React components |
| `apps/web/public/favicon.{svg,ico}`, `apple-touch-icon.png`, `og-image.png` | Web app favicons, PWA icons & social preview |
| `docs/public/{favicon.svg,favicon.ico,logo.svg,logo-hero.svg,og-image.png}` | VitePress documentation icons, hero emblem & social preview |
| `packages/n8n-nodes-openscrum/.../openscrum.svg` | n8n integration node icons |

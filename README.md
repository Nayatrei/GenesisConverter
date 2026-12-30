Genesis Image Converter
=======================

Browser-based tool that converts images (PNG/JPG) and HTML snippets into multi-color SVG layers and 3D-printable models, optimized for Bambu Lab / Bambu Studio workflows.

Launch: https://editor.genesisframeworks.com/

Genesis ID is an optional account connection. Every converter remains available
without signing in. **Connect Genesis ID** uses central authorization-code SSO
(`https://id.genesisframeworks.com/login`) with S256 PKCE and an exact callback;
the app displays only tier and whole-Spark balances. Files loaded in a tool are
kept across the sign-in round trip, encrypted in this browser with a key that
stays in the tab (or the user is asked first), a cancelled
sign-in returns to the same page, and **Disconnect this device** makes the next
connection show the account chooser. See
[`docs/genesis-id-integration.md`](docs/genesis-id-integration.md) for the
gateway configuration, callback and error handling, work preservation, the
Agent-token workflow, and deployment checks.

## Tabs

The **Gothic Scroll Book** UI uses a closed cover on Home and parchment
chapters for the six tools. Desktop shows the shared tool navigation inline;
compact layouts use a keyboard-accessible Tools button. Each tool lays out its
own working surface: input, settings, and output stay in normal page flow,
and the shared company footer follows the workspace footer guide. See
[`docs/gothic-scroll-book.md`](docs/gothic-scroll-book.md).

The frontend is a client-side multi-tab app served by a lightweight Node transfer server. Every clean tool URL has a matching static entrypoint (`3d-obj.html`, `logo.html`, `raster.html`, `bulk.html`, `pdf.html`, and `annotate.html`). Those files share one synchronized app shell and select the active chapter from the URL. Run `npm run build` after changing the shell or tool assets to synchronize the entrypoints and cache version. Each chapter's content is an HTML partial in `modules/tabs/html/` driven by a controller in `modules/tabs/`:

- **Logo** — HTML or PNG input → color-layered SVG → Three.js 3D preview → OBJ / 3MF / STL export. Backing-plate and per-layer thickness controls for multi-filament AMS printing.
- **Bambu 3D** — Image tracing and color-layered models with an interactive print preview and separate Fit model and Fit bed views.
- **Raster** — Crop, rotate, adjust, and resize an image before JPG, PNG, WebP, or TGA export.
- **Bulk** — Choose photos or a folder, then **Download ZIP**. To resize first, tap **25%** or **50%**, or open **Custom size and format**. If the browser did not start the download, use **Download ZIP again** without repeating the conversion. Editing the set clears the previous ZIP.
- **PDF** — **Reduce Size** automatically measures a Flattened · Balanced copy as soon as one PDF is opened. Original size, measured copy size, and Download copy follow in one reading order; Standard and Image-only modes are optional. Other tasks combine and arrange pages, convert between images and PDF, and read scanned text. Processing runs on the device. Flattening may remove interactive elements; the source remains unchanged, and a smaller copy is not guaranteed.
- **Annotate** — Draw, add text and shapes, blur regions, and frame an image before export. Undo also restores a cleared drawing.

The six recipes in `/guides/` work without an account. **Try an example** loads local files through the real editors, including all five PDF tasks. Logo starts with an editable name. The photo and PDF routes load the 3D code only when switching to a maker tool. Browsers without a WebP encoder load a local worker and the vendored WebP encoder on demand (see [vendor/webp](vendor/webp/README.md)).

## 3D export formats

- **3MF** — Bambu Studio native; embeds per-layer colors via `<m:basematerials>`.
- **OBJ + MTL** — One ZIP. Unzip first and keep the model and material file together.
- **STL** — Per-layer binary STL files for manual filament assignment. Named `{image}_{thickness}mm_L{n}_{hex}.stl`.

STL and SVG layer sets download as one ZIP, or a direct file for a single layer. This avoids requiring the browser to allow several downloads per click. With flat artwork, the two 3D tools keep the original opaque colors when the fills explain at least 98% of visible pixels and fit the chosen layer count.

The 3D and Logo tabs build the 3MF in the browser. When the optional transfer API is available they can prepare a private 10-minute link; on a static host they download the same 3MF locally. A second trusted click opens Bambu Studio on macOS/Windows, with clear instructions to finish the import.

## Running locally

Run the included Node server to enable the optional direct-link handoff. Static hosting continues to work through the local-download fallback:

```bash
npm install
npm start
```

Open `http://127.0.0.1:4173/`. Serving the files as a static site still supports normal 3MF downloads, but direct Bambu Studio handoff will fall back to download-and-open because it needs the temporary transfer endpoint.

For local Genesis ID SSO, use a non-production gateway: its built-in
`LOCAL_SSO_CLIENTS` already allows the exact callback
`http://127.0.0.1:4173/auth/callback/`, and that callback's origin is added to
CORS automatically. Production allows only the official
`https://editor.genesisframeworks.com/auth/callback/`. No Firebase or SSO secret
is stored in this repository.

Tests use Playwright and start the same server:

```bash
npm install
npx playwright test
```

Set `PLAYWRIGHT_PORT` to run the suite on another port, for example
`PLAYWRIGHT_PORT=9531 npx playwright test`.

## Presets (SVG tab)

- 3D Print (Tinkercad Ready) — clean extrusion, minimal paths
- Smooth Curves — flowing, soft edges
- Sharp Details — preserves crisp edges
- High Contrast Silhouette — bold two-tone
- Multi-Color Detailed / Simple Colors — color-layer preservation

## Tips

- Use simple, high-contrast inputs for the cleanest prints.
- Limit colors to 2-4 for practical multi-filament printing.
- Backing plate (Logo tab) gives letters/graphics a solid foundation to sit on.

## Technical

- `imagetracer_v1.2.6.js` — raster-to-vector tracing
- Three.js — 3D preview and geometry (`modules/preview3d.js`)
- `modules/export3d.js` — OBJ / 3MF / STL generation (including in-browser ZIP for 3MF)
- `modules/layer-layout.js` — per-layer Z stacking, base/backing layer handling

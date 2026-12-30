# Gothic Scroll Book · Genesis Editor

Home shows the closed Codex cover with one contents list and no repeated
chapter showcase. Chapters 01–06 share a single open-book folio:
parchment, ink, a burgundy primary action, and a dark rail with thin brass rules.
Only Home includes large cover art. The approved `/icon-192.png` mascot stays
on the cover and in the header. Guides, Genesis ID, the company footer, and
the converter engines keep their existing behavior.

## Folio rules

- Product: six tools for preparing 3D prints, images, and documents on-device.
- Character: warm, exact, and editorial.
- World: an artisan's binding and working sheets.
- Moments: PDF's live size comparison and the Bambu build plate.
- Signature: chapter number above the heading; the existing top navigation
  switches chapters inside the tools. The footer is for company links.

The PDF compression page uses one reading order: source, live measured sizes,
download, and optional settings. The source shows the original byte count as
soon as the file is registered. The default remains Flattened · Balanced.
Larger results are labeled as such; the original is not modified. Extra
controls and warnings are disclosed under settings and About this copy.
The Bambu 3D canvas and the selected file replace the labelled example upon
import. The top navigation preserves browser history and in-app state.

Design reviews used Unslop for hierarchy, state, and material restraint, and
Apple Design for input, feedback, and motion. Unslop is by Damir Sokolovsky
(@heydamir), CC BY 4.0.

## Why the chapter layouts differ

| Chapter | Work area |
| --- | --- |
| Bambu 3D | Source strip and model-first canvas. Source, Print, Colors, and Export open one inspector at a time without moving the left rail. |
| Logo | The same model-first layout. Type edits the logo and contains printable presets and Advanced HTML; use Source to switch to an image. |
| Raster | A single image intake; an aspect-aware canvas and adjacent output/adjustment controls, stacked on mobile. |
| Bulk | Choose pictures or a folder, check and remove individual items, then save a named ZIP next to its size estimate. |
| PDF | One chooser per task; document order, ranges, and finishing stay editable. Combine offers a jump between selected pages and export settings without changing the document or opening the on-screen keyboard. |
| Annotate | On desktop, drawing tools and save buttons sit beside the canvas. Narrow screens get labeled tools above it and a shortcut to the save buttons below. |

The cover and Guides use tasks as well as tool names. Each starter example
goes through the real importer. Only ask about replacing the shared picture
after decoding succeeds and when there are edits to protect. Keep editing
is the safe default and cancelling also works with Escape.

Plain wheel and vertical touch inputs scroll the page over a 3D canvas.
3D gestures is explicit; the surrounding buttons also orbit and zoom without
enabling it. Escape exits gesture mode before it closes a settings panel.
Opening a tool moves keyboard focus to its title; closing it returns focus to
the same rail button. On desktop the rail and the single inspector stay beside
the viewer, with long settings scrolling within the inspector. Narrow screens
use a horizontal sticky rail and disclose the inspector below the viewer; no
settings panel covers the model. Closed controls are not in the tab order.

Only the destination intake handles a drop. OCR and other PDF file inputs
do not replace a Raster or Annotate image, and switching tools does not
discard that image or its undo history. Bulk continues to use Choose Folder.

## Artwork

- `assets/codex/scroll-book-cover.webp`: transparent, 1320 × 1179 leather,
  vellum, and brass art. Layer the existing mascot and HTML title over it.
- `assets/codex/foundry-example.webp`: 1440 × 720 example art for the empty Bambu
  source stage; it is not a model or a sample button.
- `assets/codex/foundry-slate.webp`: quiet 512 × 512 material for the cover stage and header.
- `assets/codex/folio-parchment.webp`: 768 × 768 warm ivory paper generated with built-in ImageGen from the user's PDF design as a visual reference.
- `assets/codex/folio-corner.svg`: hand-drawn brass corner linework, used only on the desktop rail.

The source stage reuses the existing file input, drop targets, and URL field.
After import, the actual canvas and its toolbar replace the decorative stage.
View original uses the same canvas area rather than creating a second preview
column. Print status, Update 3D, and Download AMS-ready 3MF follow the canvas.
Detailed AMS settings and alternate formats remain one click away on the rail.

## ImageGen prompts

### Parchment

> Use case: stylized-concept
> Asset type: quiet page material for a working browser tool's open book interior; this is a background texture, not a UI mockup.
> Reference (Image 1, style only): the pale warm vellum behind the dark text in the attached Editor PDF design. Do not reproduce the screenshot or any of its text, controls, layout, border or gold trim.
> Primary request: create a single square, straight-on, uniformly lit surface scan of warm ivory handmade book paper, very pale oatmeal and antique cream (around #f2e4ca, small local variation), with barely visible organic fine random fibers, delicate warm tonal mottling and subtle real material. Outer edges must look as light and evenly lit as the middle for use as a repeatable CSS background. Matte and readable behind ink text. No obvious repeating pattern, grid or digital noise. No vignette, dark stains, wrinkles, creases, borders, cut edges, folds, graphics, ornament, lettering, marks, UI, or watermarks. Crop edge to edge as continuous paper material.

## codex-cover

> Use case: product-mockup
> Asset type: transparent raster illustration for the Genesis Editor website's actual Gothic Scroll Book cover, a decorative image underneath real HTML logo and lettering.
> Subject: exactly one closed, slightly wide Gothic craftsman's codex, squarish 1.12:1 outer proportions, absolutely front-on and uncrooked, the spine running vertically on the left, narrow layered warm vellum page edges on the right and bottom. No other props. Fill 95 percent of canvas, all outer edges and corners fully inside frame. Silhouette clean on genuine alpha transparency; no ground plane, background, scenery, mock UI, hand, watermark or distant drop shadows. Rich tactile matte obsidian leather with quiet ink-blue shadows, shallow raised spine bands, antique rubbed gold fittings at all four corners, one very restrained ruled inset. A beautiful pointed Gothic lancet outline and subtle botanical filigree engraved into the leather in muted brass, placed in the upper third. Leave the entire middle-lower cover surface calm, blank, dark and matte from roughly 48% to 78% of height so real HTML title and subtitle can sit on it. Absolutely NO lettering, numerals, logo, emblem in that calm area, typography or signature anywhere on the art. No giant clasps or busy scrollwork. Straight aspect, no perspective skew or foreshortening, artist-book still life with beautiful balanced lighting, near-black leather reads clearly against charcoal. Transparent background required.

## foundry-example

> Use case: photorealistic-natural
> Asset type: landscape illustration for a maker app's empty 3D workspace, clearly labeled as an example print by HTML outside the image.
> Composition: 2:1 wide close-up on a dark charcoal gridded 3D printer build plate. One small physical 3-color FDM print, a shallow flat Gothic pointed-arch badge with a black base, one muted warm gold inset lancet rim and a cream three-petal relief inside. On the right half, from x=52% through 89%, attractive macro perspective reveals thin real 3D printing layer lines, plausible 3 mm physical height, sharp flat geometry; not a tall sculpture. Left 45% of the image is just the softly fading flat dark work surface and fine receding grid, naturally almost black, low contrast, deliberately empty for HTML import controls. Dark subdued slate and ivory highlights, workshop warmth on the right, no gold glow haze. High quality tactile product photography; edges of model entirely in frame. No text at all, no buttons, no interface, no printer brand, no logo, no hands or other objects, no religious symbols, no watermark.

## foundry-slate

> Use case: stylized-concept
> Asset type: quiet seamless-ish surface texture for a dark Gothic creative web app's surrounding chrome.
> An evenly lit front-facing photograph-like material scan of freshly burnished nearly black blue-charcoal slate, fine random slightly uneven micrograin with a few natural tiny flecks. Uniform local contrast and evenly dark across edges and center; subtle ink navy, no visible composition, no repeating scratches, no lighting hotspots, no vignette. Quiet architectural stone with detail only at close inspection. Fill entire square with the material. No scene, objects, corners, frames, decorative lines, text, web UI, grid, illustration, no alpha. Designed to be quiet behind real high contrast ivory labels; extra subdued.

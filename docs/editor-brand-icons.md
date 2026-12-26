# Editor brand icon source

The approved Editor icons come from the Genesis glass brand pack. The
canonical directory is
`BrandIdentity/assets/app-icons/genesis-glass-20261226/apps/editor`.

- `icon-512.png` is the 512px standard installation icon.
- Its SHA-256 is `9853f8a4acffd21d74cc005cb79eca2a0a67dc0756712094ee4fcdddd2828057`.
- The pack includes a seven-frame ICO, 16/32/48px PNG favicons, a 180px Apple
  touch icon, standard installation icons at 192/512/1024px and separate
  192/512px maskable icons.

To refresh the checked-in copies, run
`python scripts/generate-brand-icons.py <approved-apps/editor-directory>`.
The script copies the finished artwork from the pack. All ten files are
committed for use by the JavaScript build.

`npm run build` synchronizes all public page heads and the callback with the
same content-derived `brand-…` asset version and updates PWA references. The
shared header partial uses the mascot image with intrinsic dimensions and no
additional background, border, shadow or clipping radius. Its accessible link
name remains Genesis Editor home. Public Home, tools and guides share this
header; there is no separate current sidebar brand logo.

The Genesis Frameworks company-information footer is a different brand and
retains its existing corporate logo. Functional tool icons and illustrative
workspace content are not app-brand icons and remain unchanged.

Verification: `tests/brand-icons.spec.js`, existing site-chrome/entrypoint/cache
tests, and actual deployed desktop/mobile header inspection. Do not request a
new versioned asset URL before the deployment manifest announces the release:
that can populate CDN caches with a previous deployment's asset.

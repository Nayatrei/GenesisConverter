# WebP encoder (local fallback only)

The scalar WebP encoder, default parameters and license files are unmodified
files from the npm distribution `@jsquash/webp@1.5.0`. Only the files below
are shipped; no decoder, CDN, SIMD or feature-detect package is used.

- `codec/enc/webp_enc.js`, `codec/enc/webp_enc.wasm`, `meta.js`
- [Wrapper license](LICENSE) and [codec license](codec/LICENSE.codec.md)

Source: https://github.com/jamsinclair/jSquash/tree/main/packages/webp
Registry tarball integrity: `sha512-KggLoj2MnRSfIqTeKe1EmbljTX2vuV7mh79k89PCL1pyqiDULcPM1L47twxXt0hkb68F70bXiL31MxsuoZtKFw==`.

`modules/shared/webp-worker.js` runs these files in a local module worker
when the browser cannot export a real WebP. No picture is sent to the server.

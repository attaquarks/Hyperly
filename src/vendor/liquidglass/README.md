# Vendored `@ybouane/liquidglass`

- Source: `@ybouane/liquidglass@1.0.3` (https://www.npmjs.com/package/@ybouane/liquidglass)
- License: MIT (see `LICENSE`)
- `index.js` is an exact copy of the package's `dist/index.js`.
- `index.d.ts` is a minimal declaration for the API used by `OverlayGlass`.

## Why vendored

The upstream package's `postinstall` script runs `patch-package`, which fails
`npm install` in this repo. Vendoring the built ESM bundle avoids that script
and adds no npm dependency.

## Updating

1. Download the new `@ybouane/liquidglass` tarball (or install it in a scratch
   directory) and copy `package/dist/index.js` over `index.js` unchanged.
2. Update `index.d.ts` if the `GlassConfig` / `LiquidGlassOptions` API changed.
3. Update the version above and run `npx tsc --noEmit` + `npm run build`.

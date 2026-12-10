# Third-party notices

LoomCraft itself is released under the MIT License — see [`LICENSE`](./LICENSE).
This file lists the third-party components that are bundled with, or required
by, the project, together with their licenses.

## @resvg/resvg-js

- **Version**: 2.6.2
- **License**: MPL-2.0
- **Source**: <https://github.com/thx/resvg-js>
- **Used by**: `src/auth/slider-captcha.ts` — rasterises the slider captcha
  scene to PNG before it is sent to the browser.

It is loaded through `createRequire` and treated as optional. If the package —
or its prebuilt binary for the current platform — cannot be resolved, the
captcha falls back to inline SVG and logs a warning at startup; nothing else in
the project depends on it.

MPL-2.0 is file-level copyleft: it covers the MPL-licensed files themselves.
LoomCraft consumes the package as an unmodified dependency, so this project's
MIT license is unaffected. If you modify the package's own files, your changes
to those files must be published under MPL-2.0.

The package ships prebuilt binaries as optional per-platform dependencies
(`@resvg/resvg-js-darwin-arm64`, `@resvg/resvg-js-linux-x64-gnu`,
`@resvg/resvg-js-win32-x64-msvc`, and others), each distributed under the same
license.

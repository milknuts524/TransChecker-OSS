# Third-party notices

The MIT license in this repository applies to TransChecker source and documentation. Dependencies retain their respective licenses. Install dependencies with `npm ci`; their source is not vendored in this repository.

| Component | Version | License | Source |
| --- | --- | --- | --- |
| jsQR | 1.4.0 | Apache-2.0 | https://github.com/cozmo/jsQR |
| qrcode-generator | 1.4.4 | MIT | https://github.com/kazuhikoarase/qrcode-generator |
| playwright-core (development only) | 1.65.1 | Apache-2.0 | https://github.com/microsoft/playwright |

jsQR: copyright its contributors; see `node_modules/jsqr/LICENSE` after installation. qrcode-generator: copyright (c) 2009 Kazuhiko Arase; its source header and README specify the MIT license. Playwright includes its license and third-party notices in the installed package. Node.js is a separately installed runtime and retains its own license; no runtime binaries are shipped here.

When redistributing a bundle, preserve the licenses and applicable notices for each bundled dependency. No institutional endorsement is asserted.

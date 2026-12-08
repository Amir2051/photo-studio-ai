# Third-party manual editing libraries

The editor currently uses three focused browser-side libraries as supporting tools. They are not treated as separate editing documents; integrating their operations into the shared project model is part of the next engineering milestone.

| Package     | Purpose                                       | License | Notes                                              |
| ----------- | --------------------------------------------- | ------- | -------------------------------------------------- |
| `fabric`    | Canvas objects, text, drawing and compositing | MIT     | Include the upstream copyright and license notice. |
| `pixi.js`   | GPU-accelerated preview and color adjustments | MIT     | No remote API or account required.                 |
| `cropperjs` | Interactive crop, rotate and zoom             | MIT     | Uses the 1.x API.                                  |

`webgl-media-editor` was removed because it is AGPL-3.0-only and its isolated workflow flattened edits into a new base image, resetting the main editor history. PixiJS remains the limited GPU color-adjustment path; it is not claimed to replace the removed package's complete filter set. Evaluate any future effects library for license compatibility, maintenance, bundle size, and whether it can operate on the shared document without flattening it.

All current processing is performed in the user's browser. Browser GPU availability and performance vary by device.

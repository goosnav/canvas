# Goosnav Canvas

A public, persistent 3000 × 3000 pixel canvas with the window chrome, font, and cursors from Goosnav Paint. The small goose pond at the center is editable down to its last pixel.

Drawing mode starts with 128 changed pixels per 60 seconds. Tap with Pencil for a single pixel or drag for a fine line. Pen has a three-pixel-wide tip, Spray scatters dots while held, and Eraser paints white. Each changed pixel costs one, including erasures.

In Classic mode, choose a swatch and double-click or double-tap a pixel to paint. Toggle **Single click** in the toolbar to place one pixel as soon as you press. Select **Pan** to move without painting. Drag to pan, scroll or pinch to zoom, or drag the viewport in the lower-right Navigator. Its zoom slider and **Fit** button let you move between individual pixels and the whole sheet. With the canvas focused, the arrow keys select a cell and Enter places the pixel.

**Queue** shows a green center marker. Tap the board or use the arrow keys to reposition it, then choose **Use this center** to draw a transparent sketch up to 256 × 256 or choose a full-resolution image and fit it within 256 × 256 pixels or smaller custom bounds. Imports keep their aspect ratio and use palette dithering. Jobs draw in order using the same pixel allowance as the tools. Cancel any job from its progress bar. Refreshing or closing the tab discards unfinished work. A reconnect resumes from the current board while the tab stays open.

## Run locally

Use Node.js 22.12 or later.

```sh
npm ci
npm run dev
```

Open the local address Wrangler prints. It saves development artwork in `.wrangler/state`. Run `npm test` to check synchronization, simultaneous writes, cooldown expiry, and storage after a Worker restart in an isolated temporary board.

## Publish on Cloudflare

From the checkout, sign in to the target Workers Free account and deploy.

```sh
npx wrangler login
npm run deploy
```

Wrangler publishes the static site, Worker, and SQLite-backed Durable Object together and prints its public workers.dev address. Keep the Worker name, object binding, class, and board name stable when redeploying. Production has its own artwork, independent of the local board.

One named Durable Object serializes placements for the whole site. It stores changed rows and each active cooldown in SQLite, then broadcasts each saved pixel over hibernating WebSockets. Reconnecting clients receive a fresh snapshot. The starter artwork and palette indices define the initial board and should remain stable across deployments.

Visitors draw anonymously. Each browser profile has a shared drawing or placement budget. Tabs in the same profile share an allowance through a first-party cookie. Visitors who block cookies use the public IP allowance. The first change starts the window, and all slots refill together at expiry. Selecting the existing color costs no turn.

## Admin controls

On the Worker serving the canvas, open **Settings → Variables and Secrets → Add**, select **Secret**, and name it `CANVAS_ADMIN_KEY`. Set the value to a long, randomly generated password dedicated to Canvas and deploy the secret. For local development use the same name in an ignored `.dev.vars` file. Public drawing works with the secret unset.

Click **Admin** beside **Live** and enter the secret. Choose Drawing tools or Classic. Each mode remembers its own budget and refill interval. Existing boards start in Drawing mode and keep their previous limits under Classic (7 every 27 seconds on a new board). Set pixels per turn (1–1000), seconds per turn (1–3600), and whether browsers on the same public IP share a countdown. Shared IP mode also groups devices behind the same public address. Save to apply the rules to connected editors immediately. A changed rule starts a fresh allowance for everyone and preserves the artwork. Saving identical values preserves active countdowns.

Rules persist in the board's SQLite storage. Before the first change, `PIXEL_RATE_LIMIT` supplies the initial mode. The admin key stays in tab memory until logout or reload. Rotating or removing the Worker secret revokes the previous key.

Workers Free supports this storage and WebSocket configuration. Traffic above the account's free allowances can temporarily interrupt service. See [Cloudflare's Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

### Timelapse and canvas history

Open **Admin → Timelapse & history** to preview a saved canvas, play the recording, or export a 1080 × 1080 MP4 at six captures per second. The optional blue Times New Roman timestamp in the lower-right corner shows each capture’s actual UTC date and time, including milliseconds.

The board saves its first full-resolution capture when it opens after deployment. It then captures every 15 minutes, even with no visitors connected. Set the interval to 1–1440 minutes, pause or resume the schedule, or use **Capture now**. Captures share unchanged scanlines in the existing Durable Object database. History grows with edits and remains subject to the account’s storage allowance.

**Restore selected**, **Upload image**, and **Clear canvas** replace the public board and reconnect viewers. Uploads fit proportionally within 3000 × 3000 pixels, centered on white and mapped to the canvas palette. History keeps a restore point immediately before and after each replacement. Playback and MP4 export use the scheduled and manual captures.

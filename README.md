# Darkroom

A static, **fully client-side** converter for HEIC/HEIF photos and HEVC video.
Targets are editor-native: PNG/JPEG for Photoshop, ProRes / DNxHR / H.264 for
Premiere, After Effects, Resolve, etc.

File bytes never leave the browser tab. There is no backend, no upload, no
account, no analytics. Decoding/encoding runs in WebAssembly on the user's
machine.

- **Images** — [`heic-to`](https://github.com/hoppergee/heic-to) (current libheif → WASM; decodes iOS 18+ HEICs that the older `heic2any` rejected)
- **Video** — [`ffmpeg.wasm`](https://github.com/ffmpegwasm/ffmpeg.wasm) (multithread core)
- **Isolation** — [`mini-coi`](https://github.com/WebReflection/mini-coi) service worker, so `SharedArrayBuffer` works on GitHub Pages

## Deploy to GitHub Pages

1. Create a repo and add these files at its root:
   `index.html`, `styles.css`, `app.js`, `mini-coi.js`, `README.md`.
2. Push to `main`.
3. **Settings → Pages →** Source: *Deploy from a branch*, Branch: `main` / `root`.
4. Open `https://<user>.github.io/<repo>/`.

First visit registers the service worker and reloads once (that's `mini-coi`
installing the COOP/COEP headers Pages can't set itself). The status badge
should then read **on-device · isolated**. Video conversion only works once it
does — images work regardless.

Local testing must be over `http://localhost` or HTTPS (service workers won't
register from `file://`):

```sh
python3 -m http.server 8080   # then visit http://localhost:8080
```

## Privacy

The only network traffic is fetching the conversion engines from jsDelivr the
first time. jsDelivr sees the requesting IP — never any file content. To
eliminate even that:

1. `npm i @ffmpeg/ffmpeg @ffmpeg/util @ffmpeg/core-mt heic-to`
2. Copy the relevant `dist/` files into a local `vendor/` folder.
3. Repoint the `<script>` tag, the import map, and the `core-mt` `base` URL in
   `app.js` at `./vendor/...`.

Everything then loads same-origin and the app makes zero third-party requests.

## Limits

- **Bit depth** — browser canvas is 8-bit, so PNG/JPEG output is 8-bit. For
  16-bit TIFF, HDR, or gain-map preservation, use desktop `ffmpeg`/ImageMagick.
- **Video memory** — `ffmpeg.wasm` holds input, output, and working buffers in
  a WASM heap (~2–4 GB ceiling). Clips beyond ~1 GB may fail; split them or
  transcode on the desktop.
- **Codecs** — ProRes and DNxHR are produced by ffmpeg's built-in encoders.
  H.264 output needs `libx264` in the core build (present in the default
  core-mt); if it's absent, that one target will error while the others work.
- **HDR HEVC** (HLG/PQ) is not tone-mapped — transfer characteristics pass
  through untouched.

## License

Your code is yours. Bundled/loaded dependencies retain their own licenses
(heic-to MIT over libheif LGPL, ffmpeg.wasm MIT wrapper over LGPL/GPL core, mini-coi MIT).
ProRes is an Apple format; check your own distribution obligations if relevant.

# Three.js + Vite + pnpm Starter

A minimal Three.js project with a Vite dev server and an HTML overlay UI pattern.

## Setup

```bash
pnpm install
pnpm dev       # start dev server at http://localhost:5173
pnpm build     # production build → dist/
pnpm preview   # preview the production build locally
```

## Structure

```
├── index.html        # Entry point — canvas + HTML UI overlay
├── src/
│   └── main.js       # Three.js scene, game loop, UI wiring
├── vite.config.js
└── package.json
```

## HTML Overlay UI pattern

The canvas fills the full viewport at `position: fixed`. A sibling `#ui` div
sits on top with `pointer-events: none` so mouse events pass through to the
canvas by default. Set `pointer-events: auto` on any UI element that needs
to be interactive (buttons, sliders, etc.).

## Packaging for Steam (NW.js)

1. `pnpm build` — outputs static files to `dist/`
2. Copy `dist/` contents into your NW.js app folder
3. Add an `nw.js`-compatible `package.json` pointing `"main"` at `index.html`
4. Package with `nw-builder` and upload to Steamworks

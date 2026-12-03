# Carbon for designers: two landing page directions

Two design options for a designer-focused Carbon landing page, built around the Design workspace (same copy, same Carbon assets, different style). They share the hero and the closing sections; only the dark middle differs.

- **Option A, Figma style** (`/figma-style`): agent cursors select, clear and draw the real canvas prototype; agents retype the copy and bring in the screen-size board; feature cards (point and say, DESIGN.md, resizing); design notes as comments on the page grid with each writer's cursor; the FAQ as pinned questions on the workspace's parts.
- **Option B, Apple style** (`/apple-style`): the prototype pane loads in behind "Design with agents"; a word-by-word statement; a tall canvas of screen sizes with the token lines filling as you scroll; the figures in one full-width sentence; one quote at a time; a highlights carousel; the FAQ as a bento of tiles that swipe across a canvas to each answer.

## Viewing

Start the marketing site:

```bash
cd apps/web
pnpm dev
```

Open `/figma-style` and `/apple-style` on that server. Both pages and their demo assets live in `apps/web/public/design-proposals/carbon-for-designers/`.

## Notes

- `demos/` contains the Design workspace board, switch, and Theme tab. `vendor/canvas-demo.js` bundles the site's `CanvasPreview` for both pages. See [the build notes](vendor/canvas-demo.BUILD.md).
- The headline face is Neue Montreal, which isn't included (licensed font). The pages use it if it's installed and otherwise fall back to Helvetica Neue / Arial.
- The testimonials (other than one) and the figures are the design workspace page's illustrative samples.

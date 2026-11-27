# Graph view: notes

What we looked at before writing our own graph view (2026-11-27). Only behavior and setting names were
observed; no code, shaders, icons or assets from any other app were copied. The implementation in
`src/renderer/graph.js` is new.

## Reference behavior (Obsidian 1.15.1, observed with REA string search of the installed app bundle)

- Renders on a GPU canvas (PIXI), force layout.
- Filters: search, `showTags`, `showAttachments`, `hideUnresolved` ("Existing files only"), `showOrphans` ("Orphans").
- Groups: `colorGroups` ("Groups", "New group"), color per query.
- Display: `showArrow` ("Arrows"), `textFadeMultiplier` ("Text fade threshold"), `nodeSizeMultiplier` ("Node size"),
  `lineSizeMultiplier` ("Link thickness"), "Animate" (timelapse).
- Forces: `centerStrength`, `repelStrength`, `linkStrength`, `linkDistance`.
- Local graph: `localJumps` ("Depth"), `localBacklinks`, `localForelinks`, `localInterlinks` ("Neighbor links").
- Hover highlights a node and its neighbors; click opens the note; wheel zooms; drag pans or moves a node.

## What Wiki Agent does

- Nodes: `wiki/**/*.md`. Edges: `[[links]]` that resolve to a page (undirected, deduplicated).
- Color by top folder under `wiki/` (legend chips hide or show a folder). Size grows with link count.
- Neural look: glowing neurons (hubs brighter and wider), thin translucent curved synapses, a deep navy field.
  Hovering lights the neighbors and sends pulses along the edges; `prefers-reduced-motion` turns the
  pulses and breathing off and shows a still ring instead.
- Search filter, orphan toggle, wheel zoom at the cursor, drag to pan, drag a node, double-click or 맞추기 to fit,
  click to open the page.

## Libraries

- d3-force 3.0.x with d3-dispatch, d3-quadtree, d3-timer (ISC license, Mike Bostock). Minified UMD builds are
  copied to `src/renderer/vendor/` with their license headers.

// Graph view: wiki pages as nodes, [[links]] as edges. Force layout from d3-force (ISC), drawn on a
// canvas so a few hundred nodes stay smooth. Written for this app; no code taken from other graph views.
(() => {
  const PALETTE = ['#e18b6b', '#61afef', '#4eba65', '#c678dd', '#e5c07b', '#56b6c2', '#ff6b80', '#b1b9f9', '#d19a66', '#98c379', '#be5046', '#a9b1d6'];
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  let canvas, ctx, sim, data, onOpen;
  let all = [], edges = [], shown = [], shownEdges = [];
  let view = { x: 0, y: 0, k: 1 };
  let hover = null, pinned = null, drag = null, raf = 0, dirty = true;   // pinned: the page open beside the graph
  let query = '', showOrphans = true;
  const hiddenGroups = new Set();
  const groupColor = new Map();

  const radius = n => 2.5 + Math.sqrt(n.deg) * 2.1;
  const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });

  function setup(el) {
    canvas = el; ctx = canvas.getContext('2d');
    new ResizeObserver(() => { resize(); dirty = true; }).observe(canvas);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', () => { if (!drag) { hover = null; dirty = true; } });
    canvas.addEventListener('dblclick', () => fit());
  }

  function resize() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
  }

  function load(graph, open) {
    onOpen = open;
    const old = new Map(all.map(n => [n.id, n]));
    data = graph;
    groupColor.clear();
    [...new Set(graph.nodes.map(n => n.group))].sort().forEach((g, i) => groupColor.set(g, PALETTE[i % PALETTE.length]));
    all = graph.nodes.map(n => Object.assign(old.get(n.id) || {}, n, { deg: 0, nb: new Set() }));
    const byId = new Map(all.map(n => [n.id, n]));
    edges = graph.links.map(l => ({ source: byId.get(l.source), target: byId.get(l.target) })).filter(e => e.source && e.target);
    for (const e of edges) { e.source.deg++; e.target.deg++; e.source.nb.add(e.target); e.target.nb.add(e.source); }
    const fresh = !old.size;
    hiddenGroups.clear(); query = ''; showOrphans = true;
    applyFilter(fresh);
    if (fresh) { sim.tick(200); fit(); sim.alpha(0.15).restart(); }
    return { groups: [...groupColor.entries()], nodes: all.length, links: edges.length, orphans: all.filter(n => !n.deg).length };
  }

  function visible(n) {
    if (hiddenGroups.has(n.group)) return false;
    if (!showOrphans && !n.deg) return false;
    if (query && !n.id.toLowerCase().includes(query)) return false;
    return true;
  }

  function applyFilter(fresh) {
    shown = all.filter(visible);
    const on = new Set(shown);
    shownEdges = edges.filter(e => on.has(e.source) && on.has(e.target));
    if (sim) sim.stop();
    const F = window.d3;
    sim = F.forceSimulation(shown)
      .force('link', F.forceLink(shownEdges).distance(e => 40 + 6 * Math.sqrt(Math.min(e.source.deg, e.target.deg))).strength(0.3))
      .force('charge', F.forceManyBody().strength(n => -90 - 40 * Math.sqrt(n.deg)).distanceMax(600))
      .force('x', F.forceX(0).strength(n => n.deg ? 0.03 : 0.09))
      .force('y', F.forceY(0).strength(n => n.deg ? 0.03 : 0.09))
      .force('collide', F.forceCollide(n => radius(n) + 2))
      .alpha(fresh ? 1 : 0.4)
      .on('tick', () => { dirty = true; });
    if (fresh) sim.stop();
    else sim.restart();
    hover = null; dirty = true;
  }

  function fit() {
    if (!shown.length) return;
    const r = canvas.getBoundingClientRect();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of shown) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
    const k = Math.min(2.5, 0.88 * Math.min(r.width / Math.max(80, x1 - x0), r.height / Math.max(80, y1 - y0)));
    view = { k, x: r.width / 2 - k * (x0 + x1) / 2, y: r.height / 2 - k * (y0 + y1) / 2 };
    dirty = true;
  }

  function pick(sx, sy) {
    const p = toWorld(sx, sy);
    let best = null, bd = Infinity;
    for (const n of shown) {
      const d = Math.hypot(n.x - p.x, n.y - p.y), hit = radius(n) + 4 / view.k;
      if (d < hit && d < bd) { best = n; bd = d; }
    }
    return best;
  }

  const local = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  function onWheel(e) {
    e.preventDefault();
    const p = local(e), k = Math.min(8, Math.max(0.1, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = p.x - (p.x - view.x) * (k / view.k); view.y = p.y - (p.y - view.y) * (k / view.k); view.k = k;
    dirty = true;
  }

  function onDown(e) {
    const p = local(e), n = pick(p.x, p.y);
    canvas.setPointerCapture(e.pointerId);
    drag = { node: n, sx: p.x, sy: p.y, vx: view.x, vy: view.y, moved: false };
    if (n) { n.fx = n.x; n.fy = n.y; sim.alphaTarget(0.25).restart(); }
  }

  function onMove(e) {
    const p = local(e);
    if (drag) {
      if (Math.hypot(p.x - drag.sx, p.y - drag.sy) > 3) drag.moved = true;
      if (drag.node) { const w = toWorld(p.x, p.y); drag.node.fx = w.x; drag.node.fy = w.y; }
      else { view.x = drag.vx + p.x - drag.sx; view.y = drag.vy + p.y - drag.sy; }
      dirty = true; return;
    }
    const n = pick(p.x, p.y);
    if (n !== hover) { hover = n; canvas.style.cursor = n ? 'pointer' : 'grab'; dirty = true; }
  }

  function onUp(e) {
    const d = drag; drag = null;
    if (!d) return;
    if (d.node) { d.node.fx = d.node.fy = null; sim.alphaTarget(0); }
    if (!d.moved && d.node && onOpen) onOpen(`wiki/${d.node.id}.md`);
    onMove(e);
  }

  // Neural look: each node is a soft glowing neuron (a cached radial sprite per color), edges are thin
  // translucent curves like synapses, and hovering sends pulses out along the edges to the neighbors.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const sprites = new Map();
  function sprite(color) {
    if (sprites.has(color)) return sprites.get(color);
    const S = 64, c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'), grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    grd.addColorStop(0, color + 'cc'); grd.addColorStop(0.25, color + '55'); grd.addColorStop(1, color + '00');
    g.fillStyle = grd; g.fillRect(0, 0, S, S);
    sprites.set(color, c); return c;
  }
  // Each synapse bends its own way: side and depth come from a hash of its two ids, so the layout is
  // the same every time. Short edges stay almost straight, long ones curve a little.
  const bendOf = e => {
    let h = 2166136261;
    for (const c of e.source.id + '\u0000' + e.target.id) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    h >>>= 0;
    return (h & 1 ? 1 : -1) * (0.04 + ((h >>> 1) % 1000) / 1000 * 0.12);
  };
  const ctrl = e => {
    const dx = e.target.x - e.source.x, dy = e.target.y - e.source.y;
    const b = (e.bend ??= bendOf(e)) * Math.min(1, Math.max(0, (Math.hypot(dx, dy) - 25) / 140));
    return { x: (e.source.x + e.target.x) / 2 - dy * b, y: (e.source.y + e.target.y) / 2 + dx * b };
  };
  const bez = (a, c, b, t) => ({ x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y });
  let hoverAt = 0;

  function draw(now) {
    raf = requestAnimationFrame(draw);
    if (!canvas || canvas.offsetParent === null) return;
    const still = reduceMotion.matches;
    if (!dirty && (still || !shown.length)) return;   // without reduced motion the neurons breathe, so keep drawing
    dirty = false;
    const dpr = window.devicePixelRatio || 1, W = canvas.width, H = canvas.height;
    const ink = css('--ink') || '#e6e6e6', dim = css('--dim') || '#999';
    const bg0 = css('--graph-bg') || '#070b16', bg1 = css('--graph-bg-glow') || '#121a33';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    const vg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 1.6);
    vg.addColorStop(0, bg1); vg.addColorStop(1, bg0);
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);

    const focus = hover || pinned;
    if (focus && focus !== draw.lastFocus) hoverAt = now;
    draw.lastFocus = focus;
    const lit = focus ? new Set([focus, ...focus.nb]) : null;
    const t = (now || 0) / 1000;

    // synapses
    ctx.lineWidth = 0.8 / view.k;
    for (const e of shownEdges) {
      const on = lit && (e.source === focus || e.target === focus);
      ctx.globalAlpha = on ? 0.85 : lit ? 0.05 : 0.16;
      ctx.strokeStyle = on ? groupColor.get(focus.group) : '#8fa3d9';
      const c = ctrl(e);
      ctx.beginPath(); ctx.moveTo(e.source.x, e.source.y); ctx.quadraticCurveTo(c.x, c.y, e.target.x, e.target.y); ctx.stroke();
    }

    // neurons: glow (additive) then a bright core; hubs glow wider and brighter
    ctx.globalCompositeOperation = 'lighter';
    for (const n of shown) {
      const r = radius(n), hub = Math.min(1, n.deg / 14);
      const breathe = still ? 1 : 1 + 0.08 * Math.sin(t * 1.3 + n.x * 0.05 + n.y * 0.03);
      const g = r * (3 + hub * 2.5) * breathe;
      ctx.globalAlpha = (lit ? (lit.has(n) ? 1 : 0.12) : 0.45 + 0.5 * hub) * (n.deg ? 1 : 0.5);
      ctx.drawImage(sprite(n.deg ? groupColor.get(n.group) : '#6b7896'), n.x - g, n.y - g, g * 2, g * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const n of shown) {
      ctx.globalAlpha = lit && !lit.has(n) ? 0.2 : 1;
      ctx.fillStyle = n.deg ? groupColor.get(n.group) : '#6b7896';
      ctx.beginPath(); ctx.arc(n.x, n.y, radius(n) * 0.62, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha *= 0.55 + 0.45 * Math.min(1, n.deg / 10);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(n.x, n.y, radius(n) * 0.25, 0, Math.PI * 2); ctx.fill();
    }

    // signal: pulses run from the hovered neuron out to each neighbor, over and over
    if (focus && !still) {
      ctx.globalCompositeOperation = 'lighter';
      const col = groupColor.get(focus.group), spr = sprite(col);
      const phase = ((now - hoverAt) / 900) % 1;
      for (const e of shownEdges) {
        if (e.source !== focus && e.target !== focus) continue;
        const a = focus, b = e.source === focus ? e.target : e.source, c = ctrl(e);
        for (const off of [0, 0.5]) {
          const p = bez(a, c, b, (phase + off) % 1), s = 7 / Math.sqrt(view.k);
          ctx.globalAlpha = 0.9; ctx.drawImage(spr, p.x - s, p.y - s, s * 2, s * 2);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      dirty = true;
    } else if (focus) {
      // reduced motion: a still ring instead of moving pulses
      ctx.globalAlpha = 0.8; ctx.strokeStyle = groupColor.get(focus.group); ctx.lineWidth = 1.5 / view.k;
      ctx.beginPath(); ctx.arc(focus.x, focus.y, radius(focus) * 2.2, 0, Math.PI * 2); ctx.stroke();
    }

    // labels: hubs always, everything once zoomed in, and the hovered neighborhood
    const fs = 11 / view.k;
    ctx.font = `${fs}px ${css('--ui') || 'system-ui'}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const n of shown) {
      const show = lit ? (n === focus || (lit.has(n) && (lit.size <= 24 || n.deg >= 3 || view.k > 1.6))) : (view.k > 1.3 || n.deg >= 8 || (query && shown.length < 40));
      if (!show) continue;
      ctx.globalAlpha = lit ? 1 : Math.min(0.9, 0.45 + view.k * 0.3);
      ctx.fillStyle = n === focus ? ink : dim;
      ctx.fillText(n.label, n.x, n.y + radius(n) + 3 / view.k);
    }
    ctx.globalAlpha = 1;
  }

  // glide the view so a node sits in the middle, zoom unchanged
  function panTo(n) {
    const r = canvas.getBoundingClientRect(), tx = r.width / 2 - n.x * view.k, ty = r.height / 2 - n.y * view.k;
    if (reduceMotion.matches) { view.x = tx; view.y = ty; dirty = true; return; }
    const x0 = view.x, y0 = view.y, t0 = performance.now();
    const step = now => {
      const t = Math.min(1, (now - t0) / 250), e = 1 - (1 - t) ** 3;
      view.x = x0 + (tx - x0) * e; view.y = y0 + (ty - y0) * e; dirty = true;
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  window.GraphView = {
    mount(el) { if (!canvas) { setup(el); resize(); } if (!raf) draw(); },
    load,
    fit,
    // centre on one page and light up its neighbours, used when coming back from that page
    focus(id) {
      const n = all.find(x => x.id === id); if (!n || n.x == null) return false;
      const r = canvas.getBoundingClientRect();
      view.k = Math.max(view.k, 1.4); view.x = r.width / 2 - n.x * view.k; view.y = r.height / 2 - n.y * view.k;
      hover = n; dirty = true; return true;
    },
    // keep one page lit while the pointer is elsewhere (split mode); null clears it
    select(id, centre) {
      const n = id == null ? null : all.find(x => x.id === id);
      pinned = n || null; dirty = true;
      if (n && centre && canvas && n.x != null) panTo(n);
      return !!n;
    },
    selected: () => pinned?.id ?? null,
    setQuery(q) { query = q.trim().toLowerCase(); applyFilter(false); },
    setOrphans(on) { showOrphans = on; applyFilter(false); },
    toggleGroup(g) { hiddenGroups.has(g) ? hiddenGroups.delete(g) : hiddenGroups.add(g); applyFilter(false); return !hiddenGroups.has(g); },
    stop() { if (sim) sim.stop(); cancelAnimationFrame(raf); raf = 0; },
    count: () => ({ shown: shown.length, edges: shownEdges.length }),
    // where the most connected visible page sits on screen (page coordinates), for tests and demos
    topHub() { const n = shown.reduce((a, b) => (b.deg > (a?.deg ?? -1) ? b : a), null); if (!n) return null; const r = canvas.getBoundingClientRect(); return { id: n.id, x: r.left + view.x + n.x * view.k, y: r.top + view.y + n.y * view.k }; }
  };
})();

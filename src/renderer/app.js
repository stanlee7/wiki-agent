const $ = (s, el = document) => el.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

let cfg = null;
let root = null;
let tree = null;
let current = null;      // { path, text, backlinks, type }
let editing = false;
let overlay = null;
let lastLint = null;
let fromGraph = null;      // page opened from the graph, so the doc view can go back to it
let graphSide = false;     // graph shown beside the page (split mode) rather than over everything
let graphPicked = null;    // page just clicked in the side graph, which needs no re-centring
let agentBusy = false;
const colors = {};

/* ---------- tree ---------- */

// Folded folders by key ('raw', 'wiki', 'wiki/결정'), remembered across launches.
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const folded = new Set(store.get('wa.folded', []));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Open or shut one folder body; only a click animates, a re-render just sets the state.
function setFold(head, body, open, animate) {
  head.classList.toggle('open', open);
  body.classList.toggle('shut', !open);
  if (!animate || reduceMotion.matches) { body.style.height = open ? '' : '0px'; return; }
  const h = body.scrollHeight;
  body.style.height = open ? '0px' : h + 'px';
  body.offsetHeight;
  body.style.height = open ? h + 'px' : '0px';
  body.addEventListener('transitionend', () => { if (!body.classList.contains('shut')) body.style.height = ''; }, { once: true });
}

function foldable(parent, key, head) {
  const body = el('div', 'fold');
  head.classList.add('fh');
  head.prepend(el('span', 'tw', '▸'));
  head.dataset.fold = key;
  head.onclick = () => {
    const open = folded.has(key);
    open ? folded.delete(key) : folded.add(key);
    store.set('wa.folded', [...folded]);
    setFold(head, body, open, true);
  };
  parent.append(head, body);
  setFold(head, body, !folded.has(key), false);
  return body;
}

// Opening a file unfolds the folders it sits in, so the selection is never hidden.
function unfoldFor(path) {
  const parts = path.split('/');
  let changed = false;
  for (let i = 1; i < parts.length; i++) { const k = parts.slice(0, i).join('/'); if (folded.delete(k)) changed = true; }
  if (changed) store.set('wa.folded', [...folded]);
}

function renderTree() {
  const box = $('#tree');
  box.textContent = '';
  if (!tree) { box.appendChild(el('div', 'empty', '폴더를 연결하면 raw/, wiki/, _schema.md 가 만들어져요.')); return; }
  const pending = new Set(tree.pending || []);
  const group = (key, title, hint) => { const d = el('div', 'grp'); d.append(el('b', null, title), ' ', el('span', 'dim', hint)); return foldable(box, key, d); };
  const item = (parent, f, label, cls) => {
    const d = el('div', `item ${cls || ''}`);
    d.textContent = label;
    d.dataset.path = f.path;
    if (current && current.path === f.path) d.classList.add('sel');
    d.onclick = () => openFile(f.path);
    parent.appendChild(d);
    return d;
  };
  const raw = group('raw', 'raw/', '원본, 읽기만');
  for (const f of tree.raw) {
    const name = f.path.replace(/^raw\//, '');
    if (f.convertible) {
      const d = item(raw, f, name + (f.converted ? '  → .md' : '  (변환 필요)'), f.converted ? 'dim' : 'warn');
      if (!f.converted) { const b = el('button', 'mini', '변환'); b.onclick = async e => { e.stopPropagation(); b.textContent = '…'; const r = await window.wa.convert(f.path); if (!r.ok) alertLine(`변환 실패: ${r.error}`); }; d.appendChild(b); }
    } else if (f.text) item(raw, f, name + (pending.has(f.path) ? '  ← 정리 전' : ''), pending.has(f.path) ? 'new' : '');
  }
  const wiki = group('wiki', 'wiki/', '에이전트가 유지');
  const dirs = new Map();
  for (const f of tree.wiki) {
    const rel = f.path.replace(/^wiki\//, '');
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (dir && !dirs.has(dir)) dirs.set(dir, foldable(wiki, 'wiki/' + dir, el('div', 'item dir', dir + '/')));
    item(dir ? dirs.get(dir) : wiki, f, rel.slice(dir ? dir.length + 1 : 0).replace(/\.md$/, ''));
  }
  if (!tree.wiki.length) wiki.appendChild(el('div', 'item dim', '아직 페이지 없음. 원본을 raw/에 넣고 「정리하기」'));
  box.appendChild(el('div', 'grp'));
  item(box, { path: '_schema.md' }, '_schema.md  온톨로지 한 장', 'schema');
}

/* ---------- document view ---------- */

const CITE = /\[\^([^\]]+?)\]/g;
const WIKILINK = /\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;

function renderMarkdown(text) {
  // Pull out frontmatter, turn wikilinks and citations into placeholders, then let marked do the rest.
  let body = text;
  let front = null;
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) { front = fm[1]; body = body.slice(fm[0].length); }
  const tokens = [];
  body = body.replace(CITE, (_, target) => { tokens.push({ kind: 'cite', target }); return `\u0000${tokens.length - 1}\u0000`; });
  body = body.replace(WIKILINK, (_, name, section, label) => { tokens.push({ kind: 'link', name: name.trim(), label: (label || name).trim() }); return `\u0000${tokens.length - 1}\u0000`; });
  let html = window.marked.parse(body, { gfm: true, breaks: false });
  html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => {
    const t = tokens[+i];
    if (t.kind === 'link') return `<a class="wl" data-name="${escapeAttr(t.name)}">${escapeHtml(t.label)}</a>`;
    const [file, loc] = t.target.split('#');
    const short = file.replace(/^raw\//, '').replace(/^wiki\//, '');
    return `<a class="cite" data-target="${escapeAttr(t.target)}" title="${escapeAttr(t.target)}">${escapeHtml(short.length > 28 ? '…' + short.slice(-26) : short)}${loc ? ' #' + escapeHtml(loc) : ''}</a>`;
  });
  return { html, front };
}
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const escapeAttr = escapeHtml;

async function openFile(path, line) {
  const f = await window.wa.read(path);
  if (!f) return;
  if (current?.path !== path) unfoldFor(path);
  current = f; editing = false;
  showBackGraph();
  if (graphSide && path.startsWith('wiki/') && path.endsWith('.md')) window.GraphView.select(pageId(path), graphPicked !== path);
  graphPicked = null;
  $('#docPath').textContent = path;
  $('#docMeta').textContent = f.type ? `type: ${f.type}` : '';
  $('#editor').hidden = true; $('#doc').hidden = false;
  $('#editBtn').hidden = !(path.startsWith('wiki/') || path === '_schema.md');
  $('#saveBtn').hidden = $('#cancelBtn').hidden = true;
  const doc = $('#doc');
  doc.textContent = '';
  if (path.startsWith('raw/') || !path.endsWith('.md')) {
    // Sources show as numbered lines so a citation can land on its line.
    const pre = el('pre', 'src');
    f.text.split('\n').forEach((l, i) => { const row = el('div', 'ln'); row.id = `L${i + 1}`; row.append(el('span', 'no', String(i + 1)), el('span', 'tx', l)); pre.appendChild(row); });
    doc.appendChild(pre);
  } else {
    const { html, front } = renderMarkdown(f.text);
    if (front) doc.appendChild(el('div', 'front', front.replace(/\n/g, ' · ')));
    const body = el('div', 'md'); body.innerHTML = html; doc.appendChild(body);
    if (f.backlinks.length) {
      const b = el('div', 'back'); b.append('이 페이지를 가리키는 곳: ');
      for (const p of f.backlinks) { const a = el('a', null, p.replace(/^wiki\//, '').replace(/\.md$/, '')); a.onclick = () => openFile(p); b.append(a, ' '); }
      doc.appendChild(b);
    }
  }
  renderTree();
  if (line) { const row = doc.querySelector(`#L${line}`); if (row) { row.classList.add('hit'); row.scrollIntoView({ block: 'center' }); } }
  else doc.scrollTop = 0;
}

$('#doc').addEventListener('click', async e => {
  const cite = e.target.closest('a.cite');
  if (cite) {
    const [file, loc] = cite.dataset.target.split('#');
    const m = loc && loc.match(/L(\d+)/);
    const path = file.startsWith('wiki/') && !file.endsWith('.md') ? file + '.md' : file;
    if (file.startsWith('wiki/') || file.startsWith('raw/')) { openFile(path, m ? +m[1] : 0); return; }
    const name = await window.wa.resolveLink(file);
    if (name) openFile(`wiki/${name}.md`);
    return;
  }
  const link = e.target.closest('a.wl');
  if (link) {
    const name = await window.wa.resolveLink(link.dataset.name);
    if (name) openFile(`wiki/${name}.md`); else alertLine(`[[${link.dataset.name}]] 페이지가 아직 없어요.`);
  }
});

$('#editBtn').onclick = () => { editing = true; $('#editor').value = current.text; $('#editor').hidden = false; $('#doc').hidden = true; $('#editBtn').hidden = true; $('#saveBtn').hidden = $('#cancelBtn').hidden = false; $('#editor').focus(); };
$('#cancelBtn').onclick = () => openFile(current.path);
$('#saveBtn').onclick = async () => { await window.wa.save(current.path, $('#editor').value); openFile(current.path); };

/* ---------- agent panel ---------- */

function line(text, cls) {
  const log = $('#log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
  const span = el('span', cls || '');
  if (cls) span.textContent = text;
  else {
    // Agent output: citations become chips that open the source at its line, like in a page.
    let last = 0;
    for (const m of text.matchAll(CITE)) {
      span.append(text.slice(last, m.index));
      const [file, loc] = m[1].split('#');
      const a = el('a', 'cite', `${file.replace(/^raw\//, '').replace(/^wiki\//, '')}${loc ? ' #' + loc : ''}`);
      a.title = m[1];
      a.onclick = () => { const ln = loc && loc.match(/L(\d+)/); openFile(file.startsWith('wiki/') && !file.endsWith('.md') ? file + '.md' : file, ln ? +ln[1] : 0); };
      span.appendChild(a);
      last = m.index + m[0].length;
    }
    span.append(text.slice(last));
  }
  log.appendChild(span);
  if (atBottom) log.scrollTop = log.scrollHeight;
}
const alertLine = t => line(`\n${t}\n`, 'sys');

function run(action) {
  if (!root) { alertLine('먼저 폴더를 연결하세요.'); return; }
  if (agentBusy) return;
  const input = $('#askInput').value.trim();
  if (action === 'ask' && !input) { $('#askInput').focus(); return; }
  $('#log').textContent = '';
  line(`${{ ingest: '정리하기', ask: '묻기', lint: '검사하기' }[action]}${input ? ': ' + input : ''}\n\n`, 'sys');
  window.wa.run($('#agent').value, action, input, false);
  if (action === 'ask') $('#askInput').value = '';
}

$('#ingest').onclick = () => run('ingest');
$('#askBtn').onclick = () => run('ask');
$('#lintBtn').onclick = openLint;
$('#stopBtn').onclick = () => window.wa.stop();
$('#askInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); run('ask'); } });

function setAgentState(status, agentId, action) {
  agentBusy = status === 'working';
  const label = cfg.agents.find(a => a.id === agentId)?.label || '';
  const act = { ingest: '정리하기', ask: '묻기', lint: '검사하기' }[action] || '';
  $('#agentState').textContent = status === 'working' ? `✻ ${label} · ${act}` : status === 'done' ? `✓ ${label} · ${act} 끝` : status === 'error' ? `${label} · 오류로 멈춤` : 'idle';
  $('#agentState').className = `dim ${status}`;
  $('#stopBtn').hidden = !agentBusy;
  for (const id of ['ingest', 'askBtn']) $('#' + id).disabled = agentBusy;
  renderStatus();
}

/* ---------- approvals ---------- */

function askWrite({ id, path, reason, diff, isNew }) {
  const card = el('div', 'approval');
  const q = el('div', 'q', `${isNew ? '새 페이지' : '페이지 고침'}: ${path}`);
  const why = el('div', 'why', reason || '');
  const d = el('pre', 'diff');
  const shown = diff.filter(l => l.t !== ' ' );
  const ctx = isNew ? diff.slice(0, 40) : diff;
  let skipped = 0;
  for (const l of ctx) {
    if (l.t === ' ' && !isNew) { skipped++; continue; }
    if (skipped) { d.appendChild(el('span', 'ctx', `  … ${skipped} lines unchanged\n`)); skipped = 0; }
    d.appendChild(el('span', l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx', `${l.t} ${l.s}\n`));
  }
  if (skipped) d.appendChild(el('span', 'ctx', `  … ${skipped} lines unchanged\n`));
  if (isNew && diff.length > 40) d.appendChild(el('span', 'ctx', `  … ${diff.length - 40} more lines\n`));
  const btns = el('div', 'btns');
  const yes = el('button', 'yes', isNew ? '만들기' : '고치기'), no = el('button', null, '안 함'), view = el('button', null, '지금 페이지 보기');
  const answer = ok => { window.wa.answerWrite(id, ok); card.remove(); line(`${ok ? '승인' : '거절'}: ${path} (${shown.length}줄 변경)\n`, 'sys'); if (ok) setTimeout(() => openFile(path), 400); };
  yes.onclick = () => answer(true); no.onclick = () => answer(false); view.onclick = () => openFile(path);
  if (isNew) view.hidden = true;
  btns.append(yes, no, view);
  card.append(q, why, d, btns);
  $('#approvals').appendChild(card);
  renderStatus();
}

/* ---------- lint and history views ---------- */

function openOverlay(id) { if (overlay) $(overlay).hidden = true; overlay = id; $(id).hidden = false; $('#main').hidden = true; }
function closeOverlay() { if (!overlay) return; $(overlay).hidden = true; overlay = null; $('#main').hidden = false; }

async function openLint() {
  if (!root) { alertLine('먼저 폴더를 연결하세요.'); return; }
  lastLint = await window.wa.lint();
  renderLint();
  openOverlay('#lintView');
}

function renderLint() {
  const r = lastLint; if (!r) return;
  const fix = r.findings.filter(f => f.level === 'fix').length, check = r.findings.length - fix;
  $('#lintTitle').textContent = `${fix} 고칠 것 · ${check} 볼 것`;
  $('#lintSummary').textContent = `페이지 ${r.pages} · 링크 ${r.links} · 정리 전 원본 ${r.pendingSources} · ${new Date(r.at).toLocaleTimeString()} · 규칙 검사는 코드가 합니다. 서로 다른 값과 오래된 정보는 「에이전트에게 고치게 하기」로 모델이 봅니다.`;
  const tb = $('#lintRows'); tb.textContent = '';
  if (!r.findings.length) { const tr = el('tr'); const td = el('td', 'ok', '✓ 지적 없음'); td.colSpan = 5; tr.appendChild(td); tb.appendChild(tr); }
  for (const f of r.findings) {
    const tr = el('tr');
    tr.appendChild(el('td', `lv ${f.level}`, f.level === 'fix' ? '고칠 것' : '볼 것'));
    tr.appendChild(el('td', null, f.kind));
    const where = el('td', 'mono'); const a = el('a', null, f.where); a.onclick = () => { const [p, l] = f.where.split(' #L'); closeOverlay(); openFile(p, l ? +l : 0); }; where.appendChild(a); tr.appendChild(where);
    tr.appendChild(el('td', null, f.detail));
    const act = el('td');
    if (f.suggest) { const b = el('button', 'mini', `${f.suggest}로 잇기`); b.onclick = () => { closeOverlay(); $('#askInput').value = `${f.where}의 [[…]] 링크를 ${f.suggest}로 고쳐 주세요`; run('lint'); }; act.appendChild(b); }
    tr.appendChild(act);
    tb.appendChild(tr);
  }
}
$('#lintAgain').onclick = async () => { lastLint = await window.wa.lint(); renderLint(); };
$('#lintFix').onclick = () => { closeOverlay(); run('lint'); };
$('#closeLint').onclick = closeOverlay;

async function openHistory() {
  if (!root) return;
  const rows = await window.wa.logs();
  const tb = $('#historyRows'); tb.textContent = '';
  for (const e of rows) {
    const tr = el('tr');
    tr.appendChild(el('td', 'mono', new Date(e.at).toLocaleString()));
    tr.appendChild(el('td', null, { create: '새 페이지', update: '고침', ingested: '정리함' }[e.action] || e.action));
    const td = el('td', 'mono'); const p = e.page || e.source; const a = el('a', null, p); a.onclick = () => { closeOverlay(); openFile(p); }; td.appendChild(a); tr.appendChild(td);
    tr.appendChild(el('td', null, e.agent || ''));
    tr.appendChild(el('td', null, e.reason || ''));
    tb.appendChild(tr);
  }
  if (!rows.length) { const tr = el('tr'); const td = el('td', 'dim', '아직 기록이 없어요.'); td.colSpan = 5; tr.appendChild(td); tb.appendChild(tr); }
  openOverlay('#historyView');
}
$('#history').onclick = openHistory;

/* ---------- graph view ---------- */

const pageId = p => p.replace(/^wiki\//, '').replace(/\.md$/, '');
const showBackGraph = () => { $('#backGraph').hidden = graphSide || !current || fromGraph !== current.path; };

// Split mode: the graph takes the left part of the middle column, the page stays on the right.
let splitPref = store.get('wa.graphSplit', false);
let splitRatio = store.get('wa.graphRatio', 0.5);
function setRatio(r) { splitRatio = Math.min(0.8, Math.max(0.2, r)); $('#main').style.setProperty('--gfr', `${splitRatio}fr`); $('#main').style.setProperty('--dfr', `${1 - splitRatio}fr`); }
function placeGraph(side) {
  const g = $('#graphView');
  graphSide = side;
  if (side) { $('#main').insertBefore(g, $('#docCol')); $('#main').insertBefore($('#splitter'), $('#docCol')); g.hidden = false; }
  else { document.body.insertBefore(g, $('#status')); g.hidden = true; window.GraphView.select(null); }
  $('#main').classList.toggle('split', side);
  $('#splitter').hidden = !side;
  $('#graphSplit').classList.toggle('on', splitPref);
  $('#graphSplit').setAttribute('aria-pressed', String(splitPref));
  $('#closeGraph').textContent = side ? '닫기' : '돌아가기';
  showBackGraph();
}
function showGraph() {
  if (splitPref) { closeOverlay(); placeGraph(true); }
  else { placeGraph(false); openOverlay('#graphView'); }
  window.GraphView.mount($('#graphCanvas'));
}
function closeGraph() { if (graphSide) placeGraph(false); else closeOverlay(); }

function openPage(p) {
  fromGraph = p;
  if (graphSide) { graphPicked = p; openFile(p); return; }
  closeOverlay(); openFile(p);
}

async function openGraph() {
  if (!root) { alertLine('먼저 폴더를 연결하세요.'); return; }
  const g = await window.wa.graph();
  if (!g) return;
  showGraph();
  $('#graphSearch').value = ''; $('#graphOrphans').checked = true;
  const info = window.GraphView.load(g, openPage);
  if (graphSide && current?.path.startsWith('wiki/')) window.GraphView.select(pageId(current.path), true);
  $('#graphTitle').textContent = `페이지 ${info.nodes} · 링크 ${info.links} · 고아 ${info.orphans}`;
  const lg = $('#graphLegend'); lg.textContent = '';
  const count = {}; for (const n of g.nodes) count[n.group] = (count[n.group] || 0) + 1;
  for (const [grp, color] of info.groups) {
    const b = el('button'); b.style.setProperty('--c', color);
    b.append(el('span', 'sw'), el('span', null, grp || '(맨 위)'), el('span', 'n', String(count[grp])));
    b.title = '눌러서 이 폴더 숨기기/보이기';
    b.onclick = () => b.classList.toggle('off', !window.GraphView.toggleGroup(grp));
    lg.appendChild(b);
  }
}
$('#graphBtn').onclick = () => (graphSide ? closeGraph() : openGraph());
$('#closeGraph').onclick = closeGraph;
// Switch between full screen and side by side without reloading: filters and zoom stay.
$('#graphSplit').onclick = () => {
  splitPref = !splitPref; store.set('wa.graphSplit', splitPref);
  showGraph();
  requestAnimationFrame(() => { if (graphSide && current?.path.startsWith('wiki/')) window.GraphView.select(pageId(current.path), true); else window.GraphView.fit(); });
};
setRatio(splitRatio);
$('#splitter').addEventListener('pointerdown', e => {
  const sp = e.currentTarget, g = $('#graphView').getBoundingClientRect(), d = $('#docCol').getBoundingClientRect();
  sp.setPointerCapture(e.pointerId); sp.classList.add('drag');
  const move = ev => setRatio((ev.clientX - g.left) / (d.right - g.left));
  const up = () => { sp.removeEventListener('pointermove', move); sp.classList.remove('drag'); store.set('wa.graphRatio', splitRatio); };
  sp.addEventListener('pointermove', move);
  sp.addEventListener('pointerup', up, { once: true });
});
$('#splitter').ondblclick = () => { setRatio(0.5); store.set('wa.graphRatio', 0.5); };
// Back from a page to the graph without reloading it: filters and zoom stay, the view centres on that page.
function backToGraph() {
  if (!fromGraph) return;
  showGraph();
  requestAnimationFrame(() => (graphSide ? window.GraphView.select(pageId(fromGraph), true) : window.GraphView.focus(pageId(fromGraph))));
}
$('#backGraph').onclick = backToGraph;
document.addEventListener('keydown', e => {
  if (e.key !== 'g' || overlay || graphSide || editing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  backToGraph();
});
$('#graphFit').onclick = () => window.GraphView.fit();
$('#graphSearch').addEventListener('input', e => window.GraphView.setQuery(e.target.value));
$('#graphOrphans').onchange = e => window.GraphView.setOrphans(e.target.checked);
$('#closeHistory').onclick = closeOverlay;
$('#openFolder').onclick = () => window.wa.showFolder();
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeOverlay(); });

/* ---------- status bar ---------- */

function renderStatus() {
  const s = $('#status'); s.textContent = '';
  if (!root) { s.append(el('span', 'item', '폴더 없음')); return; }
  const pending = (tree?.pending || []).length;
  s.append(el('span', 'item', `${root}`));
  s.append(el('span', `item ${pending ? 'w' : ''}`, `정리 전 원본 ${pending}`));
  s.append(el('span', 'item', `페이지 ${tree?.wiki.length || 0}`));
  const waiting = $('#approvals').children.length;
  if (waiting) s.append(el('span', 'item w', `✻ 승인 대기 ${waiting}`));
  s.append(el('span', 'spacer'));
  s.append(el('span', 'item', `MCP 127.0.0.1:${cfg.port}/mcp`));
}

/* ---------- start ---------- */

async function init() {
  cfg = await window.wa.config();
  for (const a of cfg.agents) { const o = el('option', null, a.label); o.value = a.id; $('#agent').appendChild(o); colors[a.id] = a.color; }
  $('#pick').onclick = async () => { await window.wa.pickFolder(); };

  window.wa.on('wiki:opened', ({ root: r, tree: t }) => {
    root = r; tree = t;
    $('#folderName').textContent = r;
    $('#folderStats').textContent = `raw ${t.raw.length} · wiki ${t.wiki.length}`;
    renderTree(); renderStatus();
    if (!current) openFile('_schema.md');
  });
  window.wa.on('wiki:tree', t => { tree = t; $('#folderStats').textContent = `raw ${t.raw.length} · wiki ${t.wiki.length}`; renderTree(); renderStatus(); if (current && !editing) openFile(current.path); });
  window.wa.on('agent:status', ({ status, agentId, action, code }) => {
    setAgentState(status, agentId, action);
    if (status !== 'working') line(`\n[${status === 'done' ? 'finished' : `stopped (${code})`}]\n`, 'sys');
  });
  window.wa.on('agent:out', ({ text, stream }) => line(text, stream === 'err' ? 'err' : ''));
  window.wa.on('agent:tool', ({ name, args }) => { const a = Object.keys(args || {}).length ? ' ' + JSON.stringify(args).slice(0, 160) : ''; line(`● ${name}${a}\n`, 'tool'); });
  window.wa.on('write:ask', askWrite);
  window.wa.on('write:auto', ({ path, reason }) => line(`자동 승인(시험 모드): ${path} · ${reason || ''}\n`, 'sys'));
  window.wa.on('lint:result', r => { lastLint = r; });

  const t = await window.wa.tree();
  if (t) { root = t.root; tree = t.tree; $('#folderName').textContent = root; renderTree(); openFile('_schema.md'); }
  renderStatus();
}
init();

import { app, BrowserWindow, ipcMain, screen, shell, dialog, Notification } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMcpHttp } from './mcpServer.js';
import { loadAgents, saveAgents, runAgent, newSession, slug, CONFIG_PATH } from './agents.js';
import { Wiki, diffLines } from './wiki.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.WIKI_AGENT_PORT || 7789);
const ALL_AGENTS = loadAgents();
const AGENTS = Object.fromEntries(ALL_AGENTS.filter(a => a.enabled !== false).map(a => [a.id, a]));

const DATA_DIR = path.dirname(CONFIG_PATH);
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const settings = readJson(SETTINGS_PATH, {});
const saveSettings = () => { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2)); };

let win;
let wiki = null;          // the connected folder
let running = null;       // the one agent process at a time
let currentAgent = null;
const pendingWrites = new Map();
let writeSeq = 0;

const send = (ch, payload) => win && !win.isDestroyed() && win.webContents.send(ch, payload);

function openFolder(root) {
  wiki = new Wiki(root);
  settings.lastFolder = root; saveSettings();
  send('wiki:opened', { root, tree: wiki.tree() });
}

startMcpHttp({
  port: PORT,
  getWiki: () => wiki,
  hooks: {
    onTool: (name, args) => send('agent:tool', { name, args }),
    onLint: r => send('lint:result', r),
    agentLabel: () => currentAgent ? AGENTS[currentAgent].label : 'agent',
    approveWrite: ({ path: p, content, reason, before }) => new Promise(resolve => {
      const id = ++writeSeq;
      // WIKI_AGENT_AUTO_APPROVE=1 skips the card (smoke tests and demos only; the log still records every write).
      if (process.env.WIKI_AGENT_AUTO_APPROVE === '1') { send('write:auto', { path: p, reason }); return resolve(true); }
      pendingWrites.set(id, resolve);
      send('write:ask', { id, path: p, reason, diff: diffLines(before, content), isNew: !before });
    })
  }
});

ipcMain.on('write:answer', (_e, { id, ok }) => {
  pendingWrites.get(id)?.(ok);
  pendingWrites.delete(id);
  if (ok && wiki) send('wiki:tree', wiki.tree());
});

ipcMain.handle('folder:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Connect a folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  openFolder(r.filePaths[0]);
  return r.filePaths[0];
});
ipcMain.handle('folder:tree', () => wiki ? { root: wiki.root, tree: wiki.tree() } : null);
ipcMain.on('folder:show', () => wiki && shell.openPath(wiki.root));

ipcMain.handle('file:read', (_e, rel) => {
  if (!wiki || !wiki.exists(rel)) return null;
  const text = wiki.read(rel);
  const name = rel.startsWith('wiki/') ? rel.replace(/^wiki\//, '').replace(/\.md$/, '') : null;
  return { path: rel, text, backlinks: name ? wiki.backlinks(name) : [], type: wiki.pageType(text) };
});
ipcMain.handle('file:save', (_e, { rel, text }) => {
  if (!wiki) return false;
  if (rel.startsWith('wiki/')) wiki.writePage(rel, text, { agent: 'you', reason: 'edited in the app' });
  else if (rel === '_schema.md') fs.writeFileSync(wiki.abs(rel), text);
  else return false;
  send('wiki:tree', wiki.tree());
  return true;
});
ipcMain.handle('link:resolve', (_e, name) => wiki ? wiki.resolveLink(name) : null);
ipcMain.handle('file:convert', (_e, rel) => { try { const out = wiki.convert(rel); send('wiki:tree', wiki.tree()); return { ok: true, out }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('graph:data', () => wiki ? wiki.graph() : null);
ipcMain.handle('lint:run', () => wiki ? wiki.lint() : null);
ipcMain.handle('logs', () => wiki ? wiki.logs(300) : []);

/* ---------- running an agent ---------- */

const sessions = {};

function prompt(action, input) {
  if (action === 'ingest') {
    const pending = wiki.pendingSources();
    const list = pending.length ? pending.map(p => `- ${p}`).join('\n') : '(none pending: review the sources you think are not reflected yet)';
    return `Fold the new or changed source documents into the wiki.\n\nPending sources:\n${list}\n\nFor each: read it (read_source), read the schema, search the wiki for entities it mentions, then create or update pages so the wiki reflects it. Prefer updating an existing page over making a near duplicate. Cite every fact with the source line range. When done, list the pages you created or changed.${input ? `\n\nExtra instructions from the user: ${input}` : ''}`;
  }
  if (action === 'ask') return `Answer this question from the wiki and its sources. Use search and read_page; open the cited source lines to confirm before you answer. Every sentence of your answer ends with a citation [^path#L..]. If the wiki does not contain the answer, say so plainly. Do not write any page.\n\nQuestion: ${input}`;
  if (action === 'lint') return `Run lint, then handle what it reports. For "끊긴 링크" and "근거 없는 숫자" and "스키마 밖 개체" fix the page with write_page (find the source line for the number with search; if no source exists, remove the number or mark it 「미확인」). Also look for the two things lint cannot see: the same fact with different values on different pages, and facts that newer sources contradict. Report each with the pages involved and the source that settles it, and fix the wrong page.${input ? `\n\nExtra instructions from the user: ${input}` : ''}`;
  return input;
}

ipcMain.on('agent:run', (_e, { agentId, action, input, followUp }) => {
  if (!wiki || running || !AGENTS[agentId]) return;
  currentAgent = agentId;
  if (!followUp || !sessions[agentId]) sessions[agentId] = newSession();
  const task = prompt(action, input);
  const pending = action === 'ingest' ? wiki.pendingSources() : [];
  send('agent:status', { status: 'working', agentId, action });
  running = runAgent(AGENTS[agentId], `http://127.0.0.1:${PORT}/mcp`, task, { session: sessions[agentId], followUp: Boolean(followUp), previous: '' }, {
    onOut: (text, stream) => send('agent:out', { text, stream }),
    onExit: code => {
      running = null;
      if (code === 0 && action === 'ingest' && pending.length) wiki.markIngested(pending, { agent: AGENTS[agentId].label });
      send('agent:status', { status: code === 0 ? 'done' : 'error', code, agentId, action });
      send('wiki:tree', wiki.tree());
      if (!win.isFocused() && Notification.isSupported()) new Notification({ title: 'Wiki Agent', body: `${AGENTS[agentId].label} finished: ${action}` }).show();
    }
  });
});

function stop(child) {
  if (!child) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill();
}
ipcMain.on('agent:stop', () => stop(running));

ipcMain.handle('config', () => ({
  port: PORT,
  agents: Object.values(AGENTS).map(a => ({ id: a.id, label: a.label, color: a.color })),
  lastFolder: settings.lastFolder && fs.existsSync(settings.lastFolder) ? settings.lastFolder : null,
  agentsPath: CONFIG_PATH
}));
ipcMain.on('agents:open', () => shell.openPath(CONFIG_PATH));

app.whenReady().then(() => {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1600, width), height: Math.min(980, height),
    title: 'Wiki Agent', autoHideMenuBar: true, backgroundColor: '#171717',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') }
  });
  win.maximize();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // --folder <dir>, or a plain folder path after the app path (npx electron . <dir>).
  const argFolder = process.argv.find((a, i) => i > 0 && process.argv[i - 1] === '--folder')
    || process.argv.slice(2).find(a => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isDirectory());
  win.webContents.once('did-finish-load', () => { if (argFolder || settings.lastFolder) { try { openFolder(argFolder || settings.lastFolder); } catch {} } });
});

app.on('window-all-closed', () => { stop(running); app.quit(); });

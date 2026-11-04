#!/usr/bin/env node
// Wiki Agent without the window: the same wiki, MCP server and agent runner, from a terminal.
// For agents and scripts that keep a wiki on a schedule, and for people who live in a terminal.
//
//   wiki <folder> list | search <query> [--where raw|wiki] | read <path> [from] [to] | lint | log [n]
//   wiki <folder> serve [--port 7789] [--approve auto|deny]
//   wiki <folder> fold [--agent codex] [--task "..."]   fold pending sources into the wiki
//   wiki <folder> ask "<question>" [--agent codex]       answer from the wiki with citations, no writes
//
// Writes from serve/fold are approved automatically (--approve auto) and logged in _log/ with the
// agent and reason; keep the folder in git and review the diff instead of approving card by card.

import fs from 'node:fs';
import path from 'node:path';
import { Wiki } from '../src/wiki.js';
import { startMcpHttp } from '../src/mcpServer.js';
import { loadAgents, newSession, runAgent } from '../src/agents.js';

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf(`--${k}`); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const where = flag('where', 'both');
const port = Number(flag('port', process.env.WIKI_AGENT_PORT || 7789));
let approve = flag('approve', 'auto');
const agentId = flag('agent', 'codex');
const taskArg = flag('task', '');
const [folder, cmd, ...rest] = argv;

const usage = () => { console.error(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 9).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(2); };
if (!folder || !cmd) usage();
if (!fs.existsSync(folder)) { console.error(`No folder ${folder}`); process.exit(2); }
const wiki = new Wiki(path.resolve(folder));

function serve(label) {
  const hooks = {
    onTool: (name, args) => process.stderr.write(`[tool] ${name} ${args.path || args.query || ''}\n`),
    onLint: () => {},
    agentLabel: () => label,
    approveWrite: async ({ path: p, reason }) => {
      process.stderr.write(`[write ${approve === 'auto' ? 'approved' : 'declined'}] ${p} — ${reason}\n`);
      return approve === 'auto';
    }
  };
  return startMcpHttp({ port, getWiki: () => wiki, hooks });
}

function runWith(task, label) {
  const agent = loadAgents().find(a => a.id === agentId);
  if (!agent) { console.error(`No agent "${agentId}" in ~/.wiki-agent/agents.json`); process.exit(2); }
  const server = serve(label);
  return new Promise(resolve => {
    let out = '';
    runAgent(agent, `http://127.0.0.1:${port}/mcp`, task, { session: newSession() }, {
      onOut: (t, kind) => { if (kind === 'out') out += t; else process.stderr.write(t); },
      onExit: code => { server.close(); resolve({ code, out: out.trim() }); }
    });
  });
}

const show = rel => wiki.read(rel).split('\n');

switch (cmd) {
  case 'list': {
    const t = wiki.tree(); const pending = new Set(t.pending);
    console.log(['WIKI', ...t.wiki.map(f => `  ${f.path}`), 'RAW', ...t.raw.map(f => `  ${f.path}${pending.has(f.path) ? '  [pending]' : ''}`)].join('\n'));
    break;
  }
  case 'search': {
    const q = rest.join(' '); if (!q) usage();
    const hits = wiki.search(q, { where });
    console.log(hits.length ? hits.map(h => `${h.path}#L${h.line}: ${h.text}`).join('\n') : 'No matches.');
    break;
  }
  case 'read': {
    const [rel, from = 1, to] = rest; if (!rel) usage();
    if (!wiki.exists(rel)) { console.error(`No file ${rel}`); process.exit(1); }
    const lines = show(rel); const end = Math.min(lines.length, Number(to) || lines.length);
    console.log(lines.slice(Number(from) - 1, end).map((l, i) => `${String(Number(from) + i).padStart(4)}| ${l}`).join('\n'));
    break;
  }
  case 'lint': {
    const r = wiki.lint();
    console.log(r.findings.length ? r.findings.map(f => `[${f.level}] ${f.kind} · ${f.where} · ${f.detail}`).join('\n') : 'No findings.');
    console.log(`pages ${r.pages}, links ${r.links}, pending sources ${r.pendingSources}`);
    process.exitCode = r.findings.some(f => f.level === 'fix') ? 1 : 0;
    break;
  }
  case 'log': {
    for (const e of wiki.logs(Number(rest[0]) || 20)) console.log(`${e.at} ${e.action} ${e.page || e.source || ''} ${e.agent ? `(${e.agent})` : ''} ${e.reason || ''}`);
    break;
  }
  case 'serve': {
    serve('mcp client');
    console.error(`Wiki MCP on http://127.0.0.1:${port}/mcp (writes: ${approve}). Ctrl+C to stop.`);
    break;
  }
  case 'fold': {
    const pending = wiki.pendingSources();
    if (!pending.length && !taskArg) { console.log('Nothing pending.'); break; }
    const task = taskArg || `Fold these new or changed sources into the wiki, following _schema.md:\n${pending.map(p => `- ${p}`).join('\n')}\nUpdate the pages they touch, create pages for new entities, then run lint and fix what it reports.`;
    const r = await runWith(task, agentId);
    if (r.code === 0 && pending.length) wiki.markIngested(pending, { agent: agentId });
    console.log(r.out || `(agent exited ${r.code})`);
    const l = wiki.lint();
    console.log(`\nlint: ${l.findings.length} findings, pages ${l.pages}, links ${l.links}`);
    process.exitCode = r.code;
    break;
  }
  case 'ask': {
    const q = rest.join(' '); if (!q) usage();
    approve = 'deny';
    const r = await runWith(`Answer from the wiki only. Do not call write_page. Cite every sentence.\n\nQuestion: ${q}`, `${agentId} (ask)`);
    console.log(r.out || `(agent exited ${r.code})`);
    process.exitCode = r.code;
    break;
  }
  default: usage();
}

// One local HTTP MCP endpoint, http://127.0.0.1:<port>/mcp, exposing the wiki to whichever CLI agent runs.
// Reads are free; write_page waits for the person to approve the diff in the app.

import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

function buildServer(getWiki, hooks) {
  const server = new McpServer({ name: 'wiki-agent', version: '0.1.0' });
  const text = t => ({ content: [{ type: 'text', text: t }] });
  const run = (name, args, fn) => async () => {
    hooks.onTool(name, args);
    const wiki = getWiki();
    if (!wiki) return text('No folder is connected in Wiki Agent yet.');
    try { return await fn(wiki); } catch (e) { return text(`Error: ${e.message}`); }
  };

  server.registerTool('list_pages', {
    description: 'List wiki pages (wiki/*.md) and source files (raw/*). Sources not yet folded into the wiki are marked pending.',
    inputSchema: {}
  }, a => run('list_pages', a, async w => {
    const t = w.tree(); const pending = new Set(w.pendingSources());
    return text(['WIKI PAGES', ...t.wiki.map(f => `  ${f.path}`), 'SOURCES (read only)', ...t.raw.map(f => `  ${f.path}${pending.has(f.path) ? '  [pending: not in the wiki yet]' : ''}${f.convertible && !f.converted ? '  [needs convert]' : ''}`), 'SCHEMA: _schema.md'].join('\n'));
  })());

  server.registerTool('read_page', {
    description: 'Read a wiki page or any file in the folder by path, e.g. wiki/고객/한라모터스.md. Lines are numbered so you can cite them.',
    inputSchema: { path: z.string() }
  }, a => run('read_page', a, async w => {
    if (!w.exists(a.path)) return text(`No file ${a.path}. Call list_pages.`);
    return text(w.read(a.path).split('\n').map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join('\n'));
  })());

  server.registerTool('read_source', {
    description: 'Read lines from a source file under raw/, numbered. Use from/to to read a slice of a long file.',
    inputSchema: { path: z.string(), from: z.number().int().min(1).optional(), to: z.number().int().optional() }
  }, a => run('read_source', a, async w => {
    if (!w.exists(a.path)) return text(`No file ${a.path}.`);
    const lines = w.read(a.path).split('\n');
    const from = a.from || 1, to = Math.min(lines.length, a.to || from + 199);
    return text(`${a.path} lines ${from}-${to} of ${lines.length}\n` + lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(4)}| ${l}`).join('\n'));
  })());

  server.registerTool('search', {
    description: 'Search raw/ and wiki/ for a word or regex. Returns path, line number and the line, so you can cite it as [^path#L<line>].',
    inputSchema: { query: z.string(), where: z.enum(['both', 'raw', 'wiki']).optional() }
  }, a => run('search', a, async w => {
    const hits = w.search(a.query, { where: a.where || 'both' });
    return text(hits.length ? hits.map(h => `${h.path}#L${h.line}: ${h.text}`).join('\n') : 'No matches.');
  })());

  server.registerTool('schema', {
    description: 'Read _schema.md: the entity types, relations and rules this wiki follows. Read it before writing pages.',
    inputSchema: {}
  }, a => run('schema', a, async w => text(w.read('_schema.md')))());

  server.registerTool('write_page', {
    description: 'Create or replace a wiki page (path under wiki/, ending in .md). Give the whole page. Every sentence with a fact needs a citation like [^raw/file.md#L8-L11] or [^wiki/page#section]. The person sees the diff and must approve before it is saved.',
    inputSchema: { path: z.string(), content: z.string(), reason: z.string().describe('One line: why this page changes') }
  }, a => run('write_page', a, async w => {
    if (!a.path.startsWith('wiki/') || !a.path.endsWith('.md')) return text('Pages live under wiki/ and end with .md');
    const ok = await hooks.approveWrite({ path: a.path, content: a.content, reason: a.reason, before: w.exists(a.path) ? w.read(a.path) : '' });
    if (!ok) return text(`The user declined writing ${a.path}. Do not retry it; explain what you wanted to change instead.`);
    const r = w.writePage(a.path, a.content, { reason: a.reason, agent: hooks.agentLabel() });
    return text(`${r} ${a.path}`);
  })());

  server.registerTool('lint', {
    description: 'Run the rule checks on the wiki: broken links, missing citations, numbers without a source, entities outside the schema, personal data. Fix what it reports with write_page.',
    inputSchema: {}
  }, a => run('lint', a, async w => {
    const r = w.lint();
    hooks.onLint(r);
    return text(r.findings.length ? r.findings.map(f => `[${f.level}] ${f.kind} · ${f.where} · ${f.detail}`).join('\n') : 'No findings.');
  })());

  return server;
}

export function startMcpHttp({ port, getWiki, hooks }) {
  const httpServer = http.createServer(async (req, res) => {
    if (!/^\/mcp\/?$/.test(req.url || '')) { res.writeHead(404).end('not found'); return; }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400).end('bad json'); return; }
    const server = buildServer(getWiki, hooks);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  httpServer.listen(port, '127.0.0.1');
  return httpServer;
}

// The wiki on disk: raw/ (sources, read only), wiki/ (pages the agent writes), _schema.md (the ontology,
// one page a person edits), _log/ (what changed, by whom). Plain Markdown with [[wikilinks]] so an
// Obsidian vault can open the same folder.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const SCHEMA_TEMPLATE = `# 개체
- 사람: 부서, 역할 (직급과 성만, 개인정보 금지)
- 조직: 이름, 담당자, 관계
- 문서: 날짜, 종류, 결정

# 관계
- 조직 —관련→ 문서
- 사람 —담당→ 조직

# 규칙
- 숫자(금액, 날짜, 비율)는 원본 줄 번호가 있어야 함
- 회의 페이지는 결정만, 잡담 제외
- 사람은 직급과 성만(전화번호, 이메일, 주민번호 금지)
`;

const CITE = /\[\^([^\]]+?)\]/g;           // [^raw/file.md#L8-L11] or [^wiki/page#section]
const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const TEXT_EXT = new Set(['.md', '.txt', '.markdown']);
const CONVERT_EXT = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.html', '.csv', '.hwpx']);

export class Wiki {
  constructor(root) {
    this.root = root;
    for (const d of ['raw', 'wiki', '_log']) fs.mkdirSync(path.join(root, d), { recursive: true });
    if (!fs.existsSync(this.abs('_schema.md'))) fs.writeFileSync(this.abs('_schema.md'), SCHEMA_TEMPLATE);
  }

  abs(rel) {
    const p = path.resolve(this.root, rel);
    if (!p.startsWith(path.resolve(this.root) + path.sep) && p !== path.resolve(this.root)) throw new Error('path outside the folder');
    return p;
  }
  rel(abs) { return path.relative(this.root, abs).split(path.sep).join('/'); }

  // Every text file under raw/ and wiki/, plus _schema.md.
  files(dir) {
    const out = [];
    const walk = d => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out.push({ path: this.rel(p), size: fs.statSync(p).size, mtime: fs.statSync(p).mtimeMs, ext: path.extname(e.name).toLowerCase() });
      }
    };
    walk(this.abs(dir));
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  tree() {
    return {
      raw: this.files('raw').map(f => ({ ...f, text: TEXT_EXT.has(f.ext), convertible: CONVERT_EXT.has(f.ext), converted: fs.existsSync(this.abs(f.path + '.md')) })),
      wiki: this.files('wiki').filter(f => TEXT_EXT.has(f.ext)),
      schema: fs.existsSync(this.abs('_schema.md')),
      pending: this.pendingSources()
    };
  }

  read(rel) { return fs.readFileSync(this.abs(rel), 'utf8'); }
  exists(rel) { return fs.existsSync(this.abs(rel)); }

  // Pages are wiki/*.md. Writes go through the app's approval first; this is the final step.
  writePage(rel, content, meta = {}) {
    if (!rel.startsWith('wiki/') || !rel.endsWith('.md')) throw new Error('pages live under wiki/ and end with .md');
    const abs = this.abs(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const existed = fs.existsSync(abs);
    fs.writeFileSync(abs, content);
    this.log({ at: new Date().toISOString(), action: existed ? 'update' : 'create', page: rel, ...meta });
    return existed ? 'updated' : 'created';
  }

  log(entry) {
    const f = this.abs(`_log/${new Date().toISOString().slice(0, 10)}.jsonl`);
    fs.appendFileSync(f, JSON.stringify(entry) + '\n');
  }
  logs(limit = 200) {
    const files = fs.existsSync(this.abs('_log')) ? fs.readdirSync(this.abs('_log')).filter(f => f.endsWith('.jsonl')).sort().reverse() : [];
    const out = [];
    for (const f of files) {
      for (const line of fs.readFileSync(this.abs('_log/' + f), 'utf8').trim().split('\n').reverse()) {
        if (!line) continue;
        try { out.push(JSON.parse(line)); } catch {}
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  // Sources the agent has not folded into the wiki yet: newer than the last "ingest" log for them.
  pendingSources() {
    const seen = {};
    for (const e of this.logs(5000)) if (e.action === 'ingested' && e.source && !(e.source in seen)) seen[e.source] = new Date(e.at).getTime();
    return this.files('raw').filter(f => TEXT_EXT.has(f.ext) && (!(f.path in seen) || seen[f.path] < f.mtime)).map(f => f.path);
  }
  markIngested(sources, meta) { for (const s of sources) this.log({ at: new Date().toISOString(), action: 'ingested', source: s, ...meta }); }

  // Converts pdf/docx/xlsx/... next to the original as <name>.<ext>.md, with Microsoft's markitdown (python).
  convert(rel) {
    const abs = this.abs(rel);
    const out = abs + '.md';
    const r = spawnSync('python', ['-I', '-m', 'markitdown', abs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    if (r.status !== 0 || !r.stdout) throw new Error((r.stderr || 'markitdown failed').trim().split('\n').pop());
    fs.writeFileSync(out, `<!-- converted from ${path.basename(abs)} by markitdown on ${new Date().toISOString().slice(0, 10)} -->\n\n` + r.stdout);
    return this.rel(out);
  }

  // Plain substring/regex search over raw/ and wiki/, with line numbers. Good enough until the wiki is large.
  search(query, { limit = 40, where = 'both' } = {}) {
    let re;
    try { re = new RegExp(query, 'i'); } catch { re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
    const hits = [];
    const dirs = where === 'raw' ? ['raw'] : where === 'wiki' ? ['wiki'] : ['wiki', 'raw'];
    for (const d of dirs) for (const f of this.files(d)) {
      if (!TEXT_EXT.has(f.ext)) continue;
      const lines = this.read(f.path).split('\n');
      lines.forEach((line, i) => {
        if (re.test(line)) hits.push({ path: f.path, line: i + 1, text: line.trim().slice(0, 200) });
      });
      if (hits.length >= limit) break;
    }
    return hits.slice(0, limit);
  }

  pageNames() {
    return this.files('wiki').filter(f => f.ext === '.md').map(f => f.path.replace(/^wiki\//, '').replace(/\.md$/, ''));
  }

  resolveLink(name) {
    const names = this.pageNames();
    const n = name.trim();
    const exact = names.find(x => x === n || x.toLowerCase() === n.toLowerCase() || x.split('/').pop() === n);
    if (exact) return exact;
    return null;
  }

  // Pages as nodes, [[links]] between them as edges, for the graph view. One pass over wiki/.
  graph() {
    const names = this.pageNames();
    const byLower = new Map(), byLeaf = new Map();
    for (const n of names) { byLower.set(n.toLowerCase(), n); const leaf = n.split('/').pop(); if (!byLeaf.has(leaf)) byLeaf.set(leaf, n); }
    const resolve = raw => { const n = raw.trim(); return byLower.get(n.toLowerCase()) || byLeaf.get(n) || null; };
    const nodes = names.map(n => ({ id: n, label: n.split('/').pop(), group: n.includes('/') ? n.slice(0, n.indexOf('/')) : '' }));
    const seen = new Set(), links = [];
    for (const n of names) {
      for (const m of this.read(`wiki/${n}.md`).matchAll(WIKILINK)) {
        const t = resolve(m[1]);
        if (!t || t === n) continue;
        const key = n < t ? `${n}\u0000${t}` : `${t}\u0000${n}`;
        if (seen.has(key)) continue;
        seen.add(key); links.push({ source: n, target: t });
      }
    }
    return { nodes, links };
  }

  backlinks(pageName) {
    const out = [];
    for (const f of this.files('wiki')) {
      if (f.ext !== '.md') continue;
      const text = this.read(f.path);
      for (const m of text.matchAll(WIKILINK)) {
        if (this.resolveLink(m[1]) === pageName && f.path !== `wiki/${pageName}.md`) { out.push(f.path); break; }
      }
    }
    return out;
  }

  // Frontmatter "type: 고객" style, or the first "type:" line.
  pageType(text) {
    const m = text.match(/^---\n[\s\S]*?\btype:\s*([^\n]+)[\s\S]*?\n---/) || text.match(/^\s*type:\s*([^\n]+)/m);
    return m ? m[1].trim() : null;
  }

  schemaEntities() {
    if (!this.exists('_schema.md')) return [];
    const text = this.read('_schema.md');
    const sec = text.split(/^#\s+/m).find(s => /^개체|^Entities/i.test(s)) || '';
    return [...sec.matchAll(/^-\s*([^:：\n]+)/gm)].map(m => m[1].trim());
  }

  // Rule checks run in code; the two that need judgement (conflicting values, stale facts) are left to the agent.
  lint() {
    const findings = [];
    const entities = this.schemaEntities();
    const names = this.pageNames();
    for (const f of this.files('wiki')) {
      if (f.ext !== '.md') continue;
      const text = this.read(f.path);
      const lines = text.split('\n');
      // broken wikilinks
      for (const m of text.matchAll(WIKILINK)) {
        if (!this.resolveLink(m[1])) {
          const target = m[1].trim();
          const near = names.map(n => ({ n, d: similarity(n.split('/').pop(), target.split('/').pop()) })).sort((a, b) => b.d - a.d)[0];
          findings.push({ level: 'fix', kind: '끊긴 링크', where: f.path, detail: `[[${target}]] 페이지가 없음${near && near.d > 0.5 ? `. 비슷한 페이지: ${near.n}` : ''}`, suggest: near && near.d > 0.5 ? near.n : null });
        }
      }
      // citations that point nowhere
      for (const m of text.matchAll(CITE)) {
        const target = m[1].split('#')[0].trim();
        if (target && !this.exists(target) && !this.exists(`wiki/${target}.md`)) findings.push({ level: 'fix', kind: '없는 출처', where: f.path, detail: `[^${m[1]}] 가 가리키는 파일이 없음` });
      }
      // numbers without a citation in the same sentence (frontmatter and headings excluded)
      let inFront = false;
      lines.forEach((line, i) => {
        if (i === 0 && line.trim() === '---') { inFront = true; return; }
        if (inFront) { if (line.trim() === '---') inFront = false; return; }
        if (/^\s*#/.test(line) || /^\s*(type|tags?|date):/i.test(line)) return;
        for (const sentence of line.split(/(?<=[.。!?])\s+/)) {
          if (/\d[\d,.]*\s?(%|원|만원|억|일|월|년|개|명|건|회|시간|분|kg|km|mm)/.test(sentence) && !CITE.test(sentence) && !/\[\^/.test(sentence)) {
            findings.push({ level: 'fix', kind: '근거 없는 숫자', where: `${f.path} #L${i + 1}`, detail: sentence.trim().slice(0, 120) });
          }
          CITE.lastIndex = 0;
        }
      });
      // type outside the schema
      const type = this.pageType(text);
      if (entities.length && type && !entities.some(e => e === type || e.toLowerCase() === type.toLowerCase())) {
        findings.push({ level: 'check', kind: '스키마 밖 개체', where: f.path, detail: `type: ${type} 가 _schema.md의 개체 목록에 없음 (${entities.join(', ')})` });
      }
      // personal data
      if (/\b01[016789]-?\d{3,4}-?\d{4}\b/.test(text)) findings.push({ level: 'fix', kind: '개인정보', where: f.path, detail: '휴대전화 번호로 보이는 숫자' });
      if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text)) findings.push({ level: 'check', kind: '개인정보', where: f.path, detail: '이메일 주소' });
      if (/\b\d{6}-?[1-4]\d{6}\b/.test(text)) findings.push({ level: 'fix', kind: '개인정보', where: f.path, detail: '주민등록번호 형식' });
    }
    const pages = names.length;
    const links = this.files('wiki').filter(f => f.ext === '.md').reduce((n, f) => n + [...this.read(f.path).matchAll(WIKILINK)].length, 0);
    return { findings, pages, links, pendingSources: this.pendingSources().length, at: new Date().toISOString() };
  }
}

// Dice coefficient on character bigrams; enough to suggest "did you mean" for a link.
function similarity(a, b) {
  const grams = s => { const g = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const A = grams(a), B = grams(b);
  let hit = 0; for (const [k, v] of A) hit += Math.min(v, B.get(k) || 0);
  const total = (a.length - 1) + (b.length - 1);
  return total > 0 ? (2 * hit) / total : 0;
}

// Line diff for the approval card: a plain LCS, fine for pages of a few hundred lines.
export function diffLines(oldText, newText) {
  const a = oldText ? oldText.split('\n') : [], b = newText.split('\n');
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: a[i] }); i++; }
    else { out.push({ t: '+', s: b[j] }); j++; }
  }
  while (i < n) out.push({ t: '-', s: a[i++] });
  while (j < m) out.push({ t: '+', s: b[j++] });
  return out;
}

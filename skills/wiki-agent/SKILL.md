---
name: wiki-agent
description: Search, ask, and maintain a Markdown wiki built by Wiki Agent, where every sentence cites its source line. Use when the user asks a question their documents should answer, wants new files in raw/ folded into wiki pages, or before writing anything public that mentions a client, a link, a price, or an ID that the wiki records.
---

# Wiki Agent

A Wiki Agent folder has three parts:

- `raw/`: source documents as the user dropped them. Never edit these.
- `wiki/`: pages the agent maintains. Every fact ends with a citation to a `raw/` file and line.
- `_schema.md`: the entity types, relations, and rules for this wiki. Read it before writing.

## Commands

Run from the wiki-agent checkout, `<folder>` is the wiki folder.

```bash
node bin/wiki.js <folder> search "<words>"     # path#line hits in wiki/ and raw/
node bin/wiki.js <folder> ask "<question>"     # cited answer, writes refused
node bin/wiki.js <folder> fold --agent codex   # fold new raw/ files into pages, then lint
node bin/wiki.js <folder> lint                 # broken links, missing citations
node bin/wiki.js <folder> serve --port 7789    # MCP server for any client
```

When the MCP server is running, prefer its tools (`search`, `read_page`, `write_page`) over the shell.

## Rules

1. Answer from the wiki first. Quote the `path#line` you used. If the wiki has nothing, say so instead of guessing.
2. Write only through `write_page` (MCP) or `fold`. Do not edit files under `wiki/` with your own file tools: the approval and the log depend on it.
3. Every new sentence needs a citation to a line in `raw/`. A fact with no source is not written.
4. New facts go in as a dated snapshot under `raw/` first, then `fold`.
5. Run `lint` after writing and fix what it reports.

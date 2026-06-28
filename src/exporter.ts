// Pure, browser-free conversion between notes and Markdown.
// Each note's id + timestamps ride in a single HTML comment that acts as the
// sole record delimiter. Bodies are captured verbatim between delimiters, so
// note text may contain '#', '---', or anything else without being mangled.
// See exporter.test.ts.

import type { Note } from "./notes";

// Anchored to a full line so a stray '<!--' inside note text can't be mistaken
// for a record boundary.
const META_RE = /^<!--\s*id:\s*(\S+)\s+createdAt:\s*(\d+)\s+updatedAt:\s*(\d+)\s*-->$/;

export interface ParseDeps {
  now: () => number;
  uid: () => string;
}

export function notesToMarkdown(notes: Note[], generatedAt: number): string {
  const header = [
    "# Voice Notes",
    "",
    `<!-- voice-notes-export v1 — ${new Date(generatedAt).toISOString()} -->`,
    "",
  ].join("\n");

  const blocks = notes.map((n) => {
    const meta = `<!-- id: ${n.id} createdAt: ${n.createdAt} updatedAt: ${n.updatedAt} -->`;
    return `${meta}\n${n.text}`;
  });

  return `${header}${blocks.join("\n\n")}\n`;
}

/**
 * Parse Markdown back into notes. Our own exports round-trip exactly (the
 * metadata comment delimits each note; the body in between is verbatim).
 * Hand-written Markdown with no metadata falls back to one note per
 * `---`-separated block, with fresh ids/timestamps.
 */
export function markdownToNotes(md: string, deps: ParseDeps): Note[] {
  const notes: Note[] = [];
  let current: Note | null = null;
  let body: string[] = [];

  const flush = () => {
    if (current) {
      current.text = body.join("\n").trim();
      if (current.text) notes.push(current);
    }
    current = null;
    body = [];
  };

  for (const line of md.split(/\r?\n/)) {
    const m = line.match(META_RE);
    if (m) {
      const [, id, createdAt, updatedAt] = m;
      if (!id || !createdAt || !updatedAt) continue;
      flush();
      current = { id, text: "", createdAt: Number(createdAt), updatedAt: Number(updatedAt) };
      continue;
    }
    // Everything between metadata comments is note body, captured verbatim.
    if (current) body.push(line);
  }
  flush();

  if (notes.length > 0) return notes;
  return parsePlain(md, deps);
}

function parsePlain(md: string, deps: ParseDeps): Note[] {
  const notes: Note[] = [];
  for (const chunk of md.split(/^\s*---\s*$/m)) {
    const text = chunk.trim();
    if (!text) continue;
    const ts = deps.now();
    notes.push({ id: deps.uid(), text, createdAt: ts, updatedAt: ts });
  }
  return notes;
}

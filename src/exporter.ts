// Pure, browser-free conversion between notes and Markdown.
// Metadata (id + timestamps) rides in HTML comments so exports stay readable
// Markdown but still round-trip losslessly. See exporter.test.ts.

import type { Note } from "./notes";

const META_RE = /<!--\s*id:\s*(\S+)\s+createdAt:\s*(\d+)\s+updatedAt:\s*(\d+)\s*-->/;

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
    const heading = `## ${new Date(n.createdAt).toLocaleString()}`;
    const meta = `<!-- id: ${n.id} createdAt: ${n.createdAt} updatedAt: ${n.updatedAt} -->`;
    return [heading, meta, "", n.text, ""].join("\n");
  });

  return `${header}${blocks.join("\n---\n\n")}\n`;
}

/**
 * Parse Markdown back into notes. Our own exports round-trip exactly (metadata
 * comments are honored). Hand-written Markdown with no metadata falls back to
 * one note per `---`-separated block, with fresh ids/timestamps.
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
      current = {
        id,
        text: "",
        createdAt: Number(createdAt),
        updatedAt: Number(updatedAt),
      };
      continue;
    }
    // Skip structural lines (the cosmetic `## heading` and `---` separator);
    // everything else between metadata comments is note body.
    if (current) {
      const t = line.trim();
      if (t !== "---" && !t.startsWith("#")) body.push(line);
    }
  }
  flush();

  if (notes.length > 0) return notes;
  return parsePlain(md, deps);
}

function parsePlain(md: string, deps: ParseDeps): Note[] {
  const notes: Note[] = [];
  for (const chunk of md.split(/^\s*---\s*$/m)) {
    const text = chunk
      .split(/\r?\n/)
      .filter((l) => {
        const t = l.trim();
        return t !== "" && !t.startsWith("#") && !t.startsWith("<!--");
      })
      .join("\n")
      .trim();
    if (!text) continue;
    const ts = deps.now();
    notes.push({ id: deps.uid(), text, createdAt: ts, updatedAt: ts });
  }
  return notes;
}

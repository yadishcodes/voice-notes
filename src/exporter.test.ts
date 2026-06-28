import { describe, expect, it } from "vitest";
import { markdownToNotes, notesToMarkdown } from "./exporter";
import type { Note } from "./notes";

function counterDeps() {
  let n = 0;
  return { now: () => 100, uid: () => `gen-${++n}` };
}

describe("exporter", () => {
  it("round-trips notes through Markdown losslessly", () => {
    const notes: Note[] = [
      { id: "a", text: "buy milk", createdAt: 1000, updatedAt: 1000 },
      { id: "b", text: "line one\nline two", createdAt: 2000, updatedAt: 3000 },
    ];
    const md = notesToMarkdown(notes, 5000);
    expect(markdownToNotes(md, counterDeps())).toEqual(notes);
  });

  it("preserves order and ignores cosmetic headings", () => {
    const notes: Note[] = [
      { id: "x", text: "first", createdAt: 10, updatedAt: 10 },
      { id: "y", text: "second", createdAt: 20, updatedAt: 20 },
    ];
    const parsed = markdownToNotes(notesToMarkdown(notes, 0), counterDeps());
    expect(parsed.map((n) => n.id)).toEqual(["x", "y"]);
  });

  it("preserves '#' and '---' lines inside note text (no data loss)", () => {
    const notes: Note[] = [
      { id: "a", text: "# Shopping list\n- milk\n- eggs", createdAt: 1, updatedAt: 1 },
      { id: "b", text: "before\n---\nafter", createdAt: 2, updatedAt: 2 },
    ];
    const md = notesToMarkdown(notes, 0);
    expect(markdownToNotes(md, counterDeps())).toEqual(notes);
  });

  it("falls back to one note per block for plain Markdown, keeping headings", () => {
    const plain = "## Groceries\nmilk, eggs\n\n---\n\nsecond note\n";
    const parsed = markdownToNotes(plain, counterDeps());
    expect(parsed.map((n) => n.text)).toEqual(["## Groceries\nmilk, eggs", "second note"]);
    expect(parsed.map((n) => n.id)).toEqual(["gen-1", "gen-2"]);
    expect(parsed[0]?.createdAt).toBe(100);
  });

  it("returns nothing for empty input", () => {
    expect(markdownToNotes("   \n\n", counterDeps())).toEqual([]);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { NotesStore, type StorageLike, StorageWriteError } from "./notes";

const STORAGE_KEY = "voice-notes/v1";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** Narrow `T | undefined` to `T`, failing the test if absent. Avoids `!`. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value, got undefined");
  return value;
}

function makeStore() {
  let clock = 1_000;
  let counter = 0;
  return new NotesStore({
    storage: new MemoryStorage(),
    now: () => ++clock, // strictly increasing so ordering is deterministic
    uid: () => `id-${++counter}`,
  });
}

describe("NotesStore", () => {
  let store: NotesStore;
  beforeEach(() => {
    store = makeStore();
  });

  it("starts empty", () => {
    expect(store.list()).toEqual([]);
  });

  it("adds a note and trims whitespace", () => {
    const note = store.add("  hello world  ");
    expect(note?.text).toBe("hello world");
    expect(store.list()).toHaveLength(1);
  });

  it("ignores empty or whitespace-only notes", () => {
    expect(store.add("")).toBeUndefined();
    expect(store.add("   ")).toBeUndefined();
    expect(store.list()).toHaveLength(0);
  });

  it("lists newest first", () => {
    store.add("first");
    store.add("second");
    expect(store.list().map((n) => n.text)).toEqual(["second", "first"]);
  });

  it("updates an existing note and bumps updatedAt", () => {
    const note = must(store.add("draft"));
    const updated = must(store.update(note.id, "final"));
    expect(updated.text).toBe("final");
    expect(updated.updatedAt).toBeGreaterThan(updated.createdAt);
  });

  it("returns undefined when updating a missing note", () => {
    expect(store.update("nope", "x")).toBeUndefined();
  });

  it("removes a note", () => {
    const note = must(store.add("temp"));
    expect(store.remove(note.id)).toBe(true);
    expect(store.list()).toHaveLength(0);
    expect(store.remove(note.id)).toBe(false);
  });

  it("searches case-insensitively", () => {
    store.add("Buy milk");
    store.add("Call dentist");
    expect(store.search("MILK").map((n) => n.text)).toEqual(["Buy milk"]);
    expect(store.search("")).toHaveLength(2);
  });

  it("persists across store instances sharing storage", () => {
    const storage = new MemoryStorage();
    const deps = { storage, now: () => 42, uid: () => "fixed" };
    new NotesStore(deps).add("persisted");
    expect(new NotesStore(deps).list().map((n) => n.text)).toEqual(["persisted"]);
  });

  it("drops malformed entries from corrupt storage", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: "ok", text: "good", createdAt: 1, updatedAt: 1 },
        { id: "bad" }, // missing fields
        "not an object",
        null,
      ]),
    );
    const s = new NotesStore({ storage, now: () => 0, uid: () => "x" });
    expect(s.list().map((n) => n.text)).toEqual(["good"]);
  });

  it("tolerates non-JSON storage without throwing", () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEY, "{ not json");
    const s = new NotesStore({ storage, now: () => 0, uid: () => "x" });
    expect(s.list()).toEqual([]);
  });

  it("wraps storage failures in StorageWriteError", () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
    };
    const s = new NotesStore({ storage, now: () => 0, uid: () => "x" });
    expect(() => s.add("boom")).toThrow(StorageWriteError);
  });
});

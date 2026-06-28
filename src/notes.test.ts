import { beforeEach, describe, expect, it } from "vitest";
import { MemoryBackend, type Note, type NotesBackend, NotesStore } from "./notes";

function makeStore(backend: NotesBackend = new MemoryBackend()) {
  let clock = 1_000;
  let counter = 0;
  return new NotesStore({
    backend,
    now: () => ++clock, // strictly increasing so ordering is deterministic
    uid: () => `id-${++counter}`,
    debounceMs: 0,
  });
}

/** Helper: a store hydrated from given initial notes. */
async function hydrated(initial: Note[] = []) {
  const store = makeStore(new MemoryBackend(initial));
  await store.hydrate();
  return store;
}

describe("NotesStore", () => {
  let store: NotesStore;
  beforeEach(async () => {
    store = await hydrated();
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
    const note = store.add("draft");
    const updated = store.update(note?.id ?? "", "final");
    expect(updated?.text).toBe("final");
    expect(updated && updated.updatedAt > updated.createdAt).toBe(true);
  });

  it("returns undefined when updating a missing note", () => {
    expect(store.update("nope", "x")).toBeUndefined();
  });

  it("removes a note", () => {
    const note = store.add("temp");
    expect(store.remove(note?.id ?? "")).toBe(true);
    expect(store.list()).toHaveLength(0);
    expect(store.remove(note?.id ?? "")).toBe(false);
  });

  it("searches case-insensitively", () => {
    store.add("Buy milk");
    store.add("Call dentist");
    expect(store.search("MILK").map((n) => n.text)).toEqual(["Buy milk"]);
    expect(store.search("")).toHaveLength(2);
  });
});

describe("NotesStore persistence", () => {
  it("flushes saves to the backend and reloads them in a fresh store", async () => {
    const backend = new MemoryBackend();
    const a = makeStore(backend);
    await a.hydrate();
    a.add("persisted");
    await a.flush();

    const b = makeStore(backend);
    await b.hydrate();
    expect(b.list().map((n) => n.text)).toEqual(["persisted"]);
  });

  it("drops malformed entries loaded from the backend", async () => {
    const junkBackend: NotesBackend = {
      load: () =>
        Promise.resolve([
          { id: "ok", text: "good", createdAt: 1, updatedAt: 1 },
          { id: "bad" } as unknown as Note,
          "nope" as unknown as Note,
        ]),
      save: () => Promise.resolve(),
    };
    const store = makeStore(junkBackend);
    await store.hydrate();
    expect(store.list().map((n) => n.text)).toEqual(["good"]);
  });

  it("surfaces save failures via onSaveError and stays pending", async () => {
    const errors: unknown[] = [];
    const failing: NotesBackend = {
      load: () => Promise.resolve([]),
      save: () => Promise.reject(new Error("network down")),
    };
    const store = new NotesStore({
      backend: failing,
      now: () => 1,
      uid: () => "x",
      debounceMs: 0,
      onSaveError: (e) => errors.push(e),
    });
    await store.hydrate();
    store.add("boom");
    await store.flush();
    expect(errors).toHaveLength(1);
    expect(store.hasPendingSave()).toBe(true);
  });
});

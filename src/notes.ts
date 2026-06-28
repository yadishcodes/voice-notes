// Pure, browser-free notes model + store.
// All side effects (storage, clock, id generation) are injected so this is
// fully unit-testable without a DOM. See notes.test.ts.

export interface Note {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** Minimal subset of the Web Storage API we depend on. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StoreDeps {
  storage: StorageLike;
  now: () => number;
  uid: () => string;
}

const STORAGE_KEY = "voice-notes/v1";

/** Thrown when persistence fails (e.g. localStorage quota exceeded). */
export class StorageWriteError extends Error {
  constructor(cause: unknown) {
    super("Failed to save notes to storage.");
    this.name = "StorageWriteError";
    this.cause = cause;
  }
}

function isNote(value: unknown): value is Note {
  if (typeof value !== "object" || value === null) return false;
  const n = value as Record<string, unknown>;
  return (
    typeof n.id === "string" &&
    typeof n.text === "string" &&
    typeof n.createdAt === "number" &&
    typeof n.updatedAt === "number"
  );
}

function read(storage: StorageLike): Note[] {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    // Validate shape rather than trusting tampered/corrupt storage; drop junk.
    return Array.isArray(parsed) ? parsed.filter(isNote) : [];
  } catch {
    return [];
  }
}

function write(storage: StorageLike, notes: Note[]): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(notes));
  } catch (cause) {
    throw new StorageWriteError(cause);
  }
}

export class NotesStore {
  constructor(private readonly deps: StoreDeps) {}

  /** Notes, newest first. */
  list(): Note[] {
    return read(this.deps.storage).sort((a, b) => b.createdAt - a.createdAt);
  }

  add(text: string): Note | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const ts = this.deps.now();
    const note: Note = {
      id: this.deps.uid(),
      text: trimmed,
      createdAt: ts,
      updatedAt: ts,
    };
    const notes = read(this.deps.storage);
    notes.push(note);
    write(this.deps.storage, notes);
    return note;
  }

  update(id: string, text: string): Note | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const notes = read(this.deps.storage);
    const note = notes.find((n) => n.id === id);
    if (!note) return undefined;
    note.text = trimmed;
    note.updatedAt = this.deps.now();
    write(this.deps.storage, notes);
    return note;
  }

  remove(id: string): boolean {
    const notes = read(this.deps.storage);
    const next = notes.filter((n) => n.id !== id);
    if (next.length === notes.length) return false;
    write(this.deps.storage, next);
    return true;
  }

  /**
   * Merge incoming notes (e.g. from an import) by id. New ids are added;
   * existing ids are overwritten only by a strictly newer `updatedAt`.
   */
  merge(incoming: Note[]): { added: number; updated: number } {
    const byId = new Map(read(this.deps.storage).map((n) => [n.id, n]));
    let added = 0;
    let updated = 0;
    for (const note of incoming) {
      const existing = byId.get(note.id);
      if (!existing) {
        byId.set(note.id, note);
        added++;
      } else if (note.updatedAt > existing.updatedAt) {
        byId.set(note.id, note);
        updated++;
      }
    }
    write(this.deps.storage, [...byId.values()]);
    return { added, updated };
  }

  search(query: string): Note[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.list();
    return this.list().filter((n) => n.text.toLowerCase().includes(q));
  }
}

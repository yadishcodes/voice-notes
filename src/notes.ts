// Notes model + store. Reads/mutations are synchronous against an in-memory
// cache; persistence is an injected async backend (Drive in the app, an
// in-memory fake in tests). The cache is loaded once via hydrate(), mutated
// synchronously, and saved with a debounced write-through. See notes.test.ts.

export interface Note {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** Async persistence target for notes (one user's whole note set). */
export interface NotesBackend {
  load(): Promise<Note[]>;
  save(notes: Note[]): Promise<void>;
}

export interface StoreDeps {
  backend: NotesBackend;
  now: () => number;
  uid: () => string;
  /** Called when a background (debounced) save rejects. */
  onSaveError?: (err: unknown) => void;
  /** Debounce window for write-through saves (ms). Default 800. */
  debounceMs?: number;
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

/** In-memory backend for tests and offline fallback. */
export class MemoryBackend implements NotesBackend {
  saveCount = 0;
  private notes: Note[];
  constructor(initial: Note[] = []) {
    this.notes = initial.map((n) => ({ ...n }));
  }
  load(): Promise<Note[]> {
    return Promise.resolve(this.notes.map((n) => ({ ...n })));
  }
  save(notes: Note[]): Promise<void> {
    this.saveCount++;
    this.notes = notes.map((n) => ({ ...n }));
    return Promise.resolve();
  }
}

export class NotesStore {
  private cache: Note[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending = false;
  private saving: Promise<void> | null = null;

  constructor(private readonly deps: StoreDeps) {}

  /** Load notes from the backend into the cache. Call once after sign-in. */
  async hydrate(): Promise<void> {
    const loaded = await this.deps.backend.load();
    this.cache = loaded.filter(isNote);
  }

  /** Notes, newest first. */
  list(): Note[] {
    return [...this.cache].sort((a, b) => b.createdAt - a.createdAt);
  }

  add(text: string): Note | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const ts = this.deps.now();
    const note: Note = { id: this.deps.uid(), text: trimmed, createdAt: ts, updatedAt: ts };
    this.cache = [...this.cache, note];
    this.scheduleSave();
    return note;
  }

  update(id: string, text: string): Note | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const existing = this.cache.find((n) => n.id === id);
    if (!existing) return undefined;
    const updated: Note = { ...existing, text: trimmed, updatedAt: this.deps.now() };
    this.cache = this.cache.map((n) => (n.id === id ? updated : n));
    this.scheduleSave();
    return updated;
  }

  remove(id: string): boolean {
    const next = this.cache.filter((n) => n.id !== id);
    if (next.length === this.cache.length) return false;
    this.cache = next;
    this.scheduleSave();
    return true;
  }

  /**
   * Merge incoming notes (e.g. from an import) by id. New ids are added;
   * existing ids are overwritten only by a strictly newer `updatedAt`.
   */
  merge(incoming: Note[]): { added: number; updated: number } {
    const byId = new Map(this.cache.map((n) => [n.id, n]));
    let added = 0;
    let updated = 0;
    for (const note of incoming) {
      if (!isNote(note)) continue;
      const existing = byId.get(note.id);
      if (!existing) {
        byId.set(note.id, note);
        added++;
      } else if (note.updatedAt > existing.updatedAt) {
        byId.set(note.id, note);
        updated++;
      }
    }
    this.cache = [...byId.values()];
    if (added || updated) this.scheduleSave();
    return { added, updated };
  }

  search(query: string): Note[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.list();
    return this.list().filter((n) => n.text.toLowerCase().includes(q));
  }

  /** True while a save is queued or has failed and awaits retry. */
  hasPendingSave(): boolean {
    return this.pending;
  }

  private scheduleSave(): void {
    this.pending = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.deps.debounceMs ?? 800);
  }

  /** Force an immediate write-through of the current cache to the backend. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pending) return this.saving ?? Promise.resolve();
    this.pending = false;
    const snapshot = [...this.cache];
    this.saving = this.deps.backend.save(snapshot).catch((err) => {
      this.pending = true; // keep dirty so a later flush retries
      this.deps.onSaveError?.(err);
    });
    return this.saving;
  }
}

// Wrapper around the File System Access API (Chromium only). Lets the user pick
// one file once, then rewrite it on a timer without re-prompting. The chosen
// handle is persisted in IndexedDB so it can be resumed after a reload (with a
// fresh permission grant, which the browser requires on a user gesture).

interface WritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}
export interface FileHandleLike {
  name: string;
  createWritable(): Promise<WritableLike>;
  queryPermission?(d: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission?(d: { mode: "readwrite" }): Promise<PermissionState>;
}
type SavePicker = (opts?: {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileHandleLike>;

function picker(): SavePicker | undefined {
  return (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
}

export function isAutoSaveSupported(): boolean {
  return typeof picker() === "function";
}

/** Open the OS save dialog. Returns null if unsupported or the user cancels. */
export async function pickFile(suggestedName: string): Promise<FileHandleLike | null> {
  const show = picker();
  if (!show) return null;
  try {
    return await show({
      suggestedName,
      types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }],
    });
  } catch {
    return null; // user dismissed the picker
  }
}

export async function ensurePermission(handle: FileHandleLike): Promise<boolean> {
  if (!handle.queryPermission) return true;
  const opts = { mode: "readwrite" } as const;
  if ((await handle.queryPermission(opts)) === "granted") return true;
  if (handle.requestPermission && (await handle.requestPermission(opts)) === "granted") {
    return true;
  }
  return false;
}

export async function writeFile(handle: FileHandleLike, contents: string): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(contents);
  await writable.close();
}

// --- handle persistence via IndexedDB (localStorage can't hold a handle) ---
const DB = "voice-notes";
const STORE = "handles";
const KEY = "export";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function rememberHandle(handle: FileHandleLike): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(handle, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function recallHandle(): Promise<FileHandleLike | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve((req.result as FileHandleLike | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

import "./style.css";
import {
  type FileHandleLike,
  ensurePermission,
  isAutoSaveSupported,
  pickFile,
  recallHandle,
  rememberHandle,
  writeFile,
} from "./autosave";
import { markdownToNotes, notesToMarkdown } from "./exporter";
import { type Note, NotesStore, StorageWriteError } from "./notes";
import { type Recognizer, createRecognizer, isSpeechSupported } from "./speech";

const now = () => Date.now();
const uid = () => crypto.randomUUID();

const store = new NotesStore({ storage: window.localStorage, now, uid });
const parseDeps = { now, uid };
const INTERVAL_KEY = "voice-notes/autosave-interval";

// --- element handles ---
const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element: ${sel}`);
  return el;
};

const recordBtn = $<HTMLButtonElement>("#record");
const recordLabel = $<HTMLSpanElement>(".record-label");
const transcriptEl = $<HTMLDivElement>("#transcript");
const saveBtn = $<HTMLButtonElement>("#save");
const clearBtn = $<HTMLButtonElement>("#clear");
const exportBtn = $<HTMLButtonElement>("#export");
const importInput = $<HTMLInputElement>("#import");
const intervalSelect = $<HTMLSelectElement>("#interval");
const resumeBtn = $<HTMLButtonElement>("#resume");
const autosaveStatus = $<HTMLParagraphElement>("#autosave-status");
const searchInput = $<HTMLInputElement>("#search");
const listEl = $<HTMLUListElement>("#notes");
const emptyEl = $<HTMLParagraphElement>("#empty");
const statusEl = $<HTMLParagraphElement>("#status");
const composerEl = $<HTMLElement>("#composer");
const settingsToggle = $<HTMLButtonElement>("#settings-toggle");
const settingsPanel = $<HTMLElement>("#settings-panel");
const settingsClose = $<HTMLButtonElement>("#settings-close");
const settingsBackdrop = $<HTMLDivElement>("#settings-backdrop");
const themeToggle = $<HTMLInputElement>("#theme-toggle");

const THEME_KEY = "voice-notes/theme";

// --- transcript draft state ---
let committed = "";
let interim = "";
let listening = false;
let recognizer: Recognizer | null = null;

// --- export/sync state ---
// `dirty` = there are notes not yet written to the auto-save file.
let dirty = false;
let autosaveHandle: FileHandleLike | null = null;
let autosaveTimer: number | null = null;

function draft(): string {
  return `${committed} ${interim}`.trim();
}

function renderTranscript(): void {
  const text = draft();
  transcriptEl.classList.toggle("placeholder", text === "");
  transcriptEl.textContent = text || "Press “Record” and start speaking…";
  saveBtn.disabled = text === "";
  // Clear doubles as "cancel/close" for the composer, so keep it enabled.
  clearBtn.disabled = false;
}

function setStatus(msg: string, isError = false): void {
  statusEl.textContent = msg;
  statusEl.classList.toggle("error", isError);
}

function setAutosaveStatus(msg: string, isError = false): void {
  autosaveStatus.textContent = msg;
  autosaveStatus.classList.toggle("error", isError);
}

function markDirty(): void {
  dirty = true;
}

function showComposer(): void {
  composerEl.hidden = false;
}

function hideComposer(): void {
  composerEl.hidden = true;
}

// --- recording ---
function startListening(): void {
  showComposer();
  recognizer = createRecognizer({
    onResult: (text, isFinal) => {
      if (isFinal) {
        committed = `${committed} ${text}`.trim();
        interim = "";
      } else {
        interim = text;
      }
      renderTranscript();
    },
    onError: (message) => {
      setStatus(`Mic error: ${message}`, true);
      stopListening();
    },
    onEnd: () => {
      // Chrome fires onend after a silence pause even with continuous=true.
      // If the user hasn't pressed Stop (listening still true), resume so a
      // long dictation isn't silently cut off mid-thought.
      if (listening) {
        try {
          recognizer?.start();
        } catch {
          stopListening();
        }
      }
    },
  });
  if (!recognizer) {
    setStatus("Speech recognition unavailable in this browser.", true);
    return;
  }
  recognizer.start();
  listening = true;
  recordLabel.textContent = "Stop";
  recordBtn.classList.add("recording");
  setStatus("Listening…");
}

function stopListening(): void {
  try {
    recognizer?.stop();
  } catch {
    // stop() on an already-ended recognizer throws; safe to ignore.
  }
  recognizer = null;
  listening = false;
  recordLabel.textContent = "Record";
  recordBtn.classList.remove("recording");
  setStatus("");
}

function toggleRecording(): void {
  if (listening) stopListening();
  else startListening();
}

function resetDraft(): void {
  committed = "";
  interim = "";
  renderTranscript();
}

function saveDraft(): void {
  let note: Note | undefined;
  try {
    note = store.add(draft());
  } catch (err) {
    setStatus(
      err instanceof StorageWriteError
        ? "Couldn't save — browser storage is full. Export and delete some notes."
        : "Couldn't save this note.",
      true,
    );
    return;
  }
  if (!note) return;
  if (listening) stopListening();
  resetDraft();
  hideComposer();
  markDirty();
  render();
}

// --- export / import ---
function downloadMarkdown(): void {
  try {
    const md = notesToMarkdown(store.list(), now());
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `voice-notes-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    dirty = false;
    setStatus("Exported to your downloads.");
  } catch {
    setStatus("Export failed.", true);
  }
}

async function importMarkdown(file: File): Promise<void> {
  try {
    const parsed = markdownToNotes(await file.text(), parseDeps);
    const { added, updated } = store.merge(parsed);
    // Mark dirty for update-only imports too, or auto-save/the unload guard
    // would let the imported edits go unwritten.
    if (added > 0 || updated > 0) markDirty();
    render();
    setStatus(`Imported: ${added} new, ${updated} updated.`);
  } catch (err) {
    setStatus(
      err instanceof StorageWriteError
        ? "Import failed — browser storage is full."
        : "Import failed — couldn't read that file.",
      true,
    );
  }
}

// --- auto-save to a chosen file (File System Access API) ---
function clearTimer(): void {
  if (autosaveTimer !== null) {
    window.clearInterval(autosaveTimer);
    autosaveTimer = null;
  }
}

async function autoSaveNow(force = false): Promise<void> {
  if (!autosaveHandle || (!dirty && !force)) return;
  if (!(await ensurePermission(autosaveHandle))) {
    // Re-granting file permission needs a user gesture, so surface the same
    // Resume affordance the startup path uses rather than dying silently.
    setAutosaveStatus("Auto-save paused — click Resume to grant file access again.", true);
    clearTimer();
    resumeBtn.hidden = false;
    return;
  }
  try {
    await writeFile(autosaveHandle, notesToMarkdown(store.list(), now()));
  } catch {
    // File may have been moved/deleted or the disk is full. Don't clear `dirty`
    // so the next tick (or a manual Export) retries; surface the failure.
    setAutosaveStatus(
      `Auto-save to ${autosaveHandle.name} failed — click Resume or use Export.`,
      true,
    );
    clearTimer();
    resumeBtn.hidden = false;
    return;
  }
  dirty = false;
  setAutosaveStatus(`Saved to ${autosaveHandle.name} at ${new Date().toLocaleTimeString()} ✓`);
}

function scheduleAutoSave(intervalMs: number): void {
  clearTimer();
  if (intervalMs <= 0 || !autosaveHandle) return;
  autosaveTimer = window.setInterval(() => void autoSaveNow(), intervalMs);
  setAutosaveStatus(`Auto-saving to ${autosaveHandle.name} every ${intervalMs / 60000} min.`);
}

async function enableAutoSave(intervalMs: number): Promise<void> {
  if (!autosaveHandle) {
    autosaveHandle = await pickFile("voice-notes.md");
    if (!autosaveHandle) {
      // User dismissed the picker: reset to Off everywhere, including the
      // persisted preference, so a reload doesn't claim auto-save is on.
      intervalSelect.value = "0";
      localStorage.setItem(INTERVAL_KEY, "0");
      setAutosaveStatus("Cancelled — no file chosen.");
      return;
    }
    await rememberHandle(autosaveHandle);
  }
  // Persist the interval only once auto-save is actually armed.
  localStorage.setItem(INTERVAL_KEY, String(intervalMs));
  await autoSaveNow(true); // write immediately so the file isn't empty
  scheduleAutoSave(intervalMs);
  resumeBtn.hidden = true;
}

// --- notes list ---
function formatTime(ts: number): string {
  return new Date(ts).toLocaleString();
}

function render(): void {
  const notes = store.search(searchInput.value);
  listEl.replaceChildren(...notes.map(renderNote));
  emptyEl.hidden = notes.length > 0;
  emptyEl.textContent = searchInput.value.trim()
    ? "No notes match your search."
    : "No notes yet. Record your first one above.";
}

function renderNote(note: Note): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "note";

  const p = document.createElement("p");
  p.className = "note-text";
  p.textContent = note.text;

  const meta = document.createElement("div");
  meta.className = "note-meta";
  const time = document.createElement("span");
  time.textContent = formatTime(note.createdAt);

  const del = document.createElement("button");
  del.className = "link-btn";
  del.textContent = "Delete";
  del.addEventListener("click", () => {
    store.remove(note.id);
    markDirty();
    render();
  });

  meta.append(time, del);
  li.append(p, meta);
  return li;
}

// --- wire up ---
recordBtn.addEventListener("click", toggleRecording);
saveBtn.addEventListener("click", saveDraft);
clearBtn.addEventListener("click", () => {
  if (listening) stopListening();
  resetDraft();
  hideComposer();
});
exportBtn.addEventListener("click", downloadMarkdown);
importInput.addEventListener("change", () => {
  const file = importInput.files?.[0];
  if (file) void importMarkdown(file);
  importInput.value = "";
});
intervalSelect.addEventListener("change", () => {
  const ms = Number(intervalSelect.value);
  if (ms <= 0) {
    localStorage.setItem(INTERVAL_KEY, "0");
    clearTimer();
    setAutosaveStatus("Auto-save off.");
    return;
  }
  // enableAutoSave persists the interval only after a file is chosen.
  void enableAutoSave(ms);
});
resumeBtn.addEventListener("click", () => {
  void enableAutoSave(Number(intervalSelect.value) || 300000);
});
searchInput.addEventListener("input", render);

// --- settings drawer ---
function openSettings(): void {
  settingsPanel.hidden = false;
  settingsBackdrop.hidden = false;
}

function closeSettings(): void {
  settingsPanel.hidden = true;
  settingsBackdrop.hidden = true;
}

settingsToggle.addEventListener("click", openSettings);
settingsClose.addEventListener("click", closeSettings);
settingsBackdrop.addEventListener("click", closeSettings);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !settingsPanel.hidden) closeSettings();
});

// --- theme ---
function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  themeToggle.checked = theme === "dark";
}

themeToggle.addEventListener("change", () => {
  const theme = themeToggle.checked ? "dark" : "light";
  applyTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
});

// Native quit guard: nudge to export when there are unsaved-to-file changes.
window.addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// --- startup ---
function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") {
    applyTheme(saved);
    return;
  }
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(prefersDark ? "dark" : "light");
}
initTheme();

if (!isSpeechSupported()) {
  recordBtn.disabled = true;
  showComposer();
  setStatus("Voice input isn't supported here — try Chrome, Edge, or Safari.", true);
}

async function initAutoSave(): Promise<void> {
  if (!isAutoSaveSupported()) {
    intervalSelect.disabled = true;
    setAutosaveStatus("Auto-save needs Chrome or Edge. Use Export instead.");
    return;
  }
  const savedInterval = localStorage.getItem(INTERVAL_KEY) ?? "0";
  intervalSelect.value = savedInterval;
  // A remembered file can't be written to without a fresh user gesture, so
  // offer a Resume button rather than silently failing on a timer.
  const remembered = await recallHandle();
  if (remembered && Number(savedInterval) > 0) {
    autosaveHandle = remembered;
    resumeBtn.hidden = false;
    setAutosaveStatus(`Click Resume to auto-save to ${remembered.name}.`);
  }
}

renderTranscript();
render();
void initAutoSave();

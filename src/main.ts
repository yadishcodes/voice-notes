import "./style.css";
import {
  AuthCancelledError,
  AuthExpiredError,
  type AuthSession,
  currentSession,
  initAuth,
  loadGis,
  signIn,
  signOut,
} from "./auth";
import { DriveBackend } from "./drive";
import { markdownToNotes, notesToMarkdown } from "./exporter";
import { type Note, NotesStore } from "./notes";
import { type Recognizer, createRecognizer, isSpeechSupported } from "./speech";

const now = () => Date.now();
const uid = () => crypto.randomUUID();
const THEME_KEY = "voice-notes/theme";
const CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ?? "";

// --- element handles ---
const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element: ${sel}`);
  return el;
};

const signinSection = $<HTMLElement>("#signin");
const googleSigninBtn = $<HTMLButtonElement>("#google-signin");
const signinError = $<HTMLParagraphElement>("#signin-error");
const appLoading = $<HTMLDivElement>("#app-loading");
const authBanner = $<HTMLButtonElement>("#auth-banner");
const mainEl = $<HTMLElement>("main");

const recordBtn = $<HTMLButtonElement>("#record");
const recordLabel = $<HTMLSpanElement>(".record-label");
const composerEl = $<HTMLElement>("#composer");
const transcriptEl = $<HTMLDivElement>("#transcript");
const saveBtn = $<HTMLButtonElement>("#save");
const clearBtn = $<HTMLButtonElement>("#clear");
const exportBtn = $<HTMLButtonElement>("#export");
const importInput = $<HTMLInputElement>("#import");
const searchInput = $<HTMLInputElement>("#search");
const listEl = $<HTMLUListElement>("#notes");
const emptyEl = $<HTMLParagraphElement>("#empty");
const statusEl = $<HTMLParagraphElement>("#status");

const settingsToggle = $<HTMLButtonElement>("#settings-toggle");
const settingsPanel = $<HTMLElement>("#settings-panel");
const settingsClose = $<HTMLButtonElement>("#settings-close");
const settingsBackdrop = $<HTMLDivElement>("#settings-backdrop");
const themeToggle = $<HTMLInputElement>("#theme-toggle");
const signoutBtn = $<HTMLButtonElement>("#signout");
const userName = $<HTMLDivElement>("#user-name");
const userEmail = $<HTMLDivElement>("#user-email");
const userAvatar = $<HTMLImageElement>("#user-avatar");
const syncStatus = $<HTMLParagraphElement>("#sync-status");

// --- state ---
let store: NotesStore | null = null;
let committed = "";
let interim = "";
let listening = false;
let recognizer: Recognizer | null = null;

// --- small helpers ---
function draft(): string {
  return `${committed} ${interim}`.trim();
}

function setStatus(msg: string, isError = false): void {
  statusEl.textContent = msg;
  statusEl.classList.toggle("error", isError);
}

function setSyncStatus(msg: string, isError = false): void {
  syncStatus.textContent = msg;
  syncStatus.classList.toggle("error", isError);
}

function showComposer(): void {
  composerEl.hidden = false;
}

function hideComposer(): void {
  composerEl.hidden = true;
}

function renderTranscript(): void {
  const text = draft();
  transcriptEl.classList.toggle("placeholder", text === "");
  transcriptEl.textContent = text || "Press “Record” and start speaking…";
  saveBtn.disabled = text === "";
  clearBtn.disabled = false; // Clear doubles as "cancel/close"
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
      // Chrome ends on a silence pause even with continuous=true; resume if the
      // user hasn't pressed Stop, so long dictation isn't cut off.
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
  if (!store) return;
  const note = store.add(draft());
  if (!note) return;
  if (listening) stopListening();
  resetDraft();
  hideComposer();
  render();
}

// --- export / import ---
function downloadMarkdown(): void {
  if (!store) return;
  try {
    const md = notesToMarkdown(store.list(), now());
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `voice-notes-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    setSyncStatus("Exported to your downloads.");
  } catch {
    setSyncStatus("Export failed.", true);
  }
}

async function importMarkdown(file: File): Promise<void> {
  if (!store) return;
  try {
    const parsed = markdownToNotes(await file.text(), { now, uid });
    const { added, updated } = store.merge(parsed);
    render();
    await store.flush(); // make the import durable before reporting
    setSyncStatus(`Imported: ${added} new, ${updated} updated.`);
  } catch {
    setSyncStatus("Import failed — couldn't read that file.", true);
  }
}

// --- notes list ---
function formatTime(ts: number): string {
  return new Date(ts).toLocaleString();
}

function render(): void {
  if (!store) return;
  const notes = store.search(searchInput.value);
  listEl.replaceChildren(...notes.map(renderNote));
  emptyEl.hidden = notes.length > 0;
  emptyEl.textContent = searchInput.value.trim()
    ? "No notes match your search."
    : "No notes yet. Tap Record to capture your first one.";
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
    store?.remove(note.id);
    render();
  });

  meta.append(time, del);
  li.append(p, meta);
  return li;
}

// --- auth-driven screen states ---
function showSignIn(error = ""): void {
  signinSection.hidden = false;
  appLoading.hidden = true;
  mainEl.hidden = true;
  recordBtn.hidden = true;
  hideComposer();
  closeSettings();
  signinError.textContent = error;
}

function showLoading(): void {
  signinSection.hidden = true;
  appLoading.hidden = false;
  mainEl.hidden = true;
  recordBtn.hidden = true;
}

function showApp(): void {
  signinSection.hidden = true;
  appLoading.hidden = true;
  mainEl.hidden = false;
  recordBtn.hidden = false;
}

function renderIdentity(p: AuthSession["profile"]): void {
  userName.textContent = p.name;
  userEmail.textContent = p.email;
  if (p.picture) {
    userAvatar.src = p.picture;
    userAvatar.hidden = false;
  } else {
    userAvatar.hidden = true;
  }
}

function onSaveError(err: unknown): void {
  if (err instanceof AuthExpiredError) {
    authBanner.hidden = false;
    return;
  }
  setSyncStatus("Couldn't sync to Drive — will retry.", true);
}

async function initApp(session: AuthSession): Promise<void> {
  store = new NotesStore({ backend: new DriveBackend(), now, uid, onSaveError });
  renderIdentity(session.profile);
  showLoading();
  try {
    await store.hydrate();
  } catch (err) {
    showSignIn(
      err instanceof AuthExpiredError
        ? "Your session expired. Please sign in again."
        : "Couldn't load your notes from Drive.",
    );
    store = null;
    return;
  }
  if (!isSpeechSupported()) {
    recordBtn.disabled = true;
    recordBtn.title = "Voice input needs Chrome, Edge, or Safari.";
  }
  showApp();
  setSyncStatus("Synced with Drive ✓");
  render();
}

// --- settings drawer ---
function openSettings(): void {
  settingsPanel.hidden = false;
  settingsBackdrop.hidden = false;
}

function closeSettings(): void {
  settingsPanel.hidden = true;
  settingsBackdrop.hidden = true;
}

// --- theme ---
function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  themeToggle.checked = theme === "dark";
}

function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") {
    applyTheme(saved);
    return;
  }
  applyTheme(window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}

// --- wire up (handlers reference `store` and guard on null) ---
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
searchInput.addEventListener("input", render);

settingsToggle.addEventListener("click", openSettings);
settingsClose.addEventListener("click", closeSettings);
settingsBackdrop.addEventListener("click", closeSettings);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !settingsPanel.hidden) closeSettings();
});

themeToggle.addEventListener("change", () => {
  const theme = themeToggle.checked ? "dark" : "light";
  applyTheme(theme);
  localStorage.setItem(THEME_KEY, theme);
});

googleSigninBtn.addEventListener("click", async () => {
  signinError.textContent = "";
  googleSigninBtn.disabled = true;
  try {
    const session = await signIn();
    await initApp(session);
  } catch (err) {
    if (!(err instanceof AuthCancelledError)) {
      showSignIn(err instanceof Error ? err.message : "Sign-in failed.");
    }
  } finally {
    googleSigninBtn.disabled = false;
  }
});

signoutBtn.addEventListener("click", async () => {
  await store?.flush();
  await signOut();
  store = null;
  showSignIn();
});

authBanner.addEventListener("click", async () => {
  try {
    await signIn();
    authBanner.hidden = true;
    await store?.flush();
    setSyncStatus("Synced with Drive ✓");
  } catch {
    // stay on the banner; user can retry
  }
});

// Flush pending Drive saves before the tab closes.
window.addEventListener("beforeunload", (e) => {
  if (store?.hasPendingSave()) {
    void store.flush();
    e.preventDefault();
    e.returnValue = "";
  }
});

// --- startup ---
initTheme();

(async () => {
  if (!CLIENT_ID) {
    googleSigninBtn.disabled = true;
    showSignIn("App not configured — set VITE_GOOGLE_CLIENT_ID to enable sign-in.");
    return;
  }
  try {
    await loadGis();
    initAuth(CLIENT_ID);
  } catch {
    showSignIn("Couldn't load Google sign-in. Check your connection and reload.");
    return;
  }
  // No persisted session in the token model; require an explicit sign-in click.
  if (!currentSession()) showSignIn();
})();

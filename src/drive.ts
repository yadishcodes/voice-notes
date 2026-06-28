// Google Drive REST backend. Persists all of a user's notes as a single JSON
// file ("voice-notes.json") in their own Drive, using the drive.file scope —
// which means the app can only ever see files it created, so the name lookup
// can't collide with the user's other files.

import { forceRefresh, getValidToken } from "./auth";
import type { Note, NotesBackend } from "./notes";

const FILE_NAME = "voice-notes.json";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const BOUNDARY = "voice-notes-multipart-boundary";

function authedFetch(url: string, init: RequestInit, token: string): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
}

/** Fetch with a valid token, refreshing once on a 401 (revoked/expired token). */
async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await authedFetch(url, init, await getValidToken());
  if (res.status !== 401) return res;
  return authedFetch(url, init, await forceRefresh()); // throws AuthExpiredError if it can't
}

export async function findNotesFile(): Promise<string | null> {
  const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const res = await driveFetch(`${API}/files?q=${q}&spaces=drive&fields=files(id)`);
  if (!res.ok) throw new Error(`Drive list failed (${res.status})`);
  const data = (await res.json()) as { files?: { id: string }[] };
  return data.files?.[0]?.id ?? null;
}

export async function createNotesFile(content: string): Promise<string> {
  const metadata = JSON.stringify({ name: FILE_NAME, mimeType: "application/json" });
  const body =
    `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
    `--${BOUNDARY}\r\nContent-Type: application/json\r\n\r\n${content}\r\n` +
    `--${BOUNDARY}--`;
  const res = await driveFetch(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${BOUNDARY}` },
    body,
  });
  if (!res.ok) throw new Error(`Drive create failed (${res.status})`);
  const data = (await res.json()) as { id: string };
  return data.id;
}

export async function readNotesFile(fileId: string): Promise<string> {
  const res = await driveFetch(`${API}/files/${fileId}?alt=media`);
  if (!res.ok) throw new Error(`Drive read failed (${res.status})`);
  return res.text();
}

export async function updateNotesFile(fileId: string, content: string): Promise<void> {
  const res = await driveFetch(`${UPLOAD}/files/${fileId}?uploadType=media`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: content,
  });
  if (!res.ok) throw new Error(`Drive update failed (${res.status})`);
}

export class DriveBackend implements NotesBackend {
  private fileId: string | null = null;

  async load(): Promise<Note[]> {
    this.fileId = await findNotesFile();
    if (!this.fileId) {
      this.fileId = await createNotesFile("[]");
      return [];
    }
    const text = await readNotesFile(this.fileId);
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? (parsed as Note[]) : [];
    } catch {
      return [];
    }
  }

  async save(notes: Note[]): Promise<void> {
    const content = JSON.stringify(notes);
    if (!this.fileId) {
      this.fileId = await findNotesFile();
      if (!this.fileId) {
        this.fileId = await createNotesFile(content);
        return;
      }
    }
    await updateNotesFile(this.fileId, content);
  }
}

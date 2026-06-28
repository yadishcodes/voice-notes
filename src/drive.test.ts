import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the auth layer so the Drive code gets deterministic tokens.
vi.mock("./auth", () => ({
  getValidToken: vi.fn(() => Promise.resolve("tok-1")),
  forceRefresh: vi.fn(() => Promise.resolve("tok-2")),
}));

import * as auth from "./auth";
import { DriveBackend, findNotesFile } from "./drive";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
const callUrl = (i: number) => String(fetchMock.mock.calls[i]?.[0] ?? "");
const callInit = (i: number) => (fetchMock.mock.calls[i]?.[1] ?? {}) as RequestInit;

describe("DriveBackend", () => {
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("creates an empty file on first load when none exists", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ files: [] })) // findNotesFile
      .mockResolvedValueOnce(json({ id: "file-1" })); // createNotesFile
    expect(await new DriveBackend().load()).toEqual([]);
    expect(callUrl(1)).toContain("uploadType=multipart");
    expect(callInit(1).method).toBe("POST");
  });

  it("reads and parses an existing file", async () => {
    const stored = [{ id: "a", text: "hi", createdAt: 1, updatedAt: 1 }];
    fetchMock
      .mockResolvedValueOnce(json({ files: [{ id: "file-1" }] })) // find
      .mockResolvedValueOnce(new Response(JSON.stringify(stored), { status: 200 })); // read
    expect(await new DriveBackend().load()).toEqual(stored);
    expect(callUrl(1)).toContain("alt=media");
  });

  it("updates the existing file on save", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ files: [{ id: "file-1" }] })) // find (load)
      .mockResolvedValueOnce(new Response("[]", { status: 200 })) // read
      .mockResolvedValueOnce(new Response("", { status: 200 })); // update
    const backend = new DriveBackend();
    await backend.load();
    await backend.save([{ id: "a", text: "x", createdAt: 1, updatedAt: 1 }]);
    expect(callUrl(2)).toContain("uploadType=media");
    expect(callInit(2).method).toBe("PATCH");
  });

  it("retries once after a 401 by refreshing the token", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 })) // first attempt
      .mockResolvedValueOnce(json({ files: [] })); // retry succeeds
    expect(await findNotesFile()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(auth.forceRefresh).toHaveBeenCalledTimes(1);
  });
});

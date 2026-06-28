# Voice Notes

Goal:    Speak a note out loud; it transcribes in the browser and saves to your own Google Drive.
Stack:   TypeScript + Vite (inherits top-level defaults: pnpm, Node 22, Vitest, Biome)
Status:  0.2
Scope:   In — Google sign-in, voice capture, live transcript, save/search/delete,
              per-user cloud storage in the user's Google Drive, Markdown export/import,
              light/dark themes.
         Out — a hosted database, audio file storage, self-hosted transcription, email/password login.

## How it works

- **Auth:** Sign in with Google (Google Identity Services, browser token model — no
  client secret, no server). Sign-in is required.
- **Storage:** each user's notes are saved as a single `voice-notes.json` file in **their
  own Google Drive**, using the `drive.file` scope (the app can only ever see files it
  created). Multi-user isolation is automatic — every user only ever touches their own Drive.
- **Transcription:** the browser's built-in **Web Speech API** (client-side).
- The notes store keeps an in-memory cache; reads/edits are instant, and changes are
  debounce-saved to Drive in the background.

> **Privacy note:** the Web Speech API is not on-device. Chrome/Edge stream microphone
> audio to **Google's** speech servers and Safari uses **Apple's**. Your notes live in
> your Drive; we never see them. Don't dictate anything you wouldn't want a cloud speech
> service to hear.

Best in **Chrome/Edge**. Firefox has no Speech API (the record button is disabled there).

## Setup (one-time, before sign-in works)

### 1. Google Cloud — OAuth client

1. Create/select a project at [console.cloud.google.com](https://console.cloud.google.com).
2. **APIs & Services → Library →** enable the **Google Drive API**.
3. **OAuth consent screen:** User type **External**; fill app name + support email. Add
   scopes `drive.file`, `openid`, `email`, `profile` (all non-sensitive — no Google review).
   Add yourself as a **Test user**, or **Publish** the app for anyone to sign in.
4. **Credentials → Create OAuth client ID → Web application.** Under **Authorized
   JavaScript origins** add `http://localhost:5173` and your deployed URL
   (e.g. `https://<project>.vercel.app`) — scheme + host only, no path or trailing slash.
5. Copy the **Client ID**.

### 2. Local config

```sh
cp .env.example .env.local
# then set VITE_GOOGLE_CLIENT_ID=<your client id> in .env.local
```

The client ID is **public** (embedded in the bundle) — it's not a secret.

## Develop

```sh
pnpm install
pnpm dev        # start the dev server (http://localhost:5173)
pnpm test       # unit tests (Vitest)
pnpm check      # lint + format check (Biome)
pnpm build      # type-check + production build
```

## Deploy (Vercel, free)

1. Import the repo into Vercel (framework **Vite**; build `pnpm build`; output `dist` —
   see `vercel.json`).
2. Add the env var **`VITE_GOOGLE_CLIENT_ID`** in the Vercel project settings.
3. Deploy, then add the resulting `https://<project>.vercel.app` to the Google
   **Authorized JavaScript origins** (step 1.4 above). Note: each Vercel *preview* URL is a
   distinct origin and won't authenticate unless added too — use a stable/custom domain.

## Layout

| File              | Responsibility                                              |
| ----------------- | ---------------------------------------------------------- |
| `src/auth.ts`     | Google Identity Services wrapper (token, userinfo, sign-out). |
| `src/drive.ts`    | Drive REST backend — find/create/read/write the notes file.  |
| `src/notes.ts`    | Notes store: sync in-memory cache + async backend + debounced flush. |
| `src/exporter.ts` | Markdown ⇄ notes conversion (lossless round-trip).         |
| `src/speech.ts`   | Web Speech API wrapper with a minimal typed surface.       |
| `src/main.ts`     | DOM wiring: sign-in flow, record/draft, list, search, export, sync. |
| `src/*.test.ts`   | Vitest unit tests (store, exporter, Drive backend with mocked fetch). |

## License

MIT — see [LICENSE](LICENSE).

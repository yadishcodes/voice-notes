# Voice Notes

Goal:    Speak a note out loud; it transcribes in the browser and saves to a searchable list.
Stack:   TypeScript + Vite (inherits top-level defaults: pnpm, Node 22, Vitest, Biome)
Status:  0.1
Scope:   In — voice capture, live transcript, save/search/delete, local persistence,
              Markdown export/import, auto-save to a file.
         Out — accounts, cloud sync, audio file storage, self-hosted transcription.

## How it works

Transcription uses the browser's built-in **Web Speech API**. There is no backend
of our own and no API keys to manage; notes persist locally in `localStorage`.

> **Privacy note:** the Web Speech API is not on-device. Chrome and Edge stream your
> microphone audio to **Google's** speech servers for transcription, and Safari uses
> **Apple's**. So your voice does leave your machine — it goes to the browser vendor,
> not to us. Don't dictate anything you wouldn't want a cloud speech service to hear.

Auto-save and the quit prompt use the **File System Access API** and work only in
**Chrome/Edge**. Manual Export/Import work in any browser. Firefox doesn't support
the Speech API at all — the app loads but the record button is disabled there.

## Develop

```sh
pnpm install
pnpm dev        # start the dev server
pnpm test       # run unit tests (Vitest)
pnpm check      # lint + format check (Biome)
pnpm build      # type-check + production build
```

## Layout

| File              | Responsibility                                            |
| ----------------- | --------------------------------------------------------- |
| `src/notes.ts`    | Note model + store. Pure, dependency-injected, testable.  |
| `src/exporter.ts` | Markdown ⇄ notes conversion (lossless round-trip).        |
| `src/speech.ts`   | Web Speech API wrapper with a minimal typed surface.      |
| `src/autosave.ts` | File System Access API wrapper + handle persistence.      |
| `src/main.ts`     | DOM wiring: record, draft, list, search, export, sync.    |
| `src/*.test.ts`   | Vitest unit tests for the pure store + exporter logic.    |

## License

MIT — see [LICENSE](LICENSE).

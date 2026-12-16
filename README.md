# FormPilot

A browser extension that fills any web form from a user-managed facts table, using the LLM provider of your choice.

<!-- TODO: add screenshots / a short demo GIF of the review panel -->

## What it does

You import a few documents about yourself (bio, notes, profile text). One LLM call turns each into a structured key-value **facts table** (`first_name`, `email`, `skills[]`, `projects[]` ...). On any page with a form, click the FormPilot pill. It scans the fields, works out what each one is asking, answers from your facts, and shows a review panel before anything is written to the page. Answers you type or correct are remembered for next time.

## Features

- **Facts-grounded answers.** The model may only answer from your facts. If they don't cover a field, it returns `null` and the field becomes "ask me".
- **Learns from you.** Confirmed answers are stored per profile and reused on similar questions, with no LLM call.
- **Multiple profiles.** Keep separate knowledge bases (for example Personal and Work) and switch from the popup.
- **Review before fill.** A shadow-DOM panel previews every answer with a source badge (`memory`, `AI`, `ask me`, `manual`).
- **Works inside iframes.** Forms in cross-origin embeds are scanned and filled through per-frame content scripts.
- **Framework-friendly filling.** Uses native value setters and dispatches `input`/`change`, so React and Vue controlled inputs update.
- **Bring your own model.** OpenAI, Anthropic, Gemini, Groq, OpenRouter, DeepSeek, Mistral, Together, xAI, Perplexity, Ollama (local), or any OpenAI-compatible endpoint.
- **Encrypted key storage.** The API key is encrypted with a passphrase (PBKDF2 + AES-GCM).
- **No local model and no backend.** No embeddings or vector DB.

## How matching works

1. **Detect.** `src/lib/detection.ts` scans visible fillable fields: label, placeholder, section heading, options. Radios are grouped by `name`. Hidden, password, and submit inputs are skipped. File inputs are listed but never auto-filled.
2. **Classify.** One LLM call per batch of 40 fields turns each field into a normalized question ("postal code") and an answer kind (text, select, boolean ...).
3. **Recall.** Learned answers are matched by fuzzy substring (longest stored question wins). Hits skip the LLM entirely.
4. **Answer.** All remaining questions go to the LLM in one call, grounded in the merged facts table. An empty facts table short-circuits to "ask me" without any call.
5. **Review and fill.** You edit anything, confirm, and the answers are fanned out to the frames that own the fields. Confirmed answers are saved to the profile.

## Architecture

```mermaid
flowchart LR
  Popup["Popup (profile switcher, status)"] -->|"applier:run / status"| BG
  Options["Options page (setup, profiles, documents, learned answers)"] -->|"ingest / testProvider"| BG
  CS["Content script (every frame)"] <-->|"frameScan / frameFill / planTab / fillFrames"| BG
  BG["Background service worker (orchestrator, all LLM calls)"] --> LLM[("LLM provider (user-configured)")]
  BG <--> IDB[("IndexedDB / Dexie: profiles, documents + facts, learned answers")]
  BG <--> CST[("chrome.storage: settings, encrypted key vault; session key")]
  Options --> IDB
  Popup --> IDB
```

- The **top-frame content script** owns the pill and the review panel. Every frame also acts as a passive scanner/filler.
- The **background worker** enumerates frames, merges fields, classifies, answers, and persists learned answers. It is the only place that talks to an LLM, so the API key never reaches page context.
- `src/types.ts` holds the message contract between all parts.

## Tech stack

TypeScript, [WXT](https://wxt.dev) (Manifest V3), Dexie (IndexedDB), Vitest with happy-dom and fake-indexeddb. Plain `fetch` to provider APIs, with no vendor SDKs.

## Getting started

Requires Node.js (LTS).

```sh
npm i
npm run dev
```

In Chrome, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `.output/chrome-mv3/`.

Then in the extension Options page: pick a provider, enter an API key, set a passphrase, **Unlock**, and **Test connection**. Create a profile, import a document, and select the profile in the popup.

## Build and package

```sh
npm run build   # production build in .output/chrome-mv3/
npm run zip     # zipped package
```

## Testing

```sh
npm test            # all suites (no network; LLM is stubbed)
npm run compile     # tsc --noEmit
```

Suites cover field detection (`tests/detection.test.ts`), filling (`tests/fill.test.ts`), and the facts pipeline: extraction, merge, grounded answering, and recall (`tests/facts.test.ts`).

## Project structure

```
src/
  entrypoints/
    background.ts      service worker: orchestration, LLM calls
    content.ts         field scan, pill, review panel, fill
    popup/             profile switcher + status
    options/           setup, profiles/documents, learned answers
  lib/
    detection.ts       DOM field scanner (pure DOM)
    fill.ts            value writer (pure DOM)
    classify.ts        field -> normalized question
    answer.ts          recall + facts-grounded answering
    providers.ts       provider registry + fetch clients
    crypto.ts          passphrase-encrypted key vault
    store/             Dexie schema, document ingestion
  types.ts             shared types + message contract
tests/                 vitest suites
```

See [`AGENTS.md`](./AGENTS.md) for deeper notes on constraints and design decisions.

## Privacy

There is no FormPilot backend and no telemetry. Facts, learned answers, and settings are stored locally in your browser (IndexedDB and `chrome.storage`). The only network requests are to the LLM provider you configure, and only with your document text (on import) and the facts plus field questions (on fill). With a local provider such as Ollama, nothing leaves your machine. Because the provider endpoint is user-configured, the extension requests broad HTTPS host access.

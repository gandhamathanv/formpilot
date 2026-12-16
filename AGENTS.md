# AGENTS.md

Guidance for OpenCode sessions working in this repo. Everything here is
non-obvious and verified against the codebase — if you can't find it in the
code, it's not here.

## What this is

`applier` (product name: FormPilot) is a Chrome MV3 extension (WXT + TypeScript) that auto-fills web
forms from a **facts table** the AI extracts from documents you
import. It answers ONLY from those facts (plus answers you previously
confirmed), asks when it can't answer, and remembers confirmed answers for next
time. **There is no backend by design.** Everything runs in the extension:
storage and LLM calls. There are **no embeddings, no vectors, no local model
download** — answering is LLM-driven and grounded in a JSON facts table.

## Commands

Node is managed by **nvm** (installed via Homebrew). The shell must source it:

```sh
export NVM_DIR="$HOME/.nvm"; . "/opt/homebrew/opt/nvm/nvm.sh"
```

| Command | What it does |
|---|---|
| `npm install` | installs deps; postinstall runs `wxt prepare` (regenerates `.wxt/` types + tsconfig base) |
| `npm run dev` | WXT dev: builds MV3 to `.output/chrome-mv3/` with HMR; load it unpacked in Chrome |
| `npm run build` | production build to `.output/chrome-mv3/` |
| `npm run zip` | packaged `.zip` for the Web Store |
| `npm run compile` | `tsc --noEmit` — fast typecheck, run before builds |
| `npm test` | `vitest run` — all tests (detection + facts pipeline) |
| `npm run test:detection` | field detection only (happy-dom, seconds) |
| `npm run test:facts` | facts pipeline — ingestion, merge, grounded answer, recall (LLM stubbed) |

**Verify order:** `npm run compile` → `npm run build` → `npm test`. Never delete
`.wxt/` — `tsconfig.json` extends `.wxt/tsconfig.json`; if it's gone, run
`wxt prepare`.

## Architecture (the parts filenames won't tell you)

**Four entrypoints** under `src/entrypoints/`:

- `background.ts` — MV3 service worker. Orchestrator: resolves provider,
  classifies fields, answers from the facts table, persists learned answers.
  Owns ALL LLM calls (keeps the key out of the page). Listens on
  `chrome.runtime.onMessage`.
- `content.ts` — injected on all `http(s)://*/*` at `document_idle`. Detects
  form fields, injects a `⚡ FormPilot` pill, shows a shadow-DOM review panel,
  fills the form on confirm. No LLM calls — talks to background via messages.
- `popup/` — profile switcher + status; opens options for setup.
- `options/` — Setup tab (provider + encrypted key + unlock), Documents tab
  (create profiles, import docs → facts), Learned answers tab.

**Message contract:** `RuntimeMessage` in `src/types.ts` is the single source
of truth. Envelope is `{ ok: true, ... }` / `{ ok: false, error }`. `sendMsg()`
in `src/lib/msg.ts` unwraps failures into thrown errors.

## Hard constraints (you will break these if you don't know)

### No API keys in code or env
Providers are configured **at runtime** in Options → Setup. Keys are never
committed. Flow (`src/lib/crypto.ts`):

- Passphrase → PBKDF2 (SHA-256, 600k iters) → AES-GCM-256 key.
- Encrypted vault in `chrome.storage.local`; derived key cached in
  `chrome.storage.session` (survives SW restart, wiped on browser close).
- `isUnlocked()` gates every LLM call. `lockNow()` clears the session key.

### No vendor SDKs in the worker
`src/lib/providers.ts` uses raw `fetch` against ~12 providers across three
API shapes (OpenAI-compatible / Anthropic / Gemini). This keeps the SW-safe
bundle tiny. **Don't add `openai`/`@anthropic-ai/sdk` etc.** — extend
`providers.ts` instead. Quirk to keep: `gpt-5*` models renamed `max_tokens` →
`max_completion_tokens` and pin `temperature` to 1.

### Answering is facts-grounded, not vector RAG (`src/lib/answer.ts`)
No embeddings or cosine similarity anywhere. The pipeline:

1. **Memory recall** — learned answers are matched to the classified question
   by **fuzzy substring** (`fuzzyMatch`: lowercase containment in either
   direction; longest matching stored question wins). Matches are returned
   directly; **no LLM call**.
2. **Facts answer** — every remaining question goes to the AI in **ONE** call,
   grounded in the merged facts table for the active profile. The answer
   prompt must return `null` for any answer not supported by the facts; those
   escalate to the user in the review panel. Confirmed answers save as new
   memory via `rememberAnswer()` (exact `[profileId+question]` upsert).
3. **Empty facts short-circuit** — `answerWithFacts()` returns all-`null`
   *without calling the LLM* when the facts object is empty. So a profile with
   no documents never burns tokens; every field just becomes "ask me".

### Facts table (`src/lib/store/ingest.ts`)
Importing a document = ONE LLM call that converts the text into a master
key-value `Facts` object (`Record<string, unknown>`) — keys like `first_name`,
`email`, `skills` (string[]), `projects` ({title, description}[]). Shape is
decided by the extractor prompt; original `text` is kept so facts can be
re-extracted (model change, retry). At fill time `mergeFacts()` merges all the
active profile's documents: scalars override (later wins), arrays concat,
empty values dropped. Documents with no facts (e.g. migrated from v1) show an
**"Extract facts"** button in Options (`applier:reextract`).

### Storage is split on purpose
- `chrome.storage.local` — settings, active profile id, encrypted vault.
- `chrome.storage.session` — derived vault key (memory-only).
- **IndexedDB / Dexie** (`src/lib/store/db.ts`) — profiles, documents (with
  facts), learned answers. Too large for the storage API; don't migrate.

**Dexie versioning:** v1 (historic chunk/embedding schema) is kept declared
verbatim so existing installs upgrade. v2 drops `chunks`/`qa` and introduces
`learned`; the v2 upgrade migrates old `qa` rows into `learned` (deleted tables
stay readable inside their version's upgrade callback — Dexie defers deletion).
Fresh installs create only the v2 stores. Don't edit the v1 store strings.

## Data model

A **profile** = one knowledge base (one persona / use case). Each owns its documents
(with facts) + learned answers. Setting the active profile gates the whole
pipeline — every `plan`/`ingest`/`save` checks `getActiveProfileId()` first.

`src/types.ts` defines `FieldDescriptor`, `ClassifiedField`, `PlannedField`,
`AnswerKind`, `Facts` — the pipeline shapes. Keep this file import-safe
everywhere (no `browser` API, no heavy imports).

## Content-script specifics (`src/entrypoints/content.ts`)

- Runs in **every frame** (`allFrames: true`) so it can see forms inside
  cross-origin iframes (embedded form widgets, etc). Cross-origin iframes
  are unreachable from the top page's script, but a content script injected
  into each frame can scan its own document.
- **Two roles, same script, branched on `window.self === window.top`:**
  - *All frames* are passive **workers**: each answers `applier:frameScan`
    (returns its fields) and `applier:frameFill` (fills by ref). Filling re-
    scans that frame's DOM at fill time so refs stay valid if the SPA mutated.
  - *Top frame only* is the **orchestrator**: owns the ⚡ pill and the shadow-DOM
    review panel. A click sends `applier:planTab` → background enumerates all
    frames of the tab (`webNavigation.getAllFrames`) → scans each → merges fields
    with frame-namespaced refs (`f12:applier-3`) → ONE classify+answer plan →
    panel renders in the top frame. On confirm, the top frame sends
    `applier:fillFrames` → background fans answers out to the owning frames.
  - The panel deliberately lives in the top frame so it stays correctly
    positioned on screen even inside a tall, non-scrolling embed (where a
    `position:fixed` element pinned to the iframe's own box would land
    off-screen).
- Visible-only detection; skips `hidden/submit/button/reset/image/password`.
  **Radios group by `name`** into a single field. Checkboxes are NOT grouped
  (each is its own boolean field, even with a shared name). `<select multiple>`
  → `multiple: true`.
- Filling (in `src/lib/fill.ts`) uses the native value **setter** +
  `input`/`change` events so React/Vue controlled inputs update (see
  `setNativeValue`). Multi-select fills comma/newline-separated values and
  deselects the rest.
- **File inputs are never auto-filled** (`isManual: true`) — they surface in
  the review panel for the user.
- The review panel is a **shadow DOM** root so page CSS can't leak in.
- Field badges: `memory` (green) / `AI` (blue) / `ask me` (amber) / `manual`.

## Testing (`tests/`)

Three suites, all runnable in CI. The LLM is always stubbed — what's verified
is the parts that must work without a network.

- **`detection.test.ts`** — `scanFields` against a representative sign-up form in
  happy-dom. Covers the gotchas: radios grouped by `name` into one field,
  `hidden`/`password`/`submit` skipped, `[hidden]`-ancestor inputs rejected,
  `<fieldset>`/`<legend>` section names, select options, file inputs scanned
  (background later marks them `isManual`), unique `data-applier-ref` per field.
  Also covers: single checkbox as its own field, multiple checkboxes with the
  same name kept as SEPARATE fields (not grouped like radios), `<select multiple>`
  → `multiple: true` + all options, and every input `type` (date/tel/url/time/
  datetime-local/month/week/color/range/search).
  happy-dom has no layout engine, so the test stubs `getBoundingClientRect` +
  `getComputedStyle` to browser-ish defaults (real browsers return computed
  `opacity:1` / `display:block`; happy-dom returns `''`).
- **`fill.test.ts`** — `fillField` (pure DOM, in `src/lib/fill.ts`) against
  real elements in happy-dom. For every fillable type it asserts the value is
  written AND `input`+`change` fire (so React/Vue controlled inputs update).
  Covers: all text-family `type`s (with a valid value per type — typed inputs
  sanitize invalid values to `''`/default just like a real browser),
  `<textarea>`, single `<select>` (exact + fuzzy match + no-match leaves value
  alone + no events fired), `<select multiple>` (comma/newline-separated
  values, deselects others, contains matching, no-match false, detects
  `multiple` from the element when the descriptor omits it), radio group (label
  match + truthy fallback to first + no-match false + missing-radios false),
  checkbox (yes/true/1/on → checked; no/false/0/off → unchecked + returns
  false), and file input (never filled, returns false, no events).
- **`facts.test.ts`** — the ingest + answer pipeline on `fake-indexeddb`.
  `src/lib/providers` is mocked: `chatComplete` is a **grounded stub** that
  answers strictly from the FACTS block it is handed (scalar lookup by
  `question.replace(/\s+/g,'_')`; longText composed from `projects`; else null).
  So a pass means extract → merge → prompt-plumb → parse ALL work — if facts
  aren't surfaced correctly, the stub returns null and the test fails. Covers:
  JSON extraction + persistence, facts merge (override/concat/skip-empty),
  direct + longText + null answers, empty-facts no-LLM short-circuit, fuzzy
  recall (both directions, longest-wins), useCount bump, learned upsert (no
  dupes), and profile isolation.

Detection and fill logic live in extracted pure-DOM modules
(`src/lib/detection.ts`, `src/lib/fill.ts`) so tests can import them without a
browser. Keep them pure-DOM — no `browser`/`chrome` API.

## First-run flow (for manual testing)

1. `npm run dev`, load `.output/chrome-mv3/` unpacked in `chrome://extensions`.
2. Options → Setup: pick provider, enter API key, set passphrase, **Unlock**,
   **Test connection**.
3. Options → Documents: create a profile, import a document (one LLM call extracts
   the facts table — watch the status line for the fact-key count).
4. Popup: pick the active profile.
5. On any page with a form: click the `⚡ FormPilot` pill → review → Fill form.

If `Test connection` fails with "locked", unlock in Setup first. The live LLM
classifier + facts extraction + synthesis are the only links not covered by
tests (they need the user's API key).
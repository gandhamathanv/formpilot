/**
 * Shared types across extension contexts (content script, background, popup,
 * options). Keep this file import-safe everywhere: no chrome/browser API
 * usage, no heavy imports.
 */

// ---------------------------------------------------------------- detection

export interface FieldDescriptor {
  /** Stable per-scan id; also written to the element as data-applier-ref. */
  ref: string;
  tag: 'input' | 'textarea' | 'select';
  /** Input type ('' for textarea/select). */
  type: string;
  /** Best-effort human-readable question context for this field. */
  label: string;
  placeholder?: string;
  required: boolean;
  /** Select options or radio group labels. */
  options?: string[];
  /** True for `<select multiple>` — fill accepts comma/newline-separated values. */
  multiple?: boolean;
  /** Nearest heading/legend, gives the classifier page structure. */
  section?: string;
  name?: string;
}

export type AnswerKind =
  | 'text'
  | 'longText'
  | 'boolean'
  | 'number'
  | 'date'
  | 'email'
  | 'url'
  | 'tel'
  | 'select';

// ---------------------------------------------------------------- LLM plan

export interface ClassifiedField {
  index: number;
  /** Normalized canonical question, e.g. "years of experience with react". */
  question: string;
  /** Natural phrasing shown to the user when we need to ask. */
  questionDisplay: string;
  answerKind: AnswerKind;
  /** 0..1 — how confident the classifier is about what the field asks. */
  confidence: number;
}

export interface PlannedField {
  ref: string;
  question: string;
  questionDisplay: string;
  answerKind: AnswerKind;
  /** Answer from learned memory or the AI, null when unknown. */
  answer: string | null;
  /** True when the user must supply/confirm the value in the panel. */
  needsUser: boolean;
  source: 'memory' | 'ai' | null;
  /** e.g. file inputs — can never be auto-filled. */
  isManual: boolean;
}

// ---------------------------------------------------------------- knowledge

/**
 * A master key-value facts table the LLM extracts from an imported document.
 * Shape is decided by the extractor — typically keys like `first_name`,
 * `email`, `skills` (string[]), `projects` ({title, description}[]), etc.
 */
export type Facts = Record<string, unknown>;

// ---------------------------------------------------------------- messages

export type RuntimeMessage =
  | { type: 'applier:run' } // popup -> content: trigger a scan+plan on this tab
  | { type: 'applier:planTab' } // content(top) -> background: scan ALL frames, one plan
  | { type: 'applier:fillFrames'; items: { frameId: number; ref: string; answer: string }[] } // content(top) -> background: fan answers out to frames
  | { type: 'applier:saveAnswers'; items: { question: string; questionDisplay: string; answer: string }[] } // content -> background (uses active profile)
  | { type: 'applier:status' } // popup/options -> background
  | { type: 'applier:testProvider' } // options -> background
  | { type: 'applier:ingest'; profileId: string; name: string; text: string } // options -> background (LLM extracts facts table)
  | { type: 'applier:reextract'; documentId: string } // options -> background (re-run extraction, e.g. migrated docs)
  | { type: 'applier:frameScan' } // background -> content (any frame): return this frame's fields
  | { type: 'applier:frameFill'; items: { ref: string; answer: string }[] }; // background -> content (any frame): fill by ref

export interface StatusResult {
  /** A provider is chosen and (if required) a key is stored. */
  configured: boolean;
  /** The encrypted vault was unlocked this browser session. */
  unlocked: boolean;
  activeProfileId: string | null;
  profileCount: number;
}

export type PlanResponse =
  | { ok: true; plan: PlannedField[] }
  | { ok: false; error: string };

export type OkResponse = { ok: true } | { ok: false; error: string };

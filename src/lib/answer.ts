/**
 * Answer pipeline — no vectors. Learned answers are matched by fuzzy substring
 * on the canonical question; everything else is answered in ONE LLM call that
 * sees the merged facts table for the active profile.
 */
import type { AnswerKind, Facts } from '../types';
import { db, type KnowledgeDocument } from './store/db';
import { chatComplete, type ResolvedProvider } from './providers';
import { extractJson } from './llm';

export interface FieldAnswer {
  answer: string | null;
  source: 'memory' | 'ai' | null;
}

// -------------------------------------------------------------- facts merge

/** Merge per-document facts: later docs override same keys; arrays concat. */
export function mergeFacts(docs: Pick<KnowledgeDocument, 'facts'>[]): Facts {
  const merged: Facts = {};
  for (const { facts } of docs) {
    for (const [k, v] of Object.entries(facts)) {
      const prev = merged[k];
      if (Array.isArray(prev) && Array.isArray(v)) {
        merged[k] = [...prev, ...v];
      } else if (v !== undefined && v !== null && v !== '') {
        merged[k] = v;
      }
    }
  }
  return merged;
}

// -------------------------------------------------------------- learned recall

/** Best fuzzy-substring match for each question (both directions, lowercase). */
export function fuzzyMatch(q: string, stored: string): boolean {
  const a = q.toLowerCase().trim();
  const b = stored.toLowerCase().trim();
  if (!a || !b) return false;
  if (a === b) return true;
  return a.includes(b) || b.includes(a);
}

/**
 * Recall learned answers by fuzzy question match. Bumps useCount/lastUsedAt on
 * hits (best-effort). Returns a Map keyed by the ORIGINAL question string so
 * callers can look up by the classified question directly.
 */
export async function recallLearned(
  profileId: string,
  questions: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (questions.length === 0) return out;
  const rows = await db.learned.where('profileId').equals(profileId).toArray();
  if (rows.length === 0) return out;

  const now = Date.now();
  const touched: { id: number; useCount: number; lastUsedAt: number }[] = [];
  for (const q of questions) {
    // Longest stored question that matches = most specific.
    const best = rows
      .filter((r) => fuzzyMatch(q, r.question))
      .sort((x, y) => y.question.length - x.question.length)[0];
    if (best) {
      out.set(q, best.answer);
      if (best.id !== undefined) {
        touched.push({ id: best.id, useCount: (best.useCount || 0) + 1, lastUsedAt: now });
      }
    }
  }
  if (touched.length) {
    await Promise.all(
      touched.map((t) =>
        db.learned.update(t.id, { useCount: t.useCount, lastUsedAt: t.lastUsedAt }),
      ),
    );
  }
  return out;
}

// -------------------------------------------------------------- LLM answer

interface AskItem {
  question: string;
  answerKind: AnswerKind;
  questionDisplay?: string;
}

const SYSTEM = `You fill web form fields for the user using ONLY the FACTS provided.

For each question:
- If the facts contain the value (directly or obviously derivable), return it as a concise string. For selects, return the value that best fits one of the options.
- If it is an open-ended / descriptive field ("describe a project", "tell us about yourself", "additional comments"), write 2-5 sentences grounded ONLY in the facts, first person, professional tone.
- For booleans, answer "Yes" or "No".
- If the facts do not cover it, return null — NEVER guess, NEVER invent, NEVER use outside knowledge.

Respond ONLY with a JSON object mapping each question to its answer (string) or null. No prose, no code fences.`;

/**
 * Answer every question in ONE LLM call, grounded in the merged facts. With no
 * facts and no learned answers, returns all-null without calling the LLM.
 */
export async function answerWithFacts(
  p: ResolvedProvider,
  model: string,
  questions: AskItem[],
  facts: Facts,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (questions.length === 0) return out;
  // No facts => nothing to ground on; skip the call and escalate everything.
  if (Object.keys(facts).length === 0) {
    for (const q of questions) out.set(q.question, null);
    return out;
  }

  const list = questions.map((q) => ({
    question: q.question,
    questionDisplay: q.questionDisplay || q.question,
    answerKind: q.answerKind,
  }));
  const raw = await chatComplete(
    p,
    model,
    [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `FACTS:\n${JSON.stringify(facts, null, 2)}\n\nQUESTIONS:\n${JSON.stringify(list, null, 2)}\n\nAnswer every question. JSON object only.`,
      },
    ],
    { temperature: 0, maxTokens: 4096, timeoutMs: 60_000 },
  );
  const parsed = extractJson<Record<string, string | null>>(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Answer model returned unparseable output (expected a JSON object).');
  }
  for (const q of questions) {
    const v = parsed[q.question];
    out.set(q.question, typeof v === 'string' ? v : null);
  }
  return out;
}

// -------------------------------------------------------------- remember

/** Upsert a user-confirmed answer by exact canonical question (no dupes). */
export async function rememberAnswer(
  profileId: string,
  question: string,
  questionDisplay: string,
  answer: string,
): Promise<void> {
  const existing = await db.learned
    .where('[profileId+question]')
    .equals([profileId, question])
    .first();
  const now = Date.now();
  if (existing?.id !== undefined) {
    await db.learned.update(existing.id, {
      answer,
      questionDisplay: questionDisplay || existing.questionDisplay,
      lastUsedAt: now,
    });
  } else {
    await db.learned.add({
      profileId,
      question,
      questionDisplay: questionDisplay || question,
      answer,
      createdAt: now,
      useCount: 0,
      lastUsedAt: now,
    });
  }
}

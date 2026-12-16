/**
 * Document ingestion — ONE LLM call converts an imported document into a
 * master key-value facts table (no chunking, no embeddings, no vectors).
 */
import type { Facts } from '../../types';
import { chatComplete, type ResolvedProvider } from '../providers';
import { extractJson } from '../llm';
import { db, type KnowledgeDocument } from './db';

const SYSTEM = `You convert a user's document (profile, bio, notes) into a master key-value facts table for a form-filling assistant.

Rules:
- Keys are short snake_case concepts: "first_name", "last_name", "full_name", "email", "phone", "city", "country", "social_profile", "github", "website", "company", "job_title", "date_of_birth", "address", "postal_code", "skills", "projects", "experience", "education", "certifications", "languages", "links".
- Repeated things become arrays of objects: "projects": [{"title": "...", "description": "...", "tech": ["react", "node"]}], "experience": [{"company": "...", "title": "...", "start": "...", "end": "...", "summary": "..."}], "education": [{"school": "...", "degree": "...", "field": "...", "year": "..."}].
- "skills" and "languages" are flat arrays of strings.
- Scalar values are strings. Keep dates as readable strings (e.g. "2022-06").
- Descriptions are 1-3 sentences, concrete and grounded in the document.
- Include ONLY what the document actually says. NEVER invent or guess.
- Omit a key entirely if the document does not mention it.

Respond ONLY with the JSON object — no prose, no code fences.`;

export async function extractFacts(
  p: ResolvedProvider,
  model: string,
  name: string,
  text: string,
): Promise<Facts> {
  const trimmed = text.slice(0, 60_000); // bound prompt size
  const raw = await chatComplete(
    p,
    model,
    [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `DOCUMENT NAME: ${name}\n\nDOCUMENT TEXT:\n"""\n${trimmed}\n"""\n\nExtract the facts table. JSON object only.`,
      },
    ],
    { temperature: 0, maxTokens: 8192, timeoutMs: 120_000 },
  );
  const facts = extractJson<Facts>(raw);
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) {
    throw new Error('Model returned unparseable facts (expected a JSON object).');
  }
  return facts;
}

/** Persist a document + its facts table under the given profile. */
export async function importDocument(
  profileId: string,
  name: string,
  text: string,
  facts: Facts,
): Promise<KnowledgeDocument> {
  const doc: KnowledgeDocument = {
    id: crypto.randomUUID(),
    profileId,
    name,
    text,
    facts,
    addedAt: Date.now(),
  };
  await db.documents.add(doc);
  return doc;
}

/** Re-run extraction on an existing document (after a model change / retry). */
export async function reextractDocument(
  docId: string,
  p: ResolvedProvider,
  model: string,
): Promise<Facts> {
  const doc = await db.documents.get(docId);
  if (!doc) throw new Error('Document not found.');
  const facts = await extractFacts(p, model, doc.name, doc.text);
  await db.documents.update(docId, { facts });
  return facts;
}

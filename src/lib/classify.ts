import type { ClassifiedField, FieldDescriptor } from '../types';
import { chatComplete, type ResolvedProvider } from './providers';

const SYSTEM = `You classify form fields on arbitrary web forms (sign-ups, checkouts, registrations, surveys, custom pages...).
For every field, infer the question it asks about the USER (the person filling the form).

Rules:
- "question": a normalized canonical question — lowercase, no punctuation, reusable across sites.
  Examples: "first name", "postal code", "preferred contact method", "company size", "newsletter opt-in".
- "questionDisplay": the same question phrased naturally for a human, e.g. "How many years of experience do you have with React?".
- "answerKind": one of text | longText | boolean | number | date | email | url | tel | select.
- "confidence": 0..1 — how sure you are about what the field is asking.
- Use "section" (nearby heading) and "options" to disambiguate (e.g. "start date" vs "date of birth").

Respond ONLY with JSON of shape {"fields":[{"index":0,"question":"...","questionDisplay":"...","answerKind":"...","confidence":0.9}]}
with one entry for every input field.`;

export async function classifyFields(
  p: ResolvedProvider,
  model: string,
  fields: FieldDescriptor[],
): Promise<ClassifiedField[]> {
  const out: ClassifiedField[] = [];
  const BATCH = 40;
  for (let i = 0; i < fields.length; i += BATCH) {
    const batch = fields.slice(i, i + BATCH).map((f, j) => ({
      index: i + j,
      tag: f.tag,
      type: f.type || undefined,
      label: f.label || undefined,
      placeholder: f.placeholder || undefined,
      required: f.required,
      options: f.options,
      section: f.section || undefined,
    }));
    const raw = await chatComplete(
      p,
      model,
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Form fields:\n${JSON.stringify(batch)}\n\nClassify every field. JSON only.` },
      ],
      { temperature: 0, maxTokens: 4096 },
    );
    const parsed = safeJson(raw);
    if (!parsed) throw new Error('Classifier model returned unparseable output (expected JSON).');
    for (const c of parsed.fields) {
      if (typeof c?.index !== 'number' || typeof c?.question !== 'string' || !c.question) continue;
      out.push({
        index: c.index,
        question: c.question.toLowerCase().trim().replace(/[?.!]+$/, ''),
        questionDisplay:
          typeof c.questionDisplay === 'string' && c.questionDisplay ? c.questionDisplay : c.question,
        answerKind: c.answerKind ?? 'text',
        confidence: typeof c.confidence === 'number' ? c.confidence : 0.8,
      });
    }
  }
  return out;
}

function safeJson(raw: string): { fields: ClassifiedField[] } | null {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  try {
    return JSON.parse(s) as { fields: ClassifiedField[] };
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1)) as { fields: ClassifiedField[] };
      } catch {
        return null;
      }
    }
    return null;
  }
}

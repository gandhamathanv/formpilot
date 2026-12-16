// Facts-pipeline tests: ingestion (LLM extraction), facts merge, one-shot
// grounded answering, fuzzy learned-answer recall, and upsert/isolation.
// The LLM is stubbed but *grounded*: the answer stub only sees the FACTS block
// it is handed, so a pass means the plumbing (prompts, parsing, merging) works.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../src/lib/providers', () => ({
  chatComplete: vi.fn(),
}));

import { chatComplete, type ResolvedProvider } from '../src/lib/providers';
import type { Facts } from '../src/types';
import { db } from '../src/lib/store/db';
import { extractFacts, importDocument } from '../src/lib/store/ingest';
import {
  mergeFacts,
  answerWithFacts,
  recallLearned,
  rememberAnswer,
} from '../src/lib/answer';

const P: ResolvedProvider = {
  info: {
    id: 'test',
    label: 'Test',
    kind: 'openai',
    baseUrl: '',
    needsKey: false,
    defaultModel: 'test-model',
    models: [],
  },
  baseUrl: 'http://localhost/v1',
  apiKey: '',
};

const PROFILE_FACTS: Facts = {
  first_name: 'Jane',
  last_name: 'Doe',
  email: 'jane.doe@example.com',
  company: 'Example Corp',
  skills: ['TypeScript', 'React'],
  projects: [
    {
      title: 'FormPilot',
      description: 'A Chrome extension that auto-fills web forms.',
    },
  ],
};

const NOTES_FACTS: Facts = {
  first_name: 'Janet', // overrides the profile
  full_name: 'Janet Doe',
  skills: ['Node.js'], // concats with the profile's skills
  city: '',
};

const FACTS_BY_DOC: Record<string, Facts> = {
  Profile: PROFILE_FACTS,
  Notes: NOTES_FACTS,
};

beforeAll(() => {
  vi.mocked(chatComplete).mockImplementation(async (_p, _model, messages) => {
    const user = messages.find((m) => m.role === 'user')?.content ?? '';
    if (user.includes('Extract the facts table')) {
      const name = /DOCUMENT NAME: (.*)/.exec(user)?.[1] ?? '';
      return JSON.stringify(FACTS_BY_DOC[name] ?? {});
    }
    if (user.includes('Answer every question')) {
      const facts = JSON.parse(/FACTS:\n([\s\S]*?)\n\nQUESTIONS:/.exec(user)![1]!) as Facts;
      const questions = JSON.parse(
        /QUESTIONS:\n([\s\S]*?)\n\nAnswer every question/.exec(user)![1]!,
      ) as { question: string; answerKind: string }[];
      const out: Record<string, string | null> = {};
      for (const q of questions) {
        // Grounded: answer only from the facts block we were handed.
        const v = facts[q.question.replace(/\s+/g, '_')];
        if (typeof v === 'string' || typeof v === 'number') out[q.question] = String(v);
        else if (q.answerKind === 'longText' && Array.isArray(facts.projects)) {
          const proj = facts.projects[0] as { title: string; description: string };
          out[q.question] = `I built ${proj.title}. ${proj.description}`;
        } else out[q.question] = null;
      }
      return JSON.stringify(out);
    }
    return '';
  });
});

describe('ingestion: extractFacts + importDocument', () => {
  it('parses the model JSON into a facts table and persists it per document', async () => {
    const profileId = crypto.randomUUID();
    const facts = await extractFacts(P, 'm', 'Profile', 'JANE DOE profile text…');
    expect(facts).toEqual(PROFILE_FACTS);

    const doc = await importDocument(profileId, 'Profile', 'JANE DOE profile text…', facts);
    const stored = await db.documents.get(doc.id);
    expect(stored?.name).toBe('Profile');
    expect(stored?.facts).toEqual(PROFILE_FACTS);
    expect(stored?.text).toBe('JANE DOE profile text…');
  });
});

describe('mergeFacts', () => {
  it('later docs override scalars, concat arrays, and skip empty values', () => {
    const merged = mergeFacts([{ facts: PROFILE_FACTS }, { facts: NOTES_FACTS }]);
    expect(merged['first_name']).toBe('Janet'); // override
    expect(merged['full_name']).toBe('Janet Doe'); // new key
    expect(merged['skills']).toEqual(['TypeScript', 'React', 'Node.js']); // concat
    expect(merged['city']).toBeUndefined(); // empty value ignored
    expect(merged['email']).toBe('jane.doe@example.com'); // untouched
  });
});

describe('answerWithFacts (one grounded call)', () => {
  it('answers fact-covered questions directly', async () => {
    const merged = mergeFacts([{ facts: PROFILE_FACTS }, { facts: NOTES_FACTS }]);
    const out = await answerWithFacts(P, 'm', [{ question: 'first name', answerKind: 'text' }], merged);
    expect(out.get('first name')).toBe('Janet');
  });

  it('generates longText answers from project facts', async () => {
    const out = await answerWithFacts(
      P,
      'm',
      [{ question: 'describe your most recent project', answerKind: 'longText' }],
      PROFILE_FACTS,
    );
    const answer = out.get('describe your most recent project');
    expect(answer).toContain('FormPilot');
    expect(answer).toContain('auto-fills web forms');
  });

  it('returns null (ask the user) when the facts do not cover the question', async () => {
    const out = await answerWithFacts(
      P,
      'm',
      [{ question: 'preferred contact time', answerKind: 'text' }],
      PROFILE_FACTS,
    );
    expect(out.get('preferred contact time')).toBeNull();
  });

  it('skips the LLM entirely when there are no facts', async () => {
    const before = vi.mocked(chatComplete).mock.calls.length;
    const out = await answerWithFacts(P, 'm', [{ question: 'first name', answerKind: 'text' }], {});
    expect(out.get('first name')).toBeNull();
    expect(vi.mocked(chatComplete).mock.calls.length).toBe(before);
  });
});

describe('learned answers (fuzzy recall + remember)', () => {
  it('matches stored questions by containment in either direction', async () => {
    const profileId = crypto.randomUUID();
    await rememberAnswer(profileId, 'email address', 'What is your email address?', 'jane@work.com');
    await rememberAnswer(profileId, 'favorite framework', 'Favorite framework?', 'react');

    const out = await recallLearned(profileId, [
      'email', // stored "email address" contains it
      'favorite framework for web apps', // contains stored question
    ]);
    expect(out.get('email')).toBe('jane@work.com');
    expect(out.get('favorite framework for web apps')).toBe('react');
  });

  it('picks the longest (most specific) matching question', async () => {
    const profileId = crypto.randomUUID();
    await rememberAnswer(profileId, 'email', 'Email?', 'generic@x.com');
    await rememberAnswer(profileId, 'work email', 'Work email?', 'jane@work.com');
    const out = await recallLearned(profileId, ['your work email']);
    expect(out.get('your work email')).toBe('jane@work.com');
  });

  it('bumps useCount on recall', async () => {
    const profileId = crypto.randomUUID();
    await rememberAnswer(profileId, 'preferred contact time', 'Preferred contact time?', 'mornings');
    await recallLearned(profileId, ['preferred contact time']);
    const rows = await db.learned.where('profileId').equals(profileId).toArray();
    expect(rows[0]!.useCount).toBe(1);
  });

  it('upserts without duplicates on the same canonical question', async () => {
    const profileId = crypto.randomUUID();
    await rememberAnswer(profileId, 'preferred contact time', 'Preferred contact time?', 'mornings');
    await rememberAnswer(profileId, 'preferred contact time', 'Preferred contact time?', 'evenings');
    const rows = await db.learned.where('profileId').equals(profileId).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.answer).toBe('evenings');
  });

  it('is isolated per profile', async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await rememberAnswer(a, 'preferred contact time', 'Preferred contact time?', 'mornings');
    const out = await recallLearned(b, ['preferred contact time']);
    expect(out.has('preferred contact time')).toBe(false);
  });
});

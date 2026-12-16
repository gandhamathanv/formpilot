import Dexie, { type Table } from 'dexie';
import type { Facts } from '../../types';

export interface Profile {
  id: string;
  name: string;
  createdAt: number;
  note?: string;
}

export interface KnowledgeDocument {
  id: string;
  profileId: string;
  name: string;
  /** Original text, kept so facts can be re-extracted (model change, retries). */
  text: string;
  /** Master key-value table the LLM extracted from `text`. {} = not extracted yet. */
  facts: Facts;
  addedAt: number;
}

export interface LearnedAnswer {
  id?: number;
  profileId: string;
  /** Normalized (lowercase) canonical question. */
  question: string;
  questionDisplay: string;
  answer: string;
  createdAt: number;
  useCount: number;
  lastUsedAt: number;
}

class ApplierDB extends Dexie {
  profiles!: Table<Profile, string>;
  documents!: Table<KnowledgeDocument, string>;
  learned!: Table<LearnedAnswer, number>;

  constructor() {
    super('applier');
    // v1 (historic chunk/embedding schema) must stay declared verbatim so
    // existing installs can upgrade.
    this.version(1).stores({
      profiles: 'id, name',
      documents: 'id, profileId',
      chunks: 'id, profileId, documentId',
      qa: '++id, profileId, question, [profileId+question]',
    });
    // v2: chunks/embeddings are gone. Documents carry a facts table instead;
    // learned answers are matched by question text, not vectors.
    this.version(2)
      .stores({
        profiles: 'id, name',
        documents: 'id, profileId',
        chunks: null,
        qa: null,
        learned: '++id, profileId, [profileId+question]',
      })
      .upgrade(async (tx) => {
        // Carry user-typed answers over from the old `qa` table. Documents are
        // kept (their text survives) but their embeddings are dropped — they
        // show a "Extract facts" button in Options until re-extracted.
        const oldQa = (await tx.table('qa').toArray()) as {
          profileId: string;
          question: string;
          questionDisplay: string;
          answer: string;
          createdAt: number;
          useCount: number;
          lastUsedAt: number;
        }[];
        const rows: LearnedAnswer[] = oldQa
          .filter((q) => q.answer && q.question)
          .map((q) => ({
            profileId: q.profileId,
            question: q.question,
            questionDisplay: q.questionDisplay || q.question,
            answer: q.answer,
            createdAt: q.createdAt || Date.now(),
            useCount: q.useCount || 0,
            lastUsedAt: q.lastUsedAt || Date.now(),
          }));
        if (rows.length) await tx.table('learned').bulkAdd(rows);
      });
  }
}

export const db = new ApplierDB();

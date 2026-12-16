import { browser } from 'wxt/browser';
import type { FieldDescriptor, PlannedField, RuntimeMessage, StatusResult } from '../types';
import { classifyFields } from '../lib/classify';
import { getSecrets, isUnlocked } from '../lib/crypto';
import { answerWithFacts, mergeFacts, recallLearned, rememberAnswer } from '../lib/answer';
import { chatComplete, getProvider, type ResolvedProvider } from '../lib/providers';
import {
  getActiveProfileId,
  getSettings,
  type AppSettings,
} from '../lib/settings';
import { db } from '../lib/store/db';
import { extractFacts, importDocument, reextractDocument } from '../lib/store/ingest';

export default defineBackground(() => {
  browser.runtime.onMessage.addListener(
    (msg: unknown, sender, sendResponse: (response: unknown) => void) => {
      const m = msg as RuntimeMessage;
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
      handleMessage(m, sender)
        .then((data) => sendResponse({ ok: true, ...data }))
        .catch((e: unknown) =>
          sendResponse({ ok: false, error: String((e as Error)?.message ?? e) }),
        );
      return true; // async sendResponse
    },
  );
});

async function handleMessage(
  m: RuntimeMessage,
  sender: Parameters<Parameters<typeof browser.runtime.onMessage.addListener>[0]>[1],
): Promise<Record<string, unknown>> {
  switch (m.type) {
    case 'applier:status':
      return { status: await status() };
    case 'applier:testProvider': {
      const { p, answerModel } = await resolveProvider();
      await chatComplete(
        p,
        answerModel,
        [{ role: 'user', content: 'Reply with the single word: ok' }],
        { maxTokens: 16, timeoutMs: 20_000 },
      );
      return {};
    }
    case 'applier:planTab': {
      if (!sender.tab?.id) throw new Error('No active tab.');
      return await planTab(sender.tab.id);
    }
    case 'applier:fillFrames': {
      if (!sender.tab?.id) throw new Error('No active tab.');
      const filled = await fillFrames(sender.tab.id, m.items);
      return { filled };
    }
    case 'applier:saveAnswers': {
      const profileId = await getActiveProfileId();
      if (!profileId) throw new Error('No active profile.');
      for (const item of m.items) {
        if (item.answer.trim()) {
          await rememberAnswer(profileId, item.question, item.questionDisplay, item.answer.trim());
        }
      }
      return { saved: m.items.length };
    }
    case 'applier:ingest': {
      const { p, answerModel } = await resolveProvider();
      const facts = await extractFacts(p, answerModel, m.name, m.text);
      const doc = await importDocument(m.profileId, m.name, m.text, facts);
      return { documentId: doc.id, factKeys: Object.keys(facts).length };
    }
    case 'applier:reextract': {
      const { p, answerModel } = await resolveProvider();
      const facts = await reextractDocument(m.documentId, p, answerModel);
      return { factKeys: Object.keys(facts).length };
    }
    default:
      throw new Error(`Unknown message type`);
  }
}

/**
 * Scan every frame of a tab (top + iframes), merge their fields with
 * frame-namespaced refs (`f12:applier-3`), then run the classify+answer
 * pipeline ONCE over the lot. Returns the plan + the merged field list so the
 * top frame can render the review panel.
 */
async function planTab(tabId: number): Promise<{
  plan: PlannedField[];
  fields: FieldDescriptor[];
}> {
  const frames = (await browser.webNavigation.getAllFrames({ tabId }).catch(() => [])) ?? [];
  frames.sort((a, b) => a.frameId - b.frameId); // top (0) first for a stable panel
  const perFrame: { frameId: number; fields: FieldDescriptor[] }[] = [];
  await Promise.all(
    frames.map(async (fr) => {
      if (!fr.url || !/^https?:/i.test(fr.url)) return; // skip about:blank / data: / error frames
      try {
        const res = (await browser.tabs.sendMessage(
          tabId,
          { type: 'applier:frameScan' } satisfies RuntimeMessage,
          { frameId: fr.frameId },
        )) as { ok?: true; fields?: FieldDescriptor[] } | undefined;
        const fields = res?.ok ? res.fields ?? [] : [];
        if (fields.length) perFrame.push({ frameId: fr.frameId, fields });
      } catch {
        // Frame without our content script (shouldn't happen for http(s)); skip.
      }
    }),
  );

  const all: FieldDescriptor[] = [];
  for (const { frameId, fields } of perFrame) {
    for (const f of fields) all.push({ ...f, ref: `f${frameId}:${f.ref}` });
  }
  const planned = await plan(all);
  return { plan: planned, fields: all };
}

/** Fan filled answers back out to the frame that owns each ref. */
async function fillFrames(
  tabId: number,
  items: { frameId: number; ref: string; answer: string }[],
): Promise<number> {
  const byFrame = new Map<number, { ref: string; answer: string }[]>();
  for (const it of items) {
    const list = byFrame.get(it.frameId) ?? [];
    list.push({ ref: it.ref, answer: it.answer });
    byFrame.set(it.frameId, list);
  }
  let filled = 0;
  await Promise.all(
    [...byFrame].map(async ([frameId, frameItems]) => {
      try {
        const res = (await browser.tabs.sendMessage(
          tabId,
          { type: 'applier:frameFill', items: frameItems } satisfies RuntimeMessage,
          { frameId },
        )) as { ok?: true; filled?: number } | undefined;
        if (res?.ok) filled += res.filled ?? 0;
      } catch {
        // Frame gone or unresponsive; skip.
      }
    }),
  );
  return filled;
}

async function status(): Promise<StatusResult> {
  const settings = await getSettings();
  const info = settings.providerId ? getProvider(settings.providerId) : undefined;
  const secrets = await getSecrets();
  const configured = Boolean(info) && (!info!.needsKey || Boolean(secrets?.[info!.id]?.apiKey));
  const unlocked = await isUnlocked();
  const profileCount = await db.profiles.count();
  return {
    configured,
    unlocked,
    activeProfileId: await getActiveProfileId(),
    profileCount,
  };
}

async function resolveProvider(): Promise<{
  p: ResolvedProvider;
  settings: AppSettings;
  classifierModel: string;
  answerModel: string;
}> {
  const settings = await getSettings();
  const info = settings.providerId ? getProvider(settings.providerId) : undefined;
  if (!info) throw new Error('No provider configured. Open FormPilot Options → Setup.');

  const baseUrl = (
    settings.baseUrlOverrides?.[info.id] ||
    info.baseUrl ||
    ''
  ).replace(/\/+$/, '');
  if (info.id === 'custom' && !baseUrl) {
    throw new Error('Custom provider needs a base URL in Setup.');
  }

  const secrets = await getSecrets();
  const apiKey = secrets?.[info.id]?.apiKey ?? '';
  if (info.needsKey && !apiKey) {
    throw new Error(
      `Missing API key for ${info.label} (or the vault is locked). Add/unlock it in Setup.`,
    );
  }

  return {
    p: { info, baseUrl, apiKey },
    settings: settings as AppSettings,
    classifierModel: settings.classifierModel || info.defaultModel,
    answerModel: settings.answerModel || info.defaultModel,
  };
}

async function plan(fields: FieldDescriptor[]): Promise<PlannedField[]> {
  const { p, classifierModel, answerModel } = await resolveProvider();
  const profileId = await getActiveProfileId();
  if (!profileId) throw new Error('No active profile. Create one in FormPilot Options.');

  if (fields.length === 0) return [];

  const classified = await classifyFields(p, classifierModel, fields);

  // Learned answers first — fuzzy question match, no LLM call.
  const uniqueQuestions = [...new Set(classified.map((c) => c.question))];
  const learned = await recallLearned(profileId, uniqueQuestions);

  // Everything else: ONE grounded call over the merged facts table.
  const docs = await db.documents.where('profileId').equals(profileId).toArray();
  const facts = mergeFacts(docs);
  const remaining = uniqueQuestions.filter((q) => !learned.has(q));
  const ai = await answerWithFacts(
    p,
    answerModel,
    classified
      .filter((c) => !learned.has(c.question))
      .map((c) => ({
        question: c.question,
        answerKind: c.answerKind,
        questionDisplay: c.questionDisplay,
      })),
    facts,
  );

  const plan = classified.flatMap((c) => {
    const f = fields[c.index];
    if (!f) return [];
    const isManual = f.tag === 'input' && f.type === 'file';
    const memo = learned.get(c.question);
    const gen = ai.get(c.question) ?? null;
    const answer = isManual ? null : (memo ?? gen);
    const source: PlannedField['source'] = isManual
      ? null
      : memo !== undefined
        ? 'memory'
        : gen !== null
          ? 'ai'
          : null;
    return [
      {
        ref: f.ref,
        question: c.question,
        questionDisplay: c.questionDisplay,
        answerKind: c.answerKind,
        answer,
        needsUser: isManual || answer === null,
        source,
        isManual,
      },
    ];
  });
  return plan;
}

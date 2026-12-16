import { browser } from 'wxt/browser';
import {
  isUnlocked,
  lockNow,
  putSecrets,
  setupVault,
  unlockVault,
  vaultExists,
} from '../../lib/crypto';
import { PROVIDERS, getProvider } from '../../lib/providers';
import { sendMsg } from '../../lib/msg';
import {
  getActiveProfileId,
  setActiveProfileId,
  getSettings,
  setSettings,
} from '../../lib/settings';
import { db } from '../../lib/store/db';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

// ---- tabs ----
document.querySelectorAll<HTMLButtonElement>('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => {
      p.hidden = p.dataset.panel !== btn.dataset.tab;
    });
    if (btn.dataset.tab === 'profiles') void renderProfiles();
    if (btn.dataset.tab === 'learned') void renderLearned();
  });
});

// ============================================================ SETUP
const providerSel = $<HTMLSelectElement>('#provider');
for (const p of PROVIDERS) {
  const opt = document.createElement('option');
  opt.value = p.id;
  opt.textContent = p.label;
  providerSel.append(opt);
}

async function renderSetup(): Promise<void> {
  const settings = await getSettings();
  const active = (settings.providerId ? getProvider(settings.providerId) : undefined) ?? PROVIDERS[0]!;
  providerSel.value = active.id;
  $<HTMLInputElement>('#baseUrl').value =
    settings.baseUrlOverrides?.[active.id] ?? (active.id === 'custom' ? '' : active.baseUrl);
  $<HTMLInputElement>('#classifierModel').value = settings.classifierModel ?? '';
  $<HTMLInputElement>('#answerModel').value = settings.answerModel ?? '';
  $<HTMLInputElement>('#apiKey').value = '';
  const hints = $<HTMLDataListElement>('#modelHints');
  hints.innerHTML = '';
  for (const m of active.models) {
    const o = document.createElement('option');
    o.value = m;
    hints.append(o);
  }
  $<HTMLInputElement>('#classifierModel').setAttribute('list', 'modelHints');
  $<HTMLInputElement>('#answerModel').setAttribute('list', 'modelHints');
  $<HTMLInputElement>('#classifierModel').placeholder = active.defaultModel || 'model name';
  $<HTMLInputElement>('#answerModel').placeholder = active.defaultModel || 'model name';

  const has = await vaultExists();
  const unlocked = await isUnlocked();
  $('#passHint').textContent = has
    ? unlocked
      ? 'unlocked — enter a NEW key here to forget it all and reset'
      : 'enter your passphrase to unlock'
    : 'choose a passphrase to encrypt your key (first-time setup)';
  $('#unlock').textContent = has ? (unlocked ? 'Locked (re-lock)' : 'Unlock') : 'Create vault';
  $<HTMLInputElement>('#passphrase').value = '';
}

providerSel.addEventListener('change', renderSetup);

$('#saveSetup').addEventListener('click', async () => {
  const status = $('#setupStatus');
  const providerId = providerSel.value;
  const baseUrl = $<HTMLInputElement>('#baseUrl').value.trim();
  const classifierModel = $<HTMLInputElement>('#classifierModel').value.trim();
  const answerModel = $<HTMLInputElement>('#answerModel').value.trim();
  await setSettings({
    providerId,
    baseUrlOverrides: baseUrl ? { [providerId]: baseUrl } : {},
    classifierModel: classifierModel || undefined,
    answerModel: answerModel || undefined,
  });
  const key = $<HTMLInputElement>('#apiKey').value.trim();
  if (key) {
    try {
      await putSecrets({ [providerId]: { apiKey: key } });
      $<HTMLInputElement>('#apiKey').value = '';
      status.textContent = 'Saved. API key encrypted and stored.';
    } catch (e) {
      status.textContent = String((e as Error)?.message ?? e);
      return;
    }
  } else {
    status.textContent = 'Saved provider settings.';
  }
  void renderSetup();
});

$('#unlock').addEventListener('click', async () => {
  const status = $('#setupStatus');
  const pass = $<HTMLInputElement>('#passphrase').value;
  if (!pass) {
    status.textContent = 'Enter a passphrase.';
    return;
  }
  if (!(await vaultExists())) {
    await setupVault(pass, {});
    await putSecrets({});
    status.textContent = 'Vault created. Now save your API key below.';
  } else if (await isUnlocked()) {
    status.textContent = 'Already unlocked.';
  } else {
    const ok = await unlockVault(pass);
    status.textContent = ok ? 'Unlocked.' : 'Wrong passphrase.';
  }
  void renderSetup();
});

$('#lockNow').addEventListener('click', async () => {
  await lockNow();
  $('#setupStatus').textContent = 'Locked.';
  void renderSetup();
});

$('#test').addEventListener('click', async () => {
  const status = $('#setupStatus');
  status.textContent = 'Testing…';
  try {
    await sendMsg<{ ok: true }>({ type: 'applier:testProvider' });
    status.textContent = '✓ Connection works.';
  } catch (e) {
    status.textContent = `✗ ${String((e as Error)?.message ?? e)}`;
  }
});

// ============================================================ PROFILES
async function renderProfiles(): Promise<void> {
  const active = await getActiveProfileId();
  const list = $('#profileList');
  list.innerHTML = '';
  const profiles = await db.profiles.toArray();
  if (profiles.length === 0) {
    list.innerHTML = '<p class="empty">No profiles yet.</p>';
  } else {
    for (const p of profiles) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `<div class="grow"><div class="name">${escapeHtml(p.name)}</div><div class="meta">created ${new Date(p.createdAt).toLocaleDateString()}</div></div>`;
      const tag = document.createElement('span');
      tag.className = `tag${p.id === active ? ' active' : ''}`;
      tag.textContent = p.id === active ? 'active' : 'use';
      tag.addEventListener('click', async () => {
        await setActiveProfileId(p.id);
        void renderProfiles();
      });
      const del = document.createElement('button');
      del.textContent = 'Delete';
      del.title = 'Delete profile and all its knowledge';
      del.addEventListener('click', async () => {
        if (!confirm(`Delete profile "${p.name}" and all its documents/answers?`)) return;
        await db.transaction('rw', [db.profiles, db.documents, db.learned], async () => {
          await db.documents.where('profileId').equals(p.id).delete();
          await db.learned.where('profileId').equals(p.id).delete();
          await db.profiles.delete(p.id);
        });
        if (active === p.id) await setActiveProfileId(null);
        void renderProfiles();
      });
      card.append(tag, del);
      list.append(card);
    }
  }
  $('#kbProfile').textContent = active ? '' : '(none active)';
  void renderDocs(active);
}

$('#newProfile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('#profileName').value.trim();
  if (!name) return;
  const profile = { id: crypto.randomUUID(), name, createdAt: Date.now() };
  await db.profiles.add(profile);
  await setActiveProfileId(profile.id);
  $<HTMLInputElement>('#profileName').value = '';
  void renderProfiles();
});

async function renderDocs(profileId: string | null): Promise<void> {
  const list = $('#docList');
  list.innerHTML = '';
  if (!profileId) {
    list.innerHTML = '<p class="empty">Create or activate a profile first.</p>';
    return;
  }
  const docs = await db.documents.where('profileId').equals(profileId).toArray();
  if (docs.length === 0) {
    list.innerHTML = '<p class="empty">No documents yet. Add a document above.</p>';
    return;
  }
  for (const d of docs) {
    const card = document.createElement('div');
    card.className = 'card';
    const factCount = Object.keys(d.facts ?? {}).length;
    const meta =
      factCount > 0
        ? `${factCount} fact key${factCount === 1 ? '' : 's'} · imported ${new Date(d.addedAt).toLocaleDateString()}`
        : `no facts yet · imported ${new Date(d.addedAt).toLocaleDateString()}`;
    card.innerHTML = `<div class="grow"><div class="name">${escapeHtml(d.name)}</div><div class="meta">${meta}</div></div>`;
    const del = document.createElement('button');
    del.className = 'ghost';
    del.textContent = 'Remove';
    del.addEventListener('click', async () => {
      if (!confirm(`Remove "${d.name}"?`)) return;
      await db.documents.delete(d.id);
      void renderDocs(profileId);
    });
    card.append(del);
    if (factCount === 0) {
      const rx = document.createElement('button');
      rx.textContent = 'Extract facts';
      rx.addEventListener('click', async () => {
        rx.disabled = true;
        rx.textContent = 'Extracting…';
        try {
          await sendMsg({ type: 'applier:reextract', documentId: d.id });
        } catch (e) {
          alert(String((e as Error)?.message ?? e));
        }
        void renderDocs(profileId);
      });
      card.append(rx);
    }
    list.append(card);
  }
}

$('#importDoc').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('#setupStatus');
  const profileId = await getActiveProfileId();
  if (!profileId) {
    status.textContent = 'Create a profile first.';
    return;
  }
  let name = $<HTMLInputElement>('#docName').value.trim();
  let text = $<HTMLTextAreaElement>('#docText').value;
  const fileInput = $<HTMLInputElement>('#docFile');
  const file = fileInput.files?.[0];
  if (file) {
    name = name || file.name;
    text = await file.text();
  }
  if (!name) name = 'Document';
  if (!text.trim()) {
    status.textContent = 'Nothing to import — select a file or paste text.';
    return;
  }
  status.textContent = 'Extracting facts with AI…';
  try {
    const res = await sendMsg<{ documentId: string; factKeys: number } & { ok: true }>({
      type: 'applier:ingest',
      profileId,
      name,
      text,
    });
    status.textContent = `Imported “${name}” — ${res.factKeys} fact keys extracted.`;
    $<HTMLInputElement>('#docName').value = '';
    $<HTMLTextAreaElement>('#docText').value = '';
    fileInput.value = '';
    void renderDocs(profileId);
  } catch (err) {
    status.textContent = String((err as Error)?.message ?? err);
  }
});

// ============================================================ LEARNED
async function renderLearned(): Promise<void> {
  const profileId = await getActiveProfileId();
  const list = $('#learnedList');
  list.innerHTML = '';
  if (!profileId) {
    list.innerHTML = '<p class="empty">No active profile.</p>';
    return;
  }
  $('#learnedProfile').textContent = '';
  const rows = await db.learned.where('profileId').equals(profileId).reverse().sortBy('lastUsedAt');
  if (rows.length === 0) {
    list.innerHTML =
      '<p class="empty">No learned answers yet. They appear as you confirm answers in the review panel.</p>';
    return;
  }
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'qa';
    row.innerHTML = `<div class="q">${escapeHtml(r.questionDisplay || r.question)}</div><div class="a">${escapeHtml(r.answer)}</div>`;
    const del = document.createElement('button');
    del.className = 'ghost';
    del.textContent = 'Forget';
    del.addEventListener('click', async () => {
      if (r.id !== undefined) await db.learned.delete(r.id);
      void renderLearned();
    });
    row.append(del);
    list.append(row);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

void renderSetup();
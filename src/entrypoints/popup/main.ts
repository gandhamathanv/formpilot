import { browser } from 'wxt/browser';
import { db } from '../../lib/store/db';
import { sendMsg } from '../../lib/msg';
import {
  getActiveProfileId,
  setActiveProfileId,
} from '../../lib/settings';
import type { StatusResult } from '../../types';

async function refresh(): Promise<void> {
  const badge = document.querySelector<HTMLSpanElement>('#badge')!;
  const status = document.querySelector<HTMLParagraphElement>('#status')!;
  const fillBtn = document.querySelector<HTMLButtonElement>('#fill')!;
  const profileSelect = document.querySelector<HTMLSelectElement>('#profile')!;

  const profiles = await db.profiles.toArray();
  const active = await getActiveProfileId();

  profileSelect.innerHTML = '';
  if (profiles.length === 0) {
    const opt = document.createElement('option');
    opt.textContent = 'No profiles yet — create one in Setup';
    opt.value = '';
    profileSelect.append(opt);
    profileSelect.disabled = true;
  } else {
    profileSelect.disabled = false;
    for (const p of profiles) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === active) opt.selected = true;
      profileSelect.append(opt);
    }
  }

  let statusResult: StatusResult | null = null;
  try {
    statusResult = ((await sendMsg<{ status: StatusResult } & { ok: true }>({
      type: 'applier:status',
    })).status);
  } catch (e) {
    statusResult = { configured: false, unlocked: false, activeProfileId: null, profileCount: profiles.length };
    status.textContent = String((e as Error)?.message ?? e);
  }

  const ok = statusResult && statusResult.configured && statusResult.unlocked && statusResult.activeProfileId;
  badge.textContent = ok ? 'ready' : 'needs setup';
  badge.className = `badge ${ok ? 'ok' : 'warn'}`;
  fillBtn.disabled = !ok;
  if (!statusResult?.configured) status.textContent = 'Open Setup to configure a provider and key.';
  else if (!statusResult?.unlocked) status.textContent = 'Locked — unlock in Setup to use your saved key.';
  else if (!statusResult?.activeProfileId) status.textContent = 'Select a profile above.';
  else {
    const name = profiles.find((p) => p.id === statusResult!.activeProfileId)?.name ?? '';
    status.textContent = `Profile: ${name}`;
  }
}

document.querySelector<HTMLSelectElement>('#profile')!.addEventListener('change', async (e) => {
  const id = (e.target as HTMLSelectElement).value;
  await setActiveProfileId(id || null);
  void refresh();
});

document.querySelector<HTMLButtonElement>('#fill')!.addEventListener('click', async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await browser.tabs.sendMessage(tab.id, { type: 'applier:run' });
    window.close();
  } catch {
    alert("FormPilot can't run on this page (extension pages and chrome:// pages are not supported).");
  }
});

document.querySelector<HTMLButtonElement>('#setup')!.addEventListener('click', () => {
  void browser.runtime.openOptionsPage();
});

void refresh();
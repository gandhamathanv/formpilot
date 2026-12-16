import { browser } from 'wxt/browser';

export interface AppSettings {
  /** Active provider id from PROVIDERS. */
  providerId: string;
  /** Per-provider base URL overrides (e.g. self-hosted gateways). */
  baseUrlOverrides: Record<string, string>;
  /** Optional model overrides; fall back to the provider default. */
  classifierModel?: string;
  answerModel?: string;
}

export const SETTINGS_KEY = 'applier:settings';
export const ACTIVE_PROFILE_KEY = 'applier:activeProfile';

export async function getSettings(): Promise<Partial<AppSettings>> {
  const o = await browser.storage.local.get(SETTINGS_KEY);
  return (o[SETTINGS_KEY] as Partial<AppSettings>) ?? {};
}

export async function setSettings(patch: Partial<AppSettings>): Promise<void> {
  const current = await getSettings();
  await browser.storage.local.set({
    [SETTINGS_KEY]: { ...current, ...patch },
  });
}

export async function getActiveProfileId(): Promise<string | null> {
  const o = await browser.storage.local.get(ACTIVE_PROFILE_KEY);
  return (o[ACTIVE_PROFILE_KEY] as string | undefined) ?? null;
}

export async function setActiveProfileId(id: string | null): Promise<void> {
  if (id === null) await browser.storage.local.remove(ACTIVE_PROFILE_KEY);
  else await browser.storage.local.set({ [ACTIVE_PROFILE_KEY]: id });
}

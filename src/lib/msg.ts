import { browser } from 'wxt/browser';

/**
 * Send a message to the background service worker and unwrap the standard
 * { ok, ... } / { ok: false, error } envelope into a thrown Error on failure.
 */
export async function sendMsg<T extends { ok: true }>(msg: unknown): Promise<T> {
  const res = (await browser.runtime.sendMessage(msg)) as
    | (T & { ok: true })
    | { ok: false; error?: string }
    | undefined;
  if (!res || typeof res !== 'object' || !('ok' in res)) {
    throw new Error('No response from background worker.');
  }
  if (res.ok === false) throw new Error(res.error ?? 'Background worker error.');
  return res;
}

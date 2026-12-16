/**
 * AES-GCM vault for provider API keys.
 *
 * Design:
 * - Passphrase -> PBKDF2 (SHA-256, 600k iterations) -> AES-GCM-256 key.
 * - The encrypted vault lives in chrome.storage.local.
 * - The derived key is cached in chrome.storage.session, which is memory-only:
 *   it survives service-worker restarts but is wiped when the browser closes.
 * - API keys are NEVER stored in code, env files, or plaintext storage.
 *   They are entered at runtime in the extension's Options page.
 */
import { browser } from 'wxt/browser';

const VAULT_KEY = 'applier:vault:v1';
const SESSION_KEY = 'applier:session-key';
const ITER = 600_000;

export interface VaultBlob {
  v: 1;
  /** base64 salt */
  salt: string;
  iter: number;
  /** providerId -> base64(iv) + '.' + base64(ciphertext of JSON secret) */
  secrets: Record<string, string>;
}

export interface ProviderSecret {
  apiKey?: string;
}

const te = new TextEncoder();
const td = new TextDecoder();

const b64 = (u: Uint8Array): string => btoa(String.fromCharCode(...u));
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pass: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: iter, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    true, // extractable: needed for the session cache
    ['encrypt', 'decrypt'],
  );
}

async function encryptJson(key: CryptoKey, data: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    te.encode(JSON.stringify(data)),
  );
  return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

async function decryptJson<T>(key: CryptoKey, blob: string): Promise<T> {
  const [ivS, ctS] = blob.split('.');
  if (!ivS || !ctS) throw new Error('Malformed vault entry');
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(ivS) as BufferSource },
    key,
    unb64(ctS) as BufferSource,
  );
  return JSON.parse(td.decode(pt)) as T;
}

export async function getVault(): Promise<VaultBlob | null> {
  const o = await browser.storage.local.get(VAULT_KEY);
  return (o[VAULT_KEY] as VaultBlob | undefined) ?? null;
}

export async function vaultExists(): Promise<boolean> {
  return (await getVault()) !== null;
}

export async function isUnlocked(): Promise<boolean> {
  const o = await browser.storage.session.get(SESSION_KEY);
  return typeof o[SESSION_KEY] === 'string';
}

async function setSessionKey(key: CryptoKey): Promise<void> {
  const raw = await crypto.subtle.exportKey('raw', key);
  await browser.storage.session.set({ [SESSION_KEY]: b64(new Uint8Array(raw)) });
}

async function sessionKey(): Promise<CryptoKey | null> {
  const o = await browser.storage.session.get(SESSION_KEY);
  const raw = typeof o[SESSION_KEY] === 'string' ? (o[SESSION_KEY] as string) : null;
  if (!raw) return null;
  return crypto.subtle.importKey('raw', unb64(raw) as BufferSource, 'AES-GCM', true, [
    'encrypt',
    'decrypt',
  ]);
}

/** Create (or destructively reset) the vault with initial secrets. */
export async function setupVault(
  passphrase: string,
  secrets: Record<string, ProviderSecret>,
): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(passphrase, salt, ITER);
  const out: Record<string, string> = {};
  for (const [id, secret] of Object.entries(secrets)) {
    if (secret && (secret.apiKey || Object.keys(secret).length)) {
      out[id] = await encryptJson(key, secret);
    }
  }
  const blob: VaultBlob = { v: 1, salt: b64(salt), iter: ITER, secrets: out };
  await browser.storage.local.set({ [VAULT_KEY]: blob });
  await setSessionKey(key);
}

/** Try to unlock with a passphrase. Returns false on wrong passphrase. */
export async function unlockVault(passphrase: string): Promise<boolean> {
  const vault = await getVault();
  if (!vault) return false;
  const key = await derive(passphrase, unb64(vault.salt), vault.iter);
  const first = Object.values(vault.secrets)[0];
  if (first) {
    try {
      await decryptJson(key, first);
    } catch {
      return false;
    }
  }
  await setSessionKey(key);
  return true;
}

export async function lockNow(): Promise<void> {
  await browser.storage.session.remove(SESSION_KEY);
}

/** All decrypted secrets, or null when locked / no vault. */
export async function getSecrets(): Promise<Record<string, ProviderSecret> | null> {
  const vault = await getVault();
  if (!vault) return null;
  const key = await sessionKey();
  if (!key) return null;
  const out: Record<string, ProviderSecret> = {};
  for (const [id, blob] of Object.entries(vault.secrets)) {
    out[id] = await decryptJson<ProviderSecret>(key, blob);
  }
  return out;
}

/** Add/replace secrets for given providers. Requires unlocked vault. */
export async function putSecrets(update: Record<string, ProviderSecret>): Promise<void> {
  const vault = await getVault();
  if (!vault) throw new Error('No vault exists yet — set a passphrase first.');
  const key = await sessionKey();
  if (!key) throw new Error('Vault is locked — unlock first.');
  for (const [id, secret] of Object.entries(update)) {
    if (secret && Object.keys(secret).length) vault.secrets[id] = await encryptJson(key, secret);
  }
  await browser.storage.local.set({ [VAULT_KEY]: vault });
}

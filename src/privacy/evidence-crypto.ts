/**
 * Break-glass raw evidence encryption (WebCrypto only, runs in the browser).
 *
 * The device must be able to LOCK raw footage while the owner is away, but never UNLOCK it alone:
 * - an RSA-OAEP key pair is created once; the device keeps only the public key in readable form;
 * - the private key is stored encrypted with an AES key derived from the owner's passphrase (PBKDF2);
 * - every segment is encrypted with its own random AES-GCM key, which is wrapped with the public key.
 * Losing the passphrase makes the footage unrecoverable. That is intended.
 */
const subtle = globalThis.crypto.subtle;
const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSPHRASE_LENGTH = 12;

export type Vault = {
  version: 1;
  publicKey: ArrayBuffer; // spki
  wrappedPrivateKey: ArrayBuffer; // pkcs8, AES-GCM encrypted with the passphrase key
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  iterations: number;
  createdAt: string;
};

export type SealedSegment = {
  wrappedKey: ArrayBuffer;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
};

const RSA = { name: "RSA-OAEP", hash: "SHA-256" } as const;

async function passphraseKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const material = await subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function createVault(passphrase: string, iterations = PBKDF2_ITERATIONS): Promise<Vault> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  const pair = await subtle.generateKey({ ...RSA, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["encrypt", "decrypt"]);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await passphraseKey(passphrase, salt, iterations);
  const pkcs8 = await subtle.exportKey("pkcs8", pair.privateKey);
  return {
    version: 1,
    publicKey: await subtle.exportKey("spki", pair.publicKey),
    wrappedPrivateKey: await subtle.encrypt({ name: "AES-GCM", iv }, key, pkcs8),
    salt, iv, iterations,
    createdAt: new Date().toISOString(),
  };
}

/** Public key only: enough to lock segments, useless for reading them. */
export function importLockKey(vault: Vault) {
  return subtle.importKey("spki", vault.publicKey, RSA, false, ["encrypt"]);
}

/** Throws "Wrong passphrase." when the passphrase does not match. */
export async function unlockVault(vault: Vault, passphrase: string): Promise<CryptoKey> {
  const key = await passphraseKey(passphrase, vault.salt, vault.iterations);
  let pkcs8: ArrayBuffer;
  try { pkcs8 = await subtle.decrypt({ name: "AES-GCM", iv: vault.iv }, key, vault.wrappedPrivateKey); }
  catch { throw new Error("Wrong passphrase."); }
  return subtle.importKey("pkcs8", pkcs8, RSA, false, ["decrypt"]);
}

export async function sealSegment(lockKey: CryptoKey, data: ArrayBuffer): Promise<SealedSegment> {
  const segmentKey = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, segmentKey, data);
  const wrappedKey = await subtle.encrypt(RSA, lockKey, await subtle.exportKey("raw", segmentKey));
  return { wrappedKey, iv, ciphertext };
}

export async function openSegment(unlockKey: CryptoKey, sealed: SealedSegment): Promise<ArrayBuffer> {
  const raw = await subtle.decrypt(RSA, unlockKey, sealed.wrappedKey);
  const segmentKey = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  return subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, segmentKey, sealed.ciphertext);
}

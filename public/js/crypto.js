/* AES-256-GCM vault encryption with PBKDF2 key derivation (WebCrypto). */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function unb64(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function randomB64(bytes = 16) {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return b64(arr);
}

export const DEFAULT_ITERATIONS = 250_000;

export async function deriveKey(password, saltB64, iterations = DEFAULT_ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: unb64(saltB64), iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Encrypt an object into a portable vault blob. */
export async function encryptVault(obj, password, { salt = null, iterations = DEFAULT_ITERATIONS } = {}) {
  const saltB64 = salt || randomB64(16);
  const key = await deriveKey(password, saltB64, iterations);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = enc.encode(JSON.stringify(obj));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    format: 'ram-vault',
    v: 1,
    kdf: 'PBKDF2',
    hash: 'SHA-256',
    iterations,
    salt: saltB64,
    iv: b64(iv),
    data: b64(ciphertext),
  };
}

/** Decrypt a vault blob. Returns { obj, key, salt, iterations } so the
 *  derived key can be reused for cheap re-saves (new IV each save). */
export async function decryptVault(blob, password) {
  if (!blob || blob.format !== 'ram-vault') {
    throw new Error('Not a valid vault file');
  }
  const key = await deriveKey(password, blob.salt, blob.iterations || DEFAULT_ITERATIONS);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(blob.iv) },
      key,
      unb64(blob.data)
    );
    const obj = JSON.parse(dec.decode(plaintext));
    return { obj, key, salt: blob.salt, iterations: blob.iterations || DEFAULT_ITERATIONS };
  } catch {
    throw new Error('Incorrect password or corrupted vault');
  }
}

/** Re-encrypt an object with an already-derived key (fast re-save). */
export async function reencrypt(obj, key, salt, iterations) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = enc.encode(JSON.stringify(obj));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    format: 'ram-vault',
    v: 1,
    kdf: 'PBKDF2',
    hash: 'SHA-256',
    iterations,
    salt,
    iv: b64(iv),
    data: b64(ciphertext),
  };
}

const ALGORITHM = "AES-GCM";
const TAG_LENGTH_BITS = 128; // 16 bytes
const TAG_LENGTH_BYTES = TAG_LENGTH_BITS / 8;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(hex.length / 2);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Lazily resolved 32-byte key from ENCRYPTION_KEY env var. */
async function getKey(): Promise<CryptoKey> {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex) throw new Error("ENCRYPTION_KEY environment variable is not set");
  if (hex.length !== 64)
    throw new Error(
      "ENCRYPTION_KEY must be a 64-character hex string (32 bytes)",
    );
  return globalThis.crypto.subtle.importKey(
    "raw",
    hexToBytes(hex),
    { name: ALGORITHM },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypts plaintext → "iv:authTag:ciphertext" (all hex-encoded, colon-delimited) */
export async function encrypt(plaintext: string): Promise<string> {
  const key = await getKey();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12)); // 96-bit IV for GCM
  const result = await globalThis.crypto.subtle.encrypt(
    { name: ALGORITHM, iv, tagLength: TAG_LENGTH_BITS },
    key,
    new TextEncoder().encode(plaintext),
  );
  // Web Crypto appends the auth tag to the end of the ciphertext buffer
  const resultBytes = new Uint8Array(result);
  const ciphertext = resultBytes.slice(
    0,
    resultBytes.length - TAG_LENGTH_BYTES,
  );
  const authTag = resultBytes.slice(resultBytes.length - TAG_LENGTH_BYTES);
  return [bytesToHex(iv), bytesToHex(authTag), bytesToHex(ciphertext)].join(
    ":",
  );
}

/** Decrypts "iv:authTag:ciphertext" → plaintext */
export async function decrypt(encoded: string): Promise<string> {
  const key = await getKey();
  const [ivHex, authTagHex, encryptedHex] = encoded.split(":");
  const iv = hexToBytes(ivHex);
  const authTag = hexToBytes(authTagHex);
  const ciphertext = hexToBytes(encryptedHex);
  // Web Crypto expects ciphertext || authTag concatenated
  const combined = new Uint8Array(
    new ArrayBuffer(ciphertext.length + authTag.length),
  );
  combined.set(ciphertext);
  combined.set(authTag, ciphertext.length);
  const result = await globalThis.crypto.subtle.decrypt(
    { name: ALGORITHM, iv, tagLength: TAG_LENGTH_BITS },
    key,
    combined,
  );
  return new TextDecoder().decode(result);
}

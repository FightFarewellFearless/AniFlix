import CryptoJS from 'crypto-js';

export const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_PBKDF2_ITERATIONS = 4096;

export interface RoomCredentials {
  roomId: string;
  writeToken: string;
  masterKey: string;
}

export interface PairingDerived {
  normalizedCode: string;
  pairingId: string;
  wrapMasterHex: string;
}

interface EnvelopeV1 {
  v: 1;
  alg: 'A256CBC-HS256';
  iv: string;
  ct: string;
  tag: string;
}

function bytesToWordArray(bytes: Uint8Array): CryptoJS.lib.WordArray {
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i += 4) {
    words.push(
      ((bytes[i] ?? 0) << 24) |
        ((bytes[i + 1] ?? 0) << 16) |
        ((bytes[i + 2] ?? 0) << 8) |
        (bytes[i + 3] ?? 0),
    );
  }
  return CryptoJS.lib.WordArray.create(words, bytes.length);
}

function wordArrayToBytes(wa: CryptoJS.lib.WordArray): Uint8Array {
  const out = new Uint8Array(wa.sigBytes);
  for (let i = 0; i < wa.sigBytes; i++) {
    out[i] = (wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error('Hex tidak valid');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function utf8Bytes(str: string): Uint8Array {
  return wordArrayToBytes(CryptoJS.enc.Utf8.parse(str));
}

function base64ToBytes(b64: string): Uint8Array {
  return wordArrayToBytes(CryptoJS.enc.Base64.parse(b64));
}

function bytesToBase64(bytes: Uint8Array): string {
  return CryptoJS.enc.Base64.stringify(bytesToWordArray(bytes));
}

/**
 * Generates cryptographically strong bytes without calling CryptoJS.WordArray.random(),
 * which fails on Hermes when globalThis.crypto is absent.
 */
export function secureRandomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error('Panjang byte acak tidak valid');
  }
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } })
    .crypto;
  if (typeof webCrypto?.getRandomValues === 'function') {
    const arr = new Uint8Array(length);
    webCrypto.getRandomValues(arr);
    return arr;
  }

  const expoUuid = (globalThis as { expo?: { uuidv4?: () => string } }).expo?.uuidv4;
  if (typeof expoUuid === 'function') {
    const seedParts: string[] = [];
    const blocks = Math.ceil(length / 16) + 1;
    for (let i = 0; i < blocks; i++) {
      seedParts.push(expoUuid());
    }
    const seed = seedParts.join(':');
    const out = new Uint8Array(length);
    let offset = 0;
    let counter = 0;
    while (offset < length) {
      const digest = wordArrayToBytes(CryptoJS.SHA256(`${seed}:${counter}`));
      const take = Math.min(digest.length, length - offset);
      out.set(digest.subarray(0, take), offset);
      offset += take;
      counter++;
    }
    return out;
  }

  throw new Error('Sumber acak aman tidak tersedia pada perangkat ini');
}

export function sha256Hex(value: string): string {
  return CryptoJS.SHA256(CryptoJS.enc.Utf8.parse(value)).toString(CryptoJS.enc.Hex).toLowerCase();
}

export function pbkdf2HmacSha256(
  passwordUtf8: string,
  saltBytes: Uint8Array,
  iterations: number,
  dkLen: number,
): Uint8Array {
  const keyWords = Math.ceil(dkLen / 4);
  const derived = CryptoJS.PBKDF2(
    CryptoJS.enc.Utf8.parse(passwordUtf8),
    bytesToWordArray(saltBytes),
    {
      keySize: keyWords,
      iterations,
      hasher: CryptoJS.algo.SHA256,
    },
  );
  return wordArrayToBytes(derived).slice(0, dkLen);
}

function deriveSubkeys(masterKeyBytes: Uint8Array): {
  encKey: CryptoJS.lib.WordArray;
  macKey: CryptoJS.lib.WordArray;
} {
  if (masterKeyBytes.length !== 32) {
    throw new Error('Kunci enkripsi harus 32 byte');
  }
  const keyWa = bytesToWordArray(masterKeyBytes);
  const encKey = CryptoJS.HmacSHA256(CryptoJS.enc.Utf8.parse('aniflix-sync-v1:enc'), keyWa);
  const macKey = CryptoJS.HmacSHA256(CryptoJS.enc.Utf8.parse('aniflix-sync-v1:mac'), keyWa);
  return { encKey, macKey };
}

export function normalizePairingCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== PAIRING_CODE_LENGTH) {
    throw new Error('Kode pairing harus terdiri dari 8 karakter');
  }
  for (let i = 0; i < cleaned.length; i++) {
    if (!PAIRING_ALPHABET.includes(cleaned[i])) {
      throw new Error('Kode pairing memuat karakter yang tidak didukung');
    }
  }
  return cleaned;
}

export function formatPairingCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, PAIRING_CODE_LENGTH);
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export function generatePairingCode(): string {
  // 32-char alphabet divides 256 evenly so masking with 0x1f avoids modulo bias.
  const bytes = secureRandomBytes(PAIRING_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_ALPHABET[bytes[i] & 0x1f];
  }
  return code;
}

export function derivePairingIdAndWrapKey(rawCode: string): PairingDerived {
  const normalizedCode = normalizePairingCode(rawCode);
  const pairingId = sha256Hex(`aniflix-sync-v1:pair-id:${normalizedCode}`);
  const salt = utf8Bytes(`aniflix-sync-v1:pair-salt:${pairingId}`);
  const wrapMaster = pbkdf2HmacSha256(
    `aniflix-sync-v1:pair-wrap:${normalizedCode}`,
    salt,
    PAIRING_PBKDF2_ITERATIONS,
    32,
  );
  return {
    normalizedCode,
    pairingId,
    wrapMasterHex: bytesToHex(wrapMaster),
  };
}

export function generateRoomCredentials(): RoomCredentials {
  return {
    roomId: bytesToHex(secureRandomBytes(16)),
    writeToken: bytesToHex(secureRandomBytes(32)),
    masterKey: bytesToHex(secureRandomBytes(32)),
  };
}

export function encryptEnvelope(
  plaintextUtf8: string,
  keyHex: string,
  aadString: string,
  optionalIvBytes?: Uint8Array,
): string {
  const masterKeyBytes = hexToBytes(keyHex);
  const { encKey, macKey } = deriveSubkeys(masterKeyBytes);
  const ivBytes = optionalIvBytes ? new Uint8Array(optionalIvBytes) : secureRandomBytes(16);
  if (ivBytes.length !== 16) {
    throw new Error('IV harus 16 byte');
  }

  const encrypted = CryptoJS.AES.encrypt(
    CryptoJS.enc.Utf8.parse(plaintextUtf8),
    encKey,
    {
      iv: bytesToWordArray(ivBytes),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    },
  );
  const ctBytes = wordArrayToBytes(encrypted.ciphertext);
  const macInput = concatBytes(utf8Bytes(`v1|${aadString}|`), ivBytes, ctBytes);
  const tagBytes = wordArrayToBytes(CryptoJS.HmacSHA256(bytesToWordArray(macInput), macKey));

  const envelope: EnvelopeV1 = {
    v: 1,
    alg: 'A256CBC-HS256',
    iv: bytesToBase64(ivBytes),
    ct: bytesToBase64(ctBytes),
    tag: bytesToBase64(tagBytes),
  };
  return JSON.stringify(envelope);
}

export function decryptEnvelope(envelopeJson: string, keyHex: string, aadString: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(envelopeJson);
  } catch {
    throw new Error('Format data terenkripsi tidak valid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Struktur data terenkripsi tidak valid');
  }
  const env = parsed as Partial<EnvelopeV1>;
  if (
    env.v !== 1 ||
    env.alg !== 'A256CBC-HS256' ||
    typeof env.iv !== 'string' ||
    typeof env.ct !== 'string' ||
    typeof env.tag !== 'string'
  ) {
    throw new Error('Header data terenkripsi tidak dikenali');
  }

  const ivBytes = base64ToBytes(env.iv);
  const ctBytes = base64ToBytes(env.ct);
  const tagBytes = base64ToBytes(env.tag);

  if (ivBytes.length !== 16 || tagBytes.length !== 32 || ctBytes.length < 16 || ctBytes.length % 16 !== 0) {
    throw new Error('Ukuran blok data terenkripsi tidak valid');
  }

  const masterKeyBytes = hexToBytes(keyHex);
  const { encKey, macKey } = deriveSubkeys(masterKeyBytes);
  const macInput = concatBytes(utf8Bytes(`v1|${aadString}|`), ivBytes, ctBytes);
  const expectedTag = wordArrayToBytes(CryptoJS.HmacSHA256(bytesToWordArray(macInput), macKey));

  // Verify HMAC before decrypting to reject tampered or corrupted payloads cleanly.
  if (!constantTimeEqual(expectedTag, tagBytes)) {
    throw new Error('Verifikasi integritas data gagal');
  }

  const cipherParams = CryptoJS.lib.CipherParams.create({
    ciphertext: bytesToWordArray(ctBytes),
  });
  const decrypted = CryptoJS.AES.decrypt(cipherParams, encKey, {
    iv: bytesToWordArray(ivBytes),
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  });

  try {
    return CryptoJS.enc.Utf8.stringify(decrypted);
  } catch {
    throw new Error('Data hasil dekripsi tidak dapat dibaca');
  }
}

export function wrapRoomCredentials(creds: RoomCredentials, rawCode: string): {
  pairingId: string;
  wrappedSecret: string;
} {
  const { pairingId, wrapMasterHex } = derivePairingIdAndWrapKey(rawCode);
  const secretJson = JSON.stringify({
    v: 1,
    roomId: creds.roomId,
    writeToken: creds.writeToken,
    masterKey: creds.masterKey,
  });
  const wrappedSecret = encryptEnvelope(secretJson, wrapMasterHex, pairingId);
  return { pairingId, wrappedSecret };
}

export function unwrapRoomCredentials(wrappedSecret: string, rawCode: string): RoomCredentials {
  const { pairingId, wrapMasterHex } = derivePairingIdAndWrapKey(rawCode);
  const plaintext = decryptEnvelope(wrappedSecret, wrapMasterHex, pairingId);
  const parsed = JSON.parse(plaintext) as Partial<RoomCredentials & { v: number }>;
  if (
    parsed.v !== 1 ||
    typeof parsed.roomId !== 'string' ||
    !/^[a-f0-9]{32}$/.test(parsed.roomId) ||
    typeof parsed.writeToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.writeToken) ||
    typeof parsed.masterKey !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.masterKey)
  ) {
    throw new Error('Kredensial ruang sync tidak valid');
  }
  return {
    roomId: parsed.roomId,
    writeToken: parsed.writeToken,
    masterKey: parsed.masterKey,
  };
}

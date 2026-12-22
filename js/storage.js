import { createDefaultState, normalizeState } from "./cycle.js";

const STORAGE_KEY = "meu_ciclo_app_v1";
const PBKDF2_ITERATIONS = 120000;

function getSubtleCrypto() {
  if (typeof globalThis !== "undefined" && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error("Criptografia do navegador indisponível neste ambiente.");
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(pin, saltBytes) {
  const cryptoObj = getSubtleCrypto();
  const enc = new TextEncoder();
  const keyMaterial = await cryptoObj.subtle.importKey(
    "raw",
    enc.encode(String(pin)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return cryptoObj.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptPayload(dataObj, secret) {
  const cryptoObj = getSubtleCrypto();
  const salt = cryptoObj.getRandomValues(new Uint8Array(16));
  const iv = cryptoObj.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(secret, salt);
  const encoded = new TextEncoder().encode(JSON.stringify(dataObj));
  const cipherBuf = await cryptoObj.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);

  return {
    encrypted: true,
    v: 1,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf))
  };
}

export async function decryptPayload(envelope, secret) {
  if (!envelope || !envelope.encrypted || !envelope.salt || !envelope.iv || !envelope.ciphertext) {
    throw new Error("Arquivo ou cofre criptografado inválido.");
  }
  const cryptoObj = getSubtleCrypto();
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const key = await deriveAesKey(secret, salt);

  try {
    const plainBuf = await cryptoObj.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    const jsonText = new TextDecoder().decode(plainBuf);
    return JSON.parse(jsonText);
  } catch {
    throw new Error("Senha ou PIN incorreto.");
  }
}

export function createStorageAdapter(store = globalThis.localStorage) {
  function readRaw() {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  }

  function hasPinLock() {
    const raw = readRaw();
    return Boolean(raw && raw.encrypted === true);
  }

  async function load(pin = null) {
    const raw = readRaw();
    if (!raw) {
      return createDefaultState();
    }
    if (raw.encrypted) {
      if (!pin) {
        throw new Error("PIN_REQUIRED");
      }
      const decrypted = await decryptPayload(raw, pin);
      return normalizeState(decrypted);
    }
    return normalizeState(raw);
  }

  async function save(state, pin = null) {
    const normalized = normalizeState(state);
    if (pin) {
      const envelope = await encryptPayload(normalized, pin);
      store.setItem(STORAGE_KEY, JSON.stringify(envelope));
    } else {
      store.setItem(STORAGE_KEY, JSON.stringify(normalized));
    }
    return normalized;
  }

  function clearAll() {
    store.removeItem(STORAGE_KEY);
  }

  return {
    hasPinLock,
    load,
    save,
    clearAll
  };
}

/**
 * Exports state into a portable backup envelope (optionally password/PIN encrypted).
 */
export async function buildBackupData(state, password = "") {
  const normalized = normalizeState(state);
  const payload = {
    app: "meu-ciclo",
    exportedAt: new Date().toISOString(),
    data: normalized
  };
  if (password && password.trim()) {
    const sealed = await encryptPayload(payload, password.trim());
    return JSON.stringify({ app: "meu-ciclo-backup", ...sealed }, null, 2);
  }
  return JSON.stringify(payload, null, 2);
}

/**
 * Parses and validates a backup JSON string (plain or encrypted).
 */
export async function parseBackupData(jsonText, password = "") {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("O arquivo escolhido não é um backup válido.");
  }

  if (parsed && parsed.encrypted) {
    if (!password || !password.trim()) {
      const err = new Error("Este backup está protegido por senha.");
      err.code = "BACKUP_PASSWORD_REQUIRED";
      throw err;
    }
    const decrypted = await decryptPayload(parsed, password.trim());
    if (!decrypted || !decrypted.data) {
      throw new Error("Backup corrompido ou formato desconhecido.");
    }
    return normalizeState(decrypted.data);
  }

  if (parsed && parsed.app === "meu-ciclo" && parsed.data) {
    return normalizeState(parsed.data);
  }

  if (parsed && Array.isArray(parsed.cycles)) {
    return normalizeState(parsed);
  }

  throw new Error("Formato de backup não reconhecido.");
}

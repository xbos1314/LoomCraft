import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { getCredentialKeyPem, getLegacyCredentialKeyPem, resolveLoomCraftDataDir } from "../config/env.js";
import { logger } from "../util/logger.js";

/**
 * Key material for the login credential envelope.
 *
 * The browser encrypts `{u, p, ts, n}` with the public key; only this process
 * can open it. Two properties matter operationally:
 *
 * - **Stability.** A key that changes on restart breaks every page loaded
 *   before the restart, and on a multi-replica deployment it breaks whichever
 *   replica the load balancer did not hand the request to. The key therefore
 *   comes from the environment or from a file that survives restarts, never
 *   from a per-boot generation when anything else is already in play.
 * - **Rotatability.** Every ciphertext names the `kid` it was sealed for, so a
 *   new key can go live while the previous one keeps answering old clients.
 *
 * `kid` is a hash of the public key rather than a random label: it is stable
 * across replicas that share the key, and it cannot drift from the key it names.
 */

const ALG = "RSA-OAEP-256" as const;
const MODULUS_BITS = 3072;
const KID_BYTES = 16;
const KEY_FILE_NAME = "credential-key.pem";

export type CredentialKeyStatus = "active" | "legacy";

export interface CredentialKey {
  kid: string;
  /** `RSA-OAEP-256` — the only algorithm this server accepts. */
  alg: typeof ALG;
  /** SPKI, base64url — what the browser hands to `crypto.subtle.importKey`. */
  publicKeyB64u: string;
  status: CredentialKeyStatus;
  /** Where this key came from, for the startup log. */
  source: string;
  privateKey: crypto.KeyObject;
}

export interface CredentialPublicKeyInfo {
  kid: string;
  alg: typeof ALG;
  key: string;
  status: CredentialKeyStatus;
}

export interface CredentialKeySet {
  keys: CredentialPublicKeyInfo[];
  default_kid: string;
  /** Suggested client-side cache lifetime, in seconds. */
  ttl: number;
}

let cache: CredentialKey[] | null = null;

export function credentialKeyFilePath(): string {
  return path.join(resolveLoomCraftDataDir(), KEY_FILE_NAME);
}

function kidForPublicKey(publicKey: crypto.KeyObject): { kid: string; spkiB64u: string } {
  const der = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const kid = crypto.createHash("sha256").update(der).digest().subarray(0, KID_BYTES).toString("base64url");
  return { kid, spkiB64u: der.toString("base64url") };
}

function buildKey(pem: string, status: CredentialKeyStatus, source: string): CredentialKey {
  let privateKey: crypto.KeyObject;
  try {
    privateKey = crypto.createPrivateKey(pem);
  } catch (err) {
    throw new Error(
      `Cannot read the credential private key from ${source}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (privateKey.asymmetricKeyType !== "rsa") {
    throw new Error(`The credential key from ${source} must be an RSA key, got "${privateKey.asymmetricKeyType}"`);
  }
  const details = privateKey.asymmetricKeyDetails;
  if (details?.modulusLength && details.modulusLength < MODULUS_BITS) {
    throw new Error(
      `The credential key from ${source} is ${details.modulusLength}-bit; ${MODULUS_BITS} is the minimum`,
    );
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const { kid, spkiB64u } = kidForPublicKey(publicKey);
  return { kid, alg: ALG, publicKeyB64u: spkiB64u, status, source, privateKey };
}

function readKeyFile(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const mode = fs.statSync(filePath).mode & 0o777;
    if (mode & 0o077) {
      // Group/world readable means the key is exposed to anyone on the host.
      logger.warn(
        `credential key ${filePath} is readable by other users (mode ${mode.toString(8)}); run: chmod 600 ${filePath}`,
      );
    }
    return fs.readFileSync(filePath, "utf8");
  } catch (err) {
    logger.warn(`cannot read credential key ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function generateAndStore(filePath: string): string {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: MODULUS_BITS,
    publicExponent: 0x10001,
  });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, pem, { mode: 0o600 });
  // writeFileSync only applies the mode when creating the file.
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best effort; the warning on read covers the rest.
  }
  return pem;
}

/**
 * Active key first, then any legacy key still serving older clients.
 *
 * Legacy sources, in order: `LOOMCRAFT_CREDENTIAL_KEY_LEGACY`, then the key file
 * when the active key came from the environment (that is exactly the state a
 * rotation leaves behind).
 */
function load(): CredentialKey[] {
  const envPem = getCredentialKeyPem();
  const filePath = credentialKeyFilePath();
  const filePem = readKeyFile(filePath);

  let activePem: string;
  let activeSource: string;
  if (envPem) {
    activePem = envPem;
    activeSource = "LOOMCRAFT_CREDENTIAL_KEY";
  } else if (filePem) {
    activePem = filePem;
    activeSource = filePath;
  } else {
    activePem = generateAndStore(filePath);
    activeSource = `${filePath} (generated)`;
    logger.info(`credential key generated at ${filePath} (mode 600)`);
  }

  const keys: CredentialKey[] = [buildKey(activePem, "active", activeSource)];

  const legacyCandidates: Array<{ pem: string; source: string }> = [];
  const envLegacy = getLegacyCredentialKeyPem();
  if (envLegacy) legacyCandidates.push({ pem: envLegacy, source: "LOOMCRAFT_CREDENTIAL_KEY_LEGACY" });
  if (envPem && filePem) legacyCandidates.push({ pem: filePem, source: filePath });

  for (const candidate of legacyCandidates) {
    const built = buildKey(candidate.pem, "legacy", candidate.source);
    if (keys.some((key) => key.kid === built.kid)) continue;
    keys.push(built);
  }

  return keys;
}

/** All usable keys, active first. Cached for the process lifetime. */
export function getCredentialKeys(): CredentialKey[] {
  if (!cache) cache = load();
  return cache;
}

export function getDefaultCredentialKey(): CredentialKey {
  return getCredentialKeys()[0];
}

export function findCredentialKey(kid: string): CredentialKey | undefined {
  return getCredentialKeys().find((key) => key.kid === kid);
}

/** What the browser is allowed to know: public halves only. */
export function describeCredentialPublicKeys(ttlSeconds = 300): CredentialKeySet {
  const keys = getCredentialKeys();
  return {
    keys: keys.map(({ kid, alg, publicKeyB64u, status }) => ({ kid, alg, key: publicKeyB64u, status })),
    default_kid: keys[0].kid,
    ttl: ttlSeconds,
  };
}

/** Open one envelope. Throws when the key does not match or the padding is wrong. */
export function decryptCredential(key: CredentialKey, ciphertext: Buffer): Buffer {
  return crypto.privateDecrypt(
    { key: key.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    ciphertext,
  );
}

/** One-line startup summary: which key is live and where it came from. */
export function describeCredentialKeyPolicy(): string {
  const keys = getCredentialKeys();
  const active = keys[0];
  const legacy = keys.filter((key) => key.status === "legacy").map((key) => key.kid);
  const suffix = legacy.length ? ` | legacy: ${legacy.join(", ")}` : "";
  return `credential envelope: ${ALG} | kid ${active.kid} | source ${active.source}${suffix}`;
}

/** Test-only: drop the cached keys so a new environment is picked up. */
export function __resetCredentialKeysForTests(): void {
  cache = null;
}

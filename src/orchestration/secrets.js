import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
function keyFromEnvironment() {
  const encoded = process.env.VORTEX_MASTER_KEY;
  if (!encoded) throw new Error("VORTEX_MASTER_KEY is not configured");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("VORTEX_MASTER_KEY must be a base64-encoded 32-byte key");
  return key;
}

/** AES-256-GCM authenticated encryption. Keep the master key outside GitHub and the database. */
export function encryptSecretBundle(value, key = keyFromEnvironment()) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("vortex-cloud:secret-bundle:v1"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(".");
}

export function decryptSecretBundle(envelope, key = keyFromEnvironment()) {
  const [version, ivText, tagText, dataText, extra] = String(envelope).split(".");
  if (version !== VERSION || !ivText || !tagText || !dataText || extra) throw new Error("Invalid encrypted secret envelope");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64"));
  decipher.setAAD(Buffer.from("vortex-cloud:secret-bundle:v1"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(dataText, "base64")), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8"));
}

export function encodeDeploymentConfig(config) {
  // Base64 is transport encoding only, not encryption. Never use it for secrets.
  return Buffer.from(JSON.stringify(config), "utf8").toString("base64");
}

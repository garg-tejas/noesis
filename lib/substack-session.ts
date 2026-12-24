import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

const ALGORITHM = "aes-256-gcm"

function getEncryptionKey(): Buffer {
  const encodedKey = process.env.SUBSTACK_SESSION_ENCRYPTION_KEY
  if (!encodedKey) {
    throw new Error("SUBSTACK_SESSION_ENCRYPTION_KEY is not configured")
  }

  const key = Buffer.from(encodedKey, "base64")
  if (key.length !== 32) {
    throw new Error("SUBSTACK_SESSION_ENCRYPTION_KEY must be a base64-encoded 32-byte value")
  }
  return key
}

/** The owner's ID is authenticated with the ciphertext, so a row copied to another user cannot be decrypted. */
export function encryptSubstackSession(session: string, userId: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, getEncryptionKey(), iv)
  cipher.setAAD(Buffer.from(userId, "utf8"))
  const encrypted = Buffer.concat([cipher.update(session, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return ["v2", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".")
}

/** Reads v2, and v1 rows saved before the owner was bound to the ciphertext. */
export function decryptSubstackSession(value: string, userId: string): string {
  const [version, ivValue, tagValue, encryptedValue] = value.split(".")
  if ((version !== "v1" && version !== "v2") || !ivValue || !tagValue || !encryptedValue) {
    throw new Error("Stored Substack session has an invalid format")
  }

  const decipher = createDecipheriv(ALGORITHM, getEncryptionKey(), Buffer.from(ivValue, "base64url"), { authTagLength: 16 })
  if (version === "v2") decipher.setAAD(Buffer.from(userId, "utf8"))
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"))
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedValue, "base64url")),
    decipher.final(),
  ]).toString("utf8")
}

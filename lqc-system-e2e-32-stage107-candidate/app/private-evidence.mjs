import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function evidenceCipher(key, scope) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error("Separate 32-byte evidence key required");
  const secret = Buffer.from(key);
  const aad = Buffer.from(JSON.stringify(["lqc-creator-private-v1", scope]));
  return {
    seal(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, iv);
      cipher.setAAD(aad);
      const bytes = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return ["v1", iv, cipher.getAuthTag(), bytes].map((v) => Buffer.isBuffer(v) ? v.toString("base64url") : v).join(".");
    },
    open(row) {
      const [version, nonce, tag, ciphertext, extra] = row.split(".");
      if (version !== "v1" || !nonce || !tag || !ciphertext || extra !== undefined) throw Error("Unsupported evidence envelope");
      const iv = Buffer.from(nonce, "base64url");
      const mac = Buffer.from(tag, "base64url");
      if (iv.length !== 12 || mac.length !== 16) throw Error("Invalid evidence envelope");
      const decipher = createDecipheriv("aes-256-gcm", secret, iv, { authTagLength: 16 });
      decipher.setAAD(aad);
      decipher.setAuthTag(mac);
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}

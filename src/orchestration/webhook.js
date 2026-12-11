import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyWebhook(rawBody, signatureHeader, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof signatureHeader !== "string" || !secret) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const supplied = Buffer.from(signatureHeader);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function parsePushEvent(payload) {
  if (!payload?.repository?.full_name || !payload?.after || payload.deleted) return null;
  return { repository: payload.repository.full_name, ref: payload.ref, commitSha: payload.after };
}

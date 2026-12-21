import { createHmac, timingSafeEqual } from 'node:crypto';

const HEX_SHA256 = /^[0-9a-f]{64}$/i;

/**
 * MT signs the raw request body: X-Signature = hex(HMAC-SHA256(webhookKey, body)).
 * Must run on the exact bytes received — re-serialising parsed JSON changes the signature.
 * (The SDK's validateSignature uses `===`; this is the constant-time equivalent.)
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  key: string,
): boolean {
  if (!signature || !HEX_SHA256.test(signature)) return false;
  const expected = createHmac('sha256', key).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

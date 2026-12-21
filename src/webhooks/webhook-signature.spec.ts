import { createHmac } from 'node:crypto';
import { verifyWebhookSignature } from './webhook-signature';

const key = 'whsec_test_key';
const body = Buffer.from('{"event":"activated","data":{"id":"abc"}}');
const sign = (b: Buffer, k = key) => createHmac('sha256', k).update(b).digest('hex');

describe('verifyWebhookSignature', () => {
  it('accepts a correct signature', () => {
    expect(verifyWebhookSignature(body, sign(body), key)).toBe(true);
  });

  it('accepts uppercase hex', () => {
    expect(verifyWebhookSignature(body, sign(body).toUpperCase(), key)).toBe(true);
  });

  it('rejects a tampered body', () => {
    const tampered = Buffer.from(body.toString().replace('abc', 'xyz'));
    expect(verifyWebhookSignature(tampered, sign(body), key)).toBe(false);
  });

  it('rejects the wrong key', () => {
    expect(verifyWebhookSignature(body, sign(body, 'other'), key)).toBe(false);
  });

  it.each([undefined, '', 'not-hex', 'ab'.repeat(31)])('rejects malformed signature %p', (sig) => {
    expect(verifyWebhookSignature(body, sig, key)).toBe(false);
  });
});

// A Web Push message encrypted for one phone (RFC 8291, aes128gcm): sealed here with the phone's own keys, so
// neither the relay that delivers it nor the push service can read it.
import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

export interface PushSubscriptionKeys {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

const b64 = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/** The request body for the push service (Content-Encoding: aes128gcm). */
export function encryptPush(sub: PushSubscriptionKeys, payload: string): Buffer {
  const uaPublic = b64(sub.keys.p256dh);
  const authSecret = b64(sub.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Not a usable push subscription.');
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  // One record: the payload, then the last-record delimiter.
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

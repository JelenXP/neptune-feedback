// Web Push without a third-party service: the message is encrypted for the browser
// (RFC 8291, aes128gcm) and the request is signed with the site's VAPID key (RFC 8292).

import { b64url, unb64url } from './util.mjs';

const enc = new TextEncoder();
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// A P-256 public key in the 65-byte uncompressed form, as a JWK.
const pointToJwk = (point, d) => ({
  kty: 'EC', crv: 'P-256', x: b64url(point.slice(1, 33)), y: b64url(point.slice(33, 65)), ...(d ? { d } : {}), ext: true,
});

// Encrypts payload for one subscription. `local` (an ECDH key pair) and `salt` are only
// passed in by tests, to check against the RFC's example.
export async function encryptPayload(payload, p256dh, auth, { local, salt } = {}) {
  const uaPublic = unb64url(p256dh);
  const authSecret = unb64url(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('bad subscription keys');
  local ||= await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  salt ||= crypto.getRandomValues(new Uint8Array(16));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const data = typeof payload === 'string' ? enc.encode(payload) : payload;
  const plain = concat(data, new Uint8Array([2]));   // 2 = the last (and only) record
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));

  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  return concat(header, asPublic, cipher);
}

export async function importLocalKeys(publicB64, privateB64) {
  const point = unb64url(publicB64);
  const jwk = pointToJwk(point, privateB64);
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = await crypto.subtle.importKey('raw', point, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  return { privateKey, publicKey };
}

// The VAPID header for a push service: a short-lived ES256 token naming the service's origin.
export async function vapidHeader(endpoint, publicKey, privateKey, subject, at = Date.now()) {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(at / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', pointToJwk(unb64url(publicKey), privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${publicKey}`;
}

// Push services browsers use. Subscriptions pointing anywhere else are refused, so the
// Worker can never be made to send requests to an address someone picked.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[\w-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[\w.-]+\.push\.apple\.com$/];
export function validSubscription(sub) {
  try {
    const u = new URL(sub.endpoint);
    return u.protocol === 'https:' && PUSH_HOSTS.some(r => r.test(u.hostname))
      && unb64url(sub.keys.p256dh).length === 65 && unb64url(sub.keys.auth).length === 16;
  } catch { return false; }
}

// Sends one message. Returns 'gone' when the browser unsubscribed, so the row can go.
export async function sendPush(env, sub, message, authorization) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return 'off';
  const body = await encryptPayload(JSON.stringify(message), sub.p256dh, sub.auth);
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization,
      'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal',
    },
    body,
  });
  if (r.status === 404 || r.status === 410) return 'gone';
  if (!r.ok) console.warn('push failed', r.status, new URL(sub.endpoint).hostname);
  return r.ok ? 'sent' : 'failed';
}

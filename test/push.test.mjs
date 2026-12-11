import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptPayload, importLocalKeys, vapidHeader, validSubscription } from '../src/push.mjs';
import { b64url, unb64url } from '../src/util.mjs';

// RFC 8291, Appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  result: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('encrypts exactly as the example in RFC 8291', async () => {
  const local = await importLocalKeys(RFC.asPublic, RFC.asPrivate);
  const out = await encryptPayload(RFC.plaintext, RFC.uaPublic, RFC.auth, { local, salt: unb64url(RFC.salt) });
  assert.equal(b64url(out), RFC.result);
});

test('the VAPID token is signed by the site key and names the push service', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const priv = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
  const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', pub, priv, 'https://feedback.example');
  const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, pub);
  const [h, c, s] = token.split('.');
  const claims = JSON.parse(new TextDecoder().decode(unb64url(c)));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://feedback.example');
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, unb64url(s), new TextEncoder().encode(`${h}.${c}`));
  assert.ok(ok);
});

test('only real push services are accepted', () => {
  const keys = { p256dh: RFC.uaPublic, auth: RFC.auth };
  assert.ok(validSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys }));
  assert.ok(validSubscription({ endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x', keys }));
  assert.equal(validSubscription({ endpoint: 'https://169.254.169.254/latest', keys }), false);
  assert.equal(validSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys }), false);
  assert.equal(validSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'AA', auth: RFC.auth } }), false);
});

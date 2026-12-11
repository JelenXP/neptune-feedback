// Makes the site's Web Push key pair. Run once, then:
//   put the public key in wrangler.jsonc as VAPID_PUBLIC_KEY
//   npx wrangler secret put VAPID_PRIVATE_KEY   (paste the private key)
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const b64 = b => Buffer.from(b).toString('base64url');
console.log('VAPID_PUBLIC_KEY =', b64(await crypto.subtle.exportKey('raw', pair.publicKey)));
console.log('VAPID_PRIVATE_KEY =', (await crypto.subtle.exportKey('jwk', pair.privateKey)).d);

// Kjør: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('https');
const { create, encrypt } = require('../lib/push');

// Mottakersiden slik RFC 8291 beskriver den (det nettleseren gjør).
function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.strictEqual(pt[pt.length - 1], 2, 'siste post skal slutte med 0x02');
  assert.strictEqual(body.readUInt32BE(16), 4096);
  return pt.subarray(0, -1).toString();
}

function client() {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ua, auth, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}

test('RFC 8291 seksjon 5: samme bytes som eksempelet', () => {
  const as = crypto.createECDH('prime256v1');
  as.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const out = encrypt(keys, Buffer.from('When I grow up, I want to be a watermelon'), Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), as);
  assert.strictEqual(out.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('kryptert melding kan leses av mottakeren', () => {
  const c = client();
  const msg = JSON.stringify({ title: 'gateway-api: trenger deg', body: 'æøå' });
  assert.strictEqual(decrypt(encrypt(c.keys, Buffer.from(msg)), c.ua, c.auth), msg);
});

test('abonnement valideres, VAPID-signaturen holder, og 410 fjerner abonnementet', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-push-'));
  const p = create(dir);
  assert.strictEqual(create(dir).publicKey, p.publicKey, 'nøkkelen gjenbrukes');
  assert.strictEqual(p.subscribe({ endpoint: 'http://x.test/a', keys: client().keys }), false, 'krever https');
  assert.strictEqual(p.subscribe({ endpoint: 'https://x.test/a', keys: { p256dh: 'x', auth: 'y' } }), false);

  const c = client();
  assert.ok(p.subscribe({ endpoint: 'https://push.example.test/abc', keys: c.keys }));
  assert.strictEqual(p.count(), 1);

  let seen;
  t.mock.method(http, 'request', (url, opts, cb) => {
    seen = { url, headers: opts.headers };
    const { EventEmitter } = require('events');
    const req = new EventEmitter();
    req.end = (body) => { seen.body = body; cb(Object.assign(new EventEmitter(), { statusCode: 410, resume() {} })); };
    return req;
  });
  await p.send({ title: 'hei' });

  assert.strictEqual(decrypt(seen.body, c.ua, c.auth), JSON.stringify({ title: 'hei' }));
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(seen.headers.Authorization);
  assert.ok(m, 'Authorization-header');
  assert.strictEqual(JSON.parse(Buffer.from(m[2], 'base64url')).aud, 'https://push.example.test');
  const pub = Buffer.from(m[4], 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
  assert.strictEqual(p.count(), 0, '410 fjerner abonnementet');
});

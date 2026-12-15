// Web Push uten avhengigheter: VAPID (RFC 8292) og aes128gcm-kryptering (RFC 8291) med Nodes crypto.
// Nøkkelpar og abonnementer lagres i statusmappen, så de overlever omstart.
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');

function create(dir) {
  const KEY_FILE = path.join(dir, '.vapid.json');
  const SUB_FILE = path.join(dir, '.push.json');

  let jwk;
  try { jwk = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')); } catch {}
  if (!jwk || !jwk.d) {
    jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    fs.writeFileSync(KEY_FILE, JSON.stringify(jwk), { mode: 0o600 });
  }
  const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));

  let subs = [];
  try { subs = JSON.parse(fs.readFileSync(SUB_FILE, 'utf8')) || []; } catch {}
  const save = () => fs.writeFileSync(SUB_FILE, JSON.stringify(subs), { mode: 0o600 });

  // Kommer fra nettleseren: sjekk formen før vi lagrer og senere poster til endepunktet.
  function subscribe(s) {
    let u;
    try { u = new URL(s.endpoint); } catch { return false; }
    const k = s.keys || {};
    if (u.protocol !== 'https:' || typeof k.p256dh !== 'string' || typeof k.auth !== 'string') return false;
    if (Buffer.from(k.p256dh, 'base64url').length !== 65 || Buffer.from(k.auth, 'base64url').length !== 16) return false;
    subs = subs.filter((x) => x.endpoint !== s.endpoint).concat({ endpoint: s.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } });
    save();
    return true;
  }
  function unsubscribe(endpoint) {
    const n = subs.length;
    subs = subs.filter((x) => x.endpoint !== endpoint);
    if (subs.length !== n) save();
  }

  function vapid(endpoint) {
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const body = b64u(JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: 'mailto:agent-board@example.com',
    }));
    const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
  }

  function sendOne(sub, payload) {
    return new Promise((resolve) => {
      const body = encrypt(sub.keys, Buffer.from(JSON.stringify(payload)));
      const req = https.request(sub.endpoint, {
        method: 'POST',
        timeout: 15000,
        headers: {
          TTL: '3600', Urgency: 'high', 'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream', 'Content-Length': body.length,
          Authorization: vapid(sub.endpoint),
        },
      }, (res) => {
        res.resume();
        // 404/410: abonnementet finnes ikke lenger (appen slettet, varsler slått av).
        if (res.statusCode === 404 || res.statusCode === 410) unsubscribe(sub.endpoint);
        else if (res.statusCode >= 400) console.warn('Push feilet', res.statusCode, new URL(sub.endpoint).host);
        resolve(res.statusCode);
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (e) => { console.warn('Push feilet', e.message); resolve(0); });
      req.end(body);
    });
  }

  return {
    publicKey,
    subscribe,
    unsubscribe,
    count: () => subs.length,
    send: (payload) => Promise.all(subs.map((s) => sendOne(s, payload))),
  };
}

// RFC 8291: én post, aes128gcm.
// salt og ecdh kan settes fra testen (RFC 8291 sin testvektor); ellers nye for hver melding.
function encrypt(keys, plaintext, salt = crypto.randomBytes(16), ecdh = null) {
  const uaPublic = Buffer.from(keys.p256dh, 'base64url');
  const auth = Buffer.from(keys.auth, 'base64url');
  if (!ecdh) { ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([plaintext, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

module.exports = { create, encrypt };

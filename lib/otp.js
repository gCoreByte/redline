'use strict';

const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function parseSecret(input) {
  let text = String(input || '').trim();
  if (!text) return null;
  if (/^otpauth:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      throw invalid('That otpauth:// link is not valid.');
    }
    text = url.searchParams.get('secret') || '';
    const algorithm = (url.searchParams.get('algorithm') || 'SHA1').toUpperCase();
    const digits = Number(url.searchParams.get('digits') || 6);
    const period = Number(url.searchParams.get('period') || 30);
    if (algorithm !== 'SHA1' || digits !== 6 || period !== 30) {
      throw invalid('redline supports one-time codes with SHA1, 6 digits and 30 seconds, the usual authenticator setup.');
    }
  }
  const secret = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!secret || [...secret].some((ch) => !ALPHABET.includes(ch))) {
    throw invalid('The one-time code secret must be the base32 key from the app\'s setup page, or its otpauth:// link.');
  }
  return secret;
}

function decode(secret) {
  let bits = '';
  for (const ch of secret) bits += ALPHABET.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totp(secret, time = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 1000 / 30)));
  const mac = crypto.createHmac('sha1', decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 1000000;
  return String(code).padStart(6, '0');
}

function freshCode(secret, time = Date.now()) {
  const left = 30000 - (time % 30000);
  return { code: totp(secret, time), waitMs: left < 3000 ? left + 200 : 0 };
}

module.exports = { parseSecret, totp, freshCode };

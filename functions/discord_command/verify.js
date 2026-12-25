'use strict';

const { createPublicKey, verify: verifySignature } = require('node:crypto');

// Our own rule, not one from the Discord docs: an old request that somebody recorded is not accepted again.
const TOLERANCE_SECONDS = 5 * 60;
// Discord shows the raw 32 bytes of the key as hex. Node wants them in this standard wrapper for Ed25519 keys (RFC 8410).
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function publicKey(hex) {
  if (!/^[0-9a-fA-F]{64}$/.test(hex || '')) throw new Error('DISCORD_PUBLIC_KEY is not set to a public key');
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
}

// Checks the signature over the timestamp and the exact bytes that arrived.
// https://docs.discord.com/developers/interactions/overview
function verify({ headers, body, publicKeyHex, nowMs }) {
  const key = publicKey(publicKeyHex);
  const signature = headers['x-signature-ed25519'];
  const timestamp = headers['x-signature-timestamp'];
  if (typeof signature !== 'string' || !/^[0-9a-fA-F]{128}$/.test(signature)) return false;
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp)) return false;
  if (!verifySignature(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signature, 'hex'))) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS;
}

module.exports = { verify };

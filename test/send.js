'use strict';

// Sends signed, made-up interactions to your function, without Discord. Only for a test deployment, because the
// function has to use the public key of this test instead of the one from Discord.
//   npm run send                          makes test-key.pem and prints its public key
//   npm run send -- YOUR_FUNCTION_URL     sends a PING, a wrong signature, and one command twice
// APP_ID and GUILD_ID replace the made-up IDs. No answer is edited, because the interaction token is not a real one.
const fs = require('node:fs');
const path = require('node:path');
const { createPrivateKey, createPublicKey, generateKeyPairSync } = require('node:crypto');
const { APP, GUILD, hexOf, interaction, signed } = require('./discord');

const file = path.join(__dirname, '..', 'test-key.pem');
if (!fs.existsSync(file)) {
  fs.writeFileSync(file, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
}
const key = createPrivateKey(fs.readFileSync(file));
const [url] = process.argv.slice(2);
if (!url) {
  console.log('DISCORD_PUBLIC_KEY for the test:', hexOf(createPublicKey(key)));
  process.exit(0);
}

const { APP_ID = APP, GUILD_ID = GUILD } = process.env;
const command = JSON.stringify(interaction({ id: String(Date.now()) + '00000', application_id: APP_ID, guild_id: GUILD_ID }));
const ping = JSON.stringify({ type: 1, application_id: APP_ID });

(async () => {
  for (const [label, body, headers] of [
    ['PING', ping, signed(ping, { key })],
    ['PING with a wrong signature', ping, signed(ping + ' ', { key })],
    ['Command', command, signed(command, { key })],
    ['Same command again', command, signed(command, { key })]
  ]) {
    const started = Date.now();
    const res = await fetch(url, { method: 'POST', headers, body });
    console.log(`${label}: ${res.status} in ${Date.now() - started} ms: ${await res.text()}`);
  }
})();

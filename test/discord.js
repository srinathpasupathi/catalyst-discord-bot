'use strict';

const http = require('node:http');
const { generateKeyPairSync, sign } = require('node:crypto');

// All made up.
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const CHANNEL = '300000000000000003';
const USER = '400000000000000004';
const BOT_TOKEN = 'not-a-real-bot-token';
const TOKEN = 'not-a-real-interaction-token';

const hexOf = (publicKey) => publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY = hexOf(publicKey);

let counter = 0;
// The fields of https://docs.discord.com/developers/interactions/receiving-and-responding that this repo reads.
function interaction({ minutes = 30, about = 'stand-up', ...extra } = {}) {
  return {
    id: String(500000000000000000n + BigInt(++counter)), application_id: APP, type: 2, version: 1, token: TOKEN,
    guild_id: GUILD, channel_id: CHANNEL, member: { user: { id: USER, username: 'sample' } },
    data: { id: '600000000000000006', name: 'remind', type: 1, options: [{ name: 'minutes', type: 4, value: minutes }, { name: 'about', type: 3, value: about }] },
    ...extra
  };
}

function signed(body, { key = privateKey, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  return {
    'content-type': 'application/json',
    'x-signature-timestamp': String(timestamp),
    'x-signature-ed25519': sign(null, Buffer.from(timestamp + body), key).toString('hex')
  };
}

// A stand-in for the Discord API.
async function startDiscord() {
  const discord = { calls: [], reply: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { method: req.method, path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
    discord.calls.push(call);
    const [status, headers = {}] = (discord.reply && discord.reply(call)) || [200];
    if (status === 'drop') return req.socket.destroy();
    res.writeHead(status, headers);
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // The code only knows the real address, so the tests turn it into this server at the last moment.
  const realFetch = globalThis.fetch;
  discord.fetch = (url, options) => realFetch(String(url).replace(/^https:\/\/discord\.com/, origin), options);
  discord.stop = () => { server.closeAllConnections(); server.close(); };
  return discord;
}

module.exports = { APP, GUILD, CHANNEL, USER, BOT_TOKEN, TOKEN, PUBLIC_KEY, hexOf, interaction, signed, startDiscord };

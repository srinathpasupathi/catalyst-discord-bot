'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
const { startFake } = require('./fake-catalyst');
const schema = require('./schema');
const { APP, GUILD, BOT_TOKEN, TOKEN, PUBLIC_KEY, interaction, signed } = require('./discord');
const { MIN_MINUTES, MAX_MINUTES, MAX_NOTE } = require('../functions/discord_command/command');
const { command, register } = require('../scripts/register-command');
const handler = require('../functions/discord_command');

let fake, server, url, logged;

before(async () => {
  fake = await startFake(schema);
  server = http.createServer((req, res) => {
    Object.assign(req.headers, fake.catalystHeaders);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/`;
});
after(() => { fake.stop(); server.closeAllConnections(); server.close(); });
beforeEach((t) => {
  fake.reset();
  Object.assign(process.env, {
    DISCORD_APPLICATION_ID: APP, DISCORD_PUBLIC_KEY: PUBLIC_KEY, DISCORD_GUILD_IDS: `299999999999999999, ${GUILD}`, JOB_POOL: 'discord_jobs'
  });
  logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
});

async function post(body, headers = signed(body)) {
  const res = await fetch(url, { method: 'POST', headers, body });
  return { status: res.status, type: res.headers.get('content-type'), body: await res.json() };
}
const send = (extra) => post(JSON.stringify(interaction(extra)));
const rows = () => fake.tables.DiscordReminders;

test('answers a PING with a PONG, and does not open the database', async () => {
  const answer = await post('{"type":1}');
  assert.equal(answer.status, 200);
  assert.equal(answer.type, 'application/json');
  assert.deepEqual(answer.body, { type: 1 });
  assert.equal(fake.calls.length, 0);
});

test('refuses wrong signatures with 401, for a PING too', async () => {
  const body = JSON.stringify(interaction());
  const now = Math.floor(Date.now() / 1000);
  const good = signed(body);
  const other = generateKeyPairSync('ed25519').privateKey;
  for (const headers of [
    {}, { ...good, 'x-signature-ed25519': '' }, { ...good, 'x-signature-ed25519': 'zz'.repeat(64) },
    { ...good, 'x-signature-ed25519': '00'.repeat(64) }, { ...good, 'x-signature-ed25519': good['x-signature-ed25519'].slice(2) },
    { ...good, 'x-signature-timestamp': String(now - 5) }, { ...good, 'x-signature-timestamp': 'NaN' },
    signed(body, { key: other }), signed(body, { timestamp: now - 301 }), signed(body, { timestamp: now + 310 })
  ]) assert.equal((await post(body, headers)).status, 401);
  assert.equal((await post(body + ' ', good)).status, 401);
  assert.equal((await post('{"type":1}', signed('{"type":2}'))).status, 401);
  assert.equal(fake.calls.length, 0);
});

test('the signature covers the raw bytes, not the parsed JSON', async () => {
  const body = JSON.stringify(interaction({ about: 'caf\u00e9 \u{1F600}' }), null, 3);
  assert.equal((await post(body)).body.type, 5);
  assert.equal(rows()[0].note, 'caf\u00e9 \u{1F600}');
});

test('stores the reminder, submits a job, and answers with a deferred message', async () => {
  const before = Date.now();
  const sent = interaction({ minutes: 30, about: '  buy\n\nmilk ' });
  const answer = await post(JSON.stringify(sent));
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, { type: 5, data: { flags: 64 } });
  assert.equal(rows().length, 1);
  const [row] = rows();
  assert.equal(row.interaction_id, sent.id);
  assert.equal(row.status, 'queued');
  assert.equal(row.note, 'buy milk');
  assert.ok(Number(row.due_at) >= before + 30 * 60000 && Number(row.due_at) <= Date.now() + 30 * 60000);
  assert.equal(fake.jobs.length, 1);
  const [job] = fake.jobs;
  assert.deepEqual(job.params, { task: 'confirm', interaction_id: sent.id });
  assert.equal(job.target_name, 'discord_worker');
  assert.equal(job.jobpool_name, 'discord_jobs');
  assert.match(job.job_name, /^\w+$/);
  assert.deepEqual(job.job_config, { number_of_retries: 3, retry_interval: 120 });
  // The token lets anyone change the answer, so it must not travel with the job.
  assert.doesNotMatch(JSON.stringify(job), new RegExp(TOKEN));
});

test('20 copies of one interaction at the same moment are one reminder', async () => {
  const body = JSON.stringify(interaction());
  fake.jitterMs = 5;
  const answers = await Promise.all(Array.from({ length: 20 }, () => post(body)));
  assert.ok(answers.every((a) => a.body.type === 5));
  assert.equal(rows().length, 1);
  assert.equal(new Set(fake.jobs.map((job) => job.params.interaction_id)).size, 1);
});

test('a repeated interaction starts the job only if the work is still waiting', async () => {
  const body = JSON.stringify(interaction());
  fake.before = (call) => (call.path === '/job_scheduling/job' ? 'drop' : null);
  assert.equal((await post(body)).body.type, 4);
  fake.before = null;
  assert.equal((await post(body)).body.type, 5);
  assert.equal(fake.jobs.length, 1);
  rows()[0].status = 'active';
  await post(body);
  assert.equal(fake.jobs.length, 1);
  assert.equal(rows().length, 1);
});

test('only allowed servers, and no direct messages', async () => {
  for (const extra of [{ guild_id: '211111111111111111' }, { guild_id: undefined, member: undefined, user: { id: '400000000000000004' } }]) {
    const answer = await send(extra);
    assert.equal(answer.body.type, 4);
    assert.match(answer.body.data.content, /not available here/);
  }
  assert.equal(fake.calls.length, 0);
});

test('refuses other apps, other types, and broken interactions', async () => {
  for (const extra of [{ application_id: '111111111111111111' }, { type: 3 }, { type: 4 }, { id: "1' OR '1'='1" }, { channel_id: 'x' },
    { token: '' }, { token: undefined }, { member: {} }]) assert.equal((await send(extra)).status, 400, JSON.stringify(extra));
  for (const body of ['', 'null', '[', '7']) assert.equal((await post(body)).status, 400);
  assert.equal(fake.calls.length, 0);
});

test('checks the options again, and answers without mentions', async () => {
  for (const extra of [{ minutes: 4 }, { minutes: MAX_MINUTES + 1 }, { minutes: '30' }, { minutes: 5.5 }, { about: ' ' }, { about: 'x'.repeat(201) },
    { data: { name: 'remind' } }, { data: { name: 'other' } }, { data: undefined }]) {
    const answer = await send(extra);
    assert.equal(answer.body.type, 4);
    assert.deepEqual(answer.body.data.allowed_mentions, { parse: [] });
    assert.equal(answer.body.data.flags, 64);
  }
  assert.equal(rows().length, 0);
  assert.equal((await send({ about: '\u{1F600}'.repeat(200) })).body.type, 5);
});

test('answers in time, and does not claim success, when Catalyst is slow', async () => {
  fake.before = () => new Promise((resolve) => { setTimeout(resolve, 2500); });
  const started = Date.now();
  const answer = await send();
  assert.ok(Date.now() - started < 2200);
  assert.equal(answer.body.type, 4);
  assert.match(answer.body.data.content, /could not confirm/);
});

test('tells the user when the database is out, and logs no secrets', async () => {
  for (const fault of ['drop', [429, 'Too many', 'TOO_MANY_REQUESTS'], [404, 'No such table', 'INVALID_ID']]) {
    fake.before = () => fault;
    const answer = await send({ about: 'private note' });
    assert.equal(answer.status, 200);
    assert.match(answer.body.data.content, /could not confirm/);
  }
  assert.ok(logged.length > 0);
  assert.doesNotMatch(logged.join('\n'), new RegExp(`fake-admin-token|x-zc-|${TOKEN}|private note`));
});

test('fails clearly for other methods, large bodies and missing settings', async () => {
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await post('x'.repeat(64 * 1024 + 1))).status, 413);
  for (const name of ['DISCORD_APPLICATION_ID', 'DISCORD_PUBLIC_KEY', 'DISCORD_GUILD_IDS']) {
    const old = process.env[name];
    process.env[name] = 'replace-me';
    assert.equal((await send()).status, 500, name);
    process.env[name] = old;
  }
  assert.equal(rows().length, 0);
});

test('the registered command has the same limits as the code', async () => {
  const [minutes, about] = command.options;
  assert.deepEqual([command.name, minutes.name, about.name], ['remind', 'minutes', 'about']);
  assert.deepEqual([minutes.min_value, minutes.max_value, about.max_length], [MIN_MINUTES, MAX_MINUTES, MAX_NOTE]);
  let call;
  const ids = { applicationId: APP, guildId: GUILD, botToken: BOT_TOKEN };
  await register({ ...ids, fetch: async (to, options) => { call = { to, ...options }; return { ok: true }; } });
  assert.equal(call.to, `https://discord.com/api/v10/applications/${APP}/guilds/${GUILD}/commands`);
  assert.equal(call.method, 'POST');
  await assert.rejects(register({ ...ids, fetch: async () => ({ ok: false, status: 403, text: async () => 'no' }) }), (err) => /403/.test(err.message) && !err.message.includes(BOT_TOKEN));
});

test('the tables in the README match the ones used in the tests', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  for (const [table, columns] of Object.entries(schema)) {
    const section = readme.split(`**${table}**`)[1].split('\n\n')[1];
    const found = section.split('\n').slice(2).map((line) => line.split('|').slice(1, 4).map((c) => c.trim().replace(/[`*]/g, '')));
    assert.deepEqual(found, Object.entries(columns).map(([name, c]) => [name, c.type === 'Var Char' ? `Var Char (${c.max})` : c.type, c.unique ? 'Yes' : '']), table);
  }
});

'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startFake } = require('./fake-catalyst');
const schema = require('./schema');
const { APP, GUILD, CHANNEL, USER, BOT_TOKEN, TOKEN, startDiscord } = require('./discord');
const { makeDiscord } = require('../functions/discord_worker/discord');
const { confirm, sendDue, inTime, LEASE_MS, RUN_LIMIT_MS, STOP_AFTER_MS, TOKEN_LIFE_MS, MAX_OPEN, MAX_ATTEMPTS, KEEP_MS } =
  require('../functions/discord_worker/worker');
const openStore = require('../functions/discord_worker/store');
const job = require('../functions/discord_worker');

const ID = '500000000000000005';
const MINUTE = 60 * 1000;
const NOW = 1800000000000;
let fake, api, store, clock, logged, waits;

before(async () => {
  fake = await startFake(schema);
  api = await startDiscord();
  store = await openStore({ catalystHeaders: fake.catalystHeaders });
});
after(() => { fake.stop(); api.stop(); });
beforeEach(() => {
  fake.reset();
  clock = NOW;
  logged = [];
  waits = [];
  api.calls.length = 0;
  api.reply = null;
});

function addReminder(extra = {}) {
  const row = {
    ROWID: String(1000 + fake.tables.DiscordReminders.length), interaction_id: ID, guild_id: GUILD, channel_id: CHANNEL, user_id: USER,
    note: 'stand-up', interaction_token: TOKEN, due_at: String(NOW + 30 * MINUTE), status: 'queued', attempts: '0',
    received_at: String(NOW), finished_at: '0', ...extra
  };
  fake.tables.DiscordReminders.push(row);
  return row;
}
const deps = (extra = {}) => ({
  store, now: () => clock, log: (...args) => logged.push(args.join(' ')),
  discord: makeDiscord({ applicationId: APP, botToken: BOT_TOKEN, fetch: api.fetch, timeoutMs: 300, wait: async (ms) => { waits.push(ms); } }),
  ...extra
});
const posts = () => api.calls.filter((c) => c.method === 'POST');
const edits = () => api.calls.filter((c) => c.method === 'PATCH');
const many = (n, start) => Promise.all(Array.from({ length: n }, (_, i) => start(i)));

test('confirms by editing the first answer, with mentions switched off and without the bot token', async () => {
  const row = addReminder({ note: '@everyone <@&1> <@2> lunch' });
  assert.equal(await confirm(ID, deps()), 'done');
  assert.equal(edits().length, 1);
  const [call] = edits();
  assert.equal(call.path, `/api/v10/webhooks/${APP}/${TOKEN}/messages/@original`);
  assert.deepEqual(call.body.allowed_mentions, { parse: [] });
  assert.match(call.body.content, /^I will remind you here <t:1800001800:R>, at <t:1800001800:f>: @everyone/);
  assert.equal(call.headers.authorization, undefined);
  assert.match(call.headers['user-agent'], /^DiscordBot \(https:\/\/\S+, [\d.]+\)$/);
  assert.equal(row.status, 'active');
  assert.equal(row.interaction_token, 'removed');
  assert.equal(await confirm(ID, deps()), 'done');
  assert.equal(edits().length, 1);
});

test('the answer is edited again if it was not there yet, or Discord asks to wait', async () => {
  addReminder();
  const replies = [[404], [404], [429, { 'retry-after': '1.5' }], [200]];
  api.reply = () => replies.shift();
  assert.equal(await confirm(ID, deps()), 'done');
  assert.deepEqual(waits, [1000, 3000, 1500]);
  assert.equal(edits().length, 4);
});

test('an answer that Discord does not take now is retried by the job', async () => {
  const row = addReminder();
  for (const reply of [[500], ['drop'], [429, { 'retry-after': '600' }]]) {
    api.reply = () => reply;
    assert.equal(await confirm(ID, deps()), 'again');
    assert.equal(row.interaction_token, TOKEN);
  }
  api.reply = null;
  assert.equal(await confirm(ID, deps()), 'done');
  assert.equal(row.status, 'active');
});

test('an expired token is not used, and the reminder stays', async () => {
  const row = addReminder();
  clock += TOKEN_LIFE_MS;
  assert.equal(await confirm(ID, deps()), 'done');
  assert.equal(api.calls.length, 0);
  assert.equal(row.status, 'active');
  assert.ok(3 * 2 * MINUTE + RUN_LIMIT_MS < TOKEN_LIFE_MS); // see job_config in functions/discord_command/store.js
});

test('at most 20 open reminders for one user, and all runs give the same answer', async () => {
  for (let i = 0; i < MAX_OPEN - 1; i += 1) addReminder({ interaction_id: String(700000000000000000n + BigInt(i)), status: 'active' });
  addReminder();
  await confirm(ID, deps());
  assert.match(edits()[0].body.content, /I will remind you/);
  const next = '500000000000000006';
  const row = addReminder({ interaction_id: next, ROWID: '5000' });
  fake.jitterMs = 3;
  await many(5, () => confirm(next, deps()));
  assert.ok(edits().slice(1).length >= 1);
  assert.ok(edits().slice(1).every((c) => /already have 20/.test(c.body.content)));
  assert.equal(row.status, 'refused');
  assert.equal(row.note, 'removed');
});

test('two runs with different counts still use the first decision', async () => {
  const row = addReminder();
  await store.claim({ key: `decide:${ID}`, runId: 'other', decision: 'refused', now: clock });
  await confirm(ID, deps());
  assert.equal(row.status, 'refused');
});

test('sends what is due, and mentions only the user who asked', async () => {
  const row = addReminder({ status: 'active', due_at: String(NOW), note: '@everyone <@&1> <@2> lunch' });
  addReminder({ interaction_id: '500000000000000006', status: 'active', due_at: String(NOW + 1) });
  addReminder({ interaction_id: '500000000000000007', status: 'queued', due_at: String(NOW - 1) });
  const totals = await sendDue(deps());
  assert.equal(totals.sent, 1);
  assert.equal(posts().length, 1);
  const [call] = posts();
  assert.equal(call.path, `/api/v10/channels/${CHANNEL}/messages`);
  assert.equal(call.headers.authorization, `Bot ${BOT_TOKEN}`);
  assert.deepEqual(call.body, {
    content: `<@${USER}> Reminder: @everyone <@&1> <@2> lunch`, allowed_mentions: { users: [USER] }, flags: 4, nonce: ID, enforce_nonce: true
  });
  assert.equal(row.status, 'sent');
  assert.equal(row.note, 'removed');
  assert.equal((await sendDue(deps())).sent, 0);
});

test('20 runs at the same moment send each reminder once', async () => {
  for (let round = 0; round < 3; round += 1) {
    fake.reset();
    api.calls.length = 0;
    addReminder({ status: 'active', due_at: String(NOW) });
    fake.jitterMs = 5;
    // Hold every run until all of them have seen the reminder as due.
    let readers = 0;
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    fake.after = async (call) => {
      if (!call.raw.includes('due_at <=') || readers >= 20) return;
      if (++readers === 20) open();
      await gate;
    };
    const totals = await many(20, () => sendDue(deps()));
    assert.equal(readers, 20);
    assert.equal(posts().length, 1);
    assert.equal(totals.reduce((sum, t) => sum + t.sent, 0) >= 1, true);
    assert.equal(fake.tables.DiscordReminders[0].status, 'sent');
  }
});

test('a late confirm that sets a sent reminder to active again does not send it twice', async () => {
  const row = addReminder({ status: 'active', due_at: String(NOW) });
  await sendDue(deps());
  row.status = 'active';
  clock += LEASE_MS + 1;
  await sendDue(deps());
  assert.equal(posts().length, 1);
  assert.equal(row.status, 'sent');
});

test('a run that died blocks a reminder only until its lease ends', async () => {
  addReminder({ status: 'active', due_at: String(NOW) });
  await store.claim({ key: `send:${ID}:1`, runId: 'dead', now: clock });
  clock += 5 * MINUTE;
  assert.equal((await sendDue(deps())).held, 1);
  clock += LEASE_MS;
  assert.equal((await sendDue(deps())).sent, 1);
  assert.ok(RUN_LIMIT_MS < LEASE_MS);
  assert.ok(STOP_AFTER_MS < RUN_LIMIT_MS);
});

test('a claim whose reply got lost still counts as won', async () => {
  addReminder({ status: 'active', due_at: String(NOW) });
  let drops = 1;
  fake.after = (call) => (call.path === '/table/DiscordClaims/row' && drops-- > 0 ? 'drop' : null);
  assert.equal((await sendDue(deps())).sent, 1);
});

test('tries again later when Discord is down or the bot token is wrong, and stops after 10 times', async () => {
  const row = addReminder({ status: 'active', due_at: String(NOW) });
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    api.reply = () => [i % 2 ? 401 : 503];
    assert.equal((await sendDue(deps())).again, 1);
    clock += 5 * MINUTE;
  }
  assert.equal(row.status, 'active');
  assert.equal((await sendDue(deps())).undelivered, 1);
  assert.equal(posts().length, MAX_ATTEMPTS);
  assert.equal(row.status, 'undelivered');
});

test('a channel that is gone ends the reminder, and does not stop the others', async () => {
  const gone = addReminder({ status: 'active', due_at: String(NOW - 1), channel_id: '311111111111111111' });
  addReminder({ interaction_id: 'broken', status: 'active', due_at: String(NOW - 1) });
  const fine = addReminder({ interaction_id: '500000000000000006', status: 'active', due_at: String(NOW) });
  api.reply = (call) => (call.path.includes('311111111111111111') ? [403] : null);
  const totals = await sendDue(deps());
  assert.deepEqual([totals.undelivered, totals.failed, totals.sent], [1, 1, 1]);
  assert.deepEqual([gone.status, fine.status], ['undelivered', 'sent']);
});

test('deletes everything old, also more than one DELETE removes', async () => {
  const old = String(NOW - KEEP_MS - 1);
  for (let i = 0; i < 700; i += 1) {
    addReminder({ interaction_id: `x${i}`, status: 'sent', received_at: old });
    fake.tables.DiscordClaims.push({ ROWID: `${i}`, claim_key: `c${i}`, claimed_at: old });
  }
  addReminder({ status: 'sent' });
  await sendDue(deps());
  assert.equal(fake.tables.DiscordReminders.length, 1);
  assert.equal(fake.tables.DiscordClaims.length, 0);
});

test('a run that hangs ends as failed in time', async () => {
  assert.equal(await inTime(new Promise(() => {}), (...args) => logged.push(args.join(' ')), 50), 'again');
  assert.match(logged.join(), /took too long/);
});

test('the fake does not treat a conditional UPDATE as a lock', async () => {
  addReminder();
  const update = () => fetch(`${process.env.X_ZOHO_CATALYST_CONSOLE_URL}/baas/v1/project/1/query`, {
    method: 'POST', body: JSON.stringify({ query: "UPDATE DiscordReminders SET status = 'active' WHERE status = 'queued'" })
  }).then((res) => res.json());
  assert.ok((await many(20, update)).filter((r) => r.data.length === 1).length > 1);
});

// The whole job function, with the real SDK packages against the fakes.
async function runJob(t, params) {
  t.mock.method(globalThis, 'fetch', api.fetch);
  Object.assign(process.env, { DISCORD_APPLICATION_ID: APP, DISCORD_BOT_TOKEN: BOT_TOKEN });
  const out = [];
  for (const name of ['log', 'error']) t.mock.method(console, name, (...args) => out.push(args.join(' ')));
  let result;
  await job({ getAllJobParams: () => params }, {
    catalystHeaders: fake.catalystHeaders,
    closeWithSuccess: () => { result = 'success'; },
    closeWithFailure: () => { result = 'failure'; }
  });
  return { result, out: out.join('\n') };
}

test('the job function runs both tasks with the real SDK packages', async (t) => {
  const row = addReminder({ received_at: String(Date.now()), due_at: String(Date.now() - 1) });
  assert.equal((await runJob(t, { task: 'confirm', interaction_id: ID })).result, 'success');
  assert.equal(row.status, 'active');
  assert.equal((await runJob(t, { task: 'send' })).result, 'success');
  assert.equal(row.status, 'sent');
  assert.deepEqual(api.calls.map((c) => c.method), ['PATCH', 'POST']);
});

test('the job fails without leaking anything', async (t) => {
  for (const params of [null, {}, { task: 'other' }, { task: 'confirm' }, { task: 'confirm', interaction_id: "x' OR '1'='1" },
    { task: 'confirm', interaction_id: '599999999999999999' }]) assert.equal((await runJob(t, params)).result, 'failure');
  addReminder({ received_at: String(Date.now()), note: 'private note' });
  api.reply = () => ['drop'];
  const first = await runJob(t, { task: 'confirm', interaction_id: ID });
  assert.equal(first.result, 'failure');
  fake.before = () => 'drop';
  const second = await runJob(t, { task: 'send' });
  assert.equal(second.result, 'failure');
  assert.doesNotMatch(first.out + second.out, new RegExp(`fake-admin-token|x-zc-|${TOKEN}|${BOT_TOKEN}|private note`));
});

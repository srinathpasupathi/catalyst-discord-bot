'use strict';

const { randomUUID } = require('node:crypto');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// An interaction token works for 15 minutes: https://docs.discord.com/developers/interactions/receiving-and-responding
// Stop a little earlier, because our clock may be off.
const TOKEN_LIFE_MS = 14 * MINUTE;
const MAX_OPEN = 20;
const MAX_ATTEMPTS = 10;
const MAX_PER_RUN = 300;
// Longer than one reminder can take. If a run is silent for longer, another one takes over.
const LEASE_MS = 6 * MINUTE;
// The SDK calls have no time limit of their own, and a job that hangs is retried late. So give up in time.
const RUN_LIMIT_MS = 4 * MINUTE;
// No new reminder is started after this.
const STOP_AFTER_MS = 3 * MINUTE;
// A reminder is at most 30 days ahead, so everything this old is over.
const KEEP_MS = 60 * DAY;

const seconds = (ms) => Math.floor(ms / 1000);

// The slow work. Put your own here. It can run again if the job dies, so make it safe to repeat.
// Returns the text for the user. Discord shows <t:...> in the time zone of the reader.
async function decide(reminder, { store, now }) {
  const open = await store.countOpen(reminder.guildId, reminder.userId, MAX_OPEN);
  // The first decision is stored and every run uses it, so two runs cannot tell the user two things.
  const { decision } = await store.claim({
    key: `decide:${reminder.id}`, runId: randomUUID(), decision: open >= MAX_OPEN ? 'refused' : 'active', now: now()
  });
  if (decision === 'refused') {
    await store.updateReminder({ rowId: reminder.rowId, status: 'refused', note: 'removed', finished_at: now() });
    return `You already have ${MAX_OPEN} open reminders. Wait until one is over.`;
  }
  if (reminder.status === 'queued') await store.updateReminder({ rowId: reminder.rowId, status: 'active' });
  const due = seconds(reminder.dueAt);
  return reminder.finished ? 'Your reminder is over.' : `I will remind you here <t:${due}:R>, at <t:${due}:f>: ${reminder.note}`;
}

// Does the work for one interaction and edits the first answer. Returns 'done', or 'again' if the job should be retried.
async function confirm(id, deps) {
  const { store, discord, now, log } = deps;
  const reminder = await store.getReminder(id);
  if (!reminder) throw new Error('No such reminder');
  if (reminder.token === 'removed') return 'done';

  const text = await decide(reminder, deps);
  const expired = now() - reminder.receivedAt >= TOKEN_LIFE_MS;
  const outcome = expired ? 'refused' : await discord.editAnswer(reminder.token, text);
  if (outcome === 'unsure') {
    log('Could not edit the answer', id);
    return 'again';
  }
  if (outcome === 'refused') log('The answer cannot be edited any more', id);
  await store.updateReminder({ rowId: reminder.rowId, interaction_token: 'removed' });
  return 'done';
}

// Takes the next free attempt of a reminder, or returns null if another run has it.
async function takeAttempt(reminder, { store, now }) {
  const runId = randomUUID();
  for (let n = reminder.attempts + 1; ; n += 1) {
    const claim = await store.claim({ key: `send:${reminder.id}:${n}`, runId, now: now() });
    if (claim.runId === runId) return n;
    if (claim.claimedAt + LEASE_MS > now()) return null;
    // That run died before it could finish. Try the next number.
  }
}

async function remind(listed, deps) {
  const { store, discord, now, log } = deps;
  const n = await takeAttempt(listed, deps);
  if (!n) return 'held';
  const close = async (status) => {
    await store.updateReminder({
      rowId: listed.rowId, status, attempts: n, note: 'removed', interaction_token: 'removed', finished_at: now()
    });
    return status;
  };
  // Another run may have sent it between the list and the claim. This row is the proof, not the status column.
  const over = await store.getClaim(`over:${listed.id}`);
  if (over) return close(over.decision);

  const outcome = n > MAX_ATTEMPTS ? 'refused' : await discord.postReminder(listed);
  if (outcome === 'unsure') {
    log('Could not send a reminder', listed.id, 'attempt', n);
    await store.updateReminder({ rowId: listed.rowId, attempts: n });
    return 'again';
  }
  const status = outcome === 'sent' ? 'sent' : 'undelivered';
  if (status === 'undelivered') log('Discord did not take a reminder', listed.id);
  await store.claim({ key: `over:${listed.id}`, runId: randomUUID(), decision: status, now: now() });
  return close(status);
}

// Sends everything that is due. A cron submits this every few minutes.
async function sendDue(deps) {
  const { store, now, log } = deps;
  const startedAt = now();
  const hasTime = () => now() - startedAt < STOP_AFTER_MS;
  const totals = { sent: 0, undelivered: 0, again: 0, held: 0, failed: 0 };
  for (const reminder of await store.listDue(startedAt, MAX_PER_RUN)) {
    if (!hasTime()) break;
    try {
      totals[await remind(reminder, deps)] += 1;
    } catch (err) {
      // One bad reminder must not stop the others. The next run tries it again.
      totals.failed += 1;
      log('A reminder failed', reminder.id, err && err.code, err && err.message);
    }
  }
  await store.deleteBefore(startedAt - KEEP_MS, hasTime);
  return totals;
}

// Ends a run that hangs, so that the job can fail in time.
function inTime(promise, log, limitMs = RUN_LIMIT_MS) {
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => { log('The run took too long'); resolve('again'); }, limitMs);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

module.exports = { confirm, sendDue, inTime, LEASE_MS, RUN_LIMIT_MS, STOP_AFTER_MS, TOKEN_LIFE_MS, MAX_OPEN, MAX_ATTEMPTS, KEEP_MS };

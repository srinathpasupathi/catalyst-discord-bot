'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { verify } = require('./verify');

// Discord waits 3 seconds, network and cold start included. This is the part that our own calls may use.
const BUDGET_MS = 1500;
const MIN_MINUTES = 5;
const MAX_MINUTES = 30 * 24 * 60;
const MAX_NOTE = 200;

// Numbers from https://docs.discord.com/developers/interactions/receiving-and-responding
const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG = 1;
const MESSAGE = 4;
const DEFERRED_MESSAGE = 5;
const EPHEMERAL = 64; // only the user who ran the command sees the answer

const isId = (value) => typeof value === 'string' && /^\d{15,20}$/.test(value);
const answer = (status, body) => ({ status, body });
const say = (content) => answer(200, { type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

function readSettings(env) {
  if (!isId(env.DISCORD_APPLICATION_ID)) throw new Error('DISCORD_APPLICATION_ID is not set to an ID');
  const guilds = (env.DISCORD_GUILD_IDS || '').split(',').map((id) => id.trim());
  if (!guilds.every(isId)) throw new Error('DISCORD_GUILD_IDS is not set to server IDs');
  return { applicationId: env.DISCORD_APPLICATION_ID, guilds };
}

// Discord checks the options against the registered command. This checks them again, because the two can differ.
function readOptions(data) {
  const options = Object.fromEntries((Array.isArray(data.options) ? data.options : []).map((o) => [o?.name, o?.value]));
  const { minutes, about } = options;
  if (!Number.isInteger(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
    return { problem: `Please choose between ${MIN_MINUTES} and ${MAX_MINUTES} minutes.` };
  }
  // One line only, so that a note cannot look like several messages.
  const note = typeof about === 'string' ? about.replace(/\s+/g, ' ').trim() : '';
  if (!note || [...note].length > MAX_NOTE) return { problem: `Please write 1 to ${MAX_NOTE} characters.` };
  return { minutes, note };
}

// store is a function, so the database is only opened after the sender has proved who it is.
async function handle({ method, headers, body, env, store, nowMs, log, budgetMs = BUDGET_MS }) {
  if (method !== 'POST') return answer(405, { error: 'method_not_allowed' });
  // Discord sends wrong signatures on purpose, to see that they are refused with 401.
  if (!verify({ headers, body, publicKeyHex: env.DISCORD_PUBLIC_KEY, nowMs })) return answer(401, { error: 'invalid_signature' });

  let interaction;
  try { interaction = JSON.parse(body.toString('utf8')); } catch { /* The next line answers. */ }
  if (!interaction || typeof interaction !== 'object') return answer(400, { error: 'bad_request' });
  if (interaction.type === PING) return answer(200, { type: PONG });
  if (interaction.type !== APPLICATION_COMMAND) return answer(400, { error: 'unknown_interaction_type' });

  const { applicationId, guilds } = readSettings(env);
  const { id, application_id: appId, guild_id: guildId, channel_id: channelId, token, member, data } = interaction;
  if (appId !== applicationId) return answer(400, { error: 'wrong_application' });
  // guild_id is missing in a direct message.
  if (!guilds.includes(guildId)) return say('This command is not available here.');
  const userId = member?.user?.id;
  if (!isId(id) || !isId(channelId) || !isId(userId) || typeof token !== 'string' || !token || token.length > 2000) {
    return answer(400, { error: 'bad_request' });
  }
  if (data?.name !== 'remind') return say('I do not know this command.');
  const { problem, minutes, note } = readOptions(data);
  if (problem) return say(problem);

  async function start() {
    const db = await store();
    try {
      // interaction_id is unique, so one interaction is one reminder, however often the request arrives.
      await db.insertReminder({
        interaction_id: id, guild_id: guildId, channel_id: channelId, user_id: userId, note, interaction_token: token,
        due_at: nowMs + minutes * 60 * 1000, status: 'queued', attempts: 0, received_at: nowMs, finished_at: 0
      });
    } catch (err) {
      // A repeated request, or an outage? Look at the row to find out.
      const status = await db.reminderStatus(id);
      if (!status) throw err;
      if (status !== 'queued') return;
      // The first request may have stopped before it could submit the job, so submit it again. Two jobs do no harm.
    }
    await db.submitJob(id);
  }

  const outcome = await Promise.race([
    start().then(() => 'started', (err) => {
      // SDK errors can be plain objects and can carry request headers. Log these two fields only.
      log('Could not start the work', err && err.code, err && err.message);
      return 'unsure';
    }),
    // The SDK calls have no time limit of their own.
    sleep(budgetMs, 'unsure', { ref: false })
  ]);
  // The user sees a loading state until the job edits this answer.
  if (outcome === 'started') return answer(200, { type: DEFERRED_MESSAGE, data: { flags: EPHEMERAL } });
  // The job may still start, because a lost answer is not a refusal. Then it replaces this text.
  return say('I could not confirm your reminder yet. If this text does not change in a few minutes, please try again.');
}

module.exports = { handle, readOptions, MIN_MINUTES, MAX_MINUTES, MAX_NOTE };

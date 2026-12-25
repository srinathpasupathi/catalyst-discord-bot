'use strict';

const { setTimeout: sleep } = require('node:timers/promises');

const API = 'https://discord.com/api/v10';
// https://docs.discord.com/developers/reference asks for a User-Agent in this form.
const USER_AGENT = 'DiscordBot (https://github.com/srinathpasupathi/catalyst-discord-bot, 1.0.0)';
const TIMEOUT_MS = 10 * 1000;
const MAX_WAIT_MS = 10 * 1000;
const SUPPRESS_EMBEDS = 4;

// Both calls answer 'sent', 'refused' (trying again will not help) or 'unsure' (it may or may not have arrived).
// Addresses and errors are never logged or thrown: the address of an answer contains its token.
function makeDiscord({ applicationId, botToken, fetch = globalThis.fetch, wait = sleep, timeoutMs = TIMEOUT_MS }) {
  if (!/^\d{15,20}$/.test(applicationId || '')) throw new Error('DISCORD_APPLICATION_ID is not set to an ID');
  if (!botToken || botToken === 'replace-me') throw new Error('DISCORD_BOT_TOKEN is not set');

  async function call(method, path, body, headers = {}) {
    try {
      const res = await fetch(API + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT, ...headers },
        body: JSON.stringify(body)
      });
      const text = await res.text();
      return { status: res.status, retryAfterMs: Number(res.headers.get('retry-after') || NaN) * 1000, text };
    } catch {
      return { status: 0 };
    }
  }

  // Discord says how long to wait: https://docs.discord.com/developers/topics/rate-limits
  async function callPatiently(...args) {
    const first = await call(...args);
    if (first.status !== 429 || !(first.retryAfterMs <= MAX_WAIT_MS)) return first;
    await wait(first.retryAfterMs);
    return call(...args);
  }
  function verdict(status) {
    if (status >= 200 && status < 300) return 'sent';
    return status === 0 || status === 429 || status >= 500 ? 'unsure' : 'refused';
  }

  return {
    // Replaces the first answer. No bot token here: the interaction token in the address is enough.
    async editAnswer(token, content) {
      const path = `/webhooks/${applicationId}/${encodeURIComponent(token)}/messages/@original`;
      const send = () => callPatiently('PATCH', path, { content, allowed_mentions: { parse: [] } });
      let { status } = await send();
      // The job can be faster than the answer that it wants to edit.
      for (const ms of [1000, 3000, 5000]) {
        if (status !== 404) break;
        await wait(ms);
        ({ status } = await send());
      }
      return verdict(status);
    },

    // Only the user who asked is mentioned, whatever the note says.
    // Discord does not create a second message for the same nonce within a few minutes:
    // https://docs.discord.com/developers/resources/message
    async postReminder({ id, channelId, userId, note }) {
      const { status } = await callPatiently('POST', `/channels/${channelId}/messages`, {
        content: `<@${userId}> Reminder: ${note}`,
        allowed_mentions: { users: [userId] },
        flags: SUPPRESS_EMBEDS,
        nonce: id,
        enforce_nonce: true
      }, { authorization: `Bot ${botToken}` });
      // A wrong bot token can be corrected, so the reminder is kept and tried again.
      return status === 401 ? 'unsure' : verdict(status);
    }
  };
}

module.exports = { makeDiscord };

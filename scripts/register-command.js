'use strict';

// Creates or replaces /remind in one server:
//   DISCORD_APPLICATION_ID=... DISCORD_GUILD_ID=... DISCORD_BOT_TOKEN=... npm run register
// https://docs.discord.com/developers/interactions/application-commands
const { MIN_MINUTES, MAX_MINUTES, MAX_NOTE } = require('../functions/discord_command/command');

const command = {
  name: 'remind',
  type: 1, // a slash command
  description: 'Reminds you in this channel later',
  options: [
    { type: 4, name: 'minutes', description: 'In how many minutes', required: true, min_value: MIN_MINUTES, max_value: MAX_MINUTES },
    { type: 3, name: 'about', description: 'What to remind you about', required: true, min_length: 1, max_length: MAX_NOTE }
  ]
};

async function register({ applicationId, guildId, botToken, fetch = globalThis.fetch }) {
  for (const id of [applicationId, guildId]) if (!/^\d{15,20}$/.test(id || '')) throw new Error('Set DISCORD_APPLICATION_ID and DISCORD_GUILD_ID');
  if (!botToken) throw new Error('Set DISCORD_BOT_TOKEN');
  const res = await fetch(`https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`, {
    method: 'POST',
    headers: {
      authorization: `Bot ${botToken}`, 'content-type': 'application/json',
      'user-agent': 'DiscordBot (https://github.com/srinathpasupathi/catalyst-discord-bot, 1.0.0)'
    },
    body: JSON.stringify(command)
  });
  if (!res.ok) throw new Error(`Discord answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
}

module.exports = { command, register };

if (require.main === module) {
  const { DISCORD_APPLICATION_ID: applicationId, DISCORD_GUILD_ID: guildId, DISCORD_BOT_TOKEN: botToken } = process.env;
  register({ applicationId, guildId, botToken }).then(
    () => console.log('/remind is ready in this server.'),
    (err) => { console.error(err.message); process.exitCode = 1; }
  );
}

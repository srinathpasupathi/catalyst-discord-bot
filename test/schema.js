'use strict';

// The two tables from the README. A test compares this with the README.
const char = (max, unique = false) => ({ type: 'Var Char', max, unique, mandatory: true });
const text = { type: 'Text', max: 10000, mandatory: true };
const int = { type: 'BigInt', mandatory: true };
module.exports = {
  DiscordReminders: {
    interaction_id: char(20, true), guild_id: char(20), channel_id: char(20), user_id: char(20), note: text, interaction_token: text,
    due_at: int, status: char(12), attempts: int, received_at: int, finished_at: int
  },
  DiscordClaims: { claim_key: char(60, true), run_id: char(36), decision: char(12), claimed_at: int }
};

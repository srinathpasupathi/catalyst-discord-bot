'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const REMINDERS = 'DiscordReminders';
const CLAIMS = 'DiscordClaims';
const COLUMNS = 'ROWID, interaction_id, guild_id, channel_id, user_id, note, interaction_token, due_at, status, attempts, received_at, finished_at';

// Everything that goes into a query passes one of these.
const checked = (pattern, what) => (value) => {
  if (!pattern.test(String(value))) throw new Error(`Unexpected ${what}`);
  return String(value);
};
const discordId = checked(/^\d{15,20}$/, 'Discord ID');
const claimKey = checked(/^[a-z]+:\d{15,20}(:\d{1,4})?$/, 'claim key');
const int = checked(/^\d{1,16}$/, 'number');

const toReminder = (r) => ({
  rowId: r.ROWID, id: r.interaction_id, guildId: r.guild_id, channelId: r.channel_id, userId: r.user_id, note: r.note,
  token: r.interaction_token, dueAt: Number(r.due_at), status: r.status, attempts: Number(r.attempts), receivedAt: Number(r.received_at),
  finished: Number(r.finished_at) > 0
});

module.exports = async function openStore(context) {
  // Admin scope, because a job has no signed-in user.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(context, { scope: 'admin' });
  const db = new Datastore(app);
  const query = async (table, zcql) => ((await db.executeZCQLQuery(zcql)) || []).map((row) => row[table]);

  async function getClaim(key) {
    const [row] = await query(CLAIMS, `SELECT run_id, decision, claimed_at FROM ${CLAIMS} WHERE claim_key = '${claimKey(key)}'`);
    return row ? { runId: row.run_id, decision: row.decision, claimedAt: Number(row.claimed_at) } : null;
  }

  return {
    getClaim,

    async getReminder(id) {
      const [row] = await query(REMINDERS, `SELECT ${COLUMNS} FROM ${REMINDERS} WHERE interaction_id = '${discordId(id)}'`);
      return row ? toReminder(row) : null;
    },

    countOpen: async (guildId, userId, limit) => (await query(REMINDERS, `SELECT ROWID FROM ${REMINDERS} ` +
      `WHERE user_id = '${discordId(userId)}' AND guild_id = '${discordId(guildId)}' AND status = 'active' LIMIT ${int(limit)}`)).length,

    listDue: async (now, limit) => (await query(REMINDERS, `SELECT ${COLUMNS} FROM ${REMINDERS} ` +
      `WHERE status = 'active' AND due_at <= ${int(now)} ORDER BY due_at ASC LIMIT ${int(limit)}`)).map(toReminder),

    // claim_key is unique, so the first insert counts. Returns the row that is stored, which can be from another run.
    // A conditional UPDATE is not a lock; use an insert into a unique column.
    async claim({ key, runId, decision = 'none', now }) {
      try {
        await db.table(CLAIMS).insertRow({ claim_key: claimKey(key), run_id: runId, decision, claimed_at: now });
        return { runId, decision, claimedAt: now };
      } catch (err) {
        // Taken, stored although the reply got lost, or a real failure? Look at the row to find out.
        const row = await getClaim(key);
        if (!row) throw err;
        return row;
      }
    },

    updateReminder: ({ rowId, ...columns }) => db.table(REMINDERS).updateRow({ ROWID: rowId, ...columns }),

    // One DELETE does not have to remove everything that matches. Repeat it until nothing is left.
    async deleteBefore(time, hasTime) {
      for (const [table, column] of [[REMINDERS, 'received_at'], [CLAIMS, 'claimed_at']]) {
        while (hasTime()) {
          const [row] = await query(table, `DELETE FROM ${table} WHERE ${column} < ${int(time)}`);
          if (!row || !Number(row.DELETED_ROWS_COUNT)) break;
        }
      }
    }
  };
};

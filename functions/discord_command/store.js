'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { JobScheduling } = require('@zcatalyst/job-scheduling');

const TABLE = 'DiscordReminders';

module.exports = async function openStore(req, { jobPool }) {
  if (!/^\w{1,100}$/.test(jobPool || '')) throw new Error('JOB_POOL is not set');
  // Admin scope, because Discord is not a signed-in Catalyst user. The signature was checked before this.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(req, { scope: 'admin' });
  const db = new Datastore(app);
  const jobs = new JobScheduling(app);

  return {
    insertReminder: (row) => db.table(TABLE).insertRow(row),

    async reminderStatus(id) {
      if (!/^\d{15,20}$/.test(id)) throw new Error('Unexpected interaction ID');
      const [row] = await db.executeZCQLQuery(`SELECT status FROM ${TABLE} WHERE interaction_id = '${id}'`);
      return row && row[TABLE].status;
    },

    // Only the ID goes into the job. The interaction token lets anyone change the answer, so it stays in the table.
    submitJob: (id) => jobs.JOB.submitJob({
      // A job name has at most 20 characters. The whole ID is in params.
      job_name: `remind_${id.slice(-12)}`,
      jobpool_name: jobPool,
      target_type: 'Function',
      target_name: 'discord_worker',
      params: { task: 'confirm', interaction_id: id },
      // The interval is in seconds. All retries stay inside the 15 minutes of the interaction token.
      job_config: { number_of_retries: 3, retry_interval: 2 * 60 }
    })
  };
};

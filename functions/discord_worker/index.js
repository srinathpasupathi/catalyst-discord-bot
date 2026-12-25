'use strict';

const { makeDiscord } = require('./discord');
const { confirm, sendDue, inTime } = require('./worker');
const openStore = require('./store');

async function run(params, context) {
  const deps = {
    discord: makeDiscord({ applicationId: process.env.DISCORD_APPLICATION_ID, botToken: process.env.DISCORD_BOT_TOKEN }),
    store: await openStore(context),
    now: Date.now,
    log: console.error
  };
  if (params.task === 'confirm') return confirm(params.interaction_id, deps);
  if (params.task === 'send') return sendDue(deps);
  throw new Error('The job needs the parameter task with the value confirm or send');
}

module.exports = async (jobRequest, context) => {
  try {
    const outcome = await inTime(run(jobRequest.getAllJobParams() || {}, context), console.error);
    console.log('Job finished', JSON.stringify(outcome));
    // A failed job is run again (see job_config in discord_command).
    if (outcome === 'again' || outcome.failed) context.closeWithFailure(); else context.closeWithSuccess();
  } catch (err) {
    // SDK errors can be plain objects and can carry request headers. Log these two fields only.
    console.error('Job failed', err && err.code, err && err.message);
    context.closeWithFailure();
  }
};

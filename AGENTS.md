# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Discord slash command bot on Catalyst by Zoho, over HTTP interactions. Two Node functions, two Data Store tables, one job pool, one cron.

## Layout

- `functions/discord_command`: Advanced I/O function. `verify.js` checks the signature, `command.js` has the rules, `store.js` has all SDK calls.
- `functions/discord_worker`: job function with two tasks. `worker.js` has the rules (`confirm`, `sendDue`), `discord.js` all calls to Discord, `store.js` all SDK calls. The slow work is `decide` in `worker.js`.
- `scripts/register-command.js`: creates `/remind` in one server.
- `test/fake-catalyst.js`, `test/discord.js`: local stand-ins. They know only what this repo uses.
- `test/schema.js`: the tables. A test compares them with the README, so change both.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:discord_command,functions:discord_worker`. Ask the user first.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, an unpinned install gives you 0.0.x without an error. Keep the exact versions and the lockfiles.
- Always give the scope to `zcAuth.init`: `req` in Advanced I/O, `context` in a job. Always pass the app to the service class, so calls run with the scope you chose.
- Jobs are submitted with `new JobScheduling(app).JOB.submitJob()`. Params are strings. `job_name` has at most 20 characters, or the submit fails with `INVALID_INPUT`. `retry_interval` is in seconds, from 60 to 86400.
- A conditional UPDATE is not a lock; use an insert into a unique column.
- The SDK can send a write again after a connection error, so `DUPLICATE_VALUE` can be about your own row. Read the row and compare `run_id`.
- A SELECT returns at most 300 rows by default. Repeat a ZCQL DELETE until it reports 0 rows.
- Whole numbers come back as text, and rows as `{ TableName: {...} }`.
- SDK calls have no timeout. By default, a job may run for 15 minutes, and one that hangs is retried late, so `inTime` ends it earlier.

## Discord rules this code relies on

- [Endpoint, PING and signature](https://docs.discord.com/developers/interactions/overview), [answers and tokens](https://docs.discord.com/developers/interactions/receiving-and-responding), [allowed mentions and nonce](https://docs.discord.com/developers/resources/message), [rate limits](https://docs.discord.com/developers/topics/rate-limits). Check the docs before you change a call.

## Do not change

- Do not check the signature on a parsed body, and do not answer a PING before the check.
- Do not wait for the work in `discord_command`, and do not raise its time budget much.
- Send `allowed_mentions` with every message and every edit. `parse` and `users` may not name the same type.
- Do not log addresses, `fetch` errors, tokens, notes, or whole SDK errors.
- Do not put the interaction token or the note into the job params.
- Keep `interaction_id` and `claim_key` unique.
- Do not send a reminder without a claim and the check of its `over:` row. The status column alone is not proof.
- `STOP_AFTER_MS`, `RUN_LIMIT_MS` and `LEASE_MS` belong together: a run ends before its lease does.
- Do not put a value into ZCQL without one of the checks in `store.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

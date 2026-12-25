# Discord slash command bot on Catalyst by Zoho

A Discord bot with a `/remind` command that runs on functions of [Catalyst by Zoho](https://catalyst.zoho.com/). It gets its commands over HTTP, so there is no gateway connection and no process that has to run all the time.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**Not tested with Discord.** No real Discord app, server or token was used. The Discord side follows the public docs, which are linked where they matter, and was run against a small stand-in. See [Status](#status).

`/remind minutes:30 about:stand-up` answers "I will remind you here in 30 minutes" to you alone, and mentions you in the channel when the time has come.

Discord waits [3 seconds](https://docs.discord.com/developers/interactions/receiving-and-responding) for the first answer. So this bot:

- checks the Ed25519 signature on the raw request with Node's own crypto, and answers the PING from Discord;
- stores the command, starts a job and answers "deferred", which shows a loading state;
- does the slow work in the job, which then edits the first answer.

Replace the reminder with your own slow work and keep the rest.

## Status

- **Tested locally** with 32 automated tests on Node.js 24. They use the real `@zcatalyst` packages against small stand-ins for Catalyst and Discord on localhost.
- **Run live on Catalyst** on 25 December 2026, in the Development environment, with signed test requests from `npm run send` and a stand-in for the Discord API. The numbers are in [RESULTS.md](RESULTS.md):
  - The deferred answer to a command took 146 ms at most over 30 requests, and 643 to 776 ms as the first request after a deploy. Discord waits 3 seconds.
  - A body with one space changed, a missing signature and an old timestamp got 401.
  - The job edited the answer, and a cron with `task` = `send` posted the reminders.
  - 20 overlapping `send` runs posted each of 20 reminders once.
- **Not tested:** anything with the real Discord. That includes the command itself, the check of the endpoint URL, editing an answer, and the time between Discord's servers and your function. The `Authorization` header with the bot token was not tested live either. Also not tested live: a run that dies while it sends, and the deletion after 60 days.

## How it fits together

```text
Discord --> Advanced I/O function discord_command --> Data Store: DiscordReminders
  ^           signature, PING, store, start job,           |
  |           answer "deferred"                            |
  |                      |                                 |
  |                      v  task=confirm                   |
  +---------- Job function discord_worker -----------------+
  edits the answer,      ^  task=send                      |
  posts reminders        |                                 +--> DiscordClaims
              Cron, every 5 minutes
```

## Set it up

The quickest way is to open the folder in a coding agent and paste the prompt from [PROMPT.md](PROMPT.md). To do it yourself, you need Node.js 22 or later, a Catalyst project, the CLI (`npm install -g zcatalyst-cli`, then `catalyst login`), and a Discord server that you manage.

### 1. Create the tables

In the console, open **Data Store** and create two tables. The names have to match exactly. Make every column mandatory. Set **Is Unique** when you create the column, because [it cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

**DiscordReminders**

| Column | Type | Unique |
|---|---|---|
| `interaction_id` | Var Char (20) | Yes |
| `guild_id` | Var Char (20) | |
| `channel_id` | Var Char (20) | |
| `user_id` | Var Char (20) | |
| `note` | Text | |
| `interaction_token` | Text | |
| `due_at` | BigInt | |
| `status` | Var Char (12) | |
| `attempts` | BigInt | |
| `received_at` | BigInt | |
| `finished_at` | BigInt | |

**DiscordClaims**

| Column | Type | Unique |
|---|---|---|
| `claim_key` | Var Char (60) | Yes |
| `run_id` | Var Char (36) | |
| `decision` | Var Char (12) | |
| `claimed_at` | BigInt | |

Only the functions need these tables. Open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) for both and clear every permission of **App User**. Otherwise a signed-in user of your project may be able to read the reminders.

### 2. Create the job pool

Open **Job Scheduling** and [create a job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function with the name `discord_jobs`. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `discord_worker`.

### 3. Create the Discord app

1. Create an app in the [developer portal](https://discord.com/developers/applications). **General Information** shows the application ID and the public key.
2. On the **Bot** page, reset the token and keep it for the next step. Discord's [getting started guide](https://docs.discord.com/developers/quick-start/getting-started) shows these pages.
3. On the **Installation** page, allow only **Guild Install**. Add the scopes `applications.commands` and `bot`, and the permissions **View Channels**, **Send Messages** and **Send Messages in Threads**. Then open the install link and add the app to your server.
4. Turn on Developer Mode in your Discord settings, so that you can copy the ID of your server from its menu.

### 4. Fill in the settings

```bash
cp functions/discord_command/catalyst-config.example.json functions/discord_command/catalyst-config.json
cp functions/discord_worker/catalyst-config.example.json functions/discord_worker/catalyst-config.json
```

| Variable | Function | Meaning |
|---|---|---|
| `DISCORD_APPLICATION_ID` | both | From General Information |
| `DISCORD_PUBLIC_KEY` | `discord_command` | From General Information, 64 hex characters |
| `DISCORD_GUILD_IDS` | `discord_command` | The IDs of the servers that may use the bot, with commas between them. Others are refused |
| `JOB_POOL` | `discord_command` | The name of the job pool |
| `DISCORD_BOT_TOKEN` | `discord_worker` | The bot token. Only the job needs it, to post the reminders |

Git ignores both copies.

### 5. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
npm run setup
npm test
catalyst deploy --only functions:discord_command,functions:discord_worker
```

Check afterwards that the content of `catalyst.json` is unchanged.

### 6. Create the cron

[Create a pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that repeats every 5 minutes and submits a job for `discord_worker` to the pool `discord_jobs`. Give it the parameter `task` with the value `send`. Set the retries to 0, because the next run comes soon anyway.

### 7. Connect Discord

1. Copy the URL of `discord_command` from the console into **Interactions Endpoint URL** on the General Information page of your app. Discord [sends a PING and wrong signatures](https://docs.discord.com/developers/interactions/overview) and only saves the URL if both are answered correctly.
2. Create the command in your server. `read -s` keeps the token out of your shell history.

   ```bash
   read -s DISCORD_BOT_TOKEN && export DISCORD_BOT_TOKEN
   DISCORD_APPLICATION_ID=YOUR_APP_ID DISCORD_GUILD_ID=YOUR_SERVER_ID npm run register
   unset DISCORD_BOT_TOKEN
   ```

3. Type `/remind` in the server.

## The endpoint

`discord_command` is public, because Discord cannot sign in to Catalyst. The signature is the only check, and nothing is stored before it. A request without a valid one is refused:

```bash
curl -i -X POST YOUR_DISCORD_COMMAND_FUNCTION_URL -d '{"type":1}'
```

```text
HTTP/1.1 401
{"error":"invalid_signature"}
```

To try a test deployment without Discord, run `npm run send`. It makes a key pair in `test-key.pem` and prints the public key. Deploy with that key as `DISCORD_PUBLIC_KEY`, then:

```bash
APP_ID=YOUR_APP_ID GUILD_ID=YOUR_SERVER_ID npm run send -- YOUR_DISCORD_COMMAND_FUNCTION_URL
```

It sends a PING, a wrong signature, and one command twice, and prints the answers with their times. Put the real public key back afterwards.

## What happens when something goes wrong

| Case | What happens |
|---|---|
| The same interaction arrives twice | `interaction_id` is a unique column, so it is one reminder |
| Catalyst is slow or down | After 1.5 seconds the user is told that the reminder could not be confirmed. If the job still runs, it replaces that text |
| Two jobs run for one interaction | The first decision is stored under a unique key, and both use it. Editing the answer twice does no harm |
| The job is faster than the first answer | Discord does not know the answer yet and says 404. The job tries again after 1, 3 and 5 seconds |
| Discord answers 429 | The job waits as long as Discord says, up to 10 seconds. After that the run ends and a later one tries again |
| The answer cannot be edited within 14 minutes | The reminder still comes. Discord's token [works for 15 minutes](https://docs.discord.com/developers/interactions/receiving-and-responding) |
| Two cron runs overlap | A reminder is claimed with an insert into a unique column, with a random token that is read back. One run gets it |
| A run dies while it sends | Another run takes over after 6 minutes. If the message was already sent, the user can get it twice |
| Discord is down, or the bot token is wrong | The reminder is tried again in each cron run, 10 times in all |
| The channel is gone, or the bot may not write there | The reminder ends as `undelivered` |

**A reminder can arrive twice in rare cases.** If Discord takes the message but its answer gets lost, the job cannot know. Each message carries a `nonce`, and Discord [does not create a second message](https://docs.discord.com/developers/resources/message) with the same one "in the past few minutes". That covers a quick retry, not every late one.

## Things that can catch you out

- **Text from users must not ping everyone.** Discord decides that with [`allowed_mentions`](https://docs.discord.com/developers/resources/message), not with escaping. Answers are sent with an empty `parse` list. Reminders allow one mention, the user who asked. An edit does not remember the setting of the first answer, so it is sent every time.
- **The interaction token is a secret for 15 minutes.** Whoever has it can change the answer, and it is part of the address. So the code never logs addresses or the errors of `fetch`. The token stays in the table, not in the job, and is removed when it is no longer needed.
- **Do not parse the body before the signature check.** The signature covers the exact bytes.
- **Discord sends wrong signatures on purpose**, also later on. If they are not refused with 401, Discord [removes your URL](https://docs.discord.com/developers/interactions/overview).
- **A cold start counts towards the 3 seconds.** If the first answer comes too late, Discord [cancels the token](https://docs.discord.com/developers/interactions/receiving-and-responding), and the user sees an error. The reminder may still be stored and sent. Try the test command above after a quiet hour and look at the time.
- **Requests with a timestamp older than 5 minutes are refused.** That is a rule of this example, against recorded requests. The Discord docs do not ask for it.
- **Reminders are up to 5 minutes late**, plus the time the job needs to start. A cron can run [once a minute](https://docs.catalyst.zoho.com/en/job-scheduling/help/cron/key-concepts/) at most. One run sends up to 300.
- **The limit of 20 open reminders for each user is not exact.** Commands at the same moment can all count before the others are stored.
- **The note is stored in your table** until the reminder is sent, and then replaced by the word `removed`. The IDs of the user, channel and server stay for 60 days. The cron deletes them after that.
- **Use Node.js 22 or later on your own machine too.** On Node.js 20, `npm install @zcatalyst/auth` without a version installs 0.0.4 instead of 1.0.1, with no error. The versions here are pinned for that reason.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep both files complete.
- **Catalyst can answer 429 before your code runs**, when too many functions run at once. Discord then shows an error, and the user has to run the command again.

## When not to use this

- Your bot has to read messages, react to people who join, or use voice. That needs the [gateway](https://docs.discord.com/developers/events/gateway) and a process that keeps running.
- Your work always takes less than about a second. Then answer directly, without a job.
- Your work takes longer than 14 minutes. The answer cannot be edited after that. Post a message with the bot token instead.
- You publish the bot for many servers. This example has a fixed list and registers the command server by server.
- A reminder must arrive exactly once and on time.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feed-digest](https://github.com/srinathpasupathi/catalyst-feed-digest): read RSS and Atom feeds and make one digest a day
- [catalyst-page-analytics](https://github.com/srinathpasupathi/catalyst-page-analytics): count page views on a small website without storing who came
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

[MIT](LICENSE)

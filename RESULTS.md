# Test results

Measured on 25 December 2026 in the Development environment of a Catalyst project, with Node.js 24 functions. The job pool had 1024 MB, and each job used 256 MB.

No request went to Discord. The commands were made up and signed with a test key, as `npm run send` does. In the test copy, the address of the Discord API was replaced with a small function that stored each call and gave the answers listed below. The bot token was a made-up value in a header with another name, because Catalyst itself refuses an `Authorization` header of this kind. Times are from a computer in India to a project in the India data center, so the way from Discord's servers is not in them.

## Time to the first answer

Discord waits 3 seconds.

| Request | Requests | Fastest | Median | Slowest |
|---|---|---|---|---|
| PING, function already running | 30 | 58 ms | 70 ms | 139 ms |
| Command, function already running | 30 | 104 ms | 117 ms | 146 ms |
| Command, first request after a deploy | 5 | 643 ms | 716 ms | 776 ms |

A command is stored and its job is started before the answer. All 60 warm requests were sent one after another.

## Signature

| Request | Answer |
|---|---|
| Signed PING | 200, `{"type":1}` |
| Signed command with extra spaces, line breaks, `\u` escapes and an emoji | 200, deferred |
| The same JSON with other spacing and the old signature | 401 |
| Signature for another body | 401 |
| No signature | 401 |
| Correct signature, timestamp 6 minutes old or 6 minutes ahead | 401 |
| Correct signature, server not in `DISCORD_GUILD_IDS` | 200, "This command is not available here." |
| `GET` | 405 |
| Body of 70,000 bytes | 413 |

## The same interaction more than once

- Twice in a row: both got the deferred answer, and there was one reminder.
- 20 copies at the same moment: 14 got the deferred answer and 6 got 429 from Catalyst before the code ran. There was one reminder and one decision. The answer was edited 3 times with the same text.

## The job, `task` = `confirm`

- One command was followed from start to end: its answer was edited less than a second after the command was stored.
- If the stand-in said 404 to the first edit, the job tried again about a second later and succeeded.
- A user with 20 open reminders was refused the next one, and the note was removed from the table.
- A job without `task` ended as failed.

## The cron, `task` = `send`

A cron that ran every minute was created for this and deleted afterwards. It found 6 reminders that were due and one for the next day.

| Stand-in answered | Result |
|---|---|
| 200, three reminders | `sent`, one message each |
| 429 with `Retry-After: 1`, then 200 | `sent` in the same run, after about a second |
| 404 | `undelivered`, one attempt |
| 500 | Kept, and tried again by the next run |
| Not due yet | Not touched |

Another reminder always got 500. After 10 messages it ended as `undelivered`.

## 20 runs at the same moment

The code of the job ran 20 times at once inside a test function, not as 20 jobs. The cron was active too.

| Runs | Reminders due | Messages | Most for one reminder |
|---|---|---|---|
| 20 in one function call | 20 | 20 | 1 |
| 4 function calls with 5 each | 20 | 20 | 1 |
| 20 in one function call, sending replaced by a direct insert | 40 | 40 | 1 |

## A bug that this found

The job name was built from the whole interaction ID and had up to 27 characters. Catalyst allows 20 and refused each job with `job_name should be within 1-20 char length`. The user was told that the reminder could not be confirmed, and no job ran. The name is now shorter, and the local stand-in for Catalyst refuses long names too.

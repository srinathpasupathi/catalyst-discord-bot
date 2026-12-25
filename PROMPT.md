# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this Discord bot in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Run catalyst init for it and keep the existing catalyst.json.
3. Create the two tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that interaction_id and claim_key are unique, and that App User has no permissions on these tables.
4. Guide me through the job pool discord_jobs in the console.
5. Guide me through creating the Discord app and installing it in my server.
6. Copy both catalyst-config.example.json files to catalyst-config.json in the same folders. Ask me for the application ID, the public key and the server IDs. I will enter the bot token myself. Do not ask me to paste it into this chat, and do not commit these files.
7. Run npm run setup and npm test. Stop if a test fails.
8. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:discord_command,functions:discord_worker
9. Guide me through the cron with the parameter task = send.
10. Guide me through entering the Interactions Endpoint URL in Discord. Then give me the commands to register /remind, so that I can run them myself with the bot token.
11. Help me try /remind with 5 minutes. Then ask me if I want to put my own work in place of the reminder.
```

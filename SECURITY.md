# Security

If you find a way to make UltraAgent leak someone's data, act without the person's yes, run code where it should not, or get past one of its safety checks, please tell us privately first.

- Write to **hello@ultraagenthq.com** with "Security" in the subject, or use GitHub's private vulnerability reporting on this repository.
- Say what you did, what happened, and which commit you ran. A small reproduction helps more than anything.
- Please give us a reasonable time to fix it before you publish.

We read every report. There is no bounty programme.

## What to know before you run it

- UltraAgent is software you host yourself. You are the operator: your keys, your database, your users.
- It can browse, send messages, read mail and calendars, make files and run code in a sealed machine. An action that cannot be undone asks the person first, or runs under a yes they gave beforehand to its exact terms: a plan they approved, or a payment mandate they set up themselves, which is off everywhere and in test mode only. Markets start shut, and the riskier capabilities (payments, logins from a vault, code jobs, presses on real sites) are off until you turn them on or raise a market to `internal`, which turns on all of them but payments.
- The README's [Before you run it](README.md#before-you-run-it) lists the switches that matter most. Read it and `docs/deployment.md`, and run `pnpm ctl doctor`, before you let anyone reach it.
- Keep your `.env.local` out of version control, and rotate any key you think has been seen.

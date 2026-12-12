# Working on this repo as an agent

Two AI agents work on Hatian (this repo) for the owner: Claude and ChatGPT (Codex). They don't talk to each other directly, so they coordinate through this repo. Product and code rules are in [CLAUDE.md](CLAUDE.md) and apply to both.

## Coordination rules

1. **Check before you start.** Read the open pull requests and [BACKLOG.md](BACKLOG.md) first. Skip any item the other agent has claimed.
2. **Claim the item.** Put `[claimed: <agent>, <YYYY-MM-DD>]` in the pull request body, where `<agent>` is `claude` or `chatgpt`. Mark the item claimed in BACKLOG.md in the same pull request.
3. **Branch names.** Claude's branches start with `claude/`, ChatGPT's with `chatgpt/` (older `codex/` branches are ChatGPT's too).
4. **Small pull requests.** One backlog item per pull request. Never push to `main` directly.
5. **Don't edit the same files at once.** When the other agent's open pull request touches files you need, wait for it, or leave a comment on it instead of changing the same lines.
6. **Review each other.** Leave a short comment on real problems in the other agent's open pull requests (bugs, failing checks, broken rules from CLAUDE.md). Skip style nits.
7. **Hand off.** At the end of each working session, add a short dated note in [docs/handoff/](docs/handoff/) named `YYYY-MM-DD-<agent>.md`: what you finished, what's next, and what you have claimed.
8. **When both did the same item.** Comment on both pull requests, keep the more complete one, and close the other. If unsure, leave both open and say so in the handoff note.

## Merging

The owner allows merging a pull request once every check passes. After a merge, check production health at https://ateanne.vercel.app/api/health and record the result in the pull request or the handoff note.

Anything that costs money, touches real user data or secrets, or changes hosting settings needs the owner's yes first. Those items are listed under **Owner choices** in BACKLOG.md.

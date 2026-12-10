# Codex History & Project Memory

If you already used Codex CLI on a repository before opening it in LDE, you can bring that context along without writing notes into the repo itself.

## Start where you left off

Open **Start where you left off** from a project's menu, the command palette, or **Settings -> Projects -> Codex History & Project Memory**.

- LDE scans Codex's local session history (`~/.codex`) for threads tied to that repository or its worktrees.
- When an unimported latest Codex session exists, LDE imports it so you can pick up directly from that conversation.
- LDE extracts structured project notes (goals, latest outcomes, recently touched files, and unfinished checklist items or interrupted turns) and stores them privately in LDE's server database.

## How project memory works

- **Private by default**: extracted memory stays in LDE's server storage (`project_memories`), never inside files in your project directory.
- **Injected once per new thread**: when you send your first prompt in a new top-level thread for that project, LDE attaches the stored project memory automatically.
- **Editable & safe across re-extraction**: you can edit the overview, add custom notes, or pin items in project settings. Re-extracting from Codex preserves edited and pinned items.
- **Optional AI summarization**: choose **Summarize with AI** to review which provider, model, session count, and excerpt size will be sent before confirming.
- **Deleted imports stay skipped**: deleting an imported thread marks that session as skipped on future imports. Use **Restore skipped** in project settings if you want to bring skipped sessions back.

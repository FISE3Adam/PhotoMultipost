# CLAUDE.md — Core Rules

## 1. Invariants (Always Enforced)
- **Read before acting:** Always inspect existing files and relevant context before modifying any code.
- **No blind edits:** Base every change on what is actually present in the repository.

## 2. Execution Workflow

Follow these steps in order for every task:

1. **Inspect**
   - Read the relevant files, directory structure, and existing conventions before planning edits.
2. **Implement**
   - Make the required changes cleanly, staying consistent with existing code and patterns.
3. **Commit & Push Automatically**
   - Check `git status` and review changes (`git diff`) to ensure only intended files are included.
   - Stage the modified/added files (`git add`).
   - Create a commit with a clear, concise message summarizing the change (`git commit -m "..."`).
   - Push to the current remote branch (`git push`).

## 3. Completion Criteria
- All requested changes are applied after inspecting the existing files.
- Changes are staged, committed with a descriptive message, and pushed to the remote repository.
- Report the summary of edits, commit message, and push status to the user.

## 4. Delegation to Free AI CLIs
For generic tasks that do not require reading local files or handling sensitive data (e.g., writing a regex, an isolated bash script, explaining a concept, generating boilerplate):
- Use `agy` for isolated reasoning or coding tasks and choose the right effort between low, medium, high and xhigh.
- NEVER pass content from `.env`, API keys, credentials, or sensitive business code to these commands.
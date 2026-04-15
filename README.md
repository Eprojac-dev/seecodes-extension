# SeeCodes Flow extension

SeeCodes is a Jira-connected VS Code extension focused on Jira task linking, VCS visibility, and automated or manual AI-based review.

- Website: [seecodes.com](https://seecodes.com/)
- VS Code Marketplace: [SeeCodes Flow](https://marketplace.visualstudio.com/items?itemName=eprojac.seecodes-continious-review)
- Open VSX for Cursor and similar editors: [SeeCodes Flow on Open VSX](https://open-vsx.org/extension/eprojac/seecodes-continious-review)
- Developed by [eprojac.com](https://eprojac.com/)

## Core features

### Jira Task Linking
- Connect the current VS Code window to a Jira task from a Jira-generated task link.
- Open the linked task context inside VS Code.
- Refresh the connected Jira task context without leaving the editor.

### VCS
- Track local task-related changes in the current workspace.
- Compare workspace states and diffs while working on the linked Jira task.
- Restore a previous local state when you need to roll back.

### Automated and Manual AI-based Review
- Run AI reviews for the connected Jira task.
- Trigger manual AI task reviews from VS Code when you want an updated status.
- Review diffs with structured findings, risks, and suggestions.

## Typical workflow

1. Open the Jira issue.
2. Use **Generate VS Code Task Link** in Jira.
3. Open the link in VS Code, Cursor, or another Open VSX-compatible editor.
4. Review the connected task context in SeeCodes.
5. Use VCS and AI review flows while working on the task.

## Available commands

- **SeeCodes: Connect Current Workspace to Jira Task**
- **SeeCodes: Disconnect Current Jira Task**
- **SeeCodes: Refresh Connected Task Context**
- **SeeCodes: Send AI Task Status Report to Jira**

## Notes

- The user-facing product name is **SeeCodes**.
- This extension is task-centered: each editor window is intended to stay attached to one Jira task at a time.

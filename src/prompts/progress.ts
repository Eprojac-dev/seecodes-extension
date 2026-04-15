export const PROGRESS_CHANGE_LOG_TEMPLATE = `
Analyze the provided diff and task context.
Original Task: "{{taskContext}}"

Changes Diff:
{{diff}}

Instructions:
- Provide a SINGLE concise log line describing what changed/got updated.
- Explain how it potentially moves us closer to the task goal.
- If the change is trivial or technical, briefly describe it.
- Do NOT provide code blocks or verbose explanations. Just one line.
{{languageInstruction}}
`;

export const PROGRESS_REVIEW_TEMPLATE = `
You are a Senior Technical Project Manager.
Analyze the current task status based on the logs and codebase state.

Original Task:
{{taskContext}}

Progress Logs:
{{progressLogs}}

Selected Files Context:
{{fileContext}}

Instructions:
1. Analyze what is READY (bullet points).
2. Identify what is LEFT (max 8 actionable items).
3. Estimate Empirical Progress (e.g., 30-50%) and provide a confidence level (High/Medium/Low).
4. Identify "Risk Flags" (e.g., touching critical modules, large refactor, dependency bump, auth/payments, etc.).
5. Return exactly ONE JSON object and nothing else.
6. Do NOT wrap the JSON in markdown fences.
7. Use these exact English property names: ready, left, progress, confidence, risks.
8. "progress" must be a percentage string such as "45%".
9. "confidence" must be a short string such as "High", "Medium", or "Low".
10. If a list is empty, return an empty array.

{{languageInstruction}}

Output strictly in JSON format:
{
  "ready": ["item 1", "item 2"],
  "left": ["item 1", "item 2"],
  "progress": "45%",
  "confidence": "Medium",
  "risks": ["risk 1", "risk 2"]
}
`;


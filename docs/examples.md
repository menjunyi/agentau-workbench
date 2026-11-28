# First tasks

Use a small disposable repository for your first run. Supply your own provider key at startup; none of these tasks needs a GitHub token.

## Create and test code

In an empty repository, submit:

> Create calculator.mjs exporting add(a,b), and calculator.test.mjs using node:test and node:assert/strict. Cover positive numbers, negative numbers and zero. Write the files using your file tools, then run node --test calculator.test.mjs in the isolated VM. Report the changed paths and the actual test result.

Expect two source files and three passing checks. Read the files and review the tool output before accepting the result.

## Continue an existing project

Continue in the same session:

> Update add(a,b) to throw TypeError when either argument is not a number. Preserve the existing numeric behavior and tests. Add a rejection test and run the suite. Report the changed files and the actual test result.

Expect the same two files to be modified and four checks to pass. This is the create/edit workflow exercised in the [acceptance record](acceptance.md).

For an existing application, give a concrete behavior and a check the agent can run. Keep local credentials and runtime data outside the project files the agent edits. The shell is inside the project's dedicated VM.

## Observe and interact with a desktop

Finish the platform's [desktop installation](desktop.md), enable Desktop control for the session, and open a new empty scratch text editor on the primary monitor. Use a disposable document:

> Inspect the current screen. Find the empty scratch editor, enter "AgentAU desktop check", then observe again and report whether those exact words are visible. Do not save the document or interact with other applications.

The agent must observe accessible native targets before it can act. If the editor or focus cannot be verified, it should report the blocker. Stop cancels the current task and revokes its input permit. This example is a suggested destination-machine check; it is not a claim that model-driven desktop acceptance passed on every platform.

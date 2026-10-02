---
name: spec-generator
description: Use this skill when the user asks to create, draft, or review a feature specification (spec). Guides a requirements interview and produces a spec.md following the team's template.
author: Brais Moure (MoureDev)
repository: https://github.com/mouredev/hello-sdd
---

# Spec Generator

Converts a vague idea into an agreed specification. The spec is the contract: if something is not here, it will not be implemented.

## Process

1. **Read the context.** `docs/constitution.md` if it exists, and previous specs in `specs/` to respect conventions and avoid contradicting what has already been agreed upon.
2. **Interview the user.** Ask questions **ONE at a time**, maximum of 6, waiting for a response before asking the next one. Focus on edge cases, error behavior, and what is out of scope. Do not propose technical solutions: if the user asks "how would you do it?", redirect back to WHAT.
   Prioritize questions whose answers change what needs to be built; discard those with an obvious default answer.
3. **Choose the number.** Look at `specs/` and use the next available three-digit number: `specs/NNN-<name-in-kebab-case>/spec.md`.
4. **Draft** using `spec-template.md` from this skill, without skipping sections. Acceptance criteria **always in EARS notation**, numbered as RF-1, RF-2, … Every requirement must be verifiable: if you cannot think of how to test it, it is poorly written.
5. **Flag what you don't know** as `[NEEDS CLARIFICATION: specific question]`. Never fill a gap by inventing: a visible gap is information, a silent assumption is technical debt.
6. **Ask for explicit approval** when finished. Do not proceed to the plan or write code until you have it.

## Rules

- The spec describes **WHAT** and **WHY**. Strictly forbidden to include tech stack, architecture, filenames, data schemas, algorithms, or function signatures: those belong in the plan.
- **Always** include the "Out of scope" section. This is what prevents feature creep.
- One requirement, one sentence. If you need an "and" to combine two behaviors, they are two requirements.
- No non-measurable adjectives: "fast", "intuitive", "robust" are not requirements. Write the threshold or don't write it at all.
- Language: that of the project constitution. If none exists, that of the user.

## EARS Notation

Five patterns. Choose the applicable one, do not mix them:

| Pattern | Form | When |
|---|---|---|
| Ubiquitous | THE SYSTEM shall \<action\> | always true |
| Event-driven | WHEN \<trigger\>, THE SYSTEM shall \<action\> | responds to something |
| State-driven | WHILE \<state\>, THE SYSTEM shall \<action\> | during a condition |
| Optional | WHERE \<feature\>, THE SYSTEM shall \<action\> | only if present |
| Unwanted | IF \<condition\>, THEN THE SYSTEM shall \<action\> | errors and edge cases |

Well-written example:

> RF-4: IF the name already exists (case-insensitive comparison ignoring outer spaces), THEN THE SYSTEM shall not create a duplicate and shall report the conflict (exit 1).

Poorly written, for contrast:

> ~~RF-4: The system should handle duplicates well and be fast.~~
> No EARS pattern, no verifiable criterion, two ideas in one sentence, and a non-measurable adjective.

## When Reviewing an Existing Spec

If the user asks to review instead of create, do not rewrite: **detect and list**, numbered, across four blocks — (1) ambiguities, (2) contradictions between requirements, (3) uncovered edge cases, (4) conflicts with the constitution. Do not propose solutions until asked.

## Credits & Attribution

This skill is based on the `spec-generator` skill created by **Brais Moure (MoureDev)** for the [hello-sdd](https://github.com/mouredev/hello-sdd) project repository.
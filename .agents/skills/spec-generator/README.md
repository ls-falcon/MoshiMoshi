# spec-generator — installation

The skill is a self-contained folder with two files: `SKILL.md` (the instructions, with YAML frontmatter) and `spec-template.md` (the template). The content is tool-agnostic; only its location changes.

## Claude Code

It is already installed in this project. To make it available across all your projects:

```bash
cp -R .claude/skills/spec-generator ~/.claude/skills/
```

It activates automatically when you request a spec, or manually with `/spec-generator`.

## opencode

Same skill format, different path. It is already linked in this repo
(`.opencode/skill/spec-generator` is a symlink to the canonical folder).
In another project, or if your system does not support symlinks (Windows without elevated permissions):

```bash
mkdir -p .opencode/skill && cp -R .claude/skills/spec-generator .opencode/skill/
```

Global instead of per-project: `~/.config/opencode/skill/`

## Maintenance

`SKILL.md` is the single source of truth: opencode reaches it via symlink and Cursor's command references it by path. Edit only this file. If you have a copy instead of a link anywhere, remember to synchronize it.


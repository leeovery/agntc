# agntc

agntc as it stands, by area. Each point names the decisions behind it, and an open point names its question; the detail and the reasons stay in the record: `ledger show <id>`.

A decision followed by "(Claude's call)" is Claude's, not yet agreed by Lee. Most came across from Agentic Workflows that way on 13 Dec 2026: its migration carried them from the discussions before its record, their maker unknown. The record came across as it stood, unaudited against the code.

The v2 rewrite of 13 Oct 2026 was designed outside Workflows, in `design/v2.md`, and the terminal UI after it in `design/terminal-ui.md`; both are settled and built. A point the record doesn't hold yet names the design file in place of an id. Where a decision and the code disagree, the code and the later design win.

## What agntc is

- A CLI that installs Claude skills, agents and hooks from git repos and local folders, and records what it installed so it can update, list and remove it (design/v2.md). A standalone tool that needs git and npm at run time (D42 (Claude's call), D43 (Claude's call), D44 (Claude's call)).
- It replaced Claude Manager, which tied every plugin to npm and installed through unreliable postinstall hooks (F1, F2, F4, F5).
- Named `agntc` on every surface: the command, the npm package, `agntc.json` in a source and `.agntc/` in a project (D1 (Claude's call), D2 (Claude's call), D3 (Claude's call), D4 (Claude's call), D5 (Claude's call), D6 (Claude's call)). Mistyping it as "agentic" is an accepted cost (D7 (Claude's call)).
- Claude only, since v2: installs go under `.claude/` in the project, or `~/.claude/` with `-g` (design/v2.md).
- v2 followed Vercel parity, cancelled on 12 Oct 2026 once it grew to 15 phases, and reopened it narrower: install your own and anyone else's skill repos properly, so `npx skills` isn't needed (design/v2.md).

## Sources

- A source is GitHub shorthand, a folder inside it (`owner/repo/path`), any HTTPS or SSH git URL, a tree URL, or a local folder; `add` takes one (D88 (Claude's call), D89 (Claude's call), D90 (Claude's call), D91 (Claude's call), D92 (Claude's call); design/v2.md).
- A git source is shallow-cloned into a temporary folder, removed afterwards; a local one is copied from where it is (D95 (Claude's call), D91 (Claude's call)).
- From the path added, agntc walks down: a folder with `SKILL.md` is a skill, not entered; a declared pack is a pack, not entered; any other folder is walked, five levels at most, skipping hidden folders, `node_modules`, `dist`, `build`, `vendor` and links (design/v2.md).
- A skill is a folder with `SKILL.md`, and everything in it belongs to it, its own `agents/` included; it is copied whole (D279 (Claude's call); design/v2.md).
- A pack is a set of skills, with the pack's own top-level `agents/` and `hooks/`, installed, updated and removed as one entry (D8 (Claude's call); design/v2.md).
- A pack is always declared, never inferred from shape: `{"type": "pack"}` in its folder's `agntc.json`, or `--pack` on the path added. Packs don't nest (design/v2.md).
- A folder in a pack's `skills/` that holds no skill is a support folder: it installs whole beside the skills, but is never a skill (design/v2.md).
- A folder with `agents/` or `hooks/` that isn't a pack is a stray: agntc says so and prints the `--pack` line that would install them (design/v2.md).
- `agntc.json` is optional and carries only `type`; its presence alone says nothing, unknown keys are ignored, and a malformed one is ignored with a warning (D260, D262 (Claude's call), D263 (Claude's call), D265 (Claude's call); design/v2.md).
- A skill's identity is its folder name; frontmatter is read only for display and for `--skill` to match (D277, D281 (Claude's call); design/v2.md). A skill with no name or description still installs (design/v2.md).
- Open: whether agntc installs from website indexes too (Q155), and what validation it applies to skills, content and config from arbitrary repos (Q85).

## Installing

- Skills and support folders install flat to `.claude/skills/<folder>/`, a pack's agents (`.md` files only) to `.claude/agents/` and its hooks to `.claude/hooks/` (D35 (Claude's call); design/v2.md).
- Files are always copied, never linked (D41 (Claude's call)).
- Before any copy, on `add` and `update`, agntc refuses a source path that escapes the clone, and judges each link by where it points: one leading out of the clone or local root refuses the item (D315 (Claude's call), D316 (Claude's call), D317 (Claude's call), D318 (Claude's call), D319 (Claude's call), D320 (Claude's call)).
- Nothing is written or deleted through a link in the destination: a link in the way is removed as a link (design/v2.md).
- Files in the way, another entry's or files agntc didn't install, are cleared by policy: `--overwrite` replaces them, a terminal asks, and with no terminal that item stops while the rest install (design/v2.md). At a terminal, untracked files are replaced only after a second confirmation (D104 (Claude's call), D105 (Claude's call)).
- Every conflict is settled before anything is copied (D107 (Claude's call)). A copy that fails partway rolls that item back (D145 (Claude's call)).
- Re-adding an install deletes its recorded files first (D101 (Claude's call)). Two items claiming one install path, or one name twice, are refused (design/v2.md).
- The manifest, `.agntc/manifest.json`, is committed and made on first install: a flat object keyed by install key, one shape for every entry (D23 (Claude's call), D24 (Claude's call), D25 (Claude's call)).
- An entry holds its ref, as the user asked; its commit, null for a local install; when it was installed; the files it wrote, which drive removal and reinstall; its type, skill or pack; its clone URL; and, where they apply, its constraint, source subpath and local root (D28 (Claude's call), D29 (Claude's call), D30 (Claude's call), D32 (Claude's call), D33 (Claude's call); design/v2.md).
- Keys: a root item takes the source's key (`owner/repo`, or the local root); a loose skill `<source>/<folder>`; a pack `<source>/<path>`. `add` and `update` key items by one rule (design/v2.md).
- A remote source is the same source by the repo its clone URL names, so HTTPS and SSH of one repo match; two local roots match only when equal (design/v2.md).
- Moving from Claude Manager needs no tooling: re-add with agntc, and removing the old tool is the user's job (D148 (Claude's call), D149 (Claude's call)).

## Agents

- agntc installs for Claude alone. The Codex and Cursor drivers, the agent prompt, `agents` in `agntc.json` and `.agents/skills` routing went in v2; existing entries recorded for them are read as Claude's (design/v2.md).
- Open: whether agntc routes agents and hooks to Codex and Cursor too (Q87).

## Versions

- A bare `add` resolves the newest stable semver tag and records `^major.minor.patch`; with no semver tags it tracks the default branch's HEAD (D214 (Claude's call), D215 (Claude's call), D216 (Claude's call), D217 (Claude's call), D93 (Claude's call)).
- `@^1.0` and `@~2.1` record a constraint; `@v2.0.0` pins a tag with none; `@main` tracks a branch (D178, D179 (Claude's call), D180 (Claude's call), D181 (Claude's call), D183 (Claude's call), D213, D218 (Claude's call)). A leading `^` or `~` tells a constraint from a ref, and an invalid one is refused as the source is read (D184 (Claude's call), D189 (Claude's call)).
- A partial version fills zeros, and 0.x follows the npm convention, a caret locking the minor, as intended (D182 (Claude's call), D206 (Claude's call); design/v2.md).
- Constraints work on shorthand, HTTPS and SSH sources, not on local paths or tree URLs (D187 (Claude's call), D188 (Claude's call)).
- An entry keeps its constraint beside the ref and commit it resolved to; an update moves the ref and commit and keeps the constraint (D190 (Claude's call), D191 (Claude's call), D198 (Claude's call)).
- Versions resolve with the `semver` package over the remote's tags, cleaned, the `v`-prefixed form preferred, pre-releases left out of the default (D197 (Claude's call), D201 (Claude's call), D202 (Claude's call), D203 (Claude's call), D204 (Claude's call), D205 (Claude's call)).
- A ref's kind comes from the remote, never its spelling: one `ls-remote` probe asks for the branch and the tag, the tag winning where both exist, and a ref that is neither fails the check (D328 (Claude's call), D335 (Claude's call), D336 (Claude's call), D338 (Claude's call), D339 (Claude's call), D340 (Claude's call)).
- A branch or HEAD install compares commits; a pinned tag is never upgraded, only told of newer tags; a local install always re-copies (D119 (Claude's call), D120 (Claude's call), D121 (Claude's call), D193 (Claude's call), D194 (Claude's call), D195 (Claude's call)).
- A constrained entry updates to the best tag within its range and never downgrades; no tag in range leaves it as it is (D192 (Claude's call), D199 (Claude's call), D200 (Claude's call)).
- A re-add resolves afresh and replaces the entry, constraint included (D222 (Claude's call)). List's "change version" pins a tag and drops the constraint (D225 (Claude's call), D135 (Claude's call)).
- Docs advertise the bare `add`; a branch install is an escape hatch (D219 (Claude's call), D220 (Claude's call), D221 (Claude's call)).

## Update

- An update is nuke-and-reinstall: delete the entry's files, re-clone, re-copy (D34 (Claude's call), D122 (Claude's call), D154 (Claude's call)).
- It replays the recorded type: a pack re-walks its path, so additions arrive and removals go; a loose skill re-copies from its path, and if it moved, follows it when exactly one skill has its name (D284 (Claude's call); design/v2.md). Loose skills never pick up additions (design/v2.md).
- Derive before delete: the replay, the key, files in the way and the safety scan all run before anything is removed; any failure aborts that entry with its install intact and a `remove` and re-add remedy (D285 (Claude's call), D287 (Claude's call); design/v2.md).
- Nothing still upstream is dropped: a recorded skill folder the reinstall won't write, still in the source, aborts the entry (design/v2.md).
- Gone upstream is never a failure: `-y` removes it, a terminal asks, and with no terminal it is kept and reported (design/v2.md).
- A pack's skills landing on loose entries from its own source take them over (design/v2.md).
- A bare `update`, or a key naming several entries, groups entries by clone URL and version intent: one probe and one clone a group, each member judged by its own commit; local entries reinstall one by one (D368 (Claude's call), D369 (Claude's call), D370 (Claude's call), D371 (Claude's call), D372 (Claude's call), D376 (Claude's call), D377 (Claude's call), D378 (Claude's call), D379 (Claude's call)).
- One entry failing doesn't stop the others; a clone failure fails its whole group, leaving every install intact (D296 (Claude's call), D384 (Claude's call), D385 (Claude's call), D388 (Claude's call)). The manifest is written group by group (D412 (Claude's call)).
- A safe bump within the range applies; a newer major, or a newer minor on 0.x, is news, not an error, given with the `add` that crosses to it, keeping how the user pinned (D365, D426 (Claude's call), D427 (Claude's call), D428 (Claude's call), D429 (Claude's call), D430 (Claude's call), D433 (Claude's call)).
- A version move shows tags where both refs are tags and the ref moved, short hashes otherwise (D421 (Claude's call), D422 (Claude's call), D423 (Claude's call), D424 (Claude's call)).
- `update <key>` exits 1 on a failed check or no tag in range; a bare `update` warns and exits 0 for those (D436 (Claude's call), D437 (Claude's call)).
- Legacy entries, `type: "plugin"`, no `type` or an old agent's path, are normalised on read and saved on the next write (D293 (Claude's call); design/v2.md).
- Open: whether update checks run on their own (Q32), whether members reinstall in parallel (Q107), and whether many parallel checks need caching (Q34).

## Commands

- `add <source>` installs one thing found without a menu; several give a menu, packs first then loose skills, each in path order and named by its folder, never splitting a pack (design/v2.md).
- `add` flags: `--skill <names...>` matches anywhere, packs included, a skill taken from a pack installing loose with a note; `--pack`, with `--plugin` its hidden alias; `--all`; `--list`, which shows what a source holds and installs nothing; `--overwrite` (design/v2.md).
- `remove` takes a key, or every key under a prefix, or offers a picker; it confirms unless `-y` is given, and removes recorded files only, edits and all (D111 (Claude's call), D114 (Claude's call), D115 (Claude's call), D116 (Claude's call); design/v2.md).
- `update [key]` updates everything, a key or every key under a prefix, with no picker (D117 (Claude's call)).
- `list` is a dashboard grouped by repo: each install's kind, version and state, its detail view and actions, which work as the commands do (D128 (Claude's call), D130 (Claude's call), D134 (Claude's call), D136 (Claude's call), D137 (Claude's call); design/terminal-ui.md).
- `-g` on `add`, `update`, `list` and `remove` works at `~/.claude/`, with the manifest at `~/.agntc/manifest.json`; a command stays within one scope (design/v2.md).
- Machine mode, `--json` or no terminal on stdin or stdout, never draws or waits: one JSON document a command, a question it would ask failing the command and naming the flag that answers it (design/v2.md).
- At a terminal, every word goes through agntc's own renderer: a header, rows grouped by repo, spinning tasks, a Next section of remedies and a closing tally, with prompts on `@clack/core` (design/terminal-ui.md).
- Every `npx agntc` line it prints is a command agntc accepts, on a line of its own (design/terminal-ui.md).
- Errors: an unknown key, a source git can't reach and a missing local path each fail with a clear message; a clone retries on a transient error, never on an auth failure, which git handles (D139 (Claude's call), D140 (Claude's call), D141 (Claude's call), D143 (Claude's call)).
- Open: whether list's dashboard needs the rework the e2e session asked for (Q88), and whether the prompts and remove's confirmation name what they hold (Q89).

## Authoring

- `agntc init [skill|pack]` scaffolds for an author: a skill's `SKILL.md`, or a pack's `agntc.json` declaring it, with a starter skill, agent and hook (D156 (Claude's call), D157 (Claude's call); design/v2.md).
- It asks no name or description, previews what it will create and asks, unless `-y`; it never overwrites a file, saying what was already there (D161 (Claude's call), D164 (Claude's call), D167 (Claude's call); design/v2.md).
- The starter `SKILL.md` follows the Agent Skills standard (D173 (Claude's call)).

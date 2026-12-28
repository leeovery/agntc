# agntc

agntc as it stands, by area. Each point names the decisions behind it, and an open point names its question; the detail and the reasons stay in the record: `ledger show <id>`.

The decisions came across from Agentic Workflows on 13 Dec 2026, replayed from its event stream. The v2 rewrite of 13 Oct 2026 and its terminal UI were designed outside Workflows; their designs are built specs, `specs/built/v2.md` and `specs/built/terminal-ui.md`, and ten decisions of Lee's say what they do, replacing the decisions they overtook. One more retires the cancelled Vercel parity work. Lee agreed the rest as describing what's built.

## What agntc is

- A CLI that installs Claude skills, agents and hooks from git repos and local folders, and records what it installed so it can update, list and remove it (D614, D616). A standalone tool that needs git and npm at run time (D42, D43, D44).
- It replaced Claude Manager, which tied every plugin to npm and installed through unreliable postinstall hooks (F1, F2, F4, F5).
- Named `agntc` on every surface: the command, the npm package, `agntc.json` in a source and `.agntc/` in a project (D1, D2, D3, D4, D5, D6). Mistyping it as "agentic" is an accepted cost (D7).
- Claude only, since v2 (D614).
- Vercel parity was cancelled unbuilt on 12 Oct 2026; v2 reopened it narrower, to install your own and anyone else's skill repos properly (D613).

## Sources

- A source is GitHub shorthand, a folder inside it (`owner/repo/path`), any HTTPS or SSH git URL, a tree URL, or a local folder; `add` takes one (D88, D89, D90, D91, D617).
- A git URL's repo ends at a segment ending `.git`, or before GitLab's `/-/`; without either, at its second segment. A repo in a subgroup keys its entries from its full path (D647).
- A git source is shallow-cloned into a temporary folder, removed afterwards; a local one is copied from where it is (D95, D91).
- From the path added, agntc walks down: a folder with `SKILL.md` is a skill, not entered; a declared pack is a pack, not entered; any other folder is walked, five levels at most, skipping hidden folders, links, `node_modules`, `dist`, `build` and `vendor` (D616).
- A skill is a folder with `SKILL.md`, and everything in it belongs to it, its own `agents/` included; it is copied whole (D279, D616).
- A pack is a set of skills, with the pack's own top-level `agents/` and `hooks/`, installed, updated and removed as one entry. It is always declared, never inferred from shape: `{"type": "pack"}` in its folder's `agntc.json`, or `--pack` on the path added. Packs don't nest (D616).
- A folder in a pack's `skills/` that holds no skill is a support folder: it installs whole beside the skills, but is never a skill. A folder with `agents/` or `hooks/` that isn't a pack is a stray: agntc says so and prints the `--pack` line that would install it (D616).
- `agntc.json` is optional and carries `type` and, for a pack, `with`; its presence alone says nothing, unknown keys are ignored, and a malformed one is ignored with a warning (D615, D3e4ku, D260, D263).
- A pack may name companions, packs of its source that install with it, each by its path from the source's root: `"with": ["engineering"]`. One level only (D3e4ku). They are read at the version installed, and each must be a pack; a pack added by its own local folder has nothing beside it, so a note names them (D9hxwb (Claude's call)).
- A skill's identity is its folder name; frontmatter is read only for display and for `--skill` to match, and a skill with no name or description installs all the same (D277, D281, D618).
- Open: what validation agntc applies to skills, content and config from arbitrary repos (Q85), and whether it installs from website indexes too (Q155).

## Installing

- Skills and support folders install flat to `.claude/skills/<folder>/`, a pack's agents (`.md` files only) to `.claude/agents/` and its hooks to `.claude/hooks/` (D35, D614).
- Files are always copied, never linked (D41).
- Before any copy, on `add` and `update`, agntc refuses a source path that escapes the clone, and judges each link by where it points: one leading out of the clone or local root refuses the item (D315, D316, D317, D318, D319, D320).
- Files in the way of an `add`, another entry's or files agntc didn't install, are cleared by one policy: `--overwrite` replaces them, a terminal asks, and with no terminal that item stops while the rest install. At a terminal, untracked files are replaced only after a second confirmation (D619, D104, D105). An `update` aborts the entry instead, with a remedy (D646).
- Nothing is written or deleted through a link in the destination: a link in the way is removed as a link (D619).
- Every conflict is settled before anything is copied (D107). A copy that fails partway rolls that item back (D145).
- Re-adding an install deletes its recorded files first (D101). Two items claiming one install path, or one name twice, are refused (D619).
- The manifest, `.agntc/manifest.json`, is committed and made on first install: a flat object keyed by install key, one shape for every entry (D23, D24, D25).
- An entry holds its ref, as the user asked; its commit, null for a local install; when it was installed; the files it wrote, which drive removal and reinstall; its type, skill or pack; its clone URL; and, where they apply, its constraint, source subpath and local root (D28, D29, D30, D32, D33, D190, D617).
- Keys: a root item takes the source's key (`owner/repo`, or the local root); a loose skill `<source>/<folder>`; a pack `<source>/<path>`. `add` and `update` key items by one rule (D617).
- A remote source is the same source by the repo its clone URL names, so HTTPS and SSH of one repo match; two local roots match only when equal (D617).
- Moving from Claude Manager needs no tooling: re-add with agntc, and removing the old tool is the user's job (D148, D149).
- A companion installs as an entry of its own, at its own latest release; one already installed is left as it is, removing the pack that brought it leaves it, and `update` never adds one (D7py42). It comes only with a pack that passed its checks, and fails alone where it claims an install path of the same run (D9hnef (Claude's call)).
- Open: what `add` records when a signal stops it while it copies (Q4s3ds).

## Agents

- agntc installs for Claude alone. The Codex and Cursor drivers, the agent prompt, `agents` in `agntc.json` and `.agents/skills` routing went in v2; existing entries recorded for them are read as Claude's (D614).
- Open: whether agntc routes agents and hooks to Codex and Cursor too, an idea raised before v2 made agntc Claude-only (Q87).

## Versions

- A bare `add` resolves the newest stable semver tag and records `^major.minor.patch`; with no semver tags it tracks the default branch's HEAD (D214, D215, D216, D217, D93).
- `@^1.0` and `@~2.1` record a constraint; `@v2.0.0` pins a tag with none; `@main` tracks a branch (D178, D179, D180, D181, D183, D213, D218). A leading `^` or `~` tells a constraint from a ref, and an invalid one is refused as the source is read (D184, D189).
- A partial constraint reads as `semver` reads it, with no zeros filled (`~1` is below 2.0.0), and 0.x follows the npm convention, a caret locking the minor (D638, D206).
- Constraints work on shorthand, HTTPS and SSH sources, not on local paths or tree URLs (D187, D188).
- An entry keeps its constraint beside the ref and commit it resolved to; an update moves the ref and commit and keeps the constraint (D190, D191, D198).
- Versions resolve with the `semver` package over the remote's tags, cleaned, the `v`-prefixed form preferred, pre-releases left out of the default (D197, D202, D203, D204, D205).
- An install reads the tags of its releasable, the deepest folder at or above its path with tags `<folder>/v<version>`, as mint tags a folder released on its own, with the plain tags below its lowest folder version as its history, else the repo's plain tags; no tag prefix is declared (D624, D625, D652). History is read by version alone, so a plain tag made beside a folder's own releases, below its first, counts as its history too; mint never makes that case (D654).
- A folder's first tag moves its installs as an ordinary update, within their range; a version given on `add` is read in the item's releasable, and a menu over releasables resolves and clones each pick apart (D626, D627, D628).
- `list`'s notes and change version read only the install's releasable; tags show as stored, `laravel/v0.2.9`; a pin at another folder's tag is told of its item's tag at that version, and a version given without its `v` names the form the tags hold (D630, D653 (Claude's call)).
- A ref's kind comes from the remote, never its spelling: one `ls-remote` probe asks for the branch and the tag, the tag winning where both exist, and a ref that is neither fails the check (D328, D335, D336, D338, D339, D340).
- A branch or HEAD install compares commits; a pinned tag is never upgraded, only told of newer tags; a local install always re-copies (D119, D120, D121, D193, D194, D195).
- A constrained entry updates to the best tag within its range and never downgrades; no tag in range leaves it as it is (D192, D199, D200).
- A re-add resolves afresh and replaces the entry, constraint included (D222). List's "change version" asks, then pins a tag and drops the constraint (D225, D644).
- Docs advertise the bare `add`; a branch install is an escape hatch (D219, D220, D221).

## Update

- An update is nuke-and-reinstall: delete the entry's files, re-clone, re-copy (D34, D154).
- It replays the recorded type: a pack re-walks its path, so additions arrive and removals go; a loose skill re-copies from its path, and if it moved, follows it when exactly one skill has its name. Loose skills never pick up additions (D284, D616).
- Derive before delete: the replay, the key, files in the way and the safety scan all run before anything is removed; any failure aborts that entry with its install intact and a `remove` and re-add remedy (D285, D616).
- Nothing still upstream is dropped: a recorded skill folder the reinstall won't write, still in the source, aborts the entry (D616).
- Gone upstream is never a failure: `-y` removes it, a terminal asks, and with no terminal it is kept and reported (D621).
- A pack's skills landing on loose entries from its own source take them over (D616).
- A bare `update`, or a key naming several entries, groups entries by clone URL, releasable and version intent: one probe and one clone a group, each member judged by its own commit; local entries reinstall one by one (D368, D369, D370, D371, D372, D376, D377, D378, D379, D629).
- One entry failing doesn't stop the others; a clone failure fails the members it was updating, leaving every install intact (D296, D637, D385, D388). The manifest is written group by group (D412).
- A safe bump within the range applies; a newer major, or a newer minor on 0.x, is news, not an error, given with the `add` that crosses to it, keeping how the user pinned and naming the members it re-adds (D365, D426, D427, D428, D635, D636, D430, D433).
- A version move shows tags where both refs are tags and the ref moved, short hashes otherwise; a target shown alone is the new tag whenever it is one (D634, D422, D423, D424).
- `update <key>` exits 1 on a failed check or no tag in range; a bare `update` warns and exits 0 for those (D436, D437).
- Legacy entries, `type: "plugin"`, no `type` or an old agent's path, are normalised on read and saved on the next write (D616, D614).
- Open: whether a group's members reinstall in parallel (Q107).

## Commands

- `add <source>` installs one thing found without a menu; several give a menu, packs first then loose skills, each in path order and named by its folder, never splitting a pack (D616).
- `add` flags: `--skill <names...>` matches anywhere, packs included, a skill taken from a pack installing loose with a note; `--pack`, with `--plugin` its hidden alias; `--all`; `--list`, which shows what a source holds and installs nothing; `--overwrite` (D616, D619).
- `remove` takes a key, or every key under a prefix, or offers a picker; it confirms unless `-y` is given, and removes recorded files only, edits and all (D111, D114, D115, D116, D617, D621).
- Adding a pack brings its companions without asking, unless `--alone` is given; `--skill` brings none, and a companion that fails doesn't stop the pack (D3k563).
- `update [key]` updates everything, a key or every key under a prefix, with no picker (D117, D617).
- `list` is a dashboard grouped by repo: each install's kind, version and state, its detail view and actions, which work as the commands do; change version is offered on any install at a version tag (D128, D645, D639, D136, D137, D620).
- `-g` on `add`, `update`, `list` and `remove` works at `~/.claude/`, with the manifest at `~/.agntc/manifest.json`; a command stays within one scope (D614).
- Machine mode, `--json` or no terminal on stdin or stdout, never draws or waits: one JSON document a command, a question it would ask failing the command and naming the flag that answers it (D621).
- At a terminal, every word goes through agntc's own renderer: a header, rows grouped by repo, spinning tasks, a Next section of remedies and a closing tally, with prompts on `@clack/core` (D620).
- Every `npx agntc` line it prints sits on a line of its own (D620).
- Errors: an unknown key, a source git can't reach and a missing local path each fail with a clear message, a folder with no `agntc.json` being fine; a clone makes three attempts on a transient error, and one on a timeout or an HTTPS credential failure, an SSH refusal retried, as git handles auth (D640, D140, D141, D641, D642, D643).
- Open: whether update checks run on their own (Q32), whether many parallel checks need caching (Q34), and whether remove's refusal without `-y` counts paths rather than files (Q89).

## Authoring

- `agntc init [skill|pack]` scaffolds for an author: a skill's `SKILL.md`, or a pack's `agntc.json` declaring it, with a starter skill, agent and hook (D156, D157, D622).
- It asks no name or description, previews what it will create and asks, unless `-y`; it never overwrites a file, saying what was already there (D161, D164, D167, D622).
- The starter `SKILL.md` follows the Agent Skills standard (D173).

# Glossary

agntc's own words, one meaning each.

- **Source:** where `add` installs from: a git repo, a folder inside one, or a local folder (D88 (Claude's call), D91 (Claude's call); design/v2.md).
- **Skill:** a folder with a `SKILL.md`; everything inside it belongs to it (design/v2.md).
- **Loose skill:** a skill installed as an entry of its own, outside any pack (design/v2.md).
- **Pack:** a set of skills, with the pack's own agents and hooks, installed, updated and removed as one entry; always declared, never inferred (D8 (Claude's call); design/v2.md).
- **Support folder:** a folder in a pack's `skills/` that holds no skill; it installs whole, but is never a skill (design/v2.md).
- **Stray:** a folder with `agents/` or `hooks/` that isn't a pack, whose agents and hooks agntc doesn't install (design/v2.md).
- **Item:** a skill or pack the walk finds in a source, one line of the menu (design/v2.md).
- **Manifest:** `.agntc/manifest.json`, the record of what agntc installed in a scope (D23 (Claude's call)).
- **Entry:** one install in the manifest, under its key (D25 (Claude's call)).
- **Key:** an entry's name in the manifest, made from its source and path by one rule (design/v2.md).
- **Same source:** two sources naming the same repo, or the same local root (design/v2.md).
- **Scope:** where a command works: the project, or with `-g` the user's home (design/v2.md).
- **Constraint:** a semver range an entry updates within, such as `^1.2.3` (D178, D190 (Claude's call)).
- **Version intent:** an entry's constraint, or its ref where it has none; with the clone URL, what groups entries in an update (D369 (Claude's call)).
- **Nuke-and-reinstall:** how an update works: delete the entry's files, re-clone, re-copy (D34 (Claude's call)).
- **Derive before delete:** every check an update makes runs before it removes anything (D285 (Claude's call)).
- **Gone upstream:** an installed skill or pack no longer in its source (design/v2.md).
- **Absorption:** a pack taking over loose entries of its own skills from the same source (design/v2.md).
- **Files in the way:** files at an install's paths that another entry owns or agntc didn't install (D104 (Claude's call); design/v2.md).
- **Machine mode:** a run with `--json`, or with no terminal, which never draws or waits and prints one JSON document (design/v2.md).
- **Plugin** and **collection:** v1's words for a pack and for a repo of several installables, retired in v2; `--plugin` stays as a hidden alias of `--pack`, and `"type": "plugin"` reads as a pack (design/v2.md).

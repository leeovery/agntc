# Glossary

agntc's own words, one meaning each.

- **Source:** where `add` installs from: a git repo, a folder inside one, or a local folder (D88, D91, D617).
- **Skill:** a folder with a `SKILL.md`; everything inside it belongs to it (D616).
- **Loose skill:** a skill installed as an entry of its own, outside any pack (D616).
- **Pack:** a set of skills, with the pack's own agents and hooks, installed, updated and removed as one entry; always declared, never inferred (D616).
- **Companion:** a pack another pack names in its `agntc.json`, installed with it from the same source (D3e4ku).
- **Support folder:** a folder in a pack's `skills/` that holds no skill; it installs whole, but is never a skill (D616).
- **Stray:** a folder with `agents/` or `hooks/` that isn't a pack, whose agents and hooks agntc doesn't install (D616).
- **Item:** a skill or pack the walk finds in a source, one line of the menu (D616).
- **Manifest:** `.agntc/manifest.json`, the record of what agntc installed in a scope (D23).
- **Entry:** one install in the manifest, under its key (D25).
- **Key:** an entry's name in the manifest, made from its source and path by one rule (D617).
- **Same source:** two sources naming the same repo, or the same local root (D617).
- **Scope:** where a command works: the project, or with `-g` the user's home (D614).
- **Constraint:** a semver range an entry updates within, such as `^1.2.3` (D178, D190).
- **Releasable:** a folder of a repo released on its own, with tags `<folder>/v<version>`; an item reads the tags of the deepest one at or above it, else the repo's plain tags (D624, D625).
- **Version intent:** an entry's constraint, or its ref where it has none; with the clone URL and releasable, what groups entries in an update (D369, D629).
- **Nuke-and-reinstall:** how an update works: delete the entry's files, re-clone, re-copy (D34).
- **Derive before delete:** every check an update makes runs before it removes anything (D285).
- **Gone upstream:** an installed skill or pack no longer in its source (D621).
- **Absorption:** a pack taking over loose entries of its own skills from the same source (D616).
- **Files in the way:** files at an install's paths that another entry owns or agntc didn't install (D104, D619).
- **Machine mode:** a run with `--json`, or with no terminal, which never draws or waits and prints one JSON document (D621).
- **Plugin** and **collection:** v1's words for a pack and for a repo of several installables, retired in v2; `--plugin` stays as a hidden alias of `--pack`, and `"type": "plugin"` reads as a pack (D616).

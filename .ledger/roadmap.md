# Roadmap

## Next

Nothing is queued.

## Later

- What validation agntc applies to skills, content and config from arbitrary repos: a validity gate, safe frontmatter parsing, size limits, hook safety and config schema (Q85).
- Whether agntc installs skills published from a website index, as well as from git repos and local folders, though v2 put well-known endpoints out of scope (Q155).
- Whether agntc routes agents and hooks to Codex and Cursor too, though v2 made agntc Claude-only (Q87).
- Whether remove's refusal without `-y` counts the paths it deletes rather than calling them files: the prompts name what they hold since the terminal UI, but `remove` still says "deletes N file(s)" (Q89).
- Whether update checks run on their own, on the next command or from a session hook (Q32).
- Whether a group's members reinstall in parallel from the shared clone (Q107).
- Whether many parallel update checks need caching (Q34).
- What `add` records when a signal, such as Ctrl-C, stops it while it copies: an entry can be left recorded with its files missing, or files with no entry (Q4s3ds).

# History

agntc's design documents from before Ledger, as Agentic Workflows left them on its `agentic-workflows-state` branch on 13 Dec 2026, copied word for word. They hold the talk and investigation behind the decisions, with every change of mind and dead end. They're frozen: the record check refuses any change to them.

The record is what holds now. Never rely on a history file without checking the record: a point here may since have been replaced or overtaken, and the record says what stands. The v2 rewrite of 13 Oct 2026 was designed outside Workflows, in `design/v2.md`, and overtook much of what is here. Each entry replayed from Workflows' event stream names in `said` and `cites` the headings here, or in `specs/built/`, it came from.

Workflows kept the work in units, one folder each. Each completed unit's spec is in `specs/built/<unit>.md`. The rest of each unit is here:

- **`<unit>/topics/<topic>/log.md`**: a topic's discussion, or a bug's investigation. The `v1` unit holds six topics; every other unit holds one, named as the unit.
- **`<unit>/discovery/session-001.md`**: the discovery session that shaped the unit, where it had one. `v1`'s holds the research the first discussions drew on.
- **`<unit>/seeds/`**: the inbox items a unit was started from.
- **`<unit>/manifest.json`**: Workflows' state for the unit: its type, status, dates and phases.
- **`naming-and-identity/`**: the naming discussion, which Workflows moved out of `v1` to the product as a whole. Its spec is in `specs/built/naming-and-identity.md`.
- **`vercel-skills-compatibility/`**: Vercel parity, cancelled on 12 Oct 2026 before it was built. Its spec was never built, so it stays here, in `assets/specs/`, with the unit.
- **`inbox/ideas/`**: what Workflows' inbox still held. Each is an open question in the record now, but for the validation idea, which the record already asked.
- **`inbox/archived/`**: inbox items Workflows had already taken up into units.

The record was replayed from Workflows' event stream, `.ledger.jsonl` on the state branch: 612 decisions, 200 findings and 151 questions, each keeping its old id in `origin.was`. The stream's five asset events tie an entry to a file here: a finding names the files in its evidence, and a question cites the file's title. Its one rehomed event moved the naming discussion's entries to the product; they're in what-agntc-is. Each entry is dated the day its topic's first file entered agntc's git history, as the stream dates every event the day Workflows' migration wrote it. The knowledge records, which Workflows built from the stream, its roadmap, task store and settings stay on the state branch.

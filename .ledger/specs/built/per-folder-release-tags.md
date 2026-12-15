# Per-folder release tags

agntc reads mint's per-folder release tags, `laravel/v0.2.9`, so a repo that releases each of its folders on its own updates each folder's installs alone. It is built for agentic-skills, whose four packs share one version today (F203), and works for any repo mint releases by folder (F201).

## What it builds

- An install reads the tags of its releasable, the deepest folder at or above its path with tags `<folder>/v<version>`, else the repo's plain tags (D624).
- agntc reads mint's default folder tags only; `agntc.json` declares no prefix (D625).
- A folder's first tag moves an install as an ordinary update, within its range (D626).
- A version given on `add` is read in the item's releasable (D627).
- A menu over releasables is read at the default branch's head, and each pick resolves and clones apart (D628).
- `update` resolves each releasable apart (D629).
- `list` reads the install's own releasable, and shows tags as stored (D630).
- Six bugs the audit found on the way are fixed (D199, D207, D431, D621, D647).

It builds on what stands: versions resolve with `semver` over cleaned tags, the `v` form preferred (D197, D202, D203, D204, D205); a bare add takes the newest stable tag with a caret, or tracks HEAD with no tags (D214, D215, D216, D217); a pinned tag is told of newer tags, never moved (D193); an update never downgrades (D199); groups share a probe and a clone (D368, D369); a version move shows tags where both ends are tags and the ref moved, and a target alone shows the new tag (D634); change version is open on any install at a version tag, and asks before it reinstalls (D639, D644).

## The rules

### Reading a tag

1. A **plain tag** is one `semver.clean` reads, as today: `v1.2.3`, `1.2.3`. Where two clean to one version, the `v` form wins (D204).
2. A **folder tag** is `<folder>/v<version>`: split at its last `/`, the folder before it non-empty, and the rest a `v` followed by a version `semver.clean` reads. `laravel/v0.2.9` and `apps/web/v1.4.0` are folder tags; `laravel/0.2.9`, `web-v1.4.0` and `release-1.0` are neither, and are ignored, as today.
3. The **version inside a tag** is what its plain form or its `v<version>` cleans to. Every comparison of versions, every test of whether a ref is a version tag, and every caret built from a tag uses it, never the tag's string.

### An item's tags

4. The **releasables** of a repo are the folders that have at least one folder tag.
5. An item's path is its folder from the repo root, `""` for the root. An entry's is its `sourceSubpath`, else the path its key spells.
6. An item's **releasable** is the deepest releasable equal to its path or holding it (`laravel` holds `laravel/skills/eloquent`). It has none where no releasable is at or above it.
7. An item's **tags** are its releasable's folder tags plus the plain tags below its lowest folder version (its history from before it released on its own; D652), else the repo's plain tags. Everything that resolves, compares or lists versions for one item works over its tags alone: a bare add's newest version, a constraint's best match, the newer version outside a range, the newer tags told to a pin, change version's list, and the never-downgrade check.
8. A pin's **newer tags** are those of its tags with a greater version than the pin's, oldest first by version, not by their place in `ls-remote`'s list. A plain pin whose folder has since gained tags is told of the folder's: a pin at `v0.2.8` under `laravel/` is told of `laravel/v0.2.9`. A pin with no version inside it (`v4`, `release-1.0`) is told, as before, of the tags after it in the remote's list, folder tags left out.

### Showing a tag

9. A folder tag shows as stored, `laravel/v0.2.9`, wherever a tag shows: rows, list, the version move (`v0.2.8 -> laravel/v0.2.9`), remedies and documents. It counts as a version tag wherever agntc tells a tag from a branch, so a version move shows tags, and change version is open for it.

## add

10. A remote `add` from a shorthand, HTTPS or SSH source lists the repo's tags once, whatever version is given. A tree URL's ref and a local source stay as they are (D188).
11. Where no releasable sits below the added path, the source resolves once, as today, over the added path's tags (rule 7, with the added path as the item's path), and clones once:
    - a bare add takes the newest stable version there, with `^<version>`;
    - a constraint takes its best match there;
    - a ref given takes the folder's tag `<folder>/<ref>` where the added path's releasable has it, else the ref as given. So `owner/repo/laravel@v0.2.9` installs `laravel/v0.2.9`, and `owner/repo/laravel@laravel/v0.2.9` the same tag as a ref.
12. Where a releasable sits below the added path, as `owner/repo` over agentic-skills' four packs, a bare add or a constraint reads the source at the default branch's head, for the menu and for `--list`. A ref naming no plain version (a branch, a SHA) or naming a folder tag clones once at the ref, as today; a plain version ref reads the menu at that tag where the repo has it, else at the default branch's head (D651 (Claude's call)). Then each picked item resolves on its own, over its own tags, as rule 11 resolves a source: a bare add's caret from that item's own newest version; a constraint's best match among its tags; a ref as its folder's `<folder>/<ref>`, else as given. An item with no tags at all under a bare add tracks HEAD and installs from the menu's clone (D217).
13. Each distinct resolved ref is cloned once, and every pick resolved to it installs from that clone. A clone whose commit is the menu's may be skipped for the menu's own.
14. A pick is found again in its clone by walking from its path there. The walk must give one item of the same kind at that path; otherwise the pick fails, saying it isn't at that path in that ref, and the rest install. A constraint no tag of a pick's satisfies fails that pick with today's sentence, and the rest install. Either fails the run, as a failed item does today.
15. Files in the way, absorption, the link checks and the manifest entry run per pick against the clone it installs from. Each entry records its own ref, commit and constraint (D226 as D628 updates it).
16. On the path of rule 12, the source's row shows the menu's read, the default branch's short commit, and each installed child leads its detail with its own version:

    ```
     ✓ leeovery/agentic-skills    a1b2c3d   2 of 4 installed
       ├─ laravel                 laravel/v0.2.9 ^0.2.9 · pack · 3 skills
       └─ go                      go/v0.3.0 ^0.3.0 · pack · 2 skills
    ```

    Machine mode's document keeps `source` as the menu's read, and each item carries its own `ref`, `commit` and `constraint`. Off this path, rows and documents are as today.

## update

17. A repo's tags are listed once a run, for any repo with an entry whose intent resolves through tags: a constraint, or a ref that is one of its tags. Its groups' targets read that listing; none lists again.
18. Such entries group by clone URL, releasable and version intent (D629); HEAD and branch entries group as today, by clone URL and intent. A group's target resolves over its releasable's tags (rule 7). A group with a releasable is labelled `<repo>/<releasable>`, with `@<intent>` only where another group shares that label (D649 (Claude's call)).
19. Each member is categorized against its group's target as today. A constrained member at `v0.2.8` whose group resolves `laravel/v0.2.9` updates, the move reading `v0.2.8 -> laravel/v0.2.9`; the never-downgrade check compares the versions inside the tags.
20. The single-entry check, under `update <key>` and `list`, resolves over the entry's own releasable the same way.

## list

21. The detail view treats a folder tag as a version tag. Change version offers the entry's releasable's tags, newest first by version; picking one pins it and drops the constraint (D225).
22. The note of a newer version outside the range names the newest of the entry's own tags.

## Bugs fixed on the way

The audit before this spec found six bugs. Each is fixed in this build, as Lee asked; the first three sit on lines the rules above rewrite.

23. **`list` can downgrade.** `list`'s Update action reinstalls a constrained install at the best tag in range even where the installed version is above it, breaking D199. The never-downgrade check moves into categorizing a member, so `update`, `list`'s rows, its footer count, its Update action and the JSON all treat a member at or above its target's version as up to date. The two guards in `update` become that one.
24. **A lower "newer" version.** With a pre-release range, `@^2.0.0-beta.1` over `v2.0.0-beta.2` and `v1.5.0`, the note of a newer version outside the range names `v1.5.0`, breaking D207. The note names the newest stable version only where it is greater than the match.
25. **A note after a failed group.** A group's note of a newer version outside the range names the group's target as current even where its members failed or aborted, breaking D431. The note counts only the members at the target once the run ends, and a group with none says nothing.
26. **Usage errors under `--json`.** A missing `<source>`, an unknown option or command, or an invalid `init` type prints commander's text and help, with no JSON document, breaking D621. In machine mode a usage error is a document like any other error, `{ ok: false, command, error, warnings, notes }` with the command named where commander got that far, exiting 1. At a terminal, commander's text stays.
27. **git waiting in machine mode.** git runs with the inherited environment, so under `--json` at a terminal a clone can stop to ask for credentials or a host key on `/dev/tty`, breaking D621. In machine mode, every git call runs with `GIT_TERMINAL_PROMPT=0`, and ssh with `BatchMode=yes` added to the ssh command git would use: the user's own `GIT_SSH_COMMAND` or `core.sshCommand` where set, else `ssh`. A terminal run is unchanged.
28. **GitLab subgroup URLs** (D647, updating D90 and D617). In an HTTPS or SSH URL, and a tree URL's part before `/tree/`:
    - a segment ending `.git` ends the repo, and what follows is a path in it: `https://gitlab.com/group/sub/repo.git` is `group/sub/repo`, and `…/repo.git/laravel` its folder `laravel`;
    - GitLab's `/-/` ends the repo before it: `https://gitlab.com/group/sub/repo/-/tree/main/laravel`;
    - without either, the first two segments name the repo, as now.

    A repo of more than two segments keys its entries from its full path, `group/sub/repo/<item>`. Every reading of a key's repo and path (`repoFromKey`, `keySubpath`, the clone URL derived from a key, the add line for an entry) takes where the repo ends from the entry's clone URL, never by counting two segments; an entry with no clone URL is GitHub's and keeps two. A printed add line for such a repo keeps the `.git`. A clone of a two-segment repo git can't find, from a URL with more segments and no marker, adds to its error that a repo in a subgroup is named by its clone URL, ending `.git`.

## What mustn't break

- A repo with no folder tags behaves exactly as today: every existing test and golden frame passes unchanged.
- A repo with folder tags for folders no install sits under: those installs read plain tags, as today.
- HEAD and branch installs, local sources and tree URLs: untouched.
- The manifest's shape: no new field, no migration (D626).
- Keys: a pack at `laravel/` keeps its key; the releasable never enters a key.

## Order

1. The tag core (rules 1 to 9): reading plain and folder tags, releasables, an item's tags, the version inside a tag, newer tags by version, and the version-tag test, version move and never-downgrade check made folder-aware. Unit tests for each rule, including a folder with `/v` inside its path (`tools/vite/v1.0.0`).
2. `update` and `list` (rules 17 to 22), with the agentic-skills case as a golden run: tags `v0.2.4`…`v0.2.8` and `laravel/v0.2.9`, `go/v0.3.0`; `laravel`, `nuxt` and `go` installed at `v0.2.8 ^0.2.8`, and a loose skill from `laravel/skills/`. `laravel` and the loose skill move to `laravel/v0.2.9`; `nuxt` is up to date on plain tags; `go` is up to date with `go/v0.3.0` outside its range.
3. `add` where no releasable sits below the added path (rules 10 and 11).
4. `add` over releasables (rules 12 to 16), with golden runs of a two-pack pick at two tags, a pick missing from its tag, and machine mode.
5. The README: a few lines for authors, that a folder released on its own with mint's `<folder>/vX.Y.Z` tags updates its installs on its own; and the `.git` form for a repo in a GitLab subgroup.

The bug fixes (rules 23 to 28) are independent of the steps above and of each other, except that rules 23 to 25 land with step 2, whose lines they share. Rules 26 to 28 can be built beside the steps, in any order.

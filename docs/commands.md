# Commands

Every command prints its options, examples, exit codes and JSON shape with
`byakugan <command> --help`. This page has the longer explanations.

Run them from the app directory, or point at it with `-C apps/web`.

## Several commands in one run

`--then` between two commands runs both in one process:

```sh
byakugan hash --workspace --manifest m/behavior \
  --then hash --workspace --strict --manifest m/strict \
  --then hash --each 'src/**/*.test.ts' --manifest m/tests.json
```

The commands share what they parsed, so a file two of them reach is read and
parsed once. On a monorepo with five apps and a thousand test files, the three
commands above take half the time they take one by one. Every command runs,
whatever the one before it did, and the exit code is the highest of them.

Each command prints to stdout in turn. `--output <file>` on a command sends
its stdout to a file instead, without colors, so a script can read one result:

```sh
byakugan affected --workspace --base origin/main --output apps.txt \
  --then affected --base origin/main --each 'src/**/*.test.ts' --json --output tests.json
```

`GITHUB_OUTPUT` gets the values of every command, and a later command
overwrites a name an earlier one set.

## Speed

byakugan parses with oxc. On Node 22 and later it reads the syntax tree from
the parser's memory (oxc's raw transfer) and not through JSON, which makes a
run about a third faster. Bun has no raw transfer and takes the JSON path. Both
give the same fingerprint. `BYAKUGAN_RAW_TRANSFER=0` turns raw transfer off.

## `byakugan doctor`

Builds the graph and lists what stands between you and verdicts you can
trust. Run it first, and again after any change to aliases, entry points or
workspace packages.

```console
$ byakugan doctor -C apps/web
byakugan doctor · apps/web · next
42 entries · 310 project files · 1204 package files

blocks  1 import of project code cannot be resolved
        Every run reports "affected", because such an import could hide any change.
        fix byakugan reads tsconfig "paths", not webpack, Turbopack or Vite aliases. Declare the
        alias in tsconfig "paths". For a module that a bundler plugin provides, list its specifier
        under "virtual" in byakugan.json.
        - apps/web/src/icons.ts: cannot resolve "~icons/mdi/home"

Next
  Fix the "blocks" findings above, then run doctor again.
```

Each finding has a severity. `blocks` means every run reports "affected".
`hides` means a change can go unseen. `coarse` costs extra runs and never a
missed change. `note` is worth knowing. `doctor` exits with 1 while a
`blocks` or `hides` finding is open, so CI can run it as a check.

`--workspace` prints one row per app and the details of the apps with
problems. `--json` prints `{ ok, apps: [{ app, framework, entries, findings }] }`,
where each finding carries `severity`, `kind`, `count`, `cost`, `fix` and
`examples`. [adopting.md](adopting.md) lists every kind with its fix.

## `byakugan guide`

Prints [adopting.md](adopting.md) from the installed package, so a coding
agent can read the setup steps without network access.

## `byakugan graph`

Lists what the app uses. `--json`, `--mermaid` and `--dot` print the same
graph in other formats.

```console
$ byakugan graph -C apps/web
byakugan · next · 5 entries
14 project files · 7 files in 3 packages · 37 live fragments
fingerprint a7df71be3dd79e4a9bbc2b0c3ade26f395e8d688d6430cfd48cb44df59843544

entries
  apps/web/app/api/health/route.ts
  apps/web/app/dashboard/page.tsx
  apps/web/app/layout.tsx
  apps/web/app/page.tsx
  apps/web/next.config.ts

project files
  apps/web/app/api/health/route.ts    all 1 exports
  apps/web/app/dashboard/page.tsx     all 1 exports
  apps/web/app/globals.css            whole file (asset)
  apps/web/app/layout.tsx             all 1 exports
  apps/web/app/page.tsx               all 2 exports
  apps/web/app/theme.css              whole file (asset)
  apps/web/components/Chart.tsx       all 1 exports
  apps/web/components/Hero.tsx        Hero  (1 of 1 exports)
  apps/web/next.config.ts             all 1 exports
  packages/ui/src/Button.tsx          Button  (1 of 1 exports)
  packages/ui/src/Card.tsx            runs, nothing used (0 of 1 exports)
  packages/ui/src/cx.ts               cx  (1 of 1 exports)
  packages/ui/src/index.ts            Button  (1 of 3 exports)
  packages/ui/src/Modal.tsx           runs, nothing used (0 of 1 exports)

packages
  lodash@4.17.21    2 files    partition
  next@15.0.0       2 files    default
  react@19.0.0      3 files    jsx

tracked by version  next, react

inputs  apps/web/package.json, apps/web/public/logo.svg, apps/web/tsconfig.json, packages/ui/package.json
```

This is the `test/fixtures/monorepo` app, with `@acme/ui` linked into
`node_modules` as npm workspaces do it. `components/Unused.tsx` is missing from
the list because nothing imports it.

`runs, nothing used` means the module is loaded (the barrel imports it), so its
top-level side effects count, but none of its declarations do.

## `byakugan hash`

Prints a SHA-256 fingerprint of every fragment the app uses. Equal fingerprints
mean the app's inputs are equal, installed dependencies included. Use it as a
cache key. `--manifest <file>` also writes the per-fragment hashes.

## Modes

A verdict promises one of two things, and `"mode"` in `byakugan.json` picks
which.

`behavior` is the default. An unaffected app runs the same as before, so you
can skip its end-to-end tests. byakugan counts the code the app can run.

`strict` promises the same build output too, so you can reuse a build or skip
a deploy. It also counts code the bundler ships but nothing runs. Today that is
one case. Next.js ships a `'use client'` module whole when a server component
imports it, so an unused export next to a used one changes the client chunk.
`behavior` ignores that export and `strict` counts it.

`--strict` on `graph`, `hash`, `affected` and `why` does the same as
`"mode": "strict"`. The two modes give different fingerprints for such an app.
A manifest records its mode, and a run in the other mode reports "affected"
and says why.

## `byakugan affected`

Answers "does this change reach the app?" in one of two ways.

`--base <ref>` compares the working tree with the merge base of `<ref>` and
`HEAD`. Changed project files are compared fragment by fragment. Dependency
updates are read from the lockfile (npm, pnpm, yarn, bun) and count per package,
since the base side of `node_modules` is not installed.

`--base-manifest <file>` compares with a manifest saved from the base build.
This is exact for dependencies too: a lodash bump that only changes `filter.js`
comes back unaffected.

```console
$ byakugan affected --base origin/main
affected since bec83380d57e: 1 change reaches the app
fingerprint 13cb8b5638bfd69a9c3be72f57620ade0174d3254e81918167136f1547d00a91

source: packages/ui/src/cx.ts#cx changed
    apps/web/app/page.tsx (entry)
    └ apps/web/app/page.tsx#Page
    └ apps/web/app/page.tsx#Button (import from "@acme/ui")
    └ packages/ui/src/index.ts › Button
    └ packages/ui/src/Button.tsx#Button
    └ packages/ui/src/Button.tsx#cx (import from "./cx")
    └ packages/ui/src/cx.ts#cx

changes nothing uses
  packages/ui/src/Modal.tsx  (Modal)
  README.md
```

`--exit-code` exits with 1 when affected and 0 when not, like
`git diff --exit-code`. `--json` prints the result as JSON. `--verbose` lists
every reason and every ignored change.

`--each <glob>` gives one verdict per matching file instead of one per app,
for example per test file or per Storybook story. It prints the files a change
reaches, one per line, and writes them as a JSON list to `each=` in
`$GITHUB_OUTPUT`:

```console
$ byakugan affected --base origin/main --each 'src/**/*.test.ts'
byakugan: 1 of 4 files
src/add.test.ts
```

The matched files replace the framework's routes as entries. byakugan walks
back from every changed fragment over every import that reaches it, so a
barrel still splits by export: a change to `Card` reaches the test that
imports `Card` from `./ui` and not the one that imports `Button` from it. A
change to a config entry, a test runner file (`vitest.config.*`,
`jest.config.*`, `playwright.config.*`, `vitest.setup.*`, `setupTests.*`), a
Storybook file in `.storybook/` or an input such as `package.json` reaches
every file. So does a Bun `bunfig.toml` in the directory of a matched file or
any directory above it, the files its `preload` and `[test] preload` name, and
what those files import ([limits](limits.md#bun-test-settings)). A deleted test
reaches nothing. Repeat `--each` for more globs.

`--workspace` runs `affected` (or `hash`) once per app in the workspace at
`-C`, which defaults to the current directory:

```console
$ byakugan affected --workspace --base origin/main
apps/docs  unaffected
apps/web   affected    source: packages/ui/src/cx.ts#cx changed
```

byakugan reads the workspace list from `package.json` or
`pnpm-workspace.yaml`. With an `nx.json` in the root, it also finds every
`project.json`, and one with `"projectType": "application"` is an app even
without a `package.json`. A package counts as an app when byakugan detects a
framework or a Cloudflare Worker in it, when it has a `byakugan.json`, or when
it is not a library. A library is a package that another workspace package
lists in `dependencies`, `peerDependencies` or `optionalDependencies`, or lists
only in `devDependencies` and that has no `start` script. A server that an
end-to-end test package lists in `devDependencies` and starts with
`npm start` is an app. A framework in the dependencies of a library makes it
an app only when the framework's config file is there too, so a logging
package with `next` among its dependencies stays a library. `packages/ui` is none of these, so
it gets no verdict of its own; its changes show up in the apps that use it. An
API whose types the web app imports (Hono RPC) is a dependency of the web app,
so give it a `byakugan.json` to get a verdict. An app whose graph fails, for
example over an invalid `byakugan.json`, counts as affected. With
`--workspace`, `--manifest` and `--base-manifest` name directories that hold
one manifest per app. An app with no manifest in an existing base directory,
such as a package added since the base, counts as affected and new, not as an
error. A file that several apps reach is parsed once per run.
On a synthetic workspace of 8 apps over one 6,000-module package, that took a
run from 34 s to 8 s. A stylesheet that several apps compile with the same
Tailwind configs, such as packages whose Storybook builds in one host package
(`tailwindDir`), is compiled once per run too, on each side of the comparison.

## `byakugan compare <base> <fresh>`

Compares two build outputs, such as two `.next` directories, and exits with 1
when they differ. It leaves out what changes between any two builds of the
same code: the build ID, the server action and preview mode secrets, the
checkout path Next.js records, and in Next.js output the caches and traces.
Source maps embed the
source, so a comment or formatting edit changes them. `compare` skips `.map`
files unless you pass `--maps`.

This is how you check byakugan itself. When `affected --strict` says
unaffected, a build of the change should match a build of the base. The
default `behavior` mode allows the builds to differ in code nothing runs. On [bobr](https://github.com/IShotTheSheriff/bobr), a Next.js 16
monorepo built with Turbopack, two builds of one commit matched. A Prettier run
over 14 used files with other settings matched too, apart from source maps. A
change to a function the app uses gave 8 different files.

Next.js gives every server action a new ID on each build unless
`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is set to the same value for both
builds. `compare` does not strip those IDs. On Next.js 16.4 with one server
action, two builds of one commit differed in 9 files with Turbopack and 7
with webpack, all of them action IDs and hashes. With the key fixed, both
bundlers gave builds that match.

## `byakugan why <target>`

Prints the shortest import chain from an entry to a file (`src/lib/utils.ts`),
an export (`src/lib/utils.ts#formatDate`), a package file
(`npm:lodash/partition.js`) or a package (`lodash`).

## `--explain <file>`

`graph`, `hash` and `affected` take `--explain <file>`. The command prints
what it always prints and also writes the whole graph to `<file>` as JSON.
Without the option nothing is written, and the fingerprint and the verdict are
the same either way. With `--workspace`, `<file>` names a directory that gets
one file per app.

```console
$ byakugan affected --base origin/main -C apps/web --explain web.explain.json
```

A manifest holds one hash per fragment, which is all a comparison needs. The
explain file holds every node of the graph and every edge between them, so a
viewer can draw why a fragment is used without the repository at hand. On a
Next.js app of 734 files it is 1.1 MB and adds about 30 ms to a 0.7 s run.

| Field | What it holds |
| --- | --- |
| `version`, `byakugan`, `app`, `framework`, `mode`, `fingerprint` | The run: format version (1), tool version, app directory, framework, mode, fingerprint |
| `files` | Every file a node or fragment names: `key` (root-relative path, or `npm:<package>/<path>`) and `package` for files in `node_modules` |
| `nodes` | Graph nodes: `kind`, `file` (index into `files`), `name`, and `parent` |
| `roots` | Indexes of the nodes nothing reached: every entry, then every input. An app has many |
| `edges` | `[from, to]` pairs of node indexes: `from` asks for `to`. Every edge, not only the shortest chains |
| `fragments` | The live fragments under the keys a manifest uses: `key`, `hash`, `file`, `line` and `via`, the nodes that make each one live |
| `affected` | Only with `affected`: `affected`, `base`, `ignored` and `reasons`, each with its `chain` of node indexes from a root to the change |
| `warnings` | The run's warnings |

A node's `kind` is `entry`, `input`, `module` (the file runs), `export`,
`binding` (a declaration or an import binding in a file), `type-export`,
`type-binding` or `pattern` (a computed `import()`). A binding that comes from
an import has `source`, the specifier it imports from.

The graph is not a tree: a node can have several importers and an app has
several entries. `parent` is the node that reached a node first, so following
it from any node leads to a root by the shortest chain, the one `why` and
`affected` print. Use `parent` to draw a tree and `edges` to list every other
way in.

`line` is the first line of a declaration, counted from 1. Only declarations
in project files have it. Paths are relative to the repository root, so a file
written in CI reads the same on a laptop.

## `byakugan view [<file> | <pull request>]`

Opens a file written with `--explain` as a tree in the browser.

```console
$ byakugan affected --base origin/main -C apps/web --explain web.json
$ byakugan view web.json
byakugan: viewing web.json at http://127.0.0.1:4319/
```

### A pull request's run

`byakugan view <pull request>` takes a number (`128`) or an address, or a
workflow run address, and downloads the explain files CI uploaded as the
`byakugan-explain` artifact (docs/ci.md, "Keep the graph of a run as an
artifact"). It needs [gh](https://cli.github.com) logged in, and asks gh for
the newest run of the pull request's last commit that has the artifact.

```console
$ byakugan view https://github.com/acme/shop/pull/128
downloading "byakugan-explain" from run 46613557478 of pull request 128
byakugan: viewing tmp/byakugan/pr-128-run-46613557478 at http://127.0.0.1:4319/?run=pr-128-run-46613557478
```

Each run goes to its own directory under `tmp/byakugan` at the repository
root, with `byakugan-run.json` saying where it came from, and the page links
back to the pull request and the run. A run downloaded before is not
downloaded again. `byakugan view` with no argument lists every saved run and
its apps, each marked `affected` with its count of changes, or `unaffected`,
affected apps first. The verdicts are read from the files once and kept in
`byakugan-verdicts.json` beside them. A directory you fill yourself with `--explain tmp/byakugan/<name>`
shows up in the list too. `tmp/byakugan` holds a `.gitignore` of its own, so
git ignores it. `--artifact <name>` reads an artifact with another name.

The server listens on this machine only and runs until Ctrl+C. It reads the
file again on every reload, so run the command that writes it once more and
refresh the page. `--port <number>` picks another port, and `--port 0` a free
one.

The tree starts at the app. Its branches are the changes (after `affected`),
then every entry, then the inputs. Each step down is one node of the graph: a
file that runs, an export, an import binding or a declaration. The card in the
middle is where you are, its branches are on the right, and the next level
shows beside the branch you point at.

- Colour means a change. An amber card lies on the way to one, an amber `Δ2`
  counts the changes at or below it, and the wires that lead to a change are
  dashed amber. Every other card is grey. From the root, follow the amber to
  see which entry a change reaches. Enter on a change in the list jumps to the
  changed declaration.
- The changes list also shows, dashed and grey, the files the run changed that
  the app does not use. They explain an `unaffected` verdict.
- Most nodes have a single branch. Such a run of nodes is one card that says
  `→ 4 steps → <where it ends>`, and Enter goes to its end. Going up skips the
  same steps, and the breadcrumbs leave them out. Search still finds them.
- A blue `↘3` means three nodes ask for this one. The tree shows it under the
  first. The `importers` button on its card lists all of them.
- Arrow keys or `h` `j` `k` `l` move, `/` searches files, exports and changes.

The page is one HTML file with no dependencies and loads nothing from the
network. It also opens without the server: when it finds no file, it asks for
one.

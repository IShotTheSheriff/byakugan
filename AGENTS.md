# byakugan

Builds the graph of code an app uses (files, exports, single declarations,
npm package files) and turns it into a fingerprint and an "affected" check.
README.md is the overview. docs/how-it-works.md explains the model and
docs/limits.md its limits; read both first.

## Layout

- `src/parse.ts`: oxc AST to a `ModuleInfo`. ESM modules become fragments
  (declarations, import bindings, export specifiers, `export *`, side effects
  including bare imports, `<types>` for `declare global` and `declare module`)
  with the names each declaration refers to, plus computed `import()` patterns
  (`contexts`) and file paths in code (`paths`). CommonJS, assets, MDX and files
  with parse errors are `opaque` and hashed whole. Fragment text comes from
  `canonicalText`, a serialization of the fragment's syntax tree without
  positions, `raw` spellings and parentheses, so formatting never counts.
  Comments that `isSignificant` keeps sit before the node after them.
  Significant comments outside every fragment join `<module>`. Files in
  `node_modules` keep their raw text.
  `eagerOf` reads what top-level code does outside function bodies. An
  initializer with a call that `isPure` does not clear joins `<module>` as
  `x runs on definition`. A local function passed to a built-in that calls it
  (`[1].map(f)`) is read through `mayCall`. Each eager reference to a `const`, `let` or class
  adds an `order:` note to the fragment text, so moving a declaration past
  its reader counts.
- `src/graph.ts`: the walk. Node ids are `M` (module runs), `S` (export used),
  `D` (local binding used), `I` (input), and `T` and `Y`, an export or binding
  reached only through types (`import type`, `typeof x` in a type). `T` and `Y`
  never run a module and count packages as `npm:<pkg>#<types>`. `parents`
  records the first node that reached each id, which `why` and `affected`
  print. `reachedFrom` and `fragmentVias` record every node, for `--each`. Two fragments exist only in the graph, not in `moduleFragments`:
  `<imports>` (the ordered effectful imports of a project module) and `<raw>`
  (the whole text of a JS file imported with `?raw` or `?url`). Git mode
  checks them separately. In `strict` mode, in a Next.js app, `useClientReferences`
  marks every export of a `'use client'` module that a server module imports,
  because Next.js ships such a module whole.
- Modes: `behavior` (default) counts code the app can run, `strict` also counts
  code the bundler ships that nothing runs. A rule that exists only to match
  build output byte for byte belongs behind `project.config.mode === 'strict'`.
- `src/resolve.ts`: oxc-resolver with browser, node and (Next.js) `react-server`
  condition sets, `modularizeImports`, `sideEffects`, and a `style` condition
  set for package stylesheets. React Native adds a `react-native` set and
  returns every platform variant (`Button.ios.tsx`) of a resolved file, in any
  code extension. `variantStems` go into `graph.patterns.shadowed`, so git
  mode counts a deleted variant.
- `.vue`, `.svelte` and `.astro` files load through `componentParts` and
  `componentModule` in parse.ts: opaque, hashed whole, with their scripts'
  imports listed by imported name in `imports`. A script that does not parse
  still lists the imports `SCRIPT_IMPORT` finds in its text.
- A string such as `'~/assets/main.css'` is an `alias` path: graph.ts resolves
  it like an import, or records the alias targets in `patterns.missing`.
- `src/tailwind.ts`, `src/tailwind-worker.ts`: runs the project's Tailwind in a
  child process and hashes the CSS it generates (`<root>.css#<tailwind>`).
- `src/project.ts`: `loadProject`, which detects the framework, asks its
  definition for entries, inputs and tracked packages, adds the add-ons and
  what config files name, and reads the tsconfig chain. A definition's
  `generated` and `virtual` merge into the config's, and its `aliases` (`$lib`,
  Nuxt's `~`) become `project.aliases`.
- `src/frameworks/`: one file per framework (`next.ts`, `vite.ts`,
  `react-router.ts`, `nuxt.ts`, `sveltekit.ts`, `astro.ts`,
  `react-native.ts`, `none.ts`), each exporting a `FrameworkDefinition`
  (`types.ts`). `index.ts` holds `FRAMEWORK_DEFINITIONS`, the order of
  `byakugan.json`'s `framework` values, and `DETECTION_ORDER`, which
  `loadProject` tries top to bottom. `setup()` returns the entries, entry and
  input globs and tracked packages; the other fields (resolver conditions,
  platforms, inlined env globs, `provides`, `clientReferences`,
  `inlinesCssImports`, `envModules`) are read by graph.ts, and the
  `detect.configs` names by workspace.ts. `addons.ts` holds what applies in
  every framework: `PLATFORM_ENTRIES` (Vercel `api/`, root `middleware` and
  `proxy`, `vercel.ts`, Netlify), `PLUGIN_ENTRIES`
  (next-intl, Sentry, HonoX, by dependency), `wrangler()` (with Cloudflare
  Pages `functions/`), `vercel()` (`proxy.entrypoint`, `builds` and
  `includeFiles` from `vercel.json` or `vercel.ts`) and `netlify()` (function
  directories from `netlify.toml`). `optionStrings` (options.ts) reads the
  strings under a named option from a config's syntax tree. Module paths in configs, extension optional, go through
  `moduleAt` (types.ts): `modulesNamedInNextConfig` (next.ts),
  `modulesNamedInViteConfig` (`build.ssr`, `input`, `lib.entry`, vite.ts) and
  `modulesNamedInNitroConfig` (server handlers and plugins in nuxt.config and
  nitro.config, nuxt.ts). `bunRunSetup` in project.ts reads the `bunfig.toml`
  preloads `bun run` loads.
- `src/workspace.ts`: the apps of a workspace for `--workspace`. The CLI gives
  every app's graph one `ModuleCache` (graph.ts), keyed by parse options and
  path, so a shared file is parsed once. Graphs must not change a `ModuleInfo`.
  Graphs with one `ModuleCache` also share Tailwind results per root
  (`UsageGraph.runTailwind`), keyed by everything in the request that changes
  the compile. Graphs must not change a `TailwindResult` either.
- `src/select.ts`: `--each`, the files that a change reaches, found by walking
  `reachedFrom` back from each reason to the roots. Against a manifest it
  compares `eachFingerprints` instead, one hash per matched file over the
  fragments that file reaches, since a fragment that left the graph gives the
  walk nowhere to start. A fragment that is not live starts from every node in
  `reason.wantedBy`, not only the end of its chain. Git mode's `entryReasons`
  (a dropped import of a module that still runs through another import) leave
  the app unaffected and feed only `--each`. `bunTestSetup` adds Bun's
  `bunfig.toml` files (inputs) and their preload files (shared entries);
  `src/bunfig.ts` reads only the `preload` keys and `[serve.static] plugins`
  and returns an error for anything else it cannot parse. Such an error, or a preload that does not
  resolve, lands in `project.eachBlind`, and then `--each` reaches every file.
- `src/compare.ts`: `byakugan compare`, two build outputs without per-build
  noise.
- `src/affected.ts`: git mode (fragments of base vs working tree, lockfile diff,
  deleted files matched against `graph.patterns`, Tailwind rerun with base
  contents) and manifest mode.
- `src/report.ts`: text, JSON, Mermaid, DOT and `why` output. The CLI prints
  chains in JSON through `describeNode`, never as raw node ids.
- `src/explain.ts`: `--explain <file>`, the whole graph as one JSON file for
  a viewer: `files`, `nodes` with a `parent` each, `roots` (entries and
  inputs), every edge from `reachedFrom`, the live fragments and, with
  `affected`, the reasons with their chains. It runs only with the option and
  must not change a fingerprint or a verdict. Nodes are indexes and paths are
  file keys, never absolute. Names the walk asked for and never entered
  (locals, globals) stay out unless a reason names one. A change to the shape
  bumps `EXPLAIN_VERSION`; docs/commands.md has the field table.
- `src/runs.ts`: `byakugan view <pull request>`. Asks gh for the newest run
  of the pull request's head commit with the `byakugan-explain` artifact and
  downloads it into `tmp/byakugan/<id>` with a `byakugan-run.json`. gh runs
  without a shell, and tests pass a fake `Gh`. `listRuns` and `runFile` are
  the only way the server finds a saved file: a request names a run and a
  file from that list, never a path. `listRuns(root, { verdicts: true })`
  adds each file's verdict for the list page, cached by size and mtime in
  `byakugan-verdicts.json`, because the files reach tens of MB.
- `src/view.ts`, `viewer/index.html`: `byakugan view`, a server on
  127.0.0.1 for one explain file or the saved runs, and the page that draws
  it. The page is one
  file with inline CSS and JavaScript, no build step and no dependency, and
  it ships in the npm package. Its look copies the thread tree of Kimiko
  (`web/src/tree.tsx` and the `.tree-*` rules there): keep the two alike,
  except colour, which here belongs to changes only (amber on the way to
  one, grey elsewhere).
  `build()` turns the file into view nodes, `layout()` places the focus card,
  its branches and the peek column, and the rest is springs and input. Every
  string from the file is written with `textContent`, never as HTML, and the
  page loads nothing from another origin; test/view.test.ts checks both and
  runs `build()` in `node:vm`. A new `EXPLAIN_VERSION` needs the page's
  version check changed too.
- `src/cli.ts`: argument parsing and the commands. A usage mistake throws
  `UsageError` with a `hint`, and the last lines of the file print every error
  as `byakugan: error: …` plus `hint:` and `help:`, or as JSON with `--json`.
  `--then` splits the arguments into commands that run one after another and
  share `runCache`, the `ModuleCache` of the process. `--output` swaps
  `console.log` for one command, so print results with `console.log` only.
- `src/help.ts`: `OPTIONS` and `COMMANDS`, the one source for `--help`, for
  the check that an option belongs to its command, and for "did you mean".
- `src/doctor.ts`: `byakugan doctor`. `RULES` sorts graph warnings into
  findings by matching their text, each with a severity, a cost and a fix.
- `src/ui.ts`: colors (`NO_COLOR`, `FORCE_COLOR`, TTY), `closest` and `wrap`.
  Formatters in report.ts build lines from parts, and `lines()` escapes each
  part before it paints it.
- `docs/`: user documentation. `docs/adopting.md` ships in the npm package,
  and `byakugan guide` prints it. `docs/examples/` lists cases of a change
  and its result, each row linked to the test that asserts it.
- `site/`: the website, static files on Vercel with no build step.
  `site/examples.html` is generated from `docs/examples/*.md` by
  `scripts/site-examples.ts` (`npm run site`). Do not edit it by hand.
  It is live at https://byakugan-phi.vercel.app, project `byakugan` in the
  Vercel team 0xventures, not connected to git. Deploy by hand from
  `site/`: `vercel deploy --prod --yes --scope 0xventures --token
  "$VERCEL_TOKEN"`, with the token from `~/.secrets/ishotthesheriff-vercel.env`.
- `src/fs.ts`: `readRegular` and `readText`, which read regular files only.
  `src/glob.ts`: `globMatcher` and `safeGlob`, linear-time matching and a
  crawler that stays inside the git root. A link into a directory the crawl
  already lists comes back as the link itself, which `markInput` hashes by its
  target. The crawl does not read a plain directory that `globUnder` says no
  pattern can match under.
- Fingerprints must not depend on the runtime. `parseSource` (parse.ts) uses
  oxc's raw transfer on Node and JSON on Bun, and test/cli.test.ts checks they
  agree. Built-in modules come from a fixed list in resolve.ts, since Bun's
  `isBuiltin` also names `undici` and `ws`.

## Rules

- A fragment id from `moduleFragments` must match the id the graph marks live.
  Git mode compares them; a mismatch silently reports "unaffected". For a
  fragment that changed but is not live, git mode asks
  `graph.wants(file, id, baseModule)`, so a new kind of fragment id needs a
  case there too.
- In `analyze`, build fragment text with `slice` or `span`, never
  `source.slice`, which would make comment and formatting edits count again. A new
  significant comment needs a "counts" row in the fragment text tests of
  `test/parse.test.ts`.
- When unsure, over-approximate: more live fragments cost a rebuild, fewer
  ship a stale app.
- Keys must not contain absolute paths or package versions. Fingerprints have
  to match across machines and pnpm store layouts.
- A file that leaves the graph when it is deleted needs a record that git mode
  can match it against: `project.entryPatterns` and `project.namedFiles` for
  entries, `graph.patterns` for pattern matches and paths in code. Without one,
  git mode reports the deletion as unaffected.
- Every file, glob and pattern comes from a pull request. Read files through
  `readText`/`readRegular`, match repository globs with `globMatcher` or
  `safeGlob` (not picomatch or tinyglobby directly), and keep reads inside
  `project.repo` (`inside()` in graph.ts). Text output goes through `safe()`.
  oxc-resolver reads `package.json` files itself, so resolve through
  `Resolver.resolve` or `resolveStyle`, which stat them first.
- Output keeps the same words with and without color. Paint through `Style`
  after `safe()`, never before, and never build an escape sequence from
  repository text. Marks such as `✔` appear only when `style.on`.
- A new warning in graph.ts needs a rule in `RULES` (doctor.ts) and a row in
  the table of docs/adopting.md, step 3. A new option needs an entry in
  `OPTIONS` and in the `options` of each command that takes it.
- A new framework is one file in `src/frameworks/`, added to
  `FRAMEWORK_DEFINITIONS` and `DETECTION_ORDER` (before any framework it
  builds on), plus the `framework` enum in `byakugan.schema.json` and
  docs/configuration.md. A new add-on, such as a hosting platform or a plugin
  that loads files by convention, goes into `addons.ts`. Either way, add paired
  tests (test/frameworks.test.ts or a file of its own), rows in
  `docs/examples/frameworks.md` (then `npm run site`), and a section in
  docs/frameworks.md or a line in docs/how-it-works.md, step 1. graph.ts asks
  the definition; it never compares `project.framework` with a name.
- A new `byakugan.json` field goes into `Config` and `checkConfig`
  (project.ts), `byakugan.schema.json` and the table in
  docs/configuration.md. test/config-schema.test.ts fails when the schema or
  the table misses a field of `Config`.
- The Tailwind worker builds both sides of a comparison the same way
  (`scanFiles` on contents, fresh compiler). `compiler.build` accumulates
  candidates, so never reuse a compiler across builds.

## Commands

```sh
npm test                       # node --test, TypeScript sources run directly
node --test test/graph.test.ts # one file
npm run typecheck
npm run build                  # dist/ for the published bin
node src/cli.ts graph -C test/fixtures/basic
```

Releases go through a `v*` tag; README.md, Releasing, has the steps.

Tests copy a fixture to a temp dir (`fixture()` in `test/helpers.ts`), or build
one from a file map (`app(files, { repo: true })`, `pkg()`), edit it,
and compare fingerprints or `affected` results. `test/temp.ts` removes those dirs
when the file ends; import it in a test file that uses `tmpdir()` without
`test/helpers.ts`. `test/tailwind.test.ts` links
the real `tailwindcss` (v4) and `tailwindcss3` devDependencies into its
fixtures. Every precision claim has a
paired test that fails if the tool gets too coarse and one that fails if it
gets too lax. Keep both when adding a case, and add the pair as rows to
the matching page in `docs/examples/`, then run `npm run site`.

`test/differential.test.ts` applies seeded random edits and fails when the
fingerprint moves while git mode says unaffected. It also bundles the project
with esbuild and runs it in `node:vm`, and fails when what the app logs, sets
or throws changes while the fingerprint or git mode misses it. That check does
not trust byakugan's own model, so a new hole shows up there first. Run more seeds with
`BYAKUGAN_SEEDS=1-2000 node --test test/differential.test.ts` after a change to
git mode, and add a new import form to `FILES` in `test/seeded.ts` when the
graph learns one.

`test/each.test.ts` does the same for `--each`: after seeded edits to a project
with eleven test files, it builds one project per matched file (that file plus
the config and runner entries `eachProject` keeps) and fails when that analysis
calls the file affected, in git mode or by its fingerprint, and `--each` does
not list it. It counts files `--each` lists that the single-file analysis
calls unaffected. Run it with `BYAKUGAN_SEEDS=1-1000` after a change to
`src/select.ts`.

`test/format.test.ts` takes the same project and edits, formats every `.ts`
and `.tsx` file with Prettier under options the seed picks, and fails when the
fingerprint moves or git mode says affected. Its header lists what it leaves
out on purpose. Run more seeds with `BYAKUGAN_SEEDS=1-1000` after a change to
`canonicalText`.

`test/tsc.test.ts` compares the resolver with `tsc --traceResolution` (one tsc
run per project) and fails when byakugan misses the file tsc picks, or its
runtime counterpart for a `.d.ts`. The rules are at the top of the file. Run
more random layouts with `BYAKUGAN_TSC_SEEDS=1-1000` after a change to
src/resolve.ts, and add a case there when the resolver learns a new form.

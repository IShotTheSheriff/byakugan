# Configuration

Everything is optional. Put a `byakugan.json` next to the app's `package.json`.
byakugan reads it from the directory it runs in (`-C <dir>`). The file does two
things:

- It fills in what byakugan cannot detect: entries outside the framework's
  conventions, files that a tool reads without an import, imports that a
  bundler plugin provides, and how Tailwind compiles the stylesheets.
- It makes a directory an app. `--workspace` gives a verdict to every package
  with a `byakugan.json`, even a library or a test package with no framework.
  A test package with `{ "entry": ["tests/**/*.spec.ts"] }` gets one verdict,
  and an edited spec counts.

An app that uses most fields:

```json
{
  "$schema": "https://unpkg.com/byakugan-cli/byakugan.schema.json",
  "entry": ["scripts/seed.ts"],
  "inputs": ["messages/*.json"],
  "packages": ["@sentry/nextjs"],
  "conditions": ["source"],
  "generated": ["src/generated/**"],
  "virtual": ["~icons/**"],
  "env": ["API_*"],
  "modularizeImports": {
    "my-icons": { "transform": "my-icons/icons/{{ kebabCase member }}" }
  }
}
```

| Field               | Meaning                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `entry`             | Extra entry globs, added to the detected ones. Every export of an entry counts as used.                         |
| `inputs`            | Extra globs hashed as whole files.                                                                              |
| `packages`          | Package names tracked by installed version, for tools that read your code without importing it. A listed package counts even when `package.json` does not declare it. |
| `framework`         | `next`, `vite`, `react-router`, `nuxt`, `sveltekit`, `astro`, `react-native` or `none`. Overrides detection; `none` disables framework entries. |
| `conditions`        | Export conditions tried first. Use `["source"]` when workspace packages point `exports` at `dist`.              |
| `modularizeImports` | Maps a named import of a package to a file, like the Next.js option. Merged over the built-in `lodash` rule. See below. |
| `jsxImportSource`   | Package that provides the JSX runtime. Defaults to `compilerOptions.jsxImportSource` from `tsconfig.json`, then `react`. |
| `generated`         | Git-ignored files the build generates, such as a Prisma client. Git mode skips its "ignored by git" reason for them. List the generator's inputs in `inputs`. |
| `virtual`           | Specifiers a bundler plugin provides (globs), such as `~icons/**` for unplugin-icons. They no longer count as unresolved. |
| `env`               | Environment variables whose values count when live code reads them (globs over names), such as `API_*`. Added to the ones the framework inlines: `NEXT_PUBLIC_*` in Next.js, `VITE_*` in Vite. |
| `mode`              | `behavior` (default) or `strict`. `--strict` on the command line sets `strict` for one run. See [Modes](commands.md#modes). |
| `tailwind`          | `false` skips Tailwind and the hash of the CSS it generates. For a graph that feeds a typecheck or unit tests, which never read that CSS. |
| `tailwindDir`       | Directory whose PostCSS and Tailwind configs compile the stylesheets, relative to the project. It must exist and stay inside the repository. Storybook in a host package compiles other packages' stylesheets with the host's configs. With `--workspace`, packages that compile one stylesheet this way share a single compile. |
| `postcssFromStylesheet` | `true` reads each stylesheet's PostCSS config from its own directory up to the repository root, as webpack's postcss-loader does. By default the project's own config counts, as in Next.js and Vite. |

## Globs

`entry`, `inputs` and `generated` are relative to the project directory, the
one that holds `byakugan.json`. byakugan rejects an absolute path there. A
pattern that starts with `!` takes files out of what the other patterns match:

```json
{ "inputs": ["messages/**/*.json", "!messages/drafts/**"] }
```

`virtual` and `env` match specifiers and variable names, not files.

## modularizeImports

Each key is a package name, and each value is an object with one field,
`transform`: the path a named import maps to. `{{member}}` stands for the
imported name, and `{{kebabCase member}}`, `{{camelCase member}}`,
`{{lowerCase member}}` and `{{upperCase member}}` change its case. With
`"my-icons": { "transform": "my-icons/icons/{{ kebabCase member }}" }`,
`import { ArrowLeft } from 'my-icons'` counts the file
`my-icons/icons/arrow-left`, not the whole barrel. Default and namespace
imports keep the barrel.

byakugan reads only `transform` as a string. The Next.js options
`preventFullImport` and `skipDefaultConversion`, and a `transform` given as a
map of names, have no effect here.

## Schema and errors

`byakugan.schema.json` in the npm package describes the file. With the
`"$schema"` line from the example, VS Code and other editors that read JSON
Schema complete field names and mark a wrong value or an unknown field as you
type. byakugan itself ignores `"$schema"`. To use the schema of the version you
have installed instead of the newest one, point `"$schema"` at
`node_modules/byakugan-cli/byakugan.schema.json`, relative to the
`byakugan.json`.

The file may hold comments and trailing commas, as `tsconfig.json` does.
byakugan rejects a `byakugan.json` that does not parse or has a field of the
wrong type, for example a string where a list belongs. It does not reject a
field it does not know, so a misspelled field name does nothing; the schema
catches it in the editor.

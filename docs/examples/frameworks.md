# Frameworks and workspaces

How byakugan finds entries and hidden inputs in each framework it detects, and how it picks the apps of a workspace. [frameworks.md](../frameworks.md) has the short version with results from real projects.

[All examples](README.md)

## Next.js `'use server'` files

Every export of a `'use server'` file counts, imported or not, because Next.js may register each one as a server action endpoint. A plain module next to it keeps per-export precision.

```ts
// app/actions.ts, which app/page.tsx imports save from
'use server';
export async function save() { return 'saved'; }
export async function remove() { return 'removed'; }

// app/lib.ts, which app/page.tsx imports formatPrice from
export const formatPrice = (n: number) => '$' + n;
export const formatTax = (n: number) => n * 0.23;
```

| Affected | Unaffected |
| --- | --- |
| Change `'removed'` to `'deleted'` in `remove`, an export nobody imports [next.test.ts:121](../../test/next.test.ts#L121) | Change `0.23` to `0.08` in `formatTax`, an export nobody imports [next.test.ts:121](../../test/next.test.ts#L121) |

## Next.js `'use client'` modules and `strict`

In `strict` mode every export of a `'use client'` module that a server component imports counts, because Next.js ships that module to the browser whole. `behavior` mode counts only the exports the app can run.

```tsx
// ui/widget.tsx
'use client';
export const Used = () => <b>used</b>;
export const Unused = () => <i>one</i>;

// app/page.tsx, a server component
import { Used } from '../ui/widget';
```

| Affected | Unaffected |
| --- | --- |
| Change `one` to `two` in `Unused` in `strict` mode [next.test.ts:155](../../test/next.test.ts#L155), [cli.test.ts:187](../../test/cli.test.ts#L187) | The same edit in `behavior` mode [next.test.ts:159](../../test/next.test.ts#L159), [cli.test.ts:194](../../test/cli.test.ts#L194) |

<details>
<summary>5 more cases</summary>

| Change | Result | Test |
| --- | --- | --- |
| Change the text of `Used` in `behavior` mode | affected | [next.test.ts:163](../../test/next.test.ts#L163) |
| Change `Unused`, with `strict` passed by the caller instead of byakugan.json | affected (strict) | [next.test.ts:170](../../test/next.test.ts#L170) |
| Change `Unused` when the page reaches `widget` through `ui/panel.tsx` and an `export *` barrel `ui/index.ts` | affected (strict) | [next.test.ts:181](../../test/next.test.ts#L181) |
| Change `Unused` when the page is itself `'use client'` | unaffected (strict) | [next.test.ts:191](../../test/next.test.ts#L191) |
| Change `Unused` with `framework: 'none'` | unaffected (strict) | [next.test.ts:195](../../test/next.test.ts#L195) |

</details>

Only an import from a server module into a client module triggers the rule. Client modules that import each other keep per-export precision.

## Next.js files reached without a static import

byakugan follows the files a Next.js app reads without an `import` statement. It reads computed `import()` calls, `fs` reads under `process.cwd()`, `new URL(..., import.meta.url)`, `localFont({ src })` paths and `url()` in stylesheets.

```tsx
// app/blog/[slug]/page.tsx
await readFile(join(process.cwd(), 'content', 'posts', `${slug}.md`), 'utf8');
```

| Affected | Unaffected |
| --- | --- |
| Add `content/posts/second.md`, with no code change [next.test.ts:226](../../test/next.test.ts#L226) | Edit `content/drafts/draft.md` [next.test.ts:226](../../test/next.test.ts#L226) |

<details>
<summary>8 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| The `readFile` above, plus ``import(`../../messages/${locale}.json`)`` in `app/[locale]/page.tsx`, `import('./locales/' + lang + '.js')` in `app/legacy/page.tsx`, `new Worker(new URL('./worker.ts', import.meta.url))` in `app/worker/page.tsx`, `localFont({ src: './fonts/brand.woff2' })` in `app/fonts.ts`, and `@import "style-only"` and `url("./bg.png"), url(/hero.png)` in `app/globals.css`. The project also holds `data/other.json`, `content/drafts/draft.md` and `app/fonts/spare.woff2` | Build the graph | `messages/en.json`, `messages/pl.json`, `app/legacy/locales/en.js#title`, `content/posts/first.md`, `app/fonts/brand.woff2`, `app/worker/worker.ts`, `npm:style-only/dist/style.css` and `app/bg.png` are live. `data/other.json`, `content/drafts/draft.md` and `app/fonts/spare.woff2` are not | [next.test.ts:96](../../test/next.test.ts#L96) |
| `return (await import(name)).default` in `app/computed/page.tsx` | Build the graph | warns `cannot follow an import with a computed specifier` | [next.test.ts:116](../../test/next.test.ts#L116) |
| same | Delete `messages/pl.json` | affected, reason `messages/pl.json`, detail names the computed import | [next.test.ts:209](../../test/next.test.ts#L209) |
| same | Add `data/more.json` | unaffected | [next.test.ts:218](../../test/next.test.ts#L218) |
| same | Add `messages/de.json` | affected | [next.test.ts:218](../../test/next.test.ts#L218) |
| same | Delete `content/posts/first.md` | affected, detail names the directory the code reads | [next.test.ts:226](../../test/next.test.ts#L226) |
| same | Delete `app/fonts/spare.woff2` | unaffected | [next.test.ts:248](../../test/next.test.ts#L248) |
| same | Delete `app/fonts/brand.woff2` | affected, detail says code refers to this path | [next.test.ts:248](../../test/next.test.ts#L248) |

</details>

`import(name)` gives byakugan no pattern to match, so it warns. [limits.md](../limits.md) covers computed imports, and `inputs` in byakugan.json can list the files by hand.

## Next.js entries and tracked packages

Next.js loads some files by name, and some packages appear only as strings in config files.

```ts
// next.config.ts
export default {
  turbopack: { rules: { '*.svg': { loaders: ['@svgr/webpack'], as: '*.js' } } },
};

// postcss.config.mjs
export default { plugins: { '@tailwindcss/postcss': {} } };
```

| Change | Result | Test |
| --- | --- | --- |
| Load the project | `app/global-not-found.tsx` and the next-intl config `i18n/request.ts` are entries | [next.test.ts:84](../../test/next.test.ts#L84) |
| Load the project | byakugan tracks `@svgr/webpack` and `@tailwindcss/postcss` by version | [next.test.ts:90](../../test/next.test.ts#L90) |
| Delete `app/global-not-found.tsx` | affected, reason `app/global-not-found.tsx`, detail says it was an entry | [next.test.ts:239](../../test/next.test.ts#L239) |

## Next.js middleware and proxy

`middleware` and `proxy` in the root or in `src/` are entries. With a suffix in `pageExtensions`, so are `proxy.page.ts`, `middleware.page.ts` and `instrumentation.page.ts`.

```js
// next.config.js
module.exports = { pageExtensions: ['page.tsx', 'page.ts'] };
```

| Affected | Unaffected |
| --- | --- |
| Edit `proxy.page.ts` or `src/proxy.page.ts` [next.test.ts:342](../../test/next.test.ts#L342) | The same edit without `pageExtensions` [next.test.ts:342](../../test/next.test.ts#L342) |
| Edit `middleware.ts`, `proxy.ts` or either one in `src/`, without `pageExtensions` [next.test.ts:338](../../test/next.test.ts#L338) | |

## Modules `next.config` names by path

Next.js loads `images.loaderFile`, `cacheHandler` and `cacheHandlers` by path, often through `require.resolve` and without an extension. A relative path in `next.config` that resolves to a module makes that module an entry.

```js
// next.config.js
module.exports = {
  images: { loader: 'custom', loaderFile: './image-loader.js' },
  cacheHandler: require.resolve('./cache-handler.mjs'),
  cacheHandlers: { remote: require.resolve('./remote-handler'), local: path.resolve(__dirname, './lib/local-handler') },
};
```

| Affected | Unaffected |
| --- | --- |
| Edit `remote-handler.ts`, `lib/local-handler/index.js`, `image-loader.js` or `cache-handler.mjs` [next.test.ts:289](../../test/next.test.ts#L289) | Edit `spare-handler.ts`, which the config does not name [next.test.ts:289](../../test/next.test.ts#L289) |
| Delete `remote-handler.ts` [next.test.ts:300](../../test/next.test.ts#L300) | `basePath: './nowhere'`, which names no file, adds no entry [next.test.ts:306](../../test/next.test.ts#L306) |

## Netlify functions

`netlify/functions`, `netlify/edge-functions` and `netlify/server/index.*` are entries in every project. `netlify.toml` can name other directories: `[functions] directory`, `[build] functions` and `[build] edge_functions`, relative to `[build] base`. In those, the entries are the files Netlify bundles: `<dir>/<name>.js`, `<dir>/<name>/index.js` and `<dir>/<name>/<name>.js`.

```toml
# netlify.toml
[functions]
  directory = "fns"
```

| Affected | Unaffected |
| --- | --- |
| Edit `fns/hello.js`, `fns/greet/index.ts` or `fns/named/named.mjs` [frameworks.test.ts:209](../../test/frameworks.test.ts#L209) | Edit `fns/lib/helper.js`, which nothing imports [frameworks.test.ts:224](../../test/frameworks.test.ts#L224) |

<details>
<summary>4 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `[build] edge_functions = "edge"` | Edit `edge/geo.ts` | affected | [frameworks.test.ts:218](../../test/frameworks.test.ts#L218) |
| `netlify.toml` names no function directory | Edit `fns/hello.js` | unaffected | [frameworks.test.ts:230](../../test/frameworks.test.ts#L230) |
| The config above | Delete `fns/hello.js` or `fns/named/named.mjs` | affected | [frameworks.test.ts:236](../../test/frameworks.test.ts#L236) |
| Any project | Edit `netlify/server/index.js` | affected | [frameworks.test.ts:244](../../test/frameworks.test.ts#L244) |

</details>

## Vite

Vite starts from the `<script type="module">` tags in `index.html`. byakugan reads the same tags, plus the stylesheets the page links and the pages that `rollupOptions.input` in `vite.config.ts` lists.

```ts
// src/App.tsx, which src/main.tsx imports
import { title } from './copy';

// src/copy.ts
export const title = 'Hello';
export const footer = 'Bye';
```

| Affected | Unaffected |
| --- | --- |
| Change `title` from `'Hello'` to `'Hi'` [vite.test.ts:35](../../test/vite.test.ts#L35) | Change `footer` from `'Bye'` to `'Ciao'` [vite.test.ts:35](../../test/vite.test.ts#L35) |

<details>
<summary>4 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `index.html` has `<script type="module" src="/src/main.tsx">`, and `main.tsx` imports `./App` and `./index.css` | Build the graph | entries `src/main.tsx` and `vite.config.ts`. `src/index.css`, `index.html` and `public/robots.txt` are live, `copy.ts#footer` is not | [vite.test.ts:22](../../test/vite.test.ts#L22) |
| `index.html` has `<link rel="stylesheet" href="/src/style.css">` | Edit `src/unlinked.css`, which no page links | unaffected | [resolution.test.ts:713](../../test/resolution.test.ts#L713) |
| same | Edit `src/style.css` | affected, reason `source:src/style.css` | [resolution.test.ts:713](../../test/resolution.test.ts#L713) |
| `rollupOptions.input` lists `index.html` and `admin/index.html`, and `drafts/index.html` also exists | Load the project | `src/admin.ts` from `admin/index.html` is an entry. `src/draft.ts` from `drafts/index.html` is not | [resolution.test.ts:731](../../test/resolution.test.ts#L731) |

</details>

## Vite `build.ssr`

`build.ssr` in `vite.config.ts` names the server entry, relative to the project root and with the extension optional.

```ts
// vite.config.ts
export default { build: { ssr: 'src/entry-server' } };
```

| Affected | Unaffected |
| --- | --- |
| Edit `src/entry-server.ts`, or `src/render.ts`, which it imports [frameworks.test.ts:411](../../test/frameworks.test.ts#L411) | The same string in app code, or `ssr: true`: edit `src/entry-server.ts` [frameworks.test.ts:426](../../test/frameworks.test.ts#L426) |
| Delete `src/entry-server.ts` [frameworks.test.ts:420](../../test/frameworks.test.ts#L420) | |

## Vite `input` and `lib.entry` without an extension

`rollupOptions.input`, `rolldownOptions.input` and `lib.entry` name entries, also under `environments`. The value can be a string, a list, an object, a variable of the same file or a `resolve()` call.

```ts
// vite.config.ts
export default { build: { rollupOptions: { input: 'src/top' } } };
```

| Affected | Unaffected |
| --- | --- |
| Edit or delete `src/top.ts`, or edit `src/shared.ts`, which it imports [frameworks.test.ts:463](../../test/frameworks.test.ts#L463) | Edit `src/spare.ts`, which the config does not name [frameworks.test.ts:463](../../test/frameworks.test.ts#L463) |
| | `optimizeDeps: { exclude: ['src/top'] }` instead: edit `src/top.ts` [frameworks.test.ts:480](../../test/frameworks.test.ts#L480) |

## Vercel middleware and `vercel.json`

Vercel runs a root `middleware` in any framework, so a root `middleware.*` or `proxy.*` is an entry in every project. `vercel.json` or `vercel.ts` can name more: `proxy.entrypoint` and `builds` are entries, `includeFiles` are inputs.

```json
{
  "proxy": { "entrypoint": "src/edge/proxy.ts" },
  "builds": [{ "src": "server/*.ts", "use": "@vercel/node", "config": { "includeFiles": ["templates/**"] } }]
}
```

| Affected | Unaffected |
| --- | --- |
| Edit or delete `src/edge/proxy.ts`, `server/index.ts` or `templates/mail/hello.txt` [frameworks.test.ts:513](../../test/frameworks.test.ts#L513) | Edit `notes/hello.txt`, which only a route names [frameworks.test.ts:513](../../test/frameworks.test.ts#L513) |
| Edit `middleware.ts` or `proxy.js` in the root, with no Vercel config [frameworks.test.ts:546](../../test/frameworks.test.ts#L546) | Edit `lib/middleware.ts`, which nothing imports [frameworks.test.ts:546](../../test/frameworks.test.ts#L546) |
| Edit `vercel.ts`, or a file it imports [frameworks.test.ts:538](../../test/frameworks.test.ts#L538) | No Vercel config: edit `src/edge/proxy.ts`, `server/index.ts` or `templates/mail/hello.txt` [frameworks.test.ts:530](../../test/frameworks.test.ts#L530) |

## Hono on Cloudflare Workers

The `main` field of the wrangler config is the entry, and the config and the `assets.directory` it names are inputs. byakugan tracks the `wrangler` version, since wrangler bundles the worker.

```jsonc
// wrangler.jsonc
{ "main": "src/worker.ts", "compatibility_date": "2026-01-01", "assets": { "directory": "./static" } }
```

| Affected | Unaffected |
| --- | --- |
| Change `compatibility_date` in `wrangler.jsonc` [hono.test.ts:50](../../test/hono.test.ts#L50) | Edit `README.md` [hono.test.ts:50](../../test/hono.test.ts#L50) |

<details>
<summary>2 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `src/worker.ts` imports `hono`, `cloudflare:workers`, `bun:sqlite` and `routes` from `./routes`, which also exports `unused` | Build the graph | entry `src/worker.ts`. `wrangler.jsonc`, `static/logo.svg`, `routes.ts#routes` and `npm:hono/index.js#Hono` are live, `routes.ts#unused` is not, `wrangler` is tracked | [hono.test.ts:36](../../test/hono.test.ts#L36) |
| same | Build the graph | `cloudflare:workers` and `bun:sqlite` are not reported as unresolved | [hono.test.ts:46](../../test/hono.test.ts#L46) |

</details>

## Cloudflare Pages Functions

A Pages project, one whose wrangler config sets `pages_build_output_dir` or has no `main`, routes requests to the files under `functions/`, so each of them is an entry, `_middleware.ts` included. The output directory is an input unless it is build output.

```jsonc
// wrangler.jsonc
{ "name": "pages", "pages_build_output_dir": "./public" }
```

| Affected | Unaffected |
| --- | --- |
| Edit `functions/api/hello.ts`, `functions/_middleware.ts` or `lib/greet.ts`, which the function imports [frameworks.test.ts:277](../../test/frameworks.test.ts#L277) | Edit `lib/spare.ts`, which nothing imports [frameworks.test.ts:286](../../test/frameworks.test.ts#L286) |
| Delete `functions/api/hello.ts` [frameworks.test.ts:292](../../test/frameworks.test.ts#L292) | A Worker with `main`: edit `functions/api/hello.ts` [frameworks.test.ts:298](../../test/frameworks.test.ts#L298) |

## Hono on Node.js

When `package.json` names no entry, byakugan takes `src/index.ts`, `src/server.ts` or `src/app.ts`. `serveStatic` puts its `root` directory and its `path` file in the graph.

```ts
// src/server.ts
export const app = new Hono()
  .use('*', cors())
  .use('/static/*', serveStatic({ root: './public' }))
  .get('/favicon.ico', serveStatic({ path: './assets/favicon.ico' }));
```

| Change | Result | Test |
| --- | --- | --- |
| Load the project | `src/server.ts` is the entry | [hono.test.ts:73](../../test/hono.test.ts#L73) |
| Build the graph | `public/site.css` and `assets/favicon.ico` are live, `assets/other.ico` is not | [hono.test.ts:78](../../test/hono.test.ts#L78) |
| Add `public/robots.txt` | affected | [hono.test.ts:78](../../test/hono.test.ts#L78) |

## Bun `preload` before `bun run`

`bun run` loads the files that the top-level `preload` and `[serve.static] plugins` of `bunfig.toml` name before the app, so they are entries. byakugan reads the `bunfig.toml` in the app directory and in every directory above it up to the workspace root, and each one is an input.

```toml
# bunfig.toml
preload = ["./src/setup.ts"]

[test]
preload = ["./src/test-setup.ts"]
```

| Affected | Unaffected |
| --- | --- |
| Edit `src/setup.ts`, or `src/log-level.ts`, which it imports [bunfig.test.ts:177](../../test/bunfig.test.ts#L177) | Edit `src/test-setup.ts`, which only `[test] preload` names [bunfig.test.ts:195](../../test/bunfig.test.ts#L195) |
| Edit or delete `bunfig.toml`, or delete `src/setup.ts` [bunfig.test.ts:186](../../test/bunfig.test.ts#L186) | No `bunfig.toml`: edit `src/setup.ts` [bunfig.test.ts:201](../../test/bunfig.test.ts#L201) |

## HonoX and `import.meta.glob`

HonoX's entries are `app/server.ts`, `app/client.ts`, the files under `app/routes/` and the client inputs `vite.config.ts` names. HonoX finds routes with `import.meta.glob`, and byakugan follows that call in any file, negative patterns included.

```ts
// app/server.ts
export default import.meta.glob(['/app/pages/*.ts', '!/app/pages/_draft.ts'], { eager: true });
```

| Change | Result | Test |
| --- | --- | --- |
| Build the graph | `app/pages/home.ts#title` is live, `app/pages/_draft.ts#title` is not | [hono.test.ts:110](../../test/hono.test.ts#L110) |

<details>
<summary>3 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `vite.config.ts` has `client: { input: ['/app/client.ts', '/app/style.css'] }` | Load the project | `app/server.ts`, `app/client.ts`, `app/routes/index.tsx` and `app/style.css` are entries | [hono.test.ts:104](../../test/hono.test.ts#L104) |
| same | Delete `app/pages/home.ts` | affected, reason `app/pages/home.ts`, detail names the computed import | [hono.test.ts:116](../../test/hono.test.ts#L116) |
| same | Delete `app/routes/index.tsx` | affected, reason `app/routes/index.tsx`, detail says it was an entry | [hono.test.ts:116](../../test/hono.test.ts#L116) |

</details>

## Hono RPC across two apps

A Hono RPC client imports only the server's type, and byakugan follows `import type` through types alone. The client gets the routes, the handlers and the helpers whose return values shape a response, but not the server's bootstrap code or the packages only that code imports.

```ts
// apps/api/src/index.ts
import 'dotenv/config';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { products } from './products';
const app = new Hono().route('/products', products);
export type AppType = typeof app;
serve({ fetch: app.fetch, port: 3001 });

// apps/api/src/products.ts
import { z } from 'zod';
import { listProducts } from './db';
export const products = new Hono().get('/', c => c.json(listProducts(z.string())));

// apps/api/src/db.ts
export const listProducts = (schema: unknown) => [{ id: '1', schema }];
export const resetDatabase = () => 'reset';

// apps/web/src/main.ts
import { hc } from 'hono/client';
import type { AppType } from '@acme/api';
export const client = hc<AppType>('/');
```

| Affected | Unaffected |
| --- | --- |
| Change `id: '1'` to `id: 1` in `listProducts`. `apps/web` affected [hono.test.ts:193](../../test/hono.test.ts#L193) | Change the port to 3002, drop `import 'dotenv/config'`, bump `@hono/node-server` in the lockfile and edit `resetDatabase`, all at once. `apps/web` unaffected [hono.test.ts:193](../../test/hono.test.ts#L193) |

<details>
<summary>4 more cases</summary>

| Change | Result | Test |
| --- | --- | --- |
| Build the graph for `apps/web` | `index.ts#AppType`, `products.ts#products` and `npm:zod#<types>` are live. `index.ts#<module>`, `db.ts#resetDatabase` and anything from `@hono/node-server` or `dotenv` are not | [hono.test.ts:181](../../test/hono.test.ts#L181) |
| Bump `zod` in the lockfile | `apps/web` affected, reasons exactly `['zod']` | [hono.test.ts:193](../../test/hono.test.ts#L193) |
| Drop `import 'dotenv/config'` | `apps/api` affected | [hono.test.ts:207](../../test/hono.test.ts#L207) |
| Bump `@hono/node-server` in the lockfile | `apps/api` affected | [hono.test.ts:207](../../test/hono.test.ts#L207) |

</details>

The `listProducts` edit changes the inferred `AppType`, so the client counts it. byakugan runs no type checker, so a handler body edit counts even when the response type stays the same. [limits.md](../limits.md) covers this.

## SvelteKit

Routes, hooks and config files are entries, and `$lib` resolves before `svelte-kit sync` writes `.svelte-kit/tsconfig.json`. SvelteKit inlines every name imported from `$env/static/*`, so each one counts by value, whatever its prefix.

```ts
// src/routes/+page.server.ts
import { price } from '$lib/money';

// src/lib/money.ts
export const price = (n: number) => n * 2;
export const tax = (n: number) => n * 0.2;
```

| Affected | Unaffected |
| --- | --- |
| Edit `price` [frameworks.test.ts:55](../../test/frameworks.test.ts#L55) | Edit `tax` while `svelte-kit sync` has written the git-ignored `.svelte-kit/tsconfig.json` [frameworks.test.ts:55](../../test/frameworks.test.ts#L55) |

<details>
<summary>3 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `src/routes/+page.svelte` imports `page` from `$app/state` and `price` from `$lib/money` | Load the project | entries `src/hooks.server.ts`, `+page.server.ts`, `+page.svelte`, `svelte.config.js` and `vite.config.ts`. `src/app.html` is an input | [frameworks.test.ts:25](../../test/frameworks.test.ts#L25) |
| same, with an empty generated tsconfig | Build the graph | `money.ts#price` is live, `money.ts#tax` is not, `$app/state` is not unresolved | [frameworks.test.ts:33](../../test/frameworks.test.ts#L33) |
| `+page.svelte` imports `PUBLIC_SHOP` and `SECRET_KEY` from `$env/static/private` | Change `SECRET_KEY` from `a` to `b` in the environment | affected | [frameworks.test.ts:41](../../test/frameworks.test.ts#L41) |

</details>

## Nuxt

Pages, `app.vue`, auto-imported components and server routes are entries, and `~` and `#imports` resolve. A stylesheet that `css` in `nuxt.config.ts` names through `~` counts.

```vue
<!-- pages/index.vue -->
<script setup lang="ts">
import { price } from '~/utils/money';
import { useCart } from '#imports';
</script>
<!-- components/Card.vue exists, and no file imports it -->
```

| Change | Result | Test |
| --- | --- | --- |
| Build the graph | `app.vue`, `pages/index.vue`, `components/Card.vue`, `utils/money.ts#price` and `server/api/hello.ts#default` are live | [frameworks.test.ts:81](../../test/frameworks.test.ts#L81) |

<details>
<summary>4 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `nuxt.config.ts` has `css: ['~/assets/main.css']`, and `assets/other.css` exists | Build the graph | `assets/main.css` is live, `assets/other.css` is not | [frameworks.test.ts:91](../../test/frameworks.test.ts#L91) |
| same | Delete `assets/main.css` | affected | [frameworks.test.ts:91](../../test/frameworks.test.ts#L91) |
| `@nuxt/content` installed | Add `content/index.md` | `content/index.md` is live | [frameworks.test.ts:107](../../test/frameworks.test.ts#L107) |
| no `@nuxt/content` | Add `content/index.md` | `content/index.md` is not live | [frameworks.test.ts:107](../../test/frameworks.test.ts#L107) |

</details>

`components/Card.vue` counts with no page rendering it, because Nuxt imports components for you. [limits.md](../limits.md) lists this under single-file components, and each case runs twice, with `srcDir` set to `.` and to `app/`.

## Server handlers `nuxt.config` and `nitro.config` name

Nuxt `serverHandlers` and Nitro `handlers`, `plugins` and `errorHandler` (in `nitro.config.ts`, or under `nitro` in `nuxt.config.ts`) load a module by path, often outside `server/`, through `~`, `~~`, `@`, `@@` or `#server`, and without an extension. Such a module is an entry.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  serverHandlers: [{ route: '/hello', handler: '~~/handlers/hello' }],
});
```

| Affected | Unaffected |
| --- | --- |
| Edit `handlers/hello.ts` [frameworks.test.ts:363](../../test/frameworks.test.ts#L363) | Edit `handlers/spare.ts`, which the config does not name [frameworks.test.ts:386](../../test/frameworks.test.ts#L386) |
| Edit `handlers/reply.ts`, which the handler imports, or delete the handler [frameworks.test.ts:370](../../test/frameworks.test.ts#L370) | |

<details>
<summary>5 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| `handler: '~/handlers/app-hello'` in a Nuxt 4 app | Edit `app/handlers/app-hello.ts` | affected | [frameworks.test.ts:363](../../test/frameworks.test.ts#L363) |
| `nitro: { handlers: [{ handler: 'handlers/hello.ts' }] }` | Edit `handlers/hello.ts` | affected | [frameworks.test.ts:363](../../test/frameworks.test.ts#L363) |
| `nitro: { plugins: ['~~/lib/nitro-plugin'] }` | Edit `lib/nitro-plugin.ts` | affected | [frameworks.test.ts:363](../../test/frameworks.test.ts#L363) |
| `nitro: { errorHandler: './lib/error' }` | Edit `lib/error.ts` | affected | [frameworks.test.ts:363](../../test/frameworks.test.ts#L363) |
| `handlers` with `~/handlers/hello` in `nitro.config.ts` | Edit `handlers/hello.ts` | affected | [frameworks.test.ts:380](../../test/frameworks.test.ts#L380) |

</details>

## Astro

Files under `src/pages/` are entries, and a page's frontmatter imports keep per-export precision. Content files under `src/content/` count too.

```astro
---
// src/pages/index.astro
import Layout from '../layouts/Layout.astro';
import { getCollection } from 'astro:content';
import { title } from '../lib/site';
---
```

| Change | Result | Test |
| --- | --- | --- |
| Build the graph | `pages/index.astro`, `layouts/Layout.astro`, `lib/site.ts#title` and `src/content/posts/a.md` are live. `components/Unused.astro` and `lib/site.ts#unused` are not | [frameworks.test.ts:126](../../test/frameworks.test.ts#L126) |

## Astro live content config

Astro loads `src/live.config.ts` for live content collections, as it loads `src/content.config.ts`, so it is an entry.

| Affected | Unaffected |
| --- | --- |
| Edit `src/live.config.ts` [frameworks.test.ts:321](../../test/frameworks.test.ts#L321) | Edit `src/live.ts` or `live.config.ts` outside `src/` [frameworks.test.ts:327](../../test/frameworks.test.ts#L327) |

## React Router and Remix

In framework mode, byakugan makes every module `app/routes.ts` names an entry, along with `app/root.tsx` and the config files. A module in `app/` that no route names stays out.

```ts
// app/routes.ts
import { index, route } from '@react-router/dev/routes';
export default [index('routes/home.tsx'), route('about', 'pages/about.tsx')];
// app/pages/draft.tsx exists, but no route names it
```

| Affected | Unaffected |
| --- | --- |
| Edit `app/routes/home.tsx`, `app/pages/about.tsx` and `react-router.config.ts`. Reasons `source:app/pages/about.tsx#About`, `source:app/routes/home.tsx#Home` and `source:react-router.config.ts#default` [resolution.test.ts:320](../../test/resolution.test.ts#L320) | Edit `app/pages/draft.tsx` [resolution.test.ts:332](../../test/resolution.test.ts#L332) |

<details>
<summary>2 more cases</summary>

| Change | Result | Test |
| --- | --- | --- |
| Load the project | entries `app/pages/about.tsx`, `app/root.tsx`, `app/routes.ts`, `app/routes/home.tsx`, `react-router.config.ts` and `vite.config.ts` | [resolution.test.ts:305](../../test/resolution.test.ts#L305) |
| Load a Remix app with `@remix-run/dev`, `app/root.tsx`, `app/routes/_index.tsx` and `app/utils.ts` | framework `react-router`, entries `app/root.tsx`, `app/routes/_index.tsx` and `vite.config.ts`, not `app/utils.ts` | [resolution.test.ts:339](../../test/resolution.test.ts#L339) |

</details>

## Expo and React Native platform variants

One import of `../components/Button` brings in every platform variant, in any code extension. Metro picks `Button.ios.tsx` on iOS and `Button.android.tsx` on Android, and byakugan cannot know which build runs.

```ts
// app/index.tsx, an Expo Router entry
import { Button } from '../components/Button';
import { label } from '../lib/text';
// components/Button.tsx, Button.ios.tsx, Button.android.tsx
// lib/text.ts, lib/text.web.ts, lib/unused.ts
```

| Affected | Unaffected |
| --- | --- |
| Delete `Button.ios.tsx` [frameworks.test.ts:171](../../test/frameworks.test.ts#L171) | Delete `lib/unused.ts` [frameworks.test.ts:171](../../test/frameworks.test.ts#L171) |

<details>
<summary>3 more cases</summary>

| Change | Result | Test |
| --- | --- | --- |
| Build the graph | every variant of `Button` and of `text` is live, nothing from `lib/unused.ts` is | [frameworks.test.ts:150](../../test/frameworks.test.ts#L150) |
| Edit `Button.ios.tsx` | affected, reason `components/Button.ios.tsx#Button` | [frameworks.test.ts:158](../../test/frameworks.test.ts#L158) |
| Replace `Button.ios.tsx` with `Button.ios.js` next to `Button.tsx` | `Button.ios.js#Button` is live with the others | [frameworks.test.ts:164](../../test/frameworks.test.ts#L164) |

</details>

## Vue, Svelte and Astro components

byakugan hashes a `.vue`, `.svelte` or `.astro` file whole, so any edit to the file counts. The modules its scripts import keep per-export precision.

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { price } from './money';
</script>
```

```ts
// src/money.ts
export const price = (n: number) => n * 2;
export const tax = (n: number) => n * 0.2;
```

| Affected | Unaffected |
| --- | --- |
| Edit `price`. Reason `src/money.ts#price` [components.test.ts:64](../../test/components.test.ts#L64) | Edit `tax` [components.test.ts:70](../../test/components.test.ts#L70) |

<details>
<summary>9 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| The component also imports `Button` from the barrel `./ui`, which re-exports `Button` and `Card` | Edit `ui/Card.ts` | unaffected | [components.test.ts:75](../../test/components.test.ts#L75) |
| The template renders `price(2)` | Change `price(2)` to `price(3)` | affected | [components.test.ts:79](../../test/components.test.ts#L79) |
| Vue only. The template has `<img src="./logo.png" />` and `<Child />`, and `<style lang="scss">` has `@import './theme'` | Edit `src/logo.png`, `Child.vue` or `_theme.scss` | affected, each one | [components.test.ts:86](../../test/components.test.ts#L86) |
| same | Build the graph | `App.vue`, `Child.vue`, `money.ts#price`, `logo.png` and `_theme.scss` are live, `money.ts#tax` is not | [components.test.ts:92](../../test/components.test.ts#L92) |
| A script attribute holds a `>`, `generic="T extends Record<string, number>"` | Build the graph | `money.ts#price` is still live | [components.test.ts:103](../../test/components.test.ts#L103) |
| A `<script>` inside an HTML comment imports `price` | Build the graph | `money.ts#price` is not live | [components.test.ts:108](../../test/components.test.ts#L108) |
| A script with a syntax error imports `price` | Build the graph | `money.ts` is still live | [components.test.ts:113](../../test/components.test.ts#L113) |
| `srcset="./a.png 1x, ./b.png 2x"` and an unquoted `src=./c.png` | Build the graph | `a.png`, `b.png` and `c.png` are live | [components.test.ts:118](../../test/components.test.ts#L118) |
| A Vue script reads `import.meta.env.VITE_URL` | Change `VITE_URL` | affected | [components.test.ts:124](../../test/components.test.ts#L124) |

</details>

The headline pair and the first two rows run in git mode for Vue, Svelte and Astro alike. byakugan finds component blocks by reading text, so the attribute, comment and syntax error rows check markup that could fool it.

## Environment variables

A variable counts when the bundler inlines it and live code reads it, so `NEXT_PUBLIC_*` in Next.js, `VITE_*` in Vite and any `$env/static` name in SvelteKit. A server-only secret counts only when `env` in byakugan.json names it.

```ts
// lib/config.ts in a Next.js app. app/page.tsx imports only url.
export const url = process.env.NEXT_PUBLIC_URL;
export const unused = process.env.NEXT_PUBLIC_UNUSED;
export const secret = process.env.SECRET;
```

| Affected | Unaffected |
| --- | --- |
| Change `NEXT_PUBLIC_URL` from `https://a` to `https://b` [env.test.ts:55](../../test/env.test.ts#L55) | Change `NEXT_PUBLIC_UNUSED` and `SECRET` [env.test.ts:62](../../test/env.test.ts#L62) |

<details>
<summary>7 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| Code reads `process.env.API_URL`, byakugan.json has `"env": ["API_*"]` | Change `API_URL` | affected | [env.test.ts:69](../../test/env.test.ts#L69) |
| `lib/config.ts` above | Save a manifest with `NEXT_PUBLIC_URL=https://a`, then run with `https://b` | affected, reason `env:NEXT_PUBLIC_URL` | [env.test.ts:78](../../test/env.test.ts#L78) |
| Vite, `const env = import.meta.env` used whole | Change `VITE_A` | affected | [env.test.ts:86](../../test/env.test.ts#L86) |
| same | Change `SECRET_A` | unaffected | [env.test.ts:86](../../test/env.test.ts#L86) |
| `lib/config.ts` above | `summarize` the graph | env `{ read: ['NEXT_PUBLIC_URL'], counted: ['NEXT_PUBLIC_URL'] }` | [env.test.ts:98](../../test/env.test.ts#L98) |
| `process.env.NEXT_PUBLIC_A`, `process.env['B']`, `import.meta.env.VITE_C`, `const { D, E: e } = process.env` and `process.env?.F` | Parse | names `B`, `D`, `E`, `F`, `NEXT_PUBLIC_A`, `VITE_C` | [env.test.ts:34](../../test/env.test.ts#L34) |
| `process.env[k]` with a computed `k`, and `process.env` passed whole | Parse | no names | [env.test.ts:43](../../test/env.test.ts#L43) |

</details>

Git mode compares no values, since the base commit has no environment. A variable read by a computed name or from a config file needs an entry in `env`, and [limits.md](../limits.md) describes both cases.

## Which workspace packages are apps

`--workspace` runs byakugan once per app, and a package counts as a library when another package lists it in `dependencies`. A package listed only in `devDependencies` is an app when it has a `start` script.

```jsonc
// package.json
{ "workspaces": ["packages/*"] }

// packages/e2e/package.json
{ "devDependencies": { "server": "*", "tools": "*" } }
```

| Setup | Result | Test |
| --- | --- | --- |
| `e2e` lists only `server`, in `dependencies`, and `server` has `start` | apps `e2e` and `tools`, `server` is a library | [workspace.test.ts:33](../../test/workspace.test.ts#L33) |

<details>
<summary>8 more cases</summary>

| Setup | Result | Test |
| --- | --- | --- |
| `server` has a `start` script | apps `e2e` and `server` | [workspace.test.ts:23](../../test/workspace.test.ts#L23) |
| `server` has no `start` script | app `e2e` only | [workspace.test.ts:28](../../test/workspace.test.ts#L28) |
| `packages/logging` has `next` in `devDependencies` for its types, and `apps/web` depends on it | app `apps/web` only | [workspace.test.ts:52](../../test/workspace.test.ts#L52) |
| The same, plus `packages/logging/next.config.ts` | apps `apps/web` and `packages/logging` | [workspace.test.ts:56](../../test/workspace.test.ts#L56) |
| The same without the config file, but nothing depends on `logging` | apps `apps/web` and `packages/logging` | [workspace.test.ts:61](../../test/workspace.test.ts#L61) |
| Nx, `project.json` with `projectType: application` in `apps/api` and `library` in `libs/util` | app `apps/api` only | [workspace.test.ts:79](../../test/workspace.test.ts#L79) |
| The same, with a `byakugan.json` in `libs/util` | apps `apps/api` and `libs/util` | [workspace.test.ts:83](../../test/workspace.test.ts#L83) |
| `pnpm-workspace.yaml` in flow style, and in block style with a comment | both read as `['apps/*', 'packages/*']` | [workspace.test.ts:93](../../test/workspace.test.ts#L93) |

</details>

In the headline row, `tools` becomes an app because no package lists it any more. The rule is that no other package depends on it, which can catch a package you think of as a library.

## Framework detection in workspaces

byakugan detects an app's framework from the app's own `package.json`, or from the root one when the app has none. A root package can also complete an app that declares only part of a framework.

| Affected | Unaffected |
| --- | --- |
| Nx app `apps/web` with `project.json` and no `package.json`, root declares `vite` and `left-pad`. Bump `vite` in the root `package-lock.json`. Reason `dependency:vite` [resolution.test.ts:395](../../test/resolution.test.ts#L395) | The same app. Bump `left-pad` in the root `package-lock.json` [resolution.test.ts:395](../../test/resolution.test.ts#L395) |

<details>
<summary>5 more cases</summary>

| Setup | Change | Result | Test |
| --- | --- | --- | --- |
| Nx app `apps/web` above | Load the project | framework `vite`, packages `['vite']`, `public/logo.svg` is an input | [resolution.test.ts:386](../../test/resolution.test.ts#L386) |
| `apps/api` has its own `package.json`, root declares `vite` for vitest | Edit `apps/api/src/h.ts`, which the entry imports | framework `none`, entry `src/index.ts`, affected, reason `source:apps/api/src/h.ts#h` | [resolution.test.ts:821](../../test/resolution.test.ts#L821) |
| same | Edit `apps/api/src/unused.ts` | unaffected, root `typescript` still tracked | [resolution.test.ts:830](../../test/resolution.test.ts#L830) |
| `apps/web` declares only `react-router`, root declares `vite` and `@react-router/dev` | Edit `apps/web/app/root.tsx` | framework `react-router`, affected, reason `source:apps/web/app/root.tsx#Root` | [resolution.test.ts:858](../../test/resolution.test.ts#L858) |
| same | Edit `apps/web/app/unused.ts` | unaffected | [resolution.test.ts:865](../../test/resolution.test.ts#L865) |

</details>

A root `vite` devDependency does not turn a plain server app into a Vite app. It does complete a React Router app whose package declares only `react-router`.

## `--workspace` on the command line

```
packages/ui/src/cx.ts          library @acme/ui
apps/web/components/Hero.tsx   Next.js app that uses @acme/ui
apps/docs/src/index.ts         app that uses nothing from @acme/ui
```

| Affected | Unaffected |
| --- | --- |
| `apps/web`, after an unused export added to `packages/ui/src/cx.ts` and a text edit in `Hero.tsx` [cli.test.ts:116](../../test/cli.test.ts#L116) | `apps/docs`, after the same change. The library is not listed [cli.test.ts:116](../../test/cli.test.ts#L116) |

<details>
<summary>3 more cases</summary>

| Change | Result | Test |
| --- | --- | --- |
| No change | both apps unaffected, exit 0 | [cli.test.ts:131](../../test/cli.test.ts#L131) |
| Hash one manifest per app, then rename `'docs'` to `'handbook'` in `apps/docs/src/index.ts` | manifest mode, `apps/docs` affected, `apps/web` unaffected, exit 1 | [cli.test.ts:139](../../test/cli.test.ts#L139) |
| `apps/docs/byakugan.json` sets `"entry"` to a string, so its graph fails | `apps/docs` reported affected with `error:` | [cli.test.ts:151](../../test/cli.test.ts#L151) |

</details>

An app whose graph fails counts as affected, so a broken config never hides a change.

## One parse cache for all workspace apps

The CLI gives every app's graph one module cache, so byakugan parses a shared file once. The cache keys on parse options, so one app's compiler settings never leak into another's graph.

| Change | Result | Test |
| --- | --- | --- |
| Build two apps with a shared cache | each app's graph, fingerprint and warnings equal what it gets alone | [workspace.test.ts:118](../../test/workspace.test.ts#L118) |
| App `a` uses `jsx: react` and `verbatimModuleSyntax`, app `b` uses `react-jsx`, both import the same `ui` file | different live keys | [workspace.test.ts:131](../../test/workspace.test.ts#L131) |

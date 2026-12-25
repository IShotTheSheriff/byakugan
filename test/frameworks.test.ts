import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { affected, analyze, loadProject } from '../src/index.ts';
import { app, edit, write } from './helpers.ts';

const keysOf = (dir: string) => [...analyze({ cwd: dir }).live.keys()];

const sveltekit = {
  'package.json': { name: 'kit', private: true, type: 'module', devDependencies: { '@sveltejs/kit': '2.0.0', svelte: '5.0.0', vite: '6.0.0' } },
  '.gitignore': 'node_modules/\n.svelte-kit/\n',
  'svelte.config.js': 'export default { kit: {} };\n',
  'vite.config.ts': "import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit()] };\n",
  'tsconfig.json': { extends: './.svelte-kit/tsconfig.json' },
  '.svelte-kit/tsconfig.json': { compilerOptions: { paths: { $lib: ['../src/lib'], '$lib/*': ['../src/lib/*'] } } },
  'src/app.html': '<html>%sveltekit.body%</html>\n',
  'src/routes/+page.svelte': "<script lang=\"ts\">\n  import { page } from '$app/state';\n  import { price } from '$lib/money';\n  import { PUBLIC_SHOP, SECRET_KEY } from '$env/static/private';\n</script>\n\n<p>{price(2)} {page.url} {PUBLIC_SHOP} {SECRET_KEY}</p>\n",
  'src/routes/+page.server.ts': "import { price } from '$lib/money';\nexport const load = () => ({ total: price(3) });\n",
  'src/hooks.server.ts': 'export const handle = ({ event, resolve }: any) => resolve(event);\n',
  'src/lib/money.ts': 'export const price = (n: number) => n * 2;\nexport const tax = (n: number) => n * 0.2;\n',
};

describe('SvelteKit', () => {
  test('routes, hooks and configs are entries, app.html an input', () => {
    const project = loadProject({ cwd: app(sveltekit) });
    assert.equal(project.framework, 'sveltekit');
    const rel = (f: string) => f.slice(project.dir.length + 1);
    assert.deepEqual(project.entries.map(rel), ['src/hooks.server.ts', 'src/routes/+page.server.ts', 'src/routes/+page.svelte', 'svelte.config.js', 'vite.config.ts']);
    assert.ok(project.inputs.map(rel).includes('src/app.html'));
  });

  test('$lib resolves even before svelte-kit sync writes its tsconfig, and $app is no unresolved import', () => {
    const dir = app({ ...sveltekit, '.svelte-kit/tsconfig.json': '{}' });
    const graph = analyze({ cwd: dir });
    assert.ok(graph.isLive('src/lib/money.ts#price'));
    assert.ok(!graph.isLive('src/lib/money.ts#tax'));
    assert.deepEqual(graph.unresolved.filter(u => graph.isProjectImport(u)), []);
  });

  test('a value from $env/static counts, whatever its name', () => {
    const dir = app(sveltekit);
    const saved = process.env.SECRET_KEY;
    try {
      process.env.SECRET_KEY = 'a';
      const a = analyze({ cwd: dir }).fingerprint();
      process.env.SECRET_KEY = 'b';
      assert.notEqual(analyze({ cwd: dir }).fingerprint(), a);
    } finally {
      if (saved === undefined) delete process.env.SECRET_KEY;
      else process.env.SECRET_KEY = saved;
    }
  });

  test('git mode: a helper a route uses counts, an unused one and the generated tsconfig do not', () => {
    const changed = app(sveltekit, { repo: true });
    write(changed, 'src/lib/money.ts', 'export const price = (n: number) => n * 3;\nexport const tax = (n: number) => n * 0.2;\n');
    assert.equal(affected({ cwd: changed, base: 'main' }).affected, true);
    // svelte-kit sync writes the tsconfig after checkout; git ignores it.
    const { '.svelte-kit/tsconfig.json': generated, ...tracked } = sveltekit;
    const unused = app(tracked, { repo: true });
    write(unused, '.svelte-kit/tsconfig.json', JSON.stringify(generated));
    write(unused, 'src/lib/money.ts', 'export const price = (n: number) => n * 2;\nexport const tax = (n: number) => n * 0.3;\n');
    const result = affected({ cwd: unused, base: 'main' });
    assert.equal(result.affected, false, JSON.stringify(result.reasons));
  });
});

describe('Nuxt', () => {
  const nuxt = (src: string) => ({
    'package.json': { name: 'shop', private: true, type: 'module', dependencies: { nuxt: '4.0.0', vue: '3.5.0' } },
    'nuxt.config.ts': "export default defineNuxtConfig({ modules: [] });\n",
    [`${src}app.vue`]: '<template><NuxtPage /></template>\n',
    [`${src}pages/index.vue`]: "<script setup lang=\"ts\">\nimport { price } from '~/utils/money';\nimport { useCart } from '#imports';\n</script>\n<template><p>{{ price(2) }}</p></template>\n",
    [`${src}components/Card.vue`]: '<template><div>card</div></template>\n',
    [`${src}utils/money.ts`]: 'export const price = (n: number) => n * 2;\n',
    'server/api/hello.ts': "export default defineEventHandler(() => 'hi');\n",
  });

  for (const src of ['', 'app/']) {
    test(`pages, auto-imported components and server routes are entries (srcDir "${src || '.'}")`, () => {
      const dir = app(nuxt(src));
      const project = loadProject({ cwd: dir });
      assert.equal(project.framework, 'nuxt');
      const keys = keysOf(dir);
      for (const key of [`${src}app.vue`, `${src}pages/index.vue`, `${src}components/Card.vue`, `${src}utils/money.ts#price`, 'server/api/hello.ts#default']) assert.ok(keys.includes(key), key);
      const graph = analyze({ cwd: dir });
      assert.deepEqual(graph.unresolved.filter(u => graph.isProjectImport(u)), [], 'the ~ alias and #imports resolve');
    });

    test(`a stylesheet nuxt.config names through ~ counts, one it does not name does not (srcDir "${src || '.'}")`, () => {
      const files = {
        ...nuxt(src),
        'nuxt.config.ts': "export default defineNuxtConfig({ css: ['~/assets/main.css'] });\n",
        [`${src}assets/main.css`]: 'body { color: red; }\n',
        [`${src}assets/other.css`]: 'body { color: blue; }\n',
      };
      const keys = keysOf(app(files));
      assert.ok(keys.includes(`${src}assets/main.css`));
      assert.ok(!keys.includes(`${src}assets/other.css`));
      const dir = app(files, { repo: true });
      move(dir, `${src}assets/main.css`);
      assert.equal(affected({ cwd: dir, base: 'main' }).affected, true, 'deleting it counts');
    });
  }

  test('with @nuxt/content, files in content/ are inputs', () => {
    const files = nuxt('app/');
    const withContent = { ...files, 'package.json': { ...files['package.json'], dependencies: { nuxt: '4.0.0', vue: '3.5.0', '@nuxt/content': '3.0.0' } }, 'content/index.md': '# Hi\n' };
    assert.ok(keysOf(app(withContent)).includes('content/index.md'));
    assert.ok(!keysOf(app({ ...files, 'content/index.md': '# Hi\n' })).includes('content/index.md'));
  });
});

describe('Astro', () => {
  const astro = {
    'package.json': { name: 'site', private: true, type: 'module', dependencies: { astro: '5.0.0' } },
    'astro.config.mjs': "export default {};\n",
    'src/pages/index.astro': "---\nimport Layout from '../layouts/Layout.astro';\nimport { getCollection } from 'astro:content';\nimport { title } from '../lib/site';\n---\n<Layout>{title}</Layout>\n",
    'src/layouts/Layout.astro': '<html><slot /></html>\n',
    'src/lib/site.ts': "export const title = 'site';\nexport const unused = 1;\n",
    'src/components/Unused.astro': '<p>unused</p>\n',
    'src/content/posts/a.md': '# a\n',
  };

  test('pages are entries, the layout and helper they import count, an unused component does not', () => {
    const dir = app(astro);
    assert.equal(loadProject({ cwd: dir }).framework, 'astro');
    const keys = keysOf(dir);
    for (const key of ['src/pages/index.astro', 'src/layouts/Layout.astro', 'src/lib/site.ts#title', 'src/content/posts/a.md']) assert.ok(keys.includes(key), key);
    assert.ok(!keys.includes('src/components/Unused.astro'));
    assert.ok(!keys.includes('src/lib/site.ts#unused'));
  });
});

describe('React Native and Expo', () => {
  const expo = {
    'package.json': { name: 'mobile', private: true, main: 'expo-router/entry', dependencies: { expo: '53.0.0', 'expo-router': '5.0.0', 'react-native': '0.79.0' } },
    '.gitignore': 'node_modules/\n',
    'app.json': { expo: { name: 'mobile' } },
    'app/index.tsx': "import { Button } from '../components/Button';\nimport { label } from '../lib/text';\nexport default function Home() { return <Button title={label} />; }\n",
    'components/Button.tsx': "export const Button = (p: { title: string }) => 'default';\n",
    'components/Button.ios.tsx': "export const Button = (p: { title: string }) => 'ios';\n",
    'components/Button.android.tsx': "export const Button = (p: { title: string }) => 'android';\n",
    'lib/text.ts': "export const label = 'hi';\n",
    'lib/text.web.ts': "export const label = 'hi web';\n",
    'lib/unused.ts': "export const x = 1;\n",
  };

  test('Expo Router files are entries and every platform variant of an import counts', () => {
    const dir = app(expo);
    assert.equal(loadProject({ cwd: dir }).framework, 'react-native');
    const keys = keysOf(dir);
    for (const key of ['app/index.tsx#Home', 'components/Button.tsx#Button', 'components/Button.ios.tsx#Button', 'components/Button.android.tsx#Button', 'lib/text.ts#label', 'lib/text.web.ts#label']) assert.ok(keys.includes(key), key);
    assert.ok(!keys.some(k => k.startsWith('lib/unused.ts')));
  });

  test('git mode: an edit to the iOS variant counts', () => {
    const dir = app(expo, { repo: true });
    write(dir, 'components/Button.ios.tsx', "export const Button = (p: { title: string }) => 'ios!';\n");
    assert.deepEqual(affected({ cwd: dir, base: 'main' }).reasons.map(r => r.key), ['components/Button.ios.tsx#Button']);
  });

  test('a variant in another extension counts: Button.ios.js next to Button.tsx', () => {
    const { 'components/Button.ios.tsx': _, ...rest } = expo;
    const dir = app({ ...rest, 'components/Button.ios.js': "export const Button = () => 'ios js';\n" });
    const keys = keysOf(dir);
    for (const key of ['components/Button.ios.js#Button', 'components/Button.tsx#Button', 'components/Button.android.tsx#Button']) assert.ok(keys.includes(key), key);
  });

  test('git mode: deleting a platform variant counts, deleting an unused file does not', () => {
    const dir = app(expo, { repo: true });
    move(dir, 'components/Button.ios.tsx');
    assert.equal(affected({ cwd: dir, base: 'main' }).affected, true);
    const other = app(expo, { repo: true });
    move(other, 'lib/unused.ts');
    assert.equal(affected({ cwd: other, base: 'main' }).affected, false);
  });
});

/** Moves `path` out of the project, as a deletion git sees. */
const move = (dir: string, path: string) => {
  mkdirSync(join(dir, '..', 'moved'), { recursive: true });
  renameSync(join(dir, path), join(dir, '..', 'moved', path.replaceAll('/', '_')));
};

// Knip 6.48.0 and 6.50.0 (#2494) read the function directories netlify.toml names and netlify/server.
describe('Netlify functions', () => {
  const site = (toml: string) =>
    app(
      {
        'package.json': { name: 'site', private: true },
        '.gitignore': 'node_modules/\n',
        'netlify.toml': toml,
        'index.js': "console.log('site');\n",
        'fns/hello.js': "export default () => new Response('hello');\n",
        'fns/greet/index.ts': "export default () => new Response('greet');\n",
        'fns/named/named.mjs': "export default () => new Response('named');\n",
        'fns/lib/helper.js': "export const helper = () => 'helper';\n",
        'edge/geo.ts': "export default () => new Response('geo');\n",
        'netlify/server/index.js': "export default () => new Response('server');\n",
      },
      { repo: true }
    );
  const since = (dir: string) => affected({ cwd: dir, base: 'main' });
  const touch = (dir: string, path: string) => edit(dir, path, s => `${s}console.log('changed');\n`);

  for (const toml of ['[functions]\n  directory = "fns"\n', '[build]\n  functions = "./fns/"\n  edge_functions = "edge"\n', '[build]\nbase = "."\n[functions]\ndirectory = "fns"\n']) {
    test(`a function in the directory netlify.toml names counts: ${JSON.stringify(toml)}`, () => {
      for (const path of ['fns/hello.js', 'fns/greet/index.ts', 'fns/named/named.mjs']) {
        const dir = site(toml);
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
    });
  }

  test('an edge function in [build] edge_functions counts', () => {
    const dir = site('[build]\n  edge_functions = "edge"\n');
    touch(dir, 'edge/geo.ts');
    assert.equal(since(dir).affected, true);
  });

  test('a file in the directory that is no function and that nothing imports does not count', () => {
    const dir = site('[functions]\n  directory = "fns"\n');
    touch(dir, 'fns/lib/helper.js');
    assert.equal(since(dir).affected, false);
  });

  test('without the setting the directory does not count', () => {
    const dir = site('[build]\n  publish = "dist"\n');
    touch(dir, 'fns/hello.js');
    assert.equal(since(dir).affected, false);
  });

  test('deleting a function is affected', () => {
    for (const path of ['fns/hello.js', 'fns/named/named.mjs']) {
      const dir = site('[functions]\n  directory = "fns"\n');
      rmSync(join(dir, path));
      assert.equal(since(dir).affected, true, path);
    }
  });

  test('netlify/server/index.js counts', () => {
    const dir = site('');
    touch(dir, 'netlify/server/index.js');
    assert.equal(since(dir).affected, true);
  });
});

const since = (dir: string) => affected({ cwd: dir, base: 'main' });
const touch = (dir: string, path: string) => edit(dir, path, s => `${s}console.log('changed');\n`);

// Knip 6.52.0 (#2517) reads Cloudflare Pages functions/.
describe('Cloudflare Pages functions', () => {
  const pages = (config: Record<string, string>) =>
    app(
      {
        'package.json': { name: 'pages', private: true, type: 'module', devDependencies: { wrangler: '4.0.0' } },
        '.gitignore': 'node_modules/\n',
        ...config,
        'public/index.html': '<p>hi</p>\n',
        'functions/api/hello.ts': "import { greet } from '../../lib/greet';\nexport const onRequest = () => new Response(greet());\n",
        'functions/_middleware.ts': 'export const onRequest = (c: any) => c.next();\n',
        'lib/greet.ts': "export const greet = () => 'hello';\n",
        'lib/spare.ts': "export const spare = () => 'spare';\n",
      },
      { repo: true }
    );
  const configs = {
    'wrangler.jsonc': { 'wrangler.jsonc': '{ "name": "pages", "pages_build_output_dir": "./public" }\n' },
    'wrangler.toml': { 'wrangler.toml': 'name = "pages"\npages_build_output_dir = "./public"\n' },
    'no main': { 'wrangler.json': '{ "name": "pages", "compatibility_date": "2026-01-01" }\n' },
  };

  for (const [name, config] of Object.entries(configs)) {
    test(`a function, the middleware and what they import count (${name})`, () => {
      for (const path of ['functions/api/hello.ts', 'functions/_middleware.ts', 'lib/greet.ts']) {
        const dir = pages(config);
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
    });
  }

  test('a file nothing imports does not count', () => {
    const dir = pages(configs['wrangler.jsonc']);
    touch(dir, 'lib/spare.ts');
    assert.equal(since(dir).affected, false);
  });

  test('deleting a function is affected', () => {
    const dir = pages(configs['wrangler.toml']);
    move(dir, 'functions/api/hello.ts');
    assert.equal(since(dir).affected, true);
  });

  test('in a Worker with main, functions/ does not count', () => {
    const dir = pages({ 'wrangler.jsonc': '{ "name": "w", "main": "src/index.ts" }\n', 'src/index.ts': 'export default { fetch: () => new Response("w") };\n' });
    touch(dir, 'functions/api/hello.ts');
    assert.equal(since(dir).affected, false);
  });
});

// Knip 6.52.0 (#2531) reads Astro's src/live.config.ts.
describe('Astro live content config', () => {
  const site = () =>
    app(
      {
        'package.json': { name: 'site', private: true, type: 'module', dependencies: { astro: '5.0.0' } },
        '.gitignore': 'node_modules/\n',
        'astro.config.mjs': 'export default {};\n',
        'src/pages/index.astro': '<p>hi</p>\n',
        'src/live.config.ts': "export const collections = { posts: 'live' };\n",
        'src/live.ts': "export const live = 'not a config';\n",
        'live.config.ts': "export const collections = { posts: 'root' };\n",
      },
      { repo: true }
    );

  test('src/live.config.ts counts', () => {
    const dir = site();
    touch(dir, 'src/live.config.ts');
    assert.equal(since(dir).affected, true);
  });

  test('src/live.ts and a live.config.ts outside src/ do not count', () => {
    for (const path of ['src/live.ts', 'live.config.ts']) {
      const dir = site();
      touch(dir, path);
      assert.equal(since(dir).affected, false, path);
    }
  });
});

// Knip 6.54.0 (#2553, #2556) reads Nuxt serverHandlers and Nitro handlers, plugins and errorHandler.
describe('Nuxt and Nitro handlers named in the config', () => {
  const shop = (config: string, file = 'nuxt.config.ts') =>
    app(
      {
        'package.json': { name: 'shop', private: true, type: 'module', dependencies: { nuxt: '4.0.0', vue: '3.5.0' } },
        '.gitignore': 'node_modules/\n',
        [file]: config,
        'app/app.vue': '<template><NuxtPage /></template>\n',
        'handlers/hello.ts': "import { reply } from './reply';\nexport default defineEventHandler(() => reply());\n",
        'handlers/reply.ts': "export const reply = () => 'hi';\n",
        'handlers/spare.ts': "export default defineEventHandler(() => 'spare');\n",
        'app/handlers/app-hello.ts': "export default defineEventHandler(() => 'app');\n",
        'lib/nitro-plugin.ts': 'export default () => {};\n',
        'lib/error.ts': 'export default () => {};\n',
      },
      { repo: true }
    );
  const cases: Array<[string, string, string]> = [
    ['serverHandlers with ~~', "export default defineNuxtConfig({ serverHandlers: [{ route: '/hello', handler: '~~/handlers/hello' }] });\n", 'handlers/hello.ts'],
    ['serverHandlers with ~ (app/)', "export default defineNuxtConfig({ serverHandlers: [{ route: '/a', handler: '~/handlers/app-hello' }] });\n", 'app/handlers/app-hello.ts'],
    ['nitro.handlers, plain path', "export default defineNuxtConfig({ nitro: { handlers: [{ route: '/hello', handler: 'handlers/hello.ts' }] } });\n", 'handlers/hello.ts'],
    ['nitro.plugins', "export default defineNuxtConfig({ nitro: { plugins: ['~~/lib/nitro-plugin'] } });\n", 'lib/nitro-plugin.ts'],
    ['nitro.errorHandler', "export default defineNuxtConfig({ nitro: { errorHandler: './lib/error' } });\n", 'lib/error.ts'],
  ];

  for (const [name, config, path] of cases) {
    test(`a module the config names counts: ${name}`, () => {
      const dir = shop(config);
      touch(dir, path);
      assert.equal(since(dir).affected, true);
    });
  }

  test('what a handler imports counts, deleting the handler counts', () => {
    const config = cases[0][1];
    let dir = shop(config);
    touch(dir, 'handlers/reply.ts');
    assert.equal(since(dir).affected, true);
    dir = shop(config);
    move(dir, 'handlers/hello.ts');
    assert.equal(since(dir).affected, true);
  });

  test('nitro.config.ts names handlers too', () => {
    const dir = shop("export default defineNitroConfig({ handlers: [{ route: '/hello', handler: '~/handlers/hello' }] });\n", 'nitro.config.ts');
    touch(dir, 'handlers/hello.ts');
    assert.equal(since(dir).affected, true);
  });

  test('a handler in the same directory that the config does not name does not count', () => {
    const dir = shop(cases[0][1]);
    touch(dir, 'handlers/spare.ts');
    assert.equal(since(dir).affected, false);
  });
});

// Knip 6.52.0 (#2518) reads Vite build.ssr.
describe('Vite build.ssr', () => {
  const ssr = (config: string, extra: Record<string, string> = {}) =>
    app(
      {
        'package.json': { name: 'ssr', private: true, type: 'module', devDependencies: { vite: '7.0.0' } },
        '.gitignore': 'node_modules/\n',
        'index.html': '<script type="module" src="/src/main.ts"></script>\n',
        'vite.config.ts': config,
        'src/main.ts': "console.log('client');\n",
        'src/entry-server.ts': "import { render } from './render';\nexport { render };\n",
        'src/render.ts': "export const render = () => '<p>hi</p>';\n",
        ...extra,
      },
      { repo: true }
    );

  for (const value of ['src/entry-server', './src/entry-server', '/src/entry-server', 'src/entry-server.ts']) {
    test(`the SSR entry counts: ssr: '${value}'`, () => {
      for (const path of ['src/entry-server.ts', 'src/render.ts']) {
        const dir = ssr(`export default { build: { ssr: '${value}' } };\n`);
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
    });
  }

  test('deleting the SSR entry is affected', () => {
    const dir = ssr("export default { build: { ssr: 'src/entry-server' } };\n");
    move(dir, 'src/entry-server.ts');
    assert.equal(since(dir).affected, true);
  });

  test('the same string in app code, or no ssr option, does not make the file an entry', () => {
    let dir = ssr('export default {};\n', { 'src/main.ts': "const entry = 'src/entry-server';\nconsole.log(entry);\n" });
    touch(dir, 'src/entry-server.ts');
    assert.equal(since(dir).affected, false);
    dir = ssr('export default { build: { ssr: true } };\n');
    touch(dir, 'src/entry-server.ts');
    assert.equal(since(dir).affected, false);
  });
});

// Knip 6.56.0 reads `input` and build options under `environments` too.
describe('Vite inputs without an extension', () => {
  const vite = (config: string) =>
    app(
      {
        'package.json': { name: 'inputs', private: true, type: 'module', devDependencies: { vite: '8.0.0' } },
        '.gitignore': 'node_modules/\n',
        'index.html': '<script type="module" src="/src/main.ts"></script>\n',
        'vite.config.ts': config,
        'src/main.ts': "console.log('client');\n",
        'src/index.ts': "console.log('index');\n",
        'src/top.ts': "import { shared } from './shared';\nconsole.log(shared);\n",
        'src/shared.ts': "export const shared = 'shared';\n",
        'src/spare.ts': "console.log('spare');\n",
      },
      { repo: true }
    );
  const forms = {
    'rollupOptions.input': "export default { build: { rollupOptions: { input: 'src/top' } } };\n",
    'rolldownOptions.input in a list': "export default { build: { rolldownOptions: { input: ['index.html', './src/top'] } } };\n",
    'an input object': "import { resolve } from 'node:path';\nexport default { build: { rollupOptions: { input: { top: resolve(__dirname, 'src', 'top') } } } };\n",
    'an input variable': "const input = { top: '/src/top' };\nexport default { build: { rollupOptions: { input } } };\n",
    'lib.entry': "export default { build: { lib: { entry: new URL('./src/top', import.meta.url).pathname, name: 'spare' } } };\n",
    'environments.ssr': "export default ({ mode }: any) => ({ environments: { ssr: { build: { rollupOptions: { input: mode === 'x' ? 'src/main' : `src/top` } } } } });\n",
  };

  for (const [name, config] of Object.entries(forms)) {
    test(`the entry, what it imports and its deletion count, other files do not: ${name}`, () => {
      for (const path of ['src/top.ts', 'src/shared.ts']) {
        const dir = vite(config);
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
      const gone = vite(config);
      move(gone, 'src/top.ts');
      assert.equal(since(gone).affected, true, 'deleted');
      for (const path of ['src/spare.ts', 'src/index.ts']) {
        const dir = vite(config);
        touch(dir, path);
        assert.equal(since(dir).affected, false, path);
      }
    });
  }

  test('a path under another option is not an entry', () => {
    const dir = vite("export default { optimizeDeps: { exclude: ['src/top'] } };\n");
    touch(dir, 'src/top.ts');
    assert.equal(since(dir).affected, false);
  });
});

// Knip 6.56.0 and 6.57.0 read middleware, proxy.entrypoint, builds, includeFiles and vercel.ts.
describe('Vercel outside api/', () => {
  const site = (config: Record<string, string>) =>
    app(
      {
        'package.json': { name: 'site', private: true, type: 'module', devDependencies: { vite: '8.0.0' } },
        '.gitignore': 'node_modules/\n',
        'index.html': '<script type="module" src="/src/main.ts"></script>\n',
        'src/main.ts': "console.log('client');\n",
        'src/edge/proxy.ts': "import { rule } from './rule';\nexport default () => rule;\n",
        'src/edge/rule.ts': "export const rule = 'allow';\n",
        'server/index.ts': "export default () => 'server';\n",
        'templates/mail/hello.txt': 'hello\n',
        'notes/hello.txt': 'hello\n',
        ...config,
      },
      { repo: true }
    );
  const settings = `{
  "proxy": { "entrypoint": "src/edge/proxy.ts" },
  "routes": [{ "src": "/notes/(.*)", "dest": "/" }, { "src": "notes/hello.txt", "dest": "/" }],
  "builds": [{ "src": "server/*.ts", "use": "@vercel/node", "config": { "includeFiles": ["templates/**", "!src/**"] } }]
}`;
  const configs = { 'vercel.json': `${settings}\n`, 'vercel.ts': `export const config = ${settings};\n` };

  for (const [name, text] of Object.entries(configs)) {
    test(`files ${name} names count, edited or deleted, others do not`, () => {
      for (const path of ['src/edge/proxy.ts', 'src/edge/rule.ts', 'server/index.ts', 'templates/mail/hello.txt']) {
        const dir = site({ [name]: text });
        touch(dir, path);
        assert.equal(since(dir).affected, true, path);
      }
      for (const path of ['src/edge/proxy.ts', 'server/index.ts', 'templates/mail/hello.txt']) {
        const dir = site({ [name]: text });
        move(dir, path);
        assert.equal(since(dir).affected, true, `${path} deleted`);
      }
      const dir = site({ [name]: text });
      touch(dir, 'notes/hello.txt');
      assert.equal(since(dir).affected, false);
    });
  }

  test('without a Vercel config the same files do not count', () => {
    for (const path of ['src/edge/proxy.ts', 'server/index.ts', 'templates/mail/hello.txt']) {
      const dir = site({});
      touch(dir, path);
      assert.equal(since(dir).affected, false, path);
    }
  });

  test('vercel.ts and what it imports count', () => {
    for (const path of ['vercel.ts', 'config/headers.ts']) {
      const dir = site({ 'vercel.ts': "import { headers } from './config/headers';\nexport const config = { headers };\n", 'config/headers.ts': 'export const headers = [];\n' });
      touch(dir, path);
      assert.equal(since(dir).affected, true, path);
    }
  });

  test('a root middleware or proxy counts without a Vercel config, one in another directory does not', () => {
    for (const [path, expected] of [['middleware.ts', true], ['proxy.js', true], ['lib/middleware.ts', false]] as const) {
      const dir = site({ [path]: 'export default () => undefined;\n' });
      touch(dir, path);
      assert.equal(since(dir).affected, expected, path);
    }
  });
});

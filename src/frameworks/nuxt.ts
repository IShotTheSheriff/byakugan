import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { arrayOption, CODE, COMPONENT_CODE, CONFIG_EXT, moduleAt, type FrameworkDefinition } from './types.ts';

const PACKAGES = ['nuxt', 'vue', 'vue-router', 'typescript', 'vite', 'postcss', 'sass', 'tailwindcss'];

export const nuxt: FrameworkDefinition = {
  name: 'nuxt',
  detect: { deps: ['nuxt'], configs: ['nuxt'] },
  setup: ({ dir, deps }) => {
    // Nuxt 4 keeps the app in `app/`. Components, composables and utils are auto-imported, so all of them count.
    const src = existsSync(join(dir, 'app')) && (existsSync(join(dir, 'app', 'app.vue')) || existsSync(join(dir, 'app', 'pages'))) ? 'app/' : '';
    return {
      entryPatterns: [
        `${src}{app,error}.vue`,
        `${src}app.config.${CODE}`,
        `${src}{pages,layouts,components,composables,utils,plugins,middleware}/**/*.${COMPONENT_CODE}`,
        `{server,shared,modules}/**/*.${CODE}`,
        `nuxt.config.${CONFIG_EXT}`,
      ],
      // @nuxt/content builds pages from the files in content/.
      inputPatterns: ['public/**', ...('@nuxt/content' in deps ? ['content/**'] : [])],
      packages: [...PACKAGES, ...Object.keys(deps).filter(d => d.startsWith('@nuxt/') || d.startsWith('@nuxtjs/'))],
    };
  },
  generated: ['.nuxt/**', '.output/**'],
  virtual: ['#*', '#*/**'],
  aliases: dir => {
    const src = srcDir(dir);
    return { '~': [src], '@': [src], '~~': [dir], '@@': [dir] };
  },
};

const srcDir = (dir: string) => (existsSync(join(dir, 'app', 'app.vue')) || existsSync(join(dir, 'app', 'pages')) ? join(dir, 'app') : dir);

export const NITRO_CONFIG = /(^|[\\/])(nuxt|nitro)\.config\.[cm]?[jt]s$/;

/**
 * Server handlers, plugins and error handlers a nuxt.config (`serverHandlers`, `nitro: {...}`) or
 * nitro.config names by path, with Nuxt's aliases and the extension optional. `~` is Nuxt's
 * source directory or Nitro's `srcDir`, and Nitro resolves plain paths against the root or its
 * `srcDir` (`server/` in Nuxt), so each path is tried in every one of them.
 * Returns the files found.
 */
export const modulesNamedInNitroConfig = (text: string, dir: string, named: string[]): string[] => {
  const specifiers = [
    ...[...text.matchAll(/\b(?:handler|errorHandler)\s*:\s*['"`]([^'"`\n]+)['"`]/g)].map(m => m[1]),
    ...arrayOption(text, 'plugins'),
    ...arrayOption(text, 'errorHandler'),
  ];
  const own = /\bsrcDir\s*:\s*['"`]([^'"`\n]+)['"`]/.exec(text)?.[1];
  const roots = [...new Set([dir, srcDir(dir), join(dir, 'server'), ...(own ? [resolve(dir, own)] : [])])];
  const out: string[] = [];
  for (const specifier of specifiers) {
    if (/[*?<>|{}$]/.test(specifier)) continue;
    const alias = /^(~~|@@|~|@|#server)\//.exec(specifier);
    const rest = alias ? specifier.slice(alias[0].length) : specifier.replace(/^\//, '');
    const bases =
      alias?.[1] === '~~' || alias?.[1] === '@@' ? [dir] : alias?.[1] === '#server' ? [join(dir, 'server')] : alias ? [...new Set([srcDir(dir), dir, ...(own ? [resolve(dir, own)] : [])])] : roots;
    for (const base of bases) {
      const found = moduleAt(resolve(base, rest), dir, named);
      if (found) out.push(found);
    }
  }
  return out;
};

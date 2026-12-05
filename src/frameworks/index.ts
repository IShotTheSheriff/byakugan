import { astro } from './astro.ts';
import { next } from './next.ts';
import { none } from './none.ts';
import { nuxt } from './nuxt.ts';
import { reactNative } from './react-native.ts';
import { reactRouter } from './react-router.ts';
import { sveltekit } from './sveltekit.ts';
import type { Framework, FrameworkDefinition } from './types.ts';
import { vite } from './vite.ts';

export type { Framework, FrameworkDefinition } from './types.ts';

/** Every framework, in the order `byakugan.json` and its schema list them. */
export const FRAMEWORK_DEFINITIONS: Record<Framework, FrameworkDefinition> = {
  next,
  vite,
  'react-router': reactRouter,
  nuxt,
  sveltekit,
  astro,
  'react-native': reactNative,
  none,
};

/** The order detection tries them in. Frameworks built on Vite come before Vite. */
export const DETECTION_ORDER: FrameworkDefinition[] = [reactRouter, next, nuxt, sveltekit, astro, reactNative, vite];

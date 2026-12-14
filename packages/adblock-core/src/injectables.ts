import * as fs from 'node:fs';
import * as path from 'node:path';
import { INJECTABLES_DIR } from './paths';

/** Shared page scripts (plain ES2020 IIFEs, Trusted-Types safe, idempotent). */
export const INJECTABLE_NAMES = ['nyx-visibility', 'nyx-media-bridge', 'nyx-yt-defuser', 'nyx-cosmetic-android'] as const;
export type InjectableName = (typeof INJECTABLE_NAMES)[number];

export interface InjectableInfo {
  name: InjectableName;
  file: string;
  /** Where to inject. */
  platforms: Array<'desktop' | 'android'>;
  /** Run at document start in the page's main world, in every frame. */
  runAt: 'document-start';
  allFrames: boolean;
  /** Restrict to these hosts (and subdomains); empty = all pages. */
  hosts: string[];
}

export const INJECTABLES: readonly InjectableInfo[] = Object.freeze([
  { name: 'nyx-visibility', file: 'nyx-visibility.js', platforms: ['desktop', 'android'], runAt: 'document-start', allFrames: true, hosts: [] },
  { name: 'nyx-media-bridge', file: 'nyx-media-bridge.js', platforms: ['desktop', 'android'], runAt: 'document-start', allFrames: true, hosts: [] },
  {
    name: 'nyx-yt-defuser',
    file: 'nyx-yt-defuser.js',
    platforms: ['desktop', 'android'],
    runAt: 'document-start',
    allFrames: true,
    hosts: ['youtube.com', 'youtube-nocookie.com', 'youtubekids.com'],
  },
  { name: 'nyx-cosmetic-android', file: 'nyx-cosmetic-android.js', platforms: ['android'], runAt: 'document-start', allFrames: true, hosts: [] },
] as InjectableInfo[]);

export function injectablePath(name: InjectableName): string {
  return path.join(INJECTABLES_DIR, `${name}.js`);
}

export function readInjectable(name: InjectableName): string {
  return fs.readFileSync(injectablePath(name), 'utf8');
}

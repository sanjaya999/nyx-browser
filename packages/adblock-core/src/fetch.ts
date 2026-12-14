import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { normalizeListSyntax } from './guard';
import { PACKAGE_ROOT, SEED_DIR } from './paths';
import { FILTER_SOURCES, RESOURCES_SOURCE, SEED_SOURCE, type FilterSource } from './sources';
import type { FilterMode } from './types';

export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: 'follow' }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  headers?: { get(name: string): string | null };
}>;

export interface FetchedList {
  id: string;
  name: string;
  /** ABP-syntax text (hosts / domains lists are normalized to `||domain^`). */
  text: string;
  origin: 'remote' | 'local' | 'seed';
  url: string | null;
  ok: boolean;
  bytes: number;
  sha256: string;
  priority: number;
  error?: string;
}

export interface FetchAllOptions {
  /** Defaults to `resolveFilterMode()` (env `NYX_FILTERS`). */
  mode?: FilterMode;
  sources?: readonly FilterSource[];
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** Attempts per URL (default 2). */
  retries?: number;
  concurrency?: number;
  /** Also fetch uBO resources.json for the desktop engine (default true in live mode). */
  includeResources?: boolean;
  log?: (msg: string) => void;
}

export interface FetchAllResult {
  mode: FilterMode;
  degraded: boolean;
  /** Ordered by priority; always contains the Nyx custom list. */
  lists: FetchedList[];
  /** uBO resources.json text for the desktop engine, if available. */
  resources: FetchedList | null;
  failures: Array<{ id: string; error: string; required: boolean }>;
}

const USER_AGENT = 'NyxBrowser-FilterBuilder/0.1 (+adblock-core)';

/** `NYX_FILTERS=seed|offline` -> seed mode, otherwise live. */
export function resolveFilterMode(env: NodeJS.ProcessEnv = process.env): FilterMode {
  const v = (env.NYX_FILTERS ?? '').trim().toLowerCase();
  return v === 'seed' || v === 'offline' ? 'seed' : 'live';
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Returns an error message, or null when the list text looks valid. */
export function validateListText(text: string, minBytes: number, kind: FilterSource['kind'] = 'abp'): string | null {
  if (typeof text !== 'string') return 'not text';
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes < minBytes) return `too small (${bytes} < ${minBytes} bytes)`;
  const head = text.slice(0, 1024).trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || /<html[\s>]/.test(head) || head.startsWith('<?xml')) {
    return 'looks like HTML/XML, not a filter list';
  }
  if (kind === 'resources') {
    try {
      const j = JSON.parse(text) as unknown;
      if (!j || typeof j !== 'object') return 'resources.json is not an object';
    } catch {
      return 'resources.json is not valid JSON';
    }
    return null;
  }
  const lines = text.split('\n', 2000);
  const ruleLike = lines.filter((l) => {
    const t = l.trim();
    return t.length > 0 && !t.startsWith('!') && !t.startsWith('#') && !t.startsWith('[');
  }).length;
  if (ruleLike === 0 && minBytes > 0) return 'no rules found';
  return null;
}

function readLocal(source: FilterSource, origin: 'local' | 'seed'): FetchedList {
  const file = path.join(PACKAGE_ROOT, source.localPath ?? '');
  const raw = fs.readFileSync(file, 'utf8');
  const text = normalizeListSyntax(raw, source.kind === 'resources' ? 'abp' : source.kind);
  return {
    id: source.id,
    name: source.name,
    text,
    origin,
    url: null,
    ok: true,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: sha256(text),
    priority: source.priority,
  };
}

export function readSeedList(): FetchedList {
  return readLocal(SEED_SOURCE, 'seed');
}

/** `seed/seed-domains.txt` (one domain per line, comments with `#`). */
export function readSeedDomains(): string[] {
  const raw = fs.readFileSync(path.join(SEED_DIR, 'seed-domains.txt'), 'utf8');
  const out: string[] = [];
  for (const line of raw.split(/\r\n|\r|\n/)) {
    const t = line.trim().toLowerCase();
    if (!t || t.startsWith('#')) continue;
    out.push(t);
  }
  return out;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Native node:http/node:https transport — avoids Windows undici Parser.finish assert crashes. */
const nodeHttpFetch: FetchLike = (url, init) => {
  const maxRedirects = 5;
  const run = (targetUrl: string, hops: number): Promise<Awaited<ReturnType<FetchLike>>> =>
    new Promise((resolve, reject) => {
      let parsed: URL;
      try {
        parsed = new URL(targetUrl);
      } catch (e) {
        reject(e);
        return;
      }
      const mod = parsed.protocol === 'http:' ? http : https;
      const req = mod.request(
        parsed,
        {
          method: 'GET',
          headers: {
            'accept-encoding': 'gzip, deflate, br',
            ...(init?.headers ?? {}),
          },
          signal: init?.signal,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc && hops < maxRedirects) {
            res.resume();
            const nextUrl = new URL(loc, parsed).toString();
            run(nextUrl, hops + 1).then(resolve, reject);
            return;
          }
          const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
          let stream: NodeJS.ReadableStream = res;
          if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
          else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
          else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());

          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer | string) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c));
          stream.on('error', reject);
          stream.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            const hdrs = res.headers;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              text: async () => body,
              headers: {
                get(name: string) {
                  const v = hdrs[name.toLowerCase()];
                  return Array.isArray(v) ? v.join(', ') : (v ?? null);
                },
              },
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  return run(url, 0);
};

async function fetchTextOnce(fetchImpl: FetchLike, url: string, timeoutMs: number): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: { 'user-agent': USER_AGENT, accept: 'text/plain,application/json;q=0.9,*/*;q=0.1' }, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers?.get('content-type') ?? '';
    if (/text\/html/i.test(ct)) throw new Error(`unexpected content-type ${ct}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch one remote list, trying the primary URL and each mirror with retries. */
export async function fetchList(
  source: FilterSource,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number; retries?: number; log?: (m: string) => void } = {},
): Promise<FetchedList> {
  if (source.localPath) return readLocal(source, source.id === SEED_SOURCE.id ? 'seed' : 'local');
  const fetchImpl = opts.fetchImpl ?? nodeHttpFetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const retries = Math.max(1, opts.retries ?? 2);
  const errors: string[] = [];
  for (const url of source.urls) {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const raw = await fetchTextOnce(fetchImpl, url, timeoutMs);
        const invalid = validateListText(raw, source.minBytes, source.kind);
        if (invalid) throw new Error(invalid);
        const text = source.kind === 'resources' ? raw : normalizeListSyntax(raw, source.kind);
        opts.log?.(`fetched ${source.id} from ${url} (${raw.length} chars)`);
        return {
          id: source.id,
          name: source.name,
          text,
          origin: 'remote',
          url,
          ok: true,
          bytes: Buffer.byteLength(text, 'utf8'),
          sha256: sha256(text),
          priority: source.priority,
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`${url} [${attempt}/${retries}]: ${msg}`);
        opts.log?.(`fetch failed ${source.id}: ${url} attempt ${attempt}: ${msg}`);
        // Validation failures won't fix themselves on retry: move to the next mirror.
        if (/too small|HTML|no rules|not valid JSON|not an object/.test(msg)) break;
        if (attempt < retries) await sleep(400 * attempt);
      }
    }
  }
  return {
    id: source.id,
    name: source.name,
    text: '',
    origin: 'remote',
    url: null,
    ok: false,
    bytes: 0,
    sha256: sha256(''),
    priority: source.priority,
    error: errors.join(' | ') || 'no URLs configured',
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Fetch every registered list. In `seed` mode (or when every remote list
 * fails) the shipped `seed/minimal.txt` is used and `degraded` is set when
 * upstream lists were expected but unavailable.
 */
export async function fetchAllLists(opts: FetchAllOptions = {}): Promise<FetchAllResult> {
  const mode = opts.mode ?? resolveFilterMode();
  const sources = opts.sources ?? FILTER_SOURCES;
  const local = sources.filter((s) => s.localPath);
  const remote = sources.filter((s) => !s.localPath);
  const lists: FetchedList[] = local.map((s) => readLocal(s, s.id === SEED_SOURCE.id ? 'seed' : 'local'));
  const failures: FetchAllResult['failures'] = [];

  if (mode === 'seed') {
    if (!lists.some((l) => l.id === SEED_SOURCE.id)) lists.push(readSeedList());
    lists.sort((a, b) => a.priority - b.priority);
    // Seed mode is deterministic and offline, but coverage is reduced: flag it.
    return { mode, degraded: true, lists, resources: null, failures };
  }

  const fetchOpts = { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs, retries: opts.retries, log: opts.log };
  const fetched = await mapLimit(remote, opts.concurrency ?? 4, (s) => fetchList(s, fetchOpts));
  let remoteOk = 0;
  let requiredFailed = false;
  fetched.forEach((f, i) => {
    const src = remote[i]!;
    if (f.ok) {
      lists.push(f);
      remoteOk++;
    } else {
      failures.push({ id: f.id, error: f.error ?? 'unknown error', required: src.required });
      if (src.required) requiredFailed = true;
    }
  });

  let resources: FetchedList | null = null;
  if (opts.includeResources ?? true) {
    const r = await fetchList(RESOURCES_SOURCE, fetchOpts);
    if (r.ok) resources = r;
    else failures.push({ id: r.id, error: r.error ?? 'unknown error', required: false });
  }

  const degraded = remote.length > 0 && (remoteOk === 0 || requiredFailed);
  if (degraded && !lists.some((l) => l.id === SEED_SOURCE.id)) {
    opts.log?.(remoteOk === 0 ? 'all upstream lists failed: using offline seed list' : 'required upstream list(s) failed: adding offline seed list');
    lists.push(readSeedList());
  }
  lists.sort((a, b) => a.priority - b.priority);
  return { mode, degraded, lists, resources, failures };
}

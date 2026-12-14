import { FiltersEngine, Request } from '@ghostery/adblocker';
import { applyGuard } from './guard';

/** Engine configuration shared by the bundle build and the Electron runtime. */
export const DESKTOP_ENGINE_CONFIG = Object.freeze({
  loadNetworkFilters: true,
  loadCosmeticFilters: true,
  loadExtendedSelectors: true,
  loadCSPFilters: true,
  enableMutationObserver: true,
  enableHtmlFiltering: false,
});

export interface CompileDesktopOptions {
  /** uBO `resources.json` text (scriptlets + redirects). Optional. */
  resources?: string | null;
  /** Checksum used for the resources (defaults to its length-based tag). */
  resourcesChecksum?: string;
}

export interface CompileDesktopResult {
  engine: FiltersEngine;
  /** Serialized engine, written as `desktop-ghostery.bin`. */
  buffer: Uint8Array;
  stats: {
    inputLines: number;
    droppedByGuard: number;
    bytes: number;
    resources: boolean;
  };
}

/**
 * Compile preprocessed (target `desktop`) filter text with
 * `@ghostery/adblocker` and serialize it. Load at runtime with
 * `ElectronBlocker.deserialize(buffer)` from the *same* adblocker version.
 */
export function compileDesktop(text: string, options: CompileDesktopOptions = {}): CompileDesktopResult {
  const guarded = applyGuard(text);
  const engine = FiltersEngine.parse(guarded.text, { ...DESKTOP_ENGINE_CONFIG });
  let resources = false;
  if (options.resources) {
    try {
      engine.updateResources(options.resources, options.resourcesChecksum ?? `nyx-${options.resources.length}`);
      resources = true;
    } catch {
      resources = false;
    }
  }
  const buffer = engine.serialize();
  return {
    engine,
    buffer,
    stats: {
      inputLines: guarded.text.split('\n').length,
      droppedByGuard: guarded.dropped.length,
      bytes: buffer.byteLength,
      resources,
    },
  };
}

export function deserializeDesktopEngine(buffer: Uint8Array): FiltersEngine {
  return FiltersEngine.deserialize(buffer);
}

type GhosteryRequestType = Parameters<typeof Request.fromRawDetails>[0]['type'];

const DESKTOP_TYPE_MAP: Record<string, string> = {
  subdocument: 'sub_frame',
  document: 'main_frame',
};

export interface DesktopMatchResult {
  blocked: boolean;
  exception: boolean;
  redirect: boolean;
  filter?: string;
}

/**
 * Convenience matcher (tests, diagnostics). `type` accepts canonical Nyx
 * names (`subdocument`, `document`, ...) or Ghostery/webRequest names.
 */
export function matchDesktop(engine: FiltersEngine, req: { url: string; sourceUrl?: string | null; type?: string }): DesktopMatchResult {
  const t = req.type ?? 'other';
  const request = Request.fromRawDetails({
    url: req.url,
    sourceUrl: req.sourceUrl ?? '',
    type: (DESKTOP_TYPE_MAP[t] ?? t) as GhosteryRequestType,
  });
  const res = engine.match(request);
  const filter = res.filter as unknown as { toString(): string } | undefined;
  const exception = res.exception as unknown as { toString(): string } | undefined;
  return {
    blocked: res.match === true,
    exception: exception !== undefined,
    redirect: res.redirect !== undefined,
    filter: filter ? filter.toString() : undefined,
  };
}

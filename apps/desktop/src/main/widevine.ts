import { webURL } from './security';

// Available only in castLabs Electron for Content Security (ECS).
interface Components {
  WIDEVINE_CDM_ID: string;
  whenReady(required: string[]): Promise<unknown>;
  status(): Record<string, { version?: string | null }>;
}

export type WidevineLevel = 'L1' | 'L3' | 'unavailable';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Only allow safe media playback permissions (`mediaKeySystem` for EME/Widevine and
 * `fullscreen` for HTML5 video fullscreen) on secure web origins (HTTPS or loopback).
 * All other browser permissions remain denied by default.
 */
export function allowWidevinePermission(permission: string, requestingUrl?: string): boolean {
  if ((permission !== 'mediaKeySystem' && permission !== 'fullscreen') || !requestingUrl) return false;
  const parsed = webURL(requestingUrl);
  if (!parsed) return false;
  return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname));
}

export function formatWidevineProbe(level: unknown): { log: string; label: string } {
  if (level === 'L1') {
    return {
      log: 'ready:L1',
      label: 'Media keys ready (Widevine L1 hardware-secure).',
    };
  }
  if (level === 'L3' || level === true) {
    return {
      log: 'ready:L3',
      label: 'Media keys ready (Widevine L3 software-secure; desktop OS standard).',
    };
  }
  return {
    log: 'unavailable',
    label: 'Media keys unavailable. Restart Nyx after first installation.',
  };
}

export let widevineStatus = 'Unavailable in this build';
export async function prepareWidevine(components: Components | undefined, refresh: () => void, timeout = 12_000) {
  if (!components) return;
  widevineStatus = 'Checking for the Widevine module…';
  let timer: NodeJS.Timeout | undefined;
  const ready = (async () => {
    try {
      const id = components.WIDEVINE_CDM_ID;
      await components.whenReady([id]);
      const version = components.status()[id]?.version;
      widevineStatus = version ? 'Installed ' + version : 'Module not available';
    } catch {
      widevineStatus = 'Module installation failed. Check your connection and restart Nyx.';
    } finally {
      refresh();
    }
  })();
  // An offline component server must never keep the browser from opening.
  await Promise.race([ready, new Promise<void>(resolve => { timer = setTimeout(resolve, timeout); })]);
  clearTimeout(timer);
}

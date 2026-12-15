import { describe, expect, it, vi } from 'vitest';
import {
  allowWidevinePermission,
  formatWidevineProbe,
  prepareWidevine,
  widevineStatus,
} from '../src/main/widevine';

describe('Widevine CDM initialization', () => {
  it('distinguishes unsupported, installed, failed and timed-out components', async () => {
    const refresh = vi.fn();
    await prepareWidevine(undefined, refresh);
    expect(widevineStatus).toContain('Unavailable');
    const api = {
      WIDEVINE_CDM_ID: 'cdm',
      status: () => ({ cdm: { version: '4.1' } }),
      whenReady: vi.fn().mockResolvedValue([]),
    };
    await prepareWidevine(api, refresh);
    expect(api.whenReady).toHaveBeenCalledWith(['cdm']);
    expect(widevineStatus).toBe('Installed 4.1');
    api.whenReady.mockRejectedValueOnce(new Error('offline'));
    await prepareWidevine(api, refresh);
    expect(widevineStatus).toContain('failed');
    api.whenReady.mockReturnValueOnce(new Promise(() => {}));
    await prepareWidevine(api, refresh, 1);
    expect(widevineStatus).toContain('Checking');
  });
});

describe('Widevine mediaKeySystem permissions', () => {
  it('allows mediaKeySystem and HTML5 fullscreen on HTTPS and loopback origins only', () => {
    expect(allowWidevinePermission('mediaKeySystem', 'https://open.spotify.com/')).toBe(true);
    expect(allowWidevinePermission('mediaKeySystem', 'https://shaka-player-demo.appspot.com/')).toBe(true);
    expect(allowWidevinePermission('mediaKeySystem', 'http://localhost:8080/test')).toBe(true);
    expect(allowWidevinePermission('mediaKeySystem', 'http://127.0.0.1:3000/')).toBe(true);
    expect(allowWidevinePermission('fullscreen', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
    expect(allowWidevinePermission('fullscreen', 'http://localhost:3000/')).toBe(true);
    expect(allowWidevinePermission('fullscreen', 'http://example.com/')).toBe(false);
    expect(allowWidevinePermission('fullscreen', undefined)).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', 'http://example.com/')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', 'file:///tmp/index.html')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', '')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', 'null')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', 'about:blank')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', 'data:text/html,test')).toBe(false);
    expect(allowWidevinePermission('mediaKeySystem', undefined)).toBe(false);
  });

  it('keeps all non-DRM permissions strictly denied even on HTTPS', () => {
    for (const perm of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi']) {
      expect(allowWidevinePermission(perm, 'https://open.spotify.com/')).toBe(false);
    }
  });
});

describe('Widevine L1/L3 probe formatting', () => {
  it('formats L1, L3 and unavailable probe outcomes', () => {
    expect(formatWidevineProbe('L1').log).toBe('ready:L1');
    expect(formatWidevineProbe('L1').label).toContain('L1');
    expect(formatWidevineProbe('L3').log).toBe('ready:L3');
    expect(formatWidevineProbe(true).log).toBe('ready:L3');
    expect(formatWidevineProbe('L3').label).toContain('L3');
    expect(formatWidevineProbe('unavailable').log).toBe('unavailable');
    expect(formatWidevineProbe(false).log).toBe('unavailable');
  });
});

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import { readLogin, saveLogin, vaultAvailable } from '../src/main/logins';
import { Storage } from '../src/main/storage';

vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: vi.fn(() => false) } },
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString(),
  },
}));

describe('local browser data', () => {
  it('filters suggestions, removes duplicates and respects private or disabled history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nyx-suggest-'));
    try {
      const p = new Storage(dir);
      const entry = { url: 'https://example.org/?q=two%20words', title: 'Site' };
      p.recordVisit(entry);
      p.recordVisit(entry);
      p.recordVisit({ url: 'https://user:secret@example.org', title: 'Secret' });
      const visit = { ...entry, time: expect.any(Number) };
      expect(p.history).toEqual([visit]);
      expect(p.suggest('TWO WORDS')).toEqual([visit]);
      p.settings.suggestions = false;
      p.settings.rememberHistory = false;
      p.save();
      const restored = new Storage(dir);
      restored.recordVisit({ url: 'https://example.org/', title: 'Other' });
      expect(restored.history).toEqual([visit]);
      expect(restored.suggest('')).toEqual([]);
      const privateStore = new Storage();
      privateStore.recordVisit(entry);
      expect(privateStore.history).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('binds saved logins to the exact HTTPS origin and refuses unsandboxed access', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nyx-login-'));
    try {
      const p = new Storage(dir);
      saveLogin(p, 'http://site.test', 'a', 'example-secret');
      expect(p.logins).toHaveLength(0);
      saveLogin(p, 'https://site.test', 'a', 'example-secret');
      expect(readFileSync(join(dir, 'browser.json'), 'utf8')).not.toContain('example-secret');
      const restored = new Storage(dir);
      expect(readLogin(restored, 'https://site.test', 'a')?.password).toBe('example-secret');
      expect(readLogin(restored, 'https://site.test:444', 'a')).toBeUndefined();
      expect(readLogin(restored, 'https://sub.site.test', 'a')).toBeUndefined();
      vi.mocked(app.commandLine.hasSwitch).mockReturnValue(true);
      expect(vaultAvailable()).toBe(false);
      expect(readLogin(restored, 'https://site.test', 'a')).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

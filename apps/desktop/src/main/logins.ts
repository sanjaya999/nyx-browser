import { app, safeStorage } from 'electron';
import type { Storage } from './storage';

export function loginOrigin(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { /* No credentials for internal or malformed addresses. */ }
  return '';
}

export function vaultAvailable() {
  return !app.commandLine.hasSwitch('no-sandbox') && safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
      .includes(safeStorage.getSelectedStorageBackend()));
}

export function saveLogin(profile: Storage, origin: string, username: string, password: string) {
  if (!origin || origin !== loginOrigin(origin) || !password || !vaultAvailable()) return;
  const secret = safeStorage.encryptString(JSON.stringify({ origin, username, password })).toString('base64');
  profile.logins = [{ origin, username, secret }, ...profile.logins.filter(
    login => login.origin !== origin || login.username !== username)];
  profile.save();
}

export function readLogin(profile: Storage, origin: string, username: string) {
  const saved = profile.logins.find(l => l.origin === origin && l.username === username);
  if (!origin || !saved || !vaultAvailable()) return;
  const data = JSON.parse(safeStorage.decryptString(Buffer.from(saved.secret, 'base64')));
  if (data.origin === origin && data.username === username && typeof data.password === 'string') {
    return { origin, username, password: data.password as string };
  }
}

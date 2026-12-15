// Available only in castLabs Electron for Content Security (ECS).
interface Components {
  WIDEVINE_CDM_ID: string;
  whenReady(required: string[]): Promise<unknown>;
  status(): Record<string, { version?: string | null }>;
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

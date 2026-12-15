import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fromBufferPromise } from 'yauzl';

const idPattern = /^[a-p]{32}$/;
const maxDownload = 64 * 1024 * 1024;
// Chromium components/crx_file/crx_verifier.cc, production Web Store publisher SPKI.
const publisher = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';

export function listingId(url: string) {
  try {
    const page = new URL(url);
    if (page.username || page.password) return;
    const path = page.origin === 'https://chromewebstore.google.com'
      ? /^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(page.pathname)?.[1]
      : page.origin === 'https://chrome.google.com'
      ? /^\/webstore\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(page.pathname)?.[1]
      : undefined;
    return path;
  } catch { return; }
}

// CRX3 uses length-delimited protobuf fields for its proofs and signed data.
// Reject unsupported wire types, duplicate scalar fields and oversized lengths.
function fields(data: Buffer) {
  let pos = 0;
  function integer() {
    let n = 0;
    for (let i = 0; i < 5 && pos < data.length; i++) {
      const byte = data[pos++];
      n += (byte & 127) * 2 ** (7 * i);
      if (!(byte & 128)) return n;
    }
    throw Error('Bad CRX length');
  }
  const values = new Map<number, Buffer[]>();
  let count = 0;
  while (pos < data.length) {
    const tag = integer();
    const length = integer();
    if (++count > 64 || tag % 8 !== 2 || tag < 8 || pos + length > data.length) throw Error('Bad CRX header');
    const key = Math.floor(tag / 8);
    values.set(key, [...values.get(key) || [], data.subarray(pos, pos + length)]);
    pos += length;
  }
  return {
    all: (key: number) => values.get(key) || [],
    one(key: number) {
      const items = values.get(key);
      if (items?.length !== 1) throw Error('Missing or repeated CRX field');
      return items[0];
    },
  };
}

function extensionId(bytes: Buffer) {
  return bytes.toString('hex').replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
}

export function verifyCrx(data: Buffer, expected?: string) {
  if (data.length < 13 || data.length > maxDownload || data.toString('ascii', 0, 4) !== 'Cr24' ||
      data.readUInt32LE(4) !== 3) throw Error('Expected a CRX3 file');
  const end = 12 + data.readUInt32LE(8);
  if (end > 12 + 1024 * 1024 || end >= data.length) throw Error('Bad CRX header');
  const header = fields(data.subarray(12, end));
  const signed = header.one(10000);
  const id = extensionId(fields(signed).one(1));
  if (!idPattern.test(id) || (expected && expected !== id)) throw Error('Wrong extension ID');
  const zip = data.subarray(end);
  const prefix = Buffer.from('CRX3 SignedData\0\0\0\0\0');
  prefix.writeUInt32LE(signed.length, prefix.length - 4);
  const input = Buffer.concat([prefix, signed, zip]);
  let developer = '';
  let store = false;
  for (const kind of [2, 3]) {
    for (const proof of header.all(kind)) {
      const pair = fields(proof);
      const key = pair.one(1);
      const publicKey = createPublicKey({ key, format: 'der', type: 'spki' });
      if (publicKey.asymmetricKeyType !== (kind === 2 ? 'rsa' : 'ec') ||
          !verify('sha256', input, publicKey, pair.one(2))) throw Error('Invalid CRX proof');
      const hash = createHash('sha256').update(key).digest();
      if (extensionId(hash.subarray(0, 16)) === id) developer = key.toString('base64');
      if (hash.toString('hex') === publisher) store = true;
    }
  }
  if (!developer || (expected && !store)) throw Error('Missing developer or store proof');
  return { id, key: developer, zip };
}

export async function fetchCrx(id: string, version?: string) {
  if (!idPattern.test(id)) throw Error('Bad store ID');
  const url = new URL('https://clients2.google.com/service/update2/crx');
  url.search = new URLSearchParams({ response: 'redirect', acceptformat: 'crx3',
    prodversion: process.versions.chrome || '150.0.0.0', x: 'id=' + id + (version ? '&v=' + encodeURIComponent(version) : '') + '&uc' }).toString();
  const signal = AbortSignal.timeout(90_000);
  let response = await fetch(url, { redirect: 'manual', signal });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const target = new URL(response.headers.get('location') || '');
    if (!['https://clients2.googleusercontent.com', 'https://clients2.google.com',
      'https://chrome.google.com', 'https://edgedl.me.gvt1.com'].includes(target.origin)) throw Error('Unexpected store redirect');
    response = await fetch(target, { redirect: 'error', signal });
  }
  if (response.status === 204 && version) return;
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > maxDownload)
    throw Error('Store download unavailable');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of response.body) {
    if ((bytes += part.length) > maxDownload) throw Error('Extension too large');
    chunks.push(Buffer.from(part));
  }
  return Buffer.concat(chunks);
}

export async function unpack(zip: Buffer, directory: string) {
  const archive = await fromBufferPromise(zip, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  let total = 0;
  try {
    if (archive.entryCount > 10000) throw Error('Too many files');
    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName;
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if ((kind && kind !== 0x8000 && kind !== 0x4000) || entry.isEncrypted() || name.length > 500 ||
          name.replace(/\/$/, '').split('/').some(part => !part || /[\\:\x00-\x1f]|[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error('Unsafe extension path');
      if (name.endsWith('/')) continue;
      if ((total += entry.uncompressedSize) > 192 * 1024 * 1024) throw Error('Archive too large');
      const path = join(directory, name);
      await mkdir(dirname(path), { recursive: true });
      const stream = await archive.openReadStreamPromise(entry);
      await writeFile(path, stream, { flag: 'wx', mode: 0o600 });
    }
  } finally { archive.close(); }
}

export async function stageCrx(data: Buffer, root: string, expected?: string) {
  const { zip, key, id } = verifyCrx(data, expected);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(root, id + '-'));
  try {
    await unpack(zip, directory);
    const file = join(directory, 'manifest.json');
    const manifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (manifest.key && manifest.key !== key) throw Error('Unexpected signing key');
    manifest.key = key;
    await writeFile(file, JSON.stringify(manifest));
    return { directory, id };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export function isNewer(version: string, previous: string) {
  if (![version, previous].every(v => /^\d{1,5}(\.\d{1,5}){0,3}$/.test(v))) return false;
  const a = version.split('.').map(Number), b = previous.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

export async function removeManaged(root: string, directory: string, id: string) {
  if (dirname(directory) === root && idPattern.test(id) && basename(directory).startsWith(id + '-') &&
      /^[a-p]{32}-[a-zA-Z0-9]{6}$/.test(basename(directory))) {
    await rm(directory, { recursive: true, force: true });
  }
}

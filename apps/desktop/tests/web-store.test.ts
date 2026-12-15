import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCrx, isNewer, listingId, removeManaged, stageCrx, unpack, verifyCrx } from '../src/main/web-store';

const joinBytes = (...args: Buffer[]) => Buffer.concat(args);
function field(tag: number, value: Buffer) {
  function encode(n: number): number[] {
    return n < 128 ? [n] : [(n & 127) | 128, ...encode(n >>> 7)];
  }
  return joinBytes(Buffer.from([...encode(tag * 8 + 2), ...encode(value.length)]), value);
}
const zip = Buffer.from('UEsDBBQAAAAAAAiNj13GjfmXNQAAADUAAAANAAAAbWFuaWZlc3QuanNvbnsibWFuaWZlc3RfdmVyc2lvbiI6MywibmFtZSI6IkV4YW1wbGUiLCJ2ZXJzaW9uIjoiMSJ9UEsBAhQDFAAAAAAACI2PXcaN+Zc1AAAANQAAAA0AAAAAAAAAAAAAAIABAAAAAG1hbmlmZXN0Lmpzb25QSwUGAAAAAAEAAQA7AAAAYAAAAAAA', 'base64');
function packageFile() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = publicKey.export({ type: 'spki', format: 'der' });
  const signed = field(1, createHash('sha256').update(key).digest().subarray(0, 16));
  const bytes = joinBytes(Buffer.from('CRX3 SignedData\0'), Buffer.from([signed.length, 0, 0, 0]), signed, zip);
  const proof = joinBytes(field(1, key), field(2, sign('sha256', bytes, privateKey)));
  const header = joinBytes(field(3, proof), field(10000, signed));
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24');
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(header.length, 8);
  return joinBytes(prefix, header, zip);
}

afterEach(() => vi.unstubAllGlobals());

it('accepts only exact HTTPS store listings', () => {
  const id = 'abcdefghijklmnop'.repeat(2);
  const site = 'https://chromewebstore.google.com';
  expect(listingId(site + '/detail/example/' + id + '?hl=en')).toBe(id);
  expect(listingId(site + '/detail/' + id)).toBe(id);
  for (const origin of [site + '.example', 'http://chromewebstore.google.com', site + '@example.org', site + ':9999'])
    expect(listingId(origin + '/detail/example/' + id)).toBeUndefined();
  expect(listingId(site + '/detail/example/' + id + 'a')).toBeUndefined();
});

it('requires a developer signature and a separate store proof for online installs', () => {
  const file = packageFile();
  const { id } = verifyCrx(file);
  expect(id).toMatch(/^[a-p]{32}$/);
  expect(() => verifyCrx(file, id)).toThrow(/proof/);
  expect(() => verifyCrx(file, 'a'.repeat(32))).toThrow(/ID/);
  file[file.length - 1] ^= 1;
  expect(() => verifyCrx(file)).toThrow(/proof/);
  file.writeUInt32LE(0xffffffff, 8);
  expect(() => verifyCrx(file)).toThrow(/header/);
  expect(() => verifyCrx(Buffer.from('Cr24'))).toThrow();
});

it('extracts only into fresh managed folders and keeps the signing identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyx-crx-'));
  try {
    const file = packageFile();
    const { directory, id } = await stageCrx(file, root);
    const path = join(directory, 'manifest.json');
    expect(JSON.parse(await readFile(path, 'utf8')).key).toBe(verifyCrx(file).key);
    await removeManaged(root, root, id);
    await expect(readFile(path)).resolves.toBeTruthy();
    await removeManaged(root, directory, id);
    await expect(readFile(path)).rejects.toThrow();
    const unsafe = Buffer.from(zip.toString('binary').replaceAll('manifest.json', '../unsafe.txt'), 'binary');
    await expect(unpack(unsafe, root)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects unrelated redirect destinations without following them', async () => {
  const request = vi.fn().mockResolvedValue(Response.redirect('https://example.org'));
  vi.stubGlobal('fetch', request);
  await expect(fetchCrx('a'.repeat(32))).rejects.toThrow(/redirect/);
  expect(request).toHaveBeenCalledOnce();
});

it('only accepts version increases for store updates', () => {
  expect(isNewer('4.10', '4.9.99')).toBe(true);
  expect(isNewer('2.0.0', '2')).toBe(false);
  expect(isNewer('1.0.0.2', '1.0.0.3')).toBe(false);
  expect(isNewer('beta', '1.0')).toBe(false);
});

describe('Chrome Web Store legacy and lookalike listing URLs', () => {
  const sampleId = 'a'.repeat(32);

  it('parses current and legacy store listing URLs', () => {
    expect(listingId(`https://chromewebstore.google.com/detail/ublock-origin/${sampleId}`)).toBe(sampleId);
    expect(listingId(`https://chromewebstore.google.com/detail/${sampleId}/`)).toBe(sampleId);
    expect(listingId(`https://chrome.google.com/webstore/detail/ublock-origin/${sampleId}`)).toBe(sampleId);
    expect(listingId(`https://chrome.google.com/webstore/detail/${sampleId}/`)).toBe(sampleId);
  });

  it('rejects lookalike hosts, credentials, non-listing paths and invalid IDs', () => {
    for (const url of [
      `https://chromewebstore.google.com.evil.example/detail/${sampleId}`,
      `https://evil.example/webstore/detail/${sampleId}`,
      `http://chrome.google.com/webstore/detail/${sampleId}`,
      `https://user:pass@chromewebstore.google.com/detail/${sampleId}`,
      `https://user:pass@chrome.google.com/webstore/detail/${sampleId}`,
      `https://chrome.google.com/detail/${sampleId}`,
      `https://chromewebstore.google.com/webstore/detail/${sampleId}`,
      `https://chromewebstore.google.com/detail/${sampleId}/reviews`,
      `https://chrome.google.com/webstore/detail/${'z'.repeat(32)}`,
      `https://chrome.google.com/webstore/detail/${'a'.repeat(31)}`,
      'not a url',
    ]) expect(listingId(url)).toBeUndefined();
  });
});

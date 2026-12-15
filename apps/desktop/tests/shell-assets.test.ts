import { expect, it } from 'vitest';
import { shellAsset, shellURL } from '../src/main/shell-assets';

it('serves the packaged toolbar document and stylesheet from the shell origin', async () => {
  const html = await shellAsset(new Request(shellURL));
  expect(html.headers.get('content-type')).toContain('text/html');
  expect(await html.text()).toContain('id="url"');
  const css = await shellAsset(new Request(new URL('styles.css', shellURL)));
  expect(css.headers.get('content-type')).toContain('text/css');
});

it('does not expose other files or accept other origins or methods', async () => {
  for (const url of ['nyx://shell/main/index.js', 'nyx://newtab/index.html', 'nyx://shell/%2e%2e%2fpackage.json',
    'nyx://shell/index.html?file=foo', 'file:///index.html'])
    expect((await shellAsset(new Request(url))).status).toBe(404);
  expect((await shellAsset(new Request(shellURL, { method: 'POST' }))).status).toBe(404);
});

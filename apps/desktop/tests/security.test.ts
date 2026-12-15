import { describe, expect, it } from 'vitest';
import { secureDownload, transport, webURL, unsafeSwitches } from '../src/main/security';
import { address, HOME } from '../src/main/url';

describe('mandatory browser protections', () => {
  it('upgrades every public HTTP page even on repeated visits', () => {
    for (let pass = 0; pass < 3; pass++) {
      expect(transport('http://site.test/path?q=x', true, 'GET')).toEqual({ redirectURL: 'https://site.test/path?q=x' });
    }
    expect(transport('http://localhost:8080/', true, 'GET')).toEqual({});
    expect(transport('http://localhost.site.test/', true, 'GET')).toHaveProperty('redirectURL');
    expect(transport('https://site.test/', false, 'GET')).toEqual({});
  });

  it('blocks insecure forms, resources and WebSockets', () => {
    expect(transport('http://site.test/', true, 'POST')).toEqual({ cancel: true });
    expect(transport('http://site.test/', false, 'GET')).toEqual({ cancel: true });
    expect(transport('ws://site.test/', false, 'GET')).toEqual({ cancel: true });
    expect(transport('wss://site.test/', false, 'GET')).toEqual({});
  });

  it('rejects non-web targets and avoids searching URL passwords', () => {
    for (const value of ['file:///tmp/test', 'javascript:1', 'data:text/html,test', 'nyx://newtab/', 'https://a:b@site.test/']) {
      expect(webURL(value)).toBeUndefined();
    }
    expect(address('https://a:b@site.test/')).toBe(HOME);
  });

  it('rejects downloads redirected through HTTP and misleading filename direction changes', () => {
    expect(secureDownload(['https://site.test/a'], 'a.pdf')).toBe(true);
    expect(secureDownload(['http://site.test/a', 'https://site.test/b'], 'b.pdf')).toBe(false);
    expect(secureDownload(['https://site.test/a'], 'file\u202ecod.exe')).toBe(false);
  });

  it('rejects security overrides at startup', () => {
    expect(unsafeSwitches).toEqual(expect.arrayContaining([
      'no-sandbox', 'disable-web-security', 'ignore-certificate-errors', 'remote-debugging-port',
    ]));
  });
});

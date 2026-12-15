import { expect, it } from 'vitest';
import { pageFailure } from '../src/main/page-failure';

it('explains loading failures without displaying arbitrary error text as instructions', () => {
  expect(pageFailure('ERR_INTERNET_DISCONNECTED').title).toContain('offline');
  expect(pageFailure('ERR_CERT_DATE_INVALID').icon).toBe('lock');
  expect(pageFailure('ERR_NAME_NOT_RESOLVED').title).toBe('Site not found');
  expect(pageFailure('HTTP 404').title).toBe('Page not found');
  expect(pageFailure('HTTP 503').title).toContain('trouble');
  expect(pageFailure('ERR_CONNECTION_TIMED_OUT').title).toContain('too long');
});

export function pageFailure(code: string) {
  const failure = (title: string, advice: string, icon = 'offline', tips: string[] = []) => ({ title, advice, icon, code, tips });
  if (/CERT|SSL|TLS/.test(code))
    return failure('Connection isn’t private', 'Nyx couldn’t verify the secure connection, so it stopped before sending anything.', 'lock', [
      'Check that the address is spelled correctly.',
      'Make sure your device’s date and time are correct.',
      'Public Wi-Fi sign-in pages can cause this. Open any HTTPS site to sign in first.',
    ]);
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE/.test(code))
    return failure('You’re offline', 'Nyx can’t reach the internet right now.', 'offline', [
      'Check your network cables, modem and router.',
      'Reconnect to Wi-Fi, then choose Try again.',
    ]);
  if (/NAME_NOT_RESOLVED|DNS_/.test(code))
    return failure('Site not found', 'Nyx couldn’t find the server for this address.', 'search', [
      'Check the spelling of the address.',
      'If the address is right, try another network or check your DNS settings.',
    ]);
  if (/TIMED_OUT|HTTP (408|504)/.test(code))
    return failure('The site took too long', 'The server didn’t answer in time.', 'reload', [
      'The site may be busy. Wait a moment, then try again.',
      'Check your connection speed or VPN.',
    ]);
  if (/HTTP (404|410)/.test(code))
    return failure('Page not found', 'This link may be outdated or the page was moved.', 'search', [
      'Check the address, or go back and follow another link.',
    ]);
  if (/HTTP 5/.test(code))
    return failure('The site is having trouble', 'The server couldn’t complete your request. This isn’t a problem with Nyx.', 'reload', [
      'Try again in a few minutes.',
    ]);
  if (/BLOCKED|ACCESS_DENIED/.test(code))
    return failure('Request blocked', 'A browser or network policy blocked this request.', 'shields', [
      'Nyx only opens HTTPS pages outside your own computer. Try the https:// address.',
      'If Shields blocked a page you trust, lower Shields for this site.',
    ]);
  if (/REDIRECT/.test(code))
    return failure('Too many redirects', 'The site keeps sending you between pages.', 'reload', [
      'Try again later. Clearing this site’s cookies can also help.',
    ]);
  if (/OUT_OF_MEMORY/.test(code))
    return failure('This page ran out of memory', 'The page used more memory than your device could give it.', 'reload', [
      'Close or sleep other tabs, then choose Try again.',
    ]);
  if (/CRASHED|RENDERER/.test(code))
    return failure('This page crashed', 'Something went wrong while showing this page. Your other tabs are fine.', 'reload', [
      'Choose Try again to reload it.',
    ]);
  if (/REFUSED|RESET|CLOSED|ABORTED/.test(code))
    return failure('Couldn’t connect', 'The site refused or dropped the connection.', 'offline', [
      'Check the address, then try again.',
      'A firewall, proxy or VPN may be blocking the site.',
    ]);
  return failure('Couldn’t connect', 'Nyx couldn’t load this page.', 'offline', [
    'Check the address and your internet connection, then try again.',
  ]);
}

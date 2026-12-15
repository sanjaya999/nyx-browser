export function pageFailure(code: string) {
  const failure = (title: string, advice: string, icon = 'offline') => ({ title, advice, icon, code });
  if (/CERT|SSL|TLS/.test(code))
    return failure('Connection isn’t private', 'Nyx couldn’t verify the secure connection. Check the site address and your device clock.', 'lock');
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(code))
    return failure('You’re offline', 'Check your network connection, then try again.');
  if (/NAME_NOT_RESOLVED|DNS_/.test(code))
    return failure('Site not found', 'Check the spelling of the address. If it’s correct, try another network.');
  if (/TIMED_OUT|HTTP (408|504)/.test(code))
    return failure('The site took too long', 'The server may be busy. Check your connection or try again in a moment.', 'reload');
  if (/HTTP (404|410)/.test(code))
    return failure('Page not found', 'This link may be outdated. Check the address or go back.', 'search');
  if (/HTTP 5/.test(code))
    return failure('The site is having trouble', 'The server couldn’t complete your request. Try again in a few minutes.', 'reload');
  if (/BLOCKED|ACCESS_DENIED/.test(code))
    return failure('Request blocked', 'A browser or network policy blocked this request. Check the address and use HTTPS.', 'shields');
  if (/REDIRECT/.test(code))
    return failure('Too many redirects', 'The site keeps sending you between pages. Check the address or try again later.', 'reload');
  return failure('Couldn’t connect', 'Check the address and your internet connection, then try again.');
}

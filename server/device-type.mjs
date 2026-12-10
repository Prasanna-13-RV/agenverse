export function deviceTypeFromHeaders(headers) {
  const agent = typeof headers['user-agent'] === 'string' ? headers['user-agent'] : '';
  if (headers['sec-ch-ua-mobile'] === '?1' || /android|iphone|ipad|ipod|mobile/i.test(agent)) return 'mobile';
  if (headers['sec-ch-ua-mobile'] === '?0' || /windows|macintosh|linux|cros/i.test(agent)) return 'desktop';
  return 'unknown';
}

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Strip HTML tags, inline script/style blocks, and dangerous control characters
 * from externally sourced strings (prediction sites, league labels, notes).
 */
export function sanitizePlainText(input: unknown, maxLength: number = 500): string {
  if (input === null || input === undefined) return '';
  let text = String(input);
  // Remove script/style element bodies entirely
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  // Remove HTML comments
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  // Strip remaining HTML/SVG tags
  text = text.replace(/<[^>]+>/g, '');
  // Remove javascript:/data:/vbscript: protocol fragments
  text = text.replace(/\b(?:javascript|vbscript|data)\s*:/gi, '');
  // Strip ASCII control chars except newline/tab
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (maxLength > 0 && text.length > maxLength) {
    return text.slice(0, maxLength).trim();
  }
  return text;
}

function isBlockedIpv4(ip: string): boolean {
  const m = ip.match(IPV4_REGEX);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * SSRF guard for outbound HTTP fetches targeting external sites or feeds.
 * Permits only public http/https URLs with no embedded user credentials.
 */
export function validateSafeHttpUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Disallowed URL scheme "${parsed.protocol}".` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, reason: 'Empty hostname.' };

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:')
  ) {
    return { ok: false, reason: `Blocked internal/loopback host "${host}".` };
  }

  // Handle IPv4-mapped IPv6 addresses in dotted-quad (::ffff:127.0.0.1) or Node hex form (::ffff:7f00:1)
  const mappedV4 = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedV4 && isBlockedIpv4(mappedV4[1])) {
    return { ok: false, reason: `Blocked private/loopback mapped IPv4 "${mappedV4[1]}".` };
  }
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    if (isBlockedIpv4(dotted)) {
      return { ok: false, reason: `Blocked private/loopback mapped IPv6 "${host}" (${dotted}).` };
    }
  }

  if (IPV4_REGEX.test(host) && isBlockedIpv4(host)) {
    return { ok: false, reason: `Blocked private/loopback/metadata IP "${host}".` };
  }

  return { ok: true, url: parsed };
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'PEM private key', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'Postgres connection URI with password', regex: /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/i },
  { label: 'OpenAI/Stripe-style secret key', regex: /\bsk-[A-Za-z0-9]{24,}\b/ },
  { label: 'GitHub PAT', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
];

export function scanTextForSecretLeaks(text: string): string[] {
  const hits: string[] = [];
  for (const p of SECRET_PATTERNS) {
    if (p.regex.test(text)) {
      hits.push(p.label);
    }
  }
  return hits;
}

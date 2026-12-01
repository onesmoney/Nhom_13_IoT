import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

export function isLoopback(address) {
  if (address === '::1') return true;
  const ipv4 = address?.startsWith('::ffff:') ? address.slice(7) : address;
  return isIP(ipv4 || '') === 4 && ipv4.startsWith('127.');
}

export const digest = (value) => createHash('sha256').update(value).digest();

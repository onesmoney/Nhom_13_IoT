import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { digest, isLoopback } from './access.js';

const attemptWindowMs = 5 * 60 * 1000;
const maxFailures = 8;
const maxTrackedAddresses = 2048;

export function deviceSettingsAccess({ proxyToken, password }) {
  const expectedToken = proxyToken ? digest(proxyToken) : null;
  const expectedPassword = password ? digest(encodeURIComponent(password)) : null;
  const attempts = new Map();

  return function authorizeWrite(req, res, next) {
    const address = req.socket.remoteAddress;
    const localPeer = isLoopback(address);
    const host = req.hostname?.toLowerCase().replace(/^\[|\]$/g, '');
    if (localPeer && (host === 'localhost' || isLoopback(host))) return next();

    const token = req.get('X-Device-Settings-Token');
    if (expectedToken && token && timingSafeEqual(expectedToken, digest(token))) return next();

    const candidate = req.get('X-Device-Settings-Password');
    if (!expectedPassword && (candidate || req.method !== 'POST')) {
      return res.status(403).json({
        error: 'Máy chủ chưa bật mật khẩu quản trị. Hãy mở trang bằng localhost hoặc qua cổng quản trị.',
      });
    }
    if (!req.socket.encrypted && !(localPeer && req.get('X-Forwarded-Proto') === 'https')) {
      return res.status(403).json({ error: 'Hãy mở trang bằng HTTPS để dùng mật khẩu quản trị.' });
    }
    if (!candidate) {
      return res.status(401).json({
        code: 'DEVICE_SETTINGS_PASSWORD_REQUIRED', error: 'Nhập mật khẩu quản trị thiết bị.',
      });
    }

    // The local HTTPS proxy overwrites X-Real-IP with the peer address it sees.
    const proxyAddress = localPeer ? req.get('X-Real-IP') : '';
    const client = isIP(proxyAddress ?? '') ? proxyAddress : address;
    const now = Date.now();
    const previous = attempts.get(client);
    const active = previous && previous.until > now ? previous : null;
    if (active?.count >= maxFailures) {
      res.set('Retry-After', String(Math.ceil((active.until - now) / 1000)));
      return res.status(429).json({ error: 'Đã thử mật khẩu quá nhiều lần. Hãy đợi vài phút rồi thử lại.' });
    }
    if (timingSafeEqual(expectedPassword, digest(candidate))) {
      attempts.delete(client);
      return next();
    }
    if (active) {
      active.count++;
    } else {
      if (attempts.size >= maxTrackedAddresses) attempts.delete(attempts.keys().next().value);
      attempts.set(client, { count: 1, until: now + attemptWindowMs });
    }
    return res.status(401).json({
      code: 'DEVICE_SETTINGS_PASSWORD_REQUIRED', error: 'Mật khẩu quản trị không đúng. Hãy thử lại.',
    });
  };
}

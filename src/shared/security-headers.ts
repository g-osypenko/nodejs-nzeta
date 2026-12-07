/**
 * Security headers of every response (instead of a helmet dependency: a fixed list we own).
 * The built SPA has no inline scripts or styles, so the CSP allows only this origin; a guide video
 * may be an embed from any https site (frame-src). Vite's dev server serves its own HTML, so the
 * policy applies to the production build only.
 */

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self'",
  'frame-src https:',
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** HSTS only for a site served over https (APP_BASE_URL): never pin plain-http local development. */
export function securityHeaders(appBaseUrl: string | null): Record<string, string> {
  return {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    ...(appBaseUrl?.startsWith('https://')
      ? { 'strict-transport-security': 'max-age=31536000' }
      : {}),
  };
}

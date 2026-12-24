/**
 * Centralized API & WebSocket endpoint resolver for both local Vite dev proxy
 * and production Cloudflare Pages deployments connected to a remote / Cloudflare Tunnel backend.
 */

function stripTrailingSlash(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

const OVERRIDE_KEY = 'rin_api_base_url';

/**
 * Another backend for this browser: ?api=https://api.example.com, or ?api=reset. Only while developing.
 * Everywhere else a link could then send his key and his data to a server of its choice, so a value
 * that is still stored from before goes away.
 */
function overrideForDevelopment(): string {
  if (typeof window === 'undefined') return '';
  try {
    const wanted = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('api') : 'reset';
    if (wanted?.toLowerCase() === 'reset') window.localStorage.removeItem(OVERRIDE_KEY);
    else if (wanted) window.localStorage.setItem(OVERRIDE_KEY, stripTrailingSlash(wanted));
    return stripTrailingSlash(window.localStorage.getItem(OVERRIDE_KEY) ?? '');
  } catch {
    return ''; // No storage in this browser
  }
}

export function getApiBaseUrl(): string {
  const override = overrideForDevelopment();
  if (override) return override;
  // Set at build time
  const envBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  return envBase ? stripTrailingSlash(envBase) : '';
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function wsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;

  const envWs = (import.meta.env.VITE_WS_BASE_URL as string | undefined) ?? '';
  if (envWs.trim()) {
    return `${stripTrailingSlash(envWs)}${normalizedPath}`;
  }

  const apiBase = getApiBaseUrl();
  if (apiBase) {
    const wsBase = apiBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsBase}${normalizedPath}`;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalizedPath}`;
}

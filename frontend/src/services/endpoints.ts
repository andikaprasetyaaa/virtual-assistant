/**
 * Centralized API & WebSocket endpoint resolver for both local Vite dev proxy
 * and production Cloudflare Pages deployments connected to a remote / Cloudflare Tunnel backend.
 */

function stripTrailingSlash(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function getApiBaseUrl(): string {
  // 1) Optional runtime override via ?api=https://api.example.com (or ?api=reset to clear)
  if (typeof window !== 'undefined') {
    const qp = new URLSearchParams(window.location.search).get('api');
    if (qp) {
      if (qp.toLowerCase() === 'reset') {
        try {
          window.localStorage.removeItem('rin_api_base_url');
        } catch {
          // Ignore storage errors
        }
      } else {
        const cleaned = stripTrailingSlash(qp);
        try {
          window.localStorage.setItem('rin_api_base_url', cleaned);
        } catch {
          // Ignore storage errors in private contexts
        }
        return cleaned;
      }
    }
    try {
      const stored = window.localStorage.getItem('rin_api_base_url');
      if (stored) return stripTrailingSlash(stored);
    } catch {
      // Ignore storage errors
    }
  }

  // 2) Build-time Cloudflare Pages / Vite environment variable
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

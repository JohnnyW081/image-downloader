/**
 * api/proxy.js — Vercel Serverless CORS 代理
 *
 * 部署到 Vercel 后自动成为 API 接口。
 * 用法：GET /api/proxy?url=https://example.com
 */

const MAX_REDIRECTS = 5;
const TIMEOUT = 20000;

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
];

function corsHeaders(headers = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type, X-Proxy-Status',
    'X-Proxy-Status': 'vercel',
    ...headers,
  };
}

function errorResponse(message, status = 500) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json' }),
  });
}

export default async function handler(request) {
  // OPTIONS 预检
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorResponse('Method not allowed', 405);
  }

  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get('url');

  if (!targetUrl) {
    return errorResponse('Missing "url" parameter', 400);
  }

  // 验证 URL
  let target;
  try {
    target = new URL(targetUrl);
    if (!['http:', 'https:'].includes(target.protocol)) {
      return errorResponse('Only HTTP(S) URLs are supported', 400);
    }
  } catch {
    return errorResponse('Invalid URL', 400);
  }

  // 禁止内网
  const host = target.hostname.toLowerCase();
  if (/^(localhost|127\.|0\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|\[::1\])/.test(host)) {
    return errorResponse('Forbidden', 403);
  }

  // 选 UA
  const hash = [...targetUrl].reduce((a, c) => a + c.charCodeAt(0), 0);
  const ua = USER_AGENTS[hash % USER_AGENTS.length];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);

    let response = await fetch(targetUrl, {
      method: request.method,
      headers: {
        'User-Agent': ua,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Referer': target.origin,
        'Origin': target.origin,
      },
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);

    // 跟踪重定向
    let redirects = 0;
    while (response.status >= 300 && response.status < 400 && redirects < MAX_REDIRECTS) {
      const location = response.headers.get('Location');
      if (!location) break;
      response = await fetch(new URL(location, targetUrl), {
        headers: { 'User-Agent': ua },
        redirect: 'manual',
      });
      redirects++;
    }

    // 构造响应
    const resHeaders = corsHeaders({
      'Content-Type': response.headers.get('Content-Type') || 'text/plain',
      'Cache-Control': response.headers.get('Cache-Control') || 'public, max-age=300',
      'X-Proxy-Redirects': String(redirects),
    });

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: resHeaders,
    });

  } catch (err) {
    if (err.name === 'AbortError') {
      return errorResponse('Request timeout', 504);
    }
    return errorResponse(`Fetch failed: ${err.message}`, 502);
  }
}

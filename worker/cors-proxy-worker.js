/**
 * cors-proxy-worker.js — Cloudflare Worker CORS 代理
 * 
 * 部署到 Cloudflare Workers（免费版每天 10 万次请求）
 * 用于替代不可靠的第三方 CORS 代理
 * 
 * 部署方式：
 *   1. 登录 https://dash.cloudflare.com
 *   2. 进入 Workers & Pages
 *   3. 创建新的 Worker
 *   4. 粘贴本文件内容
 *   5. 部署
 * 
 * 使用方式（更新 app.js 中的代理列表）：
 *   https://你的worker域名.workers.dev/?url=目标网址
 */

// 允许的来源。开放 * 会让这个 Worker 变成任何人都能用的公开代理，
// 很快被拿去刷额度/做坏事，所以收紧到自己的站点 + 本地开发地址。
const ALLOWED_ORIGINS = [
  'https://johnnyw081.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
];

/**
 * 来源校验：浏览器 fetch 会带 Origin（或 Referer），据此挡掉外部滥用。
 * 两者都没有时放行，方便用 curl/脚本自测（风险可接受，仍受 SSRF 过滤保护）。
 */
function originAllowed(request) {
  const src = request.headers.get('Origin') || request.headers.get('Referer') || '';
  if (!src) return true;
  let host = '';
  try { host = new URL(src).origin; } catch { return false; }
  return ALLOWED_ORIGINS.includes(host);
}

// 允许的请求方法
const ALLOWED_METHODS = ['GET', 'HEAD', 'OPTIONS'];

// 最大重定向次数
const MAX_REDIRECTS = 5;

// 请求超时（毫秒）
const REQUEST_TIMEOUT = 20000;

// 用户代理列表（轮换使用，降低被屏蔽概率）
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
];

// ===================== 工具函数 =====================

function getClientIP(request) {
  return request.headers.get('CF-Connecting-IP') || 
         request.headers.get('X-Forwarded-For') || 
         'unknown';
}

function corsHeaders() {
  return new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type, X-Proxy-Status',
    'X-Proxy-Status': 'cloudflare-worker',
  });
}

function errorResponse(message, status = 500) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: corsHeaders(),
  });
}

/**
 * 根据目标 URL 选择更合适的 User-Agent
 */
function selectUserAgent(targetUrl) {
  const url = targetUrl.toLowerCase();
  if (url.includes('instagram.com') || url.includes('facebook.com') || url.includes('meta.')) {
    return USER_AGENTS[0]; // 桌面 Chrome
  }
  if (url.includes('m.') || url.includes('mobile')) {
    return USER_AGENTS[2]; // Mac Chrome（部分移动站更友好）
  }
  // 轮换使用
  const hash = [...targetUrl].reduce((acc, c) => acc + c.charCodeAt(0), 0);
  return USER_AGENTS[hash % USER_AGENTS.length];
}

/**
 * 构建请求头，尽量模拟真实浏览器
 */
function buildHeaders(request, targetUrl) {
  const headers = new Headers({
    'User-Agent': selectUserAgent(targetUrl),
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Cache-Control': 'no-cache',
    'Pragma': 'no-cache',
    'Referer': new URL(targetUrl).origin,
    'Origin': new URL(targetUrl).origin,
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
  });

  // 传递客户端的 Cookie（如果有）
  const clientCookie = request.headers.get('Cookie');
  if (clientCookie) {
    headers.set('Cookie', clientCookie);
  }

  // 传递客户端的 Authorization（如果有）
  const auth = request.headers.get('Authorization');
  if (auth) {
    headers.set('Authorization', auth);
  }

  return headers;
}

// ===================== 请求处理 =====================

async function handleRequest(request) {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');
  
  if (!targetUrl) {
    return errorResponse('Missing "url" query parameter', 400);
  }

  // 验证 URL 格式
  let target;
  try {
    target = new URL(targetUrl);
    if (!['http:', 'https:'].includes(target.protocol)) {
      return errorResponse('Only HTTP and HTTPS URLs are supported', 400);
    }
  } catch {
    return errorResponse('Invalid URL format', 400);
  }

  // 安全过滤：禁止内网地址
  const hostname = target.hostname.toLowerCase();
  const blocked = ['localhost', '127.0.0.1', '0.0.0.0', '192.168.', '10.', '172.16.', '172.17.', '172.18.', '172.19.', '172.20.', '172.21.', '172.22.', '172.23.', '172.24.', '172.25.', '172.26.', '172.27.', '172.28.', '172.29.', '172.30.', '172.31.', '::1', '[::1]'];
  if (blocked.some(p => hostname.startsWith(p) || hostname === p)) {
    return errorResponse('Access to internal resources is forbidden', 403);
  }

  // 构建请求
  const headers = buildHeaders(request, targetUrl);
  const fetchOptions = {
    method: request.method,
    headers: headers,
    redirect: 'manual', // 手动处理重定向
  };

  // 对于 POST 等请求，传递 body
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
    fetchOptions.body = request.body;
  }

  // 执行请求（带超时）
  let response;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    fetchOptions.signal = controller.signal;

    response = await fetch(targetUrl, fetchOptions);
    clearTimeout(timeoutId);
  } catch (err) {
    if (err.name === 'AbortError') {
      return errorResponse('Request timeout', 504);
    }
    return errorResponse(`Fetch failed: ${err.message}`, 502);
  }

  // 处理重定向（最多 MAX_REDIRECTS 次）
  let redirectCount = 0;
  while (response.status >= 300 && response.status < 400 && redirectCount < MAX_REDIRECTS) {
    const location = response.headers.get('Location');
    if (!location) break;

    const redirectUrl = new URL(location, targetUrl);
    try {
      response = await fetch(redirectUrl.toString(), fetchOptions);
      redirectCount++;
    } catch (err) {
      return errorResponse(`Redirect failed: ${err.message}`, 502);
    }
  }

  // 构建响应头
  const responseHeaders = corsHeaders();
  
  // 复制目标响应的关键头
  const passthroughHeaders = [
    'Content-Type', 'Content-Length', 'Content-Encoding',
    'Cache-Control', 'ETag', 'Last-Modified', 'Vary',
    'Set-Cookie', 'X-Frame-Options',
  ];
  
  passthroughHeaders.forEach(name => {
    const value = response.headers.get(name);
    if (value) responseHeaders.set(name, value);
  });

  // 如果重定向被截断，记录最终位置
  if (response.status >= 300 && response.status < 400) {
    responseHeaders.set('X-Proxy-Redirects', String(redirectCount));
  }

  // 添加代理统计信息
  responseHeaders.set('X-Proxy-Status', 'cloudflare-worker');
  responseHeaders.set('X-Proxy-Redirect-Count', String(redirectCount));

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

// ===================== 入口 =====================

export default {
  async fetch(request, env, ctx) {
    const method = request.method.toUpperCase();

    // OPTIONS 预检请求
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(),
      });
    }

    // 只允许 GET / HEAD / OPTIONS
    if (!ALLOWED_METHODS.includes(method)) {
      return errorResponse(`Method ${method} not allowed`, 405);
    }

    // 来源校验：挡掉非本站发起的调用
    if (!originAllowed(request)) {
      return errorResponse('Origin not allowed', 403);
    }

    // 健康检查：部署后用它确认 Worker 活着
    if (new URL(request.url).pathname === '/health') {
      return new Response(JSON.stringify({
        ok: true, service: 'imgdl-proxy',
        allowed_origins: ALLOWED_ORIGINS,
      }), { headers: corsHeaders() });
    }

    try {
      return await handleRequest(request);
    } catch (err) {
      return errorResponse(`Internal error: ${err.message}`);
    }
  }
};

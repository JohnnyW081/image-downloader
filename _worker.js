// 网页图片下载器 - Cloudflare Worker
// 部署方式：Cloudflare Drop（拖拽文件夹）
// 功能：输入网址 → 提取所有图片 → 选择 → 打包下载

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS 头
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // ===================== 路由 =====================

    // GET /api/fetch?url=XXX - 提取页面所有图片
    if (path === '/api/fetch' && request.method === 'GET') {
      return handleFetch(url, corsHeaders);
    }

    // GET /api/proxy?url=XXX - 代理图片（解决 CORS）
    if (path === '/api/proxy' && request.method === 'GET') {
      return handleProxy(url, corsHeaders);
    }

    // 默认：返回静态页面（优先使用 ASSETS 拉取静态文件）
    if (typeof env !== 'undefined' && env.ASSETS) {
      try {
        return await env.ASSETS.fetch(request);
      } catch (e) {
        // fallback
      }
    }
    return new Response('图片下载器 API 已运行', {
      status: 200,
      headers: { 'Content-Type': 'text/plain;charset=utf-8', ...corsHeaders },
    });
  },
};

// ===================== 提取图片 =====================

async function handleFetch(url, corsHeaders) {
  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) {
    return new Response(JSON.stringify({ error: '缺少 url 参数' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  try {
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });

    if (!response.ok) {
      return new Response(JSON.stringify({ error: `目标页面返回 ${response.status}` }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return new Response(JSON.stringify({ error: '目标不是 HTML 页面' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...corsHeaders },
      });
    }

    const html = await response.text();
    const pageUrl = new URL(targetUrl);
    const images = extractImages(html, pageUrl.origin, targetUrl);

    return new Response(JSON.stringify({
      url: targetUrl,
      title: extractTitle(html),
      total: images.length,
      images: images,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: '抓取失败: ' + err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }
}

function extractTitle(html) {
  const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return match ? match[1].trim() : '未知页面';
}

function extractImages(html, origin, baseUrl) {
  const images = [];
  const seen = new Set();

  // 1. 提取 <img> 标签
  const imgRegex = /<img[^>]+src\s*=\s*["']([^"'\s]+)["'][^>]*>/gi;
  let match;
  while ((match = imgRegex.exec(html)) !== null) {
    const rawSrc = match[1];
    tryAddImage(rawSrc, origin, baseUrl, images, seen, 'img');
  }

  // 2. 提取 <img> 标签 srcset 属性
  const srcsetRegex = /<img[^>]+srcset\s*=\s*["']([^"']+)["'][^>]*>/gi;
  while ((match = srcsetRegex.exec(html)) !== null) {
    const srcset = match[1];
    const urls = srcset.split(',').map(s => s.trim().split(/\s+/)[0]);
    for (const u of urls) {
      tryAddImage(u, origin, baseUrl, images, seen, 'srcset');
    }
  }

  // 3. 提取 data-src / data-original / data-lazy-src（懒加载图片）
  const dataSrcRegex = /data-(?:src|original|lazy-src|real-src)\s*=\s*["']([^"'\s]+)["']/gi;
  while ((match = dataSrcRegex.exec(html)) !== null) {
    tryAddImage(match[1], origin, baseUrl, images, seen, 'lazy');
  }

  // 4. 提取 CSS background-image
  const bgRegex = /background(?:-image)?\s*:\s*[^;]*?url\(["']?([^"'\s)]+)["']?\)/gi;
  while ((match = bgRegex.exec(html)) !== null) {
    tryAddImage(match[1], origin, baseUrl, images, seen, 'background');
  }

  // 5. 提取 <source> 标签（picture 元素）
  const sourceRegex = /<source[^>]+srcset\s*=\s*["']([^"']+)["'][^>]*>/gi;
  while ((match = sourceRegex.exec(html)) !== null) {
    const srcset = match[1];
    const urls = srcset.split(',').map(s => s.trim().split(/\s+/)[0]);
    for (const u of urls) {
      tryAddImage(u, origin, baseUrl, images, seen, 'source');
    }
  }

  // 6. 提取 <meta property="og:image">
  const ogRegex = /<meta[^>]+property\s*=\s*["']og:image["'][^>]+content\s*=\s*["']([^"'\s]+)["'][^>]*>/gi;
  while ((match = ogRegex.exec(html)) !== null) {
    tryAddImage(match[1], origin, baseUrl, images, seen, 'og');
  }

  // 排序：OG 图片优先，然后按出现顺序
  images.sort((a, b) => {
    if (a.type === 'og') return -1;
    if (b.type === 'og') return 1;
    return 0;
  });

  return images;
}

function tryAddImage(rawSrc, origin, baseUrl, images, seen, type) {
  if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.startsWith('blob:')) return;
  if (rawSrc.startsWith('//')) rawSrc = 'https:' + rawSrc;
  if (rawSrc.startsWith('/')) rawSrc = origin + rawSrc;
  if (!rawSrc.startsWith('http')) rawSrc = new URL(rawSrc, baseUrl).href;

  // 标准化 URL
  try {
    const parsed = new URL(rawSrc);
    rawSrc = parsed.href;
  } catch {
    return;
  }

  // 去重
  const key = rawSrc.replace(/https?:\/\//, '').split('?')[0];
  if (seen.has(key)) return;
  seen.add(key);

  // 过滤掉小图标（小于 1KB 的通常不是目标图片）
  const smallPattern = /(favicon|avatar|icon|logo|sprite|thumb|\.svg|pixel|tracking|beacon)/i;
  if (smallPattern.test(rawSrc) && !rawSrc.includes('image') && !rawSrc.includes('photo') && !rawSrc.includes('img')) {
    // 不排除，但标记
  }

  // 从 URL 猜测文件名
  const urlPath = rawSrc.split('?')[0];
  let fileName = urlPath.split('/').pop() || 'image.jpg';
  if (!fileName.includes('.')) fileName += '.jpg';

  // 从 URL 猜测尺寸
  const sizeMatch = rawSrc.match(/[?&](?:w|width|size)=(\d+)/i);
  const width = sizeMatch ? parseInt(sizeMatch[1]) : 0;

  images.push({
    url: rawSrc,
    fileName: fileName,
    width: width,
    type: type,
  });
}

// ===================== 代理图片 =====================

async function handleProxy(url, corsHeaders) {
  const imageUrl = url.searchParams.get('url');
  if (!imageUrl) {
    return new Response('缺少 url 参数', { status: 400, headers: corsHeaders });
  }

  try {
    const response = await fetch(imageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': new URL(imageUrl).origin,
      },
    });

    if (!response.ok) {
      return new Response(`代理失败: ${response.status}`, { status: response.status, headers: corsHeaders });
    }

    // 透传 Content-Type
    const contentType = response.headers.get('content-type') || 'image/jpeg';
    const contentLength = response.headers.get('content-length');

    // 返回图片内容 + CORS 头
    return new Response(response.body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': contentLength || '',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
      },
    });
  } catch (err) {
    return new Response(`代理失败: ${err.message}`, { status: 500, headers: corsHeaders });
  }
}

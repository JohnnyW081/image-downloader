/**
 * discoverer.js — 图片发现引擎
 * 
 * 从 HTML 文本中提取所有可能的图片 URL，支持 10+ 种策略：
 *   1. <img src>  — 基本图片标签
 *   2. <img srcset> / <img data-srcset> — 响应式/懒加载图片
 *   3. <img data-src> / data-original / data-lazy-src 等 — 各种懒加载属性
 *   4. <picture> → <source srcset> — Picture 元素
 *   5. <video poster> / <video> → <source> — 视频封面
 *   6. <svg> <image> / <use> — SVG 内嵌图片
 *   7. <a href> 图片链接 — 锚点指向图片文件
 *   8. CSS url() (inline style) — 内联样式中的背景图
 *   9. <style> 块中的 url() — CSS 样式块图片引用
 *  10. <link> favicon / apple-touch-icon — 网站图标
 *  11. <meta> og:image / twitter:image — 社交分享图
 *  12. <link rel="preload" as="image"> — 预加载图片
 *  13. <object> / <embed> — 嵌入式对象
 *  14. 综合正则扫描 — 兜底策略，全文匹配图片URL
 */

(function () {
  'use strict';

  // ===================== 常量 =====================

  /** 常见图片扩展名正则 */
  const IMAGE_EXT_RE = /\.(bmp|gif|ico|jfif|jpe?g|png|svg|tiff?|webp|avif)([?#].*)?$/i;

  /** 懒加载 data-* 属性名列表（按常见程度排序） */
  const LAZY_ATTRS = [
    'data-src', 'data-original', 'data-original-src', 'data-lazy-src',
    'data-lazy', 'data-echo', 'data-lazyload', 'data-src-retina',
    'data-full-src', 'data-large-src', 'data-normal-src',
    'data-real-src', 'data-img', 'data-img-src', 'data-load',
    'data-url', 'data-backup', 'data-file', 'data-image'
  ];

  // ===================== URL 工具函数 =====================

  function parseImageUrl(raw, pageUrl, origin) {
    if (!raw || typeof raw !== 'string') return null;
    raw = raw.trim();
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return null;
    if (raw.startsWith('//')) raw = 'https:' + raw;
    if (raw.startsWith('/')) raw = origin + raw;
    if (!raw.startsWith('http')) {
      try { raw = new URL(raw, pageUrl).href; } catch { return null; }
    }
    try {
      const parsed = new URL(raw);
      // 过滤掉纯 javascript: 和 mailto: 等
      if (!['http:', 'https:'].includes(parsed.protocol)) return null;
      return parsed.href;
    } catch { return null; }
  }

  function makeDedupKey(url) {
    // 去掉协议和查询参数用于去重
    try {
      const u = new URL(url);
      return u.hostname + u.pathname.replace(/\/+/g, '/');
    } catch {
      return url.replace(/https?:\/\//, '').split('?')[0];
    }
  }

  // ===================== URL 发现策略 =====================

  /**
   * 创建图片收集器
   * @param {string} pageUrl
   * @param {string} origin
   * @returns {{ images: Array, seen: Set, add: Function, addAll: Function, dedupKey: Function }}
   */
  function createCollector(pageUrl, origin) {
    const images = [];
    const seen = new Set();

    function add(rawSrc, sourceType) {
      const url = parseImageUrl(rawSrc, pageUrl, origin);
      if (!url) return false;
      // 过滤动图（GIF 是动图主格式，WebP 可能是动图但不强制排除）
      try {
        const path = new URL(url).pathname.toLowerCase();
        if (/\.gif(\?|#|$)/.test(path)) return false;
      } catch {}
      const key = makeDedupKey(url);
      if (seen.has(key)) return false;
      seen.add(key);
      const pathname = new URL(url).pathname;
      let fileName = pathname.split('/').pop() || 'image.jpg';
      if (!fileName.includes('.')) fileName += '.jpg';
      images.push({ url, fileName, sourceType });
      return true;
    }

    function addAll(urls, sourceType) {
      let count = 0;
      if (urls) urls.forEach(u => { if (add(u, sourceType)) count++; });
      return count;
    }

    return { images, seen, add, addAll };
  }

  /**
   * 从 srcset 属性解析所有 URL
   */
  function parseSrcset(srcset) {
    if (!srcset) return [];
    return srcset.split(',')
      .map(s => s.trim().split(/\s+/)[0])
      .filter(Boolean);
  }

  /**
   * 从 CSS text 中提取所有 url() 引用
   */
  function extractUrlsFromCss(cssText) {
    const urls = [];
    const regex = /url\(\s*["']?(?!data:)([^"'\s)]+)["']?\s*\)/gi;
    let match;
    while ((match = regex.exec(cssText)) !== null) {
      urls.push(match[1].trim());
    }
    return urls;
  }

  // ===================== 主发现函数 =====================

  /**
   * 从 HTML 文本中提取所有图片
   * @param {string} html - 目标页面的完整 HTML
   * @param {string} pageUrl - 目标页面的 URL
   * @returns {{ title: string, total: number, images: Array }}
   */
  function parseImagesFromHtml(html, pageUrl) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const origin = new URL(pageUrl).origin;
    const c = createCollector(pageUrl, origin);

    // ---- 1. <img src> ----
    doc.querySelectorAll('img[src]').forEach(img => {
      c.add(img.getAttribute('src'), 'img');
    });

    // ---- 2. <img srcset> / <img data-srcset> ----
    doc.querySelectorAll('img[srcset]').forEach(img => {
      c.addAll(parseSrcset(img.getAttribute('srcset')), 'srcset');
    });
    doc.querySelectorAll('img[data-srcset]').forEach(img => {
      c.addAll(parseSrcset(img.getAttribute('data-srcset')), 'lazy-srcset');
    });

    // ---- 3. 各种懒加载 data-* 属性 ----
    LAZY_ATTRS.forEach(attr => {
      doc.querySelectorAll('[' + attr + ']').forEach(el => {
        c.add(el.getAttribute(attr), 'lazy-' + attr);
      });
    });

    // ---- 4. <picture> → <source srcset> / <source data-srcset> ----
    doc.querySelectorAll('source[srcset]').forEach(s => {
      c.addAll(parseSrcset(s.getAttribute('srcset')), 'source');
    });
    doc.querySelectorAll('source[data-srcset]').forEach(s => {
      c.addAll(parseSrcset(s.getAttribute('data-srcset')), 'lazy-source');
    });

    // ---- 5. <video poster> / <video> → <source> ----
    doc.querySelectorAll('video[poster]').forEach(v => {
      c.add(v.getAttribute('poster'), 'video-poster');
    });

    // ---- 6. <svg> <image> / <use> ----
    doc.querySelectorAll('svg image').forEach(img => {
      const href = img.getAttribute('xlink:href') || img.getAttribute('href');
      if (href) c.add(href, 'svg-image');
    });
    doc.querySelectorAll('svg use').forEach(use => {
      const href = use.getAttribute('xlink:href') || use.getAttribute('href');
      // <use> 通常引用 <symbol> 片段 (如 #icon-xyz)，跳过不完整的引用
      if (href && !href.startsWith('#')) c.add(href, 'svg-use');
    });

    // ---- 7. <a href> 图片链接 ----
    doc.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      // 只收集指向图片文件的链接
      if (IMAGE_EXT_RE.test(href.split('?')[0]) || href.startsWith('data:image')) {
        c.add(href, 'link');
      }
    });

    // ---- 8. CSS url() 从内联 style ----
    doc.querySelectorAll('[style]').forEach(el => {
      const styleText = el.getAttribute('style');
      if (styleText) {
        c.addAll(extractUrlsFromCss(styleText), 'css-inline');
      }
    });

    // ---- 9. <style> 块中的 url() ----
    doc.querySelectorAll('style').forEach(style => {
      c.addAll(extractUrlsFromCss(style.textContent), 'css-block');
    });

    // ---- 10. <link> favicon / apple-touch-icon ----
    doc.querySelectorAll('link[rel*="icon"],link[rel="apple-touch-icon"],link[rel="apple-touch-icon-precomposed"]').forEach(link => {
      const href = link.getAttribute('href');
      if (href) c.add(href, 'icon');
    });

    // ---- 11. <meta> og:image / twitter:image ----
    const metaSelectors = [
      'meta[property="og:image"]', 'meta[property="og:image:url"]',
      'meta[property="og:image:secure_url"]', 'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]'
    ];
    metaSelectors.forEach(sel => {
      const meta = doc.querySelector(sel);
      if (meta) c.add(meta.getAttribute('content'), 'meta');
    });

    // ---- 12. <link rel="preload" as="image"> ----
    doc.querySelectorAll('link[rel="preload"][as="image"][href]').forEach(link => {
      c.add(link.getAttribute('href'), 'preload');
    });

    // ---- 13. <object> / <embed> ----
    doc.querySelectorAll('object[data]').forEach(obj => {
      c.add(obj.getAttribute('data'), 'object');
    });
    doc.querySelectorAll('embed[src]').forEach(emb => {
      c.add(emb.getAttribute('src'), 'embed');
    });

    // ---- 14. 综合正则兜底 — 在全文 HTML 中匹配图片 URL ----
    const globalUrlRegex = /["'( ]((?:https?:\/\/[^"')\s]+)?\/[^"')\s]*\.(bmp|gif|ico|jfif|jpe?g|png|svg|tiff?|webp|avif)(?:[?#][^"')\s]*)?)["') ]/gi;
    let match;
    while ((match = globalUrlRegex.exec(html)) !== null) {
      c.add(match[1], 'regex-fallback');
    }

    const title = doc.querySelector('title')?.textContent?.trim() || '未知页面';

    return {
      title,
      total: c.images.length,
      images: c.images,
      // 按来源统计（调试用）
      sourceStats: countBy(c.images, 'sourceType')
    };
  }

  function countBy(arr, key) {
    const stats = {};
    arr.forEach(item => {
      const k = item[key] || 'unknown';
      stats[k] = (stats[k] || 0) + 1;
    });
    return stats;
  }

  // ===================== 导出 =====================

  window.ID = window.ID || {};
  window.ID.discoverer = { parseImagesFromHtml };
})();

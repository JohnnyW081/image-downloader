/**
 * downloader.js — 下载管理器
 *
 * 支持单张下载和多张打包 ZIP 下载。
 * 图片通过 CORS 代理获取以避免跨域限制。
 */

(function () {
  'use strict';

  // ===================== 常量 =====================

  /** 默认代理（实际由 app.js 的 CORS_PROXIES 覆盖，这里只做兜底） */
  const DEFAULT_IMG_PROXY = 'https://imgdl-proxy.279293606.workers.dev/?url=';

  /** 单次请求默认超时。公共代理常年超时，超过 8s 基本没救，早点换下一个。 */
  const DEFAULT_TIMEOUT = 8000;

  // ===================== 工具函数 =====================

  function getExt(filename) {
    const dot = filename.lastIndexOf('.');
    return dot > 0 ? filename.substring(dot).toLowerCase() : '.jpg';
  }

  function safeFileName(name) {
    return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'image';
  }

  // ===================== 下载函数 =====================

  /**
   * 依次尝试代理列表，返回第一个成功的 fetch 响应
   */
  async function fetchWithFallback(url, proxies) {
    const tried = [];
    let lastErr = null;
    for (const proxy of proxies) {
      const name = typeof proxy === 'string' ? 'proxy' : (proxy.name || 'proxy');
      const base = typeof proxy === 'string' ? proxy : proxy.url;
      const timeout = (typeof proxy === 'object' && proxy.timeout) || DEFAULT_TIMEOUT;
      try {
        const proxyUrl = base + encodeURIComponent(url);
        const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(timeout) });
        if (res.ok) return await res.blob();
        lastErr = new Error(`${name}: HTTP ${res.status}`);
        tried.push(`${name}(${res.status})`);
      } catch (e) {
        const isTimeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
        lastErr = new Error(`${name}: ${isTimeout ? `超时 ${timeout}ms` : (e.message || '失败')}`);
        tried.push(`${name}(${isTimeout ? '超时' : '错误'})`);
      }
    }
    // 把每个代理的失败原因都带出来，用户才知道为什么失败
    const detail = tried.length ? `（已尝试 ${tried.length} 个：${tried.join('、')}）` : '';
    throw new Error(`所有代理均失败${detail}`);
  }

  /**
   * 下载单张图片
   * @param {{ url: string, fileName: string }} img
   * @param {Array} proxies - 代理列表 [{name, url}]
   */
  async function downloadSingle(img, proxies) {
    const blob = await fetchWithFallback(img.url, proxies);
    const ext = getExt(img.fileName);
    const name = safeFileName(img.fileName.includes('.') ? img.fileName : `image${ext}`);
    saveAs(blob, name);
    return { success: true, name };
  }

  /**
   * 批量下载并打包 ZIP
   * @param {Array} images - 图片对象数组
   * @param {Array} proxies - 代理列表 [{name, url}]
   * @param {Function} onProgress - (current, total, status) => void
   * @returns {{ success: boolean, completed: number, total: number, errors: number }}
   */
  async function downloadZip(images, proxies, onProgress) {
    const zip = new JSZip();
    let completed = 0;
    let errors = 0;
    const total = images.length;

    for (let i = 0; i < total; i++) {
      const img = images[i];
      try {
        onProgress(i + 1, total, `下载中: ${truncateLabel(img.fileName, 25)} (${i + 1}/${total})`);
        const blob = await fetchWithFallback(img.url, proxies);
        const ext = getExt(img.fileName);
        const name = safeFileName(img.fileName.includes('.') ? img.fileName : `image_${i + 1}${ext}`);
        zip.file(name, blob);
        completed++;
      } catch (e) {
        errors++;
        console.warn('跳过:', img.fileName, e.message);
      }
    }

    if (completed === 0) {
      return { success: false, completed: 0, total, errors };
    }

    onProgress(total, total, '正在打包 ZIP...');

    const zipBlob = await zip.generateAsync({ type: 'blob' }, (meta) => {
      onProgress(total, total, `压缩中 ${Math.round(meta.percent)}%`);
    });

    const zipName = `images_${completed}张.zip`;
    saveAs(zipBlob, zipName);

    return { success: true, completed, total, errors };
  }

  function truncateLabel(str, len) {
    return str.length > len ? str.substring(0, len) + '…' : str;
  }

  // ===================== 导出 =====================

  window.ID = window.ID || {};
  window.ID.downloader = { downloadSingle, downloadZip };
})();

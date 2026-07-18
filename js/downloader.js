/**
 * downloader.js — 下载管理器
 *
 * 支持单张下载和多张打包 ZIP 下载。
 * 图片通过 CORS 代理获取以避免跨域限制。
 */

(function () {
  'use strict';

  // ===================== 常量 =====================

  /** CORS 图片代理（与 app.js 共用配置，此处为默认值，实际由 app.js 覆盖） */
  const DEFAULT_IMG_PROXY = 'https://api.allorigins.win/raw?url=';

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
    let lastErr = null;
    for (const proxy of proxies) {
      try {
        const proxyUrl = (typeof proxy === 'string' ? proxy : proxy.url) + encodeURIComponent(url);
        const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(15000) });
        if (res.ok) return await res.blob();
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('所有代理均失败');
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

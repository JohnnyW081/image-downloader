/**
 * app.js — 应用主入口
 *
 * 协调 discoverer / downloader / ui 三个模块，管理全局状态。
 */

(function () {
  'use strict';

  // ===================== 配置 =====================

  const CORS_PROXY = 'https://api.allorigins.win/raw?url=';

  // ===================== 状态 =====================

  /** @type {Array} 当前页面的全部图片 */
  let allImages = [];

  /** @type {Set<number>} 被选中的图片索引 */
  let selectedIndices = new Set();

  // ===================== 初始化 =====================

  function init() {
    bindEvents();
    console.log('🔧 网页图片下载器 v2 已启动');
    console.log('   📁 discoverer: 14 种图片发现策略');
    console.log('   📦 downloader: 单张 + ZIP 打包');
    console.log('   🎨 UI: 过滤、分类、来源标签');
  }

  function bindEvents() {
    const urlInput = document.getElementById('urlInput');
    const fetchBtn = document.getElementById('fetchBtn');

    // 自动补全 http://
    urlInput.addEventListener('blur', () => {
      let val = urlInput.value.trim();
      if (val && !val.startsWith('http://') && !val.startsWith('https://')) {
        urlInput.value = 'https://' + val;
      }
    });

    urlInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') fetchBtn.click();
    });

    fetchBtn.addEventListener('click', onFetch);
  }

  // ===================== 主流程 =====================

  async function onFetch() {
    const urlInput = document.getElementById('urlInput');
    const url = urlInput.value.trim();

    if (!url) {
      ID.ui.showToast('请输入网址', true);
      return;
    }

    ID.ui.setLoading(true);
    ID.ui.showState('loading', `正在抓取 ${url} ...`);

    try {
      // 1. 通过 CORS 代理获取页面 HTML
      const proxyUrl = CORS_PROXY + encodeURIComponent(url);
      const res = await fetch(proxyUrl);

      if (!res.ok) {
        throw { msg: '代理请求失败', detail: `HTTP ${res.status} — 代理服务返回错误` };
      }

      const htmlText = await res.text();

      // 检测是否返回了非 HTML 内容（代理可能出错）
      if (htmlText.startsWith('{') || htmlText.startsWith('<')) {
        // 正常 HTML 应以 <!DOCTYPE 或 <html 开头
      }

      // 2. 解析 HTML 提取图片
      const data = ID.discoverer.parseImagesFromHtml(htmlText, url);

      if (data.images.length === 0) {
        ID.ui.showState('empty', '页面中没有找到图片');
        return;
      }

      // 3. 保存状态并渲染
      allImages = data.images;
      selectedIndices = new Set(allImages.map((_, i) => i)); // 默认全选

      ID.ui.renderImageGrid(allImages, selectedIndices, {
        title: data.title,
        onDownload: handleDownload
      });

      const msg = `✅ 找到 ${data.total} 张图片（${Object.entries(data.sourceStats).map(([k, v]) => `${k}:${v}`).join(', ')}）`;
      ID.ui.showToast(msg, false, 2000);

    } catch (err) {
      const msg = err.msg || err.message || '未知错误';
      const detail = err.detail || '';
      ID.ui.showState('error', { msg, detail });
      ID.ui.showToast('❌ ' + msg, true);
    } finally {
      ID.ui.setLoading(false);
    }
  }

  // ===================== 下载处理 =====================

  async function handleDownload() {
    if (selectedIndices.size === 0) {
      ID.ui.showToast('请先选择要下载的图片', true);
      return;
    }

    const selected = allImages.filter((_, i) => selectedIndices.has(i));

    if (selected.length === 1) {
      // 单张下载
      ID.ui.showProgress(true);
      ID.ui.updateProgress(0, 1, '正在下载...');
      try {
        await ID.downloader.downloadSingle(selected[0], CORS_PROXY);
        ID.ui.showToast('✅ 已下载');
      } catch (err) {
        ID.ui.showToast(`下载失败: ${err.message}`, true);
      } finally {
        ID.ui.showProgress(false);
      }
      return;
    }

    // 多张打包 ZIP
    ID.ui.showProgress(true);
    ID.ui.updateProgress(0, selected.length, '准备中...');

    const result = await ID.downloader.downloadZip(selected, CORS_PROXY, (current, total, status) => {
      ID.ui.updateProgress(current, total, status);
    });

    ID.ui.showProgress(false);

    if (result.success) {
      ID.ui.showToast(`✅ 已下载 ${result.completed}/${result.total} 张图片` +
        (result.errors > 0 ? `（${result.errors} 张跳过）` : ''));
    } else {
      ID.ui.showToast('下载失败，所有图片都无法获取', true);
    }
  }

  // ===================== 启动 =====================

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 给 ui.js 暴露 IMG_PROXY 配置
  window.ID = window.ID || {};
  window.ID.app = { IMG_PROXY: CORS_PROXY };

})();

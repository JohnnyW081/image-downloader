/**
 * app.js — 应用主入口
 *
 * 协调 discoverer / downloader / ui 三个模块，管理全局状态。
 */

(function () {
  'use strict';

  // ===================== 配置 =====================

  /** Vercel 代理地址（自动检测） */
  function getVercelProxy() {
    // 如果部署在 Vercel 上，自动拼接 API 地址
    if (window.location.hostname.endsWith('.vercel.app') || window.location.hostname === 'localhost') {
      return window.location.origin + '/api/proxy?url=';
    }
    return null;
  }

  /** CORS 代理列表（按优先级排序，自动切换） */
  const CORS_PROXIES = [];

  // 自动添加 Vercel 代理（如果在 Vercel 上运行）
  const vercelProxy = getVercelProxy();
  if (vercelProxy) {
    CORS_PROXIES.push({ name: '自建代理', url: vercelProxy });
  }

  // 添加免费公共代理作为后备
  CORS_PROXIES.push(
    { name: 'allOrigins', url: 'https://api.allorigins.win/raw?url=' },
    { name: 'corsproxy.io', url: 'https://corsproxy.io/?' },
    { name: 'codetabs', url: 'https://api.codetabs.com/v1/proxy?quest=' }
  );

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

    let lastError = null;
    let htmlText = null;
    let usedProxy = null;

    // 遍历代理列表，直到成功
    for (const proxy of CORS_PROXIES) {
      try {
        ID.ui.showState('loading', `正在通过 ${proxy.name} 抓取 ${url} ...`);
        const proxyUrl = proxy.url + encodeURIComponent(url);
        const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(15000) });

        if (!res.ok) {
          lastError = { msg: '代理请求失败', detail: `${proxy.name} 返回 HTTP ${res.status}` };
          continue;
        }

        htmlText = await res.text();
        if (!htmlText || htmlText.length < 50) {
          lastError = { msg: '代理返回内容为空', detail: `${proxy.name} 返回空响应` };
          continue;
        }

        usedProxy = proxy.name;
        break;
      } catch (err) {
        lastError = { msg: err.message || '请求失败', detail: `通过 ${proxy.name} 请求时出错` };
        continue;
      }
    }

    if (!htmlText) {
      ID.ui.showState('error', {
        msg: '所有代理均失败',
        detail: `已尝试 ${CORS_PROXIES.length} 个代理。最后错误: ${lastError?.msg} ${lastError?.detail || ''}`
      });
      ID.ui.showToast('❌ 代理请求全部失败，稍后再试', true);
      ID.ui.setLoading(false);
      return;
    }

    try {
      // 解析 HTML 提取图片
      const data = ID.discoverer.parseImagesFromHtml(htmlText, url);

      if (data.images.length === 0) {
        ID.ui.showState('empty', '页面中没有找到图片');
        return;
      }

      // 保存状态并渲染
      allImages = data.images;
      selectedIndices = new Set(allImages.map((_, i) => i)); // 默认全选

      ID.ui.renderImageGrid(allImages, selectedIndices, {
        title: data.title + ` (via ${usedProxy})`,
        onDownload: handleDownload
      });

      const msg = `✅ ${usedProxy} 找到 ${data.total} 张（${Object.entries(data.sourceStats).map(([k, v]) => `${k}:${v}`).join(', ')}）`;
      ID.ui.showToast(msg, false, 2000);

    } catch (err) {
      ID.ui.showState('error', { msg: '解析失败', detail: err.message || '未知错误' });
      ID.ui.showToast('❌ 解析失败', true);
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
      ID.ui.showProgress(true);
      ID.ui.updateProgress(0, 1, '正在下载...');
      try {
        await ID.downloader.downloadSingle(selected[0], CORS_PROXIES);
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

    const result = await ID.downloader.downloadZip(selected, CORS_PROXIES, (current, total, status) => {
      ID.ui.updateProgress(current, total, status);
    });

    ID.ui.showProgress(false);

    if (result.success) {
      ID.ui.showToast(`✅ 已下载 ${result.completed}/${result.total} 张` +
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

  // 给其他模块暴露配置
  window.ID = window.ID || {};
  window.ID.app = {};
  window.ID.CORS_PROXIES = CORS_PROXIES;

})();

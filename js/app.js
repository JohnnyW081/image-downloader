/**
 * app.js — 应用主入口
 *
 * 协调 discoverer / downloader / ui 三个模块，管理全局状态。
 */

(function () {
  'use strict';

  // ===================== 配置 =====================

  /**
   * 自建 Cloudflare Worker 代理。
   *
   * 为什么必须有它：浏览器同源策略不允许 JS 读取别的网站的 HTML，
   * 所以「抓任意网页」必须有服务端代取。免费公共 CORS 代理已全部失效
   * （实测 allorigins 超时、corsproxy 403、codetabs 超时），
   * 只有自己的 Worker 稳定。源码见 worker/cors-proxy-worker.js。
   *
   * 该 Worker 只允许本站 Origin 调用，部署命令见 README。
   */
  const WORKER_PROXY = 'https://imgdl-proxy.279293606.workers.dev/?url=';

  /** Vercel 代理地址（自动检测，兼容旧部署方式） */
  function getVercelProxy() {
    if (window.location.hostname.endsWith('.vercel.app') || window.location.hostname === 'localhost') {
      return window.location.origin + '/api/proxy?url=';
    }
    return null;
  }

  /**
   * CORS 代理列表，按优先级自动切换。
   * 注意：公共代理只留作兜底，不要依赖它们——随时可能挂。
   */
  const CORS_PROXIES = [
    { name: '自建Worker', url: WORKER_PROXY, timeout: 8000 },
  ];

  const vercelProxy = getVercelProxy();
  if (vercelProxy) {
    CORS_PROXIES.push({ name: 'Vercel代理', url: vercelProxy, timeout: 8000 });
  }

  CORS_PROXIES.push(
    { name: 'allOrigins', url: 'https://api.allorigins.win/raw?url=', timeout: 5000 },
    { name: 'corsproxy.io', url: 'https://corsproxy.io/?', timeout: 5000 }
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

    // 遍历代理列表，直到成功。加总时限，避免多通道串行把界面拖到 20s+。
    const failures = [];
    const deadline = Date.now() + 12000;
    for (const proxy of CORS_PROXIES) {
      const left = deadline - Date.now();
      if (left < 1500) {                     // 剩太少就不试了，直接报错
        failures.push(`${proxy.name}:跳过(总时限)`);
        continue;
      }
      const timeout = Math.min(proxy.timeout || 8000, left);
      try {
        ID.ui.showState('loading', `正在通过 ${proxy.name} 抓取 ${url} ...`);
        const proxyUrl = proxy.url + encodeURIComponent(url);
        const res = await fetch(proxyUrl, { signal: AbortSignal.timeout(timeout) });

        if (!res.ok) {
          // 403/419 多为目标站反爬，提示要能区分开
          const hint = res.status === 403 || res.status === 419
            ? '（目标站拒绝非浏览器访问）'
            : '';
          lastError = { msg: `HTTP ${res.status}`, detail: `${proxy.name}${hint}` };
          failures.push(`${proxy.name}:${res.status}${hint}`);
          continue;
        }

        htmlText = await res.text();
        if (!htmlText || htmlText.length < 50) {
          lastError = { msg: '返回内容为空', detail: proxy.name };
          failures.push(`${proxy.name}:空响应`);
          continue;
        }

        usedProxy = proxy.name;
        break;
      } catch (err) {
        const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
        lastError = {
          msg: isTimeout ? `超时 ${timeout}ms` : (err.message || '请求失败'),
          detail: proxy.name
        };
        failures.push(`${proxy.name}:${isTimeout ? '超时' : '错误'}`);
        continue;
      }
    }

    if (!htmlText) {
      ID.ui.showState('error', {
        msg: '抓取失败',
        detail: `已尝试 ${CORS_PROXIES.length} 个通道 — ${failures.join('、')}。`
              + ` 若是 403/419，说明目标网站禁止自动抓取，换个网址试试。`
      });
      ID.ui.showToast('❌ 抓取失败，请看下方原因', true);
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

      // 过滤小尺寸图片（探测实际宽高，剔除过小的）
      ID.ui.showState('loading', '正在检测图片尺寸，过滤小图...');
      const MIN_DIM = 200; // 宽或高小于 200px 视为小图剔除
      const filtered = await filterSmallImages(data.images, CORS_PROXIES, MIN_DIM);
      const removedSmall = data.images.length - filtered.length;

      if (filtered.length === 0) {
        ID.ui.showState('empty', `找到 ${data.images.length} 张，但均为小尺寸图片（<${MIN_DIM}px），已全部过滤`);
        return;
      }

      // 保存状态并渲染
      allImages = filtered;
      selectedIndices = new Set(allImages.map((_, i) => i)); // 默认全选

      ID.ui.renderImageGrid(allImages, selectedIndices, {
        title: data.title + ` (via ${usedProxy})`,
        onDownload: handleDownload
      });

      const filterNote = removedSmall > 0 ? `，已过滤 ${removedSmall} 张小图` : '';
      const msg = `✅ ${usedProxy} 找到 ${data.total} 张（${Object.entries(data.sourceStats).map(([k, v]) => `${k}:${v}`).join(', ')}）${filterNote}`;
      ID.ui.showToast(msg, false, 2000);

    } catch (err) {
      ID.ui.showState('error', { msg: '解析失败', detail: err.message || '未知错误' });
      ID.ui.showToast('❌ 解析失败', true);
    } finally {
      ID.ui.setLoading(false);
    }
  }

  // ===================== 小尺寸图片过滤 =====================

  /**
   * 探测图片实际尺寸，过滤掉宽或高小于 minDim 的图片
   * @param {Array} images - 图片对象数组
   * @param {Array} proxies - 代理列表
   * @param {number} minDim - 最小边长阈值
   * @returns {Promise<Array>}
   */
  async function filterSmallImages(images, proxies, minDim) {
    const IMG_PROXY = proxies.find(p => p && p.url)?.url || 'https://api.allorigins.win/raw?url=';
    const result = [];

    // 分批并行探测尺寸，避免一次加载太多
    const CONCURRENCY = 10;
    for (let i = 0; i < images.length; i += CONCURRENCY) {
      const batch = images.slice(i, i + CONCURRENCY);
      const dims = await Promise.all(batch.map(img => probeImageSize(img, IMG_PROXY)));

      batch.forEach((img, j) => {
        const d = dims[j];
        // 尺寸探测失败（如加载超时/损坏）也保留，避免误杀
        if (d && (d.w < minDim || d.h < minDim)) {
          return; // 小图，剔除
        }
        result.push(img);
      });
    }
    return result;
  }

  /**
   * 探测单张图片的宽高
   * @param {{url:string}} img
   * @param {string} imgProxy
   * @returns {Promise<{w:number,h:number}|null>}
   */
  function probeImageSize(img, imgProxy) {
    return new Promise(resolve => {
      const probe = new Image();
      let settled = false;
      const done = (d) => {
        if (!settled) { settled = true; resolve(d); }
      };
      probe.onload = () => done({ w: probe.naturalWidth, h: probe.naturalHeight });
      probe.onerror = () => done(null);
      setTimeout(() => done(null), 8000); // 超时保护
      probe.src = imgProxy + encodeURIComponent(img.url);
    });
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

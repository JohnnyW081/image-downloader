/**
 * app.js — 应用主入口
 *
 * 协调 discoverer / downloader / ui 三个模块，管理全局状态。
 *
 * 抓取链路（详见 js/proxies.js 的实测依据）：
 *   阶段1  首选代理并行竞速（4s）：自建Worker / Hexlet / AllOrigins 谁先成功用谁
 *   阶段2  首选全挂 → 串行备用代理（Codetabs，3s/跳）
 *   失败预算 ≈ 7s，保证 8 秒内一定给出成功结果或中文错误
 */

(function () {
  'use strict';

  // ===================== 配置 =====================

  /**
   * 自建 Cloudflare Worker 代理（可选加速通道，非必需）。
   * 与公共代理并行竞速：它挂了公共代理也能独立工作，反之亦然。
   * 源码见 worker/cors-proxy-worker.js，部署命令见 README。
   */
  const WORKER_PROXY = 'https://imgdl-proxy.279293606.workers.dev/?url=';

  /** Vercel 代理地址（自动检测，兼容旧部署方式） */
  function getVercelProxy() {
    if (window.location.hostname.endsWith('.vercel.app') || window.location.hostname === 'localhost') {
      return window.location.origin + '/api/proxy?url=';
    }
    return null;
  }

  // 代理池定义与竞速/回退逻辑在 js/proxies.js（2026-12 实测可用的免费公共代理）
  const PX = ID.proxies;

  // Worker 只允许 github.io / localhost 两种 Origin：
  // 本地预览时 Origin=localhost 会被 Worker 放行且能命中缓存；
  // 其它域名（如自定义域名）下不加入候选，避免白白拖 4s 才 403。
  const WORKER_ALLOWED = ['johnnyw081.github.io', 'localhost', '127.0.0.1']
    .includes(window.location.hostname);

  /** HTML 抓取：并行竞速的首选代理（公共代理不依赖任何自建服务） */
  let HTML_PRIMARY = PX.HTML_PRIMARY.map(p => ({ ...p }));
  if (WORKER_ALLOWED) {
    HTML_PRIMARY.unshift({ name: '自建Worker', url: WORKER_PROXY });
  }

  const vercelProxy = getVercelProxy();
  if (vercelProxy) {
    HTML_PRIMARY.push({ name: 'Vercel代理', url: vercelProxy });
  }

  /** HTML 抓取：首选全挂时的串行备用代理 */
  const HTML_FALLBACK = PX.HTML_FALLBACK;

  /** 图片二进制代理链（缩略图探测 + 下载共用；顺序=实测可靠度） */
  const CORS_PROXIES = WORKER_ALLOWED
    ? [{ name: '自建Worker', url: WORKER_PROXY, timeout: 8000 }].concat(PX.IMAGE_CHAIN)
    : PX.IMAGE_CHAIN.slice();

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

    // 阶段1/2：并行竞速 + 备用串行，失败预算 7s（8s 内必有结论）
    let fetched;
    try {
      fetched = await PX.fetchHtml(url, {
        primary: HTML_PRIMARY,
        fallback: HTML_FALLBACK,
        onStatus: s => ID.ui.showState('loading', s)
      });
    } catch (err) {
      ID.ui.showState('error', {
        msg: '抓取失败：无法获取该网页',
        detail: (err.reasons || [err.message || '未知错误']).join('；')
              + (err.hint ? '。' + err.hint : '')
              + ' 若出现 403/419，说明目标网站禁止自动抓取，换个网址试试。'
      });
      ID.ui.showToast('❌ 抓取失败，请看下方原因', true);
      ID.ui.setLoading(false);
      return;
    }

    try {
      // 解析 HTML 提取图片
      const data = ID.discoverer.parseImagesFromHtml(fetched.text, url);

      if (data.images.length === 0) {
        ID.ui.showState('empty', '页面中没有找到图片');
        return;
      }

      // 立即渲染首屏（不阻塞），小图过滤改到后台静默进行
      allImages = data.images;
      selectedIndices = new Set(allImages.map((_, i) => i)); // 默认全选

      ID.ui.renderImageGrid(allImages, selectedIndices, {
        title: data.title + ` (via ${fetched.proxy})`,
        onDownload: handleDownload
      });

      const msg = `✅ ${fetched.proxy} 找到 ${data.total} 张（${Object.entries(data.sourceStats).map(([k, v]) => `${k}:${v}`).join(', ')}）`;
      ID.ui.showToast(msg, false, 2000);

      // 后台过滤 <200px 小图，完成后静默刷新；任何异常不影响当前结果
      const snapshot = allImages;
      backgroundFilterSmallImages(snapshot, 200).then(filtered => {
        if (allImages !== snapshot) return;  // 用户已重新抓取，丢弃过期结果
        if (filtered.length === 0 || filtered.length === allImages.length) return;
        const removedSmall = allImages.length - filtered.length;
        allImages = filtered;
        selectedIndices = new Set(allImages.map((_, i) => i));
        ID.ui.renderImageGrid(allImages, selectedIndices, {
          title: data.title + ` (via ${fetched.proxy})`,
          onDownload: handleDownload
        });
        ID.ui.showToast(`已自动过滤 ${removedSmall} 张小图（<200px）`, false, 2500);
      }).catch(() => {});

    } catch (err) {
      ID.ui.showState('error', { msg: '解析失败', detail: err.message || '未知错误' });
      ID.ui.showToast('❌ 解析失败', true);
    } finally {
      ID.ui.setLoading(false);
    }
  }

  // ===================== 小尺寸图片过滤（后台执行，不阻塞首屏） =====================

  /**
   * 探测图片实际尺寸，过滤掉宽或高小于 minDim 的小图。
   * 分批并行探测；探测失败（超时/防盗链）一律保留，避免误杀。
   * @param {Array} images - 图片对象数组
   * @param {number} minDim - 最小边长阈值
   * @returns {Promise<Array>}
   */
  async function backgroundFilterSmallImages(images, minDim) {
    const result = [];
    const CONCURRENCY = 10;
    for (let i = 0; i < images.length; i += CONCURRENCY) {
      const batch = images.slice(i, i + CONCURRENCY);
      const dims = await Promise.all(batch.map(probeImageSize));

      batch.forEach((img, j) => {
        const d = dims[j];
        if (d && (d.w < minDim || d.h < minDim)) {
          return; // 小图，剔除
        }
        result.push(img);
      });
    }
    return result;
  }

  /**
   * 探测单张图片的宽高：按代理链逐个回退，全部失败则保留该图。
   * @param {{url:string}} img
   * @returns {Promise<{w:number,h:number}|null>}
   */
  function probeImageSize(img) {
    return new Promise(resolve => {
      const probe = new Image();
      let settled = false;
      let attempt = 0;
      const done = (d) => {
        if (!settled) { settled = true; resolve(d); }
      };
      probe.onload = () => done({ w: probe.naturalWidth, h: probe.naturalHeight });
      probe.onerror = () => {
        if (settled) return;
        if (attempt < CORS_PROXIES.length) {
          const p = CORS_PROXIES[attempt++];
          probe.src = p.url + encodeURIComponent(img.url);
        } else {
          done(null); // 链上全部失败 → 保留，不误杀
        }
      };
      setTimeout(() => done(null), 6000); // 单图总超时保护
      const p0 = CORS_PROXIES[attempt++];
      probe.src = p0.url + encodeURIComponent(img.url);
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

/**
 * ui.js — UI 渲染、反馈组件
 *
 * 负责：图片网格渲染、Toast 消息、进度弹窗、工具函数
 */

(function () {
  'use strict';

  // ===================== DOM 引用 =====================

  let DOM = {};
  function initDom() {
    DOM = {
      resultsArea: document.getElementById('resultsArea'),
      toast: document.getElementById('toast'),
      progressModal: document.getElementById('progressModal'),
      progressFill: document.getElementById('progressFill'),
      progressStatus: document.getElementById('progressStatus'),
      progressCount: document.getElementById('progressCount'),
      fetchBtn: document.getElementById('fetchBtn')
    };
  }

  // ===================== 加载状态 =====================

  function setLoading(loading) {
    if (!DOM.fetchBtn) initDom();
    DOM.fetchBtn.disabled = loading;
    DOM.fetchBtn.textContent = loading ? '⏳ 抓取中...' : '🔍 获取图片';
  }

  // ===================== Toast 消息 =====================

  function showToast(msg, isError, duration) {
    if (!DOM.toast) initDom();
    DOM.toast.textContent = msg;
    DOM.toast.style.display = 'flex';
    DOM.toast.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(DOM.toast._timer);
    DOM.toast._timer = setTimeout(() => {
      DOM.toast.classList.remove('show');
      DOM.toast.style.display = 'none';
    }, duration || 3000);
  }

  // ===================== 进度弹窗 =====================

  let progressModalVisible = false;

  function showProgress(show) {
    if (!DOM.progressModal) initDom();
    DOM.progressModal.classList.toggle('show', show);
    progressModalVisible = show;
  }

  function updateProgress(current, total, status) {
    if (!DOM.progressFill) initDom();
    const pct = total > 0 ? Math.round((current / total) * 100) : 0;
    DOM.progressFill.style.width = Math.min(pct, 100) + '%';
    DOM.progressStatus.textContent = status || '';
    if (DOM.progressCount) {
      DOM.progressCount.textContent = `${current} / ${total}`;
    }
  }

  // ===================== 图片网格渲染 =====================

  function renderImageGrid(allImages, selectedIndices, callbacks) {
    if (!DOM.resultsArea) initDom();
    const selCount = selectedIndices.size;
    const total = allImages.length;

    // 计算来源统计
    const sourceCounts = {};
    allImages.forEach(img => {
      const t = img.sourceType || 'img';
      sourceCounts[t] = (sourceCounts[t] || 0) + 1;
    });
    const sourceStr = Object.entries(sourceCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v}`)
      .join('  ');

    DOM.resultsArea.innerHTML = `
      <div class="stats-bar">
        <div>
          <div class="info">
            页面：<strong id="pageTitle">${escapeHtml(callbacks.title)}</strong> ｜
            共 <strong>${total}</strong> 张 ｜
            已选 <strong id="selectedCount">${selCount}</strong> 张
          </div>
          <div class="source-stats">来源分布: ${sourceStr}</div>
        </div>
        <div class="actions">
          <button class="btn btn-secondary" id="selectAllBtn">✅ 全选</button>
          <button class="btn btn-secondary" id="deselectAllBtn">取消</button>
          <button class="btn" id="downloadBtn">📥 下载选中</button>
        </div>
      </div>
      <div class="filter-row">
        <span class="filter-label">🔍</span>
        <input type="text" id="filterUrlInput" placeholder="过滤 URL (关键词)" title="只显示 URL 包含此关键词的图片">
        <label><input type="checkbox" id="hideSmallCheck"> 隐藏 &lt; 100px</label>
        <button class="btn btn-secondary" id="clearFiltersBtn" style="padding:4px 12px;font-size:12px">清除</button>
      </div>
      <div class="filter-row format-row" style="margin-top:6px">
        <span class="filter-label">📁</span>
        <span style="font-size:12px;color:#71717a;margin-right:4px">按格式全选:</span>
        <button class="btn btn-secondary fmt-btn" data-fmt=".jpg" style="padding:3px 10px;font-size:12px">JPG</button>
        <button class="btn btn-secondary fmt-btn" data-fmt=".png" style="padding:3px 10px;font-size:12px">PNG</button>
        <button class="btn btn-secondary fmt-btn" data-fmt=".webp" style="padding:3px 10px;font-size:12px">WEBP</button>
        <button class="btn btn-secondary fmt-btn" data-fmt=".gif" style="padding:3px 10px;font-size:12px">GIF</button>
        <button class="btn btn-secondary fmt-btn" data-fmt="other" style="padding:3px 10px;font-size:12px">其他</button>
        <button class="btn btn-secondary" id="clearSelBtn" style="padding:3px 10px;font-size:12px">清空选择</button>
      </div>
      <div class="image-grid" id="imageGrid"></div>
    `;

    const grid = document.getElementById('imageGrid');
    const proxies = (window.ID && window.ID.CORS_PROXIES) ||
      [{ url: 'https://allorigins.hexlet.app/raw?url=' }];
    // thumb proxy chain: try next on error, direct fallback last
    const THUMB_CHAIN = proxies.filter(p => p && p.url).map(p => p.url);

    // 分块渲染（虚拟滚动效果）
    function renderItems(items) {
      grid.innerHTML = '';
      items.forEach((img, visualIdx) => {
        const realIdx = img._realIdx;
        const item = document.createElement('div');
        item.className = 'image-item loading' + (selectedIndices.has(realIdx) ? ' selected' : '');
        item.dataset.index = realIdx;
        item.innerHTML = `
          <div class="checkbox"></div>
          <div class="img-index">#${storedSortIndex ? storedSortIndex.indexOf(realIdx) + 1 : realIdx + 1}</div>
          <div class="thumb-wrap">
            <img alt="${escapeHtml(img.fileName)}" loading="lazy">
          </div>
          <div class="file-info">
            <div class="name" title="${escapeHtml(img.fileName)}">${escapeHtml(truncate(img.fileName, 28))}</div>
            <div class="size">${getExt(img.fileName)}</div>
          </div>
          <div class="source-tag">${img.sourceType || 'img'}</div>
        `;

        // thumb fallback: proxy chain -> direct -> X
        const imgEl = item.querySelector('img');
        let thumbAttempt = 0;
        imgEl.onerror = function () {
          if (thumbAttempt < THUMB_CHAIN.length) {
            this.src = THUMB_CHAIN[thumbAttempt++] + encodeURIComponent(img.url);
          } else if (thumbAttempt === THUMB_CHAIN.length) {
            thumbAttempt++;
            this.src = img.url; // last resort: direct
          } else {
            this.parentElement.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#52525b;font-size:13px">\u274c</div>';
          }
        };
        imgEl.src = THUMB_CHAIN[thumbAttempt++] + encodeURIComponent(img.url);

        imgEl.addEventListener('load', () => item.classList.remove('loading'));

        // 点击选中/取消
        item.addEventListener('click', () => {
          const idx = parseInt(item.dataset.index);
          if (selectedIndices.has(idx)) {
            selectedIndices.delete(idx);
            item.classList.remove('selected');
          } else {
            selectedIndices.add(idx);
            item.classList.add('selected');
          }
          const countEl = document.getElementById('selectedCount');
          if (countEl) countEl.textContent = selectedIndices.size;
        });

        grid.appendChild(item);
      });
    }

    // 支持过滤、排序的全部图片列表
    let storedSortIndex = null;

    // 初始渲染全部
    const displayItems = allImages.map((img, i) => ({ ...img, _realIdx: i }));
    storedSortIndex = displayItems.map(i => i._realIdx);
    renderItems(displayItems);

    // ---- 过滤逻辑 ----
    function applyFilters() {
      const keyword = document.getElementById('filterUrlInput')?.value?.toLowerCase() || '';
      const hideSmall = document.getElementById('hideSmallCheck')?.checked || false;

      let filtered = allImages.map((img, i) => ({ ...img, _realIdx: i }));

      if (keyword) {
        filtered = filtered.filter(img =>
          img.url.toLowerCase().includes(keyword) ||
          img.fileName.toLowerCase().includes(keyword)
        );
      }

      storedSortIndex = filtered.map(i => i._realIdx);
      renderItems(filtered);
    }

    // 延迟防抖
    let filterTimer;
    document.getElementById('filterUrlInput').addEventListener('input', () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(applyFilters, 300);
    });
    document.getElementById('hideSmallCheck').addEventListener('change', applyFilters);
    document.getElementById('clearFiltersBtn').addEventListener('click', () => {
      document.getElementById('filterUrlInput').value = '';
      document.getElementById('hideSmallCheck').checked = false;
      applyFilters();
    });

    // ---- 全选/取消 ----
    document.getElementById('selectAllBtn').addEventListener('click', () => {
      selectedIndices.clear();
      allImages.forEach((_, i) => selectedIndices.add(i));
      grid.querySelectorAll('.image-item').forEach(el => el.classList.add('selected'));
      document.getElementById('selectedCount').textContent = selectedIndices.size;
    });

    document.getElementById('deselectAllBtn').addEventListener('click', () => {
      selectedIndices.clear();
      grid.querySelectorAll('.image-item').forEach(el => el.classList.remove('selected'));
      document.getElementById('selectedCount').textContent = 0;
    });

    // ---- 下载按钮 ----
    document.getElementById('downloadBtn').addEventListener('click', () => {
      if (callbacks.onDownload) callbacks.onDownload();
    });

    // ---- 按格式全选 ----
    // 辅助：更新选中项 UI（所有 .image-item 的高亮）
    function refreshSelectedUI() {
      grid.querySelectorAll('.image-item').forEach(el => {
        const idx = parseInt(el.dataset.index);
        el.classList.toggle('selected', selectedIndices.has(idx));
      });
      const countEl = document.getElementById('selectedCount');
      if (countEl) countEl.textContent = selectedIndices.size;
    }

    document.querySelectorAll('.fmt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.fmt;
        selectedIndices.clear();
        allImages.forEach((img, i) => {
          const ext = getExt(img.fileName).toLowerCase();
          let match;
          if (fmt === 'other') {
            // "其他" = 非 jpg/png/webp/gif
            match = !['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);
          } else if (fmt === '.jpg') {
            match = ext === '.jpg' || ext === '.jpeg';
          } else {
            match = ext === fmt;
          }
          if (match) selectedIndices.add(i);
        });
        refreshSelectedUI();
        // Toast 提示选中数量
        if (window.ID && window.ID.ui) {
          window.ID.ui.showToast(`已全选 ${selectedIndices.size} 张 ${btn.textContent} 图片`, false, 1500);
        }
      });
    });

    // ---- 清空选择 ----
    document.getElementById('clearSelBtn').addEventListener('click', () => {
      selectedIndices.clear();
      refreshSelectedUI();
    });
  }

  // ===================== 渲染状态区域 =====================

  function showState(type, content) {
    if (!DOM.resultsArea) initDom();
    if (type === 'loading') {
      DOM.resultsArea.innerHTML = `<div class="loading-state"><div class="spinner"></div><p>${escapeHtml(content)}</p></div>`;
    } else if (type === 'empty') {
      DOM.resultsArea.innerHTML = `
        <div class="empty-state">
          <div class="icon">🔍</div>
          <p>${escapeHtml(content)}</p>
          <p style="font-size:12px;margin-top:8px;color:#71717a">可能页面需要 JS 渲染，或图片有访问限制</p>
        </div>`;
    } else if (type === 'error') {
      DOM.resultsArea.innerHTML = `
        <div class="error-state">
          <div class="icon">💥</div>
          <div class="msg">${escapeHtml(content.msg || content)}</div>
          ${content.detail ? `<div class="detail">${escapeHtml(content.detail)}</div>` : ''}
        </div>`;
    }
  }

  // ===================== 工具函数 =====================

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function truncate(str, len) {
    if (!str) return '';
    return str.length > len ? str.substring(0, len) + '…' : str;
  }

  function getExt(filename) {
    if (!filename) return '.jpg';
    const dot = filename.lastIndexOf('.');
    return dot > 0 ? filename.substring(dot).toLowerCase() : '.jpg';
  }

  // ===================== 导出 =====================

  window.ID = window.ID || {};
  window.ID.ui = {
    initDom,
    setLoading,
    showToast,
    showProgress,
    updateProgress,
    renderImageGrid,
    showState,
    escapeHtml,
    truncate,
    getExt
  };
})();

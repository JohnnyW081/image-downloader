/**
 * proxies.js — 公共 CORS 代理池（HTML 抓取 + 图片二进制）
 *
 * 设计要点：
 * 1. HTML 抓取：首选代理「并行竞速」（Promise.any，6.5s 上限），
 *    首选全挂才串行尝试备用代理，失败总预算 7.6s（满足"8 秒内必须报错"）。
 * 2. 图片二进制：串行链式回退（每个代理 7~10 秒），下载不设 8 秒硬约束但逐跳快速切换。
 * 3. 所有失败都归类为中文可读错误（超时 / 限流 / 404 / 网络不可达），供 UI 直接展示。
 *
 * 代理可用性依据 2026-12 实测（详见 tests/fetch-flow.test.mjs）：
 *   - allorigins.hexlet.app：HTML 6/6 成功、真实图片 4/4 成功、CORS 头齐全（首选）
 *   - api.allorigins.win/raw：可用但波动大（并列首选，竞速兜底）
 *   - wsrv.nl：图片二进制 4/4 成功、ACAO:*（仅图片，不透传 HTML）
 *   - api.codetabs.com：备用（实测当时 522，但属间歇故障）
 *   - 已淘汰：corsproxy.io（401 需 API key）、corsproxy.org（域名跳转失效）、
 *     cors.eu.org / api.cors.lol / test.cors.workers.dev（429 限流）、
 *     cors.isomorphic-git.org（403）、r.jina.ai（401 需 key）
 */
(function (global) {
  'use strict';

  // ===================== 代理定义 =====================

  /** HTML 抓取：并行竞速的首选代理 */
  const HTML_PRIMARY = [
    { name: 'Hexlet', url: 'https://allorigins.hexlet.app/raw?url=' },
    { name: 'AllOrigins', url: 'https://api.allorigins.win/raw?url=' }
  ];

  /** HTML 抓取：首选全挂时的串行备用代理 */
  const HTML_FALLBACK = [
    { name: 'Codetabs', url: 'https://api.codetabs.com/v1/proxy?quest=' }
  ];

  /** 图片二进制串行链（顺序 = 可靠度实测排序） */
  const IMAGE_CHAIN = [
    { name: 'Hexlet', url: 'https://allorigins.hexlet.app/raw?url=' },
    { name: 'wsrv.nl', url: 'https://wsrv.nl/?url=' },
    { name: 'AllOrigins', url: 'https://api.allorigins.win/raw?url=' }
  ];

  // ===================== 超时/预算（毫秒） =====================

  const RACE_TIMEOUT = 6500;      // 首选并行竞速超时（并行执行，不累加；慢代理 HN 实测需 4~8s）
  const FAIL_DEADLINE = 7600;     // 失败总预算：无论首选耗时多久，保证 8s 内报错
  const FALLBACK_TIMEOUT = 1400;   // 备用代理单跳超时上限（实际取 min(1400, 剩余预算)）
  const IMAGE_TIMEOUT = 8000;      // 图片单跳超时

  // ===================== 错误描述（中文可读） =====================

  /**
   * 把原始异常 + HTTP 状态码翻译成中文提示
   * @param {any} err
   * @param {string} proxyName
   * @param {number} timeoutMs
   * @returns {string}
   */
  function describeError(err, proxyName, timeoutMs) {
    if (err && (err.name === 'TimeoutError' || (err.name === 'AbortError'))) {
      return `${proxyName} 响应超时（${Math.round(timeoutMs / 1000)} 秒无响应）`;
    }
    const status = err && typeof err.status === 'number' ? err.status : null;
    if (status === 429) return `${proxyName} 被限流（HTTP 429，该免费代理请求太频繁）`;
    if (status === 403 || status === 401) return `${proxyName} 拒绝访问（HTTP ${status}，代理可能已停用或需要密钥）`;
    if (status === 404) return `${proxyName} 返回 HTTP 404（代理接口变更或目标不存在）`;
    if (status === 400) return `${proxyName} 返回 HTTP 400（目标 URL 格式被拒绝）`;
    if (status === 504 || status === 522 || status === 524) return `${proxyName} 网关超时（HTTP ${status}，代理访问目标站点失败）`;
    if (status && status >= 500) return `${proxyName} 服务端错误（HTTP ${status}）`;
    if (status) return `${proxyName} 返回 HTTP ${status}`;
    // 无 status = 网络层错误
    if (err && (err.name === 'TypeError')) return `${proxyName} 网络错误（无法连接，可能被墙或代理宕机）`;
    return `${proxyName} 请求失败：${(err && err.message) || '未知错误'}`;
  }

  /** 生成聚合失败错误（中文、带每路原因与建议） */
  function makeAggregateError(reasons, hint) {
    const err = new Error(reasons.join('；'));
    err.hint = hint;
    err.reasons = reasons;
    return err;
  }

  // ===================== HTML 抓取 =====================

  /**
   * 抓取目标页面 HTML。
   * 首选代理并行竞速（谁先成功用谁）→ 全挂则串行备用代理 → 仍失败抛中文错误。
   *
   * @param {string} pageUrl 目标页面 URL
   * @param {object} [opts]
   * @param {Array<{name:string,url:string}>} [opts.primary] 覆盖首选代理（如自建代理）
   * @param {Array<{name:string,url:string}>} [opts.fallback]
   * @param {function(string):void} [opts.onStatus] 状态回调（UI 用）
   * @returns {Promise<{text:string, proxy:string, ms:number}>}
   */
  /**
   * 校验代理返回的到底是不是网页。
   *
   * 实测坑：allorigins.hexlet.app 对不存在的域名返回 **HTTP 200**，
   * body 却是 {"contents":null,"status":{"error":{"code":"ENOTFOUND"}}}。
   * 只看 res.ok 会把它当成成功，结果是「假成功 + 0 张图 + 没有任何提示」，
   * 比明确报错更糟。所以这里既查 JSON 错误包，也查是否真的是 HTML。
   */
  function assertLooksLikeHtml(text, proxyName) {
    const head = text.slice(0, 400).trim();

    // 1) JSON 包装（allorigins 系）
    if (head.startsWith('{') || head.startsWith('[')) {
      let payload = null;
      try { payload = JSON.parse(text); } catch (_) { /* 不是合法 JSON，往下走 */ }
      if (payload && payload.status && payload.status.error) {
        const err = payload.status.error;
        const code = err.code || '';
        const map = {
          ENOTFOUND: '域名不存在或无法解析',
          ECONNREFUSED: '目标站点拒绝连接',
          ETIMEDOUT: '目标站点响应超时',
          CERT_HAS_EXPIRED: '目标站点证书已过期'
        };
        const e = new Error(map[code] || `目标站点错误（${code || 'unknown'}）`);
        e.status = 0;
        throw e;
      }
      if (payload && payload.contents !== undefined) {
        if (!payload.contents) {
          const e = new Error('代理返回空内容');
          e.status = 0;
          throw e;
        }
        return payload.contents;           // get 形态：内容在 contents 里
      }
    }

    // 2) 明显不是网页（JSON / 纯文本报错）
    const lower = head.toLowerCase();
    const looksHtml = lower.startsWith('<!doctype') || lower.startsWith('<html')
      || lower.includes('<head') || lower.includes('<body') || lower.includes('<div');
    if (!looksHtml) {
      const e = new Error('返回内容不是网页（可能是代理的错误页）');
      e.status = 0;
      throw e;
    }
    return text;
  }

  function fetchHtml(pageUrl, opts) {
    opts = opts || {};
    const primary = opts.primary || HTML_PRIMARY;
    const fallback = opts.fallback || HTML_FALLBACK;
    const onStatus = opts.onStatus || function () {};
    const started = Date.now();
    const reasons = [];

    function attemptOne(proxy, timeout) {
      const target = proxy.url + encodeURIComponent(pageUrl);
      return fetch(target, { signal: AbortSignal.timeout(timeout) })
        .then(res => {
          if (!res.ok) {
            const e = new Error(`HTTP ${res.status}`);
            e.status = res.status;
            throw e;
          }
          return res.text();
        })
        .then(text => {
          if (!text || text.length < 50) {
            const e = new Error('empty');
            e.status = 0;
            throw e;
          }
          // 关键：200 不代表拿到了网页，可能是代理的 JSON 错误包
          const html = assertLooksLikeHtml(text, proxy.name);
          return { text: html, proxy: proxy.name };
        })
        .catch(err => {
          const msg = describeError(err, proxy.name, timeout);
          const e = new Error(msg);
          e.reason = msg;
          throw e;
        });
    }

    onStatus(`正在并行请求 ${primary.map(p => p.name).join(' / ')} ...`);

    // 阶段 1：并行竞速，任一成功即可
    const racePromise = Promise.any(primary.map(p => attemptOne(p, p.timeout || RACE_TIMEOUT)))
      .catch(err => {
        // AggregateError: 所有首选都失败
        const errs = (err && err.errors) || [];
        errs.forEach(e => { if (e && e.reason) reasons.push(e.reason); });
        if (!errs.length) reasons.push('首选代理全部无响应');
        throw { phase: 'primary-failed' };
      });

    // 阶段 2：首选全挂 → 串行备用代理（总预算 7.6s，含竞速阶段已耗时）
    return racePromise.catch(() => {
      if (!fallback.length) throw { phase: 'done' };
      onStatus(`首选代理失败，切换备用代理 ${fallback.map(p => p.name).join(' / ')} ...`);
      let chain = Promise.reject();
      for (const p of fallback) {
        chain = chain.catch(() => {
          const left = started + FAIL_DEADLINE - Date.now();
          if (left < 500) {
            const e = new Error('budget');
            e.reason = `总时限已用尽（${Math.round(FAIL_DEADLINE / 1000)} 秒预算）`;
            throw e;
          }
          const t = Math.min(FALLBACK_TIMEOUT, left);
          return attemptOne(p, t).then(r => {
            r.fallbackUsed = true;
            return r;
          }).catch(e2 => {
            if (e2 && e2.reason) reasons.push(e2.reason);
            throw e2;
          });
        });
      }
      return chain;
    }).then(result => {
      return {
        text: result.text,
        proxy: result.proxy + (result.fallbackUsed ? '(备用)' : ''),
        ms: Date.now() - started
      };
    }, err => {
      if (err && err.text !== undefined) throw err; // 不应走到这里
      const finalErr = makeAggregateError(
        reasons,
        '建议：检查 URL 是否正确；或稍后重试（公共免费代理偶发限流）。'
      );
      finalErr.ms = Date.now() - started;
      throw finalErr;
    });
  }

  // ===================== 图片二进制 =====================

  /**
   * 按 IMAGE_CHAIN 依次尝试，返回第一个成功的 blob。
   * @param {string} imgUrl 图片直链
   * @param {object} [opts]
   * @param {number} [opts.timeout] 单跳超时（默认 8000）
   * @param {number} [opts.budget] 总预算（可选，超出即停止并抛错）
   * @returns {Promise<{blob:Blob, proxy:string}>}
   */
  function fetchImage(imgUrl, opts) {
    opts = opts || {};
    const timeout = opts.timeout || IMAGE_TIMEOUT;
    const budget = opts.budget || 0;
    const started = Date.now();
    const reasons = [];

    let chain = Promise.reject();
    for (const proxy of IMAGE_CHAIN) {
      chain = chain.catch(() => {
        if (budget && Date.now() - started > budget) {
          const e = new Error(`下载超时（总预算 ${Math.round(budget / 1000)} 秒已用尽）`);
          e.budgetExceeded = true;
          throw e;
        }
        return fetch(proxy.url + encodeURIComponent(imgUrl), { signal: AbortSignal.timeout(timeout) })
          .then(res => {
            if (!res.ok) {
              const e = new Error(`HTTP ${res.status}`);
              e.status = res.status;
              throw e;
            }
            return res.blob();
          })
          .then(blob => {
            if (!blob || blob.size === 0) {
              const e = new Error('empty');
              e.status = 0;
              throw e;
            }
            return { blob, proxy: proxy.name };
          })
          .catch(err => {
            if (err && err.budgetExceeded) throw err;
            reasons.push(describeError(err, proxy.name, timeout));
            throw err;
          });
      });
    }

    return chain.catch(err => {
      if (err && err.budgetExceeded) throw err;
      throw makeAggregateError(
        reasons.length ? reasons : ['所有图片代理均失败'],
        '该图片可能被目标站点防盗链保护，或所有免费代理均不可用。'
      );
    });
  }

  /**
   * 构造第 attempt 个代理的图片 URL（用于 <img> 标签直接加载/回退链）
   * @param {string} imgUrl
   * @param {number} [attempt=0]
   * @returns {string}
   */
  function buildImageUrl(imgUrl, attempt) {
    const idx = (attempt || 0) % IMAGE_CHAIN.length;
    return IMAGE_CHAIN[idx].url + encodeURIComponent(imgUrl);
  }

  // ===================== 导出 =====================

  const api = {
    HTML_PRIMARY,
    HTML_FALLBACK,
    IMAGE_CHAIN,
    RACE_TIMEOUT,
    FAIL_DEADLINE,
    FALLBACK_TIMEOUT,
    IMAGE_TIMEOUT,
    fetchHtml,
    fetchImage,
    buildImageUrl,
    describeError
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api; // Node 测试用
  }
  global.ID = global.ID || {};
  global.ID.proxies = api;
})(typeof window !== 'undefined' ? window : globalThis);

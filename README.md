# 网页图片下载器

输入网址 → 提取页面所有图片 → 选择 → 下载（单张或打包 ZIP）。

纯前端（原生 JS，无构建），部署在 GitHub Pages：
**https://johnnyw081.github.io/image-downloader/**

---

## 架构：为什么必须有一个自建代理

浏览器同源策略（CORS）**不允许**页面的 JS 读取别的网站的 HTML。
所以「抓任意网页」这件事，前端代码写得再好也绕不过去——**必须有服务端替它取页面**。

最初依赖免费公共 CORS 代理，现在这些全部失效了（2026-12 实测）：

| 服务 | 状态 |
|---|---|
| `api.allorigins.win` | 超时 / 500，连测 8 次成功 1 次 |
| `corsproxy.io` | 403 |
| `api.codetabs.com` | 超时 21s |
| cors.lol / cors.eu.org / corsfix | 429 / 400 |
| `r.jina.ai` | 401（IP 信誉封禁） |

**所以本项目的核心依赖是一个自建的 Cloudflare Worker 代理。**

```
浏览器 ──fetch──▶ Cloudflare Worker（代取） ──fetch──▶ 目标网站
        ◀──CORS *──                        ◀──HTML/图片──
```

- Worker 地址：`https://imgdl-proxy.279293606.workers.dev`
- 源码：`worker/cors-proxy-worker.js`
- 能力：HTML 抓取、图片直通、重定向跟随、SSRF 防护（禁内网）、来源白名单、8s 级超时

---

## 部署 Worker

```bash
cd D:/Agent/image-downloader
export CLOUDFLARE_ACCOUNT_ID=6908eec897b9140c329fabc150951a6d
npx wrangler deploy --config worker/wrangler.jsonc
```

部署后自检：

```bash
W=https://imgdl-proxy.279293606.workers.dev
curl -s "$W/health"                                  # {"ok":true,...}
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "Origin: https://johnnyw081.github.io" \
  "$W/?url=https%3A%2F%2Fwww.wikipedia.org"          # 200
```

**注意**：Worker 有来源白名单（`ALLOWED_ORIGINS`），只允许本站和本地开发端口调用，
防止被外部拿去当免费开放代理刷额度。加新域名要改这个数组后重新部署。

---

## 本地开发

```bash
cd D:/Agent/image-downloader
python -m http.server 8000
# 打开 http://127.0.0.1:8000
```

`localhost:8000` 在 Worker 白名单里，本地可以直接联调。

---

## 文件结构

```
index.html
css/style.css
js/
  app.js          入口：代理配置、抓取流程、状态协调
  discoverer.js   14 种图片发现策略（img/srcset/link/css-block/meta/regex…）
  downloader.js   代理回退下载、ZIP 打包
  ui.js           渲染、选择、提示
worker/
  cors-proxy-worker.js   Cloudflare Worker 代理（核心）
  wrangler.jsonc         部署配置
api/proxy.js      Vercel 版代理（备用，未部署）
```

---

## 已知限制

1. **反爬站点抓不到**。`news.ycombinator.com` 返回 419、`gnu.org` 返回 403，
   这是目标站主动拒绝数据中心 IP，不是本工具有问题。报错信息里会标出来。
2. **大图会慢**。Worker 是流式直通，一张 10MB 的原图要几十秒。
   下载大图时优先选页面上已经提供的缩略图版本。
3. **免费额度**。Cloudflare Workers 免费版 10 万请求/天，个人使用远够。
   若发现额度被异常消耗，检查 `ALLOWED_ORIGINS` 是否被放宽。
4. **不要放宽成 `*`**。开放代理会立刻被扫描器发现并滥用，附带的账号风险不值得。

---

## 改前端要注意

`js/app.js` 顶部的 `CORS_PROXIES` 是关键配置：

```js
const CORS_PROXIES = [
  { name: '自建Worker', url: WORKER_PROXY, timeout: 8000 },   // 主力
  // …公共代理只做兜底
];
```

- `timeout` 是**每个代理独立**的，不是全局
- 抓取流程有 **12 秒总时限**，超过就跳过剩余代理直接报错（避免界面假死）
- 失败时会列出每个通道的具体原因，改错误提示请保留这个结构
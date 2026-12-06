# PROJECT.md — 网页图片下载器 交接文档

> 给接手的人和 AI 看的第一份文件。用户向说明见 `README.md`。
> 最后更新：2026-12-06

---

## 0. 一分钟了解

输入网址 → 提取网页所有图片 → 选择 → 下载（单张 / 打包 ZIP）。

| 项 | 值 |
|---|---|
| 线上 | https://johnnyw081.github.io/image-downloader/ |
| 托管 | **GitHub Pages（纯静态）** |
| 技术 | 原生 HTML/CSS/JS，**无构建、无框架、无依赖** |
| 后端 | **必须有一个**：Cloudflare Worker 代理 |
| Worker | https://imgdl-proxy.279293606.workers.dev |
| Worker 源码 | `worker/cors-proxy-worker.js` |

**一句话原则**：这个产品的可行性完全依赖「能有一个服务端替浏览器取页面」。
所以 Worker 是核心资产，不是可选项。

---

## 1. 为什么必须有后端（最重要的一节）

浏览器同源策略（CORS）**不允许**页面 JS 读取别的网站的 HTML。
这是浏览器强制的，**前端写什么都绕不过去**。

所以「抓任意网页」= 必须有个代理替它取。

### 免费公共代理已全部失效（2026-12 实测）

| 服务 | 结果 |
|---|---|
| `api.allorigins.win` | 超时 / 500，连测 8 次成功 1 次 |
| `corsproxy.io` | 403（现需 API key） |
| `api.codetabs.com` | 超时 21s |
| cors.lol / cors.eu.org / corsfix | 429 / 400 |
| `test.cors.workers.dev` | 429 |
| `r.jina.ai` | 401「IP 信誉不佳，匿名请求被封」 |
| **`allorigins.hexlet.app`** | **可用**（HTML 和图片都行，1.4~2s） |
| **`wsrv.nl`** | **可用但只代理图片**（ACAO `*`） |

结论：靠公共代理能跑，但**随时会挂**，所以自建 Worker 是主通道。

---

## 2. 当前架构

```
抓 HTML（并行竞速，6.5s 上限，快者胜）
├── 自建 Worker          ← 只在 github.io / localhost 下加载
├── allorigins.hexlet.app
└── api.allorigins.win
      └─ 全挂 → codetabs 兜底（1.4s）
总预算 7.6s，超时必报错，不许界面假死

下载图片（串行链）
├── 自建 Worker
├── wsrv.nl
└── allorigins.hexlet.app
```

**为什么 Worker 要按域名字段判断加入**：
Worker 有 Origin 白名单。自定义域名下访问会白等 4s 拿 403，
所以 `app.js` 里用 `WORKER_ALLOWED = ['johnnyw081.github.io','localhost','127.0.0.1']` 控制。

---

## 3. 文件职责

| 文件 | 职责 |
|---|---|
| `index.html` | 结构。脚本按依赖顺序加载：proxies → discoverer → downloader → ui → app |
| `js/proxies.js` | **代理池 + 竞速/回退 + 响应体校验**。改代理策略只改这里 |
| `js/discoverer.js` | 14 种图片发现策略（img/srcset/link/css-block/meta/regex…） |
| `js/downloader.js` | 代理回退下载、ZIP 打包、per-proxy 超时 |
| `js/ui.js` | 渲染、选择、提示 |
| `js/app.js` | 入口：代理配置、抓取流程、状态协调 |
| `worker/cors-proxy-worker.js` | Cloudflare Worker（核心基础设施） |
| `worker/wrangler.jsonc` | Worker 部署配置 |
| `tests/*.test.mjs` | Node 测试（真实网络） |

---

## 4. 常用命令

```bash
cd D:/Agent/image-downloader

# 本地开发（localhost:8000 在 Worker 白名单里）
python -m http.server 8000     # 打开 http://127.0.0.1:8000

# 测试（真实网络，需要能直连）
node tests/fetch-flow.test.mjs
node tests/failure-budget.test.mjs
node tests/no-false-success.test.mjs

# 重新部署 Worker（改过 cors-proxy-worker.js 才需要）
export CLOUDFLARE_ACCOUNT_ID=6908eec897b9140c329fabc150951a6d
npx wrangler deploy --config worker/wrangler.jsonc

# 上线（GitHub Pages 从 main 分支发布）
git push origin main
```

---

## 5. ⚠️ 踩过的坑（都修了，别重犯）

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1 | 抓取永远「所有代理均失败」 | GitHub Pages 是静态托管，`/api/proxy` 404；公共代理全挂 | 部署 Cloudflare Worker |
| 2 | **假成功**：显示"抓取成功 / 共 0 张 / 无提示" | hexlet 对死域名返回 **HTTP 200**，body 是 `{"contents":null,"status":{"error":{"code":"ENOTFOUND"}}}`，前端只看 `res.ok` | `assertLooksLikeHtml()` 识别 JSON 错误包 + 校验是否真 HTML |
| 3 | 界面卡 20s+ 才报错 | 串行代理各 15s 超时 | 并行竞速 + 总预算 7.6s |
| 4 | 部分站点 419 / 403 | 目标站拒绝数据中心 IP（HN、gnu.org） | 无解，但报错要说明「目标站禁止自动抓取」 |
| 5 | 一张 10MB 原图下 37s | Worker 流式直通，不压缩 | 优先选页面已有的缩略图版本 |
| 6 | `js/proxies.js` 曾未被 index.html 引用 | 重构期遗留 | 已加入加载顺序，改动后确认 `<script>` 齐全 |

**第 2 条最值得记**：HTTP 200 不代表拿到了网页。代理层经常会用 200 包一个错误 JSON，
任何"取网页"的代码都要校验内容形态，不能只看状态码。

---

## 6. Worker 维护要点

- **Origin 白名单**在 `cors-proxy-worker.js` 顶部 `ALLOWED_ORIGINS`。
  加新域名要改这里并重新部署，否则新域名下 403。
- **不要放宽成 `*`**：会立刻变成公开开放代理，被扫描器拿去刷额度。
- 内置 SSRF 防护（禁 localhost / 内网段）。
- 免费额度 10 万请求/天。异常消耗先查白名单是否被放宽。
- 健康检查：`GET /health` 返回 `{"ok":true,...}`

---

## 7. 验收清单

改完任何代理相关代码，按顺序跑：

```bash
# 1. 三套测试
node tests/fetch-flow.test.mjs        # 成功路径 + 失败预算
node tests/failure-budget.test.mjs    # 挂起代理必须 8s 内报错
node tests/no-false-success.test.mjs  # 死域名不许假成功

# 2. Worker 直测
W=https://imgdl-proxy.279293606.workers.dev
curl -s "$W/health"
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "Origin: https://johnnyw081.github.io" \
  "$W/?url=https%3A%2F%2Fwww.wikipedia.org"          # 200

# 3. 线上真机（推完等一下 Pages 构建）
#    打开线上页面，Ctrl+Shift+R 强刷，然后：
#    - https://en.wikipedia.org/wiki/High-heeled_shoe → 应抓到 80+ 张
#    - 乱写一个域名 → 应明确报错并列通道原因
```

**验收要点**：不能只看"有图出来"。必须确认
①失败时给的是报错而不是"0 张"；②单次失败不超过 8s。

---

## 8. 已知限制（不要当 bug 修）

1. 反爬站点抓不到 —— 目标站拒绝数据中心 IP，无通用解
2. 图片多时全流程慢（81 张约 30s）—— 瓶颈是逐张探测尺寸做小图过滤，
   优化方向是懒加载探测，不是加大并发
3. 免费额度有上限

---

## 9. 用户偏好

- 中文输出，结论先行，附实测证据
- 不确定就说不确定，**不编造**
- 涉及公开部署（push 到 main 会立即更新线上）**先问再做**
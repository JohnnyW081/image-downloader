// 回归测试：不存在的域名必须「明确报错」，不能假成功。
//
// 背景（真实踩过的坑）：allorigins.hexlet.app 对不存在的域名返回 HTTP 200，
// body 却是 {"contents":null,"status":{"error":{"code":"ENOTFOUND"}}}。
// 早期只看 res.ok，导致界面显示"抓取成功 / 共 0 张 / 无任何提示"，
// 用户完全不知道为什么没图。proxies.js 的 assertLooksLikeHtml() 负责拦住它。
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const PX = require('../js/proxies.js');

let pass = 0, fail = 0;

async function expectFail(name, url, budgetMs) {
  const t0 = Date.now();
  try {
    const r = await PX.fetchHtml(url, { primary: PX.HTML_PRIMARY, fallback: PX.HTML_FALLBACK });
    // 成功但内容不是网页 = 假成功，必须判失败
    const looksHtml = /<title|<html|<body/i.test(r.text);
    if (!looksHtml) {
      console.log(`FAIL ${name}: 假成功 via=${r.proxy} 但内容不是 HTML`);
      fail++; return;
    }
    console.log(`FAIL ${name}: 意外成功 via=${r.proxy}`);
    fail++;
  } catch (e) {
    const ms = Date.now() - t0;
    const msg = (e.message || '').slice(0, 90);
    const overBudget = budgetMs && ms > budgetMs;
    console.log(`${overBudget ? 'FAIL' : 'PASS'} ${name}: ${ms}ms 报错「${msg}」`
      + (overBudget ? ` 超预算 ${budgetMs}ms` : ''));
    overBudget ? fail++ : pass++;
  }
}

async function expectOk(name, url) {
  const t0 = Date.now();
  try {
    const r = await PX.fetchHtml(url, { primary: PX.HTML_PRIMARY, fallback: PX.HTML_FALLBACK });
    const html = /<title|<html|<body/i.test(r.text);
    console.log(`${html ? 'PASS' : 'FAIL'} ${name}: via=${r.proxy} ${Date.now() - t0}ms`);
    html ? pass++ : fail++;
  } catch (e) {
    console.log(`FAIL ${name}: ${(e.message || '').slice(0, 80)}`);
    fail++;
  }
}

console.log('=== 死域名必须报错，不能假成功 ===');
await expectFail('不存在的域名', 'https://this-domain-definitely-not-exist-12345.com/', 8000);
await expectFail('语法非法的域名', 'https://%%%bad%%%.invalid/', 8000);

console.log('\n=== 正常站点仍要能抓 ===');
await expectOk('wikipedia', 'https://www.wikipedia.org');
await expectOk('MDN', 'https://developer.mozilla.org');

console.log(`\n汇总: PASS ${pass}, FAIL ${fail}`);
process.exit(fail ? 1 : 0);

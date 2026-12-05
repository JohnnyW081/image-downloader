// 测试 proxies.js 的 fetchHtml：真实网络、成功路径 + 失败预算
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const PX = require('../js/proxies.js');

const HINT = '(直连, 无本机代理环境请自行设置)';

async function ok(name, url, expectMs) {
  const t0 = Date.now();
  try {
    const r = await PX.fetchHtml(url, { primary: PX.HTML_PRIMARY, fallback: PX.HTML_FALLBACK });
    const ms = Date.now() - t0;
    const hasTitle = /<title/i.test(r.text);
    console.log(`PASS ${name}: via=${r.proxy} ${ms}ms html=${r.text.length}B title=${hasTitle}`);
    if (expectMs && ms > expectMs) console.log(`  WARN: 超过期望 ${expectMs}ms`);
    return true;
  } catch (e) {
    console.log(`FAIL ${name}: ${(e.reasons || [e.message]).join(' | ')} (${Date.now() - t0}ms)`);
    return false;
  }
}

async function budget(name, primary, fallback, maxMs) {
  const t0 = Date.now();
  try {
    await PX.fetchHtml('https://example.com/', { primary, fallback });
    console.log(`  UNEXPECTED SUCCESS ${name} (${Date.now() - t0}ms)`);
    return false;
  } catch (e) {
    const ms = Date.now() - t0;
    const okBudget = ms <= maxMs;
    console.log(`${okBudget ? 'PASS' : 'FAIL'} 失败预算 ${name}: ${ms}ms (限 ${maxMs}ms)`);
    console.log(`  中文错误: ${(e.reasons || []).join('；')}`);
    console.log(`  建议: ${e.hint}`);
    return okBudget;
  }
}

// 模拟全挂代理：指向必然失败的地址
const DEAD = [{ name: 'DeadProxy', url: 'https://nonexistent-proxy-xyz.invalid/?url=' }];
const DEAD2 = [{ name: 'Dead2', url: 'https://httpbin.org/status/500?url=' }];

console.log('=== 1. 成功路径（真实网络）===');
const r1 = await ok('wikipedia', 'https://www.wikipedia.org');
const r2 = await ok('hackernews', 'https://news.ycombinator.com');

console.log('\n=== 2. 失败预算（必须 ≤8s 且中文报错）===');
const b1 = await budget('首选全挂+无备用', DEAD, [], 8000);
const b2 = await budget('首选全挂+备用也挂', DEAD, DEAD2, 8000);

console.log(`\n汇总: 成功路径 ${r1 && r2 ? 'PASS' : 'FAIL'}, 失败预算 ${b1 && b2 ? 'PASS' : 'FAIL'}`);
process.exit(r1 && r2 && b1 && b2 ? 0 : 1);

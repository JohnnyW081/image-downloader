// 失败预算测试：模拟挂起型代理（永不响应），验证 8 秒内报中文错误
// 运行: node tests/failure-budget.test.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const PX = require('../js/proxies.js');

const HANG = [{ name: 'HangProxy', url: 'https://api.codetabs.com/v1/proxy?quest=' }];
const DEAD = [{ name: 'DeadProxy', url: 'https://nonexistent-proxy-xyz.invalid/?url=' }];

async function scenario(name, primary, fallback, maxMs) {
  const t0 = Date.now();
  try {
    await PX.fetchHtml('https://example.com/', { primary, fallback });
    console.log(`UNEXPECTED SUCCESS ${name}`);
    return false;
  } catch (e) {
    const ms = Date.now() - t0;
    const pass = ms <= maxMs;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${ms}ms (限 ${maxMs}ms)`);
    console.log(`  中文错误: ${(e.reasons || []).join('；')}`);
    return pass;
  }
}

const a = await scenario('挂起型代理(永不响应)', HANG, HANG, 8000);
const b = await scenario('死域名+无备用', DEAD, [], 8000);

// 首选含活代理：竞速应由活代理胜出（不抛错、限 8s）
let c = false;
try {
  const t0 = Date.now();
  const r = await PX.fetchHtml('https://www.wikipedia.org', {
    primary: [{ name: 'DeadX', url: 'https://nonexistent-x.invalid/?url=' }, { name: 'Hexlet', url: 'https://allorigins.hexlet.app/raw?url=' }],
    fallback: []
  });
  const ms = Date.now() - t0;
  c = ms <= 8000 && /<title/i.test(r.text);
  console.log(`${c ? 'PASS' : 'FAIL'} 竞速回退(死+活): via=${r.proxy} ${ms}ms`);
} catch (e) {
  console.log('FAIL 竞速回退(死+活):', (e.reasons || []).join(';'));
}

let d = false;
try {
  const r = await PX.fetchHtml('https://www.wikipedia.org', {
    primary: [{ name: 'Hexlet', url: 'https://allorigins.hexlet.app/raw?url=' }],
    fallback: []
  });
  d = /<title/i.test(r.text);
  console.log(`PASS 竞速成功路径: via=${r.proxy} ${r.ms}ms`);
} catch (e) {
  console.log('FAIL 竞速成功路径:', (e.reasons || []).join(';'));
}

process.exit(a && b && c && d ? 0 : 1);

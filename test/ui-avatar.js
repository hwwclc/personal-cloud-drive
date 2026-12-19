/**
 * 头像与搜索的浏览器端验证：注册 → 上传头像 → 顶栏渲染 → 搜索文件 → 移除头像。
 * 需在「开放注册」的服务上运行（ALLOW_REGISTER=1）。
 * 用法：BASE=http://localhost:3102 node test/ui-avatar.js
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOT_DIR = path.join(process.cwd(), 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const errors = [];
function check(label, cond, extra = '') {
  if (cond) console.log(`  ✅ ${label}`);
  else { errors.push(label + (extra ? ` ${extra}` : '')); console.log(`  ❌ ${label} ${extra}`); }
}

const run = async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && !text.includes('401')) errors.push(`[console] ${text}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));

  const username = `avatest_${Date.now().toString(36)}`;

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('#auth-screen:not(.hidden)', { timeout: 8000 });

  console.log('\n【注册】');
  await page.click('.auth-tab[data-mode="register"]');
  await page.fill('#auth-username', username);
  await page.fill('#auth-displayname', '头像测试');
  await page.fill('#auth-password', 'avatar123');
  await page.click('#auth-submit');
  await page.waitForSelector('#app-shell:not(.hidden)', { timeout: 8000 });
  check('注册进入主界面', true);

  console.log('\n【上传一个可搜索的文件】');
  const tmp = path.join(process.cwd(), 'data', 'tmp-searchable.txt');
  fs.writeFileSync(tmp, 'searchme content\n');
  await page.setInputFiles('#file-input', tmp);
  await page.waitForTimeout(1500);

  console.log('\n【搜索】');
  await page.fill('#search-input', 'searchme');
  await page.waitForTimeout(1200);
  const bc = await page.locator('#breadcrumb').innerText().catch(() => '');
  const rows = await page.locator('#file-list .list-row').count();
  check('搜索进入结果视图', bc.includes('搜索'), `breadcrumb=${bc}`);
  check('搜索命中文件', rows >= 1, `rows=${rows}`);
  await page.screenshot({ path: path.join(SHOT_DIR_SAFE(), '13-search.png') });
  await page.click('#search-clear');
  await page.waitForTimeout(600);

  console.log('\n【头像上传】');
  const png = path.join(process.cwd(), 'data', 'tmp-avatar.png');
  fs.writeFileSync(png, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64',
  ));
  await page.click('#btn-user');
  await page.waitForTimeout(200);
  await page.click('#dd-profile');
  await page.waitForSelector('#profile-avatar-input');
  await page.setInputFiles('#profile-avatar-input', png);
  await page.waitForTimeout(400);
  const previewHasImg = await page.locator('#profile-avatar-preview img').count();
  check('头像本地预览显示图片', previewHasImg === 1);
  await page.screenshot({ path: path.join(SHOT_DIR_SAFE(), '14-avatar-preview.png') });
  await page.click('#modal-foot [data-act="ok"]');
  await page.waitForTimeout(1200);

  const avatarImg = await page.locator('#user-avatar img').count();
  check('顶栏头像显示为图片', avatarImg === 1, `imgs=${avatarImg}`);
  const srcOk = await page.locator('#user-avatar img').getAttribute('src').catch(() => '');
  check('头像 src 指向头像接口', !!srcOk && srcOk.includes('/api/avatar/'), `src=${srcOk}`);
  await page.screenshot({ path: path.join(SHOT_DIR_SAFE(), '15-avatar-applied.png') });

  console.log('\n【移除头像】');
  await page.click('#btn-user');
  await page.waitForTimeout(200);
  await page.click('#dd-profile');
  await page.waitForSelector('#profile-avatar-remove');
  await page.click('#profile-avatar-remove');
  await page.click('#modal-foot [data-act="ok"]');
  await page.waitForTimeout(1000);
  const avatarImgAfter = await page.locator('#user-avatar img').count();
  check('移除后头像恢复首字母', avatarImgAfter === 0, `imgs=${avatarImgAfter}`);

  await browser.close();

  console.log(`\n${'='.repeat(46)}`);
  if (errors.length) {
    console.log(`  ❌ 发现 ${errors.length} 个问题：`);
    errors.forEach((e) => console.log(`     - ${e}`));
    process.exit(1);
  }
  console.log('  ✅ 头像与搜索 UI 验证全部通过，无控制台错误');
  console.log('='.repeat(46) + '\n');
  process.exit(0);
};

function SHOT_DIR_SAFE() {
  const d = path.join(process.cwd(), 'screenshots');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

run().catch((err) => { console.error('UI 验证异常:', err); process.exit(1); });

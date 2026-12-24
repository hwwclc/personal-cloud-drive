/**
 * 浏览器端渲染验证：真实走一遍 UI 流程并截图。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOT_DIR = path.join(process.cwd(), 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const errors = [];

async function shot(page, name) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: false });
  console.log(`  📸 ${name}.png`);
}

const run = async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    const text = msg.text();
    // 未登录时 /api/auth/me 返回 401 属预期行为，不计入错误
    if (msg.type() === 'error' && !text.includes('401')) errors.push(`[console] ${text}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));

  const username = `demo_${Date.now().toString(36)}`;

  console.log('\n【登录页】');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('#auth-screen:not(.hidden)', { timeout: 8000 });
  await shot(page, '01-login');

  console.log('\n【注册】');
  await page.click('.auth-tab[data-mode="register"]');
  await page.fill('#auth-username', username);
  await page.fill('#auth-displayname', '演示用户');
  await page.fill('#auth-password', 'demo12345');
  await shot(page, '02-register');
  await page.click('#auth-submit');

  await page.waitForSelector('#app-shell:not(.hidden)', { timeout: 8000 });
  console.log('  ✅ 注册后进入主界面');

  console.log('\n【创建目录】');
  await page.click('#btn-new-root-folder');
  await page.waitForSelector('#new-folder-input');
  await page.fill('#new-folder-input', '项目资料');
  await page.click('#modal-foot [data-act="ok"]');
  await page.waitForTimeout(700);
  await shot(page, '03-main-empty');

  // 进子目录
  await page.click('.tree-item');
  await page.waitForTimeout(600);

  console.log('\n【上传文件】');
  const tmp = path.join(process.cwd(), 'data', 'tmp-sample.txt');
  fs.writeFileSync(tmp, '个人云盘演示文本\nline 2\nline 3\n');
  const png = path.join(process.cwd(), 'data', 'tmp-sample.png');
  // 生成一个 1x1 PNG
  fs.writeFileSync(png, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ));
  await page.setInputFiles('#file-input', [tmp, png]);
  await page.waitForTimeout(1600);
  await shot(page, '04-uploaded');

  const rowCount = await page.locator('#file-list .list-row').count();
  console.log(`  ✅ 列表渲染 ${rowCount} 行`);
  if (rowCount < 2) errors.push(`上传后只渲染了 ${rowCount} 行`);

  console.log('\n【网格视图】');
  await page.click('#btn-view');
  await page.waitForTimeout(400);
  await shot(page, '05-grid');
  await page.click('#btn-view');

  console.log('\n【右键菜单】');
  await page.click('#file-list .list-row >> nth=0 >> .cell-actions .icon-btn >> nth=-1');
  await page.waitForSelector('#context-menu:not(.hidden)');
  await shot(page, '06-context-menu');
  await page.keyboard.press('Escape');

  console.log('\n【搜索】');
  await page.fill('#search-input', 'sample');
  await page.waitForTimeout(700);
  await shot(page, '07-search');
  await page.click('#search-clear');
  await page.waitForTimeout(500);

  console.log('\n【分享弹窗】');
  await page.click('#file-list .list-row >> nth=0 >> .cell-actions .icon-btn >> nth=-1');
  await page.waitForSelector('#context-menu:not(.hidden)');
  await page.click('[data-ctx="share"]');
  await page.waitForSelector('#share-password');
  await page.click('#share-gen-password');
  const generatedPwd = await page.inputValue('#share-password');
  console.log(`  ✅ 已生成随机口令（${generatedPwd.length} 位）`);
  await page.selectOption('#share-mode', 'timed');
  await page.waitForSelector('#share-timed-wrap:not(.hidden)');
  await shot(page, '08-share-dialog');
  await page.selectOption('#share-mode', 'permanent');
  await page.click('#modal-foot [data-act="ok"]');
  await page.waitForSelector('#share-result:not(.hidden)');
  await page.waitForTimeout(500);
  await shot(page, '08-share');
  const shareText = await page.inputValue('#share-text');
  if (!shareText.includes('/s/')) errors.push('分享文本缺少链接');
  if (!shareText.includes(generatedPwd)) errors.push('分享文本缺少口令');
  if (!shareText.includes('永久有效')) errors.push('分享文本缺有效期说明');
  console.log('  ✅ 分享文本已生成（含链接、口令、有效期）');
  const linkMatch = shareText.match(/https?:\/\/\S+\/s\/[a-f0-9]+/);
  const link = linkMatch ? linkMatch[0] : '';
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  // Windows 剪贴板会把 LF 规范成 CRLF，比较前统一换行符
  if (clip.replace(/\r\n/g, '\n') !== shareText) {
    errors.push('自动复制到剪贴板的文本与分享文本不一致');
  } else {
    console.log('  ✅ 分享文本已自动复制到剪贴板');
  }
  await page.click('#modal-close');

  console.log('\n【分享页】');
  const guest = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const gpage = await guest.newPage();
  gpage.on('pageerror', (err) => errors.push(`[share pageerror] ${err.message}`));
  await gpage.goto(link, { waitUntil: 'networkidle' });
  await gpage.waitForSelector('#share-content:not(.hidden), #share-error-box:not(.hidden)');
  await gpage.waitForTimeout(500);
  if (await gpage.locator('#share-password-wrap:not(.hidden)').count()) {
    await gpage.fill('#share-password', generatedPwd);
    await gpage.click('#share-verify');
    await gpage.waitForSelector('#share-download-wrap:not(.hidden)');
    console.log('  ✅ 分享页口令验证通过');
  } else {
    errors.push('分享页未显示口令输入框');
  }
  await gpage.waitForTimeout(400);
  await gpage.screenshot({ path: path.join(SHOT_DIR, '09-share-page.png') });
  console.log('  📸 09-share-page.png');

  // 实际下载一次
  const [download] = await Promise.all([
    gpage.waitForEvent('download', { timeout: 8000 }).catch(() => null),
    gpage.click('#share-download').catch(() => {}),
  ]);
  if (download) console.log(`  ✅ 分享页下载成功: ${download.suggestedFilename()}`);
  else errors.push('分享页下载未触发');
  await guest.close();

  console.log('\n【一次性分享】');
  await page.click('#file-list .list-row >> nth=0 >> .cell-actions .icon-btn >> nth=-1');
  await page.waitForSelector('#context-menu:not(.hidden)');
  await page.click('[data-ctx="share"]');
  await page.waitForSelector('#share-password');
  await page.selectOption('#share-mode', 'once');
  await page.click('#modal-foot [data-act="ok"]');
  await page.waitForSelector('#share-result:not(.hidden)');
  await page.waitForTimeout(400);
  const onceText = await page.inputValue('#share-text');
  if (!onceText.includes('一次性')) errors.push('一次性分享文本缺有效期说明');
  const onceLink = (onceText.match(/https?:\/\/\S+\/s\/[a-f0-9]+/) || [''])[0];
  await page.click('#modal-close');

  const guest2 = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const g2 = await guest2.newPage();
  await g2.goto(onceLink, { waitUntil: 'networkidle' });
  await g2.waitForSelector('#share-once-tip:not(.hidden)');
  console.log('  ✅ 分享页显示一次性提示');
  g2.once('dialog', (d) => d.accept());
  const [dl2] = await Promise.all([
    g2.waitForEvent('download', { timeout: 8000 }).catch(() => null),
    g2.click('#share-download'),
  ]);
  if (dl2) console.log('  ✅ 一次性分享下载成功');
  else errors.push('一次性分享未触发下载');
  await g2.reload({ waitUntil: 'networkidle' });
  await g2.waitForSelector('#share-error-box:not(.hidden)');
  const onceErr = await g2.locator('#share-error-text').innerText();
  if (onceErr.includes('已被使用') || onceErr.includes('失效')) console.log(`  ✅ 一次性链接下载后立即失效：${onceErr}`);
  else errors.push(`一次性链接未失效: ${onceErr}`);
  await guest2.close();

  console.log('\n【回收站】');
  await page.click('#file-list .list-row >> nth=0 >> .cell-actions .icon-btn >> nth=-1');
  await page.waitForSelector('#context-menu:not(.hidden)');
  await page.click('[data-ctx="trash"]');
  await page.waitForTimeout(800);
  await page.click('.nav-item[data-view="trash"]');
  await page.waitForTimeout(700);
  await shot(page, '10-trash');

  console.log('\n【账号设置】');
  await page.click('#btn-user');
  await page.waitForTimeout(300);
  await page.click('#dd-profile');
  await page.waitForSelector('#profile-name');
  await shot(page, '11-profile');
  await page.click('#modal-close');

  console.log('\n【移动端适配】');
  await page.setViewportSize({ width: 420, height: 860 });
  await page.waitForTimeout(600);
  await shot(page, '12-mobile');

  await browser.close();

  console.log('\n' + '='.repeat(46));
  if (errors.length) {
    console.log(`  ⚠️  发现 ${errors.length} 个前端问题：`);
    errors.forEach((e) => console.log(`    - ${e}`));
    process.exit(1);
  }
  console.log('  ✅ 浏览器端无 console / page 错误');
  console.log('='.repeat(46));
};

run().catch((err) => {
  console.error('渲染验证异常:', err);
  process.exit(1);
});

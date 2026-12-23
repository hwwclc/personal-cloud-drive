#!/usr/bin/env node
/**
 * 卸载功能验证（全部在临时沙箱中进行，不触碰真实数据与真实服务）。
 *
 * 覆盖：
 *   1. 卸载入口 bat / 桌面③图标 的静态校验（纯 ASCII、CRLF、自删、指向 uninstall.js）
 *   2. --dry-run 不做任何修改
 *   3. 默认保留数据与程序，仅清理入口
 *   4. 删除数据（默认先备份到同级目录）
 *   5. 删除数据（--no-backup）
 *   6. 删除程序文件夹（延迟自删，数据先自动备份）
 *   7. 正在运行的入口 bat 跳过自删（PCD_INVOKED_BAT）
 *
 * 安全措施：测试进程使用独立 PORT（39999），避免误停真实服务。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`);
  } else {
    failed++;
    console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`);
  }
}

function runUninstall(args, extraEnv = {}) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'uninstall.js'), ...args], {
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, PORT: '39999', ...extraEnv },
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 构造一套假的安装环境，返回各路径 */
function makeSandbox(label) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `pcd-uninstall-${label}-`));
  const root = path.join(base, 'app');
  const desktop = path.join(base, 'desktop');
  const startup = path.join(base, 'startup');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'blobs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'avatars'), { recursive: true });
  fs.mkdirSync(desktop, { recursive: true });
  fs.mkdirSync(startup, { recursive: true });

  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"personal-cloud-drive"}');
  fs.writeFileSync(path.join(root, 'server.js'), '// stub');
  fs.writeFileSync(path.join(root, 'data', 'db.json'), '{"users":[]}');
  fs.writeFileSync(path.join(root, 'data', 'blobs', 'f1'), 'hello');
  fs.writeFileSync(path.join(root, 'data', 'avatars', 'u1'), 'img');
  // 数据量非空，便于断言备份完整性
  fs.writeFileSync(path.join(root, 'data', 'db.json'), JSON.stringify({ users: [{ id: 1 }] }));

  for (const n of ['云盘①一键启动.bat', '云盘②一键停止.bat', '云盘③一键卸载.bat']) {
    fs.writeFileSync(path.join(desktop, n), '@echo off\r\n');
  }
  fs.writeFileSync(path.join(desktop, '个人云盘.lnk'), 'stale');
  fs.writeFileSync(path.join(startup, '个人云盘（开机自启）.bat'), '@echo off\r\n');

  return { base, root, desktop, startup };
}

function desktopFiles(s) {
  return fs.readdirSync(s.desktop).sort();
}

async function main() {
  console.log('【1】卸载入口静态校验');
  {
    const rootBat = path.join(ROOT, 'uninstall.bat');
    check('根目录 uninstall.bat 存在', fs.existsSync(rootBat));
    const buf = fs.readFileSync(rootBat);
    check('uninstall.bat 纯 ASCII', ![...buf].some((b) => b > 0x7f));
    check('uninstall.bat CRLF', buf.toString('ascii').includes('\r\n'));
    check('uninstall.bat 调用 uninstall.js', buf.toString('ascii').includes('uninstall.js'));

    const gen = await import('./install-shortcut.js');
    const bat = gen.batScript('uninstall');
    check('桌面③bat 纯 ASCII', ![...bat].some((c) => c.charCodeAt(0) > 0x7f));
    check('桌面③bat 调用 uninstall.js', bat.includes('scripts\\uninstall.js'));
    check('桌面③bat 设 PCD_INVOKED_BAT', bat.includes('PCD_INVOKED_BAT'));
    check('桌面③bat 结束后自删', bat.includes('(goto) 2>nul & del "%~f0"'));
    check('桌面③bat 不最小化（交互可见）', !bat.includes('start "" /min'));
    const names = gen.desktopScripts().map((s) => path.basename(s.file));
    check('desktopScripts 含卸载图标', names.includes('云盘③一键卸载.bat'));
  }

  console.log('\n【2】--dry-run 不做任何修改');
  {
    const s = makeSandbox('dry');
    const r = runUninstall(['--dry-run', '--root', s.root, '--desktop', s.desktop, '--startup', s.startup]);
    check('退出码 0', r.code === 0, `code=${r.code}`);
    check('输出标注 dry-run', r.out.includes('dry-run'));
    check('输出卸载步骤', r.out.includes('[1/4]') && r.out.includes('[4/4]'));
    check('桌面入口未被删除', desktopFiles(s).length === 4, desktopFiles(s).join(','));
    check('数据仍在', fs.existsSync(path.join(s.root, 'data', 'db.json')));
    check('程序文件夹仍在', fs.existsSync(path.join(s.root, 'package.json')));
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log('\n【3】默认保留数据与程序，仅清理入口');
  {
    const s = makeSandbox('keep');
    const r = runUninstall([
      '--keep-data', '--keep-app',
      '--root', s.root, '--desktop', s.desktop, '--startup', s.startup,
    ]);
    check('退出码 0', r.code === 0, `code=${r.code}`);
    check('桌面入口已清理', desktopFiles(s).length === 0, desktopFiles(s).join(','));
    check('自启项已清理', fs.readdirSync(s.startup).length === 0);
    check('数据仍在', fs.existsSync(path.join(s.root, 'data', 'blobs', 'f1')));
    check('程序文件夹仍在', fs.existsSync(path.join(s.root, 'package.json')));
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log('\n【4】删除数据（默认备份到同级目录）');
  {
    const s = makeSandbox('databk');
    const r = runUninstall([
      '--remove-data', '--keep-app',
      '--root', s.root, '--desktop', s.desktop, '--startup', s.startup,
    ]);
    check('退出码 0', r.code === 0, `code=${r.code}`);
    check('数据目录已删除', !fs.existsSync(path.join(s.root, 'data')));
    const backups = fs.readdirSync(s.base).filter((n) => n.startsWith('personal-cloud-drive-data-backup-'));
    check('已生成同级备份目录', backups.length === 1, backups.join(','));
    const backupOk = backups.length === 1
      && fs.existsSync(path.join(s.base, backups[0], 'blobs', 'f1'))
      && fs.existsSync(path.join(s.base, backups[0], 'db.json'));
    check('备份内容完整', backupOk);
    check('程序文件夹仍在', fs.existsSync(path.join(s.root, 'package.json')));
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log('\n【5】删除数据（--no-backup 不备份）');
  {
    const s = makeSandbox('datanb');
    const r = runUninstall([
      '--remove-data', '--no-backup', '--keep-app',
      '--root', s.root, '--desktop', s.desktop, '--startup', s.startup,
    ]);
    check('退出码 0', r.code === 0, `code=${r.code}`);
    check('数据目录已删除', !fs.existsSync(path.join(s.root, 'data')));
    const backups = fs.readdirSync(s.base).filter((n) => n.startsWith('personal-cloud-drive-data-backup-'));
    check('未生成备份', backups.length === 0);
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log('\n【6】删除程序文件夹（延迟自删，数据先自动备份）');
  {
    const s = makeSandbox('app');
    const r = runUninstall([
      '--keep-data', '--remove-app',
      '--root', s.root, '--desktop', s.desktop, '--startup', s.startup,
    ]);
    check('退出码 0', r.code === 0, `code=${r.code}`);
    check('提示已删除程序文件夹', r.out.includes('已删除程序文件夹') || r.out.includes('已删除大部分内容'), r.out.slice(-200));
    // 延迟 rmdir 约 3 秒后执行，等待 8 秒再断言
    await sleep(8000);
    check('程序文件夹已删除', !fs.existsSync(s.root), s.root);
    const backups = fs.readdirSync(s.base).filter((n) => n.startsWith('personal-cloud-drive-data-backup-'));
    check('数据已自动备份', backups.length === 1, backups.join(','));
    check('备份内数据完整', backups.length === 1 && fs.existsSync(path.join(s.base, backups[0], 'blobs', 'f1')));
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log('\n【7】正在运行的入口 bat 不被删除（PCD_INVOKED_BAT）');
  {
    const s = makeSandbox('invoked');
    const invoked = path.join(s.desktop, '云盘③一键卸载.bat');
    const r = runUninstall(
      ['--keep-data', '--keep-app', '--root', s.root, '--desktop', s.desktop, '--startup', s.startup],
      { PCD_INVOKED_BAT: invoked },
    );
    check('退出码 0', r.code === 0, `code=${r.code}`);
    const left = desktopFiles(s);
    check('调用中的 bat 被保留', left.length === 1 && left[0] === '云盘③一键卸载.bat', left.join(','));
    check('输出注明保留', r.out.includes('保留（正在运行）'));
    fs.rmSync(s.base, { recursive: true, force: true });
  }

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

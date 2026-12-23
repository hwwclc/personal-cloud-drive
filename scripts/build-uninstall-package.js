#!/usr/bin/env node
/**
 * 打包独立「卸载包」。
 *
 *   npm run package:uninstall
 *
 * 产物: data/releases/personal-cloud-drive-uninstall.zip
 *   卸载.bat        入口（纯 ASCII）：定位 node 运行 uninstall.js
 *   uninstall.js    卸载程序本体（与 scripts/uninstall.js 同步复制，自包含）
 *   卸载说明.txt    使用说明与安全须知
 *
 * 用法：解压后双击「卸载.bat」。若解压位置不在云盘安装目录内，
 * 卸载程序会提示把安装文件夹拖进窗口（也支持 --root 参数）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const RELEASES = path.join(ROOT, 'data', 'releases');
const STAGING = path.join(RELEASES, '.uninstall-staging');
const ZIP = path.join(RELEASES, 'personal-cloud-drive-uninstall.zip');

/** 通用入口 bat：不写死安装路径，由 uninstall.js 自动探测或询问（纯 ASCII、CRLF） */
function entryBat() {
  return [
    '@echo off',
    'setlocal',
    'set "NODE_EXE="',
    'rem 1) doubao sandbox node runtimes',
    'for /d %%D in ("%LOCALAPPDATA%\\doubao\\user data\\sandbox_runtime\\bases\\*") do if not defined NODE_EXE if exist "%%D\\node\\node.exe" set "NODE_EXE=%%D\\node\\node.exe"',
    'rem 2) node on PATH',
    'if not defined NODE_EXE for /f "delims=" %%N in (\'where node 2^>nul\') do set "NODE_EXE=%%N"',
    'if not defined NODE_EXE (echo Node.js runtime not found & pause & exit /b 1)',
    '"%NODE_EXE%" "%~dp0uninstall.js"',
    'echo.',
    'echo Uninstall finished. You can close this window.',
    'pause',
    'exit /b 0',
    '',
  ].join('\r\n');
}

/** 使用说明（UTF-8） */
function readme() {
  return [
    '个人云盘 · 卸载包',
    '========================',
    '',
    '使用方法',
    '--------',
    '1. 双击「卸载.bat」。',
    '2. 若提示「未自动找到安装位置」，请把云盘安装文件夹',
    '   （包含 package.json 的那个文件夹）拖到黑色窗口里，然后按回车。',
    '3. 按照窗口提示选择要执行的卸载步骤。',
    '',
    '卸载步骤（每一步都可跳过）',
    '--------------------------',
    '1. 停止正在运行的云盘服务；',
    '2. 清理桌面与开机自启的入口图标（①启动 / ②停止 / ③卸载）；',
    '3. （可选，默认保留）删除云盘数据 —— 账号、上传的文件、头像；',
    '4. （可选，默认保留）删除整个程序文件夹（含代码与依赖）。',
    '',
    '数据安全',
    '--------',
    '- 数据与程序默认都保留，只清理入口；日后进安装目录运行 npm start 即可继续使用。',
    '- 删除数据属于不可逆操作：需要手动键入「删除数据」四个字才会执行，',
    '  并且默认先把数据备份到安装目录的同级目录',
    '  （personal-cloud-drive-data-backup-<时间戳>）再删除。',
    '- 删除程序文件夹同样需要键入「删除程序」确认；若数据仍在，会先自动备份。',
    '',
    '环境要求',
    '--------',
    '- 需要 Node.js 运行时（卸载程序本身用它运行，不依赖云盘的 node_modules）。',
    '- 若提示 Node.js not found：请先安装 Node.js（https://nodejs.org），',
    '  或手动删除桌面上的「云盘①②③」图标、并在任务管理器中结束 node 进程。',
    '',
    '命令行参数（可选）',
    '------------------',
    '  --dry-run       只显示将要做什么，不实际执行',
    '  --root <目录>   指定云盘安装位置（跳过拖拽询问）',
    '  --remove-data   跳过询问，备份并删除数据',
    '  --remove-app    跳过询问，删除程序文件夹',
    '  --no-backup     删除数据时不备份（危险）',
    '',
  ].join('\r\n');
}

function main() {
  console.log('打包卸载包 ...');

  // 清理与压缩后的收尾都不应因删除接口抖动而失败（部分环境 rmSync 走回收站通道）
  try { fs.rmSync(STAGING, { recursive: true, force: true }); } catch { /* 重建即可 */ }
  fs.mkdirSync(STAGING, { recursive: true });

  // 1) 卸载程序本体（自包含副本）
  const jsSrc = path.join(ROOT, 'scripts', 'uninstall.js');
  if (!fs.existsSync(jsSrc)) {
    console.error(`缺少 ${jsSrc}`);
    process.exit(1);
  }
  fs.copyFileSync(jsSrc, path.join(STAGING, 'uninstall.js'));

  // 2) 入口 bat（纯 ASCII、CRLF、无 BOM）
  fs.writeFileSync(path.join(STAGING, '卸载.bat'), entryBat(), 'ascii');

  // 3) 说明（UTF-8）
  fs.writeFileSync(path.join(STAGING, '卸载说明.txt'), readme(), 'utf8');

  // 压缩（zip 内文件名可为中文，PowerShell Compress-Archive 原生支持）
  try { fs.rmSync(ZIP, { force: true }); } catch { /* Compress-Archive -Force 覆盖 */ }
  const ps = `Compress-Archive -Path '${STAGING.replace(/\//g, '\\')}\\*' -DestinationPath '${ZIP.replace(/\//g, '\\')}' -Force`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    timeout: 60000,
  });
  if (r.status !== 0 || !fs.existsSync(ZIP)) {
    console.error('压缩失败:', r.stderr || r.stdout);
    process.exit(1);
  }

  try { fs.rmSync(STAGING, { recursive: true, force: true }); } catch { console.log('（暂存目录清理失败，可手动删除 data/releases/.uninstall-staging）'); }

  const size = fs.statSync(ZIP).size;
  console.log(`已生成 ${ZIP}（${(size / 1024).toFixed(1)} KB）`);
  console.log('内容: 卸载.bat / uninstall.js / 卸载说明.txt');
}

main();

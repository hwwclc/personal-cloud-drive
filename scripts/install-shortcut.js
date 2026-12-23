#!/usr/bin/env node
/**
 * 在桌面创建「个人云盘」一键启动/停止/卸载入口。
 *
 *   node scripts/install-shortcut.js            创建桌面脚本
 *   node scripts/install-shortcut.js --autostart 额外创建开机自启项
 *   node scripts/install-shortcut.js --remove    删除已创建的脚本
 *
 * 为什么用 .bat 而不是 .lnk / .vbs：
 *   - 自写的 .lnk 的 ID List 不符合 Windows Shell 规范，显示空白图标且双击无反应；
 *   - .vbs 的文件关联常被第三方编辑器（TRAE / 文本编辑器等）抢占，
 *     双击弹出「选择应用」而非执行脚本；
 *   - .bat 关联到命令解释器，最稳定，双击必定执行。
 * 详见 README「实现说明」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT, pickNode } from './runtime.js';

function desktopDir() {
  const candidates = [];
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'scripts', 'paths.json'), 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    if (cfg.desktop) candidates.push(cfg.desktop);
  } catch { /* 配置文件不存在则继续探测 */ }

  if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'Desktop'));
  for (const drive of ['D:', 'E:', 'F:', 'C:']) candidates.push(path.join(`${drive}\\`, 'Desktop'));

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
    } catch { /* 忽略不可访问项 */ }
  }
  return path.join(os.homedir(), 'Desktop');
}

function startupDir() {
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'scripts', 'paths.json'), 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    if (cfg.startup && fs.existsSync(cfg.startup)) return cfg.startup;
  } catch { /* 回退 */ }
  return path.join(
    os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu',
    'Programs', 'Startup',
  );
}

export const DESKTOP = desktopDir();
export const LAUNCHER = path.join(ROOT, 'scripts', 'desktop-launcher.js');

/** 从已放行清单推导固定 hash，让 bat 优先使用放行运行时 */
function allowedHashes() {
  const out = [];
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'firewall-nodes.json'), 'utf8').replace(/^\uFEFF/, ''));
    for (const p of cfg.allowedNodePaths || []) {
      const m = String(p).match(/[\\/]bases[\\/]([a-f0-9]+)[\\/]node/i);
      if (m) out.push(m[1]);
    }
  } catch { /* 清单不存在时由 bat 的通配符查找兜底 */ }
  return out;
}

/** 生成 bat 内容（纯 ASCII、CRLF） */
export function batScript(action) {
  const winRoot = ROOT.split('/').join('\\');
  const allowedLines = allowedHashes().map(
    (h) => `if not defined NODE_EXE if exist "%LOCALAPPDATA%\\doubao\\user data\\sandbox_runtime\\bases\\${h}\\node\\node.exe" set "NODE_EXE=%LOCALAPPDATA%\\doubao\\user data\\sandbox_runtime\\bases\\${h}\\node\\node.exe"`,
  );
  const nodeLookup = [
    'rem 1) firewall-allowed node runtimes (fixed hashes)',
    'set "NODE_EXE="',
    ...allowedLines,
    'rem 2) any other doubao sandbox node',
    'for /d %%D in ("%LOCALAPPDATA%\\doubao\\user data\\sandbox_runtime\\bases\\*") do if not defined NODE_EXE if exist "%%D\\node\\node.exe" set "NODE_EXE=%%D\\node\\node.exe"',
    'rem 3) node on PATH',
    'if not defined NODE_EXE for /f "delims=" %%N in (\'where node 2^>nul\') do set "NODE_EXE=%%N"',
    'if not defined NODE_EXE (echo Node.js runtime not found & pause & exit /b 1)',
  ];

  // 卸载入口：需要可见控制台做交互确认，且最后自删（卸载脚本会跳过正在运行的本 bat）
  if (action === 'uninstall') {
    return [
      '@echo off',
      'setlocal',
      `set "ROOT=${winRoot}"`,
      '',
      ...nodeLookup,
      '',
      'set "PCD_INVOKED_BAT=%~f0"',
      '"%NODE_EXE%" "%ROOT%\\scripts\\uninstall.js" --root "%ROOT%"',
      'echo.',
      'echo Uninstall finished. You can close this window.',
      'pause',
      '(goto) 2>nul & del "%~f0"',
      '',
    ].join('\r\n');
  }

  return [
    '@echo off',
    'setlocal',
    `set "ROOT=${winRoot}"`,
    'set "LAUNCHER=%ROOT%\\scripts\\desktop-launcher.js"',
    '',
    ...nodeLookup,
    '',
    `start "" /min "%NODE_EXE%" "%LAUNCHER%" ${action}`,
    'exit /b 0',
    '',
  ].join('\r\n');
}

export function desktopScripts() {
  return [
    { file: path.join(DESKTOP, '云盘①一键启动.bat'), action: 'start' },
    { file: path.join(DESKTOP, '云盘②一键停止.bat'), action: 'stop' },
    { file: path.join(DESKTOP, '云盘③一键卸载.bat'), action: 'uninstall' },
  ];
}

function remove() {
  let n = 0;
  const stale = [
    ...desktopScripts().map((s) => s.file),
    path.join(DESKTOP, '云盘①一键启动.vbs'),
    path.join(DESKTOP, '云盘②一键停止.vbs'),
    path.join(DESKTOP, '个人云盘-启动.lnk'),
    path.join(DESKTOP, '个人云盘-停止.lnk'),
    path.join(DESKTOP, '个人云盘.lnk'),
    path.join(DESKTOP, '个人云盘 - 停止.lnk'),
    path.join(startupDir(), '个人云盘（开机自启）.vbs'),
    path.join(startupDir(), '个人云盘（开机自启）.bat'),
  ];
  for (const p of stale) {
    try {
      if (fs.existsSync(p)) { fs.unlinkSync(p); n++; }
    } catch { /* 被锁定的旧文件忽略 */ }
  }
  console.log(`已删除 ${n} 个桌面入口`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--remove')) { remove(); return; }

  if (!fs.existsSync(LAUNCHER)) {
    console.error(`找不到启动脚本: ${LAUNCHER}`);
    process.exit(1);
  }
  if (!fs.existsSync(DESKTOP)) {
    console.error(`找不到桌面目录: ${DESKTOP}`);
    process.exit(1);
  }

  const created = [];
  for (const s of desktopScripts()) {
    fs.writeFileSync(s.file, batScript(s.action), 'ascii');
    created.push(s.file);
  }

  if (args.includes('--autostart')) {
    try {
      const autostart = path.join(startupDir(), '个人云盘（开机自启）.bat');
      fs.writeFileSync(autostart, batScript('start'), 'ascii');
      created.push(autostart);
    } catch (err) {
      console.error(`开机自启项创建失败（可稍后手动添加）: ${err?.message || err}`);
    }
  }

  console.log('已创建桌面入口:');
  for (const p of created) console.log(`  ${p}`);
  console.log('');
  console.log(`桌面目录: ${DESKTOP}`);
  console.log(`启动器  : ${LAUNCHER}`);
  console.log(`运行时  : ${pickNode().exe}`);
}

// 仅在被直接执行时创建/清理入口，被 import（如测试）时只导出工具函数
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

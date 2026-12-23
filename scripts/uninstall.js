#!/usr/bin/env node
/**
 * 个人云盘 · 卸载程序（自包含，仅依赖 Node 内置模块）。
 *
 *   node scripts/uninstall.js                 交互式卸载
 *   node scripts/uninstall.js --dry-run       只显示将要做什么，不实际执行
 *   node scripts/uninstall.js --remove-data   跳过询问，直接备份并删除数据
 *   node scripts/uninstall.js --remove-app    跳过询问，直接删除程序文件夹
 *   node scripts/uninstall.js --no-backup     删除数据时不备份（危险）
 *   node scripts/uninstall.js --root <dir>    指定安装位置（默认自动探测）
 *   node scripts/uninstall.js --desktop <dir> 指定桌面目录（默认自动探测）
 *
 * 卸载步骤：
 *   1. 停止正在运行的服务（PID 文件 + 端口探测，taskkill 结束进程树）
 *   2. 清理桌面与开机自启入口（①启动 / ②停止 / ③卸载 及历史遗留图标）
 *   3. （可选，默认否）删除数据 data/ —— 需键入「删除数据」确认，默认先备份到安装目录的同级目录
 *   4. （可选，默认否）删除程序文件夹 —— 需键入「删除程序」确认，延迟自删避免占用
 *
 * 安全约定：
 *   - 数据与程序默认都保留，只卸载「入口」，随时可 npm start 找回；
 *   - 删除数据 / 删除程序属于不可逆操作，必须显式键入确认短语；
 *   - 删除数据前默认备份到 <安装目录同级>/personal-cloud-drive-data-backup-<时间戳>/；
 *   - --dry-run 模式下不做任何写操作。
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- 参数解析 ----------

const args = process.argv.slice(2);
const flags = {
  dryRun: args.includes('--dry-run'),
  removeData: args.includes('--remove-data'),
  removeApp: args.includes('--remove-app'),
  keepData: args.includes('--keep-data'),
  keepApp: args.includes('--keep-app'),
  noBackup: args.includes('--no-backup'),
};

function optValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
}

// ---------- 路径解析 ----------

/** 探测安装位置：--root > 脚本所在项目 > 询问用户 */
function resolveRoot() {
  const given = optValue('--root');
  if (given) return path.resolve(given.replace(/["']/g, ''));

  // 脚本在 <root>/scripts/ 下（项目内运行）
  const parent = path.join(HERE, '..');
  if (fs.existsSync(path.join(parent, 'server.js')) && fs.existsSync(path.join(parent, 'package.json'))) {
    return parent;
  }
  // 脚本被解压到项目根（独立卸载包解压进项目）
  if (fs.existsSync(path.join(HERE, 'server.js')) && fs.existsSync(path.join(HERE, 'package.json'))) {
    return HERE;
  }
  return null;
}

/** 探测桌面目录（支持 paths.json 重定向到其它磁盘） */
function resolveDesktop(root) {
  const given = optValue('--desktop');
  if (given) return path.resolve(given.replace(/["']/g, ''));

  const candidates = [];
  try {
    const raw = fs.readFileSync(path.join(root, 'scripts', 'paths.json'), 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    if (cfg.desktop) candidates.push(cfg.desktop);
  } catch { /* 配置不存在则继续 */ }

  if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'Desktop'));
  for (const drive of ['D:', 'E:', 'F:', 'C:']) candidates.push(path.join(`${drive}\\`, 'Desktop'));

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
    } catch { /* 忽略 */ }
  }
  return path.join(os.homedir(), 'Desktop');
}

/** 探测开机自启目录 */
function resolveStartup(root) {
  const given = optValue('--startup');
  if (given) return path.resolve(given.replace(/["']/g, ''));
  try {
    const raw = fs.readFileSync(path.join(root, 'scripts', 'paths.json'), 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    if (cfg.startup && fs.existsSync(cfg.startup)) return cfg.startup;
  } catch { /* 回退 */ }
  return path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

// ---------- 交互 ----------

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(question) {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

async function askYesNo(question, defaultYes = false) {
  const hint = defaultYes ? '[Y/n]' : '[y/N]';
  const answer = (await ask(`${question} ${hint} `)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === 'y' || answer === 'yes' || answer === '是';
}

async function askConfirm(question, phrase) {
  console.log(`\n⚠️  ${question}`);
  const answer = await ask(`   请键入「${phrase}」确认（区分大小写，直接回车取消）: `);
  return answer === phrase;
}

// ---------- 步骤 1：停止服务 ----------

function readPid(root) {
  try {
    const pid = Number(fs.readFileSync(path.join(root, 'data', 'server.pid'), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function findByPort(port, cb) {
  execFile('netstat', ['-ano', '-p', 'TCP'], { maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
    if (err) { cb(null); return; }
    const needle = `:${port}`;
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.includes('LISTENING')) continue;
      const cols = line.trim().split(/\s+/);
      if (cols.length < 5) continue;
      if (!cols[1].endsWith(needle)) continue;
      const pid = Number(cols[4]);
      if (Number.isInteger(pid) && pid > 0) { cb(pid); return; }
    }
    cb(null);
  });
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return !isAlive(pid);
}

async function stopService(root) {
  const pid = readPid(root);
  if (pid) {
    const ok = killTree(pid);
    try { fs.unlinkSync(path.join(root, 'data', 'server.pid')); } catch { /* 忽略 */ }
    return ok ? `已停止服务（PID ${pid}）` : `服务进程 ${pid} 未能结束，请稍后手动检查`;
  }
  const port = Number(process.env.PORT) || 3000;
  const target = await new Promise((resolve) => findByPort(port, resolve));
  if (target) {
    const ok = killTree(target);
    return ok ? `已停止占用 ${port} 端口的服务（PID ${target}）` : `端口 ${port} 的进程 ${target} 未能结束`;
  }
  return '服务本就未在运行';
}

// ---------- 步骤 2：清理入口 ----------

function shortcutList(root, desktop, startup) {
  return [
    // 当前方案的桌面入口
    path.join(desktop, '云盘①一键启动.bat'),
    path.join(desktop, '云盘②一键停止.bat'),
    path.join(desktop, '云盘③一键卸载.bat'),
    // 历史遗留（.lnk / .vbs 旧方案，部分可能被系统锁定）
    path.join(desktop, '云盘①一键启动.vbs'),
    path.join(desktop, '云盘②一键停止.vbs'),
    path.join(desktop, '个人云盘-启动.lnk'),
    path.join(desktop, '个人云盘-停止.lnk'),
    path.join(desktop, '个人云盘.lnk'),
    path.join(desktop, '个人云盘 - 停止.lnk'),
    // 开机自启
    path.join(startup, '个人云盘（开机自启）.vbs'),
    path.join(startup, '个人云盘（开机自启）.bat'),
  ];
}

function removeShortcuts(root, desktop, startup) {
  const invokedBat = process.env.PCD_INVOKED_BAT ? path.resolve(process.env.PCD_INVOKED_BAT) : null;
  const removed = [];
  const kept = [];
  const failed = [];
  for (const p of shortcutList(root, desktop, startup)) {
    if (invokedBat && path.resolve(p) === invokedBat) { kept.push(p); continue; }
    try {
      if (fs.existsSync(p)) { fs.unlinkSync(p); removed.push(p); }
    } catch {
      failed.push(p); // 被系统锁定的旧 .lnk 等，留给用户手动处理
    }
  }
  return { removed, kept, failed };
}

// ---------- 步骤 3：数据 ----------

function dataDir(root) {
  return path.join(root, 'data');
}

/** 递归复制目录（不用 fs.cpSync：部分环境对批量复制接口做限制） */
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function backupData(root) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const dest = path.join(path.dirname(root), `personal-cloud-drive-data-backup-${stamp}`);
  copyDir(dataDir(root), dest);
  return dest;
}

function removeData(root) {
  fs.rmSync(dataDir(root), { recursive: true, force: true });
}

// ---------- 步骤 4：程序文件夹 ----------

/**
 * 尽力删除目录：逐项删除并收集被占用的残留。
 * Windows 上运行中的 .bat / 进程当前目录会让个别 rmdir 失败，不能一抛了之。
 */
function bestEffortRemove(dir) {
  const failed = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      failed.push(d);
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else {
        try { fs.unlinkSync(p); } catch { failed.push(p); }
      }
    }
    try { fs.rmdirSync(d); } catch { failed.push(d); }
  };
  walk(dir);
  return failed;
}

/**
 * 删除程序文件夹。
 * 1) 先立即逐项删除（node 不常驻占用脚本文件，通常可全删）；
 * 2) 仍有残留（如正运行的 .bat、进程当前目录）时，延迟自删兜底并如实告知。
 */
function removeApp(root) {
  const remaining = bestEffortRemove(root);
  if (!fs.existsSync(root)) return { removed: true, remaining: [] };
  // 兜底：独立 cmd 等本进程退出后清理（普通 Windows 环境有效）
  const winRoot = root.split('/').join('\\');
  try {
    const child = spawn('cmd', ['/c', `ping 127.0.0.1 -n 4 >nul & rmdir /s /q "${winRoot}"`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: os.tmpdir(),
    });
    child.unref();
  } catch { /* 受限环境起不了兜底进程，改为手动提示 */ }
  return { removed: false, remaining };
}

function reportRemoveApp(root) {
  const r = removeApp(root);
  if (r.removed) {
    console.log(`      已删除程序文件夹 ${root}`);
  } else {
    console.log(`      已删除大部分内容，${r.remaining.length} 个被占用项未能立即删除`);
    for (const p of r.remaining.slice(0, 5)) console.log(`        ${p}`);
    console.log('      将在本窗口关闭后数秒内自动清理；若仍存在请手动删除:');
    console.log(`        ${root}`);
  }
}

// ---------- 主流程 ----------

async function main() {
  console.log('');
  console.log('========================================');
  console.log('        个人云盘 · 卸载程序');
  console.log('========================================');
  if (flags.dryRun) console.log('（dry-run 模式：只显示计划，不实际执行）');
  console.log('');

  // 解析安装位置
  let root = resolveRoot();
  if (!root) {
    root = (await ask('未自动找到安装位置。请把云盘文件夹拖到本窗口，然后按回车: '))
      .trim().replace(/["']/g, '');
    root = root ? path.resolve(root) : null;
    if (!root || !fs.existsSync(path.join(root, 'package.json'))) {
      console.error('未找到有效的云盘安装目录，卸载中止。');
      process.exit(1);
    }
  }
  const desktop = resolveDesktop(root);
  const startup = resolveStartup(root);
  console.log(`安装位置 : ${root}`);
  console.log(`桌面目录 : ${desktop}`);
  console.log(`自启目录 : ${startup}`);
  console.log('');

  // [1/4] 停止服务
  console.log('[1/4] 停止服务');
  if (flags.dryRun) {
    console.log('      将停止正在运行的云盘服务（若有）');
  } else {
    console.log(`      ${await stopService(root)}`);
  }

  // [2/4] 清理入口
  console.log('[2/4] 清理桌面与开机自启入口');
  const shortcuts = shortcutList(root, desktop, startup);
  const existing = shortcuts.filter((p) => fs.existsSync(p));
  if (flags.dryRun) {
    if (existing.length) {
      console.log('      将删除以下入口:');
      for (const p of existing) console.log(`        ${p}`);
    } else {
      console.log('      未发现需要清理的入口');
    }
  } else {
    const r = removeShortcuts(root, desktop, startup);
    console.log(`      已删除 ${r.removed.length} 个入口`);
    for (const p of r.removed) console.log(`        ${p}`);
    for (const p of r.kept) console.log(`        保留（正在运行）: ${p}`);
    if (r.failed.length) {
      console.log('      以下文件被锁定，请在资源管理器中手动删除:');
      for (const p of r.failed) console.log(`        ${p}`);
    }
  }

  // [3/4] 数据
  console.log('[3/4] 云盘数据（账号、上传的文件、头像）');
  const hasData = fs.existsSync(dataDir(root));
  if (!hasData) {
    console.log('      数据目录不存在，跳过');
  } else if (flags.keepData) {
    console.log('      按参数保留数据（--keep-data）');
  } else if (flags.removeData) {
    if (flags.dryRun) {
      console.log(`      将备份到 ${path.join(path.dirname(root), 'personal-cloud-drive-data-backup-<时间戳>')} 并删除 data/`);
    } else {
      if (!flags.noBackup) {
        const dest = backupData(root);
        console.log(`      已备份到 ${dest}`);
      } else {
        console.log('      按参数跳过备份（--no-backup）');
      }
      removeData(root);
      console.log('      已删除数据目录 data/');
    }
  } else if (flags.dryRun) {
    console.log('      将询问是否删除数据（默认保留；删除需键入「删除数据」确认）');
  } else {
    console.log('      ⚠️  删除后账号与上传的文件将不可恢复！（默认保留）');
    const del = await askYesNo('      是否删除云盘数据？', false);
    if (!del) {
      console.log('      已保留数据');
    } else {
      let doBackup = true;
      if (!flags.noBackup) {
        doBackup = await askYesNo('      删除前先备份到安装目录的同级目录？', true);
      }
      const confirmed = await askConfirm('此操作非常危险，可能导致不可逆的数据丢失！', '删除数据');
      if (!confirmed) {
        console.log('      确认短语不匹配，已保留数据');
      } else {
        if (doBackup) {
          const dest = backupData(root);
          console.log(`      已备份到 ${dest}`);
        }
        removeData(root);
        console.log('      已删除数据目录 data/');
      }
    }
  }

  // [4/4] 程序文件夹
  console.log('[4/4] 程序文件夹（代码与 node_modules）');
  if (flags.keepApp) {
    console.log('      按参数保留程序文件夹（--keep-app）');
  } else if (flags.removeApp) {
    if (flags.dryRun) {
      console.log(`      将删除整个安装目录 ${root}`);
    } else {
      if (fs.existsSync(dataDir(root)) && !flags.noBackup) {
        const dest = backupData(root);
        console.log(`      数据仍在，已先备份到 ${dest}`);
      }
      reportRemoveApp(root);
    }
  } else if (flags.dryRun) {
    console.log('      将询问是否删除程序文件夹（默认保留；删除需键入「删除程序」确认）');
  } else {
    console.log('      （保留程序文件夹后，随时可用 npm start 重新使用）');
    const del = await askYesNo('      是否删除整个程序文件夹？', false);
    if (!del) {
      console.log('      已保留程序文件夹');
    } else {
      const confirmed = await askConfirm('此操作将删除整个安装目录（含代码、依赖与本卸载程序）！', '删除程序');
      if (!confirmed) {
        console.log('      确认短语不匹配，已保留程序文件夹');
      } else {
        if (fs.existsSync(dataDir(root))) {
          const dest = backupData(root);
          console.log(`      数据仍在，已先备份到 ${dest}`);
        }
        reportRemoveApp(root);
      }
    }
  }

  // 摘要
  console.log('');
  console.log('========================================');
  console.log('              卸载完成');
  console.log('========================================');
  if (flags.dryRun) console.log('（以上为 dry-run 计划，未实际执行）');
  rl.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(`卸载过程出错: ${err?.message || err}`);
  rl.close();
  process.exit(1);
});

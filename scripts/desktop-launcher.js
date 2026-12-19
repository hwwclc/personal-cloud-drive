#!/usr/bin/env node
/**
 * 桌面一键启动器。
 *
 * 由桌面快捷方式调用（经由 VBS 隐藏控制台窗口）。行为：
 *   1. 检查服务是否已在运行；若已运行，直接打开浏览器，不重复启动。
 *   2. 若未运行，以「已获防火墙放行」的 node 运行时后台拉起服务，
 *      窗口隐藏，日志写入 data/server.log。
 *   3. 轮询等待服务就绪后，用默认浏览器打开本机访问地址。
 *
 * 同时支持停止与状态查询，便于做成多个桌面快捷方式。
 *
 * 用法：node desktop-launcher.js [start|stop|status|url]
 */
import { spawn, execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import {
  DEFAULT_PORT,
  DATA_DIR,
  LOG_FILE,
  PID_FILE,
  ROOT,
  SERVER,
  appendLog,
  pickNode,
} from './runtime.js';

const action = (process.argv[2] || 'start').toLowerCase();

function port() {
  return Number(process.env.PORT) || DEFAULT_PORT;
}

/** 探测本地服务是否已在响应 */
function probe(timeout = 1200) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: port(), path: '/api/auth/me', timeout },
      (res) => {
        res.resume();
        // 401 说明服务活着（未登录），其它状态码同样代表有 HTTP 服务
        resolve(res.statusCode > 0);
      },
    );
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

/** 打开默认浏览器 */
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

/** 读取 PID 文件里的进程号 */
function readPid() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function writePid(pid) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PID_FILE, String(pid), 'utf8');
  } catch {
    /* 忽略 */
  }
}

function clearPid() {
  try { fs.unlinkSync(PID_FILE); } catch { /* 忽略 */ }
}

/** 结束服务进程 */
async function stop() {
  const pid = readPid();
  const target = pid || (await findByPort());
  if (!target) {
    appendLog('停止请求：没有正在运行的服务');
    return false;
  }

  const killed = killTree(target);
  clearPid();
  appendLog(`停止请求：${killed ? '已结束' : '结束失败'} PID ${target}`);
  return killed;
}

/**
 * 结束进程并确认其确实退出。
 *
 * 必须同步等待：异步的 taskkill 回调还没执行就返回，会造成
 * 「报告已停止但服务仍在跑」的假成功。
 */
function killTree(pid) {
  // Windows 上用 taskkill /T 结束整棵进程树（服务可能是 spawn 出的子进程）
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 10000,
    });
  } catch {
    // taskkill 不可用或失败，回退到 process.kill
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* 进程可能已自行退出 */
    }
  }

  // 轮询确认进程确实消失
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
    // 同步等待，避免忙等
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return !isAlive(pid);
}

/** 进程是否仍存活 */
function isAlive(pid) {
  try {
    process.kill(pid, 0); // 信号 0 只做存在性检查
    return true;
  } catch (err) {
    // EPERM 说明进程存在但无权限访问
    return err?.code === 'EPERM';
  }
}

/** 通过 netstat 找出占用指定端口的 PID */
function findByPort() {
  return new Promise((resolve) => {
    execFile('netstat', ['-ano', '-p', 'TCP'], { maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) { resolve(null); return; }
      const needle = `:${port()}`;
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.includes('LISTENING')) continue;
        const cols = line.trim().split(/\s+/);
        if (cols.length < 5) continue;
        const local = cols[1];
        if (!local.endsWith(needle)) continue;
        const pid = Number(cols[4]);
        if (Number.isInteger(pid) && pid > 0) { resolve(pid); return; }
      }
      resolve(null);
    });
  });
}

/** 启动服务（后台、隐藏窗口） */
function startServer() {
  const { exe, reason, allowed } = pickNode();

  if (!allowed) {
    appendLog('警告：未找到已获防火墙放行的运行时，内网访问可能不通');
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const out = fs.openSync(LOG_FILE, 'a');
  const child = spawn(exe, [SERVER], {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port()),
      // Windows 上 stdout 重定向到文件时默认按 ANSI 代码页（GBK）编码，
      // 会让中文日志变成乱码。强制 UTF-8 保证日志可读。
      PYTHONIOENCODING: 'utf-8',
      LANG: 'C.UTF-8',
      NODE_DISABLE_COLORS: '1',
    },
  });
  child.unref();
  writePid(child.pid);

  appendLog(`服务已启动 pid=${child.pid} runtime=${exe} reason=${reason}`);
  return child.pid;
}

/** 等待服务就绪 */
async function waitReady(maxMs = 20000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (await probe(900)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** 本机访问地址 */
function localUrl() {
  return `http://localhost:${port()}`;
}

async function main() {
  if (action === 'status') {
    const up = await probe();
    console.log(up ? `运行中  ${localUrl()}` : '未运行');
    process.exit(up ? 0 : 1);
  }

  if (action === 'url') {
    console.log(localUrl());
    process.exit(0);
  }

  if (action === 'stop') {
    const ok = await stop();
    console.log(ok ? '服务已停止' : '服务本就未在运行');
    process.exit(0);
  }

  // start
  const already = await probe();
  if (already) {
    appendLog('服务已在运行，直接打开浏览器');
    openBrowser(localUrl());
    process.exit(0);
  }

  const pid = startServer();
  const ready = await waitReady();

  if (ready) {
    appendLog(`服务就绪 pid=${pid}`);
    openBrowser(localUrl());
  } else {
    appendLog(`服务启动超时 pid=${pid}，详见 ${LOG_FILE}`);
    // 启动失败时保留错误信息，用户可查日志
  }
  process.exit(ready ? 0 : 1);
}

main().catch((err) => {
  appendLog(`启动器异常: ${err?.message || err}`);
  process.exit(1);
});

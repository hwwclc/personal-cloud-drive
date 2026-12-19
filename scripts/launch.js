#!/usr/bin/env node
/**
 * 命令行启动器：挑选一个已获 Windows 防火墙入站放行的 node 运行时，
 * 再用它拉起 server.js。
 *
 * 详见 scripts/runtime.js 中 pickNode() 的说明。
 */
import { spawn } from 'node:child_process';

import { SERVER, pickNode } from './runtime.js';

const { exe, reason, allowed } = pickNode();

console.log(`[启动器] node 运行时: ${exe}`);
console.log(`[启动器] 选择原因: ${reason}`);
if (!allowed) {
  console.log('[启动器] 提示: 未找到已放行的运行时，请以管理员身份运行 scripts/refresh-firewall-nodes.cmd');
}
console.log('');

const child = spawn(exe, [SERVER, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { child.kill(sig); } catch { /* 忽略 */ }
  });
}

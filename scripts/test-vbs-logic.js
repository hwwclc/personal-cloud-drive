/**
 * 模拟 desktop-launcher.vbs 的 node 查找逻辑，验证其结果正确。
 *
 * VBS 里「优先读 firewall-nodes.json → 再用环境变量覆盖 → 最后扫 PATH」
 * 这段逻辑在此用 JS 复刻，验证它选出的运行时确实存在且可用。
 * 这样即使本环境无法直接执行 wscript.exe，也能确认 VBS 的选择结果。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT, configuredAllowedPaths, pickNode } from './runtime.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CFG = path.join(HERE, 'firewall-nodes.txt');

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`); }
}

// --- 复刻 VBS 的查找顺序 ---
function vbsLikePick() {
  // 1) 读 firewall-nodes.txt（UTF-16LE），取第一个存在的路径
  let nodeExe = '';
  try {
    const raw = fs.readFileSync(CFG);
    const text = raw.toString('utf16le');
    for (const line of text.split(/\r?\n/)) {
      const p = line.trim();
      if (p && fs.existsSync(p)) { nodeExe = p; break; }
    }
  } catch { /* 忽略 */ }

  // 2) 环境变量覆盖
  if (!nodeExe) {
    const ov = process.env.NODE_FIREWALL_ALLOWED;
    if (ov && fs.existsSync(ov)) nodeExe = ov;
  }

  // 3) 扫 PATH
  if (!nodeExe) {
    for (const dir of (process.env.PATH || '').split(';')) {
      const cand = path.join(dir.trim(), 'node.exe');
      if (dir.trim() && fs.existsSync(cand)) { nodeExe = cand; break; }
    }
  }
  return nodeExe;
}

console.log('\n【VBS 运行时选择逻辑模拟】');

check('清单文件存在', fs.existsSync(CFG), CFG);

const picked = vbsLikePick();
check('能找到可用的 node 运行时', !!picked && fs.existsSync(picked), picked);

// 与 runtime.js 的选择结果对比
const runtimePick = pickNode();
check('与 runtime.js 选择一致', picked === runtimePick.exe, `VBS=${picked} | runtime=${runtimePick.exe}`);

// 该运行时必须是防火墙放行的（否则内网访问不通）
check('所选运行时已获防火墙放行', runtimePick.allowed, runtimePick.reason);

// VBS 最终会拼出的命令行
const launcher = path.join(HERE, 'desktop-launcher.js');
const cmd = `"${picked}" "${launcher}" `;
check('命令行格式正确', cmd.startsWith('"') && cmd.includes('desktop-launcher.js'), cmd.trim());
check('目标脚本存在', fs.existsSync(launcher));

// 验证该运行时确实能执行我们的脚本
const { spawnSync } = await import('node:child_process');
const r = spawnSync(picked, [path.join(HERE, 'desktop-launcher.js'), 'url'], {
  encoding: 'utf8', timeout: 30000,
});
check('该运行时可执行启动器', r.status === 0, (r.stdout || '').trim() || (r.stderr || '').trim().slice(0, 120));

// 清单必须以 UTF-16LE 存储，否则 VBS 的 Unicode 读取会得到乱码
const rawBuf = fs.readFileSync(CFG);
check('清单为 UTF-16LE 编码', rawBuf[0] === 0x43 && rawBuf[1] === 0x00, `首字节 ${rawBuf.subarray(0, 4).toString('hex')}`);

console.log('');
console.log(`  通过 ${passed} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);

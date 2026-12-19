#!/usr/bin/env node
/**
 * 把「已获防火墙入站放行的 node 路径」导出为纯文本清单。
 *
 * VBS 无法可靠解析 JSON，改用「一行一个路径」的格式，
 * 让 desktop-launcher.vbs 只需逐行读取即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT, configuredAllowedPaths } from './runtime.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'firewall-nodes.txt');

const list = configuredAllowedPaths();

if (!list.length) {
  console.error('未找到已放行的 node 路径。');
  console.error('请以管理员身份运行 scripts/refresh-firewall-nodes.cmd');
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });

// 写成 UTF-16LE：VBS 用 OpenTextFile(..., format=TristateTrue) 读取，
// 可正确处理含中文的用户名路径（UTF-8 字节会被 ANSI 解码成乱码）。
fs.writeFileSync(OUT, list.join('\r\n') + '\r\n', 'utf16le');
console.log(`已写出 ${list.length} 条路径到 ${OUT}（UTF-16LE）`);
for (const p of list) console.log(`  ${p}`);

/**
 * 快捷方式二进制格式自检。
 * 验证 createShortcut 产出的 .lnk 头部字段是否符合 MS-SHLLINK 规范。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createShortcut } from './shortcut.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(HERE, '__test.lnk');

const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

createShortcut(out, {
  target: 'C:\\Windows\\System32\\notepad.exe',
  args: '"C:\\Windows\\win.ini"',
  workDir: 'C:\\Windows',
  icon: 'C:\\Windows\\System32\\shell32.dll',
  iconIndex: 3,
  description: 'test shortcut',
  showCmd: 7,
});

const buf = fs.readFileSync(out);
const headerSize = buf.readUInt32LE(0);
const flags = buf.readUInt32LE(0x14);
const showCmd = buf.readUInt32LE(0x3c);
const iconIndex = buf.readUInt32LE(0x38);
const fileSize = buf.length;

check('文件已生成', fileSize > 0, `${fileSize} bytes`);
check('HeaderSize = 0x4C', headerSize === 0x4c, `0x${headerSize.toString(16)}`);

// LinkCLSID 必须是 {00021401-0000-0000-C000-000000000046}
// 二进制按 GUID 小端混合序存储：Data1 小端 -> 01 14 02 00，Data4 按字节序
const clsid = buf.subarray(4, 20).toString('hex');
check('LinkCLSID 正确', clsid === '0114020000000000c000000000000046', clsid);

check('HasLinkTarget 标志位', (flags & 0x02) !== 0, `flags=0x${flags.toString(16)}`);
check('HasName 标志位', (flags & 0x04) !== 0);
check('HasArguments 标志位', (flags & 0x80) !== 0);
check('HasWorkingDir 标志位', (flags & 0x10) !== 0);
check('ShowCommand = 7 (最小化)', showCmd === 7, String(showCmd));
check('IconIndex = 3', iconIndex === 3, String(iconIndex));

// 目标路径应出现在文件内容中（UTF-16LE）
const needle = Buffer.from('notepad.exe', 'utf16le');
check('目标路径已写入', buf.includes(needle));

fs.unlinkSync(out);

const failed = checks.filter((c) => !c.ok);
console.log('');
console.log(`通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项`);
process.exit(failed.length ? 1 : 0);

/**
 * 校验 desktop-launcher.vbs 的关键逻辑。
 *
 * 无法在本工具环境直接执行 wscript.exe（被安全策略拦截），
 * 因此改为静态校验：确认脚本包含必需的调用、路径拼接正确、
 * 且目标文件真实存在。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT } from './runtime.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VBS = path.join(HERE, 'desktop-launcher.vbs');
const JS = path.join(HERE, 'desktop-launcher.js');
const LIST = path.join(HERE, 'firewall-nodes.txt');
const WSCRIPT = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');

const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

check('VBS 文件存在', fs.existsSync(VBS));
check('desktop-launcher.js 存在', fs.existsSync(JS));
check('wscript.exe 存在', fs.existsSync(WSCRIPT), WSCRIPT);
check('运行时清单存在', fs.existsSync(LIST));

const vbs = fs.readFileSync(VBS, 'utf8');

check('使用 CreateObject("WScript.Shell")', /CreateObject\s*\(\s*"WScript\.Shell"\s*\)/i.test(vbs));
check('以隐藏窗口方式运行 (Run cmd, 0, ...)', /\.Run\s+cmd\s*,\s*0\s*,/i.test(vbs));
check('不等待子进程结束 (第三参数 False)', /\.Run\s+cmd\s*,\s*0\s*,\s*False/i.test(vbs));
check('由脚本自身位置推导项目路径', /fso\.GetParentFolderName\(fso\.GetParentFolderName\(WScript\.ScriptFullName\)\)/.test(vbs));
check('脚本内不写死本机路径', !/[A-Z]:\\\\(AI|Users|Desktop)/.test(vbs));
check('启动脚本存在性校验', /If\s+Not\s+fso\.FileExists\(launcher\)\s+Then/.test(vbs));
check('引用 desktop-launcher.js', /desktop-launcher\.js/.test(vbs));
check('读取防火墙放行清单', /firewall-nodes\.txt/.test(vbs));
check('以 Unicode 模式读取清单', /OpenTextFile\s*\([^)]*,\s*-1\s*\)/i.test(vbs));
check('有 node 缺失时的友好提示', /MsgBox/.test(vbs));
check('无参数时默认执行 start（双击启动必须）', /WScript\.Arguments\.Count\s*>\s*0[\s\S]*?action\s*=\s*"start"/i.test(vbs));
check('使用 action 变量拼接启动命令', /launcher[\s\S]{0,80}&\s*action\b/.test(vbs));
check('无 PowerShell 调用（避免 LOLBin 策略）', !/powershell/i.test(vbs));

// 路径拼接自检
check('项目路径为纯 ASCII（避免编码风险）', ROOT.split(path.sep).every((s) => /^[\x00-\x7F]*$/.test(s)), ROOT);

// 清单编码必须是 UTF-16LE，否则 VBS 读取中文路径会乱码
if (fs.existsSync(LIST)) {
  const buf = fs.readFileSync(LIST);
  check('清单为 UTF-16LE 编码', buf[0] !== 0 && buf[1] === 0x00, `首字节 ${buf.subarray(0, 4).toString('hex')}`);
  const lines = buf.toString('utf16le').split(/\r?\n/).filter((l) => l.trim());
  check('清单每行路径均存在', lines.length > 0 && lines.every((l) => fs.existsSync(l.trim())), `${lines.length} 行`);
}

const failed = checks.filter((c) => !c.ok);
console.log('');
console.log(`通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项`);
process.exit(failed.length ? 1 : 0);

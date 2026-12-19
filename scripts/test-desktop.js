#!/usr/bin/env node
/**
 * 桌面一键启动功能的统一验证。
 *
 * 覆盖：
 *   1. 快捷方式二进制格式（createShortcut 产物结构自洽）
 *   2. 已生成的桌面快捷方式解析（目标、参数、图标、字符串区）
 *   3. VBS 包装器静态校验
 *   4. 启停循环与幂等性（真实起进程、探端口、验证退出）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseLnk } from './parse-lnk.js';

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

function run(script, args = []) {
  const r = spawnSync(process.execPath, [path.join(HERE, script), ...args], {
    encoding: 'utf8',
    timeout: 120000,
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

/** 探测服务是否在响应 */
function probe(port = 3000) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/', timeout: 1500 },
      (res) => { res.resume(); resolve(true); },
    );
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('\n【1】快捷方式二进制格式自检');
  {
    const r = run('test-shortcut.js');
    check('格式自检通过', r.code === 0, r.code === 0 ? '' : r.out.slice(-200));
  }

  console.log('\n【2】桌面 bat 启动脚本校验');
  {
    const pathsJson = path.join(HERE, 'paths.json');
    let desktop = path.join(process.env.USERPROFILE || '', 'Desktop');
    try {
      const cfg = JSON.parse(fs.readFileSync(pathsJson, 'utf8').replace(/^\uFEFF/, ''));
      if (cfg.desktop && fs.existsSync(cfg.desktop)) desktop = cfg.desktop;
    } catch { /* 回退 */ }

    const scripts = [
      { name: '云盘①一键启动.bat', action: 'start' },
      { name: '云盘②一键停止.bat', action: 'stop' },
    ];
    for (const s of scripts) {
      const f = path.join(desktop, s.name);
      if (!fs.existsSync(f)) {
        check(`${s.name} 存在`, false, f);
        continue;
      }
      check(`${s.name} 存在`, true);
      const buf = fs.readFileSync(f);
      const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
      check(`${s.name} 无 BOM`, !hasBom);
      const text = buf.toString('ascii');
      const nonAscii = [...buf].some((b) => b > 0x7f);
      check(`${s.name} 内容纯 ASCII`, !nonAscii);
      check(`${s.name} CRLF 换行`, text.includes('\r\n'));
      check(`${s.name} 关闭回显`, /^@echo off/m.test(text));
      check(`${s.name} 内联项目路径`, /set "ROOT=[A-Z]:\\/.test(text) && text.includes('desktop-launcher.js'));
      check(`${s.name} 优先放行 node`, /firewall-allowed/.test(text) && /sandbox_runtime\\bases/.test(text));
      check(`${s.name} 有 PATH 回退`, /where node/.test(text));
      check(`${s.name} 命令含 ${s.action} 参数`, new RegExp(`"%LAUNCHER%" ${s.action}\\b`).test(text));
      check(`${s.name} 最小化窗口运行`, /start "" \/min/.test(text));
    }
  }

  console.log('\n【3】VBS 包装器静态校验');
  {
    const r = run('test-vbs.js');
    check('VBS 静态校验通过', r.code === 0, r.code === 0 ? '' : r.out.slice(-200));
  }

  console.log('\n【4】VBS 运行时选择逻辑模拟');
  {
    const r = run('test-vbs-logic.js');
    check('VBS 逻辑模拟通过', r.code === 0, r.code === 0 ? '' : r.out.slice(-200));
  }

  console.log('\n【5】启停循环与幂等性');
  {
    // 清理，确保从停止状态开始
    run('desktop-launcher.js', ['stop']);
    await sleep(1500);

    check('初始为停止状态', !(await probe()));

    const s1 = run('desktop-launcher.js', ['start']);
    await sleep(2500);
    check('启动后服务可用', await probe(), `exit=${s1.code}`);
    check('PID 文件已生成', fs.existsSync(path.join(ROOT, 'data', 'server.pid')));

    // 幂等：重复启动不应产生第二个实例
    const s2 = run('desktop-launcher.js', ['start']);
    await sleep(2000);
    check('重复启动后仍可用', await probe(), `exit=${s2.code}`);
    check('重复启动未报错', s2.code === 0);

    const st = run('desktop-launcher.js', ['status']);
    check('状态查询显示运行中', /运行中/.test(st.out), st.out.trim());

    // 停止
    const s3 = run('desktop-launcher.js', ['stop']);
    await sleep(2000);
    check('停止后服务不可用', !(await probe()), `exit=${s3.code}`);
    check('停止后 PID 文件已清理', !fs.existsSync(path.join(ROOT, 'data', 'server.pid')));

    // 重启
    const s4 = run('desktop-launcher.js', ['start']);
    await sleep(2500);
    check('可重新启动', await probe(), `exit=${s4.code}`);
  }

  console.log('\n==============================================');
  console.log(`  通过 ${passed} 项，失败 ${failed} 项`);
  console.log('==============================================');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('验证脚本异常:', err);
  process.exit(1);
});

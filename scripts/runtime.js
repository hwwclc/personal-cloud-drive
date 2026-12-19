/**
 * 共享运行时工具：挑选可用的 node 运行时、解析路径常量。
 *
 * 单独抽出是因为 scripts/launch.js（命令行启动）和
 * scripts/desktop-launcher.js（桌面一键启动）都需要同一套逻辑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, '..');
export const SERVER = path.join(ROOT, 'server.js');
export const CFG_FILE = path.join(HERE, 'firewall-nodes.json');
export const DATA_DIR = path.join(ROOT, 'data');
export const LOG_FILE = path.join(DATA_DIR, 'server.log');
export const PID_FILE = path.join(DATA_DIR, 'server.pid');

export const DEFAULT_PORT = 3000;

export function isUsable(p) {
  if (!p || !fs.existsSync(p)) return false;
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 读取配置文件中记录的已获防火墙入站放行的 node 路径 */
export function configuredAllowedPaths() {
  try {
    const raw = fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '');
    const json = JSON.parse(raw);
    const list = Array.isArray(json) ? json : json.allowedNodePaths;
    return Array.isArray(list) ? list.filter(isUsable) : [];
  } catch {
    return [];
  }
}

/**
 * 选择用于承载服务的 node 运行时。
 *
 * Windows 防火墙按可执行文件完整路径匹配程序规则，只有已被放行的
 * node 才能让局域网设备连上，因此优先复用这类运行时。
 *
 * 顺序：NODE_FIREWALL_ALLOWED 覆盖 > 已放行清单 > PATH 中的 node
 */
export function pickNode() {
  const override = process.env.NODE_FIREWALL_ALLOWED;
  if (override && isUsable(override)) {
    return { exe: override, reason: 'NODE_FIREWALL_ALLOWED 指定', allowed: true };
  }

  const allowed = configuredAllowedPaths();
  if (allowed.length) {
    return { exe: allowed[0], reason: '已获防火墙入站放行的运行时', allowed: true };
  }

  return {
    exe: process.execPath,
    reason: 'PATH 中的 node（未获防火墙放行，内网访问可能不通）',
    allowed: false,
  };
}

/** 追加日志（供桌面启动器无窗口运行时记录状态） */
export function appendLog(line) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.appendFileSync(LOG_FILE, `[${ts}] ${line}\n`, 'utf8');
  } catch {
    /* 日志失败不应影响主流程 */
  }
}

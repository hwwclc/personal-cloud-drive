import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(process.cwd());
export const DATA_DIR = path.join(ROOT, 'data');
export const BLOB_DIR = path.join(DATA_DIR, 'blobs');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
export const DB_FILE = path.join(DATA_DIR, 'db.json');
export const PUBLIC_DIR = path.join(ROOT, 'public');

// 头像：允许的图片类型与大小上限（2MB）
export const AVATAR_MAX_SIZE = 2 * 1024 * 1024;
export const AVATAR_MIME_MAP = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

export const DEFAULT_QUOTA = 5 * 1024 * 1024 * 1024; // 5GB
export const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30 天
export const MAX_UPLOAD_SIZE = 500 * 1024 * 1024; // 单文件 500MB

/**
 * 注册开关的显式配置。
 * 返回 true / false 表示环境变量 ALLOW_REGISTER 明确指定了开关；
 * 返回 null 表示未指定，由调用方按「仅允许创建第一个账号」的规则自动决定。
 * 例：ALLOW_REGISTER=1 允许任何人注册；ALLOW_REGISTER=0 完全关闭注册。
 */
export function registerFlagOverride() {
  const raw = process.env.ALLOW_REGISTER;
  if (raw === undefined || String(raw).trim() === '') return null;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

export function newId() {
  return crypto.randomUUID();
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * 列出本机所有可供局域网访问的 IPv4 地址。
 * 排除回环与虚拟网卡（VMware/VirtualBox/Hyper-V 的 192.168.x.x/172.x 网段常见为虚拟网卡）。
 */
export function listLanAddresses() {
  const out = [];
  const interfaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' && addr.family !== 4) continue;
      if (addr.internal) continue;
      // 虚拟网卡过滤
      if (/vmware|virtualbox|hyper-v|vethernet|loopback|tap-windows|tailscale|zerotier|wsl/i.test(name)) continue;
      out.push({ name, address: addr.address });
    }
  }
  return out;
}

/** 归一化并校验用户输入的名称，禁止路径分隔符与控制字符 */
export function sanitizeName(raw, fallback = '未命名') {
  const name = String(raw ?? '')
    .replace(/[\\/]/g, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/^\.+$/, '_')
    .trim();
  if (!name) return fallback;
  return name.slice(0, 180);
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, hash) {
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

const MIME_MAP = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  avif: 'image/avif', heic: 'image/heic',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg',
  m4a: 'audio/mp4', aac: 'audio/aac',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', csv: 'text/csv',
  json: 'application/json', xml: 'application/xml', html: 'text/html',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', ts: 'text/typescript',
  py: 'text/x-python', java: 'text/x-java', c: 'text/x-c', cpp: 'text/x-c++',
  cs: 'text/x-csharp', go: 'text/x-go', rs: 'text/x-rust', php: 'text/x-php',
  rb: 'text/x-ruby', sh: 'application/x-sh', yml: 'text/yaml', yaml: 'text/yaml',
  sql: 'application/sql', zip: 'application/zip', rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed', tar: 'application/x-tar', gz: 'application/gzip',
  exe: 'application/vnd.microsoft.portable-executable', iso: 'application/x-iso9660-image',
};

export function guessMime(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  return MIME_MAP[ext] || 'application/octet-stream';
}

/**
 * 通过文件头魔数识别常见图片真实类型，防止把脚本伪装成图片上传。
 * 返回 AVATAR_MIME_MAP 中的 key（如 image/png），无法识别返回 null。
 */
export function detectImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  const b = buf;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  // JPEG: FF D8 FF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  // GIF: GIF87a / GIF89a
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38
      && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  // WebP: RIFF....WEBP
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  // BMP: BM
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return null;
}

export function isTextual(mime) {
  return mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml';
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

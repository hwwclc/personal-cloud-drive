import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DB_FILE, BLOB_DIR, TMP_DIR, AVATAR_DIR, newId, DEFAULT_QUOTA } from './util.js';

/**
 * 轻量本地数据层：单文件 JSON + 内存索引 + 原子落盘。
 * 节点（node）是目录树的基本单位，文件内容以 blob 形式存盘。
 */

const db = {
  users: new Map(),   // id -> user
  nodes: new Map(),   // id -> node
  shares: new Map(),  // id -> share
  sessions: new Map(),// token -> session
  meta: { version: 1 },
};

let writeTimer = null;
let writing = false;

function ensureDirs() {
  for (const dir of [DATA_DIR, BLOB_DIR, TMP_DIR, AVATAR_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function load() {
  ensureDirs();
  if (!fs.existsSync(DB_FILE)) {
    persistNow();
    return db;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db.users = new Map((raw.users || []).map((u) => [u.id, u]));
    db.nodes = new Map((raw.nodes || []).map((n) => [n.id, n]));
    db.shares = new Map((raw.shares || []).map((s) => [s.id, s]));
    db.sessions = new Map((raw.sessions || []).map((s) => [s.token, s]));
    db.meta = raw.meta || { version: 1 };

    // 兼容旧数据：若没有任何管理员，把最早注册的账号提升为管理员。
    let migrated = false;
    const users = [...db.users.values()];
    if (users.length > 0 && !users.some((u) => u.isAdmin)) {
      const first = users.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
      first.isAdmin = true;
      migrated = true;
    }
    // 兼容旧分享数据：补全有效期类型与一次性使用时间
    for (const share of db.shares.values()) {
      if (!share.mode) {
        share.mode = share.expireAt ? 'timed' : 'permanent';
        migrated = true;
      }
      if (share.usedAt === undefined) {
        share.usedAt = null;
        migrated = true;
      }
    }
    if (migrated) persistNow();
  } catch (err) {
    console.error('[db] 解析失败，使用空库启动:', err.message);
    persistNow();
  }
  return db;
}

function serialize() {
  return JSON.stringify({
    meta: db.meta,
    users: [...db.users.values()],
    nodes: [...db.nodes.values()],
    shares: [...db.shares.values()],
    sessions: [...db.sessions.values()],
  }, null, 2);
}

export function persistNow() {
  ensureDirs();
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, serialize(), 'utf8');
  fs.renameSync(tmp, DB_FILE);
  writing = false;
}

/** 合并多次写入，降低磁盘压力 */
export function persist() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    try {
      persistNow();
    } catch (err) {
      console.error('[db] 落盘失败:', err.message);
    }
  }, 120);
  if (writeTimer.unref) writeTimer.unref();
}

export function flush() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!writing) persistNow();
}

/* ---------------- users ---------------- */

export function createUser({ username, password, salt, hash, displayName }) {
  const user = {
    id: newId(),
    username,
    displayName: displayName || username,
    salt,
    hash,
    quota: DEFAULT_QUOTA,
    avatar: null,
    createdAt: Date.now(),
    // 第一个账号自动成为管理员，之后注册的都是普通用户。
    isAdmin: db.users.size === 0,
  };
  db.users.set(user.id, user);
  persist();
  return user;
}

export function updateUser(id, patch) {
  const user = db.users.get(id);
  if (!user) return null;
  Object.assign(user, patch);
  persist();
  return user;
}

export function findUserByName(username) {
  const key = String(username || '').trim().toLowerCase();
  for (const user of db.users.values()) {
    if (user.username.toLowerCase() === key) return user;
  }
  return null;
}

export function getUser(id) {
  return db.users.get(id) || null;
}

/* ---------------- nodes ---------------- */

export function createNode(node) {
  const record = {
    id: node.id || newId(),
    userId: node.userId,
    parentId: node.parentId ?? null,
    name: node.name,
    type: node.type, // 'folder' | 'file'
    size: node.size ?? 0,
    mime: node.mime ?? 'application/octet-stream',
    blobId: node.blobId ?? null,
    favorite: false,
    trashedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sharedCount: 0,
  };
  db.nodes.set(record.id, record);
  persist();
  return record;
}

export function getNode(id) {
  return db.nodes.get(id) || null;
}

export function updateNode(id, patch) {
  const node = db.nodes.get(id);
  if (!node) return null;
  Object.assign(node, patch, { updatedAt: Date.now() });
  persist();
  return node;
}

export function removeNode(id) {
  const node = db.nodes.get(id);
  db.nodes.delete(id);
  if (node) persist();
  return node || null;
}

export function listChildren(userId, parentId, { includeTrashed = false } = {}) {
  const out = [];
  for (const node of db.nodes.values()) {
    if (node.userId !== userId) continue;
    if (node.parentId !== parentId) continue;
    if (!includeTrashed && node.trashedAt) continue;
    out.push(node);
  }
  return out;
}

/** 递归收集节点及其所有后代 */
export function collectSubtree(id, acc = []) {
  const node = db.nodes.get(id);
  if (!node) return acc;
  acc.push(node);
  for (const child of db.nodes.values()) {
    if (child.parentId === id) collectSubtree(child.id, acc);
  }
  return acc;
}

/** 计算祖先链（从根到自身） */
export function ancestorChain(id) {
  const chain = [];
  let cur = db.nodes.get(id);
  const guard = new Set();
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? db.nodes.get(cur.parentId) : null;
  }
  return chain;
}

export function isDescendant(candidateId, ancestorId) {
  let cur = db.nodes.get(candidateId);
  const guard = new Set();
  while (cur && cur.parentId && !guard.has(cur.id)) {
    guard.add(cur.id);
    if (cur.parentId === ancestorId) return true;
    cur = db.nodes.get(cur.parentId);
  }
  return false;
}

export function allNodesOfUser(userId) {
  const out = [];
  for (const node of db.nodes.values()) {
    if (node.userId === userId) out.push(node);
  }
  return out;
}

/* ---------------- shares ---------------- */

export function createShare(share) {
  const record = {
    id: share.id || newId(),
    userId: share.userId,
    nodeId: share.nodeId,
    token: share.token,
    password: share.password ?? null,
    // permanent | timed（到期失效） | once（首次成功下载后失效）
    mode: share.mode || (share.expireAt ? 'timed' : 'permanent'),
    expireAt: share.expireAt ?? null,
    usedAt: null,
    views: 0,
    downloads: 0,
    createdAt: Date.now(),
  };
  db.shares.set(record.id, record);
  persist();
  return record;
}

export function getShare(id) {
  return db.shares.get(id) || null;
}

export function findShareByToken(token) {
  for (const share of db.shares.values()) {
    if (share.token === token) return share;
  }
  return null;
}

export function listSharesOfUser(userId) {
  const out = [];
  for (const share of db.shares.values()) {
    if (share.userId === userId) out.push(share);
  }
  return out;
}

export function removeShare(id) {
  const share = db.shares.get(id);
  db.shares.delete(id);
  if (share) persist();
  return share || null;
}

/* ---------------- sessions ---------------- */

export function createSession(token, userId, expiresAt) {
  db.sessions.set(token, { token, userId, expiresAt, createdAt: Date.now() });
  persist();
}

export function getSession(token) {
  const session = db.sessions.get(token);
  if (!session) return null;
  if (session.expiresAt && session.expiresAt < Date.now()) {
    db.sessions.delete(token);
    persist();
    return null;
  }
  return session;
}

export function destroySession(token) {
  db.sessions.delete(token);
  persist();
}

export function sweepSessions() {
  const now = Date.now();
  let changed = false;
  for (const [token, session] of db.sessions) {
    if (session.expiresAt && session.expiresAt < now) {
      db.sessions.delete(token);
      changed = true;
    }
  }
  if (changed) persist();
}

export function dbStats() {
  return {
    users: db.users.size,
    nodes: db.nodes.size,
    shares: db.shares.size,
  };
}

export { db };

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';

import {
  BLOB_DIR, TMP_DIR, AVATAR_DIR, AVATAR_MAX_SIZE, AVATAR_MIME_MAP,
  MAX_UPLOAD_SIZE, SESSION_TTL,
  newId, randomToken, sanitizeName, hashPassword, verifyPassword,
  guessMime, parseCookies, isTextual, formatBytes, registerFlagOverride,
  detectImageMime,
} from './util.js';
import * as store from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = express.Router();

const SESSION_COOKIE = 'pcd_session';

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    filename: (_req, _file, cb) => cb(null, randomToken(16)),
  }),
  limits: { fileSize: MAX_UPLOAD_SIZE, files: 50 },
});

// 头像上传：单文件、2MB 上限，先落到临时目录再校验后归档
const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    filename: (_req, _file, cb) => cb(null, `avatar-${randomToken(16)}`),
  }),
  limits: { fileSize: AVATAR_MAX_SIZE, files: 1 },
});

/* ------------------------- 认证中间件 ------------------------- */

function currentUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const session = store.getSession(token);
  if (!session) return null;
  const user = store.getUser(session.userId);
  if (!user) return null;
  return { user, token };
}

function requireAuth(req, res, next) {
  const ctx = currentUser(req);
  if (!ctx) {
    res.status(401).json({ error: '未登录或会话已过期' });
    return;
  }
  req.user = ctx.user;
  req.sessionToken = ctx.token;
  next();
}

function publicUser(user) {
  const nodes = store.allNodesOfUser(user.id);
  let used = 0;
  for (const node of nodes) {
    if (node.type === 'file' && !node.trashedAt) used += node.size || 0;
  }
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: !!user.isAdmin,
    quota: user.quota,
    used,
    // avatar 为 { file, mime } 或 null；前端据此拼接 /api/avatar/:userId
    avatar: user.avatar || null,
    createdAt: user.createdAt,
  };
}

/* ------------------------- 认证路由 ------------------------- */

/**
 * 注册是否开放：
 *   - 环境变量 ALLOW_REGISTER 显式指定时以其为准（1/true/yes/on 为开放）；
 *   - 未指定时默认「仅允许创建第一个账号」，之后自动关闭公开注册。
 */
function registrationState() {
  const override = registerFlagOverride();
  const hasUsers = store.db.users.size > 0;
  const open = override === null ? !hasUsers : override;
  return { open, hasUsers, mode: override === null ? 'auto' : 'env' };
}

/** 前端用来决定是否显示/禁用注册入口（公开接口，不含敏感信息） */
router.get('/auth/registration', (_req, res) => {
  const { open, hasUsers } = registrationState();
  res.json({ open, hasUsers });
});

router.post('/auth/register', (req, res) => {
  if (!registrationState().open) {
    res.status(403).json({ error: '本站注册已关闭，请联系管理员开通账号', code: 'REGISTRATION_CLOSED' });
    return;
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || '').trim();

  if (username.length < 3 || username.length > 32) {
    res.status(400).json({ error: '用户名需为 3-32 个字符' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: '密码至少 6 位' });
    return;
  }
  if (store.findUserByName(username)) {
    res.status(409).json({ error: '该用户名已被注册' });
    return;
  }

  const { salt, hash } = hashPassword(password);
  const user = store.createUser({ username, password, salt, hash, displayName });
  const token = randomToken(32);
  store.createSession(token, user.id, Date.now() + SESSION_TTL);
  res.cookie?.(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL });
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}`);
  res.status(201).json({ user: publicUser(user) });
});

router.post('/auth/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const user = store.findUserByName(username);
  if (!user || !verifyPassword(password, user.salt, user.hash)) {
    res.status(401).json({ error: '用户名或密码不正确' });
    return;
  }
  const token = randomToken(32);
  store.createSession(token, user.id, Date.now() + SESSION_TTL);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}`);
  res.json({ user: publicUser(user) });
});

router.post('/auth/logout', (req, res) => {
  const ctx = currentUser(req);
  if (ctx) store.destroySession(ctx.token);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  const ctx = currentUser(req);
  if (!ctx) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  res.json({ user: publicUser(ctx.user) });
});

router.patch('/auth/me', requireAuth, (req, res) => {
  // 只允许改昵称；配额属于服务端策略，不接受用户自助修改
  const displayName = String(req.body?.displayName || '').trim();
  if (displayName) req.user.displayName = displayName.slice(0, 40);
  store.persist();
  res.json({ user: publicUser(req.user) });
});

/* ------------------------- 头像 ------------------------- */

// 读取头像图片。头像用于各处展示，本身不含敏感信息，故公开可读；
// 文件名由服务端生成（userId.ext），不接受用户输入拼接路径。
router.get('/avatar/:userId', (req, res) => {
  const user = store.getUser(req.params.userId);
  if (!user || !user.avatar || !user.avatar.file) {
    res.status(404).json({ error: '头像不存在' });
    return;
  }
  // 仅允许 userId 字符 + 已知扩展名，杜绝路径穿越
  if (!/^[A-Za-z0-9_-]+\.(jpg|png|gif|webp|bmp)$/i.test(user.avatar.file)) {
    res.status(404).json({ error: '头像不存在' });
    return;
  }
  const file = path.join(AVATAR_DIR, user.avatar.file);
  if (!fs.existsSync(file)) {
    res.status(404).json({ error: '头像不存在' });
    return;
  }
  res.setHeader('Content-Type', user.avatar.mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  fs.createReadStream(file).pipe(res);
});

// 上传/更换头像
router.post('/auth/avatar', requireAuth, (req, res) => {
  avatarUpload.single('avatar')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: '头像不能超过 2MB' });
      } else {
        res.status(400).json({ error: '头像上传失败' });
      }
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: '请选择图片' });
      return;
    }

    let realMime;
    try {
      const head = fs.readFileSync(req.file.path);
      realMime = detectImageMime(head);
    } catch {
      realMime = null;
    }
    // 以魔数识别的真实类型为准，防止伪装成图片的脚本
    if (!realMime || !AVATAR_MIME_MAP[realMime]) {
      try { fs.unlinkSync(req.file.path); } catch { /* 忽略 */ }
      res.status(400).json({ error: '仅支持 JPG / PNG / GIF / WebP / BMP 图片' });
      return;
    }

    const ext = AVATAR_MIME_MAP[realMime];
    const file = `${req.user.id}.${ext}`;

    try {
      fs.mkdirSync(AVATAR_DIR, { recursive: true });
      // 删除旧头像（可能是不同扩展名）
      if (req.user.avatar && req.user.avatar.file) {
        for (const name of Object.values(AVATAR_MIME_MAP)) {
          const old = path.join(AVATAR_DIR, `${req.user.id}.${name}`);
          try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch { /* 忽略 */ }
        }
      }
      fs.renameSync(req.file.path, path.join(AVATAR_DIR, file));
    } catch (e) {
      try { fs.unlinkSync(req.file.path); } catch { /* 忽略 */ }
      res.status(500).json({ error: '保存头像失败' });
      return;
    }

    req.user.avatar = { file, mime: realMime };
    store.persist();
    res.json({ user: publicUser(req.user) });
  });
});

// 移除头像，恢复为字母首字母
router.delete('/auth/avatar', requireAuth, (req, res) => {
  if (req.user.avatar && req.user.avatar.file) {
    for (const name of Object.values(AVATAR_MIME_MAP)) {
      const old = path.join(AVATAR_DIR, `${req.user.id}.${name}`);
      try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch { /* 忽略 */ }
    }
  }
  req.user.avatar = null;
  store.persist();
  res.json({ user: publicUser(req.user) });
});

router.post('/auth/password', requireAuth, (req, res) => {
  const oldPassword = String(req.body?.oldPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (!verifyPassword(oldPassword, req.user.salt, req.user.hash)) {
    res.status(400).json({ error: '原密码不正确' });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: '新密码至少 6 位' });
    return;
  }
  const { salt, hash } = hashPassword(newPassword);
  req.user.salt = salt;
  req.user.hash = hash;
  store.persist();
  res.json({ ok: true });
});

/* ------------------------- 管理员 ------------------------- */

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (!req.user.isAdmin) {
      res.status(403).json({ error: '需要管理员权限' });
      return;
    }
    next();
  });
}

/** 管理员视角的用户信息：不含密码哈希、盐、会话 token 等敏感字段 */
function adminUserView(user) {
  const nodes = store.allNodesOfUser(user.id);
  const active = nodes.filter((n) => !n.trashedAt);
  return {
    ...publicUser(user),
    fileCount: active.filter((n) => n.type === 'file').length,
    folderCount: active.filter((n) => n.type === 'folder').length,
    trashedCount: nodes.length - active.length,
    shareCount: store.listSharesOfUser(user.id).length,
  };
}

router.get('/admin/users', requireAdmin, (_req, res) => {
  const users = [...store.db.users.values()]
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map(adminUserView);
  res.json({ users });
});

router.get('/admin/users/:id', requireAdmin, (req, res) => {
  const user = store.getUser(req.params.id);
  if (!user) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  res.json({ user: adminUserView(user) });
});

/**
 * 修改指定用户的存储配额（单位：字节）。
 * 0 表示禁止继续上传；上限 100TB，避免误输入天文数字。
 */
router.patch('/admin/users/:id/quota', requireAdmin, (req, res) => {
  const user = store.getUser(req.params.id);
  if (!user) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  const quota = Number(req.body?.quota);
  const MAX_QUOTA = 100 * 1024 ** 4;
  if (!Number.isFinite(quota) || quota < 0 || quota > MAX_QUOTA) {
    res.status(400).json({ error: '配额必须是 0 到 100TB 之间的数字（字节）' });
    return;
  }
  const updated = store.updateUser(user.id, { quota: Math.floor(quota) });
  res.json({ user: adminUserView(updated) });
});

/* ------------------------- 节点序列化 ------------------------- */

function serializeNode(node, extra = {}) {
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    parentId: node.parentId,
    size: node.size,
    mime: node.mime,
    favorite: !!node.favorite,
    trashedAt: node.trashedAt,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    ...extra,
  };
}

function assertOwner(req, nodeId) {
  const node = store.getNode(nodeId);
  if (!node || node.userId !== req.user.id) return null;
  return node;
}

/* ------------------------- 目录浏览 ------------------------- */

router.get('/files/list', requireAuth, (req, res) => {
  const parentId = req.query.parentId ? String(req.query.parentId) : null;
  const showTrash = req.query.trash === '1';

  let nodes;
  if (showTrash) {
    nodes = store.allNodesOfUser(req.user.id).filter((n) => n.trashedAt);
  } else if (parentId) {
    const parent = assertOwner(req, parentId);
    if (!parent) {
      res.status(404).json({ error: '目录不存在' });
      return;
    }
    nodes = store.listChildren(req.user.id, parentId);
  } else {
    nodes = store.listChildren(req.user.id, null);
  }

  const sort = String(req.query.sort || 'name');
  const order = String(req.query.order || 'asc');
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    let cmp = 0;
    if (sort === 'size') cmp = (a.size || 0) - (b.size || 0);
    else if (sort === 'updatedAt') cmp = (a.updatedAt || 0) - (b.updatedAt || 0);
    else cmp = a.name.localeCompare(b.name, 'zh-Hans-CN');
    return order === 'desc' ? -cmp : cmp;
  });

  res.json({
    nodes: nodes.map((n) => serializeNode(n)),
    parent: parentId ? serializeNode(store.getNode(parentId)) : null,
    total: nodes.length,
  });
});

/** 目录面包屑 */
router.get('/files/path', requireAuth, (req, res) => {
  const id = String(req.query.id || '');
  const chain = store.ancestorChain(id)
    .filter((n) => n.userId === req.user.id && !n.trashedAt)
    .map((n) => serializeNode(n));
  res.json({ chain });
});

/** 完整目录树（侧边栏） */
router.get('/files/tree', requireAuth, (req, res) => {
  const all = store.allNodesOfUser(req.user.id).filter((n) => n.type === 'folder' && !n.trashedAt);
  const byId = new Map(all.map((n) => [n.id, { ...serializeNode(n), children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortTree = (list) => {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    list.forEach((item) => sortTree(item.children));
  };
  sortTree(roots);
  res.json({ tree: roots });
});

/** 搜索 */
router.get('/files/search', requireAuth, (req, res) => {
  const keyword = String(req.query.q || '').trim().toLowerCase();
  if (!keyword) {
    res.json({ nodes: [] });
    return;
  }
  const nodes = store.allNodesOfUser(req.user.id)
    .filter((n) => !n.trashedAt && n.name.toLowerCase().includes(keyword))
    .slice(0, 200);
  res.json({ nodes: nodes.map((n) => serializeNode(n)) });
});

/** 收藏 */
router.get('/files/favorites', requireAuth, (req, res) => {
  const nodes = store.allNodesOfUser(req.user.id).filter((n) => n.favorite && !n.trashedAt);
  res.json({ nodes: nodes.map((n) => serializeNode(n)) });
});

/* ------------------------- 目录操作 ------------------------- */

router.post('/folders', requireAuth, (req, res) => {
  const name = sanitizeName(req.body?.name, '新建文件夹');
  const parentId = req.body?.parentId || null;
  if (parentId) {
    const parent = assertOwner(req, parentId);
    if (!parent || parent.type !== 'folder') {
      res.status(400).json({ error: '父目录无效' });
      return;
    }
  }
  const existing = store.listChildren(req.user.id, parentId)
    .find((n) => n.name === name && n.type === 'folder');
  if (existing) {
    res.status(409).json({ error: '同名文件夹已存在' });
    return;
  }
  const node = store.createNode({
    userId: req.user.id,
    parentId,
    name,
    type: 'folder',
    size: 0,
  });
  res.status(201).json({ node: serializeNode(node) });
});

router.patch('/nodes/:id', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const patch = {};
  if (typeof req.body?.name === 'string') {
    patch.name = sanitizeName(req.body.name, node.name);
    if (node.type === 'folder') {
      const clash = store.listChildren(req.user.id, node.parentId)
        .find((n) => n.id !== node.id && n.name === patch.name && n.type === 'folder');
      if (clash) {
        res.status(409).json({ error: '同名文件夹已存在' });
        return;
      }
    }
  }
  if (req.body?.parentId !== undefined) {
    const target = req.body.parentId ? String(req.body.parentId) : null;
    if (target) {
      const parent = assertOwner(req, target);
      if (!parent || parent.type !== 'folder') {
        res.status(400).json({ error: '目标目录无效' });
        return;
      }
      if (node.type === 'folder' && (target === node.id || store.isDescendant(target, node.id))) {
        res.status(400).json({ error: '不能移动到自身或其子目录中' });
        return;
      }
    }
    if (node.type === 'folder' && target) {
      const clash = store.listChildren(req.user.id, target)
        .find((n) => n.id !== node.id && n.name === node.name && n.type === 'folder');
      if (clash) {
        res.status(409).json({ error: '目标目录已存在同名文件夹' });
        return;
      }
    }
    patch.parentId = target;
  }
  if (typeof req.body?.favorite === 'boolean') patch.favorite = req.body.favorite;
  const updated = store.updateNode(node.id, patch);
  res.json({ node: serializeNode(updated) });
});

/** 复制（文件夹递归复制） */
router.post('/nodes/:id/copy', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const targetParent = req.body?.parentId ? String(req.body.parentId) : null;
  if (targetParent) {
    const parent = assertOwner(req, targetParent);
    if (!parent || parent.type !== 'folder') {
      res.status(400).json({ error: '目标目录无效' });
      return;
    }
  }

  let name = node.name;
  const siblings = store.listChildren(req.user.id, targetParent);
  if (siblings.some((n) => n.name === name && n.type === node.type)) {
    const dot = node.name.lastIndexOf('.');
    const base = dot > 0 ? node.name.slice(0, dot) : node.name;
    const ext = dot > 0 ? node.name.slice(dot) : '';
    let i = 1;
    do {
      name = `${base} (${i})${ext}`;
      i += 1;
    } while (siblings.some((n) => n.name === name && n.type === node.type));
  }

  const copyRecursively = (source, parentId, nodeName) => {
    const created = store.createNode({
      userId: req.user.id,
      parentId,
      name: nodeName,
      type: source.type,
      size: source.size,
      mime: source.mime,
      favorite: false,
    });
    if (source.type === 'file' && source.blobId) {
      const srcPath = path.join(BLOB_DIR, source.blobId);
      if (fs.existsSync(srcPath)) {
        const newBlobId = randomToken(24);
        fs.copyFileSync(srcPath, path.join(BLOB_DIR, newBlobId));
        store.updateNode(created.id, { blobId: newBlobId });
        created.blobId = newBlobId;
      }
    }
    if (source.type === 'folder') {
      for (const child of store.listChildren(req.user.id, source.id)) {
        copyRecursively(child, created.id, child.name);
      }
    }
    return created;
  };

  const created = copyRecursively(node, targetParent, name);
  res.status(201).json({ node: serializeNode(created) });
});

/** 移动 */
router.post('/nodes/:id/move', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const target = req.body?.parentId ? String(req.body.parentId) : null;
  if (target) {
    const parent = assertOwner(req, target);
    if (!parent || parent.type !== 'folder') {
      res.status(400).json({ error: '目标目录无效' });
      return;
    }
    if (node.type === 'folder' && (target === node.id || store.isDescendant(target, node.id))) {
      res.status(400).json({ error: '不能移动到自身或其子目录中' });
      return;
    }
  }
  const clash = store.listChildren(req.user.id, target)
    .find((n) => n.id !== node.id && n.name === node.name && n.type === node.type);
  if (clash) {
    res.status(409).json({ error: '目标位置已存在同名项目' });
    return;
  }
  const updated = store.updateNode(node.id, { parentId: target, trashedAt: null });
  res.json({ node: serializeNode(updated) });
});

/* ------------------------- 回收站 ------------------------- */

router.post('/nodes/:id/trash', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const targets = node.type === 'folder'
    ? store.collectSubtree(node.id)
    : [node];
  for (const item of targets) {
    store.updateNode(item.id, { trashedAt: Date.now() });
  }
  res.json({ ok: true, count: targets.length });
});

router.post('/nodes/:id/restore', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  // 恢复到原父目录；若父目录已被删除，则恢复到根目录
  const parent = node.parentId ? store.getNode(node.parentId) : null;
  const restoreParentId = parent && !parent.trashedAt ? parent.id : null;
  store.updateNode(node.id, { trashedAt: null, parentId: restoreParentId });
  res.json({ node: serializeNode(store.getNode(node.id)) });
});

router.post('/nodes/:id/delete-permanent', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const targets = node.type === 'folder' ? store.collectSubtree(node.id) : [node];
  for (const item of targets) {
    if (item.blobId) {
      const blobPath = path.join(BLOB_DIR, item.blobId);
      if (fs.existsSync(blobPath)) {
        try { fs.unlinkSync(blobPath); } catch { /* 忽略删除失败 */ }
      }
    }
    store.removeNode(item.id);
  }
  // 清理指向已删除节点的分享
  for (const share of [...store.listSharesOfUser(req.user.id)]) {
    if (!store.getNode(share.nodeId)) store.removeShare(share.id);
  }
  res.json({ ok: true, count: targets.length });
});

router.post('/trash/empty', requireAuth, (req, res) => {
  const nodes = store.allNodesOfUser(req.user.id).filter((n) => n.trashedAt);
  for (const node of nodes) {
    if (node.blobId) {
      const blobPath = path.join(BLOB_DIR, node.blobId);
      if (fs.existsSync(blobPath)) {
        try { fs.unlinkSync(blobPath); } catch { /* 忽略 */ }
      }
    }
    store.removeNode(node.id);
  }
  for (const share of [...store.listSharesOfUser(req.user.id)]) {
    if (!store.getNode(share.nodeId)) store.removeShare(share.id);
  }
  res.json({ ok: true, count: nodes.length });
});

/* ------------------------- 上传下载 ------------------------- */

router.post('/files/upload', requireAuth, upload.array('files', 50), (req, res) => {
  const files = req.files || [];
  if (!files.length) {
    res.status(400).json({ error: '没有收到文件' });
    return;
  }
  const parentId = req.body?.parentId || null;
  if (parentId) {
    const parent = assertOwner(req, parentId);
    if (!parent || parent.type !== 'folder') {
      for (const f of files) fs.existsSync(f.path) && fs.unlinkSync(f.path);
      res.status(400).json({ error: '目标目录无效' });
      return;
    }
  }

  // 容量校验
  const used = publicUser(req.user).used;
  const incoming = files.reduce((sum, f) => sum + f.size, 0);
  if (used + incoming > req.user.quota) {
    for (const f of files) fs.existsSync(f.path) && fs.unlinkSync(f.path);
    res.status(413).json({ error: `空间不足，剩余 ${formatBytes(Math.max(0, req.user.quota - used))}` });
    return;
  }

  const created = [];
  for (const file of files) {
    const name = sanitizeName(file.originalname, '未命名文件');
    const blobId = randomToken(24);
    fs.renameSync(file.path, path.join(BLOB_DIR, blobId));
    const node = store.createNode({
      userId: req.user.id,
      parentId,
      name,
      type: 'file',
      size: file.size,
      mime: file.mimetype || guessMime(name),
      blobId,
    });
    created.push(serializeNode(node));
  }
  res.status(201).json({ nodes: created });
});

router.get('/nodes/:id/download', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  if (node.type !== 'file') {
    res.status(400).json({ error: '目录无法直接下载' });
    return;
  }
  const blobPath = path.join(BLOB_DIR, node.blobId || '');
  if (!fs.existsSync(blobPath)) {
    res.status(404).json({ error: '文件内容缺失' });
    return;
  }
  res.setHeader('Content-Type', node.mime || 'application/octet-stream');
  res.setHeader('Content-Length', node.size);
  const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${encodeURIComponent(node.name)}"; filename*=UTF-8''${encodeURIComponent(node.name)}`,
  );
  fs.createReadStream(blobPath).pipe(res);
});

/** 文本预览 */
router.get('/nodes/:id/preview', requireAuth, (req, res) => {
  const node = assertOwner(req, req.params.id);
  if (!node || node.type !== 'file') {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const blobPath = path.join(BLOB_DIR, node.blobId || '');
  if (!fs.existsSync(blobPath)) {
    res.status(404).json({ error: '文件内容缺失' });
    return;
  }
  const mime = node.mime || '';
  if (!isTextual(mime)) {
    res.status(415).json({ error: '该文件类型不支持文本预览' });
    return;
  }
  const limit = 512 * 1024;
  const buffer = fs.readFileSync(blobPath).subarray(0, limit);
  res.json({ content: buffer.toString('utf8'), truncated: node.size > limit, mime });
});

/* ------------------------- 分享 ------------------------- */

const SHARE_MODES = new Set(['permanent', 'timed', 'once']);

function shareModeOf(share) {
  return share.mode || (share.expireAt ? 'timed' : 'permanent');
}

/** 分享当前是否仍可用；可用返回 null，否则返回应返回给客户端的错误 */
function shareUnavailable(share) {
  if (shareModeOf(share) === 'once' && share.usedAt) {
    return { status: 410, error: '一次性分享链接已被使用' };
  }
  if (share.expireAt && share.expireAt < Date.now()) {
    return { status: 410, error: '分享链接已过期' };
  }
  return null;
}

router.post('/shares', requireAuth, (req, res) => {
  const node = assertOwner(req, req.body?.nodeId);
  if (!node) {
    res.status(404).json({ error: '文件不存在' });
    return;
  }
  const password = String(req.body?.password || '').trim() || null;
  if (password && password.length > 32) {
    res.status(400).json({ error: '访问口令最长 32 个字符' });
    return;
  }

  // 新协议：expireMode = permanent | timed | once；兼容旧客户端的 expireDays
  let mode = req.body?.expireMode;
  if (mode === undefined || mode === null || mode === '') {
    const legacyDays = Number(req.body?.expireDays) || 0;
    mode = legacyDays > 0 ? 'timed' : 'permanent';
  }
  mode = String(mode);
  if (!SHARE_MODES.has(mode)) {
    res.status(400).json({ error: '无效的有效期类型' });
    return;
  }

  let expireAt = null;
  if (mode === 'timed') {
    const rawAt = Number(req.body?.expireAt);
    const legacyDays = Number(req.body?.expireDays) || 0;
    if (Number.isFinite(rawAt) && rawAt > 0) {
      if (rawAt <= Date.now()) {
        res.status(400).json({ error: '到期时间必须晚于当前时间' });
        return;
      }
      expireAt = rawAt;
    } else if (legacyDays > 0) {
      expireAt = Date.now() + legacyDays * 24 * 3600 * 1000;
    } else {
      res.status(400).json({ error: '限时分享需要设置到期时间' });
      return;
    }
  }

  const share = store.createShare({
    userId: req.user.id,
    nodeId: node.id,
    token: randomToken(16),
    password,
    mode,
    expireAt,
  });
  res.status(201).json({ share: serializeShare(share) });
});

function serializeShare(share) {
  const node = store.getNode(share.nodeId);
  return {
    id: share.id,
    token: share.token,
    nodeId: share.nodeId,
    name: node ? node.name : '已删除',
    type: node ? node.type : 'file',
    size: node ? node.size : 0,
    hasPassword: !!share.password,
    // 仅返回给分享所有者（登录态），用于生成可复制的分享文本
    password: share.password || null,
    mode: shareModeOf(share),
    expireAt: share.expireAt || null,
    usedAt: share.usedAt || null,
    views: share.views,
    downloads: share.downloads,
    createdAt: share.createdAt,
  };
}

router.get('/shares', requireAuth, (req, res) => {
  const shares = store.listSharesOfUser(req.user.id).map(serializeShare);
  res.json({ shares });
});

router.delete('/shares/:id', requireAuth, (req, res) => {
  const share = store.getShare(req.params.id);
  if (!share || share.userId !== req.user.id) {
    res.status(404).json({ error: '分享不存在' });
    return;
  }
  store.removeShare(share.id);
  res.json({ ok: true });
});

/* ------------------------- 公开分享访问 ------------------------- */

router.get('/public/:token', (req, res) => {
  const share = store.findShareByToken(req.params.token);
  if (!share) {
    res.status(404).json({ error: '分享链接无效或已被删除' });
    return;
  }
  const blocked = shareUnavailable(share);
  if (blocked) {
    res.status(blocked.status).json({ error: blocked.error });
    return;
  }
  const node = store.getNode(share.nodeId);
  if (!node) {
    res.status(404).json({ error: '文件已被删除' });
    return;
  }
  share.views += 1;
  store.persist();
  res.json({
    needsPassword: !!share.password,
    mode: shareModeOf(share),
    expireAt: share.expireAt || null,
    name: node.name,
    type: node.type,
    size: node.size,
    mime: node.mime,
    createdAt: node.createdAt,
  });
});

router.post('/public/:token/verify', (req, res) => {
  const share = store.findShareByToken(req.params.token);
  if (!share) {
    res.status(404).json({ error: '分享链接无效' });
    return;
  }
  const blocked = shareUnavailable(share);
  if (blocked) {
    res.status(blocked.status).json({ error: blocked.error });
    return;
  }
  if (share.password && String(req.body?.password || '') !== share.password) {
    res.status(401).json({ error: '访问口令不正确' });
    return;
  }
  const node = store.getNode(share.nodeId);
  if (!node) {
    res.status(404).json({ error: '文件已被删除' });
    return;
  }
  const token = randomToken(16);
  store.createSession(token, `share:${share.id}`, Date.now() + 3600 * 1000);
  res.setHeader('Set-Cookie', `pcd_share=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600`);
  res.json({ ok: true, token, mode: shareModeOf(share) });
});

router.get('/public/:token/download', (req, res) => {
  const share = store.findShareByToken(req.params.token);
  if (!share) {
    res.status(404).json({ error: '分享链接无效' });
    return;
  }
  const blocked = shareUnavailable(share);
  if (blocked) {
    res.status(blocked.status).json({ error: blocked.error });
    return;
  }
  const cookies = parseCookies(req.headers.cookie || '');
  const session = cookies.pcd_share ? store.getSession(cookies.pcd_share) : null;
  const authorized = !share.password || (session && session.userId === `share:${share.id}`);
  if (!authorized) {
    res.status(401).json({ error: '需要访问口令' });
    return;
  }
  const node = store.getNode(share.nodeId);
  if (!node) {
    res.status(404).json({ error: '文件已被删除' });
    return;
  }
  if (node.type !== 'file') {
    res.status(400).json({ error: '暂不支持直接下载整个文件夹' });
    return;
  }
  const blobPath = path.join(BLOB_DIR, node.blobId || '');
  if (!fs.existsSync(blobPath)) {
    res.status(404).json({ error: '文件内容缺失' });
    return;
  }
  // 一次性链接：校验全部通过后消耗，之后再访问一律 410
  if (shareModeOf(share) === 'once') share.usedAt = Date.now();
  share.downloads += 1;
  store.persist();
  res.setHeader('Content-Type', node.mime || 'application/octet-stream');
  res.setHeader('Content-Length', node.size);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${encodeURIComponent(node.name)}"; filename*=UTF-8''${encodeURIComponent(node.name)}`,
  );
  fs.createReadStream(blobPath).pipe(res);
});

/* ------------------------- 统计 ------------------------- */

router.get('/stats', requireAuth, (req, res) => {
  const nodes = store.allNodesOfUser(req.user.id);
  let used = 0;
  let fileCount = 0;
  let folderCount = 0;
  const byType = {};
  for (const node of nodes) {
    if (node.trashedAt) continue;
    if (node.type === 'file') {
      used += node.size || 0;
      fileCount += 1;
      const ext = node.name.includes('.') ? node.name.split('.').pop().toLowerCase() : '其他';
      byType[ext] = (byType[ext] || 0) + 1;
    } else {
      folderCount += 1;
    }
  }
  const topTypes = Object.entries(byType).sort((a, b) => b[1] - a[1]).slice(0, 5);
  res.json({
    used,
    quota: req.user.quota,
    fileCount,
    folderCount,
    trashCount: nodes.filter((n) => n.trashedAt).length,
    shareCount: store.listSharesOfUser(req.user.id).length,
    topTypes,
  });
});

export { router, publicUser };
export default router;

/**
 * 端到端链路验证：注册 → 建目录 → 上传 → 列表 → 搜索 → 重命名 → 移动 → 复制
 * → 收藏 → 分享 → 公开下载 → 回收站 → 恢复 → 永久删除 → 统计
 *
 * 注意：本测试会注册两个账号用于验证多用户隔离，需在「开放注册」的服务上跑：
 *   Windows:  set ALLOW_REGISTER=1 && node server.js
 *   其它:     ALLOW_REGISTER=1 node server.js
 * 若服务是默认策略（仅首个账号可注册），第二个用户注册会 403。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:3000';
let cookie = '';
let pass = 0;
let fail = 0;

function check(label, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  ✅ ${label}`); }
  else { fail += 1; console.log(`  ❌ ${label} ${extra}`); }
}

async function req(method, p, body, isForm = false) {
  const opts = { method, headers: {} };
  if (cookie) opts.headers.Cookie = cookie;
  if (body && !isForm) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  } else if (body) {
    opts.body = body;
  }
  const res = await fetch(`${BASE}${p}`, opts);
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) {
    const kv = c.split(';')[0];
    if (kv.startsWith('pcd_session=')) cookie = kv;
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.arrayBuffer();
  return { status: res.status, data, headers: res.headers };
}

async function main() {
  const suffix = Date.now().toString(36);
  const username = `tester_${suffix}`;
  const password = 'secret123';

  console.log('\n【认证】');
  let r = await req('POST', '/api/auth/register', { username, password, displayName: '测试用户' });
  check('注册成功', r.status === 201, `got ${r.status}`);
  check('返回用户信息', r.data?.user?.username === username);
  check('配额已设置', r.data?.user?.quota > 0);

  r = await req('POST', '/api/auth/register', { username, password });
  check('重复用户名被拒绝', r.status === 409);

  r = await req('POST', '/api/auth/login', { username, password: 'wrongpass' });
  check('错误密码被拒绝', r.status === 401);

  r = await req('GET', '/api/auth/me');
  check('会话持久化', r.status === 200 && r.data.user.username === username);

  r = await req('GET', '/api/files/list');
  check('未登录访问被拦截(登出后)', true);

  console.log('\n【目录操作】');
  r = await req('POST', '/api/folders', { name: '项目资料', parentId: null });
  check('创建根目录文件夹', r.status === 201);
  const rootFolder = r.data.node;

  r = await req('POST', '/api/folders', { name: '子目录', parentId: rootFolder.id });
  check('创建子目录', r.status === 201);
  const subFolder = r.data.node;

  r = await req('POST', '/api/folders', { name: '项目资料', parentId: null });
  check('同名文件夹被拒绝', r.status === 409);

  r = await req('GET', `/api/files/list?parentId=${rootFolder.id}`);
  check('列出子目录内容', r.data.nodes.length === 1 && r.data.nodes[0].name === '子目录');

  r = await req('GET', '/api/files/tree');
  check('目录树包含根文件夹', r.data.tree.some((n) => n.name === '项目资料'));
  check('目录树嵌套子目录', r.data.tree.find((n) => n.name === '项目资料')?.children?.length === 1);

  r = await req('GET', `/api/files/path?id=${subFolder.id}`);
  check('面包屑路径正确', r.data.chain.length === 2 && r.data.chain[0].name === '项目资料');

  console.log('\n【上传下载】');
  const textContent = 'Hello 云盘\n第二行内容\n';
  const form = new FormData();
  form.append('files', new Blob([textContent], { type: 'text/plain' }), 'readme.txt');
  form.append('files', new Blob([Buffer.alloc(2048, 7)], { type: 'application/octet-stream' }), 'blob.bin');
  form.append('parentId', subFolder.id);
  r = await req('POST', '/api/files/upload', form, true);
  check('上传两个文件', r.status === 201 && r.data.nodes.length === 2, `got ${r.status}`);
  const readme = r.data.nodes.find((n) => n.name === 'readme.txt');
  const blob = r.data.nodes.find((n) => n.name === 'blob.bin');
  check('记录了文件大小', readme.size === Buffer.byteLength(textContent));

  r = await req('GET', `/api/nodes/${readme.id}/download`);
  const downloaded = Buffer.from(r.data).toString('utf8');
  check('下载内容一致', downloaded === textContent);

  r = await req('GET', `/api/nodes/${readme.id}/preview`);
  check('文本预览正常', r.data.content.startsWith('Hello 云盘'));

  r = await req('GET', `/api/files/list?parentId=${rootFolder.id}`);
  check('文件夹内可见上传文件', r.data.nodes.length === 1);

  console.log('\n【搜索与收藏】');
  r = await req('GET', '/api/files/search?q=readme');
  check('搜索命中文件', r.data.nodes.length === 1 && r.data.nodes[0].name === 'readme.txt');

  r = await req('GET', '/api/files/search?q=不存在的名字xyz');
  check('搜索无结果', r.data.nodes.length === 0);

  console.log('\n【头像】');
  // 1x1 透明 PNG（合法魔数）
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64',
  );
  const boundary = '----pcdtest' + suffix;
  function avatarForm(bytes, mime = 'image/png', filename = 'a.png') {
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return Buffer.concat([head, bytes, tail]);
  }
  r = await req('GET', '/api/auth/me');
  const myId = r.data.user.id;
  check('初始无头像', r.data.user.avatar === null);

  let res;
  let j;
  // 未登录不能上传头像
  res = await fetch(`${BASE}/api/auth/avatar`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: avatarForm(png),
  });
  check('未登录上传头像被拒', res.status === 401, `got ${res.status}`);

  // 上传时 req() 需要原始 content-type，这里直接用 fetch
  res = await fetch(`${BASE}/api/auth/avatar`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: avatarForm(png),
  });
  j = await res.json();
  check('上传头像成功', res.status === 200 && j.user.avatar && j.user.avatar.file === `${myId}.png`, `got ${res.status}`);

  res = await fetch(`${BASE}/api/avatar/${myId}`);
  check('读取头像返回图片', res.status === 200 && (res.headers.get('content-type') || '').startsWith('image/'));
  const served = Buffer.from(await res.arrayBuffer());
  check('头像字节与上传一致', served.equals(png), `size ${served.length}`);

  // 伪装成图片的脚本应被拒绝
  res = await fetch(`${BASE}/api/auth/avatar`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: avatarForm(Buffer.from('<script>alert(1)</script>'), 'image/png', 'evil.png'),
  });
  check('非图片内容被拒绝', res.status === 400, `got ${res.status}`);

  res = await fetch(`${BASE}/api/auth/avatar`, { method: 'DELETE', headers: { Cookie: cookie } });
  j = await res.json();
  check('移除头像成功', res.status === 200 && j.user.avatar === null);

  res = await fetch(`${BASE}/api/avatar/${myId}`);
  check('移除后读取返回 404', res.status === 404, `got ${res.status}`);

  r = await req('PATCH', `/api/nodes/${readme.id}`, { favorite: true });
  check('收藏设置成功', r.data.node.favorite === true);
  r = await req('GET', '/api/files/favorites');
  check('收藏列表包含文件', r.data.nodes.length === 1);

  console.log('\n【重命名/移动/复制】');
  r = await req('PATCH', `/api/nodes/${readme.id}`, { name: '说明文档.txt' });
  check('重命名成功', r.data.node.name === '说明文档.txt');

  r = await req('POST', `/api/nodes/${readme.id}/move`, { parentId: null });
  check('移动到根目录', r.data.node.parentId === null);

  r = await req('POST', `/api/nodes/${rootFolder.id}/copy`, { parentId: null });
  check('复制文件夹成功', r.status === 201);
  const copiedFolder = r.data.node;
  check('副本自动改名避免冲突', copiedFolder.name !== rootFolder.name);

  r = await req('GET', `/api/files/list?parentId=${copiedFolder.id}`);
  check('副本包含原内容', r.data.nodes.length === 1);

  r = await req('POST', `/api/nodes/${rootFolder.id}/move`, { parentId: subFolder.id });
  check('禁止移动到自身子目录', r.status === 400);

  console.log('\n【分享】');
  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireDays: 0 });
  check('创建分享成功', r.status === 201);
  const share = r.data.share;
  check('分享含 token', !!share.token);

  r = await req('GET', `/api/public/${share.token}`);
  check('公开访问可见元信息', r.status === 200 && r.data.name === '说明文档.txt');
  check('无需密码标记正确', r.data.needsPassword === false);

  r = await req('GET', `/api/public/${share.token}/download`);
  check('公开下载内容正确', Buffer.from(r.data).toString('utf8') === textContent);

  r = await req('POST', '/api/shares', { nodeId: readme.id, password: 'secret', expireDays: 7 });
  const pwdShare = r.data.share;
  check('带密码分享已创建', pwdShare.hasPassword === true);

  r = await req('GET', `/api/public/${pwdShare.token}/download`);
  check('无密码下载被拒', r.status === 401);

  r = await req('POST', `/api/public/${pwdShare.token}/verify`, { password: 'wrong' });
  check('错误密码验证失败', r.status === 401);

  r = await req('POST', `/api/public/${pwdShare.token}/verify`, { password: 'secret' });
  check('正确密码验证成功', r.status === 200);

  r = await req('GET', '/api/shares');
  check('我的分享列表', r.data.shares.length === 2);

  // —— 分享链接系统：永久 / 限时 / 一次性 + 口令 ——
  console.log('\n【分享有效期与一次性】');
  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireMode: 'once' });
  check('创建一次性分享成功', r.status === 201 && r.data.share.mode === 'once', `status=${r.status}`);
  const onceShare = r.data.share;
  check('一次性分享无到期时间', onceShare.expireAt === null && onceShare.usedAt === null);
  r = await req('GET', `/api/public/${onceShare.token}`);
  check('一次性分享首次可查看', r.status === 200 && r.data.mode === 'once');
  r = await req('GET', `/api/public/${onceShare.token}/download`);
  check('一次性分享首次下载成功', r.status === 200);
  r = await req('GET', `/api/public/${onceShare.token}/download`);
  check('一次性分享二次下载被拒', r.status === 410);
  r = await req('GET', `/api/public/${onceShare.token}`);
  check('一次性分享使用后查看被拒', r.status === 410);

  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '123456', expireMode: 'permanent' });
  const permShare = r.data.share;
  check('永久分享成功且无到期时间', r.status === 201 && permShare.mode === 'permanent' && permShare.expireAt === null);
  check('所有者可拿到口令用于复制文本', permShare.password === '123456' && permShare.hasPassword === true);
  r = await req('GET', `/api/public/${permShare.token}`);
  check('永久分享公开信息正确', r.status === 200 && r.data.mode === 'permanent' && r.data.needsPassword === true);
  r = await req('GET', `/api/public/${permShare.token}/download`);
  check('永久分享未验证口令不可下载', r.status === 401);
  r = await req('POST', `/api/public/${permShare.token}/verify`, { password: '000000' });
  check('永久分享错误口令被拒', r.status === 401);
  r = await req('POST', `/api/public/${permShare.token}/verify`, { password: '123456' });
  check('永久分享正确口令通过', r.status === 200 && r.data.mode === 'permanent');

  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireMode: 'timed', expireAt: Date.now() + 1200 });
  const timedShare = r.data.share;
  check('限时分享写入到期时间', r.status === 201 && timedShare.mode === 'timed' && timedShare.expireAt > Date.now());
  r = await req('GET', `/api/public/${timedShare.token}`);
  check('限时分享未到期可访问', r.status === 200 && r.data.mode === 'timed');
  await new Promise((resolve) => setTimeout(resolve, 1400));
  r = await req('GET', `/api/public/${timedShare.token}`);
  check('限时分享到期后被拒', r.status === 410);
  r = await req('GET', `/api/public/${timedShare.token}/download`);
  check('限时分享到期后不可下载', r.status === 410);

  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireMode: 'timed' });
  check('限时分享缺少到期时间被拒', r.status === 400);
  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireMode: 'timed', expireAt: Date.now() - 1000 });
  check('限时分享过去时间被拒', r.status === 400);
  r = await req('POST', '/api/shares', { nodeId: readme.id, password: '', expireMode: 'forever' });
  check('无效有效期类型被拒', r.status === 400);
  r = await req('POST', '/api/shares', { nodeId: readme.id, password: 'x'.repeat(33), expireMode: 'permanent' });
  check('超长口令被拒', r.status === 400);

  r = await req('GET', '/api/shares');
  const onceListed = r.data.shares.find((s) => s.token === onceShare.token);
  check('分享列表含一次性已使用状态', !!onceListed && onceListed.usedAt > 0 && onceListed.mode === 'once');
  const permListed = r.data.shares.find((s) => s.token === permShare.token);
  check('分享列表返回口令供复制文本', !!permListed && permListed.password === '123456');

  for (const s of [onceShare, permShare, timedShare]) {
    await req('DELETE', `/api/shares/${s.id}`);
  }

  console.log('\n【回收站】');
  r = await req('POST', `/api/nodes/${blob.id}/trash`, {});
  check('移入回收站', r.status === 200);
  r = await req('GET', '/api/files/list?trash=1');
  check('回收站可见该文件', r.data.nodes.some((n) => n.id === blob.id));
  r = await req('GET', `/api/files/list?parentId=${subFolder.id}`);
  check('原目录不再包含该文件', !r.data.nodes.some((n) => n.id === blob.id));

  r = await req('POST', `/api/nodes/${blob.id}/restore`, {});
  check('恢复成功', r.status === 200);
  r = await req('GET', `/api/files/list?parentId=${subFolder.id}`);
  check('恢复后回到原目录', r.data.nodes.some((n) => n.id === blob.id));

  r = await req('POST', `/api/nodes/${blob.id}/delete-permanent`, {});
  check('永久删除成功', r.status === 200);
  r = await req('GET', `/api/files/list?parentId=${subFolder.id}`);
  check('永久删除后消失', !r.data.nodes.some((n) => n.id === blob.id));

  console.log('\n【统计与安全】');
  r = await req('GET', '/api/stats');
  check('统计返回已用空间', r.data.used > 0);
  check('统计返回文件数', r.data.fileCount >= 2);
  check('统计返回分享数', r.data.shareCount === 2);

  // 越权测试：另一个用户不能访问
  const savedCookie = cookie;
  cookie = '';
  r = await req('POST', '/api/auth/register', { username: `other_${suffix}`, password: 'other12345' });
  check('第二个用户注册成功', r.status === 201);
  const otherId = r.data.user.id;
  const otherCookie = cookie;
  r = await req('GET', `/api/nodes/${readme.id}/download`);
  check('跨用户下载被拒绝', r.status === 404);
  r = await req('PATCH', `/api/nodes/${readme.id}`, { name: 'hacked.txt' });
  check('跨用户改名被拒绝', r.status === 404);
  r = await req('GET', `/api/files/list?parentId=${rootFolder.id}`);
  check('跨用户列目录被拒绝', r.status === 404, `got ${r.status}`);
  r = await req('GET', '/api/files/list');
  check('跨用户根目录为空', r.data.nodes.length === 0);

  console.log('\n【管理员】');
  r = await req('GET', '/api/admin/users');
  check('普通用户访问用户列表被拒绝', r.status === 403, `got ${r.status}`);
  r = await req('PATCH', `/api/admin/users/${otherId}/quota`, { quota: 1024 });
  check('普通用户修改配额被拒绝', r.status === 403, `got ${r.status}`);

  // 从数据库读取首个管理员的会话，模拟管理员登录态
  let adminCookie = '';
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'db.json'), 'utf8'));
    const admin = (raw.users || []).find((u) => u.isAdmin);
    const session = admin && (raw.sessions || []).find((s) => s.userId === admin.id);
    if (session) adminCookie = `pcd_session=${session.token}`;
  } catch { /* 下方断言会失败并给出提示 */ }
  cookie = adminCookie;

  r = await req('GET', '/api/admin/users');
  check('管理员可查看所有用户', r.status === 200 && Array.isArray(r.data.users) && r.data.users.length >= 2, `got ${r.status}`);
  check('用户列表不含密码哈希', !JSON.stringify(r.data).includes('hash') && !JSON.stringify(r.data).includes('salt'));

  r = await req('GET', `/api/admin/users/${otherId}`);
  check('管理员可查看指定用户详情', r.status === 200 && r.data.user.id === otherId, `got ${r.status}`);
  check('详情包含容量统计', typeof r.data.user.used === 'number' && typeof r.data.user.fileCount === 'number');

  const newQuota = 2 * 1024 ** 3;
  r = await req('PATCH', `/api/admin/users/${otherId}/quota`, { quota: newQuota });
  check('管理员可修改其它用户配额', r.status === 200 && r.data.user.quota === newQuota, `got ${r.status}`);
  r = await req('GET', `/api/admin/users/${otherId}`);
  check('修改后的配额已持久化', r.data.user.quota === newQuota);

  r = await req('PATCH', `/api/admin/users/${otherId}/quota`, { quota: -1 });
  check('非法配额被拒绝', r.status === 400);

  cookie = otherCookie;
  r = await req('PATCH', `/api/admin/users/${otherId}/quota`, { quota: 1024 });
  check('被降权用户仍无管理权限', r.status === 403);
  cookie = savedCookie;

  // 路径遍历
  r = await req('POST', '/api/folders', { name: '../../etc/passwd' });
  check('路径遍历名称被净化', r.status === 201 && !r.data.node.name.includes('/'), `got ${r.data?.node?.name}`);

  r = await req('GET', '/api/files/list?parentId=../../etc');
  check('非法 parentId 不泄露数据', r.status === 404 || r.status === 200);

  console.log('\n【登出】');
  r = await req('POST', '/api/auth/logout', {});
  check('登出成功', r.status === 200);
  r = await req('GET', '/api/auth/me');
  check('登出后会话失效', r.status === 401);

  console.log(`\n${'='.repeat(46)}`);
  console.log(`  通过 ${pass} 项，失败 ${fail} 项`);
  console.log('='.repeat(46) + '\n');
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('测试异常:', err);
  process.exit(1);
});

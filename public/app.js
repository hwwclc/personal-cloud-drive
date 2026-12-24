/* ================= 工具 ================= */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  user: null,
  view: 'files',          // files | favorites | shared | trash | search
  folderId: null,         // 当前目录
  nodes: [],
  tree: [],
  mode: 'list',           // list | grid
  sort: 'name',
  selected: new Set(),
  lastQuery: '',
  shares: [],
};

const FOLDER_ICONS = { folder: '📁', image: '🖼️', video: '🎬', audio: '🎵', pdf: '📕', zip: '🗜️', code: '📃', doc: '📄', sheet: '📗', text: '📝', default: '📄' };

function iconFor(node) {
  if (node.type === 'folder') return FOLDER_ICONS.folder;
  const mime = node.mime || '';
  if (mime.startsWith('image/')) return FOLDER_ICONS.image;
  if (mime.startsWith('video/')) return FOLDER_ICONS.video;
  if (mime.startsWith('audio/')) return FOLDER_ICONS.audio;
  if (mime.includes('pdf')) return FOLDER_ICONS.pdf;
  if (mime.includes('zip') || mime.includes('compressed') || mime.includes('tar')) return FOLDER_ICONS.zip;
  if (mime.includes('sheet') || mime.includes('excel') || mime.includes('csv')) return FOLDER_ICONS.sheet;
  if (mime.includes('word') || mime.includes('document') || mime.includes('powerpoint')) return FOLDER_ICONS.doc;
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml')) return FOLDER_ICONS.text;
  if (/javascript|typescript|python|java|csharp|golang|rust|ruby|php|c\+\+/.test(mime)) return FOLDER_ICONS.code;
  return FOLDER_ICONS.default;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const pad = (n) => String(n).padStart(2, '0');
  if (sameYear) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const BASE_TITLE = '个人云盘';

/** 让浏览器标签页显示当前位置，而不是永远只有一个固定名字 */
function setPageTitle(label) {
  document.title = label && label !== BASE_TITLE && label !== '我的文件'
    ? `${label} - ${BASE_TITLE}`
    : BASE_TITLE;
}

function toast(message, type = '') {
  const host = $('#toast-host');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

/* ================= API ================= */

async function api(path, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(`/api${path}`, opts);
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const message = (data && data.error) || `请求失败 (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ================= 认证 ================= */

const authScreen = $('#auth-screen');
const appShell = $('#app-shell');

/** 服务端注册开关状态，默认按开放处理，探测到关闭后再禁用注册入口 */
let registrationOpen = true;

async function loadRegistrationState() {
  try {
    const data = await api('/auth/registration');
    registrationOpen = !!data.open;
    const tab = $('.auth-tab[data-mode="register"]');
    if (tab) {
      tab.classList.toggle('disabled', !registrationOpen);
      tab.title = registrationOpen ? '' : '本站注册已关闭';
    }
  } catch { /* 探测失败时保留默认值，不影响登录 */ }
}

function setAuthMode(mode) {
  if (mode === 'register' && !registrationOpen) {
    $('#auth-error').textContent = '本站注册已关闭，请使用已有账号登录';
    mode = 'login';
  }
  $$('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  $('#auth-displayname-field').classList.toggle('hidden', mode !== 'register');
  $('#auth-submit').textContent = mode === 'login' ? '登录' : '注册并登录';
  $('#auth-password').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
  $('#auth-error').textContent = '';
  setPageTitle(mode === 'login' ? '登录' : '注册');
}

$$('.auth-tab').forEach((tab) => tab.addEventListener('click', () => setAuthMode(tab.dataset.mode)));

$('#auth-toggle-pw').addEventListener('click', () => {
  const input = $('#auth-password');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mode = $('.auth-tab.active').dataset.mode;
  const username = $('#auth-username').value.trim();
  const password = $('#auth-password').value;
  const displayName = $('#auth-displayname').value.trim();
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = true;
  try {
    const payload = mode === 'register' ? { username, password, displayName } : { username, password };
    const data = await api(`/auth/${mode}`, { method: 'POST', body: payload });
    state.user = data.user;
    enterApp();
    toast(mode === 'register' ? '注册成功，欢迎使用！' : '登录成功', 'success');
  } catch (err) {
    $('#auth-error').textContent = err.message;
  } finally {
    $('#auth-submit').disabled = false;
  }
});

$('#dd-logout').addEventListener('click', async () => {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* 忽略 */ }
  state.user = null;
  appShell.classList.add('hidden');
  authScreen.classList.remove('hidden');
  $('#auth-password').value = '';
});

/** 头像图片地址：带上 avatar 文件名的版本参数，避免更换后浏览器缓存旧图 */
function avatarSrc(user) {
  if (!user || !user.avatar || !user.avatar.file) return '';
  return `/api/avatar/${encodeURIComponent(user.id)}?v=${encodeURIComponent(user.avatar.file)}`;
}

/** 渲染顶栏头像：有图片显示图片，否则显示昵称首字母 */
function renderAvatar() {
  const el = $('#user-avatar');
  const user = state.user;
  const name = (user && (user.displayName || user.username)) || '?';
  const src = avatarSrc(user);
  if (src) {
    el.innerHTML = `<img src="${src}" alt="头像" />`;
    el.classList.add('has-image');
  } else {
    el.textContent = name.slice(0, 1).toUpperCase();
    el.classList.remove('has-image');
  }
}

function enterApp() {
  authScreen.classList.add('hidden');
  appShell.classList.remove('hidden');
  $('#nav-admin').classList.toggle('hidden', !state.user.isAdmin);
  setPageTitle('我的文件');
  const name = state.user.displayName || state.user.username;
  renderAvatar();
  $('#dd-name').textContent = name;
  $('#dd-user').textContent = state.user.username;
  refreshAll();
}

/* ================= 加载与渲染 ================= */

async function refreshAll() {
  await Promise.all([loadNodes(), loadTree(), loadStats()]);
}

async function loadStats() {
  try {
    const stats = await api('/stats');
    const pct = stats.quota ? Math.min(100, (stats.used / stats.quota) * 100) : 0;
    $('#storage-fill').style.width = `${pct}%`;
    $('#storage-fill').className = `storage-fill${pct > 90 ? ' danger' : pct > 70 ? ' warn' : ''}`;
    $('#storage-pct').textContent = `${pct.toFixed(pct < 10 ? 1 : 0)}%`;
    $('#storage-text').textContent = `${formatBytes(stats.used)} / ${formatBytes(stats.quota)}`;
  } catch { /* 统计失败不阻塞主流程 */ }
}

async function loadTree() {
  try {
    const data = await api('/files/tree');
    state.tree = data.tree;
    renderTree();
  } catch { /* 忽略 */ }
}

async function loadNodes() {
  const list = $('#file-list');
  const grid = $('#file-grid');
  const empty = $('#empty-state');
  const loading = $('#loading-state');
  const adminView = $('#admin-view');
  loading.classList.remove('hidden');
  list.classList.add('hidden');
  grid.classList.add('hidden');
  empty.classList.add('hidden');
  adminView.classList.add('hidden');

  try {
    let nodes = [];
    if (state.view === 'search') {
      const data = await api(`/files/search?q=${encodeURIComponent(state.lastQuery)}`);
      nodes = data.nodes;
    } else if (state.view === 'favorites') {
      const data = await api('/files/favorites');
      nodes = data.nodes;
    } else if (state.view === 'trash') {
      const data = await api('/files/list?trash=1');
      nodes = data.nodes;
    } else if (state.view === 'shared') {
      await renderSharedView();
      loading.classList.add('hidden');
      return;
    } else if (state.view === 'admin') {
      await renderAdminView();
      renderBreadcrumb();
      loading.classList.add('hidden');
      return;
    } else {
      const qs = new URLSearchParams({ sort: state.sort, order: 'asc' });
      if (state.folderId) qs.set('parentId', state.folderId);
      const data = await api(`/files/list?${qs}`);
      nodes = data.nodes;
    }
    state.nodes = nodes;
    state.selected.clear();
    renderNodes();
    renderBreadcrumb();
  } catch (err) {
    toast(err.message, 'error');
    state.nodes = [];
    renderNodes();
  } finally {
    loading.classList.add('hidden');
  }
}

function renderNodes() {
  const list = $('#file-list');
  const grid = $('#file-grid');
  const empty = $('#empty-state');

  if (!state.nodes.length) {
    list.classList.add('hidden');
    grid.classList.add('hidden');
    empty.classList.remove('hidden');
    $('#empty-state .empty-text').textContent =
      state.view === 'trash' ? '回收站是空的' :
      state.view === 'favorites' ? '还没有收藏任何文件' :
      state.view === 'search' ? `没有找到与「${state.lastQuery}」匹配的文件` :
      '这个文件夹还是空的';
    return;
  }
  empty.classList.add('hidden');

  if (state.mode === 'list') {
    list.classList.remove('hidden');
    grid.classList.add('hidden');
    renderList();
  } else {
    list.classList.add('hidden');
    grid.classList.remove('hidden');
    renderGrid();
  }
}

function renderList() {
  const head = `<div class="list-head">
    <div>名称</div><div>大小</div><div class="cell-modified">修改时间</div><div></div>
  </div>`;
  const rows = state.nodes.map((node) => `
    <div class="list-row ${state.selected.has(node.id) ? 'selected' : ''}" data-id="${node.id}">
      <div class="cell-name">
        <span class="file-icon">${iconFor(node)}</span>
        <span class="file-name" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</span>
        <span class="fav-star ${node.favorite ? 'on' : ''}" data-fav="${node.id}">⭐</span>
      </div>
      <div class="cell-meta">${node.type === 'folder' ? '—' : formatBytes(node.size)}</div>
      <div class="cell-meta cell-modified">${formatTime(node.updatedAt)}</div>
      <div class="cell-actions">
        ${node.type === 'file' ? `<button class="icon-btn" data-act="download" data-id="${node.id}" title="下载">⬇</button>` : ''}
        <button class="icon-btn" data-act="menu" data-id="${node.id}" title="更多">⋯</button>
      </div>
    </div>`).join('');
  $('#file-list').innerHTML = head + rows;
}

function renderGrid() {
  $('#file-grid').innerHTML = state.nodes.map((node) => `
    <div class="grid-card ${state.selected.has(node.id) ? 'selected' : ''}" data-id="${node.id}">
      <span class="grid-fav ${node.favorite ? 'on' : ''}" data-fav="${node.id}">⭐</span>
      <div class="grid-icon">${iconFor(node)}</div>
      <div class="grid-name" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</div>
      <div class="grid-meta">${node.type === 'folder' ? '文件夹' : formatBytes(node.size)}</div>
    </div>`).join('');
}

function renderBreadcrumb() {
  const bc = $('#breadcrumb');
  if (state.view === 'admin') {
    bc.innerHTML = `<span class="crumb last">用户管理</span>`;
    setPageTitle('用户管理');
    return;
  }
  if (state.view === 'search') {
    const label = `搜索「${state.lastQuery}」`;
    bc.innerHTML = `<span class="crumb last">${escapeHtml(label)}</span>`;
    setPageTitle(label);
    return;
  }
  if (state.view === 'favorites') {
    bc.innerHTML = `<span class="crumb last">收藏</span>`;
    setPageTitle('收藏');
    return;
  }
  if (state.view === 'trash') {
    bc.innerHTML = `<span class="crumb last">回收站</span>`;
    setPageTitle('回收站');
    return;
  }
  if (state.view === 'shared') {
    bc.innerHTML = `<span class="crumb last">共享</span>`;
    setPageTitle('共享');
    return;
  }

  const chain = state.breadcrumbChain || [{ id: null, name: '我的文件' }];
  bc.innerHTML = chain.map((item, i) => {
    const sep = i > 0 ? '<span class="crumb-sep">›</span>' : '';
    const cls = i === chain.length - 1 ? 'crumb last' : 'crumb';
    return `${sep}<span class="${cls}" data-crumb="${item.id ?? ''}">${escapeHtml(item.name)}</span>`;
  }).join('');
  setPageTitle(chain[chain.length - 1]?.name || '我的文件');
}

function renderTree() {
  const build = (nodes) => nodes.map((node) => `
    <div class="tree-item ${node.id === state.folderId ? 'active' : ''}" data-folder="${node.id}">
      <span class="tree-icon">📁</span>
      <span class="tree-name">${escapeHtml(node.name)}</span>
    </div>
    ${node.children?.length ? `<div class="tree-children">${build(node.children)}</div>` : ''}
  `).join('');
  $('#folder-tree').innerHTML = state.tree.length ? build(state.tree) : '<div style="padding:4px 12px;color:#8a94a0;font-size:12.5px">暂无子目录</div>';
}

/* ================= 交互事件 ================= */

document.addEventListener('click', async (e) => {
  // 收藏星标
  const fav = e.target.closest('[data-fav]');
  if (fav) {
    e.stopPropagation();
    const id = fav.dataset.fav;
    const node = state.nodes.find((n) => n.id === id);
    if (!node) return;
    try {
      await api(`/nodes/${id}`, { method: 'PATCH', body: { favorite: !node.favorite } });
      node.favorite = !node.favorite;
      fav.classList.toggle('on', node.favorite);
      toast(node.favorite ? '已添加收藏' : '已取消收藏', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }

  // 面包屑
  const crumb = e.target.closest('[data-crumb]');
  if (crumb) {
    const id = crumb.dataset.crumb || null;
    state.view = 'files';
    state.folderId = id;
    setActiveNav('files');
    closeSidebarOnMobile();
    await loadNodes();
    await loadTree();
    await updatePath(id);
    return;
  }

  // 侧边栏目录
  const treeItem = e.target.closest('[data-folder]');
  if (treeItem) {
    state.view = 'files';
    state.folderId = treeItem.dataset.folder;
    setActiveNav('files');
    closeSidebarOnMobile();
    await loadNodes();
    await updatePath(state.folderId);
    return;
  }

  // 侧边栏主导航
  const navItem = e.target.closest('.nav-item');
  if (navItem) {
    const view = navItem.dataset.view;
    state.view = view;
    state.folderId = null;
    state.lastQuery = '';
    $('#search-input').value = '';
    $('#search-clear').classList.add('hidden');
    setActiveNav(view);
    closeSidebarOnMobile();
    await loadNodes();
    return;
  }

  // 列表行操作
  const act = e.target.closest('[data-act]');
  if (act) {
    e.stopPropagation();
    const id = act.dataset.id;
    if (act.dataset.act === 'download') downloadFile(id);
    else if (act.dataset.act === 'menu') openContextMenu(e.clientX, e.clientY, id);
    return;
  }

  // 选中
  const row = e.target.closest('[data-id]');
  if (row && (row.classList.contains('list-row') || row.classList.contains('grid-card'))) {
    const id = row.dataset.id;
    if (e.ctrlKey || e.metaKey) {
      if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    } else {
      state.selected.clear();
      state.selected.add(id);
    }
    renderNodes();
    return;
  }

  // 右键菜单
  const ctxRow = e.target.closest('[data-id]');
  if (ctxRow) {
    openContextMenu(e.clientX, e.clientY, ctxRow.dataset.id);
    return;
  }

  // 关闭浮层
  $('#context-menu').classList.add('hidden');
  $('#user-dropdown').classList.remove('open');
});

function setActiveNav(view) {
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
}

async function updatePath(folderId) {
  if (!folderId) {
    state.breadcrumbChain = [{ id: null, name: '我的文件' }];
    renderBreadcrumb();
    return;
  }
  try {
    const data = await api(`/files/path?id=${folderId}`);
    const chain = [{ id: null, name: '我的文件' }, ...data.chain.map((n) => ({ id: n.id, name: n.name }))];
    state.breadcrumbChain = chain;
    renderBreadcrumb();
  } catch { /* 忽略 */ }
}

async function enterFolder(node) {
  if (!node) return;
  if (node.type === 'folder') {
    state.view = 'files';
    state.folderId = node.id;
    setActiveNav('files');
    await loadNodes();
    await loadTree();
    await updatePath(node.id);
  } else {
    await previewFile(node);
  }
}

/* ================= 菜单 / 操作 ================= */

function openContextMenu(x, y, nodeId) {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const menu = $('#context-menu');
  const isTrash = state.view === 'trash';

  const items = isTrash ? [
    { label: '↩ 恢复', act: 'restore' },
    { label: '🗑 彻底删除', act: 'delete-permanent', danger: true },
  ] : [
    { label: '⬇ 下载', act: 'download', show: node.type === 'file' },
    { label: '🔗 创建分享', act: 'share', show: node.type === 'file' },
    { label: '✏ 重命名', act: 'rename' },
    { label: '📋 复制到…', act: 'copy' },
    { label: '📤 移动到…', act: 'move' },
    { sep: true },
    { label: '🗑 删除到回收站', act: 'trash', danger: true },
  ];

  menu.innerHTML = items.filter((i) => !i.show || i.show).map((item) => {
    if (item.sep) return '<div class="ctx-sep"></div>';
    return `<button class="ctx-item ${item.danger ? 'danger' : ''}" data-ctx="${item.act}" data-id="${node.id}">${item.label}</button>`;
  }).join('');
  menu.classList.remove('hidden');

  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 12)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 12)}px`;
}

$('#context-menu').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-ctx]');
  if (!btn) return;
  const act = btn.dataset.ctx;
  const id = btn.dataset.id;
  $('#context-menu').classList.add('hidden');
  const node = state.nodes.find((n) => n.id === id);
  if (!node) return;

  try {
    if (act === 'download') downloadFile(id);
    else if (act === 'share') openShareDialog(node);
    else if (act === 'rename') openRenameDialog(node);
    else if (act === 'copy') openMoveDialog(node, 'copy');
    else if (act === 'move') openMoveDialog(node, 'move');
    else if (act === 'trash') await trashNode(node);
    else if (act === 'restore') await restoreNode(node);
    else if (act === 'delete-permanent') await deletePermanent(node);
  } catch (err) { toast(err.message, 'error'); }
});

async function downloadFile(id) {
  const node = state.nodes.find((n) => n.id === id);
  if (!node) return;
  const a = document.createElement('a');
  a.href = `/api/nodes/${id}/download`;
  a.download = node.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function trashNode(node) {
  await api(`/nodes/${node.id}/trash`, { method: 'POST' });
  toast(`已移入回收站：${node.name}`, 'success');
  await refreshAll();
}

async function restoreNode(node) {
  await api(`/nodes/${node.id}/restore`, { method: 'POST' });
  toast(`已恢复：${node.name}`, 'success');
  await refreshAll();
}

async function deletePermanent(node) {
  const ok = await confirmDialog(`确定要彻底删除「${node.name}」吗？此操作不可恢复。`, '彻底删除');
  if (!ok) return;
  await api(`/nodes/${node.id}/delete-permanent`, { method: 'POST' });
  toast('已彻底删除', 'success');
  await refreshAll();
}

/* ================= 模态框 ================= */

const backdrop = $('#modal-backdrop');

function openModal({ title, body, footer, wide }) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  $('#modal-foot').innerHTML = footer || '';
  $('#modal').classList.toggle('wide', !!wide);
  backdrop.classList.remove('hidden');
  const firstInput = $('#modal-body input, #modal-body textarea');
  if (firstInput) setTimeout(() => firstInput.focus(), 60);
  return $('#modal-body');
}

function closeModal() {
  backdrop.classList.add('hidden');
  $('#modal-body').innerHTML = '';
  $('#modal-foot').innerHTML = '';
}

$('#modal-close').addEventListener('click', closeModal);
backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!backdrop.classList.contains('hidden')) closeModal();
    $('#context-menu').classList.add('hidden');
    $('#user-dropdown').classList.remove('open');
  }
});

function confirmDialog(message, confirmText = '确定') {
  return new Promise((resolve) => {
    openModal({
      title: '请确认',
      body: `<p style="margin:0;font-size:14px;line-height:1.65">${escapeHtml(message)}</p>`,
      footer: `<button class="btn-secondary" data-act="cancel">取消</button>
               <button class="btn-danger" data-act="ok">${escapeHtml(confirmText)}</button>`,
    });
    const foot = $('#modal-foot');
    foot.querySelector('[data-act="cancel"]').onclick = () => { closeModal(); resolve(false); };
    foot.querySelector('[data-act="ok"]').onclick = () => { closeModal(); resolve(true); };
  });
}

function openRenameDialog(node) {
  openModal({
    title: '重命名',
    body: `<label class="field">
        <span class="field-label">新名称</span>
        <input id="rename-input" type="text" value="${escapeHtml(node.name)}" />
      </label>
      <p class="modal-error" id="rename-error"></p>`,
    footer: `<button class="btn-secondary" data-act="cancel">取消</button>
             <button class="btn-primary" data-act="ok">保存</button>`,
  });
  const input = $('#rename-input');
  const dot = node.name.lastIndexOf('.');
  if (dot > 0 && node.type === 'file') input.setSelectionRange(0, dot);
  else input.select();

  const submit = async () => {
    const name = input.value.trim();
    if (!name) { $('#rename-error').textContent = '名称不能为空'; return; }
    try {
      await api(`/nodes/${node.id}`, { method: 'PATCH', body: { name } });
      closeModal();
      toast('重命名成功', 'success');
      await refreshAll();
    } catch (err) { $('#rename-error').textContent = err.message; }
  };
  $('#modal-foot [data-act="ok"]').onclick = submit;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
}

function openNewFolderDialog(parentId) {
  openModal({
    title: '新建文件夹',
    body: `<label class="field">
        <span class="field-label">文件夹名称</span>
        <input id="new-folder-input" type="text" placeholder="例如：项目资料" />
      </label>
      <p class="modal-error" id="new-folder-error"></p>`,
    footer: `<button class="btn-secondary" data-act="cancel">取消</button>
             <button class="btn-primary" data-act="ok">创建</button>`,
  });
  const input = $('#new-folder-input');
  const submit = async () => {
    const name = input.value.trim();
    if (!name) { $('#new-folder-error').textContent = '名称不能为空'; return; }
    try {
      await api('/folders', { method: 'POST', body: { name, parentId } });
      closeModal();
      toast('文件夹已创建', 'success');
      await refreshAll();
    } catch (err) { $('#new-folder-error').textContent = err.message; }
  };
  $('#modal-foot [data-act="ok"]').onclick = submit;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
}

async function openMoveDialog(node, mode) {
  const tree = await api('/files/tree');
  const flat = [];
  const walk = (list, depth) => list.forEach((item) => {
    flat.push({ ...item, depth });
    if (item.children?.length) walk(item.children, depth + 1);
  });
  walk(tree.tree, 0);

  const options = flat.map((f) => {
    const disabled = mode === 'move' && node.type === 'folder'
      && (f.id === node.id || isDescendantId(flat, f.id, node.id));
    return `<div class="dir-item ${disabled ? 'disabled' : ''}" data-dir="${f.id}" ${disabled ? 'data-disabled="1"' : ''}>
      ${'　'.repeat(f.depth)}📁 ${escapeHtml(f.name)}
    </div>`;
  }).join('');

  openModal({
    title: mode === 'copy' ? `复制「${node.name}」到…` : `移动「${node.name}」到…`,
    body: `<p class="modal-note">选择一个目标目录</p>
      <div class="dir-list">
        <div class="dir-item" data-dir="">📂 我的文件（根目录）</div>
        ${options}
      </div>
      <p class="modal-error" id="move-error"></p>`,
    footer: `<button class="btn-secondary" data-act="cancel">取消</button>
             <button class="btn-primary" data-act="ok">${mode === 'copy' ? '复制' : '移动'}</button>`,
  });

  let target = '';
  $('#modal-body').addEventListener('click', (e) => {
    const item = e.target.closest('[data-dir]');
    if (!item || item.dataset.disabled) return;
    target = item.dataset.dir;
    $$('.dir-item', $('#modal-body')).forEach((el) => el.classList.remove('selected'));
    item.classList.add('selected');
  });

  $('#modal-foot [data-act="ok"]').onclick = async () => {
    try {
      await api(`/nodes/${node.id}/${mode}`, { method: 'POST', body: { parentId: target || null } });
      closeModal();
      toast(mode === 'copy' ? '复制成功' : '移动成功', 'success');
      await refreshAll();
    } catch (err) { $('#move-error').textContent = err.message; }
  };
}

function isDescendantId(flat, candidateId, ancestorId) {
  let cur = flat.find((f) => f.id === candidateId);
  // 通过树结构判断：这里用扁平列表重建父子关系
  const map = new Map(flat.map((f) => [f.id, f]));
  while (cur && cur.parentId) {
    if (cur.parentId === ancestorId) return true;
    cur = map.get(cur.parentId);
  }
  return false;
}

/* ================= 分享 ================= */

function shareModeOf(s) {
  return s.mode || (s.expireAt ? 'timed' : 'permanent');
}

function shareUrl(token) {
  return `${location.origin}/s/${token}`;
}

function shareExpiryLabel(s) {
  const mode = shareModeOf(s);
  if (mode === 'once') return '一次性有效（首次下载后失效）';
  if (mode === 'timed' && s.expireAt) return `${formatTime(s.expireAt)} 到期`;
  return '永久有效';
}

/** 根据分享信息生成可直接粘贴发送的分享文本 */
function buildShareText(s) {
  const lines = [`【个人云盘分享】${s.name}`, `链接：${shareUrl(s.token)}`];
  if (s.password) lines.push(`口令：${s.password}`);
  lines.push(`有效期：${shareExpiryLabel(s)}`);
  return lines.join('\n');
}

async function copyToClipboard(text, okMessage = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage, 'success');
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) {
        toast(okMessage, 'success');
        return true;
      }
    } catch { /* 落到 prompt */ }
    prompt('请手动复制以下内容：', text);
    return false;
  }
}

function randomShareCode() {
  let code = '';
  for (let i = 0; i < 6; i += 1) code += Math.floor(Math.random() * 10);
  return code;
}

function openShareDialog(node) {
  openModal({
    title: '创建分享链接',
    body: `<p class="modal-note">任何拿到链接${'（和口令）'}的人都可以${node.type === 'file' ? '下载' : '查看'}「${escapeHtml(node.name)}」</p>
      <label class="field">
        <span class="field-label">访问口令 <em>可选</em></span>
        <div class="input-row">
          <input id="share-password" type="text" maxlength="32" autocomplete="off" placeholder="留空表示无需口令" />
          <button type="button" class="btn-secondary" id="share-gen-password">随机</button>
        </div>
      </label>
      <label class="field">
        <span class="field-label">有效期</span>
        <select id="share-mode">
          <option value="permanent">永久有效</option>
          <option value="timed">限时有效</option>
          <option value="once">一次性（仅可下载一次）</option>
        </select>
      </label>
      <div id="share-timed-wrap" class="hidden">
        <label class="field">
          <span class="field-label">到期时间</span>
          <div class="input-row">
            <select id="share-timed-preset">
              <option value="3600">1 小时</option>
              <option value="86400" selected>1 天</option>
              <option value="604800">7 天</option>
              <option value="2592000">30 天</option>
              <option value="custom">自定义</option>
            </select>
            <input id="share-timed-custom" type="datetime-local" class="hidden" />
          </div>
        </label>
      </div>
      <p class="hint" id="share-mode-hint">永久有效：除非手动删除，链接一直可用。</p>
      <p class="modal-error" id="share-error"></p>
      <div class="share-result hidden" id="share-result">
        <label class="field">
          <span class="field-label">分享文本（已自动复制到剪贴板）</span>
          <textarea id="share-text" rows="5" readonly></textarea>
        </label>
        <div class="share-result-actions">
          <button type="button" class="btn-secondary" id="share-copy-text">复制分享文本</button>
          <button type="button" class="btn-secondary" id="share-copy-link">仅复制链接</button>
        </div>
      </div>`,
    footer: `<button class="btn-secondary" data-act="cancel">关闭</button>
             <button class="btn-primary" data-act="ok">生成分享链接</button>`,
  });

  const modeSel = $('#share-mode');
  const timedWrap = $('#share-timed-wrap');
  const presetSel = $('#share-timed-preset');
  const customInput = $('#share-timed-custom');
  const hint = $('#share-mode-hint');

  const syncModeUi = () => {
    const mode = modeSel.value;
    timedWrap.classList.toggle('hidden', mode !== 'timed');
    customInput.classList.toggle('hidden', presetSel.value !== 'custom');
    hint.textContent = mode === 'once'
      ? '一次性：链接只能成功下载一次，下载后立即失效。'
      : mode === 'timed'
        ? '限时：到达到期时间后链接自动失效。'
        : '永久有效：除非手动删除，链接一直可用。';
  };
  modeSel.addEventListener('change', syncModeUi);
  presetSel.addEventListener('change', syncModeUi);
  syncModeUi();

  $('#share-gen-password').onclick = () => {
    $('#share-password').value = randomShareCode();
  };

  let lastShare = null;

  $('#modal-foot [data-act="ok"]').onclick = async () => {
    const mode = modeSel.value;
    const password = $('#share-password').value.trim();
    if (password.length > 32) {
      $('#share-error').textContent = '访问口令最长 32 个字符';
      return;
    }
    let expireAt = null;
    if (mode === 'timed') {
      if (presetSel.value === 'custom') {
        const ts = new Date(customInput.value).getTime();
        if (!customInput.value || !Number.isFinite(ts)) {
          $('#share-error').textContent = '请选择到期时间';
          return;
        }
        if (ts <= Date.now()) {
          $('#share-error').textContent = '到期时间必须晚于当前时间';
          return;
        }
        expireAt = ts;
      } else {
        expireAt = Date.now() + Number(presetSel.value) * 1000;
      }
    }
    $('#share-error').textContent = '';
    const okBtn = $('#modal-foot [data-act="ok"]');
    okBtn.disabled = true;
    try {
      const data = await api('/shares', {
        method: 'POST',
        body: { nodeId: node.id, password, expireMode: mode, expireAt },
      });
      lastShare = data.share;
      const text = buildShareText(lastShare);
      $('#share-text').value = text;
      $('#share-result').classList.remove('hidden');
      okBtn.textContent = '再生成一条';
      $('#share-copy-text').onclick = () => copyToClipboard(buildShareText(lastShare), '分享文本已复制');
      $('#share-copy-link').onclick = () => copyToClipboard(shareUrl(lastShare.token), '链接已复制');
      await copyToClipboard(text, '分享链接已生成，分享文本已复制');
      if (state.view === 'shared') await renderSharedView();
    } catch (err) {
      $('#share-error').textContent = err.message;
    } finally {
      okBtn.disabled = false;
    }
  };
}

/* ================= 管理员：用户管理 ================= */

function quotaGB(quota) {
  const gb = (Number(quota) || 0) / 1024 ** 3;
  return String(Number(gb.toFixed(2)));
}

function usedBar(user) {
  const pct = user.quota > 0 ? Math.min(100, (user.used / user.quota) * 100) : 100;
  const cls = pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : '';
  return `<div class="admin-bar"><i class="${cls}" style="width:${pct.toFixed(1)}%"></i></div>`;
}

async function renderAdminView() {
  const view = $('#admin-view');
  try {
    const { users } = await api('/admin/users');
    const totalUsed = users.reduce((sum, u) => sum + u.used, 0);
    const totalQuota = users.reduce((sum, u) => sum + u.quota, 0);

    view.innerHTML = `
      <div class="admin-summary">
        <div class="admin-stat"><div class="admin-stat-label">用户总数</div><div class="admin-stat-value">${users.length}</div></div>
        <div class="admin-stat"><div class="admin-stat-label">管理员</div><div class="admin-stat-value">${users.filter((u) => u.isAdmin).length}</div></div>
        <div class="admin-stat"><div class="admin-stat-label">累计已用</div><div class="admin-stat-value">${formatBytes(totalUsed)}</div></div>
        <div class="admin-stat"><div class="admin-stat-label">累计配额</div><div class="admin-stat-value">${formatBytes(totalQuota)}</div></div>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr>
            <th>用户</th><th>角色</th><th>使用情况</th><th>配额 (GB)</th><th>内容</th><th>操作</th>
          </tr></thead>
          <tbody>
            ${users.map((u) => `
              <tr>
                <td>
                  <div>${escapeHtml(u.displayName || u.username)}</div>
                  <div class="sub">@${escapeHtml(u.username)}</div>
                </td>
                <td>${u.isAdmin ? '<span class="admin-badge">管理员</span>' : '<span class="sub">普通用户</span>'}</td>
                <td>
                  <div>${formatBytes(u.used)} / ${formatBytes(u.quota)}</div>
                  ${usedBar(u)}
                </td>
                <td>
                  <div class="admin-quota">
                    <input type="number" min="0" max="102400" step="0.1" value="${quotaGB(u.quota)}" data-admin-quota="${u.id}" aria-label="配额（GB）" />
                    <button class="btn-secondary" data-admin-save="${u.id}">保存</button>
                  </div>
                </td>
                <td class="sub">${u.fileCount} 文件 · ${u.folderCount} 目录<br>${u.shareCount} 分享 · ${u.trashedCount} 回收站</td>
                <td><button class="btn-secondary" data-admin-detail="${u.id}">查看详情</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;

    $$('[data-admin-detail]', view).forEach((btn) => {
      btn.onclick = () => openAdminUserDetail(btn.dataset.adminDetail);
    });
    $$('[data-admin-save]', view).forEach((btn) => {
      btn.onclick = () => saveAdminQuota(btn.dataset.adminSave, btn);
    });
    view.classList.remove('hidden');
  } catch (err) {
    toast(err.message, 'error');
    view.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-text">${escapeHtml(err.message)}</div></div>`;
    view.classList.remove('hidden');
  }
}

async function openAdminUserDetail(userId) {
  try {
    const { user } = await api(`/admin/users/${userId}`);
    openModal({
      title: '用户详情',
      body: `
        <dl class="admin-detail-grid">
          <dt>用户名</dt><dd>@${escapeHtml(user.username)}</dd>
          <dt>昵称</dt><dd>${escapeHtml(user.displayName || '')}</dd>
          <dt>角色</dt><dd>${user.isAdmin ? '管理员' : '普通用户'}</dd>
          <dt>注册时间</dt><dd>${formatTime(user.createdAt)}</dd>
          <dt>已用空间</dt><dd>${formatBytes(user.used)}</dd>
          <dt>空间配额</dt><dd>${formatBytes(user.quota)}（${quotaGB(user.quota)} GB）</dd>
          <dt>文件 / 目录</dt><dd>${user.fileCount} / ${user.folderCount}</dd>
          <dt>分享 / 回收站</dt><dd>${user.shareCount} / ${user.trashedCount}</dd>
        </dl>`,
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function saveAdminQuota(userId, btn) {
  const row = btn.closest('tr');
  const input = row?.querySelector('[data-admin-quota]');
  const gb = Number(input?.value);
  if (!Number.isFinite(gb) || gb < 0 || gb > 102400) {
    toast('请输入 0 到 102400 之间的 GB 数值', 'error');
    return;
  }
  btn.disabled = true;
  try {
    await api(`/admin/users/${userId}/quota`, {
      method: 'PATCH',
      body: { quota: Math.round(gb * 1024 ** 3) },
    });
    toast('存储空间配额已更新', 'success');
    await loadNodes();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function renderSharedView() {
  const data = await api('/shares');
  state.shares = data.shares;
  const list = $('#file-list');
  list.classList.remove('hidden');
  $('#file-grid').classList.add('hidden');
  $('#empty-state').classList.add('hidden');

  if (!state.shares.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">🔗</div>
      <div class="empty-text">还没有创建任何分享</div></div>`;
    return;
  }

  list.innerHTML = `<div class="share-list">${state.shares.map((s) => {
    const mode = shareModeOf(s);
    const expired = s.expireAt && s.expireAt < Date.now();
    const used = mode === 'once' && s.usedAt;
    const dead = expired || used;
    const modeBadge = mode === 'once'
      ? '<span class="badge">一次性</span>'
      : mode === 'timed' ? '<span class="badge">限时</span>' : '<span class="badge">永久</span>';
    const stateBadge = used
      ? '<span class="badge gray">已使用</span>'
      : (expired ? '<span class="badge gray">已过期</span>' : '');
    const meta = [
      `访问 ${s.views} 次`,
      `下载 ${s.downloads} 次`,
      shareExpiryLabel(s),
      used ? `使用于 ${formatTime(s.usedAt)}` : null,
    ].filter(Boolean).join(' · ');
    return `<div class="share-row${dead ? ' dead' : ''}">
      <span class="file-icon">${s.type === 'folder' ? '📁' : '📄'}</span>
      <div class="share-main">
        <div class="share-name">${escapeHtml(s.name)}
          ${modeBadge}
          ${s.hasPassword ? '<span class="badge">口令</span>' : ''}
          ${stateBadge}
        </div>
        <div class="share-meta">${meta}</div>
      </div>
      <div class="share-actions">
        <button class="btn-secondary" data-share-text="${s.token}">复制文本</button>
        <button class="btn-secondary" data-share-copy="${s.token}">复制链接</button>
        <button class="icon-btn" data-share-del="${s.id}" title="删除分享">🗑</button>
      </div>
    </div>`;
  }).join('')}</div>`;

  $$('[data-share-text]', list).forEach((btn) => {
    btn.onclick = () => {
      const share = state.shares.find((x) => x.token === btn.dataset.shareText);
      if (share) copyToClipboard(buildShareText(share), '分享文本已复制');
    };
  });
  $$('[data-share-copy]', list).forEach((btn) => {
    btn.onclick = () => copyToClipboard(shareUrl(btn.dataset.shareCopy), '链接已复制');
  });
  $$('[data-share-del]', list).forEach((btn) => {
    btn.onclick = async () => {
      const ok = await confirmDialog('确定要删除这个分享链接吗？', '删除');
      if (!ok) return;
      await api(`/shares/${btn.dataset.shareDel}`, { method: 'DELETE' });
      toast('分享已删除', 'success');
      await loadNodes();
    };
  });
}

/* ================= 预览 ================= */

async function previewFile(node) {
  const isImage = node.mime?.startsWith('image/');
  const isVideo = node.mime?.startsWith('video/');
  const isAudio = node.mime?.startsWith('audio/');
  const isPdf = node.mime?.includes('pdf');
  const isText = node.mime?.startsWith('text/')
    || node.mime === 'application/json' || node.mime === 'application/xml';

  let contentHtml = '<p class="modal-note">该类型暂不支持预览，请下载后查看。</p>';

  if (isImage) {
    contentHtml = `<div class="preview-box"><img src="/api/nodes/${node.id}/download?inline=1" alt="${escapeHtml(node.name)}" /></div>`;
  } else if (isVideo) {
    contentHtml = `<div class="preview-box"><video src="/api/nodes/${node.id}/download?inline=1" controls></video></div>`;
  } else if (isAudio) {
    contentHtml = `<div class="preview-box"><audio src="/api/nodes/${node.id}/download?inline=1" controls style="width:100%"></audio></div>`;
  } else if (isPdf) {
    contentHtml = `<div class="preview-box"><iframe src="/api/nodes/${node.id}/download?inline=1" style="width:100%;height:420px;border:none;border-radius:6px"></iframe></div>`;
  } else if (isText) {
    try {
      const data = await api(`/nodes/${node.id}/preview`);
      contentHtml = `<div class="preview-text">${escapeHtml(data.content)}${data.truncated ? '\n\n… (内容过长，已截断)' : ''}</div>`;
    } catch (err) {
      contentHtml = `<p class="modal-error">${escapeHtml(err.message)}</p>`;
    }
  }

  openModal({
    title: node.name,
    body: contentHtml,
    wide: true,
    footer: `<button class="btn-secondary" data-act="cancel">关闭</button>
             <button class="btn-primary" data-act="download">下载</button>`,
  });
  $('#modal-foot [data-act="download"]').onclick = () => downloadFile(node.id);
}

/* ================= 上传 ================= */

const fileInput = $('#file-input');

$('#btn-upload').addEventListener('click', () => fileInput.click());
$('#btn-empty-upload').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files?.length) uploadFiles([...fileInput.files]);
  fileInput.value = '';
});

async function uploadFiles(files) {
  const parentId = state.view === 'files' ? state.folderId : null;
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  form.append('parentId', parentId || '');

  const panel = $('#upload-panel');
  const list = $('#upload-list');
  panel.classList.remove('hidden');
  $('#upload-title').textContent = `上传中 (0/${files.length})`;
  $('#upload-status').textContent = '正在上传…';
  $('#upload-fill').style.width = '0%';
  list.innerHTML = files.map((f) => `
    <div class="upload-item" data-name="${escapeHtml(f.name)}">
      <span class="up-name">${escapeHtml(f.name)}</span>
      <span class="up-state">等待中</span>
    </div>`).join('');

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/files/upload');
  xhr.withCredentials = true;

  const finished = new Set();
  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = (e.loaded / e.total) * 100;
    $('#upload-fill').style.width = `${pct}%`;
    $('#upload-status').textContent = `已传输 ${formatBytes(e.loaded)} / ${formatBytes(e.total)}`;
    $('#upload-title').textContent = `上传中 (${finished.size}/${files.length})`;
  };

  xhr.onload = async () => {
    let data = null;
    try { data = JSON.parse(xhr.responseText); } catch { /* 非 JSON */ }
    if (xhr.status >= 200 && xhr.status < 300) {
      files.forEach((f) => {
        const item = list.querySelector(`[data-name="${CSS.escape(f.name)}"]`);
        if (item) { item.classList.add('ok'); item.querySelector('.up-state').textContent = '完成'; }
      });
      $('#upload-fill').style.width = '100%';
      $('#upload-title').textContent = `上传完成 (${data.nodes.length}/${files.length})`;
      $('#upload-status').textContent = `成功上传 ${data.nodes.length} 个文件`;
      toast(`成功上传 ${data.nodes.length} 个文件`, 'success');
      await refreshAll();
      setTimeout(() => panel.classList.add('hidden'), 2200);
    } else {
      const msg = data?.error || `上传失败 (${xhr.status})`;
      $('#upload-title').textContent = '上传失败';
      $('#upload-status').textContent = msg;
      files.forEach((f) => {
        const item = list.querySelector(`[data-name="${CSS.escape(f.name)}"]`);
        if (item) { item.classList.add('fail'); item.querySelector('.up-state').textContent = '失败'; }
      });
      toast(msg, 'error');
    }
  };

  xhr.onerror = () => {
    $('#upload-status').textContent = '网络错误，上传失败';
    toast('上传失败，请检查网络', 'error');
  };

  xhr.send(form);
}

$('#upload-collapse').addEventListener('click', () => {
  $('#upload-panel').classList.toggle('hidden');
});

/* 拖拽上传 */
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  dragDepth += 1;
  $('#drop-overlay').classList.remove('hidden');
});
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth -= 1;
  if (dragDepth <= 0) { dragDepth = 0; $('#drop-overlay').classList.add('hidden'); }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').classList.add('hidden');
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) uploadFiles(files);
});

/* ================= 搜索 ================= */

let searchTimer = null;
$('#search-input').addEventListener('input', (e) => {
  const value = e.target.value.trim();
  $('#search-clear').classList.toggle('hidden', !value);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    if (!value) {
      if (state.view === 'search') {
        state.view = 'files';
        setActiveNav('files');
        await loadNodes();
      }
      return;
    }
    state.view = 'search';
    state.lastQuery = value;
    setActiveNav(null);
    await loadNodes();
  }, 260);
});

$('#search-clear').addEventListener('click', async () => {
  $('#search-input').value = '';
  $('#search-clear').classList.add('hidden');
  state.view = 'files';
  state.lastQuery = '';
  setActiveNav('files');
  await loadNodes();
});

/* ================= 其他控件 ================= */

const isMobile = () => window.matchMedia('(max-width: 820px)').matches;

/** 小屏下侧栏默认收起，展开时加遮罩 */
function syncSidebar() {
  const sidebar = $('#sidebar');
  const mask = $('#sidebar-mask');
  if (isMobile()) {
    if (!sidebar.classList.contains('mobile-open')) {
      sidebar.classList.add('collapsed');
      mask.classList.add('hidden');
    }
  } else {
    sidebar.classList.remove('mobile-open');
    mask.classList.add('hidden');
  }
}

function toggleSidebar() {
  const sidebar = $('#sidebar');
  const mask = $('#sidebar-mask');
  if (isMobile()) {
    const open = sidebar.classList.toggle('mobile-open');
    sidebar.classList.toggle('collapsed', !open);
    mask.classList.toggle('hidden', !open);
  } else {
    sidebar.classList.toggle('collapsed');
  }
}

$('#btn-sidebar').addEventListener('click', toggleSidebar);
$('#sidebar-mask').addEventListener('click', () => {
  $('#sidebar').classList.remove('mobile-open', 'collapsed');
  $('#sidebar-mask').classList.add('hidden');
});
window.addEventListener('resize', syncSidebar);
syncSidebar();

/** 小屏下点击目录/导航后自动收起侧栏 */
function closeSidebarOnMobile() {
  if (!isMobile()) return;
  $('#sidebar').classList.remove('mobile-open', 'collapsed');
  $('#sidebar-mask').classList.add('hidden');
}

$('#btn-view').addEventListener('click', () => {
  state.mode = state.mode === 'list' ? 'grid' : 'list';
  $('#btn-view').textContent = state.mode === 'list' ? '▦' : '☰';
  renderNodes();
});

$('#btn-refresh').addEventListener('click', async () => {
  await refreshAll();
  toast('已刷新');
});

$('#sort-select').addEventListener('change', (e) => {
  state.sort = e.target.value;
  loadNodes();
});

$('#btn-new-root-folder').addEventListener('click', () => openNewFolderDialog(state.view === 'files' ? state.folderId : null));

$('#btn-user').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#user-dropdown').classList.toggle('open');
});

$('#dd-profile').addEventListener('click', () => openProfileDialog());
$('#dd-shares').addEventListener('click', () => {
  state.view = 'shared';
  setActiveNav('shared');
  $('#user-dropdown').classList.remove('open');
  loadNodes();
});
$('#dd-trash').addEventListener('click', () => {
  state.view = 'trash';
  setActiveNav('trash');
  $('#user-dropdown').classList.remove('open');
  loadNodes();
});

async function openProfileDialog() {
  const user = state.user;
  const src = avatarSrc(user);
  const initial = (user.displayName || user.username || '?').slice(0, 1).toUpperCase();
  const avatarInner = src
    ? `<img src="${src}" alt="头像" />`
    : escapeHtml(initial);
  openModal({
    title: '账号设置',
    body: `
      <div class="avatar-editor">
        <div class="avatar-editor-preview" id="profile-avatar-preview">${avatarInner}</div>
        <div class="avatar-editor-actions">
          <label class="btn-secondary btn-file">
            选择头像
            <input id="profile-avatar-input" type="file" accept="image/jpeg,image/png,image/gif,image/webp,image/bmp" />
          </label>
          <button class="btn-link" id="profile-avatar-remove" type="button">移除头像</button>
          <p class="hint">支持 JPG / PNG / GIF / WebP / BMP，最大 2MB</p>
        </div>
      </div>
      <label class="field">
        <span class="field-label">昵称</span>
        <input id="profile-name" type="text" value="${escapeHtml(user.displayName || '')}" />
      </label>
      <label class="field">
        <span class="field-label">存储空间</span>
        <p class="hint">已用 ${formatBytes(user.used)} / 共 ${formatBytes(user.quota)}（配额由管理员统一设定）</p>
      </label>
      <div style="height:1px;background:#e3e8ee;margin:18px 0"></div>
      <p class="modal-note">修改密码</p>
      <label class="field">
        <span class="field-label">原密码</span>
        <input id="profile-old-pw" type="password" autocomplete="current-password" />
      </label>
      <label class="field">
        <span class="field-label">新密码</span>
        <input id="profile-new-pw" type="password" autocomplete="new-password" placeholder="至少 6 位" />
      </label>
      <p class="modal-error" id="profile-error"></p>`,
    footer: `<button class="btn-secondary" data-act="cancel">取消</button>
             <button class="btn-primary" data-act="ok">保存设置</button>`,
  });

  // 头像选择：本地即时预览，真正上传在点“保存设置”时一起提交
  let pendingAvatar = null;
  let removeAvatar = false;
  const preview = $('#profile-avatar-preview');
  $('#profile-avatar-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    pendingAvatar = file;
    removeAvatar = false;
    const reader = new FileReader();
    reader.onload = () => { preview.innerHTML = `<img src="${reader.result}" alt="头像预览" />`; };
    reader.readAsDataURL(file);
  });
  $('#profile-avatar-remove').addEventListener('click', () => {
    pendingAvatar = null;
    removeAvatar = true;
    preview.textContent = initial;
    $('#profile-avatar-input').value = '';
  });

  $('#modal-foot [data-act="ok"]').onclick = async () => {
    const errorEl = $('#profile-error');
    errorEl.textContent = '';
    try {
      const displayName = $('#profile-name').value.trim();
      const oldPassword = $('#profile-old-pw').value;
      const newPassword = $('#profile-new-pw').value;

      const data = await api('/auth/me', { method: 'PATCH', body: { displayName } });
      state.user = data.user;

      // 头像变更单独提交（multipart）
      if (pendingAvatar) {
        const form = new FormData();
        form.append('avatar', pendingAvatar);
        const r = await api('/auth/avatar', { method: 'POST', body: form });
        state.user = r.user;
      } else if (removeAvatar) {
        const r = await api('/auth/avatar', { method: 'DELETE' });
        state.user = r.user;
      }

      if (oldPassword || newPassword) {
        await api('/auth/password', { method: 'POST', body: { oldPassword, newPassword } });
      }
      closeModal();
      toast('设置已保存', 'success');
      enterApp();
    } catch (err) { errorEl.textContent = err.message; }
  };
}

/* 双击进入文件夹 */
$('#file-list').addEventListener('dblclick', async (e) => {
  const row = e.target.closest('[data-id]');
  if (!row) return;
  const node = state.nodes.find((n) => n.id === row.dataset.id);
  if (node) await enterFolder(node);
});

$('#file-grid').addEventListener('dblclick', async (e) => {
  const card = e.target.closest('[data-id]');
  if (!card) return;
  const node = state.nodes.find((n) => n.id === card.dataset.id);
  if (node) await enterFolder(node);
});

/* 单击文件夹也可进入（列表视图） */
$('#file-list').addEventListener('click', (e) => {
  const icon = e.target.closest('.file-icon');
  if (!icon) return;
  const row = icon.closest('[data-id]');
  if (!row) return;
  const node = state.nodes.find((n) => n.id === row.dataset.id);
  if (node?.type === 'folder') enterFolder(node);
});

/* ================= 启动 ================= */

(async function init() {
  await loadRegistrationState();
  try {
    const data = await api('/auth/me');
    state.user = data.user;
    enterApp();
  } catch {
    authScreen.classList.remove('hidden');
    setAuthMode('login');
  }
})();

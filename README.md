# 个人云盘 · Personal Cloud Drive

一个类 Nextcloud 的自托管个人云盘系统。Node.js + Express 后端，零构建步骤的原生前端，数据与文件全部落在本地磁盘。

## 快速开始

```bash
npm install
npm start
```

打开 http://localhost:3000 ，注册一个账号即可使用。默认端口 3000，可用环境变量覆盖：

```bash
PORT=8080 npm start
```

## 内网访问

服务默认绑定 `0.0.0.0`，启动时会打印所有可用的内网地址：

```
  个人云盘已启动
  ➜  本机访问: http://localhost:3000
  ➜  内网访问:
       http://192.168.x.x:3000   (WLAN，以启动时打印的地址为准)
  ➜  数据目录: D:\...\data
```

同一局域网内的手机、平板、其它电脑直接访问该地址即可，无需安装客户端。

### Windows 防火墙

Windows 防火墙按**可执行文件完整路径**匹配程序规则。若启动服务所用的 node.exe 没有入站放行规则，其它设备会连不上（表现为连接超时）。

本项目通过 `scripts/launch.js` 启动器解决：它会自动从 `scripts/firewall-nodes.json` 中挑选一个**已被防火墙入站放行**的 node 运行时来拉起服务，从而免去手动配置防火墙。

```bash
npm start        # 自动挑选已放行的运行时（推荐）
npm run start:local   # 强制用当前 node（仅本机可用，除非该 node 已放行）
```

刷新放行列表（需管理员）：

```
右键 scripts\refresh-firewall-nodes.cmd -> 以管理员身份运行
```

也可以用环境变量显式指定：

```bash
NODE_FIREWALL_ALLOWED="C:\path\to\node.exe" npm start
```

> **注意**：若当前网络被 Windows 归类为「公用网络」，请确保防火墙规则包含 `Public` profile。
> 本项目未采用「放行所有来源」的宽泛规则，而是复用按程序精确匹配的既有规则，避免把个人云盘暴露到公网。

## 注册开关

默认采用「**首个账号开放、之后自动关闭**」的策略：数据库里没有任何用户时允许注册，创建第一个账号后公开注册自动关闭，别人无法再自行注册。注册入口在关闭时会对前端隐藏/置灰。

需要显式控制时使用环境变量 `ALLOW_REGISTER`：

```bash
ALLOW_REGISTER=0 npm start   # 完全关闭注册（即使还没有任何账号，也只能由你手动造号）
ALLOW_REGISTER=1 npm start   # 始终开放注册（多用户共用时使用）
```

> 建议：自己注册完第一个账号后，用 `ALLOW_REGISTER=0` 启动，彻底杜绝他人注册。
> 启动日志会打印当前注册状态，便于确认。

## 桌面一键启动

```bash
npm run desktop
```

会在桌面创建启动/停止/卸载入口：

| 桌面图标 | 作用 |
| --- | --- |
| **云盘①一键启动.bat** | 启动服务（若已在运行则直接复用），随后用默认浏览器打开 |
| **云盘②一键停止.bat** | 停止服务 |
| **云盘③一键卸载.bat** | 打开卸载向导（交互式，见「卸载」章节） |

双击**云盘①一键启动**即可使用：脚本会自动定位已放行防火墙的 node 运行时，以最小化窗口拉起服务，浏览器自动打开 http://localhost:3000。

> 请认准带圈数字序号的 `.bat` 图标。旧版 `.lnk`（空白纸张）和 `.vbs` 均无效，原因见「实现说明」；`npm run desktop:remove` 可尝试清理，`--remove` 删不掉的被锁定文件需在资源管理器中手动删除。

其它命令：

```bash
npm run status              # 查询服务是否在运行
npm run stop                # 停止服务
npm run uninstall           # 交互式卸载（同桌面③图标）
npm run desktop:remove      # 删除桌面快捷方式
npm run desktop:autostart   # 同时创建开机自启项（写入系统启动目录）
```

### 实现说明

- **桌面入口（当前方案）**：桌面上放两个 `.bat` 批处理（`云盘①一键启动.bat` / `云盘②一键停止.bat`），由 `scripts/install-shortcut.js` 生成。内容纯 ASCII、CRLF、无 BOM；项目路径内联写死，node 运行时按「已放行固定 hash → 其它沙箱 node → PATH」顺序查找（用户名用 `%LOCALAPPDATA%` 避开非 ASCII），用 `start "" /min` 最小化窗口拉起 `desktop-launcher.js`。
- **为什么弃用 `.lnk`**：本环境 COM 实例化被安全策略拦截，无法用系统标准方式创建快捷方式；自写的 `.lnk`（`scripts/shortcut.js`）虽结构自洽但 ID List 不符合 Windows Shell 规范，系统显示为空白纸张图标、双击无反应。自写解析器验证通过 ≠ 系统认可。
- **为什么弃用 `.vbs`**：本机 `.vbs` 文件关联被第三方编辑器（TRAE / 万能文本编辑器 / Markdown 编辑器）抢占，双击弹出「需要获取以下应用打开此 .vbs 文件」而非执行脚本。`.bat` 关联到命令解释器，最稳定，双击必定执行。
- **早期脚本**：`scripts/desktop-launcher.vbs` 及 `scripts/shortcut.js` 保留作历史参考，不再用于桌面入口。
- **运行时清单**：`scripts/firewall-nodes.json` 记录已获防火墙放行的 node 路径，bat 从中提取固定 hash 优先匹配；`scripts/firewall-nodes.txt`（UTF-16LE）保留供旧 VBS 链路使用。
- **防重复启动**：启动前先探测 3000 端口，服务已在跑时直接打开浏览器，不会产生第二个实例。PID 记录在 `data/server.pid`，日志在 `data/server.log`。
- **桌面路径**：Windows 支持把桌面重定向到其它磁盘（本机为 `D:\Desktop`），因此路径从 `scripts/paths.json` 读取，探测失败时回退到盘符扫描，**不能**简单用 `os.homedir() + 'Desktop'`。

验证：

```bash
npm run test:desktop    # 21 项：快捷方式格式、解析、VBS 校验、启停循环与幂等性
```

## 卸载

三种方式任选其一，效果一致（交互式卸载向导）：

| 方式 | 适用场景 |
| --- | --- |
| 双击桌面 **云盘③一键卸载.bat** | 日常最常用，路径已内联 |
| 在项目目录运行 `npm run uninstall` | 开发环境 |
| 双击独立卸载包里的 **卸载.bat** | 桌面图标丢失 / 未打包过入口时（`data/releases/personal-cloud-drive-uninstall.zip`，解压后按提示拖入安装文件夹） |

卸载向导分四步，**数据与程序默认都保留**，只清理入口，随时可 `npm start` 找回：

1. **停止服务** —— 按 PID 文件与端口探测结束进程树；
2. **清理入口** —— 删除桌面 ①启动 / ②停止 / ③卸载 图标、历史遗留 `.lnk` / `.vbs`、开机自启项；
3. **（可选）删除数据** —— 默认否；需键入「删除数据」确认，默认先把 `data/` 备份到安装目录同级 `personal-cloud-drive-data-backup-<时间戳>/`；
4. **（可选）删除程序文件夹** —— 默认否；需键入「删除程序」确认，数据仍在时会先自动备份，再删除整个安装目录（含 `node_modules`）。

```bash
npm run uninstall                 # 交互式卸载
node scripts/uninstall.js --dry-run   # 只看卸载计划，不做任何修改
npm run package:uninstall         # 重新打包独立卸载包（data/releases/personal-cloud-drive-uninstall.zip）
npm run test:uninstall            # 卸载逻辑沙箱验证（不触碰真实数据）
```

命令行参数：`--dry-run`（只看计划）、`--root <目录>`（指定安装位置）、`--remove-data` / `--remove-app`（跳过询问）、`--keep-data` / `--keep-app`（强制保留）、`--no-backup`（删数据不备份，危险）。

> 防火墙无需清理：局域网访问复用的是 node 运行时已有的放行规则，卸载不会新增或修改防火墙规则。数据删除属不可逆操作，向导要求键入确认短语且默认先备份；只要第 3 步选了保留，账号与文件就不会丢。

## 功能

| 模块 | 说明 |
| --- | --- |
| 账号 | 用户名 + 密码注册登录，scrypt 加盐哈希，HttpOnly Cookie 会话（30 天） |
| 头像 | 在「账号设置」里上传 / 移除头像（JPG/PNG/GIF/WebP/BMP，≤2MB），顶栏实时显示；未设置时显示昵称首字母 |
| 文件浏览 | 侧边栏目录树、面包屑导航、列表 / 网格双视图、三种排序 |
| 上传 | 点选或拖拽上传，单次最多 50 个文件、单文件上限 500MB，带实时进度 |
| 下载 | 单文件下载；图片 / 视频 / 音频 / PDF / 文本在线预览 |
| 整理 | 新建文件夹、重命名、移动、复制（文件夹递归复制，同名自动改名） |
| 回收站 | 删除进回收站、还原、彻底删除、清空回收站 |
| 搜索 | 按文件名实时搜索，跨目录 |
| 收藏 | 一键收藏 / 取消收藏，收藏夹独立视图 |
| 分享 | 生成分享链接：可选访问口令（支持随机生成），有效期支持**永久 / 限时（预设或自定义到期时间）/ 一次性（首次下载后失效）**；生成后自动把「链接 + 口令 + 有效期」分享文本复制到剪贴板，分享列表可再次复制文本或链接；独立分享落地页，无需登录即可下载 |
| 容量 | 实时统计已用空间与配额；管理员可在界面中修改任意用户配额，普通用户不可自行修改 |
| 多用户 | 每个用户数据完全隔离，跨用户访问一律拒绝；公开注册默认创号后自动关闭 |
| 管理员 | 首个注册账号自动成为管理员，侧栏出现「用户管理」；可查看所有账号信息、用量统计并修改存储配额 |

### 管理员功能

- 第一个注册的账号自动成为管理员；已有数据会把最早注册的账号迁移为管理员。
- 管理员登录后，侧栏出现 **用户管理**，可：
  - 查看所有用户的用户名、昵称、角色、注册时间、已用空间、文件/目录/分享/回收站数量；
  - 查看单个用户的详细信息；
  - 直接修改任意用户的存储配额（单位 GB，0 表示禁止继续上传）。
- 管理接口均需管理员会话；普通用户访问返回 `403`，且不泄露密码哈希、盐或会话 token。
- 接口：`GET /api/admin/users`、`GET /api/admin/users/:id`、`PATCH /api/admin/users/:id/quota`。

## 目录结构

```
├── server.js          # 入口：Express 装配、静态资源、错误处理
├── src/
│   ├── util.js        # 路径常量、密码哈希、名称净化、MIME 推断
│   ├── db.js          # JSON 单文件数据层（原子落盘）+ 节点/分享/会话模型
│   └── routes.js      # 全部 REST 接口
├── public/
│   ├── index.html     # 主应用（登录 + 文件管理器）
│   ├── share.html     # 分享落地页
│   ├── app.js         # 前端逻辑（原生 ES Module）
│   └── styles.css     # 样式
├── scripts/
│   ├── runtime.js         # 共享：运行时选择、路径常量、日志
│   ├── launch.js          # 命令行启动器
│   ├── desktop-launcher.js # 桌面启动器（start/stop/status）
│   ├── desktop-launcher.vbs # 无窗口启动包装
│   ├── shortcut.js        # .lnk 二进制生成（MS-SHLLINK）
│   ├── install-shortcut.js # 桌面快捷方式安装/卸载
│   ├── parse-lnk.js       # .lnk 解析器（用于验证）
│   ├── export-allowed-nodes.js # 导出已放行运行时清单
│   ├── firewall-nodes.json       # 已放行的 node 路径清单（JSON）
│   ├── firewall-nodes.txt        # 同上，纯文本 UTF-16LE，供 VBS 读取
│   ├── paths.json         # 桌面 / 启动目录路径
│   ├── test-shortcut.js   # 快捷方式格式自检
│   ├── test-vbs.js        # VBS 静态校验
│   ├── test-vbs-logic.js  # VBS 运行时选择逻辑模拟
│   ├── test-desktop.js    # 桌面功能统一验证（22 项）
│   └── refresh-firewall-nodes.cmd  # 刷新清单（需管理员）
├── test/
│   ├── e2e.js         # 接口端到端测试（58 项断言）
│   └── ui.js          # 浏览器渲染验证（Playwright，产出截图）
└── data/              # 运行时生成：db.json 元数据 + blobs/ 文件内容
```

## API 速览

所有 `/api/*` 接口（除公开分享外）都需要登录态 Cookie。

```
POST   /api/auth/register        注册（受注册开关约束）
POST   /api/auth/login           登录
POST   /api/auth/logout          登出
GET    /api/auth/registration    查询注册是否开放（公开）
GET    /api/auth/me              当前用户
PATCH  /api/auth/me              改昵称（配额不可自助修改）
POST   /api/auth/avatar          上传/更换头像（multipart，字段 avatar，≤2MB）
DELETE /api/auth/avatar          移除头像
GET    /api/avatar/:userId       读取头像图片（公开）
POST   /api/auth/password        改密码

GET    /api/admin/users          所有用户（仅管理员）
GET    /api/admin/users/:id      指定用户详情（仅管理员）
PATCH  /api/admin/users/:id/quota 修改配额，body { quota: 字节数 }（仅管理员）

GET    /api/files/list           列目录（?parentId=&sort=&order=&trash=1）
GET    /api/files/tree           目录树
GET    /api/files/path           面包屑（?id=）
GET    /api/files/search         搜索（?q=）
GET    /api/files/favorites      收藏列表

POST   /api/folders              新建文件夹
PATCH  /api/nodes/:id            重命名 / 移动 / 收藏
POST   /api/nodes/:id/copy       复制
POST   /api/nodes/:id/move       移动
POST   /api/nodes/:id/trash      移入回收站
POST   /api/nodes/:id/restore    还原
POST   /api/nodes/:id/delete-permanent  彻底删除
POST   /api/trash/empty          清空回收站

POST   /api/files/upload         上传（multipart，字段 files）
GET    /api/nodes/:id/download    下载（?inline=1 内联）
GET    /api/nodes/:id/preview     文本预览

POST   /api/shares               创建分享，body: { nodeId, password?, expireMode: 'permanent'|'timed'|'once', expireAt? }
                                 （expireMode 省略时兼容旧参数 expireDays；timed 需 expireAt 毫秒时间戳或 expireDays）
GET    /api/shares               我的分享（含 mode / password / usedAt，仅供所有者生成分享文本）
DELETE /api/shares/:id           删除分享

GET    /api/public/:token        分享元信息（needsPassword / mode / expireAt；过期或已用返回 410）
POST   /api/public/:token/verify 校验访问口令（错误 401，过期/已用 410）
GET    /api/public/:token/download 公开下载（一次性链接校验通过后消耗，再次访问返回 410）

GET    /api/stats                容量与统计
```

## 安全设计

- 密码用 `scrypt` 加盐哈希存储，比对使用 `timingSafeEqual` 防时序攻击
- 会话 token 存在服务端 HttpOnly Cookie，前端 JS 读不到
- 所有文件操作按 `owner_id` 校验归属，跨用户访问返回 404
- 文件名入库前净化路径分隔符与控制字符，blob 以随机 ID 落盘，物理路径与用户输入完全解耦
- 复制/删除文件夹时递归处理整棵子树，并同步清理失效分享
- 上传前校验配额，超限直接拒绝并清理临时文件
- 头像以**文件头魔数**识别真实类型（不只信扩展名 / Content-Type），拒绝伪装成图片的脚本；头像文件名由服务端按 userId 生成，不接受用户输入拼接路径

## 测试

```bash
node test/e2e.js         # 98 项接口断言（含头像、管理员、分享永久/限时/一次性/口令）
node test/ui.js          # Playwright 渲染验证，截图输出到 screenshots/
node test/ui-avatar.js   # 头像与搜索的浏览器端验证（需在开放注册的服务上跑）
node scripts/test-uninstall.js   # 37 项卸载验证（沙箱进行，不触碰真实数据）
```

UI 测试需要本地服务已在 3000 端口运行。

## 部署

服务监听 `PORT` 环境变量并绑定 `0.0.0.0`，可直接作为容器或云主机服务运行：

```bash
PORT=3000 node server.js
```

监听地址可通过 `HOST` 覆盖：

| HOST | 效果 |
| --- | --- |
| `0.0.0.0`（默认） | 允许内网访问 |
| `127.0.0.1` | 仅本机访问 |

Linux / Docker 环境直接 `node server.js` 即可；Windows 环境建议用 `npm start`（走启动器，自动处理防火墙放行）。

数据目录为项目下的 `data/`，备份时同时备份 `db.json` 和 `blobs/` 即可。

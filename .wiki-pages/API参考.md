# API 参考

所有 `/api/*` 接口（除公开分享与头像读取外）都需要登录态 Cookie（`pcd_session`，HttpOnly）。

错误响应统一为 `{ "error": "说明文字" }`，状态码：

| 状态码 | 含义 |
| --- | --- |
| `200` / `201` | 成功 |
| `400` | 参数错误 / 配额超限 / 类型不允许 |
| `401` | 未登录 |
| `403` | 无权限（如普通用户访问管理接口） |
| `404` | 资源不存在，或不属于当前用户（不区分两种情况） |
| `409` | 冲突（如用户名已存在） |
| `410` | 分享链接已过期或一次性链接已被使用 |

## 认证

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/auth/register` | 注册。body `{ username, password, displayName? }`，受注册开关约束 |
| `POST` | `/api/auth/login` | 登录。body `{ username, password }` |
| `POST` | `/api/auth/logout` | 登出，清除会话 |
| `GET` | `/api/auth/registration` | 查询注册是否开放（**公开**） |
| `GET` | `/api/auth/me` | 当前用户信息（含配额、已用空间、头像、是否管理员） |
| `PATCH` | `/api/auth/me` | 改昵称。body `{ displayName }`（配额不可自助修改） |
| `POST` | `/api/auth/password` | 改密码。body `{ oldPassword, newPassword }` |

## 头像

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/auth/avatar` | 上传 / 更换头像。`multipart/form-data`，字段名 `avatar`，≤2MB |
| `DELETE` | `/api/auth/avatar` | 移除头像 |
| `GET` | `/api/avatar/:userId` | 读取头像图片（**公开**，头像本身不敏感） |

支持类型：JPG / PNG / GIF / WebP / BMP。服务端按**文件头魔数**识别真实类型，伪装成图片的脚本会被拒绝。

## 管理员

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/admin/users` | 所有用户及其用量统计 |
| `GET` | `/api/admin/users/:id` | 指定用户详情 |
| `PATCH` | `/api/admin/users/:id/quota` | 修改配额，body `{ "quota": 字节数 }`（0 = 禁止上传） |

均需管理员会话，普通用户返回 `403`。

## 文件与目录

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/files/list` | 列目录。`?parentId=&sort=&order=&trash=1` |
| `GET` | `/api/files/tree` | 目录树 |
| `GET` | `/api/files/path` | 面包屑。`?id=` |
| `GET` | `/api/files/search` | 搜索。`?q=`（按文件名，跨目录） |
| `GET` | `/api/files/favorites` | 收藏列表 |
| `POST` | `/api/folders` | 新建文件夹 |
| `PATCH` | `/api/nodes/:id` | 重命名 / 移动 / 收藏。body `{ name?, parentId?, favorite? }` |
| `POST` | `/api/nodes/:id/copy` | 复制（文件夹递归，同名自动改名） |
| `POST` | `/api/nodes/:id/move` | 移动 |
| `POST` | `/api/nodes/:id/trash` | 移入回收站 |
| `POST` | `/api/nodes/:id/restore` | 还原 |
| `POST` | `/api/nodes/:id/delete-permanent` | 彻底删除 |
| `POST` | `/api/trash/empty` | 清空回收站 |

## 上传与下载

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/files/upload` | 上传。`multipart/form-data`，字段名 `files`，最多 50 个，单文件 ≤500MB |
| `GET` | `/api/nodes/:id/download` | 下载。`?inline=1` 内联（用于预览） |
| `GET` | `/api/nodes/:id/preview` | 文本预览 |

## 分享

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/shares` | 创建分享。body `{ nodeId, password?, expireMode?, expireAt? }`；`expireMode` 为 `permanent` / `timed` / `once`，兼容旧 `expireDays` |
| `GET` | `/api/shares` | 我的分享列表（含 `mode`、`usedAt`，并回传本人设置的 `password` 供生成分享文本） |
| `DELETE` | `/api/shares/:id` | 删除分享 |
| `GET` | `/api/public/:token` | 分享元信息（**公开**，含 `mode`、`expireAt`、`needsPassword`） |
| `POST` | `/api/public/:token/verify` | 校验访问口令（**公开**），通过后下发 `pcd_share` HttpOnly Cookie |
| `GET` | `/api/public/:token/download` | 公开下载（**公开**）；一次性链接在首次成功下载时消耗 |

过期或一次性已使用的链接在这三个公开接口均返回 `410`。分享链接以 `location.origin` 为前缀生成，内网访客自动获得内网地址。

## 统计

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/stats` | 容量与统计（已用空间、配额、各类数量） |

import express from 'express';
import path from 'node:path';
import fs from 'node:fs';

// Windows 上 stdout/stderr 重定向到文件时默认使用 ANSI 代码页（GBK），
// 会让中文日志变成乱码。显式切到 UTF-8，保证日志文件可读。
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.setDefaultEncoding === 'function') {
    stream.setDefaultEncoding('utf8');
  }
}

import { PUBLIC_DIR, listLanAddresses, registerFlagOverride } from './src/util.js';
import * as store from './src/db.js';
import apiRouter from './src/routes.js';

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// 基础安全响应头
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use('/api', apiRouter);

// 静态资源
app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: '1h' }));

// 分享页与单页应用回退
app.get('/s/:token', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'share.html'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// 统一错误处理
app.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: '文件超过大小限制' });
    return;
  }
  if (err?.code === 'LIMIT_FILE_COUNT') {
    res.status(400).json({ error: '一次最多上传 50 个文件' });
    return;
  }
  console.error('[server]', err);
  res.status(500).json({ error: '服务器内部错误' });
});

store.load();
store.sweepSessions();
setInterval(() => store.sweepSessions(), 3600 * 1000).unref();

const port = Number(process.env.PORT) || 3000;
// HOST 可设为 127.0.0.1 仅本机访问，或 0.0.0.0 允许内网访问（默认）
const host = process.env.HOST || '0.0.0.0';
const server = app.listen(port, host, () => {
  const lan = listLanAddresses();
  console.log(`\n  个人云盘已启动`);
  console.log(`  ➜  本机访问: http://localhost:${port}`);
  if (host === '0.0.0.0' && lan.length) {
    console.log(`  ➜  内网访问:`);
    for (const { name, address } of lan) {
      console.log(`       http://${address}:${port}   (${name})`);
    }
  } else if (host !== '0.0.0.0') {
    console.log(`  ➜  监听地址: ${host}（仅限本机/指定地址）`);
  }
  console.log(`  ➜  数据目录: ${path.join(process.cwd(), 'data')}`);
  const override = registerFlagOverride();
  const open = override === null ? store.db.users.size === 0 : override;
  if (open) {
    console.log(`  ➜  注册状态: 开放${override === null ? '（首个账号可用，创号后自动关闭）' : ''}`);
  } else {
    console.log(`  ➜  注册状态: 已关闭（仅可登录已有账号）`);
  }
  console.log('');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    store.flush();
    server.close(() => process.exit(0));
  });
}

process.on('exit', () => {
  try { store.flush(); } catch { /* 退出阶段忽略 */ }
});

import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DIST_DIR, PORT } from './config.js';
import postsRouter from './routes/posts.js';
import categoriesRouter from './routes/categories.js';
import appearanceRouter from './routes/appearance.js';
import mediaRouter from './routes/media.js';
import opsRouter, { cleanupPreviewServer } from './routes/ops.js';

const shouldOpen = process.argv.includes('--open') && !process.env.STUDIO_NO_OPEN;

function findEdgeExecutable() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LocalAppData || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function openStudioWindow(url) {
  const edge = findEdgeExecutable();
  if (edge) {
    const child = spawn(edge, [`--app=${url}`, '--window-size=1360,860'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    return;
  }
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  }
}

const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'ceres-blog-studio', port: PORT });
});

app.use('/api', postsRouter);
app.use('/api', categoriesRouter);
app.use('/api', appearanceRouter);
app.use('/api', mediaRouter);
app.use('/api', opsRouter);

app.post('/api/shutdown', async (req, res) => {
  res.json({ ok: true });
  await cleanupPreviewServer();
  setTimeout(() => process.exit(0), 200);
});

// Serve built frontend static assets
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      const idx = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(idx)) return res.sendFile(idx);
    }
    next();
  });
}

// Error handler
app.use((err, req, res, _next) => {
  const status = err.status || 500;
  res.status(status).json({ error: err.message || '服务器内部错误' });
});

const server = app.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`\n  Ceres Blog Studio 已启动：${url}\n  按 Ctrl+C 停止服务。\n`);
  if (shouldOpen) {
    openStudioWindow(url);
  }
});

server.on('error', async err => {
  if (err.code === 'EADDRINUSE' && shouldOpen) {
    const url = `http://127.0.0.1:${PORT}`;
    try {
      const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      const j = await r.json();
      if (j && j.app === 'ceres-blog-studio') {
        console.log(`检测到 Ceres Blog Studio 已在运行，直接打开窗口：${url}`);
        openStudioWindow(url);
        process.exit(0);
      }
    } catch {}
  }
  console.error(`启动失败：${err.message}`);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanupPreviewServer();
    server.close(() => process.exit(0));
  });
}

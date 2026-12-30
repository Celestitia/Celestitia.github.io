import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BLOG_ROOT, PREVIEW_PORT, createHttpError, safeResolve } from '../config.js';
import { exists } from '../utils/trash.js';

const router = express.Router();

// ============================================================
// Preview Server Management (hexo server)
// ============================================================
let previewProc = null;
let previewLogs = [];
const MAX_PREVIEW_LOGS = 200;

function pushPreviewLog(text) {
  const lines = String(text).split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    previewLogs.push({ ts: new Date().toISOString(), text: line });
  }
  if (previewLogs.length > MAX_PREVIEW_LOGS) {
    previewLogs = previewLogs.slice(-MAX_PREVIEW_LOGS);
  }
}

function killProcessTree(pid) {
  return new Promise(resolve => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      killer.on('close', () => resolve());
      killer.on('error', () => resolve());
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try { process.kill(pid, 'SIGTERM'); } catch {}
      }
      resolve();
    }
  });
}

export async function cleanupPreviewServer() {
  if (previewProc && previewProc.pid) {
    const pid = previewProc.pid;
    previewProc = null;
    await killProcessTree(pid);
  }
}

router.get('/ops/preview/status', (req, res) => {
  res.json({
    running: Boolean(previewProc && !previewProc.killed),
    pid: previewProc?.pid || null,
    url: `http://localhost:${PREVIEW_PORT}`,
    logs: previewLogs.slice(-80)
  });
});

router.post('/ops/preview/start', (req, res) => {
  if (previewProc && !previewProc.killed) {
    return res.json({
      running: true,
      pid: previewProc.pid,
      url: `http://localhost:${PREVIEW_PORT}`,
      logs: previewLogs.slice(-80)
    });
  }

  previewLogs = [];
  pushPreviewLog(`正在启动 Hexo 本地预览（端口 ${PREVIEW_PORT}）...`);
  const proc = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', `npx hexo server -p ${PREVIEW_PORT}`], {
        cwd: BLOG_ROOT,
        windowsHide: true
      })
    : spawn('npx', ['hexo', 'server', '-p', String(PREVIEW_PORT)], {
        cwd: BLOG_ROOT,
        detached: true
      });

  previewProc = proc;
  proc.stdout.on('data', d => pushPreviewLog(d.toString()));
  proc.stderr.on('data', d => pushPreviewLog(d.toString()));
  proc.on('exit', code => {
    pushPreviewLog(`Hexo 预览服务已退出（code ${code ?? 0}）。`);
    if (previewProc === proc) previewProc = null;
  });
  proc.on('error', err => {
    pushPreviewLog(`启动失败：${err.message}`);
    if (previewProc === proc) previewProc = null;
  });

  res.json({
    running: true,
    pid: proc.pid,
    url: `http://localhost:${PREVIEW_PORT}`,
    logs: previewLogs
  });
});

router.post('/ops/preview/stop', async (req, res) => {
  await cleanupPreviewServer();
  pushPreviewLog('Hexo 预览服务已手动停止。');
  res.json({
    running: false,
    pid: null,
    url: `http://localhost:${PREVIEW_PORT}`,
    logs: previewLogs.slice(-80)
  });
});

// ============================================================
// Git Status & Diff Helpers
// ============================================================
function runCommandCapture(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      FORCE_COLOR: '0',
      ...(opts.env || {})
    };
    const child = spawn(cmd, args, {
      cwd: BLOG_ROOT,
      env,
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

function suggestCommitMessage(files) {
  if (!files.length) return 'chore: update blog';
  const hasPosts = files.some(f => f.path.startsWith('source/_posts/'));
  const hasDrafts = files.some(f => f.path.startsWith('source/_drafts/'));
  const hasStudio = files.some(f => f.path.startsWith('studio/'));
  const hasImages = files.some(f => /\.(webp|png|jpe?g|gif)$/i.test(f.path));
  const hasConfig = files.some(f => f.path.startsWith('_config') || f.path.startsWith('source/_data/'));

  const parts = [];
  if (hasPosts) parts.push('posts');
  if (hasDrafts) parts.push('drafts');
  if (hasImages) parts.push('images');
  if (hasConfig) parts.push('config');
  if (hasStudio) parts.push('studio');
  return `${hasPosts ? 'content' : 'chore'}: update ${parts.join(', ') || 'blog'}`;
}

async function getGitSummary() {
  const [branchRes, statusRes, aheadRes] = await Promise.all([
    runCommandCapture('git', ['branch', '--show-current']),
    runCommandCapture('git', ['-c', 'core.quotepath=false', 'status', '--porcelain']),
    runCommandCapture('git', ['rev-list', '--count', '@{u}..HEAD'])
  ]);

  const branch = branchRes.stdout.trim() || 'source';
  const ahead = aheadRes.code === 0 ? Number(aheadRes.stdout.trim() || 0) : 0;
  const files = statusRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => ({
      status: line.slice(0, 2).trim() || 'M',
      path: line.slice(3).trim().replace(/^"(.*)"$/, '$1')
    }));

  return {
    branch,
    ahead,
    clean: files.length === 0,
    files,
    suggestedMessage: suggestCommitMessage(files)
  };
}

router.get('/ops/git/status', async (req, res, next) => {
  try {
    res.json(await getGitSummary());
  } catch (err) {
    next(err);
  }
});

router.get('/ops/git/diff', async (req, res, next) => {
  try {
    const relPath = String(req.query.path || '').trim();
    if (!relPath) throw createHttpError(400, '缺少文件路径');
    const absPath = safeResolve(BLOG_ROOT, relPath);
    const diffRes = await runCommandCapture('git', ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--', relPath]);
    let text = diffRes.stdout || '';

    if (!text.trim() && (await exists(absPath))) {
      const st = await fs.stat(absPath);
      if (st.isFile() && /\.(md|yml|yaml|js|json|styl|css|txt|bat|vue|html)$/i.test(relPath)) {
        const content = await fs.readFile(absPath, 'utf8');
        text = `[新文件预览]\n${content}`;
      } else {
        text = `[二进制或目录变更] ${relPath} (${st.size} bytes)`;
      }
    }

    if (text.length > 100000) {
      text = text.slice(0, 100000) + '\n\n... (内容过长，已截断)';
    }
    res.json({ path: relPath, diff: text || '（无文本差异，可能为二进制文件或仅权限变更）' });
  } catch (err) {
    next(err);
  }
});

// ============================================================
// Build / Sync / Deploy Pipeline with SSE Streaming
// ============================================================
const sseClients = new Set();
let currentTask = null;
let eventBuffer = [];
const MAX_EVENTS = 400;

function emitEvent(event) {
  const payload = { ...event, ts: new Date().toISOString() };
  eventBuffer.push(payload);
  if (eventBuffer.length > MAX_EVENTS) {
    eventBuffer = eventBuffer.slice(-MAX_EVENTS);
  }
  const chunk = `data: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    client.write(chunk);
  }
}

function runCommandStream(taskId, action, step, cmd, args) {
  return new Promise((resolve, reject) => {
    emitEvent({ type: 'log', taskId, action, step, text: `> ${cmd} ${args.join(' ')}` });
    const isWinCmd = process.platform === 'win32' && cmd === 'npx';
    const realCmd = isWinCmd ? 'cmd.exe' : cmd;
    const realArgs = isWinCmd ? ['/d', '/s', '/c', `npx ${args.join(' ')}`] : args;

    const child = spawn(realCmd, realArgs, {
      cwd: BLOG_ROOT,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', FORCE_COLOR: '0' },
      windowsHide: true
    });

    const handleData = chunk => {
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        if (line !== '') emitEvent({ type: 'log', taskId, action, step, text: line });
      }
    };
    child.stdout.on('data', handleData);
    child.stderr.on('data', handleData);
    child.on('error', err => reject(err));
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`步骤「${step}」执行失败（退出码 ${code}）`));
    });
  });
}

async function runSanityCheck(taskId, action) {
  const step = '产物校验';
  emitEvent({ type: 'step', taskId, action, step, text: '开始校验生成产物...' });
  const required = ['public/index.html', 'public/search.json', 'public/sitemap.xml', 'public/atom.xml'];
  for (const rel of required) {
    const abs = path.join(BLOG_ROOT, rel);
    if (!(await exists(abs))) {
      throw new Error(`产物缺失：${rel}`);
    }
  }
  const dbPath = path.join(BLOG_ROOT, 'db.json');
  if (await exists(dbPath)) {
    const db = JSON.parse(await fs.readFile(dbPath, 'utf8'));
    const assets = db?.models?.PostAsset || [];
    const bad = assets.filter(a => typeof a.slug === 'string' && (a.slug.includes('\\') || a.slug.includes('/')));
    if (bad.length > 0) {
      throw new Error(`检测到异常 PostAsset 路径：${bad.map(b => b.slug).join(', ')}`);
    }
    emitEvent({ type: 'log', taskId, action, step, text: `校验通过：核心文件齐全，PostAsset 共 ${assets.length} 条记录均正常。` });
  } else {
    emitEvent({ type: 'log', taskId, action, step, text: '校验通过：核心生成文件齐全。' });
  }
}

async function executePipeline(action, commitMessage) {
  const taskId = randomUUID();
  currentTask = { id: taskId, action, startedAt: new Date().toISOString() };
  eventBuffer = [];
  emitEvent({ type: 'start', taskId, action, step: action, text: `开始执行任务：${action}` });

  try {
    const runBuild = async () => {
      emitEvent({ type: 'step', taskId, action, step: '清理缓存', text: '正在执行 hexo clean...' });
      await runCommandStream(taskId, action, '清理缓存', 'npx', ['hexo', 'clean']);
      emitEvent({ type: 'step', taskId, action, step: '构建站点', text: '正在执行 hexo generate...' });
      await runCommandStream(taskId, action, '构建站点', 'npx', ['hexo', 'generate']);
      await runSanityCheck(taskId, action);
    };

    const runSyncSource = async () => {
      const summary = await getGitSummary();
      if (summary.branch !== 'source') {
        throw new Error(`当前 Git 分支为「${summary.branch}」，出于安全考虑仅允许从 source 分支推送源码。`);
      }
      if (!summary.clean) {
        const msg = String(commitMessage || '').trim() || summary.suggestedMessage;
        emitEvent({ type: 'step', taskId, action, step: '暂存改动', text: '正在执行 git add -A...' });
        await runCommandStream(taskId, action, '暂存改动', 'git', ['-c', 'core.quotepath=false', 'add', '-A']);
        emitEvent({ type: 'step', taskId, action, step: '提交源码', text: `提交信息：${msg}` });
        await runCommandStream(taskId, action, '提交源码', 'git', ['-c', 'core.quotepath=false', 'commit', '-m', msg]);
        emitEvent({ type: 'step', taskId, action, step: '推送源码', text: '正在推送到 origin/source...' });
        await runCommandStream(taskId, action, '推送源码', 'git', ['push', 'origin', 'source']);
      } else if (summary.ahead > 0) {
        emitEvent({ type: 'step', taskId, action, step: '推送源码', text: `检测到 ${summary.ahead} 个未推送提交，正在推送到 origin/source...` });
        await runCommandStream(taskId, action, '推送源码', 'git', ['push', 'origin', 'source']);
      } else {
        emitEvent({ type: 'log', taskId, action, step: '同步源码', text: '源码仓库已是最新状态，无需重复提交或推送。' });
      }
    };

    if (action === 'build') {
      await runBuild();
    } else if (action === 'sync-source') {
      await runSyncSource();
    } else if (action === 'full-deploy') {
      await runBuild();
      await runSyncSource();
      emitEvent({ type: 'step', taskId, action, step: '部署上线', text: '正在执行 hexo deploy...' });
      await runCommandStream(taskId, action, '部署上线', 'npx', ['hexo', 'deploy']);
    }

    emitEvent({ type: 'done', taskId, action, ok: true, text: '任务已全部完成！' });
  } catch (err) {
    emitEvent({ type: 'done', taskId, action, ok: false, text: `任务已中止：${err.message}` });
  } finally {
    currentTask = null;
  }
}

router.get('/ops/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  for (const evt of eventBuffer) {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  }
  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

router.get('/ops/status', (req, res) => {
  res.json({ running: Boolean(currentTask), currentTask });
});

router.post('/ops/run', (req, res, next) => {
  try {
    if (currentTask) {
      throw createHttpError(409, `已有任务正在运行中（${currentTask.action}），请等待完成`);
    }
    const action = String(req.body?.action || '');
    if (!['build', 'sync-source', 'full-deploy'].includes(action)) {
      throw createHttpError(400, '无效的任务类型');
    }
    const commitMessage = req.body?.commitMessage || '';
    res.status(202).json({ ok: true, action });
    // Run asynchronously after response
    setImmediate(() => { executePipeline(action, commitMessage); });
  } catch (err) {
    next(err);
  }
});

export default router;

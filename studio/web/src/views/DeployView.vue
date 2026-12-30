<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { Play, Square, ExternalLink, RefreshCw, Hammer, GitCommitHorizontal, Rocket, FileCode2 } from 'lucide-vue-next';
import { api, notify } from '../api.js';

const emit = defineEmits(['status-change']);

const preview = ref({ running: false, url: 'http://localhost:4000', logs: [] });
const git = ref({ branch: 'source', ahead: 0, clean: true, files: [], suggestedMessage: '' });
const commitMessage = ref('');
const diffModal = ref(null);

const taskRunning = ref(false);
const logs = ref([]);
const logBoxRef = ref(null);
let evtSource = null;
let previewTimer = null;

async function refreshPreview() {
  try {
    preview.value = await api('/api/ops/preview/status');
  } catch {}
}

async function refreshGit() {
  try {
    const res = await api('/api/ops/git/status');
    git.value = res;
    if (!commitMessage.value && res.suggestedMessage) {
      commitMessage.value = res.suggestedMessage;
    }
    emit('status-change');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function startPreview() {
  try {
    preview.value = await api('/api/ops/preview/start', { method: 'POST' });
    emit('status-change');
    notify('正在启动 Hexo 本地预览服务器…', 'info');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function stopPreview() {
  try {
    preview.value = await api('/api/ops/preview/stop', { method: 'POST' });
    emit('status-change');
    notify('已停止本地预览服务器', 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function viewDiff(filePath) {
  try {
    diffModal.value = await api(`/api/ops/git/diff?path=${encodeURIComponent(filePath)}`);
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function runAction(action) {
  if (taskRunning.value) return;
  if (action === 'full-deploy') {
    if (!confirm('将依次执行：构建校验 → 提交并推送 source 分支 → 部署到 GitHub Pages。\n确认开始？')) return;
  }
  try {
    await api('/api/ops/run', {
      method: 'POST',
      body: { action, commitMessage: commitMessage.value }
    });
    taskRunning.value = true;
  } catch (err) {
    notify(err.message, 'error');
  }
}

function connectStream() {
  if (evtSource) evtSource.close();
  evtSource = new EventSource('/api/ops/stream');
  evtSource.onmessage = e => {
    try {
      const evt = JSON.parse(e.data);
      if (evt.type === 'start') {
        logs.value = [evt];
        taskRunning.value = true;
      } else {
        logs.value.push(evt);
        if (evt.type === 'done') {
          taskRunning.value = false;
          notify(evt.text, evt.ok ? 'success' : 'error', 5000);
          refreshGit();
        }
      }
      nextTick(() => {
        if (logBoxRef.value) logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight;
      });
    } catch {}
  };
}

function statusBadgeClass(s) {
  if (s === '??' || s === 'A') return 'success';
  if (s === 'D') return 'danger';
  return 'warn';
}

onMounted(async () => {
  await Promise.all([refreshPreview(), refreshGit()]);
  const st = await api('/api/ops/status').catch(() => ({ running: false }));
  taskRunning.value = Boolean(st.running);
  connectStream();
  previewTimer = setInterval(refreshPreview, 4000);
});

onUnmounted(() => {
  if (evtSource) evtSource.close();
  if (previewTimer) clearInterval(previewTimer);
});
</script>

<template>
  <div class="page-pad" style="display: flex; flex-direction: column; gap: 18px;">
    <!-- Preview Card -->
    <div class="card">
      <div class="section-header">
        <div class="section-title">
          <span class="dot" :class="{ online: preview.running }"></span>
          本地 Hexo 预览
          <span class="muted" style="font-size: 12.5px; font-weight: 400;">{{ preview.url }}</span>
        </div>
        <div style="display: flex; gap: 8px;">
          <a v-if="preview.running" :href="preview.url" target="_blank" rel="noopener" class="btn btn-sm">
            <ExternalLink :size="13" /> 打开预览
          </a>
          <button v-if="!preview.running" class="btn btn-sm btn-primary" @click="startPreview">
            <Play :size="13" /> 启动预览
          </button>
          <button v-else class="btn btn-sm btn-danger" @click="stopPreview">
            <Square :size="13" /> 停止预览
          </button>
        </div>
      </div>
      <div v-if="preview.logs && preview.logs.length" class="mini-terminal">
        <div v-for="(l, i) in preview.logs.slice(-8)" :key="i">{{ l.text }}</div>
      </div>
      <div v-else class="muted" style="font-size: 12.5px;">点击「启动预览」在本地运行 <code>hexo server -p 4000</code>，查看 NexT 真实渲染效果。</div>
    </div>

    <!-- Git Status Card -->
    <div class="card">
      <div class="section-header">
        <div class="section-title">
          Git 变更总览
          <span class="pill accent">分支：{{ git.branch }}</span>
          <span v-if="git.ahead > 0" class="pill warn">{{ git.ahead }} 个未推送提交</span>
        </div>
        <button class="btn btn-sm" @click="refreshGit"><RefreshCw :size="13" /> 刷新</button>
      </div>

      <div v-if="git.clean" style="color: var(--success); font-size: 13px; margin-bottom: 12px;">
        工作区干净，没有未提交的改动。
      </div>
      <div v-else class="git-file-list">
        <div v-for="f in git.files" :key="f.path" class="git-file-row" @click="viewDiff(f.path)">
          <span class="pill" :class="statusBadgeClass(f.status)" style="min-width: 28px; justify-content: center;">{{ f.status }}</span>
          <span class="git-path">{{ f.path }}</span>
          <span class="muted" style="font-size: 11.5px; display: inline-flex; align-items: center; gap: 3px;">
            <FileCode2 :size="12" /> 查看差异
          </span>
        </div>
      </div>

      <div class="form-field" style="margin-top: 12px;">
        <label>提交信息（Commit Message）</label>
        <input v-model="commitMessage" class="input" :placeholder="git.suggestedMessage || 'chore: update blog'" />
      </div>
    </div>

    <!-- One-click Pipeline -->
    <div class="card">
      <div class="section-header">
        <h3 class="section-title">构建与一键发布</h3>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button class="btn btn-sm" :disabled="taskRunning" @click="runAction('build')">
            <Hammer :size="13" /> 构建检查
          </button>
          <button class="btn btn-sm" :disabled="taskRunning" @click="runAction('sync-source')">
            <GitCommitHorizontal :size="13" /> 仅同步源码
          </button>
          <button class="btn btn-sm btn-primary" :disabled="taskRunning" @click="runAction('full-deploy')">
            <Rocket :size="13" /> 一键完整发布
          </button>
        </div>
      </div>

      <div ref="logBoxRef" class="terminal-log">
        <div v-if="logs.length === 0" style="color: #7c8b9e;">
          准备就绪：点击上方按钮后，实时日志会在此处流式显示（任何一步失败都会立即中止）。
        </div>
        <div
          v-for="(line, i) in logs"
          :key="i"
          class="log-line"
          :class="{
            'log-step': line.type === 'step' || line.type === 'start',
            'log-ok': line.type === 'done' && line.ok,
            'log-err': line.type === 'done' && !line.ok
          }"
        >
          {{ line.type === 'step' ? `== ${line.step} == ` : '' }}{{ line.text }}
        </div>
      </div>
    </div>

    <!-- Diff Modal -->
    <div v-if="diffModal" class="modal-backdrop" @click.self="diffModal = null">
      <div class="modal-card wide">
        <div class="section-header">
          <h3 class="section-title" style="font-family: var(--font-mono); font-size: 13.5px;">{{ diffModal.path }}</h3>
          <button class="btn btn-sm" @click="diffModal = null">关闭</button>
        </div>
        <pre class="diff-view">{{ diffModal.diff }}</pre>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mini-terminal {
  background: #0d1117;
  color: #b7c4d6;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  padding: 10px 12px;
  border-radius: 7px;
  max-height: 130px;
  overflow: auto;
}
.git-file-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 220px;
  overflow: auto;
}
.git-file-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--bg);
  cursor: pointer;
  border: 1px solid transparent;
}
.git-file-row:hover {
  border-color: var(--accent);
}
.git-path {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.terminal-log {
  background: #0d1117;
  color: #d0d7de;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.6;
  padding: 12px 14px;
  border-radius: 8px;
  min-height: 180px;
  max-height: 360px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.log-step { color: #79c0ff; font-weight: 600; margin-top: 6px; }
.log-ok { color: #56d364; font-weight: 600; margin-top: 6px; }
.log-err { color: #ff7b72; font-weight: 600; margin-top: 6px; }

.diff-view {
  background: #0d1117;
  color: #d0d7de;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  padding: 12px 14px;
  border-radius: 8px;
  overflow: auto;
  max-height: 68vh;
  margin: 0;
  white-space: pre;
}
</style>

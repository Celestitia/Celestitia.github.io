<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { Marked } from 'marked';
import hljs from 'highlight.js';
import katex from 'katex';
import {
  Plus, Save, Trash2, Upload, Send, ArchiveRestore, Search,
  Heading, Bold, Italic, Code, Link2, Scissors, Columns2,
  Edit3, Eye, Image as ImageIcon, Pin, EyeOff, FolderEdit
} from 'lucide-vue-next';
import { api, formatBytes, notify, slugifySuggestion } from '../api.js';

const props = defineProps({
  categoriesRefreshKey: { type: Number, default: 0 }
});
const emit = defineEmits(['changed']);

const activeKind = ref('posts'); // 'posts' | 'drafts'
const allItems = ref([]);
const categories = ref([]);
const searchQuery = ref('');
const filterCategory = ref('');

const selected = ref(null); // { kind, slug }
const meta = ref(null);
const body = ref('');
const assets = ref([]);
const savedSnapshot = ref('');
const saving = ref(false);
const uploading = ref(false);
const viewMode = ref('split'); // 'split' | 'edit' | 'preview'
const showAssetsDrawer = ref(false);
const tagsInput = ref('');

const editorRef = ref(null);
const fileInputRef = ref(null);

// Modals
const showCreateModal = ref(false);
const newForm = ref({
  kind: 'posts',
  title: '',
  slug: '',
  category: '',
  sticky: '',
  hidden: false,
  mathjax: false
});
const newSlugTouched = ref(false);

const showRenameModal = ref(false);
const renameSlugInput = ref('');

const isDirty = computed(() => {
  if (!selected.value || !meta.value) return false;
  return makeSnapshot(meta.value, body.value, tagsInput.value) !== savedSnapshot.value;
});

function makeSnapshot(m, b, t) {
  return JSON.stringify({
    title: m.title,
    date: m.date,
    category: m.category,
    tags: t,
    sticky: m.sticky ?? '',
    hidden: !!m.hidden,
    mathjax: !!m.mathjax,
    body: b
  });
}

const filteredItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return allItems.value.filter(item => {
    if (item.kind !== activeKind.value) return false;
    if (filterCategory.value && !(item.categories || []).includes(filterCategory.value)) return false;
    if (q) {
      const hay = `${item.title} ${item.slug} ${(item.categories || []).join(' ')} ${(item.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

const kindCounts = computed(() => ({
  posts: allItems.value.filter(i => i.kind === 'posts').length,
  drafts: allItems.value.filter(i => i.kind === 'drafts').length
}));

const liveWordCount = computed(() => {
  let text = String(body.value || '');
  text = text.replace(/```[\s\S]*?```/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
});

// Configure Marked instance with highlight.js
const markedInstance = new Marked({ gfm: true, breaks: true });
markedInstance.use({
  renderer: {
    code({ text, lang }) {
      const language = lang && hljs.getLanguage(lang) ? lang : null;
      const highlighted = language
        ? hljs.highlight(text, { language }).value
        : hljs.highlightAuto(text).value;
      return `<pre><code class="hljs${language ? ` language-${language}` : ''}">${highlighted}</code></pre>`;
    },
    image({ href, title, text }) {
      let src = String(href || '');
      if (selected.value && src && !/^(https?:|\/\/|data:|\/)/i.test(src)) {
        const clean = src.replace(/^\.\//, '');
        src = `/api/media/post/${encodeURIComponent(selected.value.kind)}/${encodeURIComponent(selected.value.slug)}/${encodeURIComponent(decodeURIComponent(clean))}`;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${src}" alt="${escapeHtml(text || '')}"${titleAttr}>`;
    }
  }
});

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const previewHtml = computed(() => {
  if (!body.value) return '<p class="muted">暂无正文内容</p>';
  let src = body.value;
  // Render <!--more--> marker cleanly
  src = src.replace(/<!--\s*more\s*-->/gi, '\n\n<div class="more-divider">摘要分隔线（&lt;!--more--&gt;）</div>\n\n');

  // Protect & render math when mathjax enabled or expressions exist
  const mathTokens = [];
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    try {
      const html = katex.renderToString(tex.trim(), { displayMode: true, throwOnError: false });
      return `@@MATH_${mathTokens.push(html) - 1}@@`;
    } catch {
      return _;
    }
  });
  src = src.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (m, prefix, tex) => {
    if (/^\s|\s$/.test(tex)) return m;
    try {
      const html = katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false });
      return `${prefix}@@MATH_${mathTokens.push(html) - 1}@@`;
    } catch {
      return m;
    }
  });

  let html = markedInstance.parse(src);
  html = html.replace(/@@MATH_(\d+)@@/g, (_, idx) => mathTokens[Number(idx)] || '');
  return html;
});

async function loadList() {
  const [pRes, cRes] = await Promise.all([
    api('/api/posts?kind=all'),
    api('/api/categories')
  ]);
  allItems.value = pRes.items || [];
  categories.value = cRes.items || [];
}

async function openPost(kind, slug, { skipDirtyCheck = false } = {}) {
  if (!skipDirtyCheck && isDirty.value) {
    if (!confirm('当前文章有未保存的改动，确定切换吗？')) return;
  }
  try {
    const data = await api(`/api/posts/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}`);
    selected.value = { kind: data.kind, slug: data.slug };
    meta.value = {
      title: data.meta.title || '',
      date: data.meta.date || '',
      updated: data.meta.updated || '',
      category: data.meta.category || '',
      categories: data.meta.categories || [],
      tags: data.meta.tags || [],
      sticky: data.meta.sticky ?? '',
      hidden: Boolean(data.meta.hidden),
      mathjax: Boolean(data.meta.mathjax),
      comments: data.meta.comments,
      description: data.meta.description || '',
      extra: data.meta.extra || {}
    };
    tagsInput.value = (data.meta.tags || []).join(', ');
    body.value = data.body || '';
    assets.value = data.assets || [];
    savedSnapshot.value = makeSnapshot(meta.value, body.value, tagsInput.value);
    activeKind.value = data.kind;
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function saveCurrent(newSlug = undefined) {
  if (!selected.value || !meta.value) return;
  saving.value = true;
  try {
    const tags = tagsInput.value
      .split(/[,，]/)
      .map(s => s.trim())
      .filter(Boolean);
    const payloadMeta = {
      ...meta.value,
      categories: meta.value.category ? [meta.value.category] : [],
      tags,
      sticky: meta.value.sticky !== '' && Number(meta.value.sticky) > 0 ? Number(meta.value.sticky) : null
    };
    const data = await api(
      `/api/posts/${encodeURIComponent(selected.value.kind)}/${encodeURIComponent(selected.value.slug)}`,
      {
        method: 'PUT',
        body: { meta: payloadMeta, body: body.value, newSlug }
      }
    );
    selected.value = { kind: data.kind, slug: data.slug };
    meta.value = { ...payloadMeta, ...data.meta, sticky: data.meta.sticky ?? '' };
    tagsInput.value = (data.meta.tags || []).join(', ');
    body.value = data.body;
    assets.value = data.assets || [];
    savedSnapshot.value = makeSnapshot(meta.value, body.value, tagsInput.value);
    await loadList();
    emit('changed');
    notify(newSlug ? `已重命名为 ${data.slug}.md 并保存` : '已保存', 'success');
  } catch (err) {
    notify(err.message, 'error');
  } finally {
    saving.value = false;
  }
}

function openCreateModal() {
  newSlugTouched.value = false;
  newForm.value = {
    kind: activeKind.value,
    title: '',
    slug: '',
    category: categories.value[0]?.name || '',
    sticky: '',
    hidden: false,
    mathjax: false
  };
  showCreateModal.value = true;
}

watch(() => newForm.value.title, t => {
  if (!newSlugTouched.value) {
    newForm.value.slug = slugifySuggestion(t);
  }
});

async function submitCreate() {
  const slug = newForm.value.slug.trim();
  if (!slug) return notify('请填写文件名 (slug)', 'warning');
  try {
    const res = await api('/api/posts', {
      method: 'POST',
      body: {
        kind: newForm.value.kind,
        slug,
        title: newForm.value.title.trim() || slug,
        category: newForm.value.category,
        sticky: newForm.value.sticky ? Number(newForm.value.sticky) : null,
        hidden: newForm.value.hidden,
        mathjax: newForm.value.mathjax
      }
    });
    showCreateModal.value = false;
    await loadList();
    await openPost(res.kind, res.slug, { skipDirtyCheck: true });
    emit('changed');
    notify(`已创建${res.kind === 'drafts' ? '草稿' : '文章'}：${res.slug}.md`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

function openRenameModal() {
  if (!selected.value) return;
  renameSlugInput.value = selected.value.slug;
  showRenameModal.value = true;
}

async function submitRename() {
  const target = renameSlugInput.value.trim();
  if (!target || target === selected.value?.slug) {
    showRenameModal.value = false;
    return;
  }
  showRenameModal.value = false;
  await saveCurrent(target);
}

async function publishDraft() {
  if (!selected.value || selected.value.kind !== 'drafts') return;
  if (isDirty.value) await saveCurrent();
  const updateDate = confirm('是否将发布日期更新为当前时间？\n确定 = 更新为现在，取消 = 保留原日期');
  try {
    const res = await api(`/api/posts/drafts/${encodeURIComponent(selected.value.slug)}/publish`, {
      method: 'POST',
      body: { updateDate }
    });
    await loadList();
    await openPost('posts', res.slug, { skipDirtyCheck: true });
    emit('changed');
    notify('草稿已发布到正式文章！', 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function unpublishPost() {
  if (!selected.value || selected.value.kind !== 'posts') return;
  if (!confirm(`确定将「${meta.value.title || selected.value.slug}」移回草稿箱吗？`)) return;
  if (isDirty.value) await saveCurrent();
  try {
    const res = await api(`/api/posts/posts/${encodeURIComponent(selected.value.slug)}/unpublish`, {
      method: 'POST'
    });
    await loadList();
    await openPost('drafts', res.slug, { skipDirtyCheck: true });
    emit('changed');
    notify('已移入草稿箱', 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function deleteCurrent() {
  if (!selected.value) return;
  const label = meta.value?.title || selected.value.slug;
  if (!confirm(`确定删除「${label}」及其资源文件夹吗？\n（将安全移入 studio/.trash/ 回收站，可随时找回）`)) return;
  try {
    const res = await api(`/api/posts/${encodeURIComponent(selected.value.kind)}/${encodeURIComponent(selected.value.slug)}`, {
      method: 'DELETE'
    });
    selected.value = null;
    meta.value = null;
    body.value = '';
    assets.value = [];
    savedSnapshot.value = '';
    await loadList();
    emit('changed');
    notify(`已移入回收站：${res.trashName || ''}`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

// Text insertion helpers
function insertAtCursor(before, after = '', placeholder = '') {
  const el = editorRef.value;
  if (!el) {
    body.value += before + placeholder + after;
    return;
  }
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const selectedText = body.value.slice(start, end) || placeholder;
  const next = body.value.slice(0, start) + before + selectedText + after + body.value.slice(end);
  body.value = next;
  nextTick(() => {
    el.focus();
    const cursorStart = start + before.length;
    el.setSelectionRange(cursorStart, cursorStart + selectedText.length);
  });
}

function handleTab(e) {
  const el = editorRef.value;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  body.value = body.value.slice(0, start) + '  ' + body.value.slice(end);
  nextTick(() => {
    el.selectionStart = el.selectionEnd = start + 2;
  });
}

// Image upload (button, paste, drag-and-drop)
async function uploadImageFile(file) {
  if (!selected.value) return notify('请先选择或创建一篇文章', 'warning');
  if (!file || !file.type.startsWith('image/')) return;
  uploading.value = true;
  try {
    const fd = new FormData();
    fd.append('file', file, file.name || 'image.png');
    const res = await api(
      `/api/posts/${encodeURIComponent(selected.value.kind)}/${encodeURIComponent(selected.value.slug)}/images`,
      { method: 'POST', body: fd }
    );
    insertAtCursor(res.markdown + '\n');
    assets.value.push({
      filename: res.filename,
      size: res.webpBytes,
      previewUrl: res.previewUrl
    });
    notify(
      `已转为 WebP：${res.filename}（${formatBytes(res.originalBytes)} → ${formatBytes(res.webpBytes)}，省 ${res.savedPercent}%）`,
      'success',
      5000
    );
    emit('changed');
  } catch (err) {
    notify(err.message, 'error');
  } finally {
    uploading.value = false;
  }
}

function onFileInputChange(e) {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  for (const f of files) uploadImageFile(f);
}

function onPaste(e) {
  const items = [...(e.clipboardData?.items || [])];
  const imgItems = items.filter(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (imgItems.length === 0) return;
  e.preventDefault();
  for (const item of imgItems) {
    const file = item.getAsFile();
    if (file) uploadImageFile(file);
  }
}

function onDrop(e) {
  const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/'));
  if (files.length === 0) return;
  e.preventDefault();
  for (const f of files) uploadImageFile(f);
}

function onGlobalKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (selected.value && meta.value) {
      e.preventDefault();
      saveCurrent();
    }
  }
}

watch(() => props.categoriesRefreshKey, async () => {
  await loadList();
  if (selected.value) {
    const existsNow = allItems.value.some(i => i.kind === selected.value.kind && i.slug === selected.value.slug);
    if (existsNow && !isDirty.value) {
      await openPost(selected.value.kind, selected.value.slug, { skipDirtyCheck: true });
    }
  }
});

onMounted(async () => {
  window.addEventListener('keydown', onGlobalKeydown);
  await loadList();
  const first = allItems.value.find(i => i.kind === 'posts') || allItems.value[0];
  if (first) await openPost(first.kind, first.slug, { skipDirtyCheck: true });
});

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
});
</script>

<template>
  <div class="posts-layout">
    <!-- Left List Sidebar -->
    <section class="posts-sidebar">
      <div class="kind-tabs">
        <button class="kind-tab" :class="{ active: activeKind === 'posts' }" @click="activeKind = 'posts'">
          正式文章 <span class="tab-count">{{ kindCounts.posts }}</span>
        </button>
        <button class="kind-tab" :class="{ active: activeKind === 'drafts' }" @click="activeKind = 'drafts'">
          草稿箱 <span class="tab-count">{{ kindCounts.drafts }}</span>
        </button>
      </div>

      <div class="sidebar-tools">
        <div class="search-box">
          <Search :size="14" class="muted" />
          <input v-model="searchQuery" class="search-input" placeholder="搜索标题 / slug / 标签…" />
        </div>
        <div style="display: flex; gap: 6px;">
          <select v-model="filterCategory" class="select" style="flex: 1; height: 28px; font-size: 12.5px;">
            <option value="">全部分类</option>
            <option v-for="c in categories" :key="c.name" :value="c.name">{{ c.name }}</option>
          </select>
          <button class="btn btn-primary btn-sm" @click="openCreateModal">
            <Plus :size="14" /> 新建
          </button>
        </div>
      </div>

      <div class="post-list">
        <div
          v-for="item in filteredItems"
          :key="`${item.kind}:${item.slug}`"
          class="post-list-item"
          :class="{ active: selected && selected.kind === item.kind && selected.slug === item.slug }"
          @click="openPost(item.kind, item.slug)"
        >
          <div class="item-title">{{ item.title }}</div>
          <div class="item-meta">
            <span>{{ (item.date || '').slice(0, 10) }}</span>
            <span v-if="item.category" class="pill">{{ item.category }}</span>
            <span v-if="item.sticky" class="pill accent"><Pin :size="10" /> 置顶</span>
            <span v-if="item.hidden" class="pill warn"><EyeOff :size="10" /> 隐藏</span>
          </div>
          <div class="item-sub">
            <span>{{ item.slug }}.md</span>
            <span>{{ item.wordCount }} 字<template v-if="item.imageCount"> · {{ item.imageCount }} 图</template></span>
          </div>
        </div>
        <div v-if="filteredItems.length === 0" class="empty-list">
          {{ activeKind === 'drafts' ? '草稿箱为空' : '没有匹配的文章' }}
        </div>
      </div>
    </section>

    <!-- Right Editor Area -->
    <section v-if="selected && meta" class="editor-area">
      <!-- Action Header -->
      <div class="editor-header">
        <div class="editor-header-left">
          <span class="pill" :class="selected.kind === 'drafts' ? 'warn' : 'success'">
            {{ selected.kind === 'drafts' ? '草稿' : '已发布' }}
          </span>
          <span class="slug-chip" title="点击重命名文件及资源目录" @click="openRenameModal">
            <FolderEdit :size="13" />
            {{ selected.slug }}.md
          </span>
          <span v-if="isDirty" class="pill warn">未保存</span>
          <span class="muted" style="font-size: 12px;">{{ liveWordCount }} 字</span>
        </div>
        <div class="editor-header-right">
          <button v-if="selected.kind === 'drafts'" class="btn btn-sm" @click="publishDraft">
            <Send :size="13" /> 发布到正式文章
          </button>
          <button v-else class="btn btn-sm" @click="unpublishPost">
            <ArchiveRestore :size="13" /> 移入草稿箱
          </button>
          <button class="btn btn-sm btn-danger" @click="deleteCurrent">
            <Trash2 :size="13" /> 删除
          </button>
          <button class="btn btn-sm btn-primary" :disabled="saving" @click="saveCurrent()">
            <Save :size="13" /> {{ saving ? '保存中…' : '保存 (Ctrl+S)' }}
          </button>
        </div>
      </div>

      <!-- Front-matter Form -->
      <div class="fm-bar">
        <input v-model="meta.title" class="input fm-title" placeholder="文章标题" />
        <input v-model="meta.date" class="input fm-date" placeholder="YYYY-MM-DD HH:mm:ss" />
        <select v-model="meta.category" class="select fm-cat">
          <option value="">（无分类）</option>
          <option v-for="c in categories" :key="c.name" :value="c.name">{{ c.name }}</option>
        </select>
        <input v-model="tagsInput" class="input fm-tags" placeholder="标签（逗号分隔）" />
        <input
          v-model="meta.sticky"
          type="number"
          min="0"
          class="input fm-sticky"
          placeholder="置顶权重"
          title="sticky 置顶权重（数字越大越靠前，留空不置顶）"
        />
        <label class="toggle-label"><input v-model="meta.hidden" type="checkbox" /> 隐藏</label>
        <label class="toggle-label"><input v-model="meta.mathjax" type="checkbox" /> MathJax</label>
      </div>

      <!-- Toolbar -->
      <div class="editor-toolbar">
        <div class="toolbar-group">
          <button class="btn btn-icon btn-sm btn-ghost" title="三级标题" @click="insertAtCursor('### ', '', '标题')"><Heading :size="14" /></button>
          <button class="btn btn-icon btn-sm btn-ghost" title="加粗" @click="insertAtCursor('**', '**', '加粗文本')"><Bold :size="14" /></button>
          <button class="btn btn-icon btn-sm btn-ghost" title="斜体" @click="insertAtCursor('*', '*', '斜体文本')"><Italic :size="14" /></button>
          <button class="btn btn-icon btn-sm btn-ghost" title="代码块" @click="insertAtCursor('```\n', '\n```\n', 'code')"><Code :size="14" /></button>
          <button class="btn btn-icon btn-sm btn-ghost" title="链接" @click="insertAtCursor('[', '](https://)', '链接文字')"><Link2 :size="14" /></button>
          <button class="btn btn-sm btn-ghost" title="插入摘要分隔线" @click="insertAtCursor('\n<!--more-->\n')"><Scissors :size="13" /> 摘要线</button>
          <button class="btn btn-sm btn-ghost" :disabled="uploading" @click="fileInputRef?.click()">
            <Upload :size="13" /> {{ uploading ? '压缩上传中…' : '上传图片 (自动WebP)' }}
          </button>
          <input ref="fileInputRef" type="file" accept="image/*" multiple style="display: none" @change="onFileInputChange" />
          <button class="btn btn-sm btn-ghost" :class="{ active: showAssetsDrawer }" @click="showAssetsDrawer = !showAssetsDrawer">
            <ImageIcon :size="13" /> 资源 ({{ assets.length }})
          </button>
        </div>

        <div class="toolbar-group">
          <button class="btn btn-sm btn-ghost" :class="{ 'mode-active': viewMode === 'edit' }" @click="viewMode = 'edit'"><Edit3 :size="13" /> 编辑</button>
          <button class="btn btn-sm btn-ghost" :class="{ 'mode-active': viewMode === 'split' }" @click="viewMode = 'split'"><Columns2 :size="13" /> 分栏</button>
          <button class="btn btn-sm btn-ghost" :class="{ 'mode-active': viewMode === 'preview' }" @click="viewMode = 'preview'"><Eye :size="13" /> 预览</button>
        </div>
      </div>

      <!-- Assets Drawer -->
      <div v-if="showAssetsDrawer" class="assets-drawer">
        <div v-if="assets.length === 0" class="muted" style="font-size: 12.5px;">
          当前文章资源目录暂无图片。你可以直接在编辑器中 Ctrl+V 粘贴截图或拖入图片，会自动转为 WebP 并插入。
        </div>
        <div v-else class="assets-grid">
          <div v-for="a in assets" :key="a.filename" class="asset-thumb" @click="insertAtCursor(`![${a.filename.replace(/\.[^.]+$/, '')}](${a.filename})\n`)">
            <img :src="a.previewUrl" :alt="a.filename" />
            <div class="asset-name" :title="a.filename">{{ a.filename }}</div>
            <div class="asset-size">{{ formatBytes(a.size) }} · 点击插入</div>
          </div>
        </div>
      </div>

      <!-- Split Editor / Preview -->
      <div class="editor-panes" :class="viewMode">
        <textarea
          v-show="viewMode !== 'preview'"
          ref="editorRef"
          v-model="body"
          class="md-textarea"
          placeholder="在这里开始写作…… 支持 Ctrl+V 直接粘贴图片或拖拽图片自动转为 WebP"
          @paste="onPaste"
          @dragover.prevent
          @drop="onDrop"
          @keydown.tab.prevent="handleTab"
        ></textarea>
        <div v-show="viewMode !== 'edit'" class="md-preview-pane">
          <div class="md-preview" v-html="previewHtml"></div>
        </div>
      </div>
    </section>

    <section v-else class="empty-editor">
      <p class="muted">请从左侧选择一篇文章，或点击「新建」开始写作</p>
    </section>

    <!-- Create Modal -->
    <div v-if="showCreateModal" class="modal-backdrop" @click.self="showCreateModal = false">
      <div class="modal-card">
        <h3 style="margin: 0 0 14px">新建{{ newForm.kind === 'drafts' ? '草稿' : '文章' }}</h3>
        <div class="form-grid">
          <div class="form-field">
            <label>类型</label>
            <select v-model="newForm.kind" class="select">
              <option value="posts">正式文章（source/_posts/）</option>
              <option value="drafts">草稿（source/_drafts/）</option>
            </select>
          </div>
          <div class="form-field">
            <label>标题</label>
            <input v-model="newForm.title" class="input" placeholder="例如：我的第一篇游戏设计笔记" />
          </div>
          <div class="form-field">
            <label>文件名 Slug（建议使用小写英文与连字符，避免中文 URL）</label>
            <input v-model="newForm.slug" class="input" placeholder="my-first-game-note" @input="newSlugTouched = true" />
            <span v-if="/[^\x00-\x7f]/.test(newForm.slug)" style="font-size: 11.5px; color: var(--warning);">
              提示：包含非英文字符，生成 URL 时会被百分号编码，建议改用英文 slug。
            </span>
          </div>
          <div class="form-field">
            <label>分类</label>
            <select v-model="newForm.category" class="select">
              <option value="">（暂不分类）</option>
              <option v-for="c in categories" :key="c.name" :value="c.name">{{ c.name }}</option>
            </select>
          </div>
          <div style="display: flex; gap: 16px; align-items: center;">
            <input v-model="newForm.sticky" type="number" min="0" class="input" style="width: 120px" placeholder="置顶权重" />
            <label class="toggle-label"><input v-model="newForm.hidden" type="checkbox" /> 全站隐藏</label>
            <label class="toggle-label"><input v-model="newForm.mathjax" type="checkbox" /> MathJax</label>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" @click="showCreateModal = false">取消</button>
          <button class="btn btn-primary" @click="submitCreate">创建</button>
        </div>
      </div>
    </div>

    <!-- Rename Slug Modal -->
    <div v-if="showRenameModal" class="modal-backdrop" @click.self="showRenameModal = false">
      <div class="modal-card">
        <h3 style="margin: 0 0 12px">重命名文章 Slug</h3>
        <p class="muted" style="font-size: 12.5px; margin: 0 0 12px;">
          会同步重命名 <code>.md</code> 文件及其同名资源文件夹（注意：会改变文章线上 URL）。
        </p>
        <div class="form-field">
          <label>新文件名（不含 .md）</label>
          <input v-model="renameSlugInput" class="input" @keyup.enter="submitRename" />
        </div>
        <div class="modal-footer">
          <button class="btn" @click="showRenameModal = false">取消</button>
          <button class="btn btn-primary" @click="submitRename">确认重命名</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.posts-layout {
  display: flex;
  height: 100%;
  min-height: 0;
}

.posts-sidebar {
  width: 280px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-elev);
  border-right: 1px solid var(--border);
}

.kind-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-bottom: 1px solid var(--border);
}

.kind-tab {
  height: 38px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-weight: 500;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.kind-tab.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 600;
}
.tab-count {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--bg-muted);
}

.sidebar-tools {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--border);
}

.search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}
.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font-size: 12.5px;
}

.post-list {
  flex: 1;
  overflow: auto;
  padding: 6px;
}

.post-list-item {
  padding: 10px 11px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  margin-bottom: 4px;
  border: 1px solid transparent;
  transition: background 0.12s, border-color 0.12s;
}
.post-list-item:hover { background: var(--bg-muted); }
.post-list-item.active {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}

.item-title {
  font-weight: 600;
  font-size: 13.5px;
  line-height: 1.35;
  margin-bottom: 5px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
}
.item-sub {
  margin-top: 5px;
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
}
.empty-list {
  text-align: center;
  padding: 36px 12px;
  color: var(--text-muted);
  font-size: 12.5px;
}

.editor-area {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.editor-header-left, .editor-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.slug-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--bg-muted);
  cursor: pointer;
}
.slug-chip:hover { color: var(--accent); }

.fm-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
}
.fm-title { flex: 2 1 200px; font-weight: 600; }
.fm-date { width: 162px; font-family: var(--font-mono); font-size: 12px; }
.fm-cat { width: 120px; }
.fm-tags { flex: 1 1 120px; }
.fm-sticky { width: 84px; }

.editor-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  background: var(--bg-muted);
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.toolbar-group {
  display: flex;
  align-items: center;
  gap: 3px;
}
.btn.mode-active, .btn.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.assets-drawer {
  padding: 10px 14px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
  max-height: 156px;
  overflow: auto;
}
.assets-grid {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.asset-thumb {
  width: 126px;
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 5px;
  cursor: pointer;
  background: var(--bg);
  transition: border-color 0.15s;
}
.asset-thumb:hover { border-color: var(--accent); }
.asset-thumb img {
  width: 100%;
  height: 66px;
  object-fit: cover;
  border-radius: 4px;
  display: block;
}
.asset-name {
  font-size: 11px;
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.asset-size {
  font-size: 10px;
  color: var(--text-muted);
}

.editor-panes {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.editor-panes.edit { grid-template-columns: 1fr; }
.editor-panes.preview { grid-template-columns: 1fr; }

.md-textarea {
  width: 100%;
  height: 100%;
  border: 0;
  border-right: 1px solid var(--border);
  padding: 16px 18px;
  background: var(--bg-elev);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.7;
  outline: none;
  resize: none;
}

.md-preview-pane {
  height: 100%;
  overflow: auto;
  padding: 16px 24px;
  background: var(--bg);
}

.empty-editor {
  flex: 1;
  display: grid;
  place-items: center;
}
</style>

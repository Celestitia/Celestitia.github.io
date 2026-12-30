<script setup>
import { onMounted, ref } from 'vue';
import { Upload, Save, Plus, Trash2, ArrowUp, ArrowDown, ScanSearch, CheckSquare } from 'lucide-vue-next';
import { api, formatBytes, notify } from '../api.js';

const emit = defineEmits(['changed']);

const siteCustom = ref({ hero_title: '', hero_subtitle: '', archive_subtitle: '' });
const links = ref([]);
const avatar = ref({ url: '', exists: false, bytes: 0 });
const background = ref({ url: '', exists: false, bytes: 0 });
const avatarInput = ref(null);
const bgInput = ref(null);
const uploadingAvatar = ref(false);
const uploadingBg = ref(false);

// Unused media cleaner
const unusedItems = ref([]);
const unusedTotalBytes = ref(0);
const unusedScanned = ref(false);
const scanning = ref(false);
const selectedUnusedIds = ref(new Set());

async function load() {
  try {
    const res = await api('/api/appearance');
    siteCustom.value = res.siteCustom;
    links.value = res.links || [];
    avatar.value = res.avatar;
    background.value = res.background;
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function saveSiteCustom() {
  try {
    await api('/api/appearance/site-custom', {
      method: 'PUT',
      body: siteCustom.value
    });
    emit('changed');
    notify('首页标语与归档文案已保存', 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

function addLink() {
  links.value.push({ title: '', url: 'https://' });
}

function removeLink(i) {
  links.value.splice(i, 1);
}

function moveLink(i, delta) {
  const j = i + delta;
  if (j < 0 || j >= links.value.length) return;
  const copy = [...links.value];
  [copy[i], copy[j]] = [copy[j], copy[i]];
  links.value = copy;
}

async function saveLinks() {
  try {
    const res = await api('/api/appearance/links', {
      method: 'PUT',
      body: { links: links.value }
    });
    links.value = res.links || [];
    emit('changed');
    notify('友情链接已更新到 _config.next.yml', 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function uploadSiteImage(kind, e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const isAvatar = kind === 'avatar';
  if (isAvatar) uploadingAvatar.value = true;
  else uploadingBg.value = true;

  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await api(`/api/appearance/${kind}`, { method: 'POST', body: fd });
    if (isAvatar) avatar.value = res;
    else background.value = res;
    emit('changed');
    notify(
      `${isAvatar ? '头像' : '背景图'}已更新并压为 WebP（${formatBytes(res.originalBytes)} → ${formatBytes(res.webpBytes)}）`,
      'success',
      4500
    );
  } catch (err) {
    notify(err.message, 'error');
  } finally {
    if (isAvatar) uploadingAvatar.value = false;
    else uploadingBg.value = false;
  }
}

async function scanUnused() {
  scanning.value = true;
  try {
    const res = await api('/api/media/unused');
    unusedItems.value = res.items || [];
    unusedTotalBytes.value = res.totalBytes || 0;
    selectedUnusedIds.value = new Set(unusedItems.value.map(i => i.id));
    unusedScanned.value = true;
    notify(
      unusedItems.value.length === 0
        ? '很干净！未发现闲置图片'
        : `扫描到 ${unusedItems.value.length} 张闲置图片（共 ${formatBytes(unusedTotalBytes.value)}）`,
      'info'
    );
  } catch (err) {
    notify(err.message, 'error');
  } finally {
    scanning.value = false;
  }
}

function toggleUnused(id) {
  const s = new Set(selectedUnusedIds.value);
  if (s.has(id)) s.delete(id);
  else s.add(id);
  selectedUnusedIds.value = s;
}

function toggleSelectAllUnused() {
  if (selectedUnusedIds.value.size === unusedItems.value.length) {
    selectedUnusedIds.value = new Set();
  } else {
    selectedUnusedIds.value = new Set(unusedItems.value.map(i => i.id));
  }
}

async function cleanupSelected() {
  const targets = unusedItems.value.filter(i => selectedUnusedIds.value.has(i.id));
  if (targets.length === 0) return notify('请先勾选需要清理的图片', 'warning');
  if (!confirm(`确定将选中的 ${targets.length} 张闲置图片移入 studio/.trash/ 回收站吗？`)) return;
  try {
    const res = await api('/api/media/cleanup', {
      method: 'POST',
      body: { items: targets.map(({ kind, slug, filename }) => ({ kind, slug, filename })) }
    });
    notify(`已清理 ${res.movedCount} 张图片，释放 ${formatBytes(res.freedBytes)}`, 'success');
    await scanUnused();
    emit('changed');
  } catch (err) {
    notify(err.message, 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="page-pad" style="display: flex; flex-direction: column; gap: 18px;">
    <!-- Images -->
    <div class="media-grid">
      <div class="card">
        <div class="section-header">
          <h3 class="section-title">侧边栏头像</h3>
          <span class="pill">{{ formatBytes(avatar.bytes) }}</span>
        </div>
        <div class="avatar-row">
          <img v-if="avatar.exists" :src="avatar.url" class="avatar-preview" alt="avatar" />
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div class="muted" style="font-size: 12.5px;">上传后将自动居中裁剪为 256×256 WebP，旧头像自动备份到回收站。</div>
            <div>
              <button class="btn btn-sm btn-primary" :disabled="uploadingAvatar" @click="avatarInput?.click()">
                <Upload :size="13" /> {{ uploadingAvatar ? '处理中…' : '更换头像' }}
              </button>
              <input ref="avatarInput" type="file" accept="image/*" style="display: none" @change="uploadSiteImage('avatar', $event)" />
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="section-header">
          <h3 class="section-title">全站背景图</h3>
          <span class="pill">{{ formatBytes(background.bytes) }}</span>
        </div>
        <img v-if="background.exists" :src="background.url" class="bg-preview" alt="background" />
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 10px;">
          <span class="muted" style="font-size: 12.5px;">自动等比缩放至 1920×1080 内并转为 WebP。</span>
          <button class="btn btn-sm btn-primary" :disabled="uploadingBg" @click="bgInput?.click()">
            <Upload :size="13" /> {{ uploadingBg ? '处理中…' : '更换背景' }}
          </button>
          <input ref="bgInput" type="file" accept="image/*" style="display: none" @change="uploadSiteImage('background', $event)" />
        </div>
      </div>
    </div>

    <!-- Hero & Archive Copy -->
    <div class="card">
      <div class="section-header">
        <h3 class="section-title">首页标语与归档文案</h3>
        <button class="btn btn-sm btn-primary" @click="saveSiteCustom"><Save :size="13" /> 保存文案</button>
      </div>
      <div class="form-grid" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); display: grid;">
        <div class="form-field">
          <label>首页主标题（hero_title）</label>
          <input v-model="siteCustom.hero_title" class="input" />
        </div>
        <div class="form-field">
          <label>首页副标题（hero_subtitle）</label>
          <input v-model="siteCustom.hero_subtitle" class="input" />
        </div>
        <div class="form-field">
          <label>归档页引导语（archive_subtitle）</label>
          <input v-model="siteCustom.archive_subtitle" class="input" />
        </div>
      </div>
    </div>

    <!-- Friend Links -->
    <div class="card">
      <div class="section-header">
        <h3 class="section-title">友情链接（_config.next.yml）</h3>
        <div style="display: flex; gap: 8px;">
          <button class="btn btn-sm" @click="addLink"><Plus :size="13" /> 添加友链</button>
          <button class="btn btn-sm btn-primary" @click="saveLinks"><Save :size="13" /> 保存友链</button>
        </div>
      </div>
      <div style="display: flex; flex-direction: column; gap: 8px;">
        <div v-for="(link, i) in links" :key="i" style="display: flex; gap: 8px; align-items: center;">
          <input v-model="link.title" class="input" style="width: 200px;" placeholder="站点名称" />
          <input v-model="link.url" class="input" style="flex: 1;" placeholder="https://example.com" />
          <button class="btn btn-icon btn-sm btn-ghost" :disabled="i === 0" @click="moveLink(i, -1)"><ArrowUp :size="13" /></button>
          <button class="btn btn-icon btn-sm btn-ghost" :disabled="i === links.length - 1" @click="moveLink(i, 1)"><ArrowDown :size="13" /></button>
          <button class="btn btn-icon btn-sm btn-danger" @click="removeLink(i)"><Trash2 :size="13" /></button>
        </div>
        <div v-if="links.length === 0" class="muted" style="font-size: 13px;">暂无友链</div>
      </div>
    </div>

    <!-- Unused Images Cleaner -->
    <div class="card">
      <div class="section-header">
        <h3 class="section-title">闲置图片清理</h3>
        <div style="display: flex; gap: 8px;">
          <button v-if="unusedItems.length > 0" class="btn btn-sm" @click="toggleSelectAllUnused">
            <CheckSquare :size="13" /> {{ selectedUnusedIds.size === unusedItems.length ? '取消全选' : '全选' }}
          </button>
          <button v-if="unusedItems.length > 0" class="btn btn-sm btn-danger" :disabled="selectedUnusedIds.size === 0" @click="cleanupSelected">
            <Trash2 :size="13" /> 清理选中 ({{ selectedUnusedIds.size }})
          </button>
          <button class="btn btn-sm btn-primary" :disabled="scanning" @click="scanUnused">
            <ScanSearch :size="13" /> {{ scanning ? '扫描中…' : '扫描闲置图片' }}
          </button>
        </div>
      </div>

      <div v-if="!unusedScanned" class="muted" style="font-size: 13px;">
        扫描所有文章与草稿资源文件夹中未被正文引用的图片，清理时统一移入回收站。
      </div>
      <div v-else-if="unusedItems.length === 0" style="color: var(--success); font-size: 13px;">
        所有图片均已被正常引用，没有冗余文件。
      </div>
      <div v-else class="unused-grid">
        <div
          v-for="item in unusedItems"
          :key="item.id"
          class="unused-card"
          :class="{ selected: selectedUnusedIds.has(item.id) }"
          @click="toggleUnused(item.id)"
        >
          <img :src="item.previewUrl" :alt="item.filename" />
          <div style="margin-top: 6px; font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            {{ item.filename }}
          </div>
          <div class="muted" style="font-size: 11px; margin-top: 2px;">
            {{ item.postTitle }} · {{ formatBytes(item.size) }}
          </div>
          <span v-if="item.orphanFolder" class="pill danger" style="margin-top: 4px;">孤立目录</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.media-grid {
  display: grid;
  grid-template-columns: 1fr 1.4fr;
  gap: 16px;
}
@media (max-width: 820px) {
  .media-grid { grid-template-columns: 1fr; }
}
.avatar-row {
  display: flex;
  gap: 16px;
  align-items: center;
}
.avatar-preview {
  width: 96px;
  height: 96px;
  border-radius: 12px;
  object-fit: cover;
  border: 1px solid var(--border);
  flex-shrink: 0;
}
.bg-preview {
  width: 100%;
  height: 150px;
  border-radius: 8px;
  object-fit: cover;
  border: 1px solid var(--border);
  display: block;
}
.unused-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 12px;
}
.unused-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
  cursor: pointer;
  background: var(--bg);
}
.unused-card.selected {
  border-color: var(--danger);
  background: var(--danger-soft);
}
.unused-card img {
  width: 100%;
  height: 92px;
  object-fit: cover;
  border-radius: 5px;
  display: block;
}
</style>

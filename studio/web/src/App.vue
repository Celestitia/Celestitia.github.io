<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { FileText, FolderKanban, Palette, Rocket, Sun, Moon, ExternalLink } from 'lucide-vue-next';
import { api, toasts } from './api.js';
import PostsView from './views/PostsView.vue';
import CategoriesView from './views/CategoriesView.vue';
import AppearanceView from './views/AppearanceView.vue';
import DeployView from './views/DeployView.vue';

const activeTab = ref('posts');
const theme = ref('light');
const previewStatus = ref({ running: false, url: 'http://localhost:4000' });
const gitChanges = ref(0);
const categoriesRefreshKey = ref(0);

let pollTimer = null;

const navItems = [
  { id: 'posts', label: '文章工作台', icon: FileText },
  { id: 'categories', label: '分类管理', icon: FolderKanban },
  { id: 'appearance', label: '外观与媒体', icon: Palette },
  { id: 'deploy', label: '预览与发布', icon: Rocket }
];

const currentTitle = computed(() => navItems.find(i => i.id === activeTab.value)?.label || 'Ceres Blog Studio');

function applyTheme(t) {
  theme.value = t;
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('ceres-studio:theme', t);
}

function toggleTheme() {
  applyTheme(theme.value === 'dark' ? 'light' : 'dark');
}

async function refreshGlobalStatus() {
  try {
    const [p, g] = await Promise.all([
      api('/api/ops/preview/status'),
      api('/api/ops/git/status')
    ]);
    previewStatus.value = p;
    gitChanges.value = g.files?.length || 0;
  } catch {
    // Ignore transient polling errors
  }
}

function onCategoriesChanged() {
  categoriesRefreshKey.value++;
  refreshGlobalStatus();
}

onMounted(() => {
  const saved = localStorage.getItem('ceres-studio:theme');
  if (saved === 'light' || saved === 'dark') {
    applyTheme(saved);
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }
  refreshGlobalStatus();
  pollTimer = setInterval(refreshGlobalStatus, 6000);
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});
</script>

<template>
  <div class="app-shell">
    <aside class="nav-rail">
      <div class="brand">
        <div class="brand-mark">C</div>
        <div>
          <div class="brand-title">Ceres Studio</div>
          <div class="brand-sub">Hexo 8 · NexT v8</div>
        </div>
      </div>

      <nav class="nav-list">
        <button
          v-for="item in navItems"
          :key="item.id"
          class="nav-item"
          :class="{ active: activeTab === item.id }"
          @click="activeTab = item.id"
        >
          <component :is="item.icon" :size="17" />
          <span>{{ item.label }}</span>
          <span v-if="item.id === 'deploy' && gitChanges > 0" class="nav-badge">{{ gitChanges }}</span>
        </button>
      </nav>

      <div class="nav-footer">
        <a
          v-if="previewStatus.running"
          :href="previewStatus.url"
          target="_blank"
          rel="noopener"
          class="preview-pill"
          title="打开本地 Hexo 预览"
        >
          <span class="dot online"></span>
          <span>预览运行中</span>
          <ExternalLink :size="13" style="margin-left: auto" />
        </a>
        <div v-else class="preview-pill">
          <span class="dot"></span>
          <span>预览未启动</span>
        </div>
      </div>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div class="topbar-title">{{ currentTitle }}</div>
        <div class="topbar-actions">
          <button class="btn btn-icon btn-ghost" :title="theme === 'dark' ? '切换为亮色模式' : '切换为暗色模式'" @click="toggleTheme">
            <Sun v-if="theme === 'dark'" :size="17" />
            <Moon v-else :size="17" />
          </button>
        </div>
      </header>

      <div class="view-container">
        <PostsView
          v-show="activeTab === 'posts'"
          :categories-refresh-key="categoriesRefreshKey"
          @changed="refreshGlobalStatus"
        />
        <CategoriesView
          v-show="activeTab === 'categories'"
          @changed="onCategoriesChanged"
        />
        <AppearanceView
          v-show="activeTab === 'appearance'"
          @changed="refreshGlobalStatus"
        />
        <DeployView
          v-show="activeTab === 'deploy'"
          @status-change="refreshGlobalStatus"
        />
      </div>
    </main>

    <div class="toast-stack">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="t.type">
        {{ t.message }}
      </div>
    </div>
  </div>
</template>

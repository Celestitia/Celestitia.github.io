<script setup>
import { onMounted, ref } from 'vue';
import { Plus, Save, Edit2, Trash2 } from 'lucide-vue-next';
import { api, notify } from '../api.js';

const emit = defineEmits(['changed']);

const items = ref([]);
const newName = ref('');
const newDesc = ref('');
const draftDescs = ref({});

const renameTarget = ref(null); // { name, postCount, draftCount }
const renameValue = ref('');

async function load() {
  try {
    const res = await api('/api/categories');
    items.value = res.items || [];
    const map = {};
    for (const c of items.value) map[c.name] = c.description;
    draftDescs.value = map;
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function addCategory() {
  const name = newName.value.trim();
  if (!name) return notify('请输入分类名称', 'warning');
  try {
    await api('/api/categories', {
      method: 'POST',
      body: { name, description: newDesc.value.trim() }
    });
    newName.value = '';
    newDesc.value = '';
    await load();
    emit('changed');
    notify(`已新增分类「${name}」`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function saveDescription(cat) {
  try {
    await api(`/api/categories/${encodeURIComponent(cat.name)}`, {
      method: 'PUT',
      body: { description: draftDescs.value[cat.name] ?? '' }
    });
    await load();
    emit('changed');
    notify(`已保存「${cat.name}」的简介`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

function openRename(cat) {
  renameTarget.value = cat;
  renameValue.value = cat.name;
}

async function submitRename() {
  const target = renameTarget.value;
  const next = renameValue.value.trim();
  if (!target || !next || next === target.name) {
    renameTarget.value = null;
    return;
  }
  try {
    const res = await api(`/api/categories/${encodeURIComponent(target.name)}`, {
      method: 'PUT',
      body: { newName: next, description: draftDescs.value[target.name] ?? target.description }
    });
    renameTarget.value = null;
    await load();
    emit('changed');
    const n = res.updatedPosts?.length || 0;
    notify(`已重命名为「${next}」${n ? `，并同步更新 ${n} 篇文章/草稿` : ''}`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

async function removeCategory(cat) {
  if (!confirm(`确定删除分类「${cat.name}」吗？`)) return;
  try {
    await api(`/api/categories/${encodeURIComponent(cat.name)}`, { method: 'DELETE' });
    await load();
    emit('changed');
    notify(`已删除分类「${cat.name}」`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="page-pad">
    <div class="card" style="margin-bottom: 18px;">
      <h3 class="section-title" style="margin-bottom: 12px;">新增分类</h3>
      <div style="display: flex; gap: 10px; flex-wrap: wrap;">
        <input v-model="newName" class="input" style="width: 180px;" placeholder="分类名称" @keyup.enter="addCategory" />
        <input v-model="newDesc" class="input" style="flex: 1; min-width: 240px;" placeholder="分类简介（显示在分类页标题下方）" @keyup.enter="addCategory" />
        <button class="btn btn-primary" @click="addCategory"><Plus :size="15" /> 添加分类</button>
      </div>
    </div>

    <div class="cat-grid">
      <div v-for="cat in items" :key="cat.name" class="card cat-card">
        <div class="cat-top">
          <div>
            <div class="cat-name">{{ cat.name }}</div>
            <div class="cat-stats">
              <span class="pill accent">{{ cat.postCount }} 篇文章</span>
              <span v-if="cat.draftCount" class="pill warn">{{ cat.draftCount }} 篇草稿</span>
              <span v-if="!cat.inYaml" class="pill danger">未写入简介表</span>
            </div>
          </div>
          <div style="display: flex; gap: 4px;">
            <button class="btn btn-sm btn-ghost" title="重命名并联动更新所有文章" @click="openRename(cat)">
              <Edit2 :size="13" /> 重命名
            </button>
            <button
              class="btn btn-sm btn-ghost"
              :disabled="cat.postCount > 0 || cat.draftCount > 0"
              :title="cat.postCount + cat.draftCount > 0 ? '该分类下仍有文章，无法直接删除' : '删除空分类'"
              @click="removeCategory(cat)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
        </div>

        <div style="display: flex; gap: 8px; margin-top: 12px;">
          <input
            v-model="draftDescs[cat.name]"
            class="input"
            style="flex: 1;"
            placeholder="填写该分类的简介……"
            @keyup.enter="saveDescription(cat)"
          />
          <button class="btn btn-sm" @click="saveDescription(cat)"><Save :size="13" /> 保存</button>
        </div>
      </div>
    </div>

    <div v-if="renameTarget" class="modal-backdrop" @click.self="renameTarget = null">
      <div class="modal-card">
        <h3 style="margin: 0 0 10px">重命名分类「{{ renameTarget.name }}」</h3>
        <p class="secondary" style="font-size: 13px; margin: 0 0 14px;">
          修改后将自动更新 <code>category_descriptions.yml</code>，并同步修改关联的
          <strong>{{ renameTarget.postCount + renameTarget.draftCount }}</strong> 篇文章/草稿的 Front-matter。
        </p>
        <div class="form-field">
          <label>新分类名称</label>
          <input v-model="renameValue" class="input" @keyup.enter="submitRename" />
        </div>
        <div class="modal-footer">
          <button class="btn" @click="renameTarget = null">取消</button>
          <button class="btn btn-primary" @click="submitRename">确认重命名</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}
.cat-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}
.cat-name {
  font-size: 16px;
  font-weight: 700;
  margin-bottom: 6px;
}
.cat-stats {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
</style>

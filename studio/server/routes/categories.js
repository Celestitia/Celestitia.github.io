import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  CATEGORY_DESC_PATH,
  DATA_DIR,
  DRAFTS_DIR,
  POSTS_DIR,
  createHttpError
} from '../config.js';
import { parseMarkdownFile, serializeMarkdownFile } from '../utils/frontmatter.js';
import { exists } from '../utils/trash.js';

const router = express.Router();

async function readCategoryMap() {
  if (!(await exists(CATEGORY_DESC_PATH))) return {};
  const raw = await fs.readFile(CATEGORY_DESC_PATH, 'utf8');
  const parsed = yaml.load(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    out[String(k)] = v == null ? '' : String(v);
  }
  return out;
}

async function writeCategoryMap(map) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const keys = Object.keys(map);
  if (keys.length === 0) {
    await fs.writeFile(CATEGORY_DESC_PATH, '{}\n', 'utf8');
    return;
  }
  const dumped = yaml.dump(map, { lineWidth: -1, noRefs: true });
  await fs.writeFile(CATEGORY_DESC_PATH, dumped, 'utf8');
}

async function scanCategoryCounts() {
  const counts = {};
  const ensure = name => {
    if (!counts[name]) counts[name] = { postCount: 0, draftCount: 0 };
    return counts[name];
  };

  for (const [kind, dir] of [['posts', POSTS_DIR], ['drafts', DRAFTS_DIR]]) {
    if (!(await exists(dir))) continue;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const raw = await fs.readFile(path.join(dir, entry.name), 'utf8');
      const { meta } = parseMarkdownFile(raw);
      for (const cat of meta.categories) {
        if (kind === 'posts') ensure(cat).postCount++;
        else ensure(cat).draftCount++;
      }
    }
  }
  return counts;
}

async function cascadeRenameCategory(oldName, newName) {
  const updatedPosts = [];
  for (const [kind, dir] of [['posts', POSTS_DIR], ['drafts', DRAFTS_DIR]]) {
    if (!(await exists(dir))) continue;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const filePath = path.join(dir, entry.name);
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = parseMarkdownFile(raw);
      if (!parsed.meta.categories.includes(oldName)) continue;
      const nextCats = [...new Set(parsed.meta.categories.map(c => (c === oldName ? newName : c)))];
      parsed.meta.categories = nextCats;
      parsed.meta.category = nextCats[0] || '';
      await fs.writeFile(filePath, serializeMarkdownFile(parsed.meta, parsed.body), 'utf8');
      updatedPosts.push({ kind, slug: entry.name.slice(0, -3), title: parsed.meta.title });
    }
  }
  return updatedPosts;
}

router.get('/categories', async (req, res, next) => {
  try {
    const [descMap, counts] = await Promise.all([readCategoryMap(), scanCategoryCounts()]);
    const allNames = [...new Set([...Object.keys(descMap), ...Object.keys(counts)])];
    const items = allNames.map(name => ({
      name,
      description: descMap[name] ?? '',
      postCount: counts[name]?.postCount || 0,
      draftCount: counts[name]?.draftCount || 0,
      inYaml: Object.prototype.hasOwnProperty.call(descMap, name)
    }));
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.post('/categories', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) throw createHttpError(400, '分类名称不能为空');

    const map = await readCategoryMap();
    if (Object.prototype.hasOwnProperty.call(map, name)) {
      throw createHttpError(409, `分类「${name}」已存在`);
    }
    map[name] = description;
    await writeCategoryMap(map);
    res.status(201).json({ name, description, postCount: 0, draftCount: 0, inYaml: true });
  } catch (err) {
    next(err);
  }
});

router.put('/categories/:name', async (req, res, next) => {
  try {
    const oldName = String(req.params.name || '').trim();
    if (!oldName) throw createHttpError(400, '无效的分类名称');
    const newName = req.body?.newName !== undefined ? String(req.body.newName).trim() : oldName;
    const description = req.body?.description !== undefined ? String(req.body.description).trim() : undefined;
    if (!newName) throw createHttpError(400, '新分类名称不能为空');

    const map = await readCategoryMap();
    const counts = await scanCategoryCounts();
    const existsInYaml = Object.prototype.hasOwnProperty.call(map, oldName);
    const existsInPosts = Boolean(counts[oldName]);
    if (!existsInYaml && !existsInPosts) {
      throw createHttpError(404, `未找到分类「${oldName}」`);
    }

    let updatedPosts = [];
    if (newName !== oldName) {
      if (Object.prototype.hasOwnProperty.call(map, newName)) {
        throw createHttpError(409, `目标分类「${newName}」已存在`);
      }
      // Rebuild object preserving key order
      const nextMap = {};
      let inserted = false;
      for (const [k, v] of Object.entries(map)) {
        if (k === oldName) {
          nextMap[newName] = description !== undefined ? description : v;
          inserted = true;
        } else {
          nextMap[k] = v;
        }
      }
      if (!inserted) {
        nextMap[newName] = description !== undefined ? description : '';
      }
      await writeCategoryMap(nextMap);
      updatedPosts = await cascadeRenameCategory(oldName, newName);
    } else {
      map[oldName] = description !== undefined ? description : (map[oldName] ?? '');
      await writeCategoryMap(map);
    }

    res.json({ ok: true, name: newName, updatedPosts });
  } catch (err) {
    next(err);
  }
});

router.delete('/categories/:name', async (req, res, next) => {
  try {
    const name = String(req.params.name || '').trim();
    const force = req.query.force === 'true';
    const [map, counts] = await Promise.all([readCategoryMap(), scanCategoryCounts()]);
    const used = (counts[name]?.postCount || 0) + (counts[name]?.draftCount || 0);
    if (used > 0 && !force) {
      throw createHttpError(409, `分类「${name}」下仍有 ${used} 篇文章/草稿，请先重命名或调整文章分类后再删除`);
    }
    if (!Object.prototype.hasOwnProperty.call(map, name)) {
      throw createHttpError(404, `category_descriptions.yml 中不存在分类「${name}」`);
    }
    delete map[name];
    await writeCategoryMap(map);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;

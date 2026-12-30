import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DRAFTS_DIR,
  IMAGES_DIR,
  IMAGE_EXTENSIONS,
  POSTS_DIR,
  createHttpError,
  getKindDir,
  isValidSlug,
  safeResolve
} from '../config.js';
import { countWords, formatLocalNow, parseMarkdownFile, serializeMarkdownFile } from '../utils/frontmatter.js';
import { convertBufferToWebpFile } from '../utils/image.js';
import { exists, moveFileOrDir, moveToTrash } from '../utils/trash.js';

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }
});

async function listAssets(kind, slug) {
  const baseDir = getKindDir(kind);
  const assetDir = safeResolve(baseDir, slug);
  if (!(await exists(assetDir))) return [];
  const stat = await fs.stat(assetDir);
  if (!stat.isDirectory()) return [];

  const entries = await fs.readdir(assetDir, { withFileTypes: true });
  const assets = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) continue;
    const filePath = path.join(assetDir, entry.name);
    const fstat = await fs.stat(filePath);
    assets.push({
      filename: entry.name,
      size: fstat.size,
      mtime: fstat.mtime.toISOString(),
      previewUrl: `/api/media/post/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}/${encodeURIComponent(entry.name)}`
    });
  }
  assets.sort((a, b) => a.filename.localeCompare(b.filename));
  return assets;
}

async function readKindPosts(kind) {
  const dir = getKindDir(kind);
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const slug = entry.name.slice(0, -3);
    const filePath = path.join(dir, entry.name);
    const [raw, stat, assets] = await Promise.all([
      fs.readFile(filePath, 'utf8'),
      fs.stat(filePath),
      listAssets(kind, slug)
    ]);
    const parsed = parseMarkdownFile(raw);
    items.push({
      kind,
      slug,
      title: parsed.meta.title || slug,
      date: parsed.meta.date || '',
      category: parsed.meta.category,
      categories: parsed.meta.categories,
      tags: parsed.meta.tags,
      sticky: parsed.meta.sticky,
      hidden: parsed.meta.hidden,
      mathjax: parsed.meta.mathjax,
      wordCount: countWords(parsed.body),
      imageCount: assets.length,
      updatedAt: stat.mtime.toISOString()
    });
  }
  return items;
}

function sortPosts(items) {
  return items.sort((a, b) => {
    const sa = a.sticky || 0;
    const sb = b.sticky || 0;
    if (sa !== sb) return sb - sa;
    return String(b.date || '').localeCompare(String(a.date || ''));
  });
}

// List posts / drafts
router.get('/posts', async (req, res, next) => {
  try {
    const kind = req.query.kind || 'all';
    let items = [];
    if (kind === 'all' || kind === 'posts') {
      items = items.concat(await readKindPosts('posts'));
    }
    if (kind === 'all' || kind === 'drafts') {
      items = items.concat(await readKindPosts('drafts'));
    }
    res.json({ items: sortPosts(items) });
  } catch (err) {
    next(err);
  }
});

// Get single post / draft
router.get('/posts/:kind/:slug', async (req, res, next) => {
  try {
    const { kind, slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的文章 slug');
    const dir = getKindDir(kind);
    const filePath = safeResolve(dir, `${slug}.md`);
    if (!(await exists(filePath))) throw createHttpError(404, '文章不存在');

    const [raw, assets] = await Promise.all([
      fs.readFile(filePath, 'utf8'),
      listAssets(kind, slug)
    ]);
    const parsed = parseMarkdownFile(raw);
    res.json({
      kind,
      slug,
      meta: parsed.meta,
      body: parsed.body,
      assets
    });
  } catch (err) {
    next(err);
  }
});

// Create post / draft
router.post('/posts', async (req, res, next) => {
  try {
    const {
      kind = 'posts',
      slug,
      title = '',
      category = '',
      categories,
      tags = [],
      sticky = null,
      hidden = false,
      mathjax = false,
      date,
      body = '摘要\n<!--more-->\n\n正文内容……\n'
    } = req.body || {};

    if (!isValidSlug(slug)) throw createHttpError(400, '文件名 (slug) 不能为空或包含非法字符');
    const dir = getKindDir(kind);
    await fs.mkdir(dir, { recursive: true });

    const mdPath = safeResolve(dir, `${slug}.md`);
    const assetDir = safeResolve(dir, slug);
    if (await exists(mdPath)) {
      throw createHttpError(409, `已存在同名${kind === 'drafts' ? '草稿' : '文章'}：${slug}.md`);
    }

    const meta = {
      title: String(title).trim() || slug,
      date: date || formatLocalNow(),
      categories: Array.isArray(categories) && categories.length
        ? categories
        : (category ? [category] : []),
      tags: Array.isArray(tags) ? tags : [],
      sticky: sticky ? Number(sticky) : null,
      hidden: Boolean(hidden),
      mathjax: Boolean(mathjax),
      extra: {}
    };

    const content = serializeMarkdownFile(meta, body);
    await fs.writeFile(mdPath, content, 'utf8');
    await fs.mkdir(assetDir, { recursive: true });

    res.status(201).json({
      kind,
      slug,
      meta,
      body,
      assets: []
    });
  } catch (err) {
    next(err);
  }
});

// Update post / draft (optionally renaming slug)
router.put('/posts/:kind/:slug', async (req, res, next) => {
  try {
    const { kind, slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的文章 slug');
    const dir = getKindDir(kind);
    const mdPath = safeResolve(dir, `${slug}.md`);
    if (!(await exists(mdPath))) throw createHttpError(404, '文章不存在');

    const { meta = {}, body = '', newSlug } = req.body || {};
    let targetSlug = slug;
    let targetMdPath = mdPath;

    if (newSlug && newSlug !== slug) {
      if (!isValidSlug(newSlug)) throw createHttpError(400, '新文件名 (slug) 包含非法字符');
      const nextMdPath = safeResolve(dir, `${newSlug}.md`);
      if (await exists(nextMdPath)) {
        throw createHttpError(409, `目标文件名已存在：${newSlug}.md`);
      }
      const oldAssetDir = safeResolve(dir, slug);
      const nextAssetDir = safeResolve(dir, newSlug);
      if (await exists(oldAssetDir)) {
        if (await exists(nextAssetDir)) {
          throw createHttpError(409, `目标资源目录已存在：${newSlug}/`);
        }
        await moveFileOrDir(oldAssetDir, nextAssetDir);
      }
      await fs.rm(mdPath);
      targetSlug = newSlug;
      targetMdPath = nextMdPath;
    }

    const oldRaw = (await exists(targetMdPath)) ? await fs.readFile(targetMdPath, 'utf8') : '';
    const existingExtra = oldRaw ? parseMarkdownFile(oldRaw).meta.extra : {};
    const mergedMeta = {
      ...meta,
      extra: meta.extra !== undefined ? meta.extra : existingExtra
    };

    const content = serializeMarkdownFile(mergedMeta, body);
    await fs.writeFile(targetMdPath, content, 'utf8');

    const assets = await listAssets(kind, targetSlug);
    const parsed = parseMarkdownFile(content);
    res.json({
      kind,
      slug: targetSlug,
      meta: parsed.meta,
      body: parsed.body,
      assets
    });
  } catch (err) {
    next(err);
  }
});

// Delete post / draft (move to studio/.trash)
router.delete('/posts/:kind/:slug', async (req, res, next) => {
  try {
    const { kind, slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的文章 slug');
    const dir = getKindDir(kind);
    const mdPath = safeResolve(dir, `${slug}.md`);
    if (!(await exists(mdPath))) throw createHttpError(404, '文章不存在');
    const assetDir = safeResolve(dir, slug);
    const trashName = await moveToTrash([mdPath, assetDir], `${kind}_${slug}`);
    res.json({ ok: true, trashName });
  } catch (err) {
    next(err);
  }
});

// Publish draft -> post
router.post('/posts/drafts/:slug/publish', async (req, res, next) => {
  try {
    const { slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的草稿 slug');
    const srcMd = safeResolve(DRAFTS_DIR, `${slug}.md`);
    const dstMd = safeResolve(POSTS_DIR, `${slug}.md`);
    if (!(await exists(srcMd))) throw createHttpError(404, '草稿不存在');
    if (await exists(dstMd)) throw createHttpError(409, `正式文章中已存在同名文件：${slug}.md`);

    await fs.mkdir(POSTS_DIR, { recursive: true });
    const raw = await fs.readFile(srcMd, 'utf8');
    const parsed = parseMarkdownFile(raw);
    if (req.body?.updateDate !== false) {
      parsed.meta.date = formatLocalNow();
    }
    const content = serializeMarkdownFile(parsed.meta, parsed.body);
    await fs.writeFile(dstMd, content, 'utf8');
    await fs.rm(srcMd);

    const srcAssetDir = safeResolve(DRAFTS_DIR, slug);
    const dstAssetDir = safeResolve(POSTS_DIR, slug);
    if (await exists(srcAssetDir) && !(await exists(dstAssetDir))) {
      await moveFileOrDir(srcAssetDir, dstAssetDir);
    }

    res.json({ ok: true, kind: 'posts', slug, meta: parsed.meta });
  } catch (err) {
    next(err);
  }
});

// Unpublish post -> draft
router.post('/posts/posts/:slug/unpublish', async (req, res, next) => {
  try {
    const { slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的文章 slug');
    const srcMd = safeResolve(POSTS_DIR, `${slug}.md`);
    const dstMd = safeResolve(DRAFTS_DIR, `${slug}.md`);
    if (!(await exists(srcMd))) throw createHttpError(404, '文章不存在');
    if (await exists(dstMd)) throw createHttpError(409, `草稿箱中已存在同名文件：${slug}.md`);

    await fs.mkdir(DRAFTS_DIR, { recursive: true });
    await moveFileOrDir(srcMd, dstMd);

    const srcAssetDir = safeResolve(POSTS_DIR, slug);
    const dstAssetDir = safeResolve(DRAFTS_DIR, slug);
    if (await exists(srcAssetDir) && !(await exists(dstAssetDir))) {
      await moveFileOrDir(srcAssetDir, dstAssetDir);
    }

    res.json({ ok: true, kind: 'drafts', slug });
  } catch (err) {
    next(err);
  }
});

// Upload image into post/draft asset folder (auto convert to WebP)
router.post('/posts/:kind/:slug/images', upload.single('file'), async (req, res, next) => {
  try {
    const { kind, slug } = req.params;
    if (!isValidSlug(slug)) throw createHttpError(400, '无效的文章 slug');
    const dir = getKindDir(kind);
    const mdPath = safeResolve(dir, `${slug}.md`);
    if (!(await exists(mdPath))) throw createHttpError(404, '请先创建并保存文章再上传图片');
    if (!req.file) throw createHttpError(400, '未接收到图片文件');

    const assetDir = safeResolve(dir, slug);
    const result = await convertBufferToWebpFile({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      targetDir: assetDir,
      mode: 'post'
    });

    const alt = path.basename(result.filename, '.webp');
    res.status(201).json({
      filename: result.filename,
      markdown: `![${alt}](${result.filename})`,
      previewUrl: `/api/media/post/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}/${encodeURIComponent(result.filename)}`,
      originalBytes: result.originalBytes,
      webpBytes: result.webpBytes,
      width: result.width,
      height: result.height,
      savedPercent: result.savedPercent
    });
  } catch (err) {
    next(err);
  }
});

// Serve post/draft image asset
router.get('/media/post/:kind/:slug/:filename', async (req, res, next) => {
  try {
    const { kind, slug, filename } = req.params;
    if (!isValidSlug(slug) || !isValidSlug(filename)) throw createHttpError(400, '非法文件名');
    const dir = getKindDir(kind);
    const filePath = safeResolve(dir, slug, filename);
    if (!(await exists(filePath))) throw createHttpError(404, '图片不存在');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
});

// Serve site image (avatar.webp / background.webp)
router.get('/media/site/:filename', async (req, res, next) => {
  try {
    const { filename } = req.params;
    if (!isValidSlug(filename)) throw createHttpError(400, '非法文件名');
    const filePath = safeResolve(IMAGES_DIR, filename);
    if (!(await exists(filePath))) throw createHttpError(404, '图片不存在');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
});

export default router;

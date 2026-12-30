import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DRAFTS_DIR,
  IMAGE_EXTENSIONS,
  POSTS_DIR,
  createHttpError,
  getKindDir,
  isValidSlug,
  safeResolve
} from '../config.js';
import { parseMarkdownFile } from '../utils/frontmatter.js';
import { exists, moveToTrash } from '../utils/trash.js';

const router = express.Router();

router.get('/media/unused', async (req, res, next) => {
  try {
    const items = [];
    let totalBytes = 0;

    for (const [kind, baseDir] of [['posts', POSTS_DIR], ['drafts', DRAFTS_DIR]]) {
      if (!(await exists(baseDir))) continue;
      const entries = await fs.readdir(baseDir, { withFileTypes: true });

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const slug = entry.name;
        const assetDir = path.join(baseDir, slug);
        const mdPath = path.join(baseDir, `${slug}.md`);
        const mdExists = await exists(mdPath);
        let mdRaw = '';
        let postTitle = slug;
        if (mdExists) {
          mdRaw = await fs.readFile(mdPath, 'utf8');
          const parsed = parseMarkdownFile(mdRaw);
          postTitle = parsed.meta.title || slug;
        }

        const files = await fs.readdir(assetDir, { withFileTypes: true });
        for (const f of files) {
          if (!f.isFile()) continue;
          const ext = path.extname(f.name).toLowerCase();
          if (!IMAGE_EXTENSIONS.has(ext)) continue;

          const encoded = encodeURIComponent(f.name);
          const isReferenced = mdExists && (mdRaw.includes(f.name) || mdRaw.includes(encoded));
          if (isReferenced) continue;

          const filePath = path.join(assetDir, f.name);
          const st = await fs.stat(filePath);
          totalBytes += st.size;
          items.push({
            id: `${kind}:${slug}:${f.name}`,
            kind,
            slug,
            postTitle,
            filename: f.name,
            size: st.size,
            orphanFolder: !mdExists,
            previewUrl: `/api/media/post/${encodeURIComponent(kind)}/${encodeURIComponent(slug)}/${encodeURIComponent(f.name)}`
          });
        }
      }
    }

    res.json({ items, totalBytes });
  } catch (err) {
    next(err);
  }
});

router.post('/media/cleanup', async (req, res, next) => {
  try {
    const reqItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (reqItems.length === 0) throw createHttpError(400, '未选择要清理的图片');

    const pathsToTrash = [];
    let freedBytes = 0;

    for (const item of reqItems) {
      const { kind, slug, filename } = item || {};
      if (!isValidSlug(slug) || !isValidSlug(filename)) {
        throw createHttpError(400, '包含非法文件路径');
      }
      const dir = getKindDir(kind);
      const target = safeResolve(dir, slug, filename);
      if (await exists(target)) {
        const st = await fs.stat(target);
        if (st.isFile()) {
          freedBytes += st.size;
          pathsToTrash.push(target);
        }
      }
    }

    const trashDir = await moveToTrash(pathsToTrash, 'unused_images');
    res.json({
      ok: true,
      movedCount: pathsToTrash.length,
      freedBytes,
      trashDir
    });
  } catch (err) {
    next(err);
  }
});

export default router;

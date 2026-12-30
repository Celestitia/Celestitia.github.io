import fs from 'node:fs/promises';
import path from 'node:path';
import { TRASH_DIR } from '../config.js';
import { pad2 } from './frontmatter.js';

function timestampSlug() {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

export function safeLabel(label) {
  return String(label || 'item').replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, '_').slice(0, 60) || 'item';
}

export async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function moveFileOrDir(src, dst) {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  try {
    await fs.rename(src, dst);
  } catch (err) {
    if (err.code === 'EXDEV') {
      await fs.cp(src, dst, { recursive: true });
      await fs.rm(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

export async function moveToTrash(paths, label = 'deleted') {
  const existing = [];
  for (const p of paths) {
    if (p && await exists(p)) existing.push(p);
  }
  if (existing.length === 0) return null;

  const folderName = `${timestampSlug()}_${safeLabel(label)}`;
  const destDir = path.join(TRASH_DIR, folderName);
  await fs.mkdir(destDir, { recursive: true });

  for (const src of existing) {
    const base = path.basename(src);
    let dst = path.join(destDir, base);
    let i = 1;
    while (await exists(dst)) {
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      dst = path.join(destDir, `${stem}_${i}${ext}`);
      i++;
    }
    await moveFileOrDir(src, dst);
  }
  return folderName;
}

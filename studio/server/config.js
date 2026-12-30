import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STUDIO_ROOT = path.resolve(__dirname, '..');
export const BLOG_ROOT = path.resolve(STUDIO_ROOT, '..');
export const TRASH_DIR = path.join(STUDIO_ROOT, '.trash');
export const DIST_DIR = path.join(STUDIO_ROOT, 'dist');

export const SOURCE_DIR = path.join(BLOG_ROOT, 'source');
export const POSTS_DIR = path.join(SOURCE_DIR, '_posts');
export const DRAFTS_DIR = path.join(SOURCE_DIR, '_drafts');
export const DATA_DIR = path.join(SOURCE_DIR, '_data');
export const IMAGES_DIR = path.join(SOURCE_DIR, 'images');

export const CATEGORY_DESC_PATH = path.join(DATA_DIR, 'category_descriptions.yml');
export const SITE_CUSTOM_PATH = path.join(DATA_DIR, 'site_custom.yml');
export const NEXT_CONFIG_PATH = path.join(BLOG_ROOT, '_config.next.yml');
export const HEXO_CONFIG_PATH = path.join(BLOG_ROOT, '_config.yml');

export const PORT = Number(process.env.STUDIO_PORT) || 4321;
export const PREVIEW_PORT = Number(process.env.HEXO_PREVIEW_PORT) || 4000;

export const IMAGE_EXTENSIONS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg']);

export function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function safeResolve(baseDir, ...segments) {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...segments);
  const normBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const prefix = normBase.endsWith(path.sep) ? normBase : normBase + path.sep;
  if (normTarget !== normBase && !normTarget.startsWith(prefix)) {
    throw createHttpError(400, '非法路径访问');
  }
  return target;
}

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function isValidSlug(slug) {
  if (typeof slug !== 'string') return false;
  const trimmed = slug.trim();
  if (!trimmed || trimmed !== slug) return false;
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return false;
  if (/[/\\<>:"|?*\x00-\x1f]/.test(trimmed)) return false;
  if (/[. ]$/.test(trimmed)) return false;
  if (RESERVED_WIN_NAMES.test(trimmed)) return false;
  return true;
}

export function getKindDir(kind) {
  if (kind === 'posts') return POSTS_DIR;
  if (kind === 'drafts') return DRAFTS_DIR;
  throw createHttpError(400, '无效的文章类型');
}

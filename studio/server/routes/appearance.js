import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  DATA_DIR,
  IMAGES_DIR,
  NEXT_CONFIG_PATH,
  SITE_CUSTOM_PATH,
  createHttpError
} from '../config.js';
import { convertBufferToWebpFile } from '../utils/image.js';
import { exists, moveToTrash } from '../utils/trash.js';

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }
});

async function readSiteCustom() {
  const defaults = {
    hero_title: '幻境一瞬',
    hero_subtitle: '在这找到所有的奇思妙想',
    archive_subtitle: '想要看些什么？'
  };
  if (!(await exists(SITE_CUSTOM_PATH))) return defaults;
  const raw = await fs.readFile(SITE_CUSTOM_PATH, 'utf8');
  const parsed = yaml.load(raw);
  if (!parsed || typeof parsed !== 'object') return defaults;
  return {
    hero_title: parsed.hero_title != null ? String(parsed.hero_title) : defaults.hero_title,
    hero_subtitle: parsed.hero_subtitle != null ? String(parsed.hero_subtitle) : defaults.hero_subtitle,
    archive_subtitle: parsed.archive_subtitle != null ? String(parsed.archive_subtitle) : defaults.archive_subtitle
  };
}

async function readLinksFromNextConfig() {
  if (!(await exists(NEXT_CONFIG_PATH))) return [];
  const raw = await fs.readFile(NEXT_CONFIG_PATH, 'utf8');
  const parsed = yaml.load(raw);
  const linksObj = parsed?.links;
  if (!linksObj || typeof linksObj !== 'object' || Array.isArray(linksObj)) return [];
  return Object.entries(linksObj).map(([title, url]) => ({
    title: String(title),
    url: String(url)
  }));
}

function replaceLinksBlockInYaml(raw, links) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const startIdx = lines.findIndex(line => /^links:\s*(?:#.*)?$/.test(line));
  if (startIdx === -1) {
    throw createHttpError(500, '在 _config.next.yml 中未找到 links: 配置块');
  }

  let endIdx = startIdx + 1;
  while (endIdx < lines.length) {
    const line = lines[endIdx];
    // Continue while indented entry, blank line, or indented comment
    if (line === '' || /^\s+/.test(line)) {
      endIdx++;
    } else {
      break;
    }
  }
  // Keep any trailing blank lines between links block and next top-level comment/key
  let trailingBlanks = 0;
  while (endIdx - trailingBlanks - 1 > startIdx && lines[endIdx - trailingBlanks - 1].trim() === '') {
    trailingBlanks++;
  }
  const replaceEnd = endIdx - trailingBlanks;

  const newLines = ['links:'];
  for (const item of links) {
    const title = String(item.title || '').trim();
    const url = String(item.url || '').trim();
    if (!title || !url) continue;
    const safeKey = /[:#\[\]{}&*!|>'"%@`,?]|^\s|\s$/.test(title) ? JSON.stringify(title) : title;
    newLines.push(`  ${safeKey}: ${JSON.stringify(url)}`);
  }

  const updated = [
    ...lines.slice(0, startIdx),
    ...newLines,
    ...lines.slice(replaceEnd)
  ].join(eol);

  // Validate full YAML before writing to disk
  yaml.load(updated);
  return updated;
}

async function getImageStat(filename) {
  const p = path.join(IMAGES_DIR, filename);
  if (!(await exists(p))) {
    return { url: `/api/media/site/${filename}`, exists: false, bytes: 0, mtime: null };
  }
  const st = await fs.stat(p);
  return {
    url: `/api/media/site/${filename}?v=${Math.floor(st.mtimeMs)}`,
    exists: true,
    bytes: st.size,
    mtime: st.mtime.toISOString()
  };
}

router.get('/appearance', async (req, res, next) => {
  try {
    const [siteCustom, links, avatar, background] = await Promise.all([
      readSiteCustom(),
      readLinksFromNextConfig(),
      getImageStat('avatar.webp'),
      getImageStat('background.webp')
    ]);
    res.json({ siteCustom, links, avatar, background });
  } catch (err) {
    next(err);
  }
});

router.put('/appearance/site-custom', async (req, res, next) => {
  try {
    const hero_title = String(req.body?.hero_title ?? '').trim();
    const hero_subtitle = String(req.body?.hero_subtitle ?? '').trim();
    const archive_subtitle = String(req.body?.archive_subtitle ?? '').trim();
    if (!hero_title) throw createHttpError(400, '首页主标题不能为空');

    await fs.mkdir(DATA_DIR, { recursive: true });
    const data = { hero_title, hero_subtitle, archive_subtitle };
    await fs.writeFile(SITE_CUSTOM_PATH, yaml.dump(data, { lineWidth: -1 }), 'utf8');
    res.json({ ok: true, siteCustom: data });
  } catch (err) {
    next(err);
  }
});

router.put('/appearance/links', async (req, res, next) => {
  try {
    const links = Array.isArray(req.body?.links) ? req.body.links : null;
    if (!links) throw createHttpError(400, '无效的友链列表');
    for (const item of links) {
      if (!String(item?.title || '').trim() || !String(item?.url || '').trim()) {
        throw createHttpError(400, '友链的名称和地址都不能为空');
      }
    }
    const raw = await fs.readFile(NEXT_CONFIG_PATH, 'utf8');
    const updated = replaceLinksBlockInYaml(raw, links);
    await fs.writeFile(NEXT_CONFIG_PATH, updated, 'utf8');
    res.json({ ok: true, links: await readLinksFromNextConfig() });
  } catch (err) {
    next(err);
  }
});

async function handleSiteImageUpload(req, res, next, { filename, mode }) {
  try {
    if (!req.file) throw createHttpError(400, '未接收到图片文件');
    const currentPath = path.join(IMAGES_DIR, filename);
    if (await exists(currentPath)) {
      await moveToTrash([currentPath], `backup_${mode}`);
    }
    const result = await convertBufferToWebpFile({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      targetDir: IMAGES_DIR,
      fixedFilename: filename,
      mode
    });
    const stat = await getImageStat(filename);
    res.json({
      ok: true,
      ...stat,
      originalBytes: result.originalBytes,
      webpBytes: result.webpBytes,
      width: result.width,
      height: result.height,
      savedPercent: result.savedPercent
    });
  } catch (err) {
    next(err);
  }
}

router.post('/appearance/avatar', upload.single('file'), (req, res, next) => {
  handleSiteImageUpload(req, res, next, { filename: 'avatar.webp', mode: 'avatar' });
});

router.post('/appearance/background', upload.single('file'), (req, res, next) => {
  handleSiteImageUpload(req, res, next, { filename: 'background.webp', mode: 'background' });
});

export default router;

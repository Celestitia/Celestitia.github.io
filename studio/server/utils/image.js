import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createHttpError } from '../config.js';
import { pad2 } from './frontmatter.js';

const PY_CONVERT_SCRIPT = `
import json, sys
from PIL import Image, ImageOps

src, dst, mode = sys.argv[1], sys.argv[2], sys.argv[3]

with Image.open(src) as im:
    im = ImageOps.exif_transpose(im)
    if im.mode == 'RGBA':
        a_min, a_max = im.getchannel('A').getextrema()
        if a_min == 255 and a_max == 255:
            im = im.convert('RGB')
    elif im.mode == 'LA':
        a_min, a_max = im.getchannel('A').getextrema()
        if a_min == 255 and a_max == 255:
            im = im.convert('RGB')
        else:
            im = im.convert('RGBA')
    elif im.mode == 'P':
        im = im.convert('RGBA' if 'transparency' in im.info else 'RGB')
        if im.mode == 'RGBA':
            a_min, a_max = im.getchannel('A').getextrema()
            if a_min == 255 and a_max == 255:
                im = im.convert('RGB')
    elif im.mode not in ('RGB', 'RGBA'):
        im = im.convert('RGB')

    if mode == 'avatar':
        im = ImageOps.fit(im, (256, 256), method=Image.Resampling.LANCZOS)
        quality = 85
    elif mode == 'background':
        im.thumbnail((1920, 1080), Image.Resampling.LANCZOS)
        quality = 82
    else:
        max_w = 1920
        if im.width > max_w:
            new_h = max(1, round(im.height * (max_w / im.width)))
            im = im.resize((max_w, new_h), Image.Resampling.LANCZOS)
        quality = 82

    im.save(dst, format='WEBP', quality=quality, method=6)
    w, h = im.size

import os
print(json.dumps({"width": w, "height": h, "bytes": os.path.getsize(dst)}))
`;

function runPythonConvert(inputPath, outputPath, mode) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-c', PY_CONVERT_SCRIPT, inputPath, outputPath, mode], {
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', err => reject(new Error(`无法调用 Python Pillow 转换图片：${err.message}`)));
    child.on('close', code => {
      if (code !== 0) {
        return reject(new Error(`图片转 WebP 失败（exit ${code}）：${stderr.trim() || stdout.trim()}`));
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(new Error(`解析图片转换结果失败：${stdout}`));
      }
    });
  });
}

export function sanitizeImageBaseName(originalName) {
  const base = path.basename(originalName || '', path.extname(originalName || ''));
  const cleaned = base
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  if (!cleaned || /^image$/i.test(cleaned) || /^blob$/i.test(cleaned)) {
    const d = new Date();
    return `img-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  }
  return cleaned.slice(0, 60);
}

async function pickUniqueWebpName(targetDir, baseName) {
  let candidate = `${baseName}.webp`;
  let counter = 1;
  while (true) {
    try {
      await fs.access(path.join(targetDir, candidate));
      counter++;
      candidate = `${baseName}-${counter}.webp`;
    } catch {
      return candidate;
    }
  }
}

export async function convertBufferToWebpFile({ buffer, originalName, targetDir, fixedFilename = null, mode = 'post' }) {
  if (!buffer || buffer.length === 0) {
    throw createHttpError(400, '上传的图片内容为空');
  }
  await fs.mkdir(targetDir, { recursive: true });

  const id = randomUUID();
  const ext = path.extname(originalName || '.png').toLowerCase() || '.png';
  const tmpIn = path.join(os.tmpdir(), `ceres-studio-in-${id}${ext}`);
  const tmpOut = path.join(os.tmpdir(), `ceres-studio-out-${id}.webp`);

  try {
    await fs.writeFile(tmpIn, buffer);
    const meta = await runPythonConvert(tmpIn, tmpOut, mode);

    const filename = fixedFilename || await pickUniqueWebpName(targetDir, sanitizeImageBaseName(originalName));
    const finalPath = path.join(targetDir, filename);
    await fs.copyFile(tmpOut, finalPath);

    const originalBytes = buffer.length;
    const webpBytes = meta.bytes;
    const savedPercent = originalBytes > 0 ? Number(((1 - webpBytes / originalBytes) * 100).toFixed(1)) : 0;

    return {
      filename,
      finalPath,
      originalBytes,
      webpBytes,
      width: meta.width,
      height: meta.height,
      savedPercent
    };
  } finally {
    await fs.rm(tmpIn, { force: true }).catch(() => {});
    await fs.rm(tmpOut, { force: true }).catch(() => {});
  }
}

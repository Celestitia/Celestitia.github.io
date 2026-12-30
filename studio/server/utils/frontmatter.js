import yaml from 'js-yaml';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const KNOWN_KEYS = new Set([
  'title',
  'date',
  'updated',
  'categories',
  'category',
  'tags',
  'tag',
  'sticky',
  'top',
  'hidden',
  'mathjax',
  'comments',
  'description'
]);

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatLocalNow() {
  return formatLocalDate(new Date());
}

function normalizeDateString(val) {
  if (val == null || val === '') return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return formatLocalDate(val);
  }
  const str = String(val).trim();
  // Match "YYYY-MM-DD HH:mm:ss" or ISO string without shifting clock time
  const m = str.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  const dOnly = str.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dOnly) return `${dOnly[1]} 00:00:00`;
  return str;
}

function normalizeStringList(val) {
  if (val == null || val === '') return [];
  if (Array.isArray(val)) {
    return val
      .flatMap(item => (Array.isArray(item) ? item : [item]))
      .map(item => (item == null ? '' : String(item).trim()))
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    const t = val.trim();
    return t ? [t] : [];
  }
  return [String(val).trim()].filter(Boolean);
}

export function parseMarkdownFile(raw) {
  const normalizedRaw = String(raw || '').replace(/^\uFEFF/, '');
  const match = normalizedRaw.match(FRONTMATTER_RE);
  let data = {};
  let rawFrontmatter = '';
  let body = normalizedRaw;

  if (match) {
    rawFrontmatter = match[1];
    body = normalizedRaw.slice(match[0].length);
    const parsed = yaml.load(rawFrontmatter, { schema: yaml.JSON_SCHEMA });
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed;
    }
  }

  const rawCategories = data.categories !== undefined ? data.categories : data.category;
  const categoriesList = normalizeStringList(rawCategories);
  const rawTags = data.tags !== undefined ? data.tags : data.tag;
  const tagsList = normalizeStringList(rawTags);

  let sticky = null;
  if (data.sticky !== undefined && data.sticky !== null && data.sticky !== '' && data.sticky !== false) {
    const num = Number(data.sticky);
    sticky = Number.isFinite(num) && num > 0 ? num : null;
  }

  const extra = {};
  for (const [k, v] of Object.entries(data)) {
    if (!KNOWN_KEYS.has(k)) {
      extra[k] = v;
    }
  }

  return {
    meta: {
      title: data.title != null ? String(data.title) : '',
      date: normalizeDateString(data.date),
      updated: normalizeDateString(data.updated),
      category: categoriesList[0] || '',
      categories: categoriesList,
      tags: tagsList,
      sticky,
      hidden: Boolean(data.hidden === true || data.hidden === 'true'),
      mathjax: Boolean(data.mathjax === true || data.mathjax === 'true'),
      comments: data.comments === false ? false : undefined,
      description: data.description != null ? String(data.description) : '',
      extra
    },
    rawFrontmatter,
    body
  };
}

function yamlScalar(val) {
  const s = String(val);
  if (s === '') return '';
  // Quote if ambiguous or containing YAML syntax characters
  const needsQuote =
    /^(true|false|null|~|yes|no|on|off)$/i.test(s) ||
    /^-?\d+(\.\d+)?$/.test(s) ||
    /[:#\[\]{}&*!|>'"%@`,?]/.test(s) ||
    /^\s|\s$/.test(s) ||
    s.startsWith('- ');
  return needsQuote ? JSON.stringify(s) : s;
}

export function serializeMarkdownFile(meta, body) {
  const lines = ['---'];
  lines.push(`title: ${yamlScalar(meta.title || '')}`);

  const dateStr = normalizeDateString(meta.date) || formatLocalNow();
  lines.push(`date: ${dateStr}`);

  if (meta.updated) {
    lines.push(`updated: ${normalizeDateString(meta.updated)}`);
  }

  if (meta.description) {
    lines.push(`description: ${yamlScalar(meta.description)}`);
  }

  const categories = Array.isArray(meta.categories) && meta.categories.length
    ? meta.categories.map(s => String(s).trim()).filter(Boolean)
    : (meta.category && String(meta.category).trim() ? [String(meta.category).trim()] : []);

  if (categories.length === 1) {
    lines.push(`categories: ${yamlScalar(categories[0])}`);
  } else if (categories.length > 1) {
    lines.push('categories:');
    for (const c of categories) lines.push(`  - ${yamlScalar(c)}`);
  } else {
    lines.push('categories:');
  }

  const tags = Array.isArray(meta.tags)
    ? meta.tags.map(s => String(s).trim()).filter(Boolean)
    : [];
  if (tags.length > 0) {
    lines.push('tags:');
    for (const t of tags) lines.push(`  - ${yamlScalar(t)}`);
  } else {
    lines.push('tags:');
  }

  if (meta.sticky !== null && meta.sticky !== undefined && meta.sticky !== '' && Number(meta.sticky) > 0) {
    lines.push(`sticky: ${Number(meta.sticky)}`);
  }

  if (meta.hidden === true) {
    lines.push('hidden: true');
  }

  if (meta.mathjax === true) {
    lines.push('mathjax: true');
  }

  if (meta.comments === false) {
    lines.push('comments: false');
  }

  if (meta.extra && typeof meta.extra === 'object') {
    const extraEntries = Object.entries(meta.extra);
    if (extraEntries.length > 0) {
      const dumped = yaml.dump(Object.fromEntries(extraEntries), {
        lineWidth: -1,
        noRefs: true,
        quotingType: '"'
      }).trimEnd();
      if (dumped) lines.push(dumped);
    }
  }

  lines.push('---');
  const cleanBody = String(body ?? '').replace(/\r\n/g, '\n');
  return lines.join('\n') + '\n' + cleanBody;
}

export function countWords(markdown) {
  let text = String(markdown || '');
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`[^`]*`/g, ' ');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/[#>*_~\-]/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
}

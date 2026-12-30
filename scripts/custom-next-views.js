'use strict';

/**
 * 无需修改 node_modules/hexo-theme-next，在 generateBefore 阶段幂等地注入自定义视图片段。
 * - index.njk: 仅在首页第一页插入自定义标题区域（不使用 .post-block，避免与卡片及动画冲突）
 * - category.njk: 在分类标题下方显示 category_descriptions.yml 中的简介
 * - archive.njk: 自定义归档页顶部提示文案
 */
function patchView(hexo, viewName, guardToken, transform) {
  const view = hexo.theme.getView(viewName);
  if (!view || !view.data || typeof view.data._content !== 'string') {
    hexo.log.warn(`[custom-next-views] 未找到视图 ${viewName}，已跳过自定义注入。`);
    return;
  }

  const original = view.data._content;
  if (original.includes(guardToken)) {
    return;
  }

  const updated = transform(original);
  if (updated === original) {
    hexo.log.warn(`[custom-next-views] 视图 ${viewName} 未匹配到预期的锚点，可能因 NexT 版本更新而需要同步调整。`);
    return;
  }

  hexo.theme.setView(viewName, updated);
}

hexo.on('generateBefore', () => {
  patchView(hexo, 'index.njk', 'custom-index-header', content => {
    const anchor = '{% block content %}';
    if (!content.includes(anchor)) return content;
    const snippet = `${anchor}

  {%- if page.current == 1 %}
    <div class="custom-index-header">
      <div class="main-title" role="heading" aria-level="2">{{ site.data.site_custom.hero_title if (site.data.site_custom and site.data.site_custom.hero_title) else '幻境一瞬' }}</div>
      <p class="sub-title">{{ site.data.site_custom.hero_subtitle if (site.data.site_custom and site.data.site_custom.hero_subtitle) else '在这找到所有的奇思妙想' }}</p>
    </div>
  {%- endif %}`;
    return content.replace(anchor, snippet);
  });

  patchView(hexo, 'category.njk', 'category-description', content => {
    const anchor = '</h1>';
    if (!content.includes(anchor)) return content;
    const snippet = `${anchor}
        <p class="collection-header category-description">
          {%- if site.data.category_descriptions and site.data.category_descriptions[page.category] %}
            {{- site.data.category_descriptions[page.category] }}
          {%- else %}
            探索 {{ page.category }} 分类下的内容
          {%- endif %}
        </p>`;
    return content.replace(anchor, snippet);
  });

  patchView(hexo, 'archive.njk', 'custom-archive-header', content => {
    const anchor = `<span class="collection-header">{{ __('cheers.' + cheers) }}! {{ _p('counter.archive_posts', site.posts.length) }} {{ __('keep_on') }}</span>`;
    if (!content.includes(anchor)) return content;
    const replacement = `<span class="collection-header custom-archive-header">
          已归档文章总数：{{ site.posts.length }} (不包含测试页面)
          <br>
          {{ site.data.site_custom.archive_subtitle if (site.data.site_custom and site.data.site_custom.archive_subtitle) else '想要看些什么？' }}
        </span>`;
    return content.replace(anchor, replacement);
  });
});

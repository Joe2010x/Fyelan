#!/usr/bin/env node
'use strict';

/**
 * Build the /writing section (Radius / 半径) from Markdown.
 *
 * Sources:  writing/posts/<slug>/{meta.json,en.md,zh.md}
 * Output:   writing/index.html, writing/zh/index.html,
 *           writing/<slug>/index.html, writing/zh/<slug>/index.html   (status: published)
 *           writing/_preview/...                                        (status != published, noindex)
 *           writing/rss.xml, writing/zh/rss.xml, writing/sitemap.xml
 *
 * Run: npm run build:writing
 */

const fs = require('fs');
const path = require('path');
const { marked } = require('marked');

const ROOT = path.resolve(__dirname, '..');
const WRITING = path.join(ROOT, 'writing');
const POSTS = path.join(WRITING, 'posts');
const SITE = 'https://www.fyelan.com';

marked.use({ gfm: true, breaks: false });

const L = {
  en: {
    htmlLang: 'en',
    brandSub: 'RADIUS',
    kicker: 'NOTES BY JOE · FROM WITHIN REACH',
    tagline: 'Notes from within reach — AI, everyday life, and the North.',
    intro: 'Two kinds of notes: how technology lands in ordinary life, and field notes from an observer. Words and images, irregularly updated.',
    latest: 'Latest',
    allNotes: 'All notes',
    all: 'All',
    readMore: 'Read the note',
    minRead: 'min read',
    back: 'All notes',
    langOther: '中文',
    emptyTitle: 'The first note is on its way.',
    emptyBody: 'A small seed has been planted. Check back soon.',
    preview: 'PREVIEW · DRAFT — NOT PUBLISHED',
    thanks: 'Thanks for reading.',
    reply: 'Reply by email',
    otherLang: 'Read in 中文',
    personal: 'Personal views by Joe · fyelan.com',
    rss: 'RSS',
    home: 'fyelan.com ↗',
  },
  zh: {
    htmlLang: 'zh-CN',
    brandSub: 'RADIUS',
    kicker: 'JOE 的写作 · 生活半径之内',
    tagline: 'AI、日常，与北欧生活半径里的观察。',
    intro: '这里写两件事：技术怎样落进日常，以及一个 INTJ 观察者的手记。文字和图片，不定期更新。',
    latest: '最新',
    allNotes: '全部文章',
    all: '全部',
    readMore: '阅读全文',
    minRead: '分钟读完',
    back: '全部文章',
    langOther: 'English',
    emptyTitle: '第一篇正在写。',
    emptyBody: '种子已经种下，过几天再来看看。',
    preview: '预览草稿 · PREVIEW — 尚未发布',
    thanks: '谢谢你读到这里。',
    reply: '写信给我',
    otherLang: 'Read in English',
    personal: 'Joe 的个人笔记 · fyelan.com',
    rss: 'RSS',
    home: 'fyelan.com ↗',
  },
};

const TAG_LABELS = {
  '半径内': { en: 'Within Reach', zh: '半径内' },
  '手记': { en: 'Field Notes', zh: '手记' },
  ai: { en: 'AI', zh: 'AI' },
  life: { en: 'Life', zh: '生活' },
  writing: { en: 'Writing', zh: '写作' },
  making: { en: 'Making', zh: '造物' },
  film: { en: 'Film', zh: '电影' },
  games: { en: 'Games', zh: '游戏' },
  nordic: { en: 'Nordic', zh: '北欧' },
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function tagLabel(tag, lang) {
  return (TAG_LABELS[tag] && TAG_LABELS[tag][lang]) || tag;
}
function fmtDate(iso, lang) {
  const d = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return iso;
  if (lang === 'zh') return `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function readingTime(md, lang) {
  const text = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.match(/[A-Za-z0-9'’]+/g) || []).length;
  if (lang === 'zh') return Math.max(1, Math.round(cjk / 350 + words / 200));
  return Math.max(1, Math.round(words / 220));
}

function renderMarkdown(md) {
  const html = marked.parse(md);
  return html.replace(/<p>(<img\b[^>]*>)<\/p>/g, (_m, img) => {
    const src = (img.match(/\bsrc="([^"]*)"/) || [])[1] || '';
    const alt = (img.match(/\balt="([^"]*)"/) || [])[1] || '';
    return `<figure class="w-figure"><img src="${src}" alt="${alt}" loading="lazy" decoding="async">` +
      (alt ? `<figcaption>${alt}</figcaption>` : '') + '</figure>';
  });
}

function readPosts() {
  if (!fs.existsSync(POSTS)) return [];
  const posts = [];
  for (const name of fs.readdirSync(POSTS).sort()) {
    const dir = path.join(POSTS, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const metaPath = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (!/^[a-z0-9][a-z0-9-]{0,70}$/.test(meta.slug || '')) {
      console.warn(`skip ${name}: invalid slug`);
      continue;
    }
    const md = {};
    for (const lang of ['en', 'zh']) {
      const p = path.join(dir, `${lang}.md`);
      if (fs.existsSync(p)) md[lang] = fs.readFileSync(p, 'utf8');
    }
    const title = { en: meta.title_en, zh: meta.title_zh };
    const summary = { en: meta.summary_en, zh: meta.summary_zh };
    if (!title.en || !title.zh || !summary.en || !summary.zh) {
      console.warn(`skip ${name}: missing bilingual title/summary`);
      continue;
    }
    posts.push({
      slug: meta.slug,
      dir,
      meta,
      md,
      title,
      summary,
      date: meta.date || '2026-01-01',
      status: meta.status === 'published' ? 'published' : 'draft',
      featured: !!meta.featured,
      tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
      cover: { en: meta.cover_en || '', zh: meta.cover_zh || meta.cover_en || '' },
      coverAlt: { en: meta.cover_alt_en || title.en, zh: meta.cover_alt_zh || title.zh },
    });
  }
  posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.slug.localeCompare(b.slug)));
  return posts;
}

function indexRel(lang, preview) {
  const base = preview ? '_preview/' : '';
  return `${base}${lang === 'zh' ? 'zh/' : ''}index.html`;
}
function indexHref(lang, preview) {
  const base = preview ? '/writing/_preview/' : '/writing/';
  return `${base}${lang === 'zh' ? 'zh/' : ''}`;
}
function postRel(post, lang, preview) {
  const base = preview ? '_preview/' : '';
  return `${base}${lang === 'zh' ? 'zh/' : ''}${post.slug}/index.html`;
}
function postHref(post, lang, preview) {
  const base = preview ? '/writing/_preview/' : '/writing/';
  return `${base}${lang === 'zh' ? 'zh/' : ''}${post.slug}/`;
}
function rssHref(lang) {
  return lang === 'zh' ? '/writing/zh/rss.xml' : '/writing/rss.xml';
}

function head({ lang, title, summary, canonical, altHref, ogImage, preview, rssLang }) {
  const t = L[lang];
  const alternates = altHref ? [
    `<link rel="alternate" hreflang="en" href="${esc(altHref.en)}">`,
    `<link rel="alternate" hreflang="zh-CN" href="${esc(altHref.zh)}">`,
    `<link rel="alternate" hreflang="x-default" href="${esc(altHref.en)}">`,
  ].join('\n  ') : '';
  return `<!DOCTYPE html>
<html lang="${t.htmlLang}" data-theme="light">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(summary)}">
  <link rel="canonical" href="${esc(canonical)}">
  ${alternates}
  <link rel="alternate" type="application/rss+xml" title="半径 Radius" href="${rssHref(rssLang || lang)}">
  <meta name="robots" content="${preview ? 'noindex,nofollow' : 'index,follow'}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(summary)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${esc(canonical)}">
  ${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : ''}
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&family=Noto+Sans+SC:wght@400;500;600&family=Noto+Serif+SC:wght@600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles/main.css">
  <link rel="stylesheet" href="/styles/writing.css">
  <script>(function(){try{var t=localStorage.getItem('fyelan-theme');if(!t){t=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';}document.documentElement.setAttribute('data-theme',t);}catch(e){}})();</script>
</head>`;
}

function siteHeader(lang, preview, langSwitchHref, langSwitchLabel) {
  const t = L[lang];
  const home = indexHref(lang, preview);
  return `
  ${preview ? `<div class="w-previewbar">${esc(t.preview)}</div>` : ''}
  <header class="w-header">
    <div class="w-container w-nav">
      <a class="w-brand" href="${home}" aria-label="半径 Radius">
        <span class="w-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="34" height="34" fill="none">
            <circle cx="20" cy="20" r="17" stroke="currentColor" stroke-width="1.4" opacity=".35"/>
            <circle cx="20" cy="20" r="11.5" stroke="currentColor" stroke-width="1.4" opacity=".55"/>
            <circle cx="20" cy="20" r="5.5" fill="currentColor"/>
            <circle cx="34.5" cy="12" r="3" fill="#e85d3f"/>
          </svg>
        </span>
        <span class="w-brandtext"><b>${lang === 'zh' ? '半径' : 'Radius'}</b><span>${t.brandSub}</span></span>
      </a>
      <nav class="w-navright" aria-label="Writing navigation">
        <a class="w-navlink" href="${langSwitchHref}">${esc(langSwitchLabel || t.langOther)}</a>
        <a class="w-navlink" href="${rssHref(lang)}">${t.rss}</a>
        <button class="w-themebtn" id="w-theme" type="button" aria-label="Toggle colour theme" title="Toggle theme">◐</button>
        <a class="w-navlink w-out" href="https://www.fyelan.com/">${t.home}</a>
      </nav>
    </div>
  </header>`;
}

function siteFooter(lang) {
  const t = L[lang];
  return `
  <footer class="w-footer">
    <div class="w-container w-footerinner">
      <span>© 2026 ${lang === 'zh' ? '半径 Radius' : 'Radius'} · ${esc(t.personal)}</span>
      <span><a href="${rssHref(lang)}">RSS</a> · <a href="mailto:info@fyelan.com">info@fyelan.com</a></span>
    </div>
  </footer>
  <script>
  (function () {
    var btn = document.getElementById('w-theme');
    if (btn) btn.addEventListener('click', function () {
      var root = document.documentElement;
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('fyelan-theme', next); } catch (e) {}
    });
    var bar = document.getElementById('w-progress');
    if (bar) {
      var update = function () {
        var h = document.documentElement;
        var max = h.scrollHeight - h.clientHeight;
        var p = max > 0 ? Math.min(1, h.scrollTop / max) : 0;
        bar.style.transform = 'scaleX(' + p + ')';
      };
      window.addEventListener('scroll', update, { passive: true });
      update();
    }
    var filters = document.querySelectorAll('[data-filter]');
    if (filters.length) {
      filters.forEach(function (b) {
        b.addEventListener('click', function () {
          var f = b.getAttribute('data-filter');
          filters.forEach(function (x) { x.classList.toggle('is-active', x === b); });
          document.querySelectorAll('[data-post-tags]').forEach(function (card) {
            var tags = (card.getAttribute('data-post-tags') || '').split(',');
            card.hidden = !(f === 'all' || tags.indexOf(f) >= 0);
          });
        });
      });
    }
  })();
  </script>`;
}

function tagChips(post, lang) {
  return `<div class="w-tags">${post.tags.map((t) => `<span class="w-tag">${esc(tagLabel(t, lang))}</span>`).join('')}</div>`;
}

function postCard(post, lang, preview) {
  const href = postHref(post, lang, preview);
  const cover = post.cover[lang];
  return `<article class="w-card" data-post-tags="${esc(post.tags.join(','))}">
    <a class="w-cardcover" href="${href}" tabindex="-1" aria-hidden="true">
      ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<span class="w-nocover">半径</span>'}
    </a>
    <div class="w-cardbody">
      ${tagChips(post, lang)}
      <h3><a href="${href}">${esc(post.title[lang])}</a></h3>
      <p>${esc(post.summary[lang])}</p>
      <div class="w-meta">${esc(fmtDate(post.date, lang))} · ${readingTime(post.md[lang] || '', lang)} ${esc(L[lang].minRead)}</div>
    </div>
  </article>`;
}

function renderIndex(lang, posts, { preview = false } = {}) {
  const t = L[lang];
  const canonical = `${SITE}${indexHref(lang, false)}`;
  const altHref = {
    en: `${SITE}/writing/`,
    zh: `${SITE}/writing/zh/`,
  };
  const langSwitchHref = indexHref(lang === 'en' ? 'zh' : 'en', preview);
  const allTags = [];
  posts.forEach((p) => p.tags.forEach((tag) => { if (!allTags.includes(tag)) allTags.push(tag); }));
  const featured = posts[0];
  const rest = posts.slice(1);
  const empty = `<div class="w-empty"><h2>${esc(t.emptyTitle)}</h2><p>${esc(t.emptyBody)}</p></div>`;

  let body = '';
  if (posts.length) {
    body += `<section class="w-feature">
      <a class="w-featurecover" href="${postHref(featured, lang, preview)}">
        ${featured.cover[lang] ? `<img src="${esc(featured.cover[lang])}" alt="${esc(featured.coverAlt[lang])}">` : ''}
      </a>
      <div class="w-featurebody">
        <div class="w-eyebrow">${esc(t.latest)}</div>
        ${tagChips(featured, lang)}
        <h2><a href="${postHref(featured, lang, preview)}">${esc(featured.title[lang])}</a></h2>
        <p class="w-featuresummary">${esc(featured.summary[lang])}</p>
        <div class="w-meta">${esc(fmtDate(featured.date, lang))} · ${readingTime(featured.md[lang] || '', lang)} ${esc(t.minRead)}</div>
        <a class="w-readmore" href="${postHref(featured, lang, preview)}">${esc(t.readMore)} <span aria-hidden="true">→</span></a>
      </div>
    </section>`;
    if (rest.length) body += `<section class="w-grid">${rest.map((p) => postCard(p, lang, preview)).join('')}</section>`;
  } else {
    body += empty;
  }

  const filters = posts.length && allTags.length ? `<div class="w-filters" role="group" aria-label="Filter notes">
    <button type="button" class="w-filter is-active" data-filter="all">${esc(t.all)}</button>
    ${allTags.map((tag) => `<button type="button" class="w-filter" data-filter="${esc(tag)}">${esc(tagLabel(tag, lang))}</button>`).join('')}
  </div>` : '';

  return `${head({ lang, title: lang === 'zh' ? '半径 Radius — 生活半径里的观察' : 'Radius — Notes from within reach',
    summary: t.intro, canonical, altHref, preview, rssLang: lang })}
<body class="w-body${preview ? ' w-ispreview' : ''}">
  ${siteHeader(lang, preview, langSwitchHref, t.langOther)}
  <main class="w-container w-index">
    <section class="w-masthead">
      <div class="w-kicker">${esc(t.kicker)}</div>
      <h1 class="w-masttitle">${lang === 'zh' ? '半径' : 'Radius'}</h1>
      <p class="w-tagline">${esc(t.tagline)}</p>
      <p class="w-intro">${esc(t.intro)}</p>
    </section>
    ${filters}
    ${body}
  </main>
  ${siteFooter(lang)}
</body>
</html>`;
}

function renderPost(lang, post, { preview = false } = {}) {
  const t = L[lang];
  const other = lang === 'en' ? 'zh' : 'en';
  const canonical = `${SITE}${postHref(post, lang, false)}`;
  const altHref = {
    en: `${SITE}${postHref(post, 'en', false)}`,
    zh: `${SITE}${postHref(post, 'zh', false)}`,
  };
  const langSwitchHref = postHref(post, other, preview);
  const md = post.md[lang] || post.md[other] || '';
  const mins = readingTime(md, lang);
  const cover = post.cover[lang];
  const coverAlt = post.coverAlt[lang];
  const heroImage = cover ? `${SITE}${cover}` : '';
  return `${head({
    lang, title: `${post.title[lang]} · ${lang === 'zh' ? '半径' : 'Radius'}`, summary: post.summary[lang],
    canonical, altHref, ogImage: heroImage, preview, rssLang: lang,
  })}
<body class="w-body w-articlepage${preview ? ' w-ispreview' : ''}">
  <div class="w-progress" id="w-progress" aria-hidden="true"></div>
  ${siteHeader(lang, preview, langSwitchHref, lang === 'zh' ? 'English' : '中文')}
  <main class="w-container w-article">
    <div class="w-articlebar">
      <a class="w-back" href="${indexHref(lang, preview)}">← ${esc(t.back)}</a>
      <a class="w-langlink" href="${langSwitchHref}">${esc(t.otherLang)}</a>
    </div>
    <header class="w-articlehead">
      ${tagChips(post, lang)}
      <h1 class="w-articletitle">${esc(post.title[lang])}</h1>
      <p class="w-articledek">${esc(post.summary[lang])}</p>
      <div class="w-meta">${esc(fmtDate(post.date, lang))} · ${mins} ${esc(t.minRead)} · Joe</div>
    </header>
    ${cover ? `<figure class="w-hero"><img src="${esc(cover)}" alt="${esc(coverAlt)}" decoding="async"></figure>` : ''}
    <div class="w-prose">${renderMarkdown(md)}</div>
    <section class="w-end">
      <div class="w-endrule"></div>
      <p class="w-endlead">${esc(t.thanks)}</p>
      <p class="w-endlinks">
        <a href="mailto:info@fyelan.com?subject=${encodeURIComponent((lang === 'zh' ? '读了《' : 'Re: ') + post.title[lang] + (lang === 'zh' ? '》' : ''))}">${esc(t.reply)}</a>
        <span>·</span>
        <a href="${langSwitchHref}">${esc(t.otherLang)}</a>
        <span>·</span>
        <a href="${indexHref(lang, preview)}">${esc(t.back)}</a>
      </p>
    </section>
  </main>
  ${siteFooter(lang)}
</body>
</html>`;
}

function renderRss(lang, posts) {
  const title = lang === 'zh' ? '半径 Radius · 中文' : 'Radius · English';
  const link = `${SITE}${indexHref(lang, false)}`;
  const desc = L[lang].intro;
  const items = posts.map((p) => `    <item>
      <title>${escXml(p.title[lang])}</title>
      <link>${escXml(`${SITE}${postHref(p, lang, false)}`)}</link>
      <guid isPermaLink="true">${escXml(`${SITE}${postHref(p, lang, false)}`)}</guid>
      <pubDate>${new Date(p.date + 'T09:00:00Z').toUTCString()}</pubDate>
      <description>${escXml(p.summary[lang])}</description>
    </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escXml(title)}</title>
    <link>${escXml(link)}</link>
    <description>${escXml(desc)}</description>
    <language>${lang === 'zh' ? 'zh-CN' : 'en'}</language>
    <atom:link href="${escXml(`${SITE}${rssHref(lang)}`)}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

function renderSitemap(posts) {
  const urls = [];
  for (const lang of ['en', 'zh']) {
    urls.push(`  <url><loc>${SITE}${indexHref(lang, false)}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`);
  }
  for (const p of posts) {
    for (const lang of ['en', 'zh']) {
      const loc = `${SITE}${postHref(p, lang, false)}`;
      const en = `${SITE}${postHref(p, 'en', false)}`;
      const zh = `${SITE}${postHref(p, 'zh', false)}`;
      urls.push(`  <url><loc>${loc}</loc><lastmod>${p.date}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority>
    <xhtml:link rel="alternate" hreflang="en" href="${en}"/>
    <xhtml:link rel="alternate" hreflang="zh-CN" href="${zh}"/>
  </url>`);
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join('\n')}
</urlset>
`;
}

function write(rel, content) {
  const file = path.join(WRITING, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function main() {
  fs.mkdirSync(WRITING, { recursive: true });
  fs.rmSync(path.join(WRITING, '_preview'), { recursive: true, force: true });
  const posts = readPosts();
  const published = posts.filter((p) => p.status === 'published');
  const drafts = posts.filter((p) => p.status !== 'published');

  // Public index: published only.
  for (const lang of ['en', 'zh']) {
    write(indexRel(lang, false), renderIndex(lang, published, { preview: false }));
    write(`rss.xml`.replace('rss.xml', lang === 'zh' ? 'zh/rss.xml' : 'rss.xml'), renderRss(lang, published));
  }
  // Published posts.
  for (const p of published) {
    for (const lang of ['en', 'zh']) {
      write(postRel(p, lang, false), renderPost(lang, p, { preview: false }));
    }
  }
  // Draft previews (noindex, not listed in public index/RSS/sitemap).
  if (drafts.length) {
    for (const lang of ['en', 'zh']) {
      write(indexRel(lang, true), renderIndex(lang, drafts, { preview: true }));
    }
    for (const p of drafts) {
      for (const lang of ['en', 'zh']) {
        write(postRel(p, lang, true), renderPost(lang, p, { preview: true }));
      }
    }
  }
  write('sitemap.xml', renderSitemap(published));

  console.log(`writing: ${published.length} published, ${drafts.length} draft(s) -> writing/`);
  if (drafts.length) console.log(`preview: /writing/_preview/ (EN) and /writing/_preview/zh/ (ZH)`);
}

main();

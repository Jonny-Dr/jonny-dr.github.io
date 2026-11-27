const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { marked } = require('marked');

marked.setOptions({
    gfm: true,
    breaks: true,
    headerIds: true,
    mangle: false,
    sanitize: false
});

class MarkdownParser {
    static parseMarkdown(filePath) {
        const content = fs.readFileSync(filePath, 'utf8');

        const frontMatter = this.extractFrontMatter(content);

        const cleanContent = content.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();

        let title = frontMatter.title;
        if (!title) {
            const hashTitleMatch = content.match(/^#\s+(.*)$/m);
            if (hashTitleMatch) {
                title = hashTitleMatch[1];
            } else {
                const fileName = path.basename(filePath, '.md');
                title = fileName.replace(/-/g, ' ');
            }
        }
        if (!title) {
            title = '无标题';
        }

        let date = frontMatter.date || '';
        if (!date) {
            const dateMatch = content.match(/^date:\s+(\d{4}-\d{2}-\d{2})$/m);
            if (dateMatch) {
                date = dateMatch[1];
            } else {
                const fileName = path.basename(filePath, '.md');
                const dateMatchFromFile = fileName.match(/^(\d{4}-\d{2}-\d{2})/);
                if (dateMatchFromFile) {
                    date = dateMatchFromFile[1];
                } else {
                    const now = new Date();
                    date = now.toISOString().split('T')[0];
                }
            }
        }

        const primaryCategory = frontMatter.category || '';
        let categories = frontMatter.categories || (primaryCategory ? [primaryCategory] : []);
        if (!categories.length) {
            const categoryMatch = content.match(/^categories:\s+\[(.*?)\]$/m);
            if (categoryMatch) {
                categories = categoryMatch[1].split(',').map(cat => cat.trim().replace(/['"]/g, ''));
            }
        }

        let languages = frontMatter.languages || [];
        if (!languages.length) {
            const languageMatch = content.match(/^languages:\s+\[(.*?)\]$/m);
            if (languageMatch) {
                languages = languageMatch[1].split(',').map(lang => lang.trim().replace(/['"]/g, ''));
            }
        }

        let tags = frontMatter.tags || [];
        if (!tags.length) {
            const tagMatch = content.match(/^tags:\s+\[(.*?)\]$/m);
            if (tagMatch) {
                tags = tagMatch[1].split(',').map(tag => tag.trim().replace(/['"]/g, ''));
            }
        }

        let originalLink = frontMatter.originalLink || '';
        if (!originalLink) {
            const linkMatch = content.match(/^originalLink:\s+([^\n]+)$/m);
            if (linkMatch) {
                originalLink = linkMatch[1].trim();
            }
        }

        let excerpt = frontMatter.excerpt || '';
        if (!excerpt) {
            // 没有摘要的旧文章从正文取纯文本，跳过标题、代码、表格和分隔线。
            const prose = cleanContent
                .replace(/```[\s\S]*?```/g, '')
                .replace(/^#{1,6}\s+.*$/gm, '')
                .replace(/^\s*\|.*\|\s*$/gm, '')
                .replace(/^ {0,3}(?:[-*_]\s*){3,}$/gm, '');
            const plainText = this.stripMarkdown(prose).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
            excerpt = plainText.slice(0, 100) + (plainText.length > 100 ? '…' : '');
        }

        return {
            title,
            date,
            categories,
            primaryCategory,
            tags,
            languages,
            originalLink,
            excerpt,
            content: cleanContent,
            frontMatter
        };
    }

    static extractFrontMatter(content) {
        const block = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        if (!block) return {};
        const result = {};
        const lines = block[1].split(/\r?\n/);
        const scalar = value => {
            const text = value.trim();
            if (text.length >= 2 && text[0] === '"' && text[text.length - 1] === '"') return text.slice(1, -1).replace(/\\(["\\])/g, '$1');
            if (text.length >= 2 && text[0] === "'" && text[text.length - 1] === "'") return text.slice(1, -1).replace(/''/g, "'");
            if (text === 'null' || text === '~') return '';
            return text.replace(/\s+#.*$/, '').trim();
        };
        const parseInlineArray = value => {
            const items = [];
            let item = '', quote = null, escaped = false;
            for (const char of value.slice(1, -1)) {
                if (escaped) { item += char; escaped = false; continue; }
                if (char === '\\' && quote === '"') { item += char; escaped = true; continue; }
                if ((char === '"' || char === "'") && (!quote || quote === char)) { quote = quote ? null : char; item += char; continue; }
                if (char === ',' && !quote) { if (item.trim()) items.push(scalar(item)); item = ''; continue; }
                item += char;
            }
            if (item.trim()) items.push(scalar(item));
            return items;
        };
        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(/^([\w-]+):(?:\s*(.*))?$/);
            if (!match) continue;
            const [, key, raw = ''] = match;
            const value = raw.trim();
            if (value === '|' || value === '>') {
                const parts = [];
                while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) parts.push(lines[++i].trim());
                result[key] = parts.join(value === '>' ? ' ' : '\n');
            } else if (!value && i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
                const items = [];
                while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) items.push(scalar(lines[++i].replace(/^\s+-\s+/, '')));
                result[key] = items;
            } else if (value.startsWith('[') && value.endsWith(']')) {
                result[key] = parseInlineArray(value);
            } else {
                result[key] = scalar(value);
            }
        }
        return result;
    }

    // 生成与目录锚点一致的标题 id（形如 1-先建立正确的模型认知）。
    // 规则与 GitHub 相同：英文标点和中英文标点整体去掉，空白转成连字符。
    static slugifyHeading(text) {
        return text
            .replace(/<[^>]+>/g, '')
            .replace(/&[a-z#0-9]+;/gi, ' ')
            .trim()
            .toLowerCase()
            .replace(/[!"#$%&'()*+,.\/:;<=>?@\[\\\]^`{|}~]/g, '')
            .replace(/[\u2000-\u206F\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]/g, '')
            .replace(/\s+/g, '-');
    }

    // 为正文标题补充 id，让文章内的目录锚点可以跳转。
    static addHeadingIds(html) {
        const used = new Map();
        return html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g, (match, level, inner) => {
            const slug = this.slugifyHeading(inner);
            if (!slug) return match;
            const count = used.get(slug) || 0;
            used.set(slug, count + 1);
            const id = count ? `${slug}-${count}` : slug;
            return `<h${level} id="${id}">${inner}</h${level}>`;
        });
    }

    static markdownToHtml(markdown, basePath = '', markdownPath = '', htmlPath = '') {
        let html = marked.parse(markdown);

        // 站内 Markdown 互相链接时指向生成的 HTML 页面；输出保持 md/ 的子目录结构，
        // 因此相对链接只需把扩展名换成 .html。
        html = html.replace(/href="((?!#|https?:|mailto:|tel:|\/\/|\/)[^"]*?)\.md((?:\?[^"#]*)?(?:#[^"]*)?)"/g,
            (match, target, suffix) => `href="${target}.html${suffix}"`);
        html = this.addHeadingIds(html);

        if (markdownPath && htmlPath) {
            const mdDir = path.dirname(markdownPath);
            const htmlDir = path.dirname(htmlPath);
            const relativePath = path.relative(htmlDir, mdDir).replace(/\\/g, '/') || '.';

            html = html.replace(/<img([^>]+)src="assets\/([^"]+)"([^>]*)>/g, (match, before, fileName, after) => {
                return `<img${before}src="${relativePath}/assets/${fileName}"${after}>`;
            });

            html = html.replace(/<img([^>]+)src="([^"]+)"([^>]*)>/g, (match, before, imgPath, after) => {
                if (!imgPath.startsWith('http') && !imgPath.startsWith('https') && !imgPath.startsWith('/')) {
                    return `<img${before}src="${basePath}/${imgPath}"${after}>`;
                }
                return match;
            });
        }

        html = html.replace(/<img([^>]+)src="([^"]+)"([^>]*)>/g, (match, before, imgPath, after) => {
            if (imgPath.startsWith('/Users/') || imgPath.startsWith('/home/') || 
                imgPath.startsWith('C:\\') || imgPath.startsWith('D:\\')) {
                const fileName = imgPath.split('/').pop().split('\\').pop();
                return `<div class="image-placeholder" style="padding: 2rem; background: var(--card-bg); border: 2px dashed var(--border); border-radius: 8px; text-align: center; color: #888; margin: 1rem 0;">\n                    <div style="font-size: 2rem; margin-bottom: 0.5rem;">🖼️</div>\n                    <div>图片: ${fileName}</div>\n                    <div style="font-size: 0.85rem; margin-top: 0.5rem;">(本地路径图片无法显示)</div>\n                </div>`;
            }
            return match;
        });

        html = html.replace(/<pre><code>/g, '<pre><code class="language-plaintext">');
        html = html.replace(/<table>/g, '<table class="markdown-table">');
        html = html.replace(/<blockquote>/g, '<blockquote class="markdown-blockquote">');
        html = html.replace(/<hr>/g, '<hr class="markdown-hr">');
        html = html.replace(/<ul>/g, '<ul class="markdown-list">');
        html = html.replace(/<ol>/g, '<ol class="markdown-ordered-list">');

        html = html.replace(/\n{3,}/g, '\n\n');

        return html;
    }

    static versionAssets(html) {
        const root = path.join(__dirname, '..');
        const versions = new Map(['css/common.css', 'js/theme.js'].map(asset => [
            asset, createHash('sha256').update(fs.readFileSync(path.join(root, asset))).digest('hex').slice(0, 10)
        ]));
        return html.replace(/((?:href|src)="[^"?]*?(css\/common\.css|js\/theme\.js))(?:\?v=[^"\s]*)?"/g,
            (_, prefix, asset) => `${prefix}?v=${versions.get(asset)}"`);
    }

    static escapeHtml(text) {
        if (typeof text !== 'string') text = String(text);
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    static stripMarkdown(markdown) {
        let text = markdown.replace(/```[\s\S]*?```/g, '');
        text = text.replace(/`([^`]+)`/g, '$1');
        text = text.replace(/!\[[^\]]*\]\([^)]+\)/g, '');
        text = text.replace(/\[([^\]]*)\]\([^)]+\)/g, '$1');
        text = text.replace(/^#{1,6}\s+/gm, '');
        text = text.replace(/^\s*>\s?/gm, '');
        text = text.replace(/\*\*|\*/g, '');
        text = text.replace(/^-\s+|^\d+\.\s+/gm, '');
        text = text.replace(/\n{2,}/g, '\n');

        return text.trim();
    }

    static generateHtmlFromMarkdown(markdownPath, htmlPath, options = {}) {
        const parsed = this.parseMarkdown(markdownPath);
        const { title, date, primaryCategory, categories, tags, languages, originalLink, content } = parsed;

        const htmlDir = path.dirname(htmlPath);
        // 本脚本位于 js/ 目录下，项目根目录是其上一级
        const projectRoot = path.join(__dirname, '..');
        const basePath = path.relative(htmlDir, projectRoot).replace(/\\/g, '/') || '.';

        const htmlContent = this.markdownToHtml(content, basePath, markdownPath, htmlPath);

        const navTemplate = options.navTemplate || this.getDefaultNavTemplate(basePath);
        // navTemplate 已通过 readNavTemplate(basePath) 处理过 {{basePath}}，这里直接使用
        const relativeNav = navTemplate;

        let tagsHtml = '';
        const displayCategory = primaryCategory || categories[0] || '';
        if (displayCategory || tags.length > 0 || languages.length > 0) {
            tagsHtml = `
        <div class="post-tags">
          ${displayCategory ? `<span class="post-tag category">${displayCategory}</span>` : ''}
          ${tags.map(tag => `<span class="post-tag">${tag}</span>`).join(' ')}
          ${languages.map(lang => `<span class="post-tag language">${lang}</span>`).join(' ')}
        </div>`;
        }

        let originalLinkHtml = '';
        if (originalLink) {
            originalLinkHtml = `
        <div class="post-original-link">
          <strong>原文链接：</strong><a href="${originalLink}" target="_blank" rel="noopener">${originalLink}</a>
        </div>`;
        }

        const htmlTemplate = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} | 北辰</title>
  <link rel="stylesheet" href="${basePath}/css/common.css">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.7.0/styles/github.min.css">
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.7.0/highlight.min.js"></script>
  <script>hljs.highlightAll();</script>
  <style>
    .post-content {
      max-width: 760px;
      margin: 0 auto;
      line-height: 1.9;
    }
    .post-header {
      margin-bottom: 2rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--border);
    }
    .post-header h1 {
      display: block;
      font-size: clamp(1.6rem, 3vw, 2.2rem);
      line-height: 1.45;
      margin-bottom: 0.8rem;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .post-meta {
      color: var(--muted);
      font-size: 0.85rem;
      margin-bottom: 1rem;
    }
    .post-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin-bottom: 1rem;
    }
    .post-tag {
      background: var(--accent-soft);
      color: var(--muted);
      padding: 0.2rem 0.6rem;
      border-radius: 5px;
      font-size: 0.8rem;
      font-weight: 400;
    }
    .post-tag.category {
      background: rgba(72, 187, 120, 0.1);
      color: #48bb78;
    }
    .post-tag.language {
      background: rgba(237, 137, 54, 0.1);
      color: #ed8936;
    }
    .post-body {
      margin-bottom: 2rem;
      font-size: 1.0625rem;
      overflow-wrap: anywhere;
    }
    .post-body h1,
    .post-body h2,
    .post-body h3,
    .post-body h4 {
      display: block;
      line-height: 1.5;
      scroll-margin-top: 1.5rem;
    }
    .post-body h1 {
      font-size: 1.8rem;
      margin: 2rem 0 1rem;
    }
    .post-body h2 {
      font-size: 1.5rem;
      margin: 2rem 0 1rem;
      color: var(--text);
      padding-bottom: 0.5rem;
      border-bottom: 1px solid var(--border);
    }
    .post-body h3 {
      font-size: 1.25rem;
      margin: 1.5rem 0 0.8rem;
      color: var(--text);
    }
    .post-body h4 {
      font-size: 1.2rem;
      margin: 1.2rem 0 0.6rem;
      color: var(--primary);
    }
    .post-body h5 {
      font-size: 1.1rem;
      margin: 1rem 0 0.5rem;
      color: var(--text);
    }
    .post-body p {
      margin-bottom: 1.2rem;
    }
    .post-body a {
      color: var(--primary);
      text-decoration: none;
    }
    .post-body a:hover {
      text-decoration: underline;
    }
    .post-body ul,
    .post-body ol {
      margin: 1rem 0 1.5rem 1.5rem;
    }
    .post-body li {
      margin-bottom: 0.5rem;
    }
    .post-body pre {
      background: #f8f9fa;
      color: #333333;
      padding: 1.5rem;
      border-radius: 8px;
      overflow-x: auto;
      margin: 1.5rem 0;
      border: 1px solid var(--border);
    }
    .post-body code {
      font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
      font-size: 0.9rem;
    }
    .post-body pre code {
      background: none;
      padding: 0;
    }
    [data-theme="dark"] .post-body pre {
      background: #1e1e1e;
      color: #e6e6e6;
    }
    [data-theme="dark"] .post-body code {
      color: #e6e6e6;
    }
    .post-body img {
      max-width: 100%;
      height: auto;
      border-radius: 8px;
      margin: 1.5rem 0;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }
    .post-original-link {
      margin-top: 2rem;
      padding-top: 1rem;
      border-top: 1px dashed var(--border);
      color: #6c757d;
    }
    .post-original-link a {
      color: var(--primary);
      text-decoration: none;
    }
    .post-original-link a:hover {
      text-decoration: underline;
    }
    .post-body table.markdown-table {
      width: 100%;
      border-collapse: collapse;
      margin: 1.5rem 0;
      font-size: 0.95rem;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
      border-radius: 8px;
      overflow: hidden;
    }
    .post-body table.markdown-table thead {
      background: linear-gradient(135deg, var(--primary), #3a0ca3);
      color: white;
    }
    .post-body table.markdown-table th {
      padding: 1rem;
      text-align: left;
      font-weight: 600;
      border: none;
    }
    .post-body table.markdown-table td {
      padding: 0.8rem 1rem;
      border-bottom: 1px solid var(--border);
      border-right: 1px solid var(--border);
    }
    .post-body table.markdown-table td:last-child {
      border-right: none;
    }
    .post-body table.markdown-table tbody tr:nth-child(even) {
      background: rgba(67, 97, 238, 0.03);
    }
    .post-body table.markdown-table tbody tr:hover {
      background: rgba(67, 97, 238, 0.08);
    }
    [data-theme="dark"] .post-body table.markdown-table {
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
    }
    [data-theme="dark"] .post-body table.markdown-table tbody tr:nth-child(even) {
      background: rgba(255, 255, 255, 0.03);
    }
    [data-theme="dark"] .post-body table.markdown-table tbody tr:hover {
      background: rgba(255, 255, 255, 0.06);
    }
    .post-body blockquote.markdown-blockquote {
      border-left: 4px solid var(--primary);
      padding: 1rem 1.5rem;
      margin: 1.5rem 0;
      background: rgba(67, 97, 238, 0.05);
      border-radius: 0 8px 8px 0;
      font-style: italic;
      color: #666;
    }
    [data-theme="dark"] .post-body blockquote.markdown-blockquote {
      background: rgba(255, 255, 255, 0.05);
      color: #aaa;
    }
    .post-body hr.markdown-hr {
      border: none;
      height: 2px;
      background: linear-gradient(to right, transparent, var(--border), transparent);
      margin: 2rem 0;
    }
    .post-body li.task-list-item {
      list-style: none;
      margin-left: -1.5rem;
    }
    .post-body li.task-list-item input[type="checkbox"] {
      margin-right: 0.5rem;
      cursor: default;
    }
    .post-body .image-placeholder {
      transition: var(--transition);
    }
    .post-body .image-placeholder:hover {
      border-color: var(--primary) !important;
      background: rgba(67, 97, 238, 0.05) !important;
    }
    @media (max-width: 768px) {
      .post-content {
        padding: 0;
      }
      .post-header h1 {
        font-size: 1.65rem;
      }
      .post-body h1 { font-size: 1.5rem; }
      .post-tags {
        gap: 0.5rem;
      }
      .post-tag {
        padding: 0.2rem 0.6rem;
        font-size: 0.75rem;
      }
      .post-body pre {
        padding: 1rem;
      }
      .post-body table.markdown-table {
        font-size: 0.85rem;
        display: block;
        overflow-x: auto;
      }
      .post-body table.markdown-table th,
      .post-body table.markdown-table td {
        padding: 0.6rem 0.8rem;
      }
    }
  </style>
</head>
<body class="article-page">
  <button class="theme-toggle" id="themeToggle" aria-label="切换主题">
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
    </svg>
  </button>

  <button class="music-toggle" id="musicToggle" aria-label="控制音乐">
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
  </button>

  <header>
    <h1>🌱 北辰的博客</h1>
    <p class="subtitle">记录思考，分享成长 | 一个热爱技术的探索者</p>
    ${relativeNav}
  </header>

  <main class="post-content">
    <article>
      <div class="post-header">
        <h1>${title}</h1>
        ${date ? `<div class="post-meta">发布日期：${date}</div>` : ''}
        ${tagsHtml}
        ${originalLinkHtml}
      </div>
      <div class="post-body">
        ${htmlContent}
      </div>
    </article>
    
    <div id="comments" style="max-width: 800px; margin: 3rem auto; padding: 0 1rem;">
      <div style="width: 100%; height: 1px; background: linear-gradient(to right, transparent, var(--border), transparent); margin-bottom: 2rem;"></div>
      <h3 style="margin-bottom: 1.5rem; color: var(--primary);">💬 评论区</h3>
      <script src="https://giscus.app/client.js" 
           data-repo="jonny-dr/jonny-dr.github.io" 
           data-repo-id="R_kgDORKkzfg" 
           data-category="Announcements" 
           data-category-id="DIC_kwDORKkzfs4C2Wdq" 
           data-mapping="pathname" 
           data-strict="0" 
           data-reactions-enabled="1" 
           data-emit-metadata="0" 
           data-input-position="bottom" 
           data-theme="preferred_color_scheme" 
           data-lang="zh-CN" 
           crossorigin="anonymous" 
           async> 
     </script>
    </div>
  </main>

  <footer>
    <p>© 2026 北辰 · 保持好奇，持续成长</p>
    <p style="margin-top: 6px; font-size: 0.9rem; color: #aaa;">
      本博客采用 <a href="https://creativecommons.org/licenses/by-nc/4.0/" style="color: var(--primary);">CC BY-NC 4.0</a> 许可 | 
      源码托管于 <a href="https://github.com/" style="color: var(--primary);">GitHub</a>
    </p>
  </footer>

  <button class="back-to-top" id="backToTop" aria-label="回到顶部">
    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="m18 15-6-6-6 6"/>
    </svg>
  </button>

  <script src="${basePath}/js/theme.js"></script>
</body>
</html>
  `;

        if (!fs.existsSync(htmlDir)) {
            fs.mkdirSync(htmlDir, { recursive: true });
        }

        fs.writeFileSync(htmlPath, this.versionAssets(htmlTemplate));
        console.log(`Generated HTML file: ${htmlPath}`);
    }

    static getDefaultNavTemplate(basePath = '') {
        return `
<nav>
  <a href="${basePath}index.html">首页</a>
  <a href="${basePath}html/project/project.html">项目</a>
  <a href="${basePath}html/skill/skill.html">技术</a>
  <a href="${basePath}html/ai/ai.html">AI</a>
  <a href="${basePath}html/daily/daily.html">日常</a>
  <a href="${basePath}about.html">关于</a>
  <a href="${basePath}archives.html">归档</a>
  <a href="https://github.com/" target="_blank" rel="noopener">GitHub</a>
</nav>`;
    }
}

module.exports = MarkdownParser;

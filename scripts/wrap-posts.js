#!/usr/bin/env node
/**
 * Helper script to wrap CMS-created blog posts (with frontmatter) 
 * into full HTML pages and update blog/index.json.
 * 
 * Run this locally: node scripts/wrap-posts.js
 * Or it runs automatically on Netlify deploy.
 */

const fs = require('fs');
const path = require('path');

const postsDir = path.join(__dirname, '../blog/posts');
const templatePath = path.join(__dirname, '../blog/posts/welcome-to-the-blog.html');
const indexPath = path.join(__dirname, '../blog/index.json');

function parseFrontmatter(content) {
  const frontmatterRegex = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/;
  const match = content.match(frontmatterRegex);
  
  if (!match) return null;
  
  const frontmatterText = match[1];
  const body = match[2];
  const metadata = {};
  
  frontmatterText.split('\n').forEach(line => {
    const [key, ...valueParts] = line.split(':');
    if (key && valueParts.length) {
      let value = valueParts.join(':').trim();
      // Remove quotes
      if ((value.startsWith('"') && value.endsWith('"')) || 
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      // Parse arrays
      if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1).split(',').map(v => v.trim().replace(/['"]/g, ''));
      }
      metadata[key.trim()] = value;
    }
  });
  
  return { metadata, body };
}

function parseHTMLPost(htmlContent, filename) {
  // Extract title from <title> tag or <h1>
  const titleMatch = htmlContent.match(/<title>(.*?) — Lamide<\/title>/) || 
                     htmlContent.match(/<h1[^>]*class="post-title"[^>]*>(.*?)<\/h1>/);
  const title = titleMatch ? titleMatch[1].replace(/<span[^>]*>.*?<\/span>/g, '').trim() : 'Untitled';

  // Extract date from meta or post-meta
  const dateMatch = htmlContent.match(/<span>([A-Za-z]+ \d{1,2}, \d{4})<\/span>/);
  let date = new Date().toISOString();
  if (dateMatch) {
    const dateStr = dateMatch[1];
    date = new Date(dateStr).toISOString();
  }

  // Extract summary from meta description
  const descMatch = htmlContent.match(/<meta name="description" content="(.*?)"\/>/);
  const summary = descMatch ? descMatch[1] : '';

  // Extract tags
  const tags = [];
  const tagMatches = htmlContent.matchAll(/<span class="tag">(.*?)<\/span>/g);
  for (const match of tagMatches) {
    const tag = match[1].trim();
    if (tag && tag !== '') {
      tags.push(tag);
    }
  }

  // Clean summary - remove extra text that might have been added
  const cleanSummary = summary.replace(/about AI, automation, and product management\.?$/, '').trim();

  const slug = filename.replace('.html', '');

  return {
    title,
    slug,
    date,
    summary: cleanSummary || summary,
    tags: tags.length > 0 ? tags : [],
    path: `/blog/posts/${filename}`
  };
}

function formatDate(dateString) {
  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
}

function formatDateForIndex(dateString) {
  // Convert to ISO string format YYYY-MM-DDTHH:mm:ssZ
  const date = new Date(dateString);
  return date.toISOString();
}

function markdownToHtml(markdown) {
  if (!markdown) return '';
  
  // First, handle markdown inside existing HTML tags (like <p>##### text</p> or <p>##### <strong>text</strong></p>)
  // Need to match everything including HTML tags - use a more specific pattern
  let html = markdown;
  html = html.replace(/<p>(#####|####|###|##|#)\s+(.+)<\/p>/g, (match, hashes, text) => {
    const level = hashes.length;
    // Get everything between the hashes and </p>, trim it
    const fullMatch = match.match(/<p>(#####|####|###|##|#)\s+(.+)<\/p>/);
    if (fullMatch && fullMatch[2]) {
      const content = fullMatch[2].trim();
      return `<h${level}>${content}</h${level}>`;
    }
    return match;
  });
  
  html = html
    // Clean up line breaks first
    .replace(/\\\s*\\\s*\n/g, '\n\n')
    .replace(/\\\s*\n/g, '\n')
    // Headings (do before paragraph splitting) - handle standalone
    .replace(/^#####\s+(.+)$/gm, '<h5>$1</h5>')
    .replace(/^####\s+(.+)$/gm, '<h4>$1</h4>')
    .replace(/^###\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^##\s+(.+)$/gm, '<h2>$1</h2>')
    .replace(/^#\s+(.+)$/gm, '<h1>$1</h1>')
    // Remove empty paragraphs that might have been created
    .replace(/<p>\s*<\/p>/g, '')
    // Bold (do before links)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // Italic (only if not part of bold) - simplified regex
    .replace(/\*([^*\n]+?)\*/g, '<em>$1</em>')
    // Images (must run before links, which share the [text](url) syntax)
    .replace(/!\[([^\]]*)\]\(\s*([^)]+?)(?:\s+"([^"]*)")?\s*\)/g, (match, alt, src, title) => {
      const attr = (v) => v.replace(/"/g, '&quot;');
      const titleAttr = title ? ` title="${attr(title)}"` : '';
      return `<img src="${src.replace(/ /g, '%20')}" alt="${attr(alt)}"${titleAttr} loading="lazy" />`;
    })
    // Links - handle both markdown and plain URLs
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/<https?:\/\/[^\s>]+>/g, (match) => {
      const url = match.slice(1, -1);
      return `<a href="${url}" target="_blank" rel="noopener">${url}</a>`;
    })
    // List items (unordered) - handle before paragraphs
    .replace(/^\*\s+(.+)$/gm, '<li>$1</li>')
    // Wrap consecutive list items in <ul>
    .replace(/(<li>.*<\/li>\n?)+/g, (match) => `<ul>\n${match}</ul>\n`)
    // List items (ordered), e.g. "1. text" - convert whole runs to <ol>
    .replace(/(^\d+\.\s+.+$\n?)+/gm, (block) => {
      const items = block.trim().split('\n')
        .map(line => line.replace(/^\d+\.\s+(.+)$/, '<li>$1</li>'))
        .join('\n');
      return `<ol>\n${items}\n</ol>\n`;
    })
    // Code blocks
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  // Isolate block elements onto their own chunk, even if they were glued to
  // surrounding text with no blank line (e.g. "intro text:\n1. item\n2. item"),
  // so the paragraph-wrapping step below never nests a block tag inside a <p>.
  html = html.replace(/(<(?:h[1-6]|ul|ol)(?:\s[^>]*)?>[\s\S]*?<\/(?:h[1-6]|ul|ol)>)/g, '\n\n$1\n\n');

  // Split by double newlines, but preserve existing HTML block elements
  const lines = html.split(/\n\n+/);
  html = lines.map(line => {
    line = line.trim();
    if (!line) return '';
    // Don't wrap if it's already a block element
    if (/^<(h[1-6]|ul|ol|li|p)/.test(line)) return line;
    return `<p>${line}</p>`;
  }).join('\n');
  
  return html;
}

function wrapPost(metadata, body, slug) {
  const template = fs.readFileSync(templatePath, 'utf8');
  
  const tagsHtml = Array.isArray(metadata.tags) && metadata.tags.length > 0
    ? metadata.tags.map(tag => `<span class="tag">${tag}</span>`).join('')
    : '';
  
  // Convert markdown to HTML if needed
  let bodyHtml = body;
  // Check if body is already-wrapped HTML (has real block tags), as opposed to
  // markdown that merely contains a `<https://...>` autolink or similar, which
  // would otherwise false-positive against a generic "<letter...>" tag check.
  if (!/<(p|div|h[1-6]|ul|ol|li|blockquote|pre|table|img|br)\b/i.test(body)) {
    bodyHtml = markdownToHtml(body);
  }
  
  // Replace template values
  let html = template
    .replace(/Welcome to the Blog/g, metadata.title || 'Blog Post')
    .replace(/Welcome to the Blog — Lamide/g, `${metadata.title} — Lamide`)
    .replace(/An introduction to my blog/g, metadata.summary || '')
    .replace(/January 15, 2025/g, formatDate(metadata.date || new Date()))
    .replace(/<span class="tag">announcement<\/span>\s*<span class="tag">blog<\/span>/g, tagsHtml || '')
    .replace(/<div class="post-content">[\s\S]*?<\/div>/g, `<div class="post-content">\n        ${bodyHtml.trim()}\n      </div>`);
  
  // Update meta tags
  html = html.replace(/<title>.*?<\/title>/, `<title>${metadata.title} — Lamide</title>`);
  html = html.replace(/<meta name="description" content=".*?"\/>/, 
    `<meta name="description" content="${metadata.summary || ''}" />`);

  // Share image: this post's own engraved card if scripts/make-og.js has printed one, otherwise the site's default
  const ogFile = path.join(__dirname, '../assets/img/og', slug + '.jpg');
  html = fs.existsSync(ogFile)
    ? html.replace(/og\/welcome-to-the-blog\.jpg/g, `og/${slug}.jpg`)
    : html.replace(/img\/og\/welcome-to-the-blog\.jpg/g, 'img/og.png');

  return html;
}

function updateBlogIndex() {
  const allFiles = fs.readdirSync(postsDir)
    .filter(file => file.endsWith('.html') && file !== 'template.html');
  
  const posts = [];
  
  allFiles.forEach(file => {
    const filePath = path.join(postsDir, file);
    
    // Check if file exists and is readable
    if (!fs.existsSync(filePath)) {
      console.log(`⚠ Skipping ${file} - file not found`);
      return;
    }
    
    const content = fs.readFileSync(filePath, 'utf8');
    
    let postData;
    
    // Check if it has frontmatter (CMS file - not yet wrapped)
    if (content.startsWith('---')) {
      const parsed = parseFrontmatter(content);
      if (parsed) {
        // Filter out empty tags
        const cleanTags = Array.isArray(parsed.metadata.tags) 
          ? parsed.metadata.tags.filter(tag => tag && tag.trim() !== '')
          : [];
        
        postData = {
          title: parsed.metadata.title || 'Untitled',
          slug: file.replace('.html', ''),
          date: formatDateForIndex(parsed.metadata.date || new Date()),
          summary: (parsed.metadata.summary || '').trim(),
          tags: cleanTags,
          path: `/blog/posts/${file}`
        };
      }
    } else {
      // It's a wrapped HTML file, parse it
      postData = parseHTMLPost(content, file);
    }
    
    if (postData) {
      posts.push(postData);
    }
  });
  
  // Sort by date (newest first)
  posts.sort((a, b) => new Date(b.date) - new Date(a.date));
  
  // Write updated index.json
  const indexData = { items: posts };
  fs.writeFileSync(indexPath, JSON.stringify(indexData, null, 2) + '\n', 'utf8');
  console.log(`\n✓ Updated blog/index.json with ${posts.length} posts`);
  
  return posts;
}

// Process files - wrap CMS posts
const files = fs.readdirSync(postsDir)
  .filter(file => file.endsWith('.html') && file !== 'welcome-to-the-blog.html' && file !== 'template.html');

let wrappedCount = 0;
files.forEach(file => {
  const filePath = path.join(postsDir, file);
  const content = fs.readFileSync(filePath, 'utf8');
  
  // Check if it has frontmatter (CMS file - not yet wrapped)
  if (content.startsWith('---')) {
    const parsed = parseFrontmatter(content);
    if (parsed) {
      const slug = file.replace('.html', '');
      const wrapped = wrapPost(parsed.metadata, parsed.body, slug);
      fs.writeFileSync(filePath, wrapped, 'utf8');
      console.log(`✓ Wrapped ${file}`);
      wrappedCount++;
    }
  } else if (/<p>#####|#####\s+\*\*|##\s+\*\*|^\*\s+|^\d+\.\s+|<https?:\/\//m.test(content)) {
    // Already wrapped but contains raw markdown - needs conversion
    console.log(`⚠ Found markdown in ${file}, checking if needs conversion...`);
    // Extract body content and convert markdown
    const bodyMatch = content.match(/<div class="post-content">([\s\S]*?)<\/div>/);
    if (bodyMatch && /#####|##\s+|^\*\s+|^\d+\.\s+|<https?:/m.test(bodyMatch[1])) {
      let originalBody = bodyMatch[1];
      // Direct replacement of problematic patterns
      originalBody = originalBody.replace(/<p>(#####|####|###|##|#)\s+(.+)<\/p>/g, (match, hashes, text) => {
        const level = hashes.length;
        return `<h${level}>${text.trim()}</h${level}>`;
      });
      // If still contains markdown patterns, try full conversion. Strip any
      // pre-existing <p> wrapper tags back to plain line breaks first, so
      // markdownToHtml (which expects raw markdown) doesn't mistake a
      // leftover closing </p> for part of a list item's text.
      if (/#####|##\s+|^\*\s+|^\d+\.\s+|<https?:/m.test(originalBody)) {
        originalBody = originalBody.replace(/<\/?p>/g, '\n\n');
        originalBody = markdownToHtml(originalBody);
      }
      const updatedContent = content.replace(
        /<div class="post-content">[\s\S]*?<\/div>/,
        `<div class="post-content">\n        ${originalBody.trim()}\n      </div>`
      );
      fs.writeFileSync(filePath, updatedContent, 'utf8');
      console.log(`✓ Converted markdown in ${file}`);
      wrappedCount++;
    }
  }
});

if (wrappedCount > 0) {
  console.log(`\nWrapped ${wrappedCount} post(s).`);
}

// Update blog index
updateBlogIndex();

console.log('\n✅ Done!');

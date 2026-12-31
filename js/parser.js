// Lightweight YAML frontmatter parser, serializer, VN Markdown renderer, and graph extractor.

export const STATUS_LABELS = {
  idea: 'Идея',
  outline: 'План',
  draft: 'Черновик',
  review: 'Вычитка',
  done: 'Готово'
};

export const STATUS_ORDER = ['idea', 'outline', 'draft', 'review', 'done'];

export function parseDocument(raw = '', path = '') {
  const normalized = String(raw).replace(/\r\n/g, '\n');
  const meta = {};
  let body = normalized;

  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (match) {
    const fmLines = match[1].split('\n');
    for (const line of fmLines) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (!key) continue;

      if (val === 'true') val = true;
      else if (val === 'false') val = false;
      else if (val.startsWith('[') && val.endsWith(']')) {
        val = val
          .slice(1, -1)
          .split(',')
          .map((s) => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
      } else {
        val = val.replace(/^["']|["']$/g, '');
      }
      meta[key] = val;
    }
    body = match[2];
  }

  // Fallback title/id from path or heading
  const baseName = path.split('/').pop().replace(/\.md$/i, '');
  if (!meta.id) meta.id = baseName;
  if (!meta.title && !meta.name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    meta.title = h1 ? h1[1].trim() : baseName;
  }

  return { meta, body: body.replace(/^\n+/, '') };
}

export function serializeDocument(meta = {}, body = '') {
  const lines = [];
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      lines.push(`${k}: [${v.join(', ')}]`);
    } else if (typeof v === 'boolean') {
      lines.push(`${k}: ${v ? 'true' : 'false'}`);
    } else {
      lines.push(`${k}: ${String(v).replace(/\n/g, ' ')}`);
    }
  }
  const cleanBody = String(body || '').replace(/\r\n/g, '\n');
  if (lines.length === 0) return cleanBody;
  return `---\n${lines.join('\n')}\n---\n\n${cleanBody}`;
}

export function getCategory(path) {
  const p = String(path || '').toLowerCase();
  if (p.startsWith('assets/')) return 'asset';
  if (p.includes('script') || p.includes('scenes') || p.startsWith('03_')) return 'scene';
  if (p.includes('character') || p.startsWith('02_')) return 'character';
  return 'doc';
}

export function getDocGroup(path, meta = {}) {
  if (meta.group) return String(meta.group);
  const parts = String(path).split('/');
  if (parts.length >= 2) {
    return parts[parts.length - 2].replace(/^\d+[_-]?/, '').replace(/_/g, ' ') || 'Общее';
  }
  return 'Общее';
}

export function extractLinks(body = '') {
  const links = [];
  const seen = new Set();
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('<!--')) continue;

    // Pattern 1: "- Choice text -> target_id (optional condition/effect)"
    const arrowRegex = /->\s*`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?/g;
    let m;
    while ((m = arrowRegex.exec(line)) !== null) {
      const target = m[1].trim();
      const note = m[2] ? m[2].trim() : '';
      const isChoice = /^[-*+]\s+/.test(line) || /^\d+[.)]\s+/.test(line);
      let label = '';
      if (isChoice) {
        label = line
          .replace(/^([-*+]|\d+[.)])\s+/, '')
          .split('->')[0]
          .replace(/[*`"]/g, '')
          .trim();
      }
      const key = `${target}::${label}`;
      if (!seen.has(key)) {
        seen.add(key);
        links.push({ target, label, note, isChoice });
      }
    }

    // Pattern 2: "[[target_id]]" or "[[target_id|label]]"
    const wikiRegex = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
    while ((m = wikiRegex.exec(line)) !== null) {
      const target = m[1].trim();
      const label = m[2] ? m[2].trim() : '';
      const key = `${target}::${label}`;
      if (!seen.has(key)) {
        seen.add(key);
        links.push({ target, label, note: '', isChoice: false });
      }
    }
  }
  return links;
}

export function countWords(text = '') {
  const cleaned = String(text)
    .replace(/---[\s\S]*?---/, ' ')
    .replace(/[#>*_`[\]()\-|]/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function slugifyId(input = '') {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
    и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
    с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
  };
  return String(input)
    .toLowerCase()
    .split('')
    .map((ch) => (map[ch] !== undefined ? map[ch] : ch))
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'scene';
}

export function buildSceneGraph(files = []) {
  const sceneFiles = files.filter((f) => !f.deleted && getCategory(f.path) === 'scene');
  const nodesMap = new Map();

  for (const file of sceneFiles) {
    const { meta, body } = parseDocument(file.content, file.path);
    const id = String(meta.id || file.path.split('/').pop().replace(/\.md$/i, ''));
    const links = extractLinks(body);
    const group = getDocGroup(file.path, meta);
    const isEnding = Boolean(meta.ending) || /концовк|финал|ending/i.test(group);
    nodesMap.set(id, {
      id,
      path: file.path,
      title: meta.title || meta.name || id,
      group,
      status: meta.status || 'draft',
      author: meta.author || '',
      entry: Boolean(meta.entry),
      ending: isEnding,
      dirty: Boolean(file.dirty),
      conflict: Boolean(file.conflict),
      words: countWords(body),
      links,
      incomingCount: 0,
      brokenLinks: [],
      isDeadEnd: false,
      isOrphan: false
    });
  }

  const edges = [];
  const missingTargets = new Map();

  for (const node of nodesMap.values()) {
    for (const link of node.links) {
      if (nodesMap.has(link.target)) {
        const targetNode = nodesMap.get(link.target);
        targetNode.incomingCount += 1;
        edges.push({
          from: node.id,
          to: link.target,
          label: link.label,
          note: link.note,
          isChoice: link.isChoice,
          broken: false
        });
      } else {
        node.brokenLinks.push(link.target);
        if (!missingTargets.has(link.target)) {
          missingTargets.set(link.target, {
            id: link.target,
            title: link.target,
            missing: true,
            incomingCount: 1,
            links: [],
            group: 'Не создана'
          });
        } else {
          missingTargets.get(link.target).incomingCount += 1;
        }
        edges.push({
          from: node.id,
          to: link.target,
          label: link.label,
          note: link.note,
          isChoice: link.isChoice,
          broken: true
        });
      }
    }
  }

  const nodes = Array.from(nodesMap.values());
  const hasExplicitEntry = nodes.some((n) => n.entry);
  for (const n of nodes) {
    n.isDeadEnd = !n.ending && n.links.length === 0;
    n.isOrphan = n.incomingCount === 0 && (hasExplicitEntry ? !n.entry : false);
  }

  return {
    nodes,
    missingNodes: Array.from(missingTargets.values()),
    edges
  };
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inlineMd(text) {
  let s = escapeHtml(text);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/->\s*([a-zA-Z0-9_./-]+)/g, '<span class="md-jump" data-jump="$1">→ $1</span>');
  return s;
}

// Render VN-friendly Markdown into clean safe HTML (supports Obsidian-style ![[file]] embeds)
export function renderMarkdown(rawBody = '', assetLookup = null) {
  const lines = String(rawBody).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inList = false;
  let inTable = false;
  let tableRows = [];

  const renderEmbed = (rawTarget) => {
    const clean = String(rawTarget || '').trim().split('|')[0].trim();
    const asset = assetLookup ? assetLookup(clean) : null;
    if (!asset) {
      return `<div class="md-asset-missing">Файл не найден: <code>${escapeHtml(clean)}</code></div>`;
    }
    const name = asset.name || asset.path.split('/').pop();
    const mime = asset.mime || '';
    const src = asset.dataUrl || '';
    if (/^image\//i.test(mime) || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name)) {
      return `<figure class="md-embed-img" data-open-asset="${escapeHtml(asset.path)}"><img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" loading="lazy"><figcaption>${escapeHtml(name)}</figcaption></figure>`;
    }
    if (/^audio\//i.test(mime) || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(name)) {
      return `<div class="md-embed-media"><div class="md-embed-head" data-open-asset="${escapeHtml(asset.path)}">${escapeHtml(name)}</div><audio controls preload="metadata" src="${escapeHtml(src)}"></audio></div>`;
    }
    if (/^video\//i.test(mime) || /\.(mp4|webm|mov|ogv)$/i.test(name)) {
      return `<div class="md-embed-media"><video controls preload="metadata" src="${escapeHtml(src)}"></video><div class="md-embed-head" data-open-asset="${escapeHtml(asset.path)}">${escapeHtml(name)}</div></div>`;
    }
    return `<button type="button" class="md-embed-file" data-open-asset="${escapeHtml(asset.path)}"><span>${escapeHtml(name)}</span><span class="md-embed-open">Открыть</span></button>`;
  };

  const flushList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };
  const flushTable = () => {
    if (!inTable) return;
    let html = '<div class="md-table-wrap"><table>';
    tableRows.forEach((row, idx) => {
      if (idx === 1 && row.every((c) => /^:?-+:?$/.test(c.trim()))) return;
      const tag = idx === 0 ? 'th' : 'td';
      html += '<tr>' + row.map((c) => `<${tag}>${inlineMd(c.trim())}</${tag}>`).join('') + '</tr>';
    });
    html += '</table></div>';
    out.push(html);
    inTable = false;
    tableRows = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flushList();
      flushTable();
      continue;
    }

    // Table row
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushList();
      inTable = true;
      tableRows.push(trimmed.slice(1, -1).split('|'));
      continue;
    } else {
      flushTable();
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      flushList();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl}>${inlineMd(hMatch[2])}</h${lvl}>`);
      continue;
    }

    // Obsidian embed ![[filename.ext]]
    const obsEmbed = trimmed.match(/^!\[\[([^\]]+)\]\]$/);
    if (obsEmbed) {
      flushList();
      out.push(renderEmbed(obsEmbed[1]));
      continue;
    }

    // Markdown image ![alt](assets/filename.ext)
    const mdImg = trimmed.match(/^!\[[^\]]*\]\(([^)]+)\)$/);
    if (mdImg && mdImg[1].startsWith('assets/')) {
      flushList();
      out.push(renderEmbed(mdImg[1]));
      continue;
    }

    // Stage direction [Фон: ...] / [Анна: улыбка]
    if (/^\[.+\]$/.test(trimmed)) {
      flushList();
      out.push(`<div class="md-stage">${escapeHtml(trimmed.slice(1, -1))}</div>`);
      continue;
    }

    // Standalone transition line -> next_id
    const soloArrow = trimmed.match(/^->\s*`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?$/);
    if (soloArrow) {
      flushList();
      const note = soloArrow[2] ? ` <span class="md-note">${escapeHtml(soloArrow[2])}</span>` : '';
      out.push(`<button type="button" class="md-next-btn" data-jump="${escapeHtml(soloArrow[1])}">Далее → ${escapeHtml(soloArrow[1])}${note}</button>`);
      continue;
    }

    // Dialogue line **NAME:** text
    const dlg = trimmed.match(/^\*\*([^*:]+):\*\*\s*(.+)$/);
    if (dlg) {
      flushList();
      out.push(`<div class="md-dialogue"><span class="md-speaker">${escapeHtml(dlg[1])}</span><span class="md-line">${inlineMd(dlg[2])}</span></div>`);
      continue;
    }

    // Choice label line **ВЫБОР:**
    if (/^\*\*ВЫБОР:\*\*$/i.test(trimmed)) {
      flushList();
      out.push('<div class="md-choice-heading">Выбор</div>');
      continue;
    }

    // Checklist item
    const check = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (check) {
      if (!inList) {
        out.push('<ul class="md-list">');
        inList = true;
      }
      const checked = check[1].toLowerCase() === 'x';
      out.push(`<li class="md-check ${checked ? 'is-done' : ''}">${checked ? '☑' : '☐'} ${inlineMd(check[2])}</li>`);
      continue;
    }

    // List / choice item
    const li = trimmed.match(/^[-*+]\s+(.+)$/) || trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (li) {
      const content = li[1];
      if (content.includes('->')) {
        flushList();
        const [labelPart, rest] = content.split('->');
        const targetMatch = rest.trim().match(/^`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?/);
        if (targetMatch) {
          const note = targetMatch[2] ? `<span class="md-note">${escapeHtml(targetMatch[2])}</span>` : '';
          out.push(`<button type="button" class="md-choice-btn" data-jump="${escapeHtml(targetMatch[1])}"><span class="md-choice-text">${inlineMd(labelPart.trim())}</span><span class="md-choice-target">→ ${escapeHtml(targetMatch[1])}${note}</span></button>`);
          continue;
        }
      }
      if (!inList) {
        out.push('<ul class="md-list">');
        inList = true;
      }
      out.push(`<li>${inlineMd(content)}</li>`);
      continue;
    }

    // Action line *text*
    if (/^\*[^*].*[^*]\*$/.test(trimmed)) {
      flushList();
      out.push(`<p class="md-action">${escapeHtml(trimmed.slice(1, -1))}</p>`);
      continue;
    }

    flushList();
    out.push(`<p>${inlineMd(trimmed)}</p>`);
  }

  flushList();
  flushTable();
  return out.join('\n');
}

// Simple line diff for version history comparison
export function simpleLineDiff(oldText = '', newText = '') {
  const a = String(oldText).replace(/\r\n/g, '\n').split('\n');
  const b = String(newText).replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;

  // Fallback for very large files
  if (m * n > 250000) {
    return [
      ...a.map((line) => ({ type: 'ctx', text: line })),
    ];
  }

  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const result = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: 'eq', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'del', text: a[i] });
      i++;
    } else {
      result.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) result.push({ type: 'del', text: a[i++] });
  while (j < n) result.push({ type: 'add', text: b[j++] });
  return result;
}

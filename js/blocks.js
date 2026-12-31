// Lossless converter between clean VN Markdown and structured dialogue editor blocks.

let uidCounter = 1;
export function nextBlockId() {
  return `b_${Date.now().toString(36)}_${uidCounter++}`;
}

const STAGE_KINDS = ['Фон', 'Звук', 'Музыка', 'Эффект'];

export function parseBodyToBlocks(body = '') {
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let pendingEmotion = null; // { speaker, emotion }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\*\*ВЫБОР:\*\*$/i.test(line)) continue;

    // Stage cue [Фон: ...] / [Звук: ...] / [Имя: эмоция]
    if (/^\[.+\]$/.test(line)) {
      const inner = line.slice(1, -1).trim();
      const colonIdx = inner.indexOf(':');
      if (colonIdx > -1) {
        const prefix = inner.slice(0, colonIdx).trim();
        const value = inner.slice(colonIdx + 1).trim();
        const matchedKind = STAGE_KINDS.find((k) => k.toLowerCase() === prefix.toLowerCase());
        if (matchedKind) {
          pendingEmotion = null;
          blocks.push({ id: nextBlockId(), type: 'stage', kind: matchedKind, value });
          continue;
        }
        if (/^(bgm|sfx|audio)$/i.test(prefix)) {
          pendingEmotion = null;
          blocks.push({ id: nextBlockId(), type: 'stage', kind: 'Звук', value });
          continue;
        }
        // Character emotion cue [Анна: улыбка] — attach to next dialogue block if speaker matches
        pendingEmotion = { speaker: prefix, emotion: value };
        continue;
      }
      pendingEmotion = null;
      blocks.push({ id: nextBlockId(), type: 'stage', kind: 'Эффект', value: inner });
      continue;
    }

    // Flush orphaned emotion cue as stage effect
    const flushPendingEmotion = () => {
      if (pendingEmotion) {
        blocks.push({
          id: nextBlockId(),
          type: 'stage',
          kind: 'Эффект',
          value: `${pendingEmotion.speaker}: ${pendingEmotion.emotion}`
        });
        pendingEmotion = null;
      }
    };

    // Standalone transition -> target (note)
    const soloArrow = line.match(/^->\s*`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?$/);
    if (soloArrow) {
      flushPendingEmotion();
      blocks.push({
        id: nextBlockId(),
        type: 'next',
        target: soloArrow[1].trim(),
        note: soloArrow[2] ? soloArrow[2].trim() : ''
      });
      continue;
    }

    // Choice item - Text -> target (note) — target may be empty while drafting
    const li = line.match(/^[-*+]\s+(.+)$/) || line.match(/^\d+[.)]\s+(.+)$/);
    if (li && li[1].includes('->')) {
      flushPendingEmotion();
      const parts = li[1].split('->');
      const text = parts[0].replace(/[*`]/g, '').trim();
      const rest = parts.slice(1).join('->').trim();
      const targetMatch = rest.match(/^`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?/);
      blocks.push({
        id: nextBlockId(),
        type: 'choice',
        text,
        target: targetMatch ? targetMatch[1].trim() : '',
        note: targetMatch && targetMatch[2] ? targetMatch[2].trim() : ''
      });
      continue;
    }

    // Dialogue line **NAME:** text
    const dlg = line.match(/^\*\*([^*:]+):\*\*\s*(.*)$/);
    if (dlg) {
      const speaker = dlg[1].trim();
      const text = dlg[2].trim();
      let emotion = '';
      if (pendingEmotion && pendingEmotion.speaker.toLowerCase() === speaker.toLowerCase()) {
        emotion = pendingEmotion.emotion;
        pendingEmotion = null;
      } else {
        flushPendingEmotion();
      }
      blocks.push({
        id: nextBlockId(),
        type: 'dialogue',
        speaker,
        emotion,
        text
      });
      continue;
    }

    // Action line *text*
    if (/^\*[^*].*[^*]\*$/.test(line)) {
      flushPendingEmotion();
      blocks.push({
        id: nextBlockId(),
        type: 'action',
        text: line.slice(1, -1).trim()
      });
      continue;
    }

    flushPendingEmotion();
    blocks.push({
      id: nextBlockId(),
      type: 'action',
      text: line
    });
  }

  if (pendingEmotion) {
    blocks.push({
      id: nextBlockId(),
      type: 'stage',
      kind: 'Эффект',
      value: `${pendingEmotion.speaker}: ${pendingEmotion.emotion}`
    });
  }

  return blocks;
}

export function serializeBlocksToBody(blocks = []) {
  const out = [];
  let inChoices = false;

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b) continue;

    if (b.type === 'choice') {
      if (!inChoices) {
        if (out.length) out.push('');
        out.push('**ВЫБОР:**');
        inChoices = true;
      }
      const note = b.note && b.note.trim() ? ` (${b.note.trim()})` : '';
      const target = (b.target || '').trim();
      const text = (b.text || 'Вариант').trim();
      out.push(`- ${text} -> ${target}${note}`);
      continue;
    }

    inChoices = false;

    if (b.type === 'stage') {
      const kind = b.kind || 'Фон';
      const val = (b.value || '').trim();
      if (out.length) out.push('');
      out.push(`[${kind}: ${val}]`);
    } else if (b.type === 'dialogue') {
      if (out.length) out.push('');
      const speaker = (b.speaker || 'ГЕРОЙ').trim();
      const emotion = (b.emotion || '').trim();
      if (emotion) out.push(`[${speaker}: ${emotion}]`);
      const text = String(b.text || '').replace(/\r\n/g, '\n').replace(/\n+/g, ' ').trim();
      out.push(`**${speaker}:** ${text}`);
    } else if (b.type === 'action') {
      if (out.length) out.push('');
      const text = String(b.text || '').replace(/\r\n/g, '\n').trim();
      if (!text) continue;
      if (/^#{1,3}\s+/.test(text)) out.push(text);
      else out.push(`*${text.replace(/^\*|\*$/g, '')}*`);
    } else if (b.type === 'next') {
      if (out.length) out.push('');
      const target = (b.target || '').trim();
      const note = b.note && b.note.trim() ? ` (${b.note.trim()})` : '';
      if (target) out.push(`-> ${target}${note}`);
    }
  }

  return out.join('\n') + (out.length ? '\n' : '');
}

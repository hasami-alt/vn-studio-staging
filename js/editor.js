// Scene & document editor: visual block-based Dialogue Editor (default for scenes),
// raw Markdown mode, and live VN Preview mode — 100% lossless 1:1 sync.
import { icon } from './icons.js';
import {
  STATUS_LABELS,
  STATUS_ORDER,
  countWords,
  escapeHtml,
  getCategory,
  parseDocument,
  renderMarkdown,
  serializeDocument
} from './parser.js';
import { nextBlockId, parseBodyToBlocks, serializeBlocksToBody } from './blocks.js';

export function insertAtCursor(textarea, snippet, cursorOffsetFromEnd = 0) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const val = textarea.value;
  const needsLeadingNewline = start > 0 && val[start - 1] !== '\n' && snippet.startsWith('\n');
  const finalSnippet = needsLeadingNewline ? snippet : snippet.replace(/^\n/, start === 0 || val[start - 1] === '\n' ? '' : '\n');
  const nextVal = val.slice(0, start) + finalSnippet + val.slice(end);
  textarea.value = nextVal;
  const pos = start + finalSnippet.length - cursorOffsetFromEnd;
  textarea.selectionStart = pos;
  textarea.selectionEnd = pos;
  textarea.focus();
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

export function renderEditorView(container, file, ctx) {
  const category = getCategory(file.path);
  const parsed = parseDocument(file.content, file.path);
  const isScene = category === 'scene';
  const isCharacter = category === 'character';

  const state = {
    mode: isScene ? (ctx.initialMode || 'blocks') : (ctx.initialMode || 'write'), // blocks | write | preview
    metaOpen: false,
    meta: { ...parsed.meta },
    body: parsed.body,
    blocks: isScene ? parseBodyToBlocks(parsed.body) : []
  };

  const undoStack = [];
  const redoStack = [];
  const MAX_UNDO = 60;
  let lastTypingSnapAt = 0;

  const titleLabel = state.meta.title || state.meta.name || file.path.split('/').pop();
  const statusOptions = STATUS_ORDER.map(
    (s) => `<option value="${s}" ${state.meta.status === s ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`
  ).join('');

  container.innerHTML = `
    <div class="editor-shell">
      <div class="editor-subbar">
        <div class="segmented" role="tablist" aria-label="Режим редактора">
          ${isScene ? `
          <button type="button" class="seg-btn ${state.mode === 'blocks' ? 'is-active' : ''}" data-editor-mode="blocks" role="tab">
            ${icon('message', 15)}<span>Диалог</span>
          </button>
          ` : ''}
          <button type="button" class="seg-btn ${state.mode === 'write' ? 'is-active' : ''}" data-editor-mode="write" role="tab">
            ${icon('edit', 15)}<span>Текст</span>
          </button>
          <button type="button" class="seg-btn ${state.mode === 'preview' ? 'is-active' : ''}" data-editor-mode="preview" role="tab">
            ${icon('eye', 15)}<span>Просмотр</span>
          </button>
        </div>

        <div class="editor-subbar-actions">
          <button type="button" class="icon-btn" data-action="undo" title="Отменить действие (Ctrl+Z)" aria-label="Отменить действие" disabled>
            ${icon('undo', 18)}
          </button>
          <button type="button" class="icon-btn" data-action="redo" title="Повторить действие (Ctrl+Y)" aria-label="Повторить действие" disabled>
            ${icon('redo', 18)}
          </button>
          ${isScene ? `
          <button type="button" class="icon-btn" data-action="play-scene" title="Проиграть с этой сцены" aria-label="Проиграть">
            ${icon('play', 18)}
          </button>
          ` : ''}
          <button type="button" class="icon-btn" data-action="toggle-meta" title="Свойства файла" aria-label="Свойства файла">
            ${icon('sliders', 18)}
          </button>
          <button type="button" class="icon-btn" data-action="copy-file" title="Скопировать Markdown" aria-label="Скопировать Markdown">
            ${icon('copy', 18)}
          </button>
          <button type="button" class="icon-btn" data-action="open-history" title="История версий" aria-label="История версий">
            ${icon('history', 18)}
          </button>
          <button type="button" class="icon-btn danger-hover" data-action="delete-file" title="Удалить файл" aria-label="Удалить файл">
            ${icon('trash', 18)}
          </button>
        </div>
      </div>

      ${ctx.otherEditors?.length ? `
        <div class="inline-alert is-presence">
          <div>
            <strong>Сейчас работает: ${escapeHtml(ctx.otherEditors.join(', '))}</strong> — старайтесь не править один файл одновременно.
          </div>
        </div>
      ` : ''}

      ${file.conflict ? `
        <div class="inline-alert is-conflict">
          <div>
            <strong>Конфликт версий: обе версии сохранены.</strong>${file.conflict.localCopyPath ? ` Вторая копия: <code>${escapeHtml(file.conflict.localCopyPath)}</code>` : ''}
          </div>
          <div class="inline-alert-actions">
            <button type="button" class="btn btn-sm btn-danger" data-action="resolve-conflict">Сравнить</button>
            ${file.conflict.localCopyPath ? `<button type="button" class="btn btn-sm" data-action="open-conflict-copy">Копия</button>` : ''}
            <button type="button" class="btn btn-sm" data-action="dismiss-conflict">Понятно</button>
          </div>
        </div>
      ` : ''}

      <section class="meta-drawer" hidden>
        <div class="meta-grid">
          <label class="field">
            <span>${isCharacter ? 'Имя персонажа' : 'Название'}</span>
            <input type="text" data-meta-key="${isCharacter ? 'name' : 'title'}" value="${escapeHtml(titleLabel)}" autocomplete="off">
          </label>
          ${isScene ? `
          <label class="field">
            <span>ID сцены (для ссылок)</span>
            <input type="text" data-meta-key="id" value="${escapeHtml(state.meta.id || '')}" autocomplete="off">
          </label>
          ` : ''}
          ${isCharacter ? `
          <label class="field">
            <span>Роль в сюжете</span>
            <input type="text" data-meta-key="role" value="${escapeHtml(state.meta.role || '')}" autocomplete="off">
          </label>
          ` : ''}
          <label class="field">
            <span>Ветка / папка</span>
            <input type="text" data-meta-key="group" value="${escapeHtml(state.meta.group || '')}" autocomplete="off">
          </label>
          <label class="field">
            <span>Статус</span>
            <select data-meta-key="status">${statusOptions}</select>
          </label>
          ${isScene ? `
          <label class="field">
            <span>Локация</span>
            <input type="text" data-meta-key="location" value="${escapeHtml(state.meta.location || '')}" autocomplete="off">
          </label>
          <label class="field">
            <span>Участники (через запятую)</span>
            <input type="text" data-meta-key="characters" value="${escapeHtml(Array.isArray(state.meta.characters) ? state.meta.characters.join(', ') : (state.meta.characters || ''))}" autocomplete="off">
          </label>
          <label class="check-field">
            <input type="checkbox" data-meta-bool="entry" ${state.meta.entry ? 'checked' : ''}>
            <span>Стартовая сцена</span>
          </label>
          <label class="check-field">
            <input type="checkbox" data-meta-bool="ending" ${state.meta.ending ? 'checked' : ''}>
            <span>Финал / концовка</span>
          </label>
          ` : ''}
        </div>
        <div class="meta-path">Файл: <code>${escapeHtml(file.path)}</code></div>
      </section>

      <div class="editor-body">
        <div class="blocks-editor" hidden></div>
        <textarea class="md-textarea" spellcheck="true" placeholder="Пишите в Markdown..." hidden></textarea>
        <article class="md-preview" hidden></article>
      </div>

      <footer class="editor-footer">
        <div class="quick-insert-bar blocks-toolbar" hidden>
          <button type="button" class="tool-btn is-primary-tool" data-add-block="dialogue">${icon('message', 15)}<span>Реплика</span></button>
          <button type="button" class="tool-btn" data-add-block="action">${icon('edit', 15)}<span>Действие</span></button>
          <button type="button" class="tool-btn" data-add-block="stage"><span>Фон / звук</span></button>
          <button type="button" class="tool-btn" data-add-block="choice">${icon('choice', 15)}<span>Выбор</span></button>
          <button type="button" class="tool-btn" data-add-block="next">${icon('arrowRight', 15)}<span>Переход</span></button>
          <button type="button" class="tool-btn" data-action="attach-file">${icon('paperclip', 15)}<span>Файл</span></button>
        </div>
        <div class="quick-insert-bar md-toolbar" hidden>
          ${isScene ? `
            <button type="button" class="tool-btn" data-insert="dialogue">${icon('message', 15)}<span>Реплика</span></button>
            <button type="button" class="tool-btn" data-insert="choice">${icon('choice', 15)}<span>Выбор</span></button>
            <button type="button" class="tool-btn" data-insert="stage"><span>[Фон/эмоция]</span></button>
            <button type="button" class="tool-btn" data-insert="action"><span>*Действие*</span></button>
            <button type="button" class="tool-btn" data-insert="next">${icon('arrowRight', 15)}<span>Переход</span></button>
            <button type="button" class="tool-btn" data-action="attach-file">${icon('paperclip', 15)}<span>Файл</span></button>
          ` : `
            <button type="button" class="tool-btn" data-insert="h2"><span>Заголовок</span></button>
            <button type="button" class="tool-btn" data-insert="bullet"><span>Список</span></button>
            <button type="button" class="tool-btn" data-insert="check"><span>Чеклист</span></button>
            <button type="button" class="tool-btn" data-action="attach-file">${icon('paperclip', 15)}<span>Файл</span></button>
          `}
        </div>
        <div class="editor-stats">
          <span class="word-count">${countWords(state.body)} сл.${ctx.isOnlineSync ? ' · вы работаете здесь' : ''}</span>
          <span class="save-indicator">${file.dirty ? 'Не сохранено' : 'Сохранено'}</span>
        </div>
      </footer>
    </div>
  `;

  const blocksWrap = container.querySelector('.blocks-editor');
  const textarea = container.querySelector('.md-textarea');
  const preview = container.querySelector('.md-preview');
  const metaDrawer = container.querySelector('.meta-drawer');
  const wordCountEl = container.querySelector('.word-count');
  const saveIndicator = container.querySelector('.save-indicator');
  const blocksToolbar = container.querySelector('.blocks-toolbar');
  const mdToolbar = container.querySelector('.md-toolbar');
  const undoBtn = container.querySelector('[data-action="undo"]');
  const redoBtn = container.querySelector('[data-action="redo"]');

  const currentSnap = () => ({
    body: state.body,
    meta: JSON.parse(JSON.stringify(state.meta))
  });

  const updateHistoryBtns = () => {
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
  };

  const applySnap = (snap) => {
    state.body = snap.body;
    state.meta = snap.meta;
    textarea.value = state.body;
    if (isScene) state.blocks = parseBodyToBlocks(state.body);
    ctx.onTitleChange?.(state.meta.title || state.meta.name || file.path.split('/').pop());
    if (state.mode === 'blocks') renderBlocks();
    else if (state.mode === 'preview') updatePreview();
    emitChange();
    updateHistoryBtns();
  };

  const pushUndo = (force = true) => {
    const now = Date.now();
    if (!force && now - lastTypingSnapAt < 800) return;
    const snap = currentSnap();
    const top = undoStack[undoStack.length - 1];
    if (top && top.body === snap.body && JSON.stringify(top.meta) === JSON.stringify(snap.meta)) {
      return;
    }
    undoStack.push(snap);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
    lastTypingSnapAt = now;
    updateHistoryBtns();
  };

  const performUndo = () => {
    if (undoStack.length === 0) return;
    redoStack.push(currentSnap());
    if (redoStack.length > MAX_UNDO) redoStack.shift();
    const snap = undoStack.pop();
    applySnap(snap);
    ctx.onUndoToast?.();
  };

  const performRedo = () => {
    if (redoStack.length === 0) return;
    undoStack.push(currentSnap());
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    const snap = redoStack.pop();
    applySnap(snap);
    ctx.onRedoToast?.();
  };

  const onEditorKeydown = (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (!e.shiftKey && key === 'z') {
      if (undoStack.length === 0) return;
      e.preventDefault();
      performUndo();
    } else if ((e.shiftKey && key === 'z') || (!e.shiftKey && key === 'y')) {
      if (redoStack.length === 0) return;
      e.preventDefault();
      performRedo();
    }
  };
  document.addEventListener('keydown', onEditorKeydown);

  const describeBlock = (blk) => {
    const clip = (s) => {
      const t = String(s || '').trim().replace(/\s+/g, ' ');
      return t.length > 48 ? `${t.slice(0, 48)}…` : t;
    };
    if (blk.type === 'dialogue') {
      const head = blk.speaker ? `${blk.speaker}: ` : '';
      return `Реплика «${head}${clip(blk.text || blk.emotion)}»`;
    }
    if (blk.type === 'action') return `Действие «${clip(blk.text)}»`;
    if (blk.type === 'stage') return `${blk.kind || 'Фон'} «${clip(blk.value)}»`;
    if (blk.type === 'choice') return `Выбор «${clip(blk.text || blk.target)}»`;
    return `Переход → ${clip(blk.target)}`;
  };

  const hasBlockContent = (blk) => {
    if (blk.type === 'dialogue') return Boolean((blk.text || '').trim() || (blk.emotion || '').trim());
    if (blk.type === 'action') return Boolean((blk.text || '').trim());
    if (blk.type === 'stage') return Boolean((blk.value || '').trim());
    if (blk.type === 'choice') return Boolean((blk.text || '').trim() || (blk.target || '').trim());
    return Boolean((blk.target || '').trim());
  };

  textarea.value = state.body;

  const getSpeakerSuggestions = () => {
    const set = new Set(ctx.getCharacters ? ctx.getCharacters() : []);
    for (const b of state.blocks) {
      if (b.type === 'dialogue' && b.speaker) set.add(b.speaker);
    }
    return Array.from(set);
  };

  const getNextSpeakerSuggestion = () => {
    const dlgBlocks = state.blocks.filter((b) => b.type === 'dialogue' && b.speaker);
    const list = getSpeakerSuggestions();
    if (dlgBlocks.length === 0) return list[0] || '';
    const last = dlgBlocks[dlgBlocks.length - 1].speaker;
    if (list.length >= 2) {
      const other = list.find((s) => s !== last);
      return other || last;
    }
    return last;
  };

  const emitChange = () => {
    const fullContent = serializeDocument(state.meta, state.body);
    wordCountEl.textContent = `${countWords(state.body)} сл.`;
    saveIndicator.textContent = 'Не сохранено';
    ctx.onChange?.(fullContent, () => {
      saveIndicator.textContent = navigator.onLine ? 'Сохранено' : 'Сохранено локально';
    });
  };

  const syncFromBlocks = () => {
    state.body = serializeBlocksToBody(state.blocks);
    textarea.value = state.body;
    emitChange();
  };

  const autoGrow = (el) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(42, el.scrollHeight)}px`;
  };

  const buildSceneTargetSelect = (selectedTarget) => {
    const options = (ctx.getSceneOptions ? ctx.getSceneOptions() : [])
      .filter((s) => s.id !== state.meta.id);
    const hasSelected = selectedTarget && options.some((o) => o.id === selectedTarget);
    return `
      <option value="">Выберите сцену...</option>
      ${selectedTarget && !hasSelected ? `<option value="${escapeHtml(selectedTarget)}" selected>${escapeHtml(selectedTarget)} (ещё не создана)</option>` : ''}
      ${options.map((o) => `<option value="${escapeHtml(o.id)}" ${o.id === selectedTarget ? 'selected' : ''}>${escapeHtml(o.title)} (${escapeHtml(o.id)})</option>`).join('')}
      <option value="__new__">+ Создать новую сцену...</option>
    `;
  };

  const renderBlocks = (focusBlockId = null) => {
    const speakers = getSpeakerSuggestions();
    const speakerDatalistId = `spk-list-${Math.random().toString(36).slice(2, 6)}`;

    if (state.blocks.length === 0) {
      blocksWrap.innerHTML = `
        <div class="blocks-empty">
          <p>Сцена пока пуста. Начните с реплики, фона или действия.</p>
          <div class="blocks-empty-btns">
            <button type="button" class="btn btn-primary btn-sm" data-add-block="dialogue">${icon('message', 15)}<span>Добавить реплику</span></button>
            <button type="button" class="btn btn-sm" data-add-block="stage"><span>Фон / звук</span></button>
            <button type="button" class="btn btn-sm" data-add-block="action"><span>Действие</span></button>
          </div>
        </div>
      `;
      blocksWrap.querySelectorAll('[data-add-block]').forEach((b) => {
        b.addEventListener('click', () => addBlock(b.getAttribute('data-add-block')));
      });
      return;
    }

    const rowsHtml = state.blocks.map((b, idx) => {
      const controls = `
        <div class="blk-ctrl">
          <button type="button" class="blk-icon-btn" data-blk-move="-1" title="Выше" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="blk-icon-btn" data-blk-move="1" title="Ниже" ${idx === state.blocks.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="blk-icon-btn" data-blk-dup title="Дублировать">${icon('copy', 13)}</button>
          <button type="button" class="blk-icon-btn is-del" data-blk-del title="Удалить">${icon('close', 14)}</button>
        </div>
      `;

      if (b.type === 'dialogue') {
        return `
          <div class="blk blk-dialogue" data-blk-id="${b.id}" data-blk-idx="${idx}">
            <div class="blk-head">
              <div class="blk-speaker-row">
                <input type="text" class="blk-speaker-input" list="${speakerDatalistId}" value="${escapeHtml(b.speaker || '')}" placeholder="Кто говорит" data-blk-field="speaker" autocomplete="off">
                <input type="text" class="blk-emotion-input" value="${escapeHtml(b.emotion || '')}" placeholder="эмоция" data-blk-field="emotion" autocomplete="off">
              </div>
              ${controls}
            </div>
            <textarea class="blk-text" rows="1" placeholder="Текст реплики... (Enter — следующая реплика)" data-blk-field="text">${escapeHtml(b.text || '')}</textarea>
          </div>
        `;
      }

      if (b.type === 'action') {
        return `
          <div class="blk blk-action" data-blk-id="${b.id}" data-blk-idx="${idx}">
            <div class="blk-head">
              <span class="blk-kind-label">Действие / описание</span>
              ${controls}
            </div>
            <textarea class="blk-text is-italic" rows="1" placeholder="Что происходит в сцене..." data-blk-field="text">${escapeHtml(b.text || '')}</textarea>
          </div>
        `;
      }

      if (b.type === 'stage') {
        return `
          <div class="blk blk-stage" data-blk-id="${b.id}" data-blk-idx="${idx}">
            <div class="blk-head">
              <select class="blk-kind-select" data-blk-field="kind">
                ${['Фон', 'Звук', 'Музыка', 'Эффект'].map((k) => `<option value="${k}" ${b.kind === k ? 'selected' : ''}>${k}</option>`).join('')}
              </select>
              <input type="text" class="blk-inline-input" value="${escapeHtml(b.value || '')}" placeholder="Например: кафе, вечер, дождь" data-blk-field="value" autocomplete="off">
              ${controls}
            </div>
          </div>
        `;
      }

      if (b.type === 'choice') {
        return `
          <div class="blk blk-choice" data-blk-id="${b.id}" data-blk-idx="${idx}">
            <div class="blk-head">
              <span class="blk-kind-label is-choice">Выбор игрока</span>
              ${controls}
            </div>
            <input type="text" class="blk-choice-input" value="${escapeHtml(b.text || '')}" placeholder="Текст варианта выбора" data-blk-field="text" autocomplete="off">
            <div class="blk-link-row">
              <select class="blk-target-select" data-blk-target>
                ${buildSceneTargetSelect(b.target)}
              </select>
              <input type="text" class="blk-note-input" value="${escapeHtml(b.note || '')}" placeholder="флаг / условие" data-blk-field="note" autocomplete="off">
            </div>
          </div>
        `;
      }

      // next
      return `
        <div class="blk blk-next" data-blk-id="${b.id}" data-blk-idx="${idx}">
          <div class="blk-head">
            <span class="blk-kind-label is-next">Переход к сцене</span>
            ${controls}
          </div>
          <div class="blk-link-row">
            <select class="blk-target-select" data-blk-target>
              ${buildSceneTargetSelect(b.target)}
            </select>
            <input type="text" class="blk-note-input" value="${escapeHtml(b.note || '')}" placeholder="условие (опц.)" data-blk-field="note" autocomplete="off">
          </div>
        </div>
      `;
    }).join('');

    blocksWrap.innerHTML = `
      <datalist id="${speakerDatalistId}">
        ${speakers.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('')}
      </datalist>
      <div class="blocks-list">${rowsHtml}</div>
    `;

    // Bind events inside each block
    blocksWrap.querySelectorAll('.blk').forEach((el) => {
      const idx = Number(el.getAttribute('data-blk-idx'));
      const blk = state.blocks[idx];

      el.querySelectorAll('textarea').forEach((ta) => autoGrow(ta));

      el.querySelectorAll('[data-blk-field]').forEach((input) => {
        const field = input.getAttribute('data-blk-field');
        const evt = input.tagName === 'SELECT' ? 'change' : 'input';
        input.addEventListener(evt, () => {
          pushUndo(evt === 'change');
          blk[field] = input.value;
          if (input.tagName === 'TEXTAREA') autoGrow(input);
          syncFromBlocks();
        });

        // Smooth keyboard flow: Enter in dialogue line adds next dialogue block immediately!
        if (blk.type === 'dialogue' && field === 'text') {
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              pushUndo(true);
              const newBlk = {
                id: nextBlockId(),
                type: 'dialogue',
                speaker: getNextSpeakerSuggestion() || blk.speaker || '',
                emotion: '',
                text: ''
              };
              state.blocks.splice(idx + 1, 0, newBlk);
              syncFromBlocks();
              renderBlocks(newBlk.id);
            }
          });
        }
      });

      const targetSelect = el.querySelector('[data-blk-target]');
      if (targetSelect) {
        targetSelect.addEventListener('change', async () => {
          if (targetSelect.value === '__new__') {
            const suggested = blk.text || 'Новая сцена';
            if (ctx.onCreateSceneFromEditor) {
              const newId = await ctx.onCreateSceneFromEditor(suggested, state.meta.group || 'Старт');
              if (newId) {
                pushUndo(true);
                blk.target = newId;
                syncFromBlocks();
              }
            }
            renderBlocks();
            return;
          }
          pushUndo(true);
          blk.target = targetSelect.value;
          syncFromBlocks();
        });
      }

      el.querySelectorAll('[data-blk-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const dir = Number(btn.getAttribute('data-blk-move'));
          const targetIdx = idx + dir;
          if (targetIdx < 0 || targetIdx >= state.blocks.length) return;
          pushUndo(true);
          const [item] = state.blocks.splice(idx, 1);
          state.blocks.splice(targetIdx, 0, item);
          syncFromBlocks();
          renderBlocks(item.id);
        });
      });

      el.querySelector('[data-blk-dup]')?.addEventListener('click', () => {
        pushUndo(true);
        const copy = { ...blk, id: nextBlockId() };
        state.blocks.splice(idx + 1, 0, copy);
        syncFromBlocks();
        renderBlocks(copy.id);
      });

      el.querySelector('[data-blk-del]')?.addEventListener('click', () => {
        const doRemove = () => {
          pushUndo(true);
          state.blocks.splice(idx, 1);
          syncFromBlocks();
          renderBlocks();
        };
        if (hasBlockContent(blk) && ctx.onConfirmDeleteBlock) {
          ctx.onConfirmDeleteBlock(describeBlock(blk), doRemove);
        } else {
          doRemove();
        }
      });
    });

    if (focusBlockId) {
      const target = blocksWrap.querySelector(`[data-blk-id="${focusBlockId}"]`);
      const focusEl = target?.querySelector('textarea, input[type="text"], select');
      if (focusEl) {
        focusEl.focus();
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  const addBlock = (type) => {
    pushUndo(true);
    let blk;
    if (type === 'dialogue') {
      blk = { id: nextBlockId(), type: 'dialogue', speaker: getNextSpeakerSuggestion(), emotion: '', text: '' };
    } else if (type === 'action') {
      blk = { id: nextBlockId(), type: 'action', text: '' };
    } else if (type === 'stage') {
      blk = { id: nextBlockId(), type: 'stage', kind: 'Фон', value: '' };
    } else if (type === 'choice') {
      blk = { id: nextBlockId(), type: 'choice', text: '', target: '', note: '' };
    } else {
      blk = { id: nextBlockId(), type: 'next', target: '', note: '' };
    }
    state.blocks.push(blk);
    syncFromBlocks();
    renderBlocks(blk.id);
  };

  const updatePreview = () => {
    preview.innerHTML = renderMarkdown(state.body, ctx.lookupAsset);
    preview.querySelectorAll('[data-jump]').forEach((el) => {
      el.addEventListener('click', () => {
        ctx.onJumpToScene?.(el.getAttribute('data-jump'));
      });
    });
    preview.querySelectorAll('[data-open-asset]').forEach((el) => {
      el.addEventListener('click', () => {
        ctx.onOpenAsset?.(el.getAttribute('data-open-asset'));
      });
    });
  };

  const setMode = (mode) => {
    if (state.mode === 'write' && mode === 'blocks' && isScene) {
      state.blocks = parseBodyToBlocks(textarea.value);
    }
    state.mode = mode;
    container.querySelectorAll('[data-editor-mode]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-editor-mode') === mode);
    });
    blocksWrap.hidden = mode !== 'blocks';
    textarea.hidden = mode !== 'write';
    preview.hidden = mode !== 'preview';
    blocksToolbar.hidden = mode !== 'blocks';
    mdToolbar.hidden = mode !== 'write';

    if (mode === 'blocks') renderBlocks();
    else if (mode === 'preview') updatePreview();
  };

  setMode(state.mode);

  textarea.addEventListener('input', () => {
    pushUndo(false);
    state.body = textarea.value;
    emitChange();
  });

  container.querySelectorAll('[data-meta-key]').forEach((input) => {
    input.addEventListener('input', () => {
      const key = input.getAttribute('data-meta-key');
      let val = input.value;
      if (key === 'characters') val = val.split(',').map((s) => s.trim()).filter(Boolean);
      state.meta[key] = val;
      if (key === 'title' || key === 'name') ctx.onTitleChange?.(val || file.path.split('/').pop());
      emitChange();
    });
  });

  container.querySelectorAll('[data-meta-bool]').forEach((input) => {
    input.addEventListener('change', () => {
      state.meta[input.getAttribute('data-meta-bool')] = input.checked;
      emitChange();
    });
  });

  container.querySelectorAll('[data-editor-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.getAttribute('data-editor-mode')));
  });

  container.querySelectorAll('[data-add-block]').forEach((btn) => {
    btn.addEventListener('click', () => addBlock(btn.getAttribute('data-add-block')));
  });

  container.querySelectorAll('[data-action="attach-file"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.onAttachFile?.((assetName) => {
        pushUndo(true);
        if (state.mode === 'blocks' && isScene) {
          const blk = { id: nextBlockId(), type: 'action', text: `![[${assetName}]]` };
          state.blocks.push(blk);
          syncFromBlocks();
          renderBlocks(blk.id);
        } else {
          insertAtCursor(textarea, `\n![[${assetName}]]\n`);
        }
      });
    });
  });

  undoBtn?.addEventListener('click', performUndo);
  redoBtn?.addEventListener('click', performRedo);

  container.querySelector('[data-action="play-scene"]')?.addEventListener('click', () => {
    ctx.onPlayScene?.(state.meta.id || file.path.split('/').pop().replace(/\.md$/i, ''));
  });

  container.querySelector('[data-action="toggle-meta"]').addEventListener('click', () => {
    state.metaOpen = !state.metaOpen;
    metaDrawer.hidden = !state.metaOpen;
  });

  container.querySelector('[data-action="copy-file"]').addEventListener('click', () => {
    ctx.onCopy?.(serializeDocument(state.meta, state.body));
  });

  container.querySelector('[data-action="open-history"]').addEventListener('click', () => {
    ctx.onOpenHistory?.(file);
  });

  container.querySelector('[data-action="delete-file"]').addEventListener('click', () => {
    ctx.onDelete?.(file);
  });

  container.querySelector('[data-action="resolve-conflict"]')?.addEventListener('click', () => {
    ctx.onResolveConflict?.(file);
  });

  container.querySelector('[data-action="open-conflict-copy"]')?.addEventListener('click', () => {
    if (file.conflict?.localCopyPath) ctx.onOpenConflictCopy?.(file.conflict.localCopyPath);
  });

  container.querySelector('[data-action="dismiss-conflict"]')?.addEventListener('click', () => {
    ctx.onDismissConflict?.(file);
  });

  // Raw Markdown quick-insert toolbar
  mdToolbar.querySelectorAll('[data-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-insert');
      if (type === 'dialogue') {
        ctx.onPickCharacter?.((name) => { pushUndo(true); insertAtCursor(textarea, `\n\n**${name.toUpperCase()}:** `); });
      } else if (type === 'choice') {
        ctx.onPickSceneTarget?.((targetId) => { pushUndo(true); insertAtCursor(textarea, `\n- Текст выбора -> ${targetId}`); });
      } else if (type === 'next') {
        ctx.onPickSceneTarget?.((targetId) => { pushUndo(true); insertAtCursor(textarea, `\n\n-> ${targetId}`); });
      } else if (type === 'stage') {
        pushUndo(true);
        insertAtCursor(textarea, `\n[Фон: ]`, 1);
      } else if (type === 'action') {
        pushUndo(true);
        insertAtCursor(textarea, `\n**`, 1);
      } else if (type === 'h2') {
        pushUndo(true);
        insertAtCursor(textarea, `\n## `);
      } else if (type === 'bullet') {
        pushUndo(true);
        insertAtCursor(textarea, `\n- `);
      } else if (type === 'check') {
        pushUndo(true);
        insertAtCursor(textarea, `\n- [ ] `);
      }
    });
  });

  return {
    destroy() {
      document.removeEventListener('keydown', onEditorKeydown);
    },
    updateSaveLabel(text) {
      if (saveIndicator) saveIndicator.textContent = text;
    },
    setContent(newRaw) {
      pushUndo(true);
      const p = parseDocument(newRaw, file.path);
      state.meta = { ...p.meta };
      state.body = p.body;
      textarea.value = state.body;
      if (isScene) state.blocks = parseBodyToBlocks(state.body);
      wordCountEl.textContent = `${countWords(state.body)} сл.`;
      if (state.mode === 'blocks') renderBlocks();
      else if (state.mode === 'preview') updatePreview();
    }
  };
}

// Mobile-friendly Markdown editor with VN quick-insert toolbar, metadata drawer, and preview.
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
  const state = {
    mode: ctx.initialMode || 'write', // write | preview
    metaOpen: false,
    meta: { ...parsed.meta },
    body: parsed.body
  };

  const titleLabel = state.meta.title || state.meta.name || file.path.split('/').pop();
  const isScene = category === 'scene';
  const isCharacter = category === 'character';

  const statusOptions = STATUS_ORDER.map(
    (s) => `<option value="${s}" ${state.meta.status === s ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`
  ).join('');

  container.innerHTML = `
    <div class="editor-shell">
      <div class="editor-subbar">
        <div class="segmented" role="tablist" aria-label="Режим редактора">
          <button type="button" class="seg-btn ${state.mode === 'write' ? 'is-active' : ''}" data-editor-mode="write" role="tab">
            ${icon('edit', 16)}<span>Текст</span>
          </button>
          <button type="button" class="seg-btn ${state.mode === 'preview' ? 'is-active' : ''}" data-editor-mode="preview" role="tab">
            ${icon('eye', 16)}<span>Просмотр</span>
          </button>
        </div>

        <div class="editor-subbar-actions">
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

      ${file.conflict ? `
        <div class="inline-alert is-conflict">
          <div>
            <strong>Конфликт версий.</strong> Этот файл обновили на другом устройстве.
          </div>
          <button type="button" class="btn btn-sm btn-danger" data-action="resolve-conflict">Сравнить</button>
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
            <span>ID сцены (для ссылок -> id)</span>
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
            <span>Папка / ветка</span>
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
        <textarea class="md-textarea" spellcheck="true" placeholder="Пишите в Markdown...">${escapeHtml(state.body)}</textarea>
        <article class="md-preview" hidden></article>
      </div>

      <footer class="editor-footer">
        <div class="quick-insert-bar">
          ${isScene ? `
            <button type="button" class="tool-btn" data-insert="dialogue">${icon('message', 15)}<span>Реплика</span></button>
            <button type="button" class="tool-btn" data-insert="choice">${icon('choice', 15)}<span>Выбор</span></button>
            <button type="button" class="tool-btn" data-insert="stage"><span>[Фон/эмоция]</span></button>
            <button type="button" class="tool-btn" data-insert="action"><span>*Действие*</span></button>
            <button type="button" class="tool-btn" data-insert="next">${icon('arrowRight', 15)}<span>Переход</span></button>
          ` : `
            <button type="button" class="tool-btn" data-insert="h2"><span>Заголовок</span></button>
            <button type="button" class="tool-btn" data-insert="bullet"><span>Список</span></button>
            <button type="button" class="tool-btn" data-insert="check"><span>Чеклист</span></button>
          `}
        </div>
        <div class="editor-stats">
          <span class="word-count">${countWords(state.body)} сл.</span>
          <span class="save-indicator">${file.dirty ? 'Черновик на устройстве' : 'Сохранено'}</span>
        </div>
      </footer>
    </div>
  `;

  const textarea = container.querySelector('.md-textarea');
  const preview = container.querySelector('.md-preview');
  const metaDrawer = container.querySelector('.meta-drawer');
  const wordCountEl = container.querySelector('.word-count');
  const saveIndicator = container.querySelector('.save-indicator');
  const quickBar = container.querySelector('.quick-insert-bar');

  const updatePreview = () => {
    preview.innerHTML = renderMarkdown(state.body);
    preview.querySelectorAll('[data-jump]').forEach((el) => {
      el.addEventListener('click', () => {
        const targetId = el.getAttribute('data-jump');
        ctx.onJumpToScene?.(targetId);
      });
    });
  };

  const setMode = (mode) => {
    state.mode = mode;
    container.querySelectorAll('[data-editor-mode]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-editor-mode') === mode);
    });
    if (mode === 'preview') {
      updatePreview();
      textarea.hidden = true;
      preview.hidden = false;
      quickBar.hidden = true;
    } else {
      textarea.hidden = false;
      preview.hidden = true;
      quickBar.hidden = false;
    }
  };

  if (state.mode === 'preview') setMode('preview');

  const emitChange = () => {
    const fullContent = serializeDocument(state.meta, state.body);
    wordCountEl.textContent = `${countWords(state.body)} сл.`;
    saveIndicator.textContent = 'Сохранение...';
    ctx.onChange?.(fullContent, () => {
      saveIndicator.textContent = navigator.onLine ? 'В очереди / сохранено' : 'Сохранено офлайн';
    });
  };

  textarea.addEventListener('input', () => {
    state.body = textarea.value;
    emitChange();
  });

  // Meta fields
  container.querySelectorAll('[data-meta-key]').forEach((input) => {
    input.addEventListener('input', () => {
      const key = input.getAttribute('data-meta-key');
      let val = input.value;
      if (key === 'characters') {
        val = val.split(',').map((s) => s.trim()).filter(Boolean);
      }
      state.meta[key] = val;
      if (key === 'title' || key === 'name') {
        ctx.onTitleChange?.(val || file.path.split('/').pop());
      }
      emitChange();
    });
  });

  container.querySelectorAll('[data-meta-bool]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.getAttribute('data-meta-bool');
      state.meta[key] = input.checked;
      emitChange();
    });
  });

  container.querySelectorAll('[data-editor-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.getAttribute('data-editor-mode')));
  });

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

  const conflictBtn = container.querySelector('[data-action="resolve-conflict"]');
  if (conflictBtn) {
    conflictBtn.addEventListener('click', () => ctx.onResolveConflict?.(file));
  }

  // Quick-insert toolbar
  container.querySelectorAll('[data-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-insert');
      if (type === 'dialogue') {
        ctx.onPickCharacter?.((name) => {
          insertAtCursor(textarea, `\n\n**${name.toUpperCase()}:** `);
        });
      } else if (type === 'choice') {
        ctx.onPickSceneTarget?.((targetId) => {
          insertAtCursor(textarea, `\n- Текст выбора -> ${targetId}`);
        });
      } else if (type === 'next') {
        ctx.onPickSceneTarget?.((targetId) => {
          insertAtCursor(textarea, `\n\n-> ${targetId}`);
        });
      } else if (type === 'stage') {
        insertAtCursor(textarea, `\n[Фон: ]`, 1);
      } else if (type === 'action') {
        insertAtCursor(textarea, `\n**`, 1);
      } else if (type === 'h2') {
        insertAtCursor(textarea, `\n## `);
      } else if (type === 'bullet') {
        insertAtCursor(textarea, `\n- `);
      } else if (type === 'check') {
        insertAtCursor(textarea, `\n- [ ] `);
      }
    });
  });

  return {
    updateSaveLabel(text) {
      if (saveIndicator) saveIndicator.textContent = text;
    },
    setContent(newRaw) {
      const p = parseDocument(newRaw, file.path);
      state.meta = { ...p.meta };
      state.body = p.body;
      textarea.value = state.body;
      wordCountEl.textContent = `${countWords(state.body)} сл.`;
      if (state.mode === 'preview') updatePreview();
    }
  };
}

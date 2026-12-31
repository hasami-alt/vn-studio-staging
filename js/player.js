// Interactive VN playtest runner: steps through Markdown lines, stage cues, choices, and jumps between scenes.
import { icon } from './icons.js';
import { escapeHtml, parseDocument } from './parser.js';

function parsePlayableSteps(body = '') {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const steps = [];
  const choices = [];
  let nextLink = null;
  let currentBg = '';
  let currentAudio = '';
  let currentMood = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('<!--') || /^#{1,3}\s+/.test(line)) continue;
    if (/^\*\*ВЫБОР:\*\*$/i.test(line)) continue;

    // Stage cue [Фон: ...] / [Звук: ...] / [Перс: эмоция]
    if (/^\[.+\]$/.test(line)) {
      const inner = line.slice(1, -1).trim();
      if (/^фон\s*:/i.test(inner)) {
        currentBg = inner.replace(/^фон\s*:\s*/i, '').trim();
      } else if (/^(звук|музыка|bgm|sfx)\s*:/i.test(inner)) {
        currentAudio = inner.replace(/^(звук|музыка|bgm|sfx)\s*:\s*/i, '').trim();
      } else {
        currentMood = inner;
      }
      continue;
    }

    // Standalone next transition -> target_id (note)
    const soloArrow = line.match(/^->\s*`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?$/);
    if (soloArrow) {
      nextLink = {
        target: soloArrow[1].trim(),
        note: soloArrow[2] ? soloArrow[2].trim() : ''
      };
      continue;
    }

    // Choice item - Text -> target_id (note)
    const li = line.match(/^[-*+]\s+(.+)$/) || line.match(/^\d+[.)]\s+(.+)$/);
    if (li && li[1].includes('->')) {
      const parts = li[1].split('->');
      const text = parts[0].replace(/[*`]/g, '').trim();
      const targetMatch = parts.slice(1).join('->').trim().match(/^`?([a-zA-Z0-9_./-]+)`?(?:\s*\(([^)]+)\))?/);
      if (targetMatch) {
        choices.push({
          text: text || targetMatch[1],
          target: targetMatch[1].trim(),
          note: targetMatch[2] ? targetMatch[2].trim() : ''
        });
        continue;
      }
    }

    // Wiki link [[target]]
    const wiki = line.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
    if (wiki) {
      nextLink = { target: wiki[1].trim(), note: '' };
      continue;
    }

    // Dialogue line **NAME:** text
    const dlg = line.match(/^\*\*([^*:]+):\*\*\s*(.+)$/);
    if (dlg) {
      steps.push({
        type: 'dialogue',
        speaker: dlg[1].trim(),
        text: dlg[2].replace(/\*\*/g, '').replace(/^\*|\*$/g, '').trim(),
        bg: currentBg,
        audio: currentAudio,
        mood: currentMood
      });
      continue;
    }

    // Action line *text*
    if (/^\*[^*].*[^*]\*$/.test(line)) {
      steps.push({
        type: 'action',
        text: line.slice(1, -1).trim(),
        bg: currentBg,
        audio: currentAudio,
        mood: currentMood
      });
      continue;
    }

    // Regular narration paragraph
    steps.push({
      type: 'narration',
      text: line.replace(/\*\*/g, '').replace(/^\*|\*$/g, '').trim(),
      bg: currentBg,
      audio: currentAudio,
      mood: currentMood
    });
  }

  return { steps, choices, nextLink, bg: currentBg, audio: currentAudio, mood: currentMood };
}

export function openPlayer(overlayRoot, startSceneId, getSceneById, callbacks = {}) {
  const initialStart = startSceneId;
  const state = {
    sceneId: startSceneId,
    stepIdx: 0,
    history: [], // [{ sceneId, stepIdx }]
    log: [], // [{ type, speaker, text, sceneTitle }]
    showLog: false,
    flags: [],
    missingTarget: null
  };

  function getParsedScene(id) {
    const node = getSceneById(id);
    if (!node) return null;
    const { meta, body } = parseDocument(node.content, node.path);
    const parsed = parsePlayableSteps(body);
    return {
      node,
      meta,
      ...parsed
    };
  }

  function recordStep(scene, step) {
    if (!step) return;
    const last = state.log[state.log.length - 1];
    if (last && last.text === step.text && last.sceneId === scene.node.id) return;
    state.log.push({
      sceneId: scene.node.id,
      sceneTitle: scene.meta.title || scene.node.id,
      type: step.type,
      speaker: step.speaker || '',
      text: step.text
    });
    if (state.log.length > 150) state.log.shift();
  }

  function render() {
    if (state.missingTarget) {
      overlayRoot.hidden = false;
      overlayRoot.innerHTML = `
        <div class="player-overlay" role="dialog" aria-modal="true" aria-label="Проигрыватель">
          <div class="player-topbar">
            <div class="player-scene-info">
              <strong>Сцена не создана</strong>
              <span>${escapeHtml(state.missingTarget)}</span>
            </div>
            <div class="player-top-actions">
              <button type="button" class="icon-btn" data-p-back title="Назад">${icon('back', 19)}</button>
              <button type="button" class="icon-btn" data-p-close title="Закрыть">${icon('close', 20)}</button>
            </div>
          </div>
          <div class="player-stage">
            <div class="player-end-card">
              <p>Переход ведёт на сцену <code>${escapeHtml(state.missingTarget)}</code>, но её файла ещё нет.</p>
              <div class="player-end-actions">
                <button type="button" class="btn btn-primary" data-p-create="${escapeHtml(state.missingTarget)}">${icon('plus', 16)}<span>Создать эту сцену</span></button>
                <button type="button" class="btn" data-p-back>Назад</button>
              </div>
            </div>
          </div>
        </div>
      `;
      bindCommon();
      return;
    }

    const scene = getParsedScene(state.sceneId);
    if (!scene) {
      state.missingTarget = state.sceneId;
      render();
      return;
    }

    const total = scene.steps.length;
    const isAtChoicePoint = total === 0 || state.stepIdx >= total - 1;
    const currentStep = total > 0 ? scene.steps[Math.min(state.stepIdx, total - 1)] : null;
    if (currentStep) recordStep(scene, currentStep);

    const activeBg = currentStep?.bg || scene.bg || '';
    const activeAudio = currentStep?.audio || scene.audio || '';
    const activeMood = currentStep?.mood || scene.mood || '';
    const sceneTitle = scene.meta.title || scene.node.id;

    let bodyHtml = '';
    if (state.showLog) {
      bodyHtml = `
        <div class="player-log">
          ${state.log.map((item) => `
            <div class="player-log-item is-${item.type}">
              ${item.speaker ? `<strong>${escapeHtml(item.speaker)}:</strong> ` : ''}
              <span>${escapeHtml(item.text)}</span>
            </div>
          `).join('') || '<div class="empty-state"><p>Журнал пока пуст.</p></div>'}
        </div>
      `;
    } else {
      const cues = [];
      if (activeBg) cues.push(`Фон: ${activeBg}`);
      if (activeAudio) cues.push(`Звук: ${activeAudio}`);
      if (activeMood) cues.push(activeMood);

      const choicesHtml = isAtChoicePoint && scene.choices.length > 0 ? `
        <div class="player-choices">
          ${scene.choices.map((c, idx) => `
            <button type="button" class="player-choice-btn" data-p-choice="${idx}">
              <span class="pc-index">${idx + 1}</span>
              <span class="pc-text">${escapeHtml(c.text)}</span>
              <span class="pc-meta">${escapeHtml(c.note ? `${c.note} · ` : '')}→ ${escapeHtml(c.target)}</span>
            </button>
          `).join('')}
        </div>
      ` : '';

      const nextHtml = isAtChoicePoint && scene.choices.length === 0 ? (
        scene.nextLink ? `
          <div class="player-choices">
            <button type="button" class="player-choice-btn is-next" data-p-jump="${escapeHtml(scene.nextLink.target)}">
              <span class="pc-text">Далее</span>
              <span class="pc-meta">${escapeHtml(scene.nextLink.note ? `${scene.nextLink.note} · ` : '')}→ ${escapeHtml(scene.nextLink.target)}</span>
            </button>
          </div>
        ` : `
          <div class="player-end-card">
            <strong>${scene.meta.ending ? 'Финал сцены' : 'Конец ветки'}</strong>
            <p>${scene.meta.ending ? 'Вы дошли до концовки.' : 'У этой сцены пока нет переходов дальше.'}</p>
            <div class="player-end-actions">
              <button type="button" class="btn btn-primary" data-p-restart>Начать сначала</button>
              <button type="button" class="btn" data-p-edit>Редактировать сцену</button>
            </div>
          </div>
        `
      ) : '';

      const dialogBox = currentStep ? `
        <div class="player-textbox is-${currentStep.type}" data-p-advance title="Нажмите, чтобы продолжить">
          ${currentStep.speaker ? `<div class="player-speaker">${escapeHtml(currentStep.speaker)}</div>` : ''}
          <div class="player-text">${escapeHtml(currentStep.text)}</div>
          ${!isAtChoicePoint ? `<div class="player-tap-hint">Далее ${state.stepIdx + 1}/${total}</div>` : ''}
        </div>
      ` : `
        <div class="player-textbox is-empty">
          <div class="player-text">В этой сцене пока нет текста.</div>
        </div>
      `;

      bodyHtml = `
        <div class="player-stage">
          <div class="player-cues">
            ${cues.length ? cues.map((c) => `<span>${escapeHtml(c)}</span>`).join('') : '<span>Сцена без ремарок</span>'}
          </div>
          ${state.flags.length ? `<div class="player-flags">Заметки/флаги: ${escapeHtml(state.flags.join(' · '))}</div>` : ''}
          <div class="player-spacer"></div>
          ${choicesHtml}
          ${nextHtml}
          ${dialogBox}
        </div>
      `;
    }

    overlayRoot.hidden = false;
    overlayRoot.innerHTML = `
      <div class="player-overlay" role="dialog" aria-modal="true" aria-label="Проигрыватель новеллы">
        <div class="player-topbar">
          <div class="player-scene-info">
            <strong>${escapeHtml(sceneTitle)}</strong>
            <span>${escapeHtml(scene.meta.group || '')}${total ? ` · шаг ${Math.min(state.stepIdx + 1, total)}/${total}` : ''}</span>
          </div>
          <div class="player-top-actions">
            <button type="button" class="icon-btn" data-p-back title="Шаг назад" ${state.history.length === 0 ? 'disabled' : ''}>${icon('back', 19)}</button>
            <button type="button" class="icon-btn" data-p-log title="Журнал" aria-pressed="${state.showLog}">${icon('docs', 18)}</button>
            <button type="button" class="icon-btn" data-p-restart title="Начать сначала">${icon('sync', 18)}</button>
            <button type="button" class="icon-btn" data-p-edit title="Править сцену">${icon('edit', 18)}</button>
            <button type="button" class="icon-btn" data-p-close title="Закрыть">${icon('close', 20)}</button>
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;
    bindCommon(scene);
  }

  function advance() {
    const scene = getParsedScene(state.sceneId);
    if (!scene || state.showLog || state.missingTarget) return;
    if (state.stepIdx < scene.steps.length - 1) {
      state.history.push({ sceneId: state.sceneId, stepIdx: state.stepIdx });
      state.stepIdx += 1;
      render();
    } else if (scene.choices.length === 0 && scene.nextLink) {
      jumpTo(scene.nextLink.target, scene.nextLink.note);
    }
  }

  function jumpTo(targetId, note = '', choiceLabel = '') {
    state.history.push({ sceneId: state.sceneId, stepIdx: state.stepIdx });
    if (choiceLabel) {
      state.log.push({ sceneId: state.sceneId, type: 'choice', speaker: 'Выбор', text: choiceLabel });
    }
    if (note) state.flags.push(note);
    state.missingTarget = null;
    state.sceneId = targetId;
    state.stepIdx = 0;
    render();
  }

  function goBack() {
    const prev = state.history.pop();
    if (!prev) return;
    state.missingTarget = null;
    state.sceneId = prev.sceneId;
    state.stepIdx = prev.stepIdx;
    render();
  }

  function close() {
    document.removeEventListener('keydown', onKey);
    overlayRoot.hidden = true;
    overlayRoot.innerHTML = '';
    callbacks.onClose?.();
  }

  function bindCommon(scene) {
    overlayRoot.querySelector('[data-p-close]')?.addEventListener('click', close);
    overlayRoot.querySelectorAll('[data-p-back]').forEach((b) => b.addEventListener('click', goBack));
    overlayRoot.querySelector('[data-p-log]')?.addEventListener('click', () => {
      state.showLog = !state.showLog;
      render();
    });
    overlayRoot.querySelectorAll('[data-p-restart]').forEach((b) => b.addEventListener('click', () => {
      state.sceneId = initialStart;
      state.stepIdx = 0;
      state.history = [];
      state.log = [];
      state.flags = [];
      state.missingTarget = null;
      state.showLog = false;
      render();
    }));
    overlayRoot.querySelectorAll('[data-p-edit]').forEach((b) => b.addEventListener('click', () => {
      const target = state.sceneId;
      close();
      callbacks.onEditScene?.(target);
    }));
    overlayRoot.querySelector('[data-p-advance]')?.addEventListener('click', advance);
    overlayRoot.querySelectorAll('[data-p-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-p-choice'));
        const choice = scene?.choices[idx];
        if (choice) jumpTo(choice.target, choice.note, choice.text);
      });
    });
    overlayRoot.querySelectorAll('[data-p-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        jumpTo(btn.getAttribute('data-p-jump'));
      });
    });
    overlayRoot.querySelectorAll('[data-p-create]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-p-create');
        close();
        await callbacks.onCreateMissing?.(id);
      });
    });
  }

  function onKey(e) {
    if (overlayRoot.hidden) return;
    if (e.key === 'Escape') {
      close();
    } else if (e.key === ' ' || e.key === 'Enter') {
      if (e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      advance();
    } else if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      goBack();
    } else if (/^[1-9]$/.test(e.key)) {
      const scene = getParsedScene(state.sceneId);
      const idx = Number(e.key) - 1;
      if (scene && scene.choices[idx] && (scene.steps.length === 0 || state.stepIdx >= scene.steps.length - 1)) {
        jumpTo(scene.choices[idx].target, scene.choices[idx].note, scene.choices[idx].text);
      }
    }
  }

  document.addEventListener('keydown', onKey);
  render();

  return { close };
}

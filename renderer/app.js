'use strict';

const EMOTION_LABELS = {
  neutral: '平静',
  happy: '开心',
  angry: '生气',
  sad: '难过',
  surprised: '惊讶',
  shy: '害羞',
  smug: '得意',
  scared: '害怕',
  tired: '疲惫',
  thinking: '思考',
  serious: '黑化',
  panic: '慌乱'
};

const EMOTION_KEYWORDS = {
  angry: ['生气', '愤怒', '可恶', '讨厌', '烦死', '闭嘴', '滚开', '走开', '出去', '别烦', '哼', '无礼', '放肆', '轻蔑', '看不起', '不屑', '吵死', '欠揍', '火大', '恼怒', '发火', '气死', '冒犯', '聒噪'],
  sad: ['难过', '伤心', '哭泣', '流泪', '呜呜', '遗憾', '孤独', '寂寞', '委屈', '想哭', '叹气', '唉', '低落', '沮丧', '悲伤', '心疼', '哭', '泪'],
  happy: ['开心', '高兴', '哈哈', '嘻嘻', '太好', '真棒', '喜欢', '幸福', '愉快', '太好了', '喵', '乐', '棒', '不错', '满意', '欣慰'],
  surprised: ['惊讶', '竟然', '居然', '什么', '咦', '吃惊', '意外', '吓一跳', '哇', '天哪', '不会吧', '真的假的', '意想不到', '万万'],
  shy: ['害羞', '脸红', '不好意思', '羞', '扭捏', '别看我', '讨厌啦', '才不是', '才没有', '难为情', '羞涩', '忸怩'],
  scared: ['害怕', '可怕', '恐怖', '吓死', '不敢', '瑟瑟发抖', '好怕', '惊悚', '毛骨悚然', '逃', '发抖'],
  tired: ['困', '累', '睡', '哈欠', '疲惫', '没精神', '想睡', '倦', '打盹', '犯困'],
  thinking: ['思考', '想想', '唔', '或许', '大概', '也许', '让我想想', '这个嘛', '说不定', '考虑', '琢磨', '思索'],
  smug: ['哼哼', '得意', '当然', '那是自然', '吾辈可是', '就这', '不过如此', '小意思', '本大', '傲娇', '才', '哼', '愚昧'],
  panic: ['慌乱', '怎么办', '糟糕', '完了', '糟了', '不要', '救命', '着急', '慌张', '手忙脚乱', '啊呀', '大事不妙'],
  serious: ['认真', '严肃', '黑化', '危险', '诅咒', '不原谅', '绝不会', '必须', '绝对', '杀', '死', '代价']
};

function classifyEmotion(text) {
  if (!text) return 'neutral';
  const scores = {};
  let best = 'neutral';
  let bestScore = 0;
  for (const [emo, words] of Object.entries(EMOTION_KEYWORDS)) {
    let s = 0;
    for (const w of words) {
      if (text.includes(w)) s += (w.length >= 2 ? 1 : 0.5);
    }
    scores[emo] = s;
    if (s > bestScore) { bestScore = s; best = emo; }
  }
  return bestScore > 0 ? best : 'neutral';
}

(async function main() {
  const canvas = document.getElementById('pet');
  const renderer = new PetRenderer(canvas);

  // ---- state ----
  let settings = null;
  let files = [];
  let emotions = {};
  let history = [];
  let currentEmotion = 'neutral';
  let chatBusy = false;
  let streamText = '';
  let cancelRequested = false;
  let editorSelectedEmotion = 'neutral';

  // ---- DOM refs ----
  const bubble = document.getElementById('bubble');
  const bubbleText = document.getElementById('bubble-text');
  const bubbleTyping = document.getElementById('bubble-typing');
  const bubbleInputRow = document.getElementById('bubble-input-row');
  const bubbleInput = document.getElementById('bubble-input');
  const bubbleSend = document.getElementById('bubble-send');
  const bubbleClose = document.getElementById('bubble-close');
  const bubbleActions = document.getElementById('bubble-actions');

  const editor = document.getElementById('editor');
  const editorGrid = document.getElementById('editor-grid');
  const editorEmotions = document.getElementById('editor-emotions');
  const editorCurrent = document.getElementById('editor-current');
  const settingsModal = document.getElementById('settings');

  function setEmotion(emo) {
    currentEmotion = emo;
    const file = emotions[emo];
    if (file) renderer.setEmotion(file);
  }

  function fileForEmotion(emo) { return emotions[emo] || null; }
  function emotionForFile(file) {
    for (const [e, f] of Object.entries(emotions)) if (f === file) return e;
    return null;
  }

  // ---- bubble ----
  function showBubble(mode) {
    bubble.classList.remove('hidden');
    bubbleText.innerHTML = '';
    bubbleTyping.classList.add('hidden');
    bubbleInputRow.style.display = 'none';
    bubbleActions.style.display = 'none';
    if (mode === 'input') {
      bubbleInputRow.style.display = 'flex';
      bubbleInput.focus();
    } else if (mode === 'typing') {
      bubbleTyping.classList.remove('hidden');
    } else if (mode === 'reply') {
      bubbleActions.style.display = 'flex';
    }
  }

  function hideBubble() {
    if (chatBusy) {
      cancelRequested = true;
      window.petAPI.cancelChat();
    }
    bubble.classList.add('hidden');
  }

  function renderStream(text) {
    bubbleTyping.classList.add('hidden');
    bubbleInputRow.style.display = 'none';
    bubbleActions.style.display = 'flex';
    const span = document.createElement('span');
    span.textContent = text;
    const cursor = document.createElement('span');
    cursor.className = 'cursor';
    bubbleText.innerHTML = '';
    bubbleText.appendChild(span);
    bubbleText.appendChild(cursor);
    bubbleText.scrollTop = bubbleText.scrollHeight;
  }

  function renderFinal(text) {
    bubbleTyping.classList.add('hidden');
    bubbleInputRow.style.display = 'flex';
    bubbleActions.style.display = 'flex';
    bubbleText.textContent = text;
    bubbleText.scrollTop = bubbleText.scrollHeight;
  }

  // ---- chat ----
  async function sendMessage(text) {
    const msg = (text || '').trim();
    if (!msg || chatBusy) return;
    chatBusy = true;
    cancelRequested = false;
    streamText = '';
    history.push({ role: 'user', content: msg });
    setEmotion('thinking');
    showBubble('typing');
    bubbleInput.value = '';

    const res = await window.petAPI.chat(history);
    chatBusy = false;

    if (cancelRequested) return;

    if (res && res.ok) {
      const final = streamText.trim() || '……';
      history.push({ role: 'assistant', content: final });
      renderFinal(final);
      setEmotion(classifyEmotion(final));
    } else {
      const err = (res && res.error) || '网络异常';
      renderFinal('（吾辈这边断线了…… ' + err + '）');
      setEmotion('sad');
    }
  }

  window.petAPI.onChatChunk(({ text }) => {
    if (!chatBusy) return;
    streamText += text;
    renderStream(streamText);
  });

  window.petAPI.onUiAction((action) => {
    if (!action || !action.type) return;
    if (action.type === 'open-chat') {
      if (!editor.classList.contains('hidden') || !settingsModal.classList.contains('hidden')) return;
      showBubble('input');
    } else if (action.type === 'open-expression-editor') {
      openEditor();
    } else if (action.type === 'open-settings') {
      openSettings();
    }
  });

  bubbleSend.addEventListener('click', () => sendMessage(bubbleInput.value));
  bubbleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendMessage(bubbleInput.value); }
    if (e.key === 'Escape') hideBubble();
  });
  bubbleClose.addEventListener('click', () => hideBubble());

  // 快速情绪按钮
  bubbleActions.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-emotion]');
    if (btn) setEmotion(btn.dataset.emotion);
  });

  // ---- drag & click on pet ----
  let dragging = false;
  let moved = false;
  let startX = 0, startY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.screenX;
    startY = e.screenY;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    window.petAPI.dragStart();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.screenX - startX;
    const dy = e.screenY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    window.petAPI.dragMove(dx, dy);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
    if (!moved) onPetClick();
  });

  function onPetClick() {
    if (!editor.classList.contains('hidden') || !settingsModal.classList.contains('hidden')) return;
    if (bubble.classList.contains('hidden')) {
      showBubble('input');
    } else {
      hideBubble();
    }
  }

  // ---- expression editor ----
  function openEditor() {
    editorSelectedEmotion = currentEmotion;
    renderEditor();
    editor.classList.remove('hidden');
  }

  function renderEditor() {
    // pills
    editorEmotions.innerHTML = '';
    const emoKeys = Object.keys(EMOTION_LABELS);
    for (const k of emoKeys) {
      const pill = document.createElement('button');
      pill.className = 'pill' + (k === editorSelectedEmotion ? ' active' : '');
      pill.textContent = EMOTION_LABELS[k];
      pill.dataset.emotion = k;
      editorEmotions.appendChild(pill);
    }
    editorCurrent.textContent = EMOTION_LABELS[editorSelectedEmotion] || editorSelectedEmotion;

    // grid
    editorGrid.innerHTML = '';
    for (const f of files) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      const assigned = emotionForFile(f.file);
      if (assigned === editorSelectedEmotion) cell.classList.add('selected');

      const img = document.createElement('img');
      img.src = f.url;
      img.draggable = false;
      cell.appendChild(img);

      const tag = document.createElement('div');
      tag.className = 'tag';
      tag.textContent = assigned ? (EMOTION_LABELS[assigned] || assigned) : '未分配';
      cell.appendChild(tag);

      cell.addEventListener('click', () => {
        // 解除该图之前占用的情绪，再分配给当前情绪
        for (const [e, v] of Object.entries(emotions)) {
          if (v === f.file) delete emotions[e];
        }
        emotions[editorSelectedEmotion] = f.file;
        setEmotion(editorSelectedEmotion);
        renderEditor();
      });
      editorGrid.appendChild(cell);
    }
  }

  editorEmotions.addEventListener('click', (e) => {
    const pill = e.target.closest('.pill');
    if (!pill) return;
    editorSelectedEmotion = pill.dataset.emotion;
    renderEditor();
  });

  document.getElementById('editor-save').addEventListener('click', async () => {
    await window.petAPI.setSettings({ emotions });
    editor.classList.add('hidden');
    setEmotion(currentEmotion);
  });

  // ---- settings ----
  function openSettings() {
    document.getElementById('set-apikey').value = settings.apiKey || '';
    document.getElementById('set-model').value = settings.model || '';
    document.getElementById('set-apiurl').value = settings.apiUrl || '';
    document.getElementById('set-scale').value = String(settings.petScale || 1.0);
    document.getElementById('set-ontop').checked = !!(settings.window && settings.window.alwaysOnTop);
    settingsModal.classList.remove('hidden');
  }

  document.getElementById('settings-save').addEventListener('click', async () => {
    const petScale = parseFloat(document.getElementById('set-scale').value) || 1.0;
    const partial = {
      apiKey: document.getElementById('set-apikey').value.trim(),
      model: document.getElementById('set-model').value.trim(),
      apiUrl: document.getElementById('set-apiurl').value.trim(),
      petScale,
      window: {
        alwaysOnTop: document.getElementById('set-ontop').checked,
        clickThrough: settings.window ? settings.window.clickThrough : false
      }
    };
    settings = await window.petAPI.setSettings(partial);
    if (window.petAPI.resizeWindow) window.petAPI.resizeWindow(petScale);
    settingsModal.classList.add('hidden');
  });

  // 关闭按钮（data-close）
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.close;
      if (id === 'editor') editor.classList.add('hidden');
      if (id === 'settings') settingsModal.classList.add('hidden');
    });
  });

  // ---- init ----
  try {
    settings = await window.petAPI.getSettings();
    const expr = await window.petAPI.listExpressions();
    files = expr.files || [];
    emotions = Object.assign({}, settings.emotions || {}, expr.emotions || {});

    await renderer.loadTextures(files);
    renderer.scale = 1.0;
    renderer.setEmotionImmediate(emotions.neutral || (files[0] && files[0].file));
    renderer.start();

    if (window.petAPI.resizeWindow) window.petAPI.resizeWindow(settings.petScale || 1.0);

    // 定时轻微呼吸脉冲，保持活力
    setInterval(() => {
      if (!chatBusy && bubble.classList.contains('hidden')) renderer._triggerBounce();
    }, 12000);

    window.petAPI.reportReady({ webgl: true, files: files.length, emotions: Object.keys(emotions).length });

    // 冒烟测试：自动跑一次对话，验证 IPC + 流式链路
    if (new URLSearchParams(location.search).get('smoke') === '1') {
      try {
        chatBusy = true;
        streamText = '';
        const res = await window.petAPI.chat([{ role: 'user', content: '用一句话介绍你自己' }]);
        chatBusy = false;
        console.log('[smoke-chat]', JSON.stringify({ ok: !!(res && res.ok), error: res && res.error, text: streamText.slice(0, 80) }));
      } catch (err) {
        chatBusy = false;
        console.log('[smoke-chat] thrown:', String(err && err.message || err));
      }
    }
  } catch (err) {
    console.error('init failed:', err);
    window.petAPI.reportReady({ error: String(err && err.message || err) });
  }
})();

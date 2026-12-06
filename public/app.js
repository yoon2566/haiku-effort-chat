'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const ui = {
    composer: $('composer'), prompt: $('prompt'), messages: $('messages'), send: $('send'),
    attach: $('attach'), imageInput: $('imageInput'), attachments: $('attachments'),
    status: $('status'), previewDialog: $('previewDialog'), previewFrame: $('previewFrame'),
    thinkingToggle: $('thinkingToggle'), thinkingLabel: $('thinkingLabel'),
    effortSelect: $('effortSelect'), imageModeToggle: $('imageModeToggle'), imageModeLabel: $('imageModeLabel')
  };
  const conversation = [];
  let conversationMemory = window.HaikuConversationMemory.create();
  // What the student sees, kept apart from `conversation` because compaction
  // rewrites the model history while the visible chat stays as it was.
  const chatLog = [];
  let restoring = true;
  const attached = [];
  const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const MAX_HTML_BYTES = 2 * 1024 * 1024;
  const MAX_HTML_CHARS = 300000;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
  // Pictures sent with an image request are redrawn smaller first.
  const REFERENCE_MAX_EDGE = 1536;
  const REFERENCE_MAX_BYTES = 3 * 1024 * 1024;
  const CHAT_PLACEHOLDER = ui.prompt.placeholder;
  const IMAGE_PLACEHOLDER = '만들 이미지를 설명해 주세요 (그림 4장까지 첨부)';
  let controller = null;
  let addingImages = false;
  const recoveryButtons = new Set();
  const answerViews = new WeakMap();
  let previewToken = null;
  let activePreviewHtml = null;
  function openGameTab(html) {
    if (!window.BroadcastChannel) { ui.status.textContent = '이 브라우저에서는 게임 미리보기를 이용해 주세요.'; return; }
    const token = crypto.randomUUID();
    const channel = new BroadcastChannel('haiku-game-' + token);
    const timer = setTimeout(() => { channel.close(); ui.status.textContent = '새 탭이 열리지 않았다면 팝업 허용 후 다시 눌러 주세요.'; }, 30000);
    channel.onmessage = ({ data }) => {
      if (data?.type === 'ready') channel.postMessage({ type: 'game', html });
      if (data?.type === 'loaded') {
        clearTimeout(timer); channel.close();
        // Stop the embedded copy only once the separate player has received it.
        if (activePreviewHtml === html && ui.previewDialog.open) ui.previewDialog.close();
        ui.status.textContent = '새 탭에서 게임을 실행했습니다.';
      }
    };
    window.open('/play.html#' + token, '_blank', 'noopener');
  }
  const THINKING_PREFERENCE = 'haiku-thinking-enabled';
  const EFFORT_PREFERENCE = 'haiku-effort';
  const EFFORTS = ['medium', 'high'];
  const OPTION_PREFERENCE = 'haiku-model-option';
  // Haiku is always available; the others appear only while a teacher has them on.
  const MODEL_OPTIONS = [
    { id: 'haiku-medium', label: 'Haiku 5.5', effort: 'medium', always: true },
    { id: 'haiku-high', label: 'Haiku 5.5', effort: 'high', always: true },
    { id: 'sol-medium', label: 'Sol 6.2', effort: 'medium' },
    { id: 'sol-high', label: 'Sol 6.2', effort: 'high' },
    { id: 'neon-medium', label: 'Neon 4', effort: 'medium' },
    { id: 'neon-high', label: 'Neon 4', effort: 'high' },
    { id: 'opus-medium', label: 'Opus 5.5', effort: 'medium' },
    { id: 'opus-high', label: 'Opus 5.5', effort: 'high' }
  ];
  const optionInfo = id => MODEL_OPTIONS.find(item => item.id === id) || MODEL_OPTIONS[0];
  // Only Haiku can turn reasoning off. The others always reason, so their toggle
  // stays on and locked; the student's own Haiku preference is kept untouched.
  const thinkingFixed = id => !optionInfo(id).always;
  const optionName = id => { const info = optionInfo(id); return info.label + ' ' + info.effort[0].toUpperCase() + info.effort.slice(1); };
  let enabledModels = [];
  let effort = 'medium';
  let option = 'haiku-medium';
  let imageMode = false;
  let thinkingEnabled = false;
  try { thinkingEnabled = localStorage.getItem(THINKING_PREFERENCE) === 'true'; }
  catch { /* The toggle also works when browser storage is unavailable. */ }

  try {
    const saved = localStorage.getItem(EFFORT_PREFERENCE);
    if (EFFORTS.includes(saved)) effort = saved;
    else if (saved !== null) {
      if (saved === 'xhigh' || saved === 'max') {
        thinkingEnabled = false;
        localStorage.setItem(THINKING_PREFERENCE, 'false');
      }
      localStorage.setItem(EFFORT_PREFERENCE, effort);
    }
  } catch {}
  option = 'haiku-' + effort;
  let savedOption = null;
  try { savedOption = localStorage.getItem(OPTION_PREFERENCE); } catch {}
  if (optionInfo(savedOption).id === savedOption && optionInfo(savedOption).always) option = savedOption;
  const available = id => MODEL_OPTIONS.some(item => item.id === id) && (optionInfo(id).always || enabledModels.includes(id));
  function chooseOption(id) {
    option = available(id) ? id : 'haiku-' + optionInfo(id).effort;
    effort = optionInfo(option).effort;
    try { localStorage.setItem(OPTION_PREFERENCE, option); localStorage.setItem(EFFORT_PREFERENCE, effort); } catch {}
  }
  function renderOptions() {
    const ids = MODEL_OPTIONS.filter(item => available(item.id)).map(item => item.id);
    const current = [...ui.effortSelect.options].map(item => item.value);
    if (ids.join() !== current.join()) {
      ui.effortSelect.replaceChildren(...ids.map(id => {
        const item = document.createElement('option'); item.value = id; item.textContent = optionName(id); return item;
      }));
    }
    ui.effortSelect.value = option;
  }
  function updateThinking() {
    renderOptions();
    $('modelDisplay').textContent = optionInfo(option).label;
    $('effortDisplay').textContent = effort[0].toUpperCase() + effort.slice(1);
    ui.imageModeToggle.setAttribute('aria-checked', String(imageMode));
    ui.imageModeLabel.textContent = imageMode ? '이미지 켜짐' : '이미지 꺼짐';
    ui.imageModeToggle.title = imageMode ? '이미지 생성 끄기 · 하이쿠와 대화해요' : '이미지 생성 켜기 · 입력한 문장과 첨부한 그림으로 이미지를 만들어요';
    ui.prompt.placeholder = imageMode ? IMAGE_PLACEHOLDER : CHAT_PLACEHOLDER;
    const fixed = thinkingFixed(option), shown = fixed || thinkingEnabled;
    ui.thinkingToggle.setAttribute('aria-checked', String(shown));
    ui.thinkingLabel.textContent = shown ? '추론 켜짐' : '추론 꺼짐';
    ui.thinkingToggle.classList.toggle('thinking-fixed', fixed);
    ui.thinkingToggle.setAttribute('aria-disabled', String(fixed));
    $('thinkingHint').textContent = fixed
      ? optionInfo(option).label + '는 추론을 끌 수 없어서 항상 켜져 있어요.'
      : '켜면 복잡한 문제를 더 검토하며, 응답 시작까지 시간이 더 걸릴 수 있어요. 선택한 에포트로 답변해요.';
    ui.thinkingToggle.title = fixed
      ? optionInfo(option).label + '는 추론을 끌 수 없어요. 항상 추론한 뒤 답해요.'
      : thinkingEnabled
        ? '추론 끄기 · 추가 추론 없이 답변을 시작해요.'
        : '추론 켜기 · 복잡한 문제를 더 검토하며, 응답 시작까지 시간이 더 걸릴 수 있어요.';
  }

  // While a reply is generating, show the 3D dino game; it closes itself when the reply ends.
  let waitGame = null, waitGameTimer = null, waitGameClosedAt = 0, waitGameEnabled = true;
  // Open after a short delay so very quick replies do not flash the popup.
  function scheduleWaitGame() {
    closeWaitGame();
    ui.prompt.blur();
    waitGameTimer = setTimeout(() => { waitGameTimer = null; if (controller) openWaitGame(); }, 1000);
  }
  // Keys still being pressed for the game must not land in the prompt right after it closes.
  ui.prompt.addEventListener('keydown', event => {
    if (performance.now() - waitGameClosedAt < 800 && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  }, true);
  function openWaitGame() {
    if (waitGame || !waitGameEnabled) return;
    const overlay = document.createElement('div');
    overlay.className = 'wait-game';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', '답변을 기다리는 동안 공룡 게임');
    const box = document.createElement('div'); box.className = 'wait-game-box';
    const bar = document.createElement('div'); bar.className = 'wait-game-bar';
    const label = document.createElement('span'); label.textContent = '답변을 만드는 동안 공룡 게임! 답변이 나오면 자동으로 닫혀요.';
    const close = document.createElement('button'); close.type = 'button'; close.className = 'wait-game-close'; close.textContent = '닫기'; close.setAttribute('aria-label', '공룡 게임 닫기');
    close.addEventListener('click', () => { closeWaitGame(); });
    const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'wait-game-close wait-game-stop'; stop.textContent = '응답 중지';
    stop.addEventListener('click', () => { if (controller) controller.abort(); });
    const buttons = document.createElement('div'); buttons.className = 'wait-game-buttons'; buttons.append(stop, close);
    const frame = document.createElement('iframe'); frame.src = '/dino/'; frame.title = '3D 공룡 달리기'; frame.allow = 'autoplay';
    frame.addEventListener('load', () => { try { frame.contentWindow.focus(); } catch {} });
    bar.append(label, buttons); box.append(bar, frame); overlay.append(box);
    document.body.append(overlay);
    waitGame = overlay;
  }
  function closeWaitGame() {
    if (waitGameTimer) { clearTimeout(waitGameTimer); waitGameTimer = null; }
    if (!waitGame) return;
    waitGame.remove();
    waitGame = null;
    waitGameClosedAt = performance.now();
  }

  function updateSend() {
    ui.send.disabled = !controller && (restoring || addingImages || (!ui.prompt.value.trim() && !attached.length));
    $('newChat').disabled = Boolean(controller) || restoring;
    ui.attach.disabled = Boolean(controller) || addingImages;
    ui.thinkingToggle.disabled = Boolean(controller) || imageMode;
    ui.effortSelect.disabled = Boolean(controller) || imageMode;
    ui.imageModeToggle.disabled = Boolean(controller);
    ui.send.setAttribute('aria-label', controller ? '응답 중지' : '보내기');
    ui.send.title = controller ? '응답 중지' : '보내기';
    $('sendIcon').toggleAttribute('hidden', Boolean(controller));
    $('stopIcon').toggleAttribute('hidden', !controller);
    recoveryButtons.forEach(button => { button.disabled = Boolean(controller); });
  }

  function resizePrompt() {
    ui.prompt.style.height = 'auto';
    ui.prompt.style.height = Math.min(180, Math.max(48, ui.prompt.scrollHeight)) + 'px';
  }

  function nearBottom() {
    return document.documentElement.scrollHeight - (scrollY + innerHeight) < 230;
  }

  function scrollBottom() {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  }

  function status(text) { ui.status.textContent = text; }

  function renderAttachments() {
    ui.attachments.replaceChildren();
    ui.attachments.hidden = !attached.length;
    attached.forEach((item, index) => {
      const box = document.createElement('div');
      box.className = 'attachment';
      let preview;
      if (item.kind === 'html') {
        box.classList.add('html-attachment');
        preview = document.createElement('span');
        preview.className = 'file-name';
        preview.textContent = item.name;
        const icon = document.createElement('span');
        icon.className = 'file-icon'; icon.textContent = '</>';
        box.append(icon);
      } else {
        preview = document.createElement('img');
        preview.src = item.data; preview.alt = item.name;
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-image';
      remove.textContent = '×';
      remove.setAttribute('aria-label', item.name + ' 첨부 취소');
      remove.addEventListener('click', () => {
        attached.splice(index, 1);
        renderAttachments();
        status('');
      });
      box.append(preview, remove);
      ui.attachments.append(box);
    });
    updateSend();
  }

  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('이미지를 읽지 못했습니다. 다시 첨부해 주세요.'));
      reader.readAsDataURL(file);
    });
  }

  function conversationImageBytes() {
    let total = 0;
    for (const message of conversation) {
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        const data = part.type === 'image_url' ? part.image_url?.url || '' : '';
        if (!data.startsWith('data:image/')) continue;
        const base64 = data.slice(data.indexOf(',') + 1);
        total += base64.length * 3 / 4 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
      }
    }
    return total;
  }

  // Redraw a picture within the size limits. This also drops photo metadata.
  async function referenceImage(item) {
    if (!/^data:image\/(png|jpeg|webp);/.test(item.data)) throw new Error('이미지 모드에는 PNG, JPG, WebP 그림만 첨부할 수 있어요.');
    const source = new Image();
    source.src = item.data;
    try { await source.decode(); } catch { throw new Error(item.name + ' 그림을 읽지 못했어요. 다른 파일로 첨부해 주세요.'); }
    const scale = Math.min(1, REFERENCE_MAX_EDGE / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const pen = canvas.getContext('2d');
    const encode = async (type, quality) => {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
      return blob && blob.type === type && blob.size <= REFERENCE_MAX_BYTES ? { name: item.name, size: blob.size, data: await readImage(blob) } : null;
    };
    const draw = () => pen.drawImage(source, 0, 0, canvas.width, canvas.height);
    let result = null;
    if (!item.data.startsWith('data:image/jpeg')) { draw(); result = await encode('image/png'); }
    if (!result) {
      pen.fillStyle = '#fff'; pen.fillRect(0, 0, canvas.width, canvas.height); draw();
      for (const quality of [0.9, 0.75, 0.6]) { result = await encode('image/jpeg', quality); if (result) break; }
    }
    if (!result) throw new Error(item.name + ' 그림의 크기를 줄이지 못했어요. 더 작은 그림을 첨부해 주세요.');
    return result;
  }

  async function addImages(files) {
    if (controller || addingImages) return;
    addingImages = true;
    updateSend();
    const issues = [];
    try {
      for (const file of files) {
        const isHtml = /\.html?$/i.test(file.name || '');
        if (isHtml) {
          if (imageMode) { issues.push('이미지 모드에는 HTML 파일을 첨부할 수 없어요. 이미지 스위치를 끄고 첨부해 주세요.'); continue; }
          if (attached.filter(item => item.kind === 'html').length >= 4) { issues.push('HTML 파일은 한 번에 4개까지 첨부할 수 있습니다.'); continue; }
          if (!file.size || file.size > MAX_HTML_BYTES) { issues.push('HTML 파일은 비어 있지 않은 2MB 이하 파일을 선택해 주세요.'); continue; }
          const text = await file.text();
          if (text.length > MAX_HTML_CHARS || attached.filter(item => item.kind === 'html').reduce((sum, item) => sum + item.text.length, 0) + text.length > MAX_HTML_CHARS) { issues.push('첨부 HTML 코드는 합계 300,000자까지 가능합니다.'); continue; }
          attached.push({ kind: 'html', name: file.name, size: file.size, text });
          continue;
        }
        if (!imageTypes.has(file.type)) { issues.push('PNG, JPG, WebP, GIF 이미지 또는 HTML 파일을 첨부해 주세요.'); continue; }
        if (attached.filter(item => item.kind !== 'html').length >= 4) { issues.push('이미지는 한 번에 4장까지 첨부할 수 있습니다.'); break; }
        if (!file.size || file.size > MAX_IMAGE_BYTES) { issues.push('이미지 한 장은 10MB 이하여야 합니다.'); continue; }
        if (conversationImageBytes() + attached.filter(item => item.kind !== 'html').reduce((sum, item) => sum + item.size, 0) + file.size > MAX_TOTAL_BYTES) {
          issues.push('이 대화에 첨부할 수 있는 이미지의 합계는 20MB입니다.'); continue;
        }
        attached.push({ name: file.name || '붙여넣은 이미지', size: file.size, data: await readImage(file) });
      }
    } catch (error) { issues.push(error.message); }
    finally {
      addingImages = false;
      renderAttachments();
      status([...new Set(issues)].join(' '));
      ui.imageInput.value = '';
    }
  }

  function appendUser(text, images, files) {
    const article = document.createElement('article');
    article.className = 'message user';
    article.setAttribute('aria-label', '내 메시지');
    if (images.length) {
      const list = document.createElement('div');
      list.className = 'user-images';
      for (const image of images) {
        const img = document.createElement('img');
        img.src = image.data;
        img.alt = image.name;
        list.append(img);
      }
      article.append(list);
    }
    if (files.length) {
      const list = document.createElement('div'); list.className = 'user-files';
      for (const file of files) {
        const chip = document.createElement('span'); chip.className = 'user-file';
        chip.textContent = 'HTML · ' + file.name; list.append(chip);
      }
      article.append(list);
    }
    if (text) {
      const bubble = document.createElement('div');
      bubble.className = 'user-bubble';
      bubble.textContent = text;
      article.append(bubble);
    }
    ui.messages.append(article);
  }

  function appendAssistant() {
    const article = document.createElement('article');
    article.className = 'message assistant';
    article.setAttribute('aria-label', '하이쿠 응답');
    const content = document.createElement('div');
    content.className = 'assistant-content';
    const thinking = document.createElement('div');
    thinking.className = 'thinking';
    for (let i = 0; i < 3; i++) thinking.append(document.createElement('span'));
    const label = document.createElement('b');
    label.className = 'thinking-label';
    label.textContent = '응답을 준비하고 있어요';
    thinking.append(label);
    content.append(thinking);
    article.append(content);
    ui.messages.append(article);
    return { article, content };
  }

  function addReasoningPanel(article) {
    const panel = document.createElement('details'); panel.className = 'reasoning-panel'; panel.open = true;
    const summary = document.createElement('summary'); summary.textContent = '추론 중 · 0초';
    const hint = document.createElement('p'); hint.className = 'reasoning-hint'; hint.textContent = '모델이 제공하는 공개 추론 요약입니다.';
    const text = document.createElement('div'); text.className = 'reasoning-text'; text.textContent = '공개 추론 요약을 기다리고 있어요.';
    panel.append(summary, hint, text); article.prepend(panel);
    return {panel, summary, text};
  }

  function visibleReasoning(delta) {
    const details = Array.isArray(delta?.reasoning_details) ? delta.reasoning_details : [];
    const summaries = details.filter(part => part?.type === 'reasoning.summary' && typeof part.summary === 'string').map(part => part.summary).join('');
    if (summaries) return summaries;
    const text = details.filter(part => part?.type === 'reasoning.text' && typeof part.text === 'string').map(part => part.text).join('');
    if (text) return text;
    return typeof delta?.reasoning === 'string' ? delta.reasoning : typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : '';
  }

  function parseParts(text) {
    const parts = [];
    const fences = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
    let match, offset = 0;
    while ((match = fences.exec(text))) {
      if (match.index > offset) parts.push({ type: 'text', text: text.slice(offset, match.index) });
      parts.push({ type: 'code', language: match[1].trim(), text: match[2], complete: match[0].endsWith('```') });
      offset = fences.lastIndex;
    }
    if (offset < text.length) parts.push({ type: 'text', text: text.slice(offset) });
    return parts;
  }

  function gameHtml(text) {
    const parts = parseParts(text);
    const candidates = parts.filter(part => part.type === 'code' && part.complete && /^(?:html|htm)?$/i.test(part.language));
    for (let i = candidates.length - 1; i >= 0; i--) {
      const code = candidates[i].text.trim();
      if (/<html(?:\s|>)/i.test(code) && /<\/html\s*>/i.test(code)) return code;
    }
    const plain = text.trim();
    if (/^(?:<!doctype\s+html\s*>\s*)?<html(?:\s|>)/i.test(plain) && /<\/html\s*>\s*$/i.test(plain)) return plain;
    return null;
  }

  // The chat is hidden while a game plays, which collapses the page height and
  // resets the scroll. Remember where the reader was so closing returns there.
  let previewScrollY = null;
  let previewErrorMessage = '';

  function openPreview(html) {
    activePreviewHtml = html;
    if (!document.body.classList.contains("playing-game")) previewScrollY = window.scrollY;
    document.body.classList.add("playing-game");
    if (!ui.previewDialog.open) ui.previewDialog.showModal();
    previewToken = crypto.randomUUID();
    $('previewError').hidden = true;
    $('previewErrorText').textContent = '';
    previewErrorMessage = '';
    // Each run gets a fresh frame so old game timers and navigation cannot affect it.
    const frame = ui.previewFrame.cloneNode(false);
    frame.removeAttribute('srcdoc');
    ui.previewFrame.replaceWith(frame);
    ui.previewFrame = frame;
    const token = previewToken;
    frame.addEventListener('load', () => {
      if (!frame.hasAttribute('srcdoc') || !ui.previewDialog.open ||
          previewToken !== token || ui.previewFrame !== frame) return;
      // Games often prevent pointer defaults; focus must not remain on Close,
      // where Space would close the preview instead of making the player jump.
      frame.focus({ preventScroll: true });
    });
    // Let the dialog and fresh browsing context acquire their real viewport first.
    // Canvas games often size themselves once from innerWidth during initial execution.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!ui.previewDialog.open || previewToken !== token || ui.previewFrame !== frame) return;
      frame.srcdoc = window.HaikuGamePreview.document(html, token);
    }));
    $('previewClose').focus();
  }

  window.addEventListener('message', event => {
    if (!ui.previewDialog.open || event.source !== ui.previewFrame.contentWindow ||
        event.data?.token !== previewToken) return;
    if (event.data?.type === 'haiku-preview-close') {
      ui.previewDialog.close();
      return;
    }
    if (event.data?.type !== 'haiku-preview-error') return;
    previewErrorMessage = String(event.data.message).slice(0, 500);
    $('previewErrorText').textContent = '게임 코드 오류: ' + previewErrorMessage +
      '\n오른쪽 「고치기」를 누르면 하이쿠가 자동으로 고쳐요.';
    $('previewError').hidden = false;
  });

  // One tap sends the preview error to the chat as a fix request.
  $('previewFix').addEventListener('click', () => {
    if (!previewErrorMessage || controller || restoring || addingImages) return;
    const message = previewErrorMessage;
    ui.previewDialog.close();
    if (imageMode) { imageMode = false; updateThinking(); }
    ui.prompt.value = '게임을 실행했더니 이런 오류가 났어요.\n오류: ' + message +
      '\n오류 원인을 찾아 고친 게임의 전체 HTML 코드를 생략 없이 html 코드 블록으로 다시 보내 주세요. 다른 기능은 그대로 유지해 주세요.';
    resizePrompt();
    updateSend();
    ui.composer.requestSubmit();
  });

  function downloadHtml(html) {
    // The BOM preserves Korean text even if the game omitted a charset declaration.
    const url = URL.createObjectURL(new Blob(['\ufeff', html], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'game.html';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyCode(button, text) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      try { await navigator.clipboard.writeText(text); }
      catch {
        const focused = document.activeElement;
        const input = document.createElement('textarea');
        input.value = text;
        input.readOnly = true;
        input.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
        document.body.append(input);
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
        } finally {
          input.remove();
          focused?.focus({ preventScroll: true });
        }
      }
      button.textContent = '복사됨 ✓';
    } catch {
      button.textContent = '복사 실패';
      status('복사 권한을 확인하거나 코드를 펼쳐 직접 선택해 복사해 주세요.');
    } finally {
      setTimeout(() => {
        button.textContent = '코드 복사';
        button.disabled = false;
      }, 1800);
    }
  }

  function renderAnswer(target, text, complete) {
    const keepBottom = nearBottom();
    let view = answerViews.get(target);
    if (!view) {
      target.replaceChildren();
      view = { parts: [] };
      answerViews.set(target, view);
    }
    const parts = parseParts(text).filter(part => part.type === 'code' || part.text.trim());
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      let entry = view.parts[i];
      if (!entry || entry.type !== part.type) {
        const node = document.createElement(part.type === 'code' ? 'details' : 'div');
        node.className = part.type === 'code' ? 'code-block' : 'prose';
        const content = document.createTextNode('');
        let summary, labelNode, pre;
        if (part.type === 'code') {
          summary = document.createElement('summary');
          labelNode = document.createElement('span');
          labelNode.className = 'code-label';
          const copy = document.createElement('button');
          copy.type = 'button';
          copy.className = 'copy-code-button';
          copy.textContent = '코드 복사';
          copy.setAttribute('aria-live', 'polite');
          copy.title = '설명 없이 이 코드만 복사';
          copy.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            copyCode(copy, entry.text);
          });
          summary.append(labelNode, copy);
          pre = document.createElement('pre');
          const code = document.createElement('code');
          code.append(content);
          pre.append(code);
          node.append(summary, pre);
        } else node.append(content);
        if (entry) entry.node.replaceWith(node);
        else target.append(node);
        entry = { type: part.type, node, content, host: content.parentNode, summary, labelNode, pre, text: '', writing: false, follow: true, autoTop: 0 };
        view.parts[i] = entry;
        if (pre) {
          // While code is being written, keep the open code box at its newest line.
          // Scrolling up to read pauses this; scrolling back to the bottom resumes it.
          const current = entry;
          node.addEventListener('toggle', () => {
            if (node.open && current.writing) { current.follow = true; pre.scrollTop = pre.scrollHeight; current.autoTop = pre.scrollTop; }
          });
          // A finger resting on the code box means the student is reading: pause
          // following until they let go (slow touch drags move only a few pixels).
          pre.addEventListener('pointerdown', () => { current.touching = true; current.follow = false; }, { passive: true });
          const release = () => { current.touching = false; };
          pre.addEventListener('pointerup', release, { passive: true });
          pre.addEventListener('pointercancel', release, { passive: true });
          pre.addEventListener('touchend', release, { passive: true });
        }
      }
      // The render that finishes a block still scrolls its last lines into view.
      const wasWriting = Boolean(entry.writing);
      if (entry.pre) entry.writing = !complete && !part.complete;
      const following = entry.pre && (entry.writing || wasWriting) && entry.node.open;
      const value = part.type === 'code' ? part.text : part.text.trim();
      // Append streamed text without rebuilding large code blocks or losing scroll/focus.
      if (value !== entry.text) {
        // Decide before new text lands: at the bottom means follow (again);
        // above the spot we last scrolled to means the student is reading.
        if (following && !entry.touching) {
          const pre = entry.pre;
          if (pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 24) entry.follow = true;
          else if (pre.scrollTop < entry.autoTop - 4) entry.follow = false;
        }
        if (value.startsWith(entry.text)) {
          const suffix = value.slice(entry.text.length);
          // Bound individual text-node edits so long games don't reshape one huge node.
          if (entry.content.length + suffix.length <= 8192) entry.content.appendData(suffix);
          else {
            entry.content = document.createTextNode(suffix);
            entry.host.append(entry.content);
          }
        } else {
          entry.content = document.createTextNode(value);
          entry.host.replaceChildren(entry.content);
        }
        entry.text = value;
        if (following && entry.follow && !entry.touching) {
          entry.pre.scrollTop = entry.pre.scrollHeight;
          entry.autoTop = entry.pre.scrollTop;
        }
      }
      if (entry.summary) {
        const label = (part.language ? part.language.toUpperCase() + ' 코드' : '코드') + (!complete && !part.complete ? ' 작성 중…' : '');
        if (entry.labelNode.textContent !== label) entry.labelNode.textContent = label;
      }
    }
    while (view.parts.length > parts.length) view.parts.pop().node.remove();
    if (complete) {
      const html = gameHtml(text);
      if (html) {
        const actions = document.createElement('div');
        actions.className = 'game-actions';
        const preview = document.createElement('button');
        preview.className = 'preview-button';
        preview.type = 'button';
        preview.textContent = '▶ 만든 파일 보기';
        preview.addEventListener('click', () => openPreview(html));
        const download = document.createElement('button');
        download.className = 'download-button';
        download.type = 'button';
        download.textContent = '↓ HTML 다운로드';
        download.addEventListener('click', () => downloadHtml(html));
        const separate = document.createElement('button');
        separate.className = 'preview-button';
        separate.type = 'button';
        separate.textContent = '↗ 새 탭에서 실행';
        separate.addEventListener('click', () => openGameTab(html));
        actions.append(preview, separate, download);
        target.append(actions);
      }
    }
    if (keepBottom) scrollBottom();
  }

  function appendNote(article, message) {
    const note = document.createElement('p');
    note.className = 'answer-note';
    note.textContent = message;
    article.append(note);
  }

  function emptyReplyMessage(finishReason, nativeFinishReason, receivedEnd, hadReasoning) {
    if (finishReason === 'length' || nativeFinishReason === 'max_tokens') return '추론과 답변의 출력 한도에 도달해 최종 답변을 받지 못했습니다.';
    if (finishReason === 'content_filter' || nativeFinishReason === 'refusal') return '모델이 이 요청에 대한 답변을 제한했습니다. 요청 내용을 바꿔 주세요.';
    if (finishReason === 'error') return '모델이 답변 생성 중 오류로 종료됐습니다.';
    if (!receivedEnd && !finishReason) return '최종 답변을 받기 전에 연결이 끊겼습니다.';
    return hadReasoning ? '추론은 진행됐지만 모델이 최종 답변을 보내지 않았습니다.' : '모델이 최종 답변 없이 응답을 종료했습니다.';
  }

  function appendFailureDetails(article, details) {
    const lines = ['모델: ' + optionName(details.option), '에포트: ' + details.effort, '추론: ' + (details.thinkingEnabled ? '켜짐' : '꺼짐')];
    if (details.finishReason) lines.push('종료 사유: ' + details.finishReason);
    if (details.nativeFinishReason) lines.push('모델 종료 사유: ' + details.nativeFinishReason);
    const completion = details.usage?.completion_tokens;
    const reasoning = details.usage?.completion_tokens_details?.reasoning_tokens;
    if (Number.isSafeInteger(completion) && completion >= 0) lines.push('출력 토큰(추론 포함): ' + completion.toLocaleString('ko-KR'));
    if (Number.isSafeInteger(reasoning) && reasoning >= 0) lines.push('추론 토큰: ' + reasoning.toLocaleString('ko-KR'));
    if (details.generationId) lines.push('요청 ID: ' + String(details.generationId).slice(0, 160));
    if (details.messageId) lines.push('모델 메시지 ID: ' + String(details.messageId).slice(0, 160));
    const panel = document.createElement('details'); panel.className = 'response-details';
    const summary = document.createElement('summary'); summary.textContent = '오류 확인 정보';
    const text = document.createElement('p'); text.textContent = lines.join('\n');
    panel.append(summary, text); article.append(panel);
  }

  function offerRetry(article, request) {
    const actions = document.createElement('div'); actions.className = 'game-actions recovery-actions';
    const button = document.createElement('button'); button.type = 'button'; button.className = 'preview-button';
    button.textContent = 'Haiku Medium · 추론 끄기로 다시 시도';
    button.addEventListener('click', event => { if (!controller) void send(event, request); });
    recoveryButtons.add(button); actions.append(button); article.append(actions);
  }

  async function responseError(response) {
    let message = '';
    try {
      const body = await response.json();
      message = typeof body.error === 'string' ? body.error : body.error?.message || body.message || '';
    } catch { /* The fallback remains safe if a proxy returns a non-JSON error. */ }
    return message || (response.status === 429 ? '요청이 많습니다. 잠시 후 다시 보내 주세요.' : '응답을 받지 못했습니다. 잠시 후 다시 보내 주세요.');
  }

  function renderGeneratedImage(target, result) {
    target.replaceChildren();
    const followResult = nearBottom();
    const figure = document.createElement('figure'); figure.className = 'generated-image';
    const image = document.createElement('img');
    image.addEventListener('load', () => { if (followResult) scrollBottom(); }, {once:true});
    image.src = result.image;
    image.alt = '요청한 설명으로 생성한 이미지'; image.decoding = 'async';
    const caption = document.createElement('figcaption'); caption.textContent = 'AI로 만든 이미지';
    const actions = document.createElement('div'); actions.className = 'game-actions';
    const filename = 'generated-image.' + ({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[result.mediaType] || 'png');
    const imageFile = () => {
      const binary = atob(result.image.split(',')[1]);
      return new File([Uint8Array.from(binary, ch => ch.charCodeAt(0))], filename, {type: result.mediaType});
    };
    const download = document.createElement('button'); download.type = 'button'; download.className = 'download-button';
    download.addEventListener('click', () => {
      const url = URL.createObjectURL(imageFile());
      const link = document.createElement('a'); link.href = url; link.download = filename;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    download.textContent = '↓ 이미지 다운로드';
    const enlarge = document.createElement('button'); enlarge.type = 'button'; enlarge.className = 'preview-button';
    enlarge.textContent = '↗ 크게 보기';
    let enlargedUrl = null;
    enlarge.addEventListener('click', () => {
      // Kept while this page is open so the new tab can be reloaded.
      enlargedUrl ||= URL.createObjectURL(imageFile());
      const link = document.createElement('a'); link.href = enlargedUrl; link.target = '_blank'; link.rel = 'noopener';
      document.body.append(link); link.click(); link.remove();
    });
    const attach = document.createElement('button'); attach.type = 'button'; attach.className = 'preview-button';
    attach.textContent = '다음 대화에 첨부';
    attach.addEventListener('click', async () => {
      if (controller || addingImages) return;
      imageMode = false; updateThinking(); updateSend();
      await addImages([imageFile()]);
      if (!ui.status.textContent) status('이미지를 첨부했습니다. 이 이미지로 만들 게임이나 수정할 내용을 입력해 주세요.');
      ui.prompt.focus();
    });
    actions.append(download, enlarge, attach); figure.append(image, caption); target.append(figure, actions);
  }

  async function send(event, retry = null) {
    event.preventDefault();
    if (controller) { controller.abort(); return; }
    const prompt = retry ? retry.prompt : ui.prompt.value.trim();
    const sourceAttachments = retry ? retry.pending : [...attached];
    const requestImageMode = retry ? false : imageMode;
    const requestOption = retry ? 'haiku-medium' : option;
    const requestEffort = optionInfo(requestOption).effort;
    const requestThinkingEnabled = thinkingFixed(requestOption) || (!retry && thinkingEnabled);
    if ((!prompt && !sourceAttachments.length) || addingImages || restoring) return;
    if (requestImageMode && sourceAttachments.some(item => item.kind === 'html')) { status('이미지 모드에는 HTML 파일을 첨부할 수 없어요. HTML 첨부를 지우거나 이미지 스위치를 꺼 주세요.'); return; }
    if (requestImageMode && !prompt) { status('만들 이미지의 설명을 글로 적어 주세요.'); return; }
    if (requestImageMode && (/https?:\/\//i.test(prompt) || /(?:^|[^a-z])html(?![a-z])/i.test(prompt))) { status('홈페이지는 이미지 스위치를 끄고 요청해 주세요.'); return; }
    if (requestImageMode && prompt.length > 12000) { status('이미지 설명은 12,000자 이내로 입력해 주세요.'); return; }
    const files = sourceAttachments.filter(item => item.kind === 'html');
    let images = sourceAttachments.filter(item => item.kind !== 'html');
    const text = [prompt || (files.length ? '첨부한 HTML 파일의 코드를 살펴보고 설명해 주세요.' : '첨부한 이미지를 살펴보고 설명해 주세요.'),
      ...files.map(file => '\n[첨부 HTML 파일: ' + file.name + ']\n' + file.text + '\n[첨부 HTML 파일 끝]'),
      ...(files.length ? ['HTML 파일 수정 요청이라면 수정한 파일의 전체 내용을 생략 없이 html 코드 블록으로 반환해 주세요. 다운로드하고 바로 실행할 수 있도록 <!doctype html>, <html>, </html>을 포함한 완전한 문서로 작성하고, 변경하지 않은 코드도 유지해 주세요. 설명만 요청했다면 설명에 답해 주세요.'] : [])].join('\n');
    // Prepare a replacement history atomically; leave the draft, visible chat and
    // canonical game intact on cancellation, network failure or invalid summary.
    controller = new AbortController();
    updateSend();
    if (requestImageMode) {
      // An image request stands alone, so the earlier chat is neither sent nor summarized.
      try {
        if (images.length) status('첨부한 그림을 준비하고 있어요…');
        const prepared = [];
        for (const image of images) {
          prepared.push(await referenceImage(image));
          controller.signal.throwIfAborted();
        }
        images = prepared;
      } catch (error) {
        controller = null; updateSend();
        status(error.name === 'AbortError' ? '이미지 생성을 중지했습니다.' : error.message);
        return;
      }
      controller = null;
    } else try {
      const prepared = await conversationMemory.prepare(conversation, {role: 'user', content: text}, async (previous, transcript, signal) => {
        status('이전 대화를 정리하고 있어요. 최신 게임 코드는 그대로 유지합니다…');
        const response = await fetch('/api/chat', {
          method: 'POST', headers: {'Content-Type': 'application/json'}, signal,
          body: JSON.stringify({operation: 'summarize', messages: [{role: 'user', content: (previous ? '[이전까지의 요약]\n' + previous + '\n\n' : '') + '[이어지는 대화]\n' + transcript}]})
        });
        if (!response.ok) throw new Error(await responseError(response));
        const result = await response.json();
        return result.summary;
      }, controller.signal);
      if (prepared.compacted) {
        conversation.splice(0, conversation.length, ...prepared.messages);
        const note = document.createElement('p'); note.className = 'continuity-note'; note.setAttribute('role', 'status');
        note.textContent = '이전 대화를 정리했어요. 최신 게임 코드와 작업 내용을 이어서 사용합니다.';
        ui.messages.append(note);
        chatLog.push({ role: 'note', text: note.textContent });
      }
    } catch (error) {
      status(error.name === 'AbortError' ? '대화 정리를 중지했습니다. 기존 대화와 코드는 그대로입니다.' : (error.message || '대화 정리에 실패했습니다.') + ' 작성한 요청은 그대로 남아 있습니다.');
      return;
    } finally { controller = null; updateSend(); }
    // Recovery uses the failed request, without overwriting a newly edited draft.
    const clearDraft = ui.prompt.value.trim() === prompt && attached.length === sourceAttachments.length && attached.every((item, index) => item === sourceAttachments[index]);
    const pending = [...sourceAttachments];
    if (retry) {
      chooseOption('haiku-medium'); thinkingEnabled = false; imageMode = false;
      try { localStorage.setItem(THINKING_PREFERENCE, 'false'); } catch {}
      updateThinking();
    }
    recoveryButtons.forEach(button => button.closest('.recovery-actions').remove());
    recoveryButtons.clear();
    const userContent = images.length ? [
      { type: 'text', text },
      ...images.map(image => ({ type: 'image_url', image_url: { url: image.data } }))
    ] : text;
    const userMessage = { role: 'user', content: userContent };
    // Pictures for an image request stay out of the history sent with later chats.
    conversation.push(requestImageMode ? { role: 'user', content: text } : userMessage);
    if (files.length) conversationMemory.record(files.map(file => '<!-- 첨부 파일: ' + file.name.replace(/-->/g, '') + ' -->\n' + file.text).join('\n\n'));
    if (!retry) appendUser(prompt, images, files);
    const target = appendAssistant();
    document.body.classList.add('has-messages');
    if (clearDraft) { ui.prompt.value = ''; attached.splice(0); }
    resizePrompt();
    renderAttachments();
    status('');
    controller = new AbortController();
    updateSend();
    scrollBottom();
    scheduleWaitGame();
    let answer = '', finishReason = '', nativeFinishReason = '', generationId = '', messageId = '', usage = null, renderTimer = null, generatedImage = null, responseReader = null;
    let receivedEnd = false, responseStarted = false, reasoningText = '', reasoningEndedAt = null, reasoningStopped = false, nativeStream = null, responseComplete = false, webFetchView = null, webFetchRequests = null;
    const reasoningStartedAt = performance.now();
    const reasoningView = requestThinkingEnabled && !requestImageMode ? addReasoningPanel(target.article) : null;
    const updateReasoning = (finished = false) => {
      if (!reasoningView) return;
      const seconds = Math.floor(((reasoningEndedAt ?? performance.now()) - reasoningStartedAt) / 1000);
      const label = reasoningStopped ? '추론 중지' : finished || reasoningEndedAt ? '추론 요약' : '추론 중';
      reasoningView.summary.textContent = label + ' · ' + seconds + '초';
      if (reasoningText) {
        const area = reasoningView.text;
        const following = area.scrollTop + area.clientHeight >= area.scrollHeight - 24;
        area.textContent = reasoningText;
        if (following) area.scrollTop = area.scrollHeight;
      } else if (finished || reasoningEndedAt) reasoningView.text.textContent = '이 응답에서는 모델이 공개 추론 요약을 제공하지 않았습니다.';
    };
    const reasoningTimer = reasoningView ? setInterval(() => updateReasoning(), 1000) : null;
    const scheduleRender = () => {
      if (renderTimer) return;
      renderTimer = setTimeout(() => {
        renderTimer = null;
        updateReasoning();
        if (answer) renderAnswer(target.content, answer, false);
      }, 80);
    };
    const processEvent = raw => {
      let chunk;
      if (nativeStream) {
        const parsed = nativeStream.parse(raw);
        if (!parsed) return;
        if (parsed.ended) receivedEnd = true;
        chunk = parsed.chunk;
      } else {
        const data = raw.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n').trim();
        if (!data) return;
        if (data === '[DONE]') { receivedEnd = true; return; }
        try { chunk = JSON.parse(data); } catch { return; }
      }
      if (typeof chunk.id === 'string' && chunk.id) {
        if (nativeStream) messageId = chunk.id;
        else generationId = chunk.id;
      }
      if (chunk.usage) usage = chunk.usage;
      const fetches = chunk.usage?.server_tool_use_details?.tool_calls_executed ?? chunk.usage?.server_tool_use?.tool_calls_executed ?? chunk.usage?.server_tool_use?.web_fetch_requests;
      if (Number.isSafeInteger(fetches) && fetches >= 0) webFetchRequests = fetches;
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (choice?.native_finish_reason) nativeFinishReason = choice.native_finish_reason;
      if (chunk.error) throw new Error(typeof chunk.error === 'string' ? chunk.error : chunk.error.message || '응답 생성 중 오류가 발생했습니다.');
      if (reasoningView) {
        const fragment = visibleReasoning(choice?.delta);
        if (fragment) { reasoningText += fragment; scheduleRender(); }
      }
      if (choice?.delta?.content) {
        if (reasoningEndedAt === null) reasoningEndedAt = performance.now();
        answer += typeof choice.delta.content === 'string' ? choice.delta.content : '';
        scheduleRender();
      }
    };
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: requestImageMode ? [userMessage] : conversation, thinkingEnabled: requestThinkingEnabled, effort: requestEffort, option: requestOption, imageMode: requestImageMode, ...(window.HaikuNativeStream ? {streamProtocol: window.HaikuNativeStream.protocol} : {}) }), signal: controller.signal
      });
      generationId = response.headers.get('X-Generation-Id') || '';
      if (response.status === 403) void refreshModels();
      if (!response.ok) throw new Error(await responseError(response));
      if (response.headers.get('X-Haiku-Web-Fetch') === 'exa') {
        const panel = document.createElement('details'); panel.className = 'response-details';
        const summary = document.createElement('summary'); summary.textContent = 'GitHub 자료 읽기 · Exa';
        webFetchView = document.createElement('p'); webFetchView.textContent = '공개 저장소의 자료를 확인하고 있습니다. 확인한 파일과 읽기 실패 여부는 답변에 표시됩니다.';
        panel.append(summary, webFetchView); target.article.insertBefore(panel, target.content);
      }
      if (response.headers.get('content-type')?.includes('application/json')) {
        const result = await response.json();
        if (result.type !== 'image' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.image || '')) throw new Error('이미지 생성 결과를 확인하지 못했습니다.');
        generatedImage = result;
        answer = '요청한 이미지를 생성했습니다.';
        return;
      }
      if (!response.body) throw new Error('브라우저에서 응답을 읽지 못했습니다. 다시 시도해 주세요.');
      if (response.headers.get('X-Haiku-Transport') === 'messages') {
        if (!window.HaikuNativeStream) throw new Error('페이지를 새로고침한 뒤 다시 보내 주세요.');
        nativeStream = window.HaikuNativeStream.create();
      }
      responseStarted = true;
      const reader = responseReader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        if (buffer.length > 2 * 1024 * 1024) throw new Error('모델 응답 형식을 확인하지 못했습니다. 다시 보내 주세요.');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const eventText = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          processEvent(eventText);
        }
        if (done) { if (buffer.trim()) processEvent(buffer); break; }
      }
      if (nativeStream) nativeStream.finish();
      if (!answer.trim()) throw new Error(emptyReplyMessage(finishReason, nativeFinishReason, receivedEnd, Boolean(reasoningText)));
      responseComplete = nativeStream ? nativeStream.complete : receivedEnd && finishReason === 'stop';
      if (finishReason === 'length' || finishReason === 'content_filter') responseComplete = false;
      if (!receivedEnd && !finishReason) appendNote(target.article, '연결이 끊어져 응답이 일부만 표시되었을 수 있습니다.');
      if (finishReason === 'length') appendNote(target.article, '응답 길이 한도에 도달했습니다. 이어서 작성해 달라고 요청해 주세요.');
      else if (nativeStream && !responseComplete) appendNote(target.article, '모델이 답변 작성을 완료하지 못했습니다.');
    } catch (error) {
      if (error.name === 'AbortError') { reasoningStopped = true; appendNote(target.article, '응답을 중지했습니다.'); }
      else appendNote(target.article, error.message || '연결에 문제가 생겼습니다. 다시 시도해 주세요.');
      if (!answer.trim()) {
        answer = '';
        conversation.pop();
        if (!ui.prompt.value && !attached.length) {
          ui.prompt.value = prompt;
          attached.push(...pending);
          resizePrompt();
          renderAttachments();
        }
        if (responseStarted && !requestImageMode && error.name !== 'AbortError') {
          appendFailureDetails(target.article, {option: requestOption, effort: requestEffort, thinkingEnabled: requestThinkingEnabled, finishReason, nativeFinishReason, generationId, messageId, usage});
          if (finishReason !== 'content_filter' && nativeFinishReason !== 'refusal') offerRetry(target.article, {prompt, pending});
        }
      }
    } finally {
      closeWaitGame();
      if (renderTimer) clearTimeout(renderTimer);
      if (reasoningTimer) clearInterval(reasoningTimer);
      updateReasoning(true);
      if (webFetchView) webFetchView.textContent = (webFetchRequests === null ? 'URL 읽기 횟수는 제공되지 않았습니다.' : 'URL 읽기 요청: ' + webFetchRequests + '회.') + ' 확인한 파일과 읽기 실패 여부는 답변을 확인해 주세요. 페이지를 읽은 것만으로 코드를 실행·검증한 것은 아닙니다.';
      if (answer) {
        conversation.push({ role: 'assistant', content: answer });
        if (responseComplete && !generatedImage) conversationMemory.record(gameHtml(answer));
        const answerComplete = nativeStream ? responseComplete : true;
        if (generatedImage) renderGeneratedImage(target.content, generatedImage);
        else renderAnswer(target.content, answer, answerComplete);
        chatLog.push(
          { role: 'user', prompt, images: images.map(image => ({ name: image.name, data: image.data })), files: files.map(file => ({ name: file.name })) },
          { role: 'assistant', answer, complete: answerComplete, ...(generatedImage ? { image: { image: generatedImage.image, mediaType: generatedImage.mediaType } } : {}) }
        );
        saveChat();
      } else target.content.replaceChildren();
      if (responseReader) await responseReader.cancel().catch(() => {});
      controller = null;
      updateSend();
      if (nearBottom()) scrollBottom();
      ui.prompt.focus({ preventScroll: true });
    }
  }

  ui.composer.addEventListener('submit', send);
  ui.thinkingToggle.addEventListener('click', () => {
    if (controller || imageMode) return;
    // Tablets show no tooltip, so explain the lock on tap instead.
    if (thinkingFixed(option)) { status(optionInfo(option).label + '는 추론을 끌 수 없어요. 추론을 끄려면 Haiku 5.5를 골라 주세요.'); return; }
    thinkingEnabled = !thinkingEnabled;
    try { localStorage.setItem(THINKING_PREFERENCE, String(thinkingEnabled)); }
    catch { /* Keep this page's preference even if it cannot be persisted. */ }
    updateThinking(); updateSend();
  });
  ui.effortSelect.addEventListener('change', () => {
    if (controller || imageMode) return;
    savedOption = null;
    if (ui.status.textContent.includes('추론을 끌 수 없어요')) status('');
    chooseOption(ui.effortSelect.value);
    try { localStorage.setItem(THINKING_PREFERENCE, String(thinkingEnabled)); } catch {}
    updateThinking(); updateSend();
  });
  ui.imageModeToggle.addEventListener('click', () => {
    if (controller) return;
    imageMode = !imageMode;
    updateThinking(); updateSend();
    status(imageMode ? '입력한 문장과 첨부한 그림으로 이미지를 만들어요.' : '');
  });
  // Teacher-controlled models: students see changes within seconds without a reload,
  // and the server refuses any model that is switched off.
  const modelDialog = $('modelDialog');
  let teacherAuthenticated = false, firstModels = true, modelBusy = false, modelsLoading = false;
  function renderModelDialog() {
    $('modelLoginForm').hidden = teacherAuthenticated;
    $('modelChoices').hidden = !teacherAuthenticated;
    $('modelLogout').hidden = !teacherAuthenticated;
    $('waitGameChoice').hidden = !teacherAuthenticated;
    $('waitGameToggle').checked = waitGameEnabled;
    $('waitGameToggle').disabled = modelBusy;
    $('modelPassword').disabled = $('modelLoginSubmit').disabled = $('modelLogout').disabled = modelBusy;
    const box = $('modelChoices');
    if (!box.querySelector('input')) {
      MODEL_OPTIONS.forEach(item => {
        const label = document.createElement('label'); label.className = 'model-choice';
        const input = document.createElement('input'); input.type = 'checkbox'; input.value = item.id;
        const name = document.createElement('span'); name.textContent = optionName(item.id);
        label.append(input, name);
        if (item.always) { const note = document.createElement('small'); note.textContent = '항상 사용'; label.append(note); }
        box.append(label);
      });
    }
    box.querySelectorAll('input').forEach(input => {
      const always = optionInfo(input.value).always;
      input.checked = always || enabledModels.includes(input.value);
      input.disabled = always || modelBusy;
    });
  }
  function applyModels(list, authenticated) {
    if (!Array.isArray(list)) return;
    enabledModels = list.filter(id => MODEL_OPTIONS.some(item => item.id === id && !item.always));
    if (typeof authenticated === 'boolean') teacherAuthenticated = authenticated;
    if (firstModels) {
      firstModels = false;
      if (savedOption && savedOption !== option && available(savedOption) && !controller) chooseOption(savedOption);
    }
    if (!available(option)) {
      const turnedOff = optionName(option);
      chooseOption('haiku-' + effort);
      status('선생님이 ' + turnedOff + ' 모델을 껐어요. ' + optionName(option) + ' 모델로 바꿨어요.');
    }
    updateThinking(); updateSend(); renderModelDialog();
  }
  // Switching the game off also closes a game that is already open.
  function applyWaitGame(value) {
    if (typeof value !== 'boolean') return;
    waitGameEnabled = value;
    if (!value && waitGame) closeWaitGame();
    renderModelDialog();
  }
  async function modelRequest(path = '', options = {}) {
    const response = await fetch('/api/models' + path, { cache: 'no-store', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(typeof data.error === 'string' ? data.error : '모델 설정에 연결하지 못했습니다. 다시 시도해 주세요.');
      error.status = response.status; throw error;
    }
    applyWaitGame(data.waitGame);
    return data;
  }
  async function refreshModels() {
    if (modelsLoading || modelBusy) return;
    modelsLoading = true;
    try { const data = await modelRequest(); applyModels(data.enabled, data.authenticated); }
    catch { /* Haiku keeps working; the next check retries. */ }
    finally { modelsLoading = false; }
  }
  function modelNote(text) { $('modelStatus').textContent = text; }
  $('modelOpen').addEventListener('click', () => {
    modelNote('');
    renderModelDialog();
    if (!modelDialog.open) modelDialog.showModal();
    if (!teacherAuthenticated) $('modelPassword').focus();
    void refreshModels();
  });
  $('modelClose').addEventListener('click', () => modelDialog.close());
  modelDialog.addEventListener('close', () => { $('modelPassword').value = ''; });
  $('modelLoginForm').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('modelPassword').value;
    if (!password || modelBusy) return;
    modelBusy = true; renderModelDialog(); modelNote('확인하고 있어요…');
    try {
      const data = await modelRequest('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
      $('modelPassword').value = '';
      modelBusy = false; applyModels(data.enabled, true);
      modelNote('체크한 모델만 학생 화면에 보여요. 바꾸면 바로 저장됩니다.');
    } catch (error) { modelNote(error.message); }
    finally { modelBusy = false; renderModelDialog(); }
  });
  $('modelChoices').addEventListener('change', async event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || modelBusy) return;
    const next = new Set(enabledModels);
    if (input.checked) next.add(input.value); else next.delete(input.value);
    modelBusy = true; renderModelDialog(); input.checked = next.has(input.value); modelNote('저장하고 있어요…');
    try {
      const data = await modelRequest('', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: [...next] }) });
      modelBusy = false; applyModels(data.enabled, true);
      modelNote(optionName(input.value) + (data.enabled.includes(input.value) ? ' 켜짐 · 학생 화면에 곧 나타나요.' : ' 꺼짐 · 학생은 더 이상 쓸 수 없어요.'));
    } catch (error) {
      if (error.status === 401) teacherAuthenticated = false;
      modelNote(error.message);
    } finally { modelBusy = false; renderModelDialog(); }
  });
  $('waitGameToggle').addEventListener('change', async event => {
    if (modelBusy) return;
    const wanted = event.target.checked;
    modelBusy = true; renderModelDialog(); event.target.checked = wanted; modelNote('저장하고 있어요…');
    try {
      const data = await modelRequest('', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ waitGame: wanted }) });
      modelBusy = false; applyModels(data.enabled, true);
      modelNote(data.waitGame ? '공룡 게임 켜짐 · 답을 기다리는 동안 게임이 나와요.' : '공룡 게임 꺼짐 · 답을 기다리는 동안 게임이 나오지 않아요.');
    } catch (error) {
      if (error.status === 401) teacherAuthenticated = false;
      modelNote(error.message);
    } finally { modelBusy = false; renderModelDialog(); }
  });
  $('modelLogout').addEventListener('click', async () => {
    if (modelBusy) return;
    modelBusy = true; renderModelDialog();
    try { const data = await modelRequest('/logout', { method: 'POST' }); modelBusy = false; applyModels(data.enabled, false); modelNote('로그아웃했어요.'); }
    catch (error) { modelNote(error.message); }
    finally { modelBusy = false; renderModelDialog(); }
  });
  setInterval(() => { if (!document.hidden) void refreshModels(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshModels(); });
  void refreshModels();

  ui.prompt.addEventListener('input', () => { resizePrompt(); updateSend(); });
  ui.prompt.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!controller && !ui.send.disabled) ui.composer.requestSubmit();
    }
  });
  ui.attach.addEventListener('click', () => ui.imageInput.click());
  ui.imageInput.addEventListener('change', () => addImages([...ui.imageInput.files]));
  document.addEventListener('paste', event => {
    if ($('canvasDialog').open || ui.previewDialog.open) return;
    const files = [...(event.clipboardData?.items || [])].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean);
    if (files.length) { event.preventDefault(); addImages(files); }
  });
  $('previewOpenTab').addEventListener('click', () => { if (activePreviewHtml) openGameTab(activePreviewHtml); });
  $('previewClose').addEventListener('click', () => ui.previewDialog.close());
  ui.previewDialog.addEventListener('close', () => {
    // A queued close event may arrive after the user already opened another preview.
    if (ui.previewDialog.open) return;
    previewToken = null;
    activePreviewHtml = null;
    document.body.classList.remove("playing-game");
    ui.previewFrame.srcdoc = '';
    $('previewError').hidden = true;
    if (previewScrollY !== null) {
      const y = previewScrollY;
      previewScrollY = null;
      const restore = () => window.scrollTo({ top: y, behavior: 'instant' });
      restore();
      requestAnimationFrame(restore);
    }
  });
  // Keep the chat in this browser (IndexedDB) so a refresh or closed tab does not
  // lose it. Only the 새 대화 button, or clearing browser data, removes it.
  const CHAT_DB = 'haiku-chat', CHAT_STORE = 'chat', CHAT_KEY = 'current';
  let chatDb = null;
  function openChatDb() {
    if (chatDb) return chatDb;
    chatDb = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      const request = indexedDB.open(CHAT_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(CHAT_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    chatDb.catch(() => { chatDb = null; });
    return chatDb;
  }
  async function chatStore(mode, action) {
    const db = await openChatDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CHAT_STORE, mode);
      const request = action(tx.objectStore(CHAT_STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  function saveChat() {
    const state = { version: 1, savedAt: Date.now(), conversation: [...conversation], chatLog: [...chatLog], memory: conversationMemory.snapshot() };
    chatStore('readwrite', store => store.put(state, CHAT_KEY))
      .catch(() => status('이 브라우저에 대화를 저장하지 못했어요. 새로고침하면 대화가 사라질 수 있어요.'));
  }
  function renderSavedChat() {
    for (const entry of chatLog) {
      if (entry.role === 'user') appendUser(entry.prompt || '', entry.images || [], entry.files || []);
      else if (entry.role === 'assistant') {
        const target = appendAssistant();
        if (entry.image) renderGeneratedImage(target.content, entry.image);
        else renderAnswer(target.content, entry.answer, entry.complete !== false);
      } else if (entry.role === 'note') {
        const note = document.createElement('p'); note.className = 'continuity-note';
        note.textContent = entry.text; ui.messages.append(note);
      }
    }
  }
  async function restoreChat() {
    try {
      // Some browsers never answer indexedDB.open; do not leave sending disabled.
      const state = await Promise.race([
        chatStore('readonly', store => store.get(CHAT_KEY)),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))
      ]);
      if (state?.version === 1 && Array.isArray(state.conversation) && Array.isArray(state.chatLog) && state.chatLog.length) {
        conversation.push(...state.conversation);
        chatLog.push(...state.chatLog);
        conversationMemory.restore(state.memory);
        document.body.classList.add('has-messages');
        renderSavedChat();
        scrollBottom();
      }
    } catch { /* Without browser storage the chat still works for this page. */ }
    finally { restoring = false; updateSend(); }
  }
  $('newChat').addEventListener('click', async () => {
    if (controller || restoring) return;
    if (chatLog.length && !confirm('지금 대화를 지우고 새 대화를 시작할까요?\n지운 대화는 되돌릴 수 없어요.')) return;
    conversation.splice(0);
    chatLog.splice(0);
    conversationMemory = window.HaikuConversationMemory.create();
    recoveryButtons.clear();
    ui.messages.replaceChildren();
    document.body.classList.remove('has-messages');
    status('');
    window.scrollTo({ top: 0, behavior: 'instant' });
    try { await chatStore('readwrite', store => store.delete(CHAT_KEY)); }
    catch { status('저장된 대화를 지우지 못했어요. 새로고침하면 이전 대화가 다시 보일 수 있어요.'); }
    ui.prompt.focus();
  });

  updateThinking();
  updateSend();
  restoreChat();
})();

// ===== DOM refs =====
const mascotEl = document.getElementById('mascot');
const speechBubbleEl = document.getElementById('speech-bubble');
const speechTextEl = document.getElementById('speech-text');
const terminalBadgeEl = document.getElementById('terminal-badge');
const taskBadgeEl = document.getElementById('task-badge');

const STATUS_CONFIG = {
  inactive:        { cls: 'inactive',  speech: '' },
  idle:            { cls: 'idle',      speech: '' },
  thinking:        { cls: 'thinking',  speech: '思考中...' },
  executing:       { cls: 'executing', speech: '' },
  waiting_for_user:{ cls: 'waiting_for_user', speech: '需要输入' },
  error:           { cls: 'error',     speech: '出错了!' },
  compacting:      { cls: 'compacting',speech: '压缩中...' },
};

function getStatusConfig(status) {
  return STATUS_CONFIG[status] || STATUS_CONFIG.inactive;
}

function applyState(state) {
  const config = getStatusConfig(state.status);
  mascotEl.setAttribute('data-status', config.cls);

  // Speech bubble
  let speech = config.speech || '';
  if (state.status === 'executing' && state.current_tool) speech = state.current_tool;
  if (speech) { speechTextEl.textContent = speech; speechBubbleEl.classList.remove('hidden'); }
  else { speechBubbleEl.classList.add('hidden'); }

  // Task badge
  const pending = (state.tasks||[]).filter(t=>t.status==='pending'||t.status==='in_progress').length;
  if (pending > 0) { taskBadgeEl.textContent = pending; taskBadgeEl.classList.remove('hidden'); }
  else { taskBadgeEl.classList.add('hidden'); }
}

// ── Drag + click ──
let dragState = null, popupOpen = false;
const CLICK_THRESHOLD = 3;

mascotEl.addEventListener('mousedown', (e) => {
  dragState = { startX: e.screenX, startY: e.screenY, moved: false };
  mascotEl.classList.add('dragging');
});

window.addEventListener('mousemove', (e) => {
  if (!dragState) return;
  const dx = e.screenX - dragState.startX, dy = e.screenY - dragState.startY;
  if (Math.abs(dx) > CLICK_THRESHOLD || Math.abs(dy) > CLICK_THRESHOLD) dragState.moved = true;
  if (dragState.moved) {
    window.ccAPI.moveWindow(dx, dy);
    dragState.startX = e.screenX; dragState.startY = e.screenY;
  }
});

window.addEventListener('mouseup', () => {
  if (!dragState) return;
  const wasClick = !dragState.moved;
  dragState = null;
  mascotEl.classList.remove('dragging');
  if (wasClick) {
    popupOpen = !popupOpen;
    window.ccAPI.togglePopup(popupOpen);
  }
});

// IPC: popup closed externally → sync state
window.ccAPI.onPopupClosed(() => { popupOpen = false; });

// State updates
window.ccAPI.onStateChanged((state) => applyState(state));
window.ccAPI.getState().then((state) => { if (state) applyState(state); });

// Terminal ID
function getTerminalId() {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get('id');
  if (fromUrl && /^\d+$/.test(fromUrl)) return fromUrl;
  return localStorage.getItem('cc-float-terminal-id') || '';
}
const tid = getTerminalId();
if (tid) terminalBadgeEl.textContent = tid;
else terminalBadgeEl.classList.add('hidden');
document.title = tid ? `CC Float #${tid}` : 'CC Float';

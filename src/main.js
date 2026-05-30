const { app, BrowserWindow, screen, ipcMain, Menu, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const isDev = process.argv.includes('--dev');

const CLAUDE_DIR = path.join(
  process.env.USERPROFILE || process.env.HOME, '.claude'
);
const CC_SESSIONS_DIR = path.join(CLAUDE_DIR, 'cc_sessions');  // marker files from state-writer
const SESSION_MAP_FILE = path.join(CLAUDE_DIR, 'cc_float_sessions.json');

const APP_ICON = path.join(__dirname, '..', 'assets', 'icon.ico');
const BALL_W = 56;
const BALL_H = 56;

let ccNotifyEnabled = true;
let appSettings = {};

// ── Settings ───────────────────────────────────────────────────────────

function loadAppSettings() {
  const f = path.join(app.getPath('userData'), 'settings.json');
  try { if (fs.existsSync(f)) appSettings = JSON.parse(fs.readFileSync(f, 'utf-8')); }
  catch { appSettings = {}; }
  if (typeof appSettings.ccNotifyEnabled === 'boolean') ccNotifyEnabled = appSettings.ccNotifyEnabled;
}
function saveAppSettings() {
  const dir = app.getPath('userData');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ ...appSettings, ccNotifyEnabled }, null, 2), 'utf-8');
}

// ── Session map & ID assignment ────────────────────────────────────────

function loadSessionMap() {
  try { return JSON.parse(fs.readFileSync(SESSION_MAP_FILE, 'utf-8')); }
  catch { return {}; }
}
function saveSessionMap(map) {
  const dir = path.dirname(SESSION_MAP_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(SESSION_MAP_FILE, JSON.stringify(map, null, 2), 'utf-8');
}

function assignNextId() {
  const used = new Set();
  const map = loadSessionMap();
  for (const v of Object.values(map)) used.add(String(v));
  // Also check state files
  try {
    for (const f of fs.readdirSync(CLAUDE_DIR)) {
      const m = f.match(/^component_state_(\d+)\.json$/);
      if (m) used.add(m[1]);
    }
  } catch {}
  let i = 1;
  while (used.has(String(i))) i++;
  return String(i);
}

// ── cc-connect notification ────────────────────────────────────────────

const notifiedTaskIds = new Set();
const pendingRetries = []; // tasks to retry after cc-connect restart

// Skip external commands in packaged app (cc-connect/pm2 not bundled)
function canRunExternal() {
  try { return !require('electron').app.isPackaged; } catch { return true; }
}

function detectCCSession() {
  if (!canRunExternal()) return null;
  try {
    const out = execSync('cc-connect sessions list', { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    const lines = out.trim().split('\n').filter(l => l && !l.startsWith('#'));
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 2) continue;
      const project = cols[1];
      const sessionFile = path.join(CLAUDE_DIR.replace('.claude', '.cc-connect'), 'sessions', `${project}.json`);
      if (fs.existsSync(sessionFile)) {
        const data = JSON.parse(fs.readFileSync(sessionFile, 'utf-8'));
        const active = data.active_session || {};
        const key = Object.keys(active)[0];
        if (key) return { project, sessionKey: key };
      }
      return { project, sessionKey: null };
    }
  } catch {}
  return null;
}

function sendCCNotification(taskSubject) {
  if (!ccNotifyEnabled) return;
  try {
    const session = detectCCSession();
    if (!session) return;
    const msg = `✅ 任务完成: ${taskSubject}`;
    const keyArg = session.sessionKey ? ` -s "${session.sessionKey}"` : '';
    const cmd = `cc-connect send -m "${msg.replace(/"/g, '\\"')}" -p "${session.project}"${keyArg}`;

    try {
      execSync(cmd, { encoding: 'utf-8', timeout: 8000, windowsHide: true, stdio: 'pipe' });
    } catch {
      // Queue retry: restart cc-connect now, retry on next poll cycle
      try { execSync('pm2 restart cc-connect', { encoding: 'utf-8', timeout: 10000, windowsHide: true }); } catch {}
      pendingRetries.push({ cmd, attempts: 1, maxAttempts: 5, addedAt: Date.now() });
    }
  } catch { /* ignore */ }
}

// Process pending retries (called from polling cycle)
function processRetries() {
  if (pendingRetries.length === 0) return;
  const now = Date.now();
  const retry = pendingRetries.shift();
  // Only retry after cc-connect had time to reconnect (8 seconds)
  if (now - retry.addedAt < 8000) {
    pendingRetries.push(retry); // put back, try later
    return;
  }
  try {
    execSync(retry.cmd, { encoding: 'utf-8', timeout: 15000, windowsHide: true });
  } catch {
    if (retry.attempts < retry.maxAttempts) {
      retry.attempts++;
      retry.addedAt = now;
      pendingRetries.push(retry);
    }
  }
}

// ── Window factory ─────────────────────────────────────────────────────

function clampToScreen(x, y, w, h) {
  try {
    for (const d of screen.getAllDisplays()) {
      const { x: dx, y: dy, width: dw, height: dh } = d.workArea;
      if (Math.min(x + w, dx + dw) - Math.max(x, dx) > 20 &&
          Math.min(y + h, dy + dh) - Math.max(y, dy) > 20) {
        return { x: Math.min(Math.max(x, dx), dx + dw - w),
                 y: Math.min(Math.max(y, dy), dy + dh - h) };
      }
    }
    const pd = screen.getPrimaryDisplay();
    const { width, height } = pd.workAreaSize;
    return { x: width - w - 20, y: height - h - 60 };
  } catch { return { x, y }; }
}

function createOctopusWindow(octoId, stateFile) {
  // Prevent race: if already creating this octoId, skip
  if (pendingWindows.has(octoId)) return null;
  // Dedup: if a window with this octoId already exists, focus it
  for (const [key, entry] of sessionWindows) {
    if (entry.octoId === octoId) {
      if (entry.window && !entry.window.isDestroyed()) {
        entry.window.focus();
        return entry.window;
      }
      sessionWindows.delete(key);
      break;
    }
  }
  pendingWindows.add(octoId);

  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  const margin = 20;
  // Stagger windows: each additional octopus shifts left by 130px
  const stagger = (parseInt(octoId) - 1) * 130;
  const defaultX = Math.round(width - BALL_W - margin - stagger);
  const defaultY = Math.round(height - BALL_H - margin - 40);

  // Load saved position for this ID
  const posFile = path.join(app.getPath('userData'), `terminal_${octoId}`, 'position.json');
  let pos = { x: defaultX, y: defaultY };
  try {
    if (fs.existsSync(posFile)) {
      const saved = JSON.parse(fs.readFileSync(posFile, 'utf-8'));
      if (typeof saved.x === 'number' && typeof saved.y === 'number') {
        pos = clampToScreen(saved.x, saved.y, BALL_W, BALL_H);
      }
    }
  } catch {}

  const win = new BrowserWindow({
    width: BALL_W, height: BALL_H,
    x: pos.x, y: pos.y,
    icon: APP_ICON,
    type: 'toolbar', frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true,
    resizable: false, hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);

  // Store session metadata on the window for IPC lookup
  win._octoId = octoId;
  win._stateFile = stateFile;
  win._isExpanded = false;
  win._clickThrough = false;
  win._lastNotifiedStatus = null;
  win._notifiedTaskIds = new Set();

  // Save position
  win.on('moved', () => {
    if (win.isDestroyed() || win._isExpanded) return;
    const [x, y] = win.getPosition();
    const dir = path.dirname(posFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(posFile, JSON.stringify({ x, y }), 'utf-8');
  });

  // Context menu
  win.webContents.on('context-menu', () => {
    const menu = Menu.buildFromTemplate([
      {
        label: win._isExpanded ? '收起到悬浮球' : '展开面板',
        click: () => win.webContents.send('toggle-panel'),
      },
      { type: 'separator' },
      {
        label: win._clickThrough ? '关闭鼠标穿透' : '开启鼠标穿透',
        click: () => {
          win._clickThrough = !win._clickThrough;
          win.setIgnoreMouseEvents(win._clickThrough, { forward: true });
        },
      },
      { type: 'separator' },
      {
        label: ccNotifyEnabled ? '关闭任务通知 (cc-connect)' : '开启任务通知 (cc-connect)',
        click: () => {
          ccNotifyEnabled = !ccNotifyEnabled;
          saveAppSettings();
          win.webContents.send('cc-notify-toggled', ccNotifyEnabled);
        },
      },
      { type: 'separator' },
      { label: '打开控制台', click: () => { if (dashboardWindow) dashboardWindow.focus(); else createDashboard(); } },
      { type: 'separator' },
      { label: '隐藏八爪鱼', click: () => {
        for (const [sid, entry] of sessionWindows) {
          if (entry.window === win) {
            hiddenSessions.add(sid); saveHiddenSessions();
            win.close();
            sessionWindows.delete(sid);
            notifyDashboard();
            break;
          }
        }
      }},
    ]);
    menu.popup({ window: win });
  });

  win.loadFile(path.join(__dirname, 'index.html'), { query: { id: octoId } });

  if (isDev) win.webContents.openDevTools({ mode: 'detach' });

  pendingWindows.delete(octoId);
  return win;
}

// ── State reading per window ───────────────────────────────────────────

function readStateFile(stateFile) {
  try {
    if (fs.existsSync(stateFile)) return JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
  } catch {}
  return { version: '1.0', status: 'inactive', tasks: [], recent_tools: [] };
}

function sendStateToWindow(win) {
  if (!win || win.isDestroyed()) return;
  const state = readStateFile(win._stateFile);
  win.webContents.send('state-changed', state);

  // Native notification
  if (state.status === 'waiting_for_user' && win._lastNotifiedStatus !== 'waiting_for_user') {
    const n = new Notification({ title: 'Claude Code', body: 'Claude 需要你的关注', silent: false });
    n.on('click', () => { win.show(); win.focus(); });
    n.show();
  }
  win._lastNotifiedStatus = state.status;

  // cc-connect notification on task completion
  if (ccNotifyEnabled) {
    for (const task of (state.tasks || [])) {
      if (task.status === 'completed' && task.subject && !notifiedTaskIds.has(task.id)) {
        notifiedTaskIds.add(task.id);
        sendCCNotification(task.subject);
      }
    }
    processRetries();
  }
}

function setupWindowWatcher(win) {
  let timeout = null;
  const stateFile = win._stateFile;
  const dir = path.dirname(stateFile);
  const name = path.basename(stateFile);

  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.watch(dir, (event, filename) => {
      if (filename === name) {
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(() => sendStateToWindow(win), 150);
      }
    });
  } catch {}

  const interval = setInterval(() => {
    if (win.isDestroyed()) { clearInterval(interval); return; }
    sendStateToWindow(win);
  }, 500);
}

// ── Session monitor ────────────────────────────────────────────────────

const sessionWindows = new Map(); // sessionId → { octoId, window, stateFile }
const pendingWindows = new Set(); // octoIds currently being created (prevents race)
let hiddenSessions = new Set(); // sessions explicitly hidden by user — persisted

function loadHiddenSessions() {
  try {
    const f = path.join(app.getPath('userData'), 'hidden_sessions.json');
    if (fs.existsSync(f)) hiddenSessions = new Set(JSON.parse(fs.readFileSync(f, 'utf-8')));
  } catch { hiddenSessions = new Set(); }
}
function saveHiddenSessions() {
  try {
    const dir = app.getPath('userData');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hidden_sessions.json'), JSON.stringify([...hiddenSessions]), 'utf-8');
  } catch {}
}

function syncSessions() {
  const sessionMap = loadSessionMap();
  const knownSessions = new Set(sessionWindows.keys());

  // Scan cc_sessions marker files (written by state-writer.py on SessionStart)
  let diskSessions = [];
  try {
    if (fs.existsSync(CC_SESSIONS_DIR)) {
      for (const f of fs.readdirSync(CC_SESSIONS_DIR)) {
        if (!f.endsWith('.json')) continue;
        const sid = f.replace('.json', '');
        try {
          const data = JSON.parse(fs.readFileSync(path.join(CC_SESSIONS_DIR, f), 'utf-8'));
          // Markers are valid for active sessions only
          diskSessions.push({ sid, octoId: data.octo_id || '1' });
        } catch { diskSessions.push({ sid, octoId: '1' }); }
      }
    }
  } catch {}

  // Hard dedup: for each octoId, keep only one window (kill extras)
  const seenIds = new Map(); // octoId → { sid, entry }
  for (const [sid, entry] of sessionWindows) {
    const oid = entry.octoId;
    if (seenIds.has(oid)) {
      // Duplicate — close this one
      if (entry.window && !entry.window.isDestroyed()) entry.window.close();
      sessionWindows.delete(sid);
    } else {
      seenIds.set(oid, { sid, entry });
    }
  }

  // Create windows for new sessions (skip explicitly hidden)
  for (const ds of diskSessions) {
    const sid = ds.sid;
    if (knownSessions.has(sid)) continue;
    if (hiddenSessions.has(sid)) continue;

    let octoId = ds.octoId || sessionMap[sid];
    if (!octoId) {
      octoId = assignNextId();
      sessionMap[sid] = octoId;
      saveSessionMap(sessionMap);
    }

    // Extra dedup: check no existing window has this octoId
    let dup = false;
    for (const [, entry] of sessionWindows) {
      if (entry.octoId === octoId && entry.window && !entry.window.isDestroyed()) {
        dup = true; break;
      }
    }
    if (dup || pendingWindows.has(octoId)) continue;

    const stateFile = path.join(CLAUDE_DIR, `component_state_${octoId}.json`);
    const win = createOctopusWindow(octoId, stateFile);
    if (win) {
      setupWindowWatcher(win);
      sessionWindows.set(sid, { octoId, window: win, stateFile, createdAt: Date.now() });
    }
  }

  // Close stale windows: inactive state for >60s, or no update for >10min
  // Skip user-managed windows (explicitly shown by user) — they stay until manually hidden
  const now = Date.now();
  for (const [sid, entry] of sessionWindows) {
    // Skip fresh windows (created <60s ago) and user-managed windows
    if (entry.userManaged) continue;
    if (entry.createdAt && (now - entry.createdAt < 60000)) continue;
    try {
      const s = JSON.parse(fs.readFileSync(entry.stateFile, 'utf-8'));
      const updated = s.last_updated ? new Date(s.last_updated).getTime() : 0;
      const staleInactive = s.status === 'inactive' && (now - updated > 60000);
      const dead = updated > 0 && (now - updated > 600000); // 10 minutes
      if (staleInactive || dead) {
        if (!entry.window.isDestroyed()) entry.window.close();
        sessionWindows.delete(sid);
        hiddenSessions.delete(sid); saveHiddenSessions();
        try { const mf = path.join(CC_SESSIONS_DIR, `${sid}.json`); if (fs.existsSync(mf)) fs.unlinkSync(mf); } catch {}
      }
    } catch {}
  }

  // Close windows for ended sessions (marker file deleted)
  // Skip user-managed windows — they stay until manually hidden
  const diskSids = new Set(diskSessions.map(d => d.sid));
  for (const sid of knownSessions) {
    if (diskSids.has(sid)) continue;
    const entry = sessionWindows.get(sid);
    if (entry && entry.userManaged) continue;
    if (entry && !entry.window.isDestroyed()) entry.window.close();
    sessionWindows.delete(sid);
    hiddenSessions.delete(sid); saveHiddenSessions(); // clean up
  }

  notifyDashboard();
}

function startSessionMonitor() {
  // Initial scan
  syncSessions();

  // Watch cc_sessions directory for marker files from state-writer.py
  try {
    if (!fs.existsSync(CC_SESSIONS_DIR)) fs.mkdirSync(CC_SESSIONS_DIR, { recursive: true });
    fs.watch(CC_SESSIONS_DIR, () => {
      clearTimeout(startSessionMonitor._timeout);
      startSessionMonitor._timeout = setTimeout(syncSessions, 300);
    });
  } catch {}

  // Polling fallback every 2 seconds
  setInterval(syncSessions, 2000);

  // cc-connect keepalive (dev mode only)
  setInterval(() => {
    if (!canRunExternal() || !ccNotifyEnabled) return;
    try {
      const s = detectCCSession();
      if (s && s.sessionKey) {
        execSync(`cc-connect send -m "." -p "${s.project}" -s "${s.sessionKey}"`,
          { encoding: 'utf-8', timeout: 8000, windowsHide: true });
      }
    } catch {}
  }, 5 * 60 * 1000); // every 5 minutes
}

// ── IPC Handlers ───────────────────────────────────────────────────────

function getWinFromEvent(e) {
  return BrowserWindow.fromWebContents(e.sender);
}

ipcMain.handle('get-state', (e) => {
  const win = getWinFromEvent(e);
  if (win && win._stateFile) return readStateFile(win._stateFile);
  // Fallback for popup windows: use URL query param id
  const wc = e.sender;
  const url = wc.getURL ? wc.getURL() : '';
  const m = url.match(/[?&]id=(\d+)/);
  if (m) return readStateFile(path.join(CLAUDE_DIR, `component_state_${m[1]}.json`));
  return readStateFile(path.join(CLAUDE_DIR, 'component_state.json'));
});

ipcMain.handle('get-cc-notify', () => ccNotifyEnabled);

ipcMain.handle('get-cc-status', () => {
  const result = { running: false, version: '', configPath: '', sessions: [] };
  // Check via pm2 first, then fallback to direct API check
  try {
    const out = execSync('pm2 jlist 2>&1', { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    try {
      const list = JSON.parse(out);
      for (const proc of list) {
        if (proc.name === 'cc-connect') {
          result.running = proc.pm2_env && proc.pm2_env.status === 'online';
          if (proc.pm2_env && proc.pm2_env.version) result.version = proc.pm2_env.version;
          break;
        }
      }
    } catch { /* not JSON, try old format */ }
  } catch {}
  // Fallback: if pm2 check failed, verify by calling cc-connect directly
  if (!result.running) {
    try {
      const out = execSync('cc-connect sessions list 2>&1', { encoding: 'utf-8', timeout: 5000, windowsHide: true });
      if (out.includes('Project') && !out.includes('Error') && !out.includes('not running')) {
        result.running = true;
      }
      // Extract version
      try {
        const vout = execSync('cc-connect --version 2>&1', { encoding: 'utf-8', timeout: 3000, windowsHide: true });
        const vm = vout.match(/v(\d+\.\d+\.\d+)/);
        if (vm) result.version = vm[1];
      } catch {}
    } catch {}
  }
  // Extract version from pm2 output if not already set
  if (!result.version) {
    try {
      const vout = execSync('cc-connect --version 2>&1', { encoding: 'utf-8', timeout: 3000, windowsHide: true });
      const vm = vout.match(/v(\d+\.\d+\.\d+)/);
      if (vm) result.version = vm[1];
    } catch {}
  }
  const configFile = path.join(process.env.USERPROFILE||process.env.HOME, '.cc-connect', 'config.toml');
  result.configPath = fs.existsSync(configFile) ? configFile : '';
  try {
    const out = execSync('cc-connect sessions list 2>&1', { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    const lines = out.trim().split('\n').filter(l => l && !l.startsWith('#'));
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 6) {
        result.sessions.push({ platform: cols[2]||'?', user: (cols[3]||'').slice(0,20)+'...', msgs: cols[5]||'0', last: cols[6]||'?' });
      }
    }
  } catch {}
  return result;
});

ipcMain.handle('cc-connect-action', (_e, action) => {
  try {
    let cmd = '';
    if (action === 'start') cmd = 'pm2 start cc-connect 2>&1';
    else if (action === 'restart') cmd = 'pm2 restart cc-connect 2>&1';
    else if (action === 'status') cmd = 'pm2 list 2>&1';
    else if (action === 'setup-wechat') cmd = 'start "" cc-connect weixin setup --project d-projects --timeout 300 2>&1';
    else return { ok: false, output: '未知操作' };
    const out = execSync(cmd, { encoding: 'utf-8', timeout: 15000, windowsHide: true, shell: 'cmd.exe' });
    return { ok: true, output: out };
  } catch (e) {
    return { ok: false, output: e.stderr || e.message || String(e) };
  }
});

ipcMain.on('toggle-cc-notify', () => {
  ccNotifyEnabled = !ccNotifyEnabled;
  saveAppSettings();
  // Notify all windows
  for (const [, entry] of sessionWindows) {
    if (entry.window && !entry.window.isDestroyed()) {
      entry.window.webContents.send('cc-notify-toggled', ccNotifyEnabled);
    }
  }
});

let dashboardWindow = null;

function createDashboard() {
  dashboardWindow = new BrowserWindow({
    width: 720, height: 500,
    minWidth: 560, minHeight: 380,
    title: '八爪鱼 CC 控制台',
    icon: APP_ICON,
    frame: true, resizable: true,
    backgroundColor: '#1c1c24',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  dashboardWindow.loadFile(path.join(__dirname, 'dashboard.html'));
  dashboardWindow.on('closed', () => { dashboardWindow = null; });

  // Global shortcut: Ctrl+Shift+O to toggle dashboard
  const { globalShortcut } = require('electron');
  globalShortcut.register('CommandOrControl+Shift+O', () => {
    if (dashboardWindow && !dashboardWindow.isDestroyed()) {
      dashboardWindow.isVisible() ? dashboardWindow.hide() : dashboardWindow.show();
    } else {
      createDashboard();
    }
  });
}

function notifyDashboard() {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.webContents.send('sessions-changed');
  }
}

// Active scan: detect actual running CC terminals on the device
ipcMain.handle('scan-sessions', () => {
  const ccSessions = new Map(); // sessionId → { cwd }
  const ccDir = path.join(process.env.USERPROFILE||process.env.HOME, '.claude');

  // 1. Scan ~/.claude/sessions/ for active CC session files (PID-named JSON)
  const sessionsDir = path.join(ccDir, 'sessions');
  try {
    if (fs.existsSync(sessionsDir)) {
      for (const f of fs.readdirSync(sessionsDir)) {
        if (!f.endsWith('.json')) continue;
        const pid = parseInt(f.replace('.json', ''));
        if (!pid) continue;
        // Check if process is alive
        let alive = false;
        try {
          const out = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf-8', timeout: 2000, windowsHide: true });
          alive = out.includes(String(pid));
        } catch {}
        if (!alive) continue;
        try {
          const data = JSON.parse(fs.readFileSync(path.join(sessionsDir, f), 'utf-8'));
          if (data.sessionId && data.status !== 'ended') {
            ccSessions.set(data.sessionId, { cwd: data.cwd || '', pid });
          }
        } catch {}
      }
    }
  } catch {}

  // 2. Scan ~/.claude/cc_sessions/ markers — keep only ones with live sessions
  try {
    if (fs.existsSync(CC_SESSIONS_DIR)) {
      for (const f of fs.readdirSync(CC_SESSIONS_DIR)) {
        if (!f.endsWith('.json')) continue;
        const sid = f.replace('.json', '');
        if (!ccSessions.has(sid)) {
          // Stale marker — delete it
          try { fs.unlinkSync(path.join(CC_SESSIONS_DIR, f)); } catch {}
        }
      }
    }
  } catch {}

  // 3. Sync session map: ensure each live session has an ID
  const sessionMap = loadSessionMap();
  let changed = false;
  for (const [sid] of ccSessions) {
    if (!sessionMap[sid]) {
      sessionMap[sid] = assignNextId();
      changed = true;
    }
  }
  // Remove dead sessions from map
  for (const sid of Object.keys(sessionMap)) {
    if (!ccSessions.has(sid)) {
      delete sessionMap[sid];
      changed = true;
    }
  }
  if (changed) saveSessionMap(sessionMap);

  // 4. Write markers for newly detected sessions (skip explicitly hidden)
  try {
    if (!fs.existsSync(CC_SESSIONS_DIR)) fs.mkdirSync(CC_SESSIONS_DIR, { recursive: true });
    for (const [sid] of ccSessions) {
      if (hiddenSessions.has(sid)) continue;
      const markerFile = path.join(CC_SESSIONS_DIR, `${sid}.json`);
      if (!fs.existsSync(markerFile)) {
        fs.writeFileSync(markerFile, JSON.stringify({ octo_id: sessionMap[sid], created_at: new Date().toISOString() }), 'utf-8');
      }
    }
  } catch {}

  // 5. Run normal sync
  syncSessions();

  return listSessionsImpl();
});

// Lightweight list (just reads existing state)
function listSessionsImpl() {
  const result = [];
  const sessionMap = loadSessionMap();
  const seen = new Set();
  const STATUS_LABELS = {
    inactive:'未运行', idle:'空闲', thinking:'思考中', executing:'执行中',
    waiting_for_user:'等待输入', error:'出错', compacting:'压缩中',
  };
  function readStateInfo(stateFile) {
    try {
      const s = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
      const pending = (s.tasks||[]).filter(t=>t.status==='pending'||t.status==='in_progress').length;
      const completed = (s.tasks||[]).filter(t=>t.status==='completed').length;
      return {
        status: s.status||'inactive', statusLabel: STATUS_LABELS[s.status]||s.status,
        cwd: s.project_dir||'', currentTool: s.currentTool||null,
        pendingTasks: pending, completedTasks: completed, totalTasks: (s.tasks||[]).length,
        recentTools: (s.recent_tools||[]).slice(-5).reverse(), lastUpdated: s.last_updated||null,
      };
    } catch { return { status:'inactive',statusLabel:'未运行',cwd:'',currentTool:null,pendingTasks:0,completedTasks:0,totalTasks:0,recentTools:[],lastUpdated:null}; }
  }
  try {
    if (fs.existsSync(CC_SESSIONS_DIR)) {
      for (const f of fs.readdirSync(CC_SESSIONS_DIR)) {
        if (!f.endsWith('.json')) continue;
        const sid = f.replace('.json', '');
        seen.add(sid);
        const octoId = sessionMap[sid]||'?';
        const info = readStateInfo(path.join(CLAUDE_DIR, `component_state_${octoId}.json`));
        result.push({ sessionId: sid, octoId, ...info, hasWindow: sessionWindows.has(sid) });
      }
    }
  } catch {}
  for (const [sid, oid] of Object.entries(sessionMap)) {
    if (seen.has(sid)) continue;
    const info = readStateInfo(path.join(CLAUDE_DIR, `component_state_${oid}.json`));
    result.push({ sessionId: sid, octoId: oid, ...info, hasWindow: sessionWindows.has(sid) });
  }
  return result;
}

ipcMain.handle('list-sessions', () => listSessionsImpl());

ipcMain.handle('toggle-octopus', (_e, sessionId, show) => {
  if (show) {
    hiddenSessions.delete(sessionId);
    saveHiddenSessions();
    const sessionMap = loadSessionMap();
    let octoId = sessionMap[sessionId];
    if (!octoId) {
      octoId = assignNextId();
      sessionMap[sessionId] = octoId;
      saveSessionMap(sessionMap);
    }
    const markerFile = path.join(CC_SESSIONS_DIR, `${sessionId}.json`);
    try {
      if (!fs.existsSync(CC_SESSIONS_DIR)) fs.mkdirSync(CC_SESSIONS_DIR, { recursive: true });
      fs.writeFileSync(markerFile, JSON.stringify({ octo_id: octoId, created_at: new Date().toISOString() }), 'utf-8');
    } catch {}
    const stateFile = path.join(CLAUDE_DIR, `component_state_${octoId}.json`);
    try {
      const win = createOctopusWindow(octoId, stateFile);
      if (win) {
        setupWindowWatcher(win);
        sessionWindows.set(sessionId, { octoId, window: win, stateFile, createdAt: Date.now(), userManaged: true });
        notifyDashboard();
      }
    } catch (e) {
      console.error('[toggle-octopus] Failed to create window:', e.message);
    }
  } else {
    hiddenSessions.add(sessionId);
    saveHiddenSessions();
    const entry = sessionWindows.get(sessionId);
    if (entry && !entry.window.isDestroyed()) entry.window.close();
    sessionWindows.delete(sessionId);
    try {
      const markerFile = path.join(CC_SESSIONS_DIR, `${sessionId}.json`);
      if (fs.existsSync(markerFile)) fs.unlinkSync(markerFile);
    } catch {}
    notifyDashboard();
  }
});

ipcMain.handle('move-window', (e, dx, dy) => {
  const win = getWinFromEvent(e);
  if (win && !win.isDestroyed()) {
    const [x, y] = win.getPosition();
    win.setPosition(x + dx, y + dy);
  }
});

let popupWindows = new Map(); // octopus id → popup window

ipcMain.handle('toggle-popup', (e, show, octoId) => {
  const octoWin = getWinFromEvent(e);
  if (!octoWin || octoWin.isDestroyed()) return;
  octoId = octoId || octoWin._octoId;

  if (!show) {
    if (octoId) {
      const popup = popupWindows.get(octoId);
      if (popup && !popup.isDestroyed()) popup.close();
      popupWindows.delete(octoId);
      if (!octoWin.isDestroyed()) octoWin.webContents.send('popup-closed');
    }
    return;
  }

  // Create popup panel near the octopus
  const [ox, oy] = octoWin.getPosition();
  const popup = new BrowserWindow({
    width: 240, height: 260,
    x: ox + BALL_W + 8,
    y: oy - 40,
    frame: false, resizable: false, transparent: false,
    alwaysOnTop: true, skipTaskbar: true,
    backgroundColor: '#1e1e28',
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });

  const loadOpts = octoWin._octoId ? { query: { id: octoWin._octoId } } : {};
  popup.loadFile(path.join(__dirname, 'popup.html'), loadOpts);

  // Update popup content with current state
  const state = readStateFile(octoWin._stateFile);
  popup.webContents.on('did-finish-load', () => {
    popup.webContents.send('state-changed', state);
  });

  popup.on('closed', () => {
    popupWindows.delete(octoWin._octoId);
    if (!octoWin.isDestroyed()) octoWin.webContents.send('popup-closed');
  });

  const oldPopup = popupWindows.get(octoWin._octoId);
  if (oldPopup && !oldPopup.isDestroyed()) oldPopup.close();
  popupWindows.set(octoWin._octoId, popup);
});

ipcMain.on('quit-all', () => {
  for (const [, entry] of sessionWindows) {
    if (entry.window && !entry.window.isDestroyed()) entry.window.close();
  }
  for (const [, popup] of popupWindows) {
    if (popup && !popup.isDestroyed()) popup.close();
  }
  app.quit();
});

// ── App lifecycle ──────────────────────────────────────────────────────

app.whenReady().then(() => {
  // Replace default English menu with Chinese
  const { Menu: AppMenu } = require('electron');
  AppMenu.setApplicationMenu(AppMenu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { label: '刷新终端列表', accelerator: 'F5', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('sessions-changed'); } },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', click: () => app.quit() },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '终端列表', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('nav-to', 'terminals'); } },
        { label: 'cc-connect', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('nav-to', 'cc-connect'); } },
        { label: '系统配置', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('nav-to', 'settings'); } },
        { type: 'separator' },
        { label: '切换主题', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('nav-to', 'cycle-theme'); } },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '关于八爪鱼控制台', click: () => { if (dashboardWindow) dashboardWindow.webContents.send('nav-to', 'about'); } },
      ],
    },
  ]));

  loadAppSettings();
  loadHiddenSessions();
  createDashboard();    // Main app window
  startSessionMonitor(); // Auto-detect CC terminals
});

app.on('window-all-closed', () => {
  app.quit(); // Normal desktop app behavior
});

app.on('before-quit', () => {
  for (const [, entry] of sessionWindows) {
    if (entry.window && !entry.window.isDestroyed()) entry.window.close();
  }
});

'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { URL } = require('url');

const ASSETS = path.join(__dirname, 'assets');
const BUNDLED_SETTINGS = path.join(__dirname, 'settings.json');
const SMOKE = process.argv.includes('--smoke');

const DEFAULT_SETTINGS = {
  apiKey: '',
  apiUrl: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-chat',
  maxHistory: 24,
  persona: '',
  window: { width: 360, height: 522, alwaysOnTop: true, clickThrough: false },
  petScale: 1.0,
  emotions: {}
};

let mainWindow = null;
let tray = null;
let dragOrigin = null; // {x, y} window position at drag start
let activeReq = null;  // current DeepSeek request (for cancel)

// 设置统一写入 userData（打包后 app 目录为只读 asar，无法写回）
function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function mergeSettings(parsed) {
  return Object.assign({}, DEFAULT_SETTINGS, parsed || {}, {
    window: Object.assign({}, DEFAULT_SETTINGS.window, (parsed && parsed.window) || {}),
    emotions: Object.assign({}, DEFAULT_SETTINGS.emotions, (parsed && parsed.emotions) || {})
  });
}

function loadSettings() {
  const p = getSettingsPath();
  try {
    return mergeSettings(JSON.parse(fs.readFileSync(p, 'utf8')));
  } catch (e) {
    // 首次运行：用内置 settings.json 作为默认值写入 userData
    try {
      const seed = JSON.parse(fs.readFileSync(BUNDLED_SETTINGS, 'utf8'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(seed, null, 2), 'utf8');
      return mergeSettings(seed);
    } catch (e2) {
      return mergeSettings(null);
    }
  }
}

function saveSettings(partial) {
  const current = loadSettings();
  const next = Object.assign({}, current, partial || {}, {
    window: Object.assign({}, current.window, (partial && partial.window) || {}),
    emotions: Object.assign({}, current.emotions, (partial && partial.emotions) || {})
  });
  try {
    const p = getSettingsPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    console.error('[settings] write failed:', e.message);
  }
  return next;
}

function listExpressionFiles() {
  const dir = path.join(ASSETS, 'web');
  try {
    return fs.readdirSync(dir)
      .filter(f => /^e\d+\.png$/i.test(f))
      .sort()
      .map(f => ({ id: f.replace(/\.png$/i, ''), file: f, url: '../assets/web/' + f }));
  } catch (e) {
    return [];
  }
}

function createWindow() {
  const s = loadSettings();
  const winOpts = {
    width: s.window.width,
    height: s.window.height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: s.window.alwaysOnTop,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  };

  mainWindow = new BrowserWindow(winOpts);

  // bottom-right placement
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const [w, h] = mainWindow.getSize();
  const x = wa.x + wa.width - w - 40;
  const y = wa.y + wa.height - h - 8;
  mainWindow.setPosition(x, y);

  mainWindow.setAlwaysOnTop(s.window.alwaysOnTop, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (s.window.clickThrough) {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'), SMOKE ? { query: { smoke: '1' } } : undefined);

  if (SMOKE) {
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      console.log('[renderer]', message);
    });
  }

  mainWindow.on('closed', () => { mainWindow = null; });
}

function createTray() {
  const iconPath = path.join(ASSETS, 'tray.png');
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    // fallback: 16x16 transparent-ish placeholder
    image = nativeImage.createEmpty();
  }
  tray = new Tray(image);
  tray.setToolTip('夏目安安 · AI桌宠');

  const menu = Menu.buildFromTemplate([
    { label: '和安安说话', click: () => showAndFocus() },
    { label: '表情设置…', click: () => openExpressionEditor() },
    { label: '设置…', click: () => openSettingsPanel() },
    { type: 'separator' },
    {
      label: '置顶显示',
      type: 'checkbox',
      checked: loadSettings().window.alwaysOnTop,
      click: (item) => {
        const next = loadSettings();
        next.window.alwaysOnTop = item.checked;
        saveSettings(next);
        if (mainWindow) mainWindow.setAlwaysOnTop(item.checked, 'screen-saver');
      }
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => showAndFocus());
}

function ensureWindow() {
  if (!mainWindow) createWindow();
  if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
  return mainWindow;
}

function showAndFocus() {
  const w = ensureWindow();
  if (!w) return;
  w.focus();
  w.webContents.send('ui:action', { type: 'open-chat' });
}

function openExpressionEditor() {
  const w = ensureWindow();
  if (!w) return;
  w.webContents.send('ui:action', { type: 'open-expression-editor' });
}

function openSettingsPanel() {
  const w = ensureWindow();
  if (!w) return;
  w.webContents.send('ui:action', { type: 'open-settings' });
}

// ---------- DeepSeek streaming ----------
function buildMessages(history) {
  const s = loadSettings();
  const messages = [];
  if (s.persona) messages.push({ role: 'system', content: s.persona });
  const start = Math.max(0, (history.length || 0) - s.maxHistory);
  for (let i = start; i < (history.length || 0); i++) {
    messages.push({ role: history[i].role, content: history[i].content });
  }
  return messages;
}

function streamChat(messages) {
  const s = loadSettings();
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(s.apiUrl);
    } catch (e) {
      return reject(new Error('API 地址无效'));
    }

    const body = JSON.stringify({
      model: s.model || 'deepseek-chat',
      messages,
      stream: true,
      temperature: 0.9,
      max_tokens: 800
    });

    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (s.apiKey || ''),
        'Content-Length': Buffer.byteLength(body),
        'Accept': 'text/event-stream'
      }
    }, (res) => {
      if (res.statusCode !== 200) {
        let errBuf = '';
        res.on('data', c => errBuf += c);
        res.on('end', () => {
          let msg = 'HTTP ' + res.statusCode;
          try {
            const j = JSON.parse(errBuf);
            if (j.error && j.error.message) msg = j.error.message;
          } catch (_) {}
          reject(new Error(msg));
        });
        return;
      }

      let buffer = '';
      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const j = JSON.parse(payload);
            const delta = j.choices && j.choices[0] && j.choices[0].delta;
            if (delta && delta.content) {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('chat:chunk', { text: delta.content });
              }
            }
          } catch (_) {}
        }
      });

      let finished = false;
      const finish = (err) => {
        if (finished) return;
        finished = true;
        if (activeReq === req) activeReq = null;
        if (err) reject(err); else resolve();
      };
      res.on('end', () => finish());
      res.on('error', (e) => finish(e));
      res.on('aborted', () => finish());
      res.on('close', () => finish());
    });

    activeReq = req;
    req.on('error', (e) => {
      if (activeReq === req) activeReq = null;
      reject(e);
    });
    req.write(body);
    req.end();
  });
}

// ---------- IPC ----------
ipcMain.handle('settings:get', () => loadSettings());
ipcMain.handle('settings:set', (_e, partial) => {
  const next = saveSettings(partial || {});
  if (mainWindow) {
    mainWindow.setAlwaysOnTop(next.window.alwaysOnTop, 'screen-saver');
    if (next.window.clickThrough) mainWindow.setIgnoreMouseEvents(true, { forward: true });
    else mainWindow.setIgnoreMouseEvents(false);
  }
  return next;
});
ipcMain.handle('expression:list', () => {
  const s = loadSettings();
  return { files: listExpressionFiles(), emotions: s.emotions };
});
ipcMain.handle('window:dragStart', () => {
  if (mainWindow) dragOrigin = mainWindow.getPosition();
  return true;
});
ipcMain.handle('window:dragMove', (_e, dx, dy) => {
  if (mainWindow && dragOrigin) {
    mainWindow.setPosition(Math.round(dragOrigin[0] + dx), Math.round(dragOrigin[1] + dy));
  }
  return true;
});
ipcMain.handle('window:resize', (_e, scale) => {
  if (mainWindow) {
    const s = loadSettings();
    const w = Math.max(120, Math.round(s.window.width * scale));
    const h = Math.max(174, Math.round(s.window.height * scale));
    mainWindow.setSize(w, h);
  }
  return true;
});
ipcMain.handle('chat', async (_e, history) => {
  if (!Array.isArray(history)) history = [];
  try {
    const messages = buildMessages(history);
    await streamChat(messages);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});
ipcMain.handle('chat:cancel', () => {
  if (activeReq) {
    try { activeReq.destroy(); } catch (_) {}
    activeReq = null;
  }
  return true;
});
ipcMain.handle('app:quit', () => { app.quit(); return true; });

// ---------- lifecycle ----------
app.whenReady().then(() => {
  app.setAppUserModelId('com.dsh.ananpet');
  createWindow();
  createTray();

  if (SMOKE) {
    // quit after renderer reports ready (or timeout)
    setTimeout(() => {
      console.log('[smoke] timeout, quitting');
      app.exit(0);
    }, 12000);
    ipcMain.on('renderer:ready', (_e, info) => {
      console.log('[smoke] renderer ready:', JSON.stringify(info));
      setTimeout(() => app.exit(0), 6000);
    });
  }
});

app.on('window-all-closed', () => {
  // keep running in tray on Windows
});

'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  globalShortcut,
  ipcMain,
  clipboard: systemClipboard,
  screen,
  shell
} = require('electron');

const settingsStore = require('./settings');
const { endpoint, publicSettings } = settingsStore;
const { applyLogin } = require('./login');
const { registerHotkey, validateHotkeyCombo, checkHotkeyAvailability } = require('./hotkeys').createHotkeys(togglePanel);
const registerRequests = require('./requests');
const { RELEASES_PAGE_URL, isAllowedGithubUrl, checkForUpdates, downloadUpdate } = require('./updater');
const APP_VERSION = require('../../package.json').version;
const testing = !app.isPackaged && process.env.PM_SMOKE && process.env.PM_USER_DATA;
let clipboard = systemClipboard;

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const ICON_ICO = path.join(PROJECT_ROOT, 'assets', 'icon.ico');

const DEFAULT_WINDOW_WIDTH = 444;
const MIN_WINDOW_WIDTH = 340;
const MAX_WINDOW_WIDTH = 960;
const BAR_WINDOW_HEIGHT = 68;
const DEFAULT_PANEL_HEIGHT = 298;
const MIN_PANEL_HEIGHT = 100;
const MAX_PANEL_HEIGHT = 506;
const BALL_WIDTH = 68;
const BALL_HEIGHT = 68;

let panelWin = null;
let ballWin = null;
let tray = null;
let quitting = false;
let loginWarning = '';
let hotkeyOk = true;
let ballPosition;
let themePref = 'system';
let ballVisible = true;
let panelReady = false;
let ballReady = false;
let pendingPanelShow = null;
let initialShowDone = false;
let panelMode = 'bar';
let panelState = 'hidden';
let panelAnchorRight = true;
let preferPanel = false;
let windowWidth = DEFAULT_WINDOW_WIDTH;
let currentPanelHeight = DEFAULT_PANEL_HEIGHT;
let panelTimer = null;
let heightShrinkTimer = null;
let panelToken = 0;
let openedAt = 0;
let panelDrag = null;
let panelDragTimer = null;
let panelResize = null;
let panelResizeTimer = null;
let ballDrag = null;
let ballDragTimer = null;
let silentUpdateTimer = null;
let updateCheckPromise = null;
let updateDownloadController = null;
let updateState = {
  status: 'idle',
  currentVersion: APP_VERSION,
  latestVersion: null,
  hasUpdate: false,
  releaseUrl: RELEASES_PAGE_URL,
  publishedAt: '',
  notes: '',
  asset: null,
  checksumAsset: null,
  progress: null,
  downloadedPath: '',
  verified: false,
  error: ''
};

app.setName('PromptMaster');
if (process.platform === 'win32') app.setAppUserModelId('io.promptmaster.app');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-features', 'MediaRouter');

if (process.env.PM_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.PM_USER_DATA));
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => showPanel({ summon: true }));
  app.whenReady().then(bootstrap).catch((error) => {
    console.error('[PromptMaster] 启动失败：', error);
    app.quit();
  });
}

async function bootstrap() {
  Menu.setApplicationMenu(null);
  registerIpc();
  createTray();

  const settings = await settingsStore.load();
  ballVisible = settings.ballVisible !== false;
  themePref = settings.theme || 'system';
  windowWidth = clampWidth(settings.panelWidth);

  ballPosition = resolveBallPosition(settings.ballX, settings.ballY);
  if (ballVisible) createBallWindow();
  else ensurePanelWindow();

  hotkeyOk = registerHotkey(settings.hotkey);
  if (!hotkeyOk) {
    console.warn('[PromptMaster] 全局快捷键注册失败：', settings.hotkey);
  }
  if (settings.openAtLogin) {
    try { applyLogin(app, true); } catch (e) { loginWarning = e.message; }
  }
  nativeTheme.on('updated', broadcastTheme);
  screen.on('display-removed', fitWindows);
  screen.on('display-metrics-changed', fitWindows);

  updateTrayMenu();
  if (!testing) {
    silentUpdateTimer = setTimeout(() => {
      silentUpdateTimer = null;
      runUpdateCheck({ silent: true });
    }, 6000);
  }
  if (testing) {
    app.emit('pm:test', {
      get panelWin() { return panelWin; },
      ballWin, showPanel, collapsePanel, setBallVisible, checkHotkeyAvailability,
      setClipboard(mock) { clipboard = mock; },
      get ballVisible() { return ballVisible; },
      setWidth(w) { windowWidth = w; },
      getHeight: () => currentPanelHeight
    });
  }

  app.on('before-quit', () => {
    quitting = true;
    clearTimeout(panelTimer);
    panelTimer = null;
    clearTimeout(heightShrinkTimer);
    heightShrinkTimer = null;
    clearInterval(panelDragTimer);
    panelDragTimer = null;
    panelDrag = null;
    clearInterval(panelResizeTimer);
    panelResizeTimer = null;
    panelResize = null;
    clearInterval(ballDragTimer);
    ballDragTimer = null;
    ballDrag = null;
    clearTimeout(silentUpdateTimer);
    silentUpdateTimer = null;
    if (updateDownloadController) {
      updateDownloadController.abort();
      updateDownloadController = null;
    }
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
  app.on('activate', () => showPanel({ summon: true }));
}

/* ---------- 窗口 ---------- */

function pinOnTop(win) {
  if (!win || win.isDestroyed()) return;
  win.setAlwaysOnTop(true, 'screen-saver');
}

function ensurePanelWindow() {
  if (!panelWin || panelWin.isDestroyed()) {
    panelReady = false;
    createPanelWindow();
  }
}

function createPanelWindow() {
  panelWin = new BrowserWindow({
    width: windowWidth,
    height: BAR_WINDOW_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    icon: ICON_ICO,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      additionalArguments: ['--pm-panel'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  pinOnTop(panelWin);
  panelWin.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  panelWin.on('show', () => pinOnTop(panelWin));

  panelWin.on('blur', () => {
    if (panelDrag) finishPanelDrag();
    if (panelResize) finishPanelResize();
    pinOnTop(panelWin);
  });

  panelWin.on('minimize', () => {
    if (!quitting) {
      panelWin.restore();
      collapsePanel({ immediate: true });
    }
  });

  panelWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      collapsePanel();
    }
  });

  panelWin.on('closed', () => {
    panelWin = null;
  });

  panelWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  panelWin.webContents.on('will-navigate', (event) => event.preventDefault());
  panelWin.webContents.on('render-process-gone', (event, details) => {
    console.error('[PromptMaster] 面板渲染进程退出：', details.reason);
    if (quitting) return;
    panelReady = false;
    panelState = 'hidden';
    panelWin.destroy();
    showBall();
  });
}

function createBallWindow() {
  ballWin = new BrowserWindow({
    width: BALL_WIDTH,
    height: BALL_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      additionalArguments: ['--pm-ball'],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  ballWin.setPosition(ballPosition.x, ballPosition.y);
  pinOnTop(ballWin);
  ballWin.loadFile(path.join(__dirname, '..', 'renderer', 'ball.html'));

  ballWin.once('ready-to-show', () => {
    ballReady = true;
    if (initialShowDone) {
      if (panelState === 'hidden') showBall();
    } else maybeInitialShow();
  });

  ballWin.on('minimize', () => {
    if (!quitting) {
      ballWin.restore();
      if (ballVisible && panelState === 'hidden') ballWin.showInactive();
    }
  });

  ballWin.on('close', (event) => {
    if (!quitting) event.preventDefault();
  });

  ballWin.on('show', () => pinOnTop(ballWin));

  ballWin.on('blur', () => {
    if (ballDrag) finishBallDrag({ clicked: false });
    pinOnTop(ballWin);
  });

  ballWin.on('closed', () => {
    ballReady = false;
    ballWin = null;
  });

  ballWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ballWin.webContents.on('will-navigate', (event) => event.preventDefault());
}

function maybeInitialShow() {
  if (initialShowDone) return;
  if (ballVisible) {
    if (!ballReady) return;
    initialShowDone = true;
    showBall();
  } else {
    if (!panelReady) return;
    initialShowDone = true;
    showPanel();
  }
}

/* ---------- 显示 / 收起 ---------- */

function targetModeFor(options = {}) {
  if (options.settings) return 'panel';
  if (options.mode === 'bar' || options.mode === 'panel') return options.mode;
  return options.summon && preferPanel ? 'panel' : 'bar';
}

function showPanel(options = {}) {
  ensurePanelWindow();
  if (!panelWin || panelWin.isDestroyed()) return;
  if (!panelReady) {
    pendingPanelShow = { ...(pendingPanelShow || {}), ...options };
    return;
  }

  if (panelWin.isMinimized()) panelWin.restore();

  const mode = targetModeFor(options);

  if (panelWin.isVisible() && panelState !== 'collapsing') {
    if (options.settings) {
      if (mode !== panelMode) switchPanelMode(mode);
      sendNavSettings(!!options.focusUpdate);
    }
    panelWin.focus();
    return;
  }

  const token = ++panelToken;
  clearTimeout(panelTimer);
  panelTimer = null;
  clearTimeout(heightShrinkTimer);
  heightShrinkTimer = null;

  if (options.settings && currentPanelHeight < 260) {
    currentPanelHeight = DEFAULT_PANEL_HEIGHT;
  }

  const ball = getBallBounds();
  const target = boundsForMode(mode);
  panelAnchorRight = ball.x + BALL_WIDTH / 2 >= target.x + target.width / 2;

  panelMode = mode;
  panelState = 'opening';
  openedAt = Date.now();
  panelWin.setBounds(target);
  panelWin.webContents.send('app:mode', {
    mode,
    opening: true,
    anchorRight: panelAnchorRight,
    byPointer: !!options.byPointer,
    cursorInside: isCursorInSheet(target)
  });

  if (options.settings) sendNavSettings(!!options.focusUpdate);
  if (options.summon) panelWin.webContents.send('app:summon', { token });

  panelWin.show();
  pinOnTop(panelWin);
  panelWin.focus();
  hideBall();

  panelTimer = setTimeout(() => {
    if (token !== panelToken || !panelWin || panelWin.isDestroyed()) return;
    panelTimer = null;
    panelState = 'open';
    panelWin.webContents.send('app:settled', {
      cursorInside: isCursorInSheet(panelWin.getBounds())
    });
  }, 190);
}

function sendNavSettings(focusUpdate = false) {
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('app:nav', { view: 'settings', focusUpdate: !!focusUpdate });
  }
}

function switchPanelMode(mode, requestedHeight) {
  if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible() || panelState === 'collapsing') return;
  if (Number.isFinite(requestedHeight)) {
    currentPanelHeight = clampPanelHeight(requestedHeight);
  }
  if (mode === panelMode) {
    if (mode === 'panel' && Number.isFinite(requestedHeight)) {
      applyPanelHeight(currentPanelHeight, true);
    }
    return;
  }
  panelMode = mode;

  const token = ++panelToken;
  clearTimeout(panelTimer);
  panelTimer = null;
  clearTimeout(heightShrinkTimer);
  heightShrinkTimer = null;

  const current = panelWin.getBounds();

  if (mode === 'panel') {
    const height = currentPanelHeight;
    const pos = resolvePanelPosition(current.x, current.y, windowWidth, height);
    panelWin.setBounds({ x: pos.x, y: pos.y, width: windowWidth, height });
    panelState = 'open';
    panelWin.webContents.send('app:mode', { mode });
    return;
  }

  panelWin.webContents.send('app:mode', { mode });
  panelTimer = setTimeout(() => {
    if (token !== panelToken || !panelWin || panelWin.isDestroyed()) return;
    panelTimer = null;
    panelState = 'open';
    const now = panelWin.getBounds();
    const pos = resolvePanelPosition(now.x, now.y, windowWidth, BAR_WINDOW_HEIGHT);
    panelWin.setBounds({ x: pos.x, y: pos.y, width: windowWidth, height: BAR_WINDOW_HEIGHT });
  }, 175);
}

function applyPanelHeight(rawHeight, immediate = false) {
  if (!panelWin || panelWin.isDestroyed()) return;
  const nextHeight = panelMode === 'bar' ? BAR_WINDOW_HEIGHT : clampPanelHeight(rawHeight);
  if (panelMode === 'panel') currentPanelHeight = nextHeight;

  clearTimeout(heightShrinkTimer);
  heightShrinkTimer = null;

  if (!panelWin.isVisible() || panelState === 'collapsing' || panelResize) return;

  const current = panelWin.getBounds();
  if (Math.abs(current.height - nextHeight) < 1) return;

  const commit = () => {
    if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible() || panelState === 'collapsing') return;
    const now = panelWin.getBounds();
    const pos = resolvePanelPosition(now.x, now.y, windowWidth, nextHeight);
    panelWin.setBounds({ x: pos.x, y: pos.y, width: windowWidth, height: nextHeight });
  };

  if (immediate || nextHeight >= current.height) {
    commit();
  } else {
    heightShrinkTimer = setTimeout(() => {
      heightShrinkTimer = null;
      commit();
    }, 165);
  }
}

function collapsePanel(options = {}) {
  if (!panelWin || panelWin.isDestroyed()) return;
  if (options.auto) {
    if (!panelWin.isVisible() || panelState !== 'open') return;
    if (isCursorInSheet(panelWin.getBounds())) return;
  }
  if (!panelWin.isVisible()) {
    panelState = 'hidden';
    if (ballVisible) showBall();
    return;
  }
  if (panelState === 'collapsing' && !options.immediate) return;

  const token = ++panelToken;
  clearTimeout(panelTimer);
  panelTimer = null;
  clearTimeout(heightShrinkTimer);
  heightShrinkTimer = null;

  if (options.immediate) {
    panelState = 'hidden';
    panelWin.hide();
    if (ballVisible) {
      showBall();
      popBall();
    }
    return;
  }

  panelState = 'collapsing';
  panelWin.webContents.send('app:collapsing');
  panelTimer = setTimeout(() => {
    if (token !== panelToken || !panelWin || panelWin.isDestroyed()) return;
    panelTimer = null;
    panelState = 'hidden';
    panelWin.hide();
    if (ballVisible) {
      showBall();
      popBall();
    }
  }, 155);
}

function showBall() {
  if (!ballVisible || quitting) return;
  if (!ballWin || ballWin.isDestroyed()) return createBallWindow();
  if (!ballReady) return;
  if (ballWin.isMinimized()) ballWin.restore();
  ballWin.showInactive();
  pinOnTop(ballWin);
}

function hideBall() {
  if (ballWin && !ballWin.isDestroyed()) ballWin.hide();
}

function popBall() {
  if (ballWin && !ballWin.isDestroyed()) {
    ballWin.webContents.send('ball:pop');
  }
}

function togglePanel() {
  if (panelWin && !panelWin.isDestroyed() && panelWin.isVisible() && !panelWin.isMinimized() && panelState !== 'collapsing') {
    collapsePanel();
    return;
  }
  showPanel({ summon: true });
}

/* ---------- 窗口几何与动画 ---------- */

function fitWindows() {
  if (quitting) return;
  const ball = getBallBounds();
  ballPosition = resolveBallPosition(ball.x, ball.y);
  ballWin?.setPosition(ballPosition.x, ballPosition.y);
  if (panelWin?.isVisible() && !panelDrag && !panelResize) panelWin.setBounds(boundsForMode(panelMode));
}

function getBallBounds() {
  if (ballWin && !ballWin.isDestroyed()) {
    const bounds = ballWin.getBounds();
    return { x: bounds.x, y: bounds.y, width: BALL_WIDTH, height: BALL_HEIGHT };
  }
  return { ...ballPosition, width: BALL_WIDTH, height: BALL_HEIGHT };
}

function clampWidth(value) {
  return Math.round(clamp(Number.isFinite(value) ? value : DEFAULT_WINDOW_WIDTH, MIN_WINDOW_WIDTH, MAX_WINDOW_WIDTH));
}

function clampPanelHeight(value) {
  return Math.round(clamp(Number.isFinite(value) ? value : currentPanelHeight, MIN_PANEL_HEIGHT, MAX_PANEL_HEIGHT));
}

function heightForMode(mode) {
  return mode === 'panel' ? currentPanelHeight : BAR_WINDOW_HEIGHT;
}

function boundsForMode(mode) {
  const ball = getBallBounds();
  const display = screen.getDisplayMatching(ball);
  const area = display.workArea;
  const width = Math.min(windowWidth, Math.max(MIN_WINDOW_WIDTH, area.width - 16));
  const height = heightForMode(mode);
  const maxX = Math.max(area.x + 8, area.x + area.width - width - 8);
  const maxY = Math.max(area.y + 8, area.y + area.height - height - 8);

  let x = ball.x;
  if (ball.x + width > area.x + area.width - 8) {
    x = ball.x + BALL_WIDTH - width;
  }
  x = clamp(x, area.x + 8, maxX);

  let y = clamp(ball.y, area.y + 8, maxY);
  if (mode === 'panel' && y + height > area.y + area.height - 8) {
    y = clamp(ball.y + BALL_HEIGHT - height, area.y + 8, maxY);
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width,
    height
  };
}

function isPointInRect(point, rect) {
  return point.x >= rect.x
    && point.x <= rect.x + rect.width
    && point.y >= rect.y
    && point.y <= rect.y + rect.height;
}

function isCursorInSheet(bounds) {
  return isPointInRect(screen.getCursorScreenPoint(), {
    x: bounds.x + 10,
    y: bounds.y + 10,
    width: Math.max(0, bounds.width - 20),
    height: Math.max(0, bounds.height - 20)
  });
}

/* ---------- 悬浮球与面板位置 / 拖拽 ---------- */

function resolvePanelPosition(x, y, width, height) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(x + width / 2),
    y: Math.round(y + height / 2)
  });
  const area = display.workArea;
  const maxX = Math.max(area.x + 8, area.x + area.width - width - 8);
  const maxY = Math.max(area.y + 8, area.y + area.height - height - 8);
  return {
    x: Math.round(clamp(x, area.x + 8, maxX)),
    y: Math.round(clamp(y, area.y + 8, maxY))
  };
}

function startPanelDrag() {
  if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) return;
  clearInterval(panelDragTimer);
  panelDragTimer = null;

  const start = screen.getCursorScreenPoint();
  const bounds = panelWin.getBounds();
  panelDrag = { start, x: bounds.x, y: bounds.y, moved: false, startedAt: Date.now() };
  panelDragTimer = setInterval(tickPanelDrag, 16);
}

function tickPanelDrag() {
  if (!panelDrag || !panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) {
    clearInterval(panelDragTimer);
    panelDragTimer = null;
    return;
  }
  if (Date.now() - panelDrag.startedAt > 20000) {
    finishPanelDrag();
    return;
  }

  const point = screen.getCursorScreenPoint();
  const dx = point.x - panelDrag.start.x;
  const dy = point.y - panelDrag.start.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) panelDrag.moved = true;
  if (!panelDrag.moved) return;

  const height = heightForMode(panelMode);
  const pos = resolvePanelPosition(panelDrag.x + dx, panelDrag.y + dy, windowWidth, height);
  panelWin.setBounds({ x: pos.x, y: pos.y, width: windowWidth, height });
}

async function finishPanelDrag() {
  clearInterval(panelDragTimer);
  panelDragTimer = null;
  const drag = panelDrag;
  panelDrag = null;
  if (!drag || !drag.moved || !panelWin || panelWin.isDestroyed()) return;

  const bounds = panelWin.getBounds();
  const ballX = panelAnchorRight ? bounds.x + windowWidth - BALL_WIDTH : bounds.x;
  ballPosition = resolveBallPosition(ballX, bounds.y);
  ballWin?.setPosition(ballPosition.x, ballPosition.y);

  try {
    await settingsStore.save({ ballX: ballPosition.x, ballY: ballPosition.y });
  } catch (error) {
    console.error('[PromptMaster] 保存窗口位置失败：', error);
  }
}

function startPanelResize(edge) {
  if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) return;
  if (edge !== 'left' && edge !== 'right') return;
  clearInterval(panelResizeTimer);
  panelResizeTimer = null;
  clearTimeout(heightShrinkTimer);
  heightShrinkTimer = null;

  const start = screen.getCursorScreenPoint();
  const bounds = panelWin.getBounds();
  const display = screen.getDisplayMatching(bounds);
  panelResize = {
    edge,
    start,
    startX: bounds.x,
    startY: bounds.y,
    startWidth: windowWidth,
    rightEdge: bounds.x + windowWidth,
    area: display.workArea,
    moved: false,
    startedAt: Date.now()
  };
  panelResizeTimer = setInterval(tickPanelResize, 16);
}

function tickPanelResize() {
  if (!panelResize || !panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) {
    clearInterval(panelResizeTimer);
    panelResizeTimer = null;
    return;
  }
  if (Date.now() - panelResize.startedAt > 20000) {
    finishPanelResize();
    return;
  }

  const point = screen.getCursorScreenPoint();
  const dx = point.x - panelResize.start.x;
  if (Math.abs(dx) > 1) panelResize.moved = true;
  if (!panelResize.moved) return;

  const area = panelResize.area;
  let nextWidth;
  let nextX;

  if (panelResize.edge === 'right') {
    const maxW = Math.min(MAX_WINDOW_WIDTH, area.x + area.width - 8 - panelResize.startX);
    nextWidth = Math.round(clamp(panelResize.startWidth + dx, MIN_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, maxW)));
    nextX = panelResize.startX;
  } else {
    const maxW = Math.min(MAX_WINDOW_WIDTH, panelResize.rightEdge - (area.x + 8));
    nextWidth = Math.round(clamp(panelResize.startWidth - dx, MIN_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, maxW)));
    nextX = panelResize.rightEdge - nextWidth;
  }

  windowWidth = nextWidth;
  const height = heightForMode(panelMode);
  const pos = resolvePanelPosition(nextX, panelResize.startY, nextWidth, height);
  panelWin.setBounds({ x: pos.x, y: pos.y, width: nextWidth, height });
}

async function finishPanelResize() {
  clearInterval(panelResizeTimer);
  panelResizeTimer = null;
  const resize = panelResize;
  panelResize = null;
  if (!resize || !resize.moved || !panelWin || panelWin.isDestroyed()) return;

  const bounds = panelWin.getBounds();
  const ballX = panelAnchorRight ? bounds.x + windowWidth - BALL_WIDTH : bounds.x;
  ballPosition = resolveBallPosition(ballX, bounds.y);
  ballWin?.setPosition(ballPosition.x, ballPosition.y);

  try {
    await settingsStore.save({ panelWidth: windowWidth, ballX: ballPosition.x, ballY: ballPosition.y });
  } catch (error) {
    console.error('[PromptMaster] 保存窗口宽度失败：', error);
  }
}

function resolveBallPosition(x, y) {
  let area = screen.getPrimaryDisplay().workArea;
  let targetX = x;
  let targetY = y;

  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    targetX = area.x + area.width - BALL_WIDTH - 24;
    targetY = area.y + Math.round(area.height / 2 - BALL_HEIGHT / 2);
  } else {
    const display = screen.getDisplayNearestPoint({
      x: Math.round(targetX + BALL_WIDTH / 2),
      y: Math.round(targetY + BALL_HEIGHT / 2)
    });
    area = display.workArea;
  }

  return {
    x: Math.round(clamp(targetX, area.x, area.x + area.width - BALL_WIDTH)),
    y: Math.round(clamp(targetY, area.y, area.y + area.height - BALL_HEIGHT))
  };
}

function startBallDrag() {
  if (!ballWin || ballWin.isDestroyed()) return;
  clearInterval(ballDragTimer);
  ballDragTimer = null;

  const start = screen.getCursorScreenPoint();
  const [x, y] = ballWin.getPosition();
  ballDrag = { start, x, y, moved: false, startedAt: Date.now() };
  ballDragTimer = setInterval(tickBallDrag, 16);
}

function tickBallDrag() {
  if (!ballDrag || !ballWin || ballWin.isDestroyed()) {
    clearInterval(ballDragTimer);
    ballDragTimer = null;
    return;
  }
  if (Date.now() - ballDrag.startedAt > 15000) {
    finishBallDrag({ clicked: false });
    return;
  }

  const point = screen.getCursorScreenPoint();
  const dx = point.x - ballDrag.start.x;
  const dy = point.y - ballDrag.start.y;
  if (Math.abs(dx) + Math.abs(dy) > 8) ballDrag.moved = true;

  const position = resolveBallPosition(ballDrag.x + dx, ballDrag.y + dy);
  ballWin.setPosition(position.x, position.y);
}

async function finishBallDrag({ clicked }) {
  clearInterval(ballDragTimer);
  ballDragTimer = null;
  const drag = ballDrag;
  ballDrag = null;
  if (!drag) return;

  if (!drag.moved) {
    if (clicked) {
      const byPointer = isPointInRect(screen.getCursorScreenPoint(), getBallBounds());
      showPanel({ summon: true, byPointer });
    }
    return;
  }

  if (!ballWin || ballWin.isDestroyed()) return;
  const [x, y] = ballWin.getPosition();
  const position = ballPosition = resolveBallPosition(x, y);
  ballWin.setPosition(position.x, position.y);

  try {
    await settingsStore.save({ ballX: position.x, ballY: position.y });
  } catch (error) {
    console.error('[PromptMaster] 保存悬浮球位置失败：', error);
  }
}

/* ---------- 更新检查与下载 ---------- */

function publicUpdateState() {
  return {
    status: updateState.status,
    currentVersion: updateState.currentVersion,
    latestVersion: updateState.latestVersion,
    hasUpdate: updateState.hasUpdate,
    releaseUrl: updateState.releaseUrl,
    publishedAt: updateState.publishedAt,
    notes: updateState.notes,
    asset: updateState.asset ? { name: updateState.asset.name, size: updateState.asset.size } : null,
    hasChecksum: !!(updateState.checksumAsset || updateState.asset?.sha256),
    progress: updateState.progress ? { ...updateState.progress } : null,
    downloadedPath: updateState.downloadedPath,
    verified: updateState.verified,
    error: updateState.error
  };
}

function setUpdateState(patch) {
  const previous = updateMenuLabel();
  updateState = { ...updateState, ...patch };
  if (previous !== updateMenuLabel()) updateTrayMenu();
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('update:changed', publicUpdateState());
  }
}

async function runUpdateCheck({ silent = false } = {}) {
  if (updateState.status === 'downloading') return publicUpdateState();
  if (updateCheckPromise) {
    if (!silent && updateState.status !== 'checking') {
      setUpdateState({ status: 'checking', error: '' });
    }
    return updateCheckPromise;
  }

  if (!silent) {
    setUpdateState({ status: 'checking', error: '' });
  }

  updateCheckPromise = (async () => {
    const result = await checkForUpdates({ currentVersion: APP_VERSION });
    if (result.ok) {
      if (result.hasUpdate) {
        setUpdateState({
          status: 'available',
          latestVersion: result.latestVersion,
          hasUpdate: true,
          releaseUrl: result.releaseUrl,
          publishedAt: result.publishedAt,
          notes: result.notes,
          asset: result.asset,
          checksumAsset: result.checksumAsset,
          progress: null,
          downloadedPath: '',
          verified: false,
          error: ''
        });
      } else if (!silent) {
        setUpdateState({
          status: 'latest',
          latestVersion: result.latestVersion,
          hasUpdate: false,
          releaseUrl: result.releaseUrl,
          publishedAt: result.publishedAt,
          notes: '',
          asset: null,
          checksumAsset: null,
          progress: null,
          downloadedPath: '',
          verified: false,
          error: ''
        });
      }
    } else if (!silent) {
      setUpdateState({
        status: 'error',
        error: result.error || '检查更新失败'
      });
    }
    return publicUpdateState();
  })().finally(() => {
    updateCheckPromise = null;
  });

  return updateCheckPromise;
}

async function runUpdateDownload() {
  if (updateState.status === 'downloading') return publicUpdateState();
  if (updateState.status === 'downloaded' && updateState.downloadedPath) {
    shell.showItemInFolder(updateState.downloadedPath);
    return publicUpdateState();
  }
  if (!updateState.asset) {
    setUpdateState({ error: '当前版本暂无可下载安装包，请前往发布页查看' });
    return publicUpdateState();
  }

  const controller = new AbortController();
  updateDownloadController = controller;
  setUpdateState({
    status: 'downloading',
    error: '',
    progress: { received: 0, total: updateState.asset.size || 0, percent: 0, phase: 'downloading' }
  });

  try {
    const result = await downloadUpdate({
      asset: updateState.asset,
      checksumAsset: updateState.checksumAsset,
      currentVersion: APP_VERSION,
      downloadDir: app.getPath('downloads'),
      signal: controller.signal,
      onProgress: (progress) => {
        if (updateDownloadController === controller) {
          setUpdateState({ status: 'downloading', progress });
        }
      }
    });

    if (result.ok) {
      setUpdateState({
        status: 'downloaded',
        downloadedPath: result.filePath,
        verified: !!result.verified,
        progress: { received: result.size, total: result.size, percent: 100, phase: 'done' },
        error: ''
      });
      shell.showItemInFolder(result.filePath);
    } else {
      setUpdateState({
        status: 'available',
        progress: null,
        error: result.error || '下载失败'
      });
    }
  } finally {
    if (updateDownloadController === controller) {
      updateDownloadController = null;
    }
  }

  return publicUpdateState();
}

function openSettingsAndCheckUpdate() {
  showPanel({ settings: true, focusUpdate: true });
  if (updateState.status !== 'checking' && updateState.status !== 'downloading' && !updateState.hasUpdate) {
    runUpdateCheck({ silent: false });
  }
}

function updateMenuLabel() {
  return updateState.hasUpdate && updateState.latestVersion
    ? `检查更新（发现 v${updateState.latestVersion}）`
    : '检查更新';
}

/* ---------- 托盘与悬浮球显示 ---------- */

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON_ICO));
  tray.setToolTip('PromptMaster');
  tray.on('click', () => showPanel({ summon: true }));
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开', click: () => showPanel({ summon: true }) },
    { label: '设置', click: () => showPanel({ settings: true }) },
    { label: updateMenuLabel(), click: () => openSettingsAndCheckUpdate() },
    { type: 'separator' },
    {
      label: ballVisible ? '隐藏悬浮球' : '显示悬浮球',
      click: () => setBallVisible(!ballVisible)
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]));
}

async function setBallVisible(visible) {
  ballVisible = !!visible;
  try {
    await settingsStore.save({ ballVisible });
  } catch (error) {
    console.error('[PromptMaster] 保存悬浮球设置失败：', error);
  }
  applyBallVisibility();
}

function applyBallVisibility() {
  updateTrayMenu();
  if (!ballVisible) {
    hideBall();
  } else if (!panelWin || panelWin.isDestroyed() || !panelWin.isVisible()) {
    showBall();
  }
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('app:ball-visibility', { visible: ballVisible });
  }
}

/* ---------- 主题与开机自启 ---------- */

function getSystemTheme() {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function getResolvedTheme() {
  if (themePref === 'dark' || themePref === 'light') return themePref;
  return getSystemTheme();
}

function broadcastTheme() {
  const payload = { theme: getResolvedTheme(), systemTheme: getSystemTheme() };
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('app:theme', payload);
  }
  if (ballWin && !ballWin.isDestroyed()) {
    ballWin.webContents.send('app:theme', payload);
  }
}

/* ---------- IPC ---------- */

function handle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const ball = channel.startsWith('ball:') || (channel === 'app:meta' && event.sender === ballWin?.webContents);
    const win = ball ? ballWin : panelWin;
    const expected = pathToFileURL(path.join(__dirname, '..', 'renderer', ball ? 'ball.html' : 'index.html')).href;
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== expected) {
      throw new Error('无效的调用窗口');
    }
    return handler(event, ...args);
  });
}

function registerIpc() {
  // Deliver the first hotkey or tray action after the renderer has bound all listeners.
  handle('panel:ready', () => {
    panelReady = true;
    if (!pendingPanelShow) return maybeInitialShow();
    const options = pendingPanelShow;
    pendingPanelShow = null;
    initialShowDone = true;
    showPanel(options);
  });
  handle('app:meta', () => ({
    hotkeyOk,
    resolvedTheme: getResolvedTheme(),
    systemTheme: getSystemTheme(),
    version: APP_VERSION,
    update: publicUpdateState()
  }));

  handle('update:state', () => publicUpdateState());
  handle('update:check', () => runUpdateCheck({ silent: false }));
  handle('update:download', () => runUpdateDownload());
  handle('update:open-release', async () => {
    const url = isAllowedGithubUrl(updateState.releaseUrl) ? updateState.releaseUrl : RELEASES_PAGE_URL;
    await shell.openExternal(url);
    return { ok: true };
  });
  handle('update:reveal', () => {
    if (!updateState.downloadedPath) return { ok: false };
    shell.showItemInFolder(updateState.downloadedPath);
    return { ok: true };
  });

  handle('hotkey:check', (event, accelerator) => checkHotkeyAvailability(accelerator));

  handle('library:load', () => require('../library').getLibrary());

  let collection;
  handle('library:personal', (_, action) => {
    collection ||= require('./collection').createCollection(path.join(app.getPath('userData'), 'collection.json'));
    return collection(action);
  });
  handle('settings:load', async () => ({ ...publicSettings(await settingsStore.load()), loginWarning }));

  handle('settings:save', async (event, payload) => {
    const previous = await settingsStore.load();
    const next = sanitizeSettings(payload, previous);
    endpoint(next.baseUrl);
    if (next.openAtLogin && !app.isPackaged && !testing) return { ok: false, error: '请在正式版启用开机自启' };

    if (next.hotkey !== previous.hotkey || !hotkeyOk) {
      const valid = validateHotkeyCombo(next.hotkey);
      if (!valid.ok) return { ok: false, error: valid.error };
      if (!registerHotkey(next.hotkey)) {
        hotkeyOk = registerHotkey(previous.hotkey);
        return { ok: false, error: '快捷键已被其他程序占用，换一个组合再试' };
      }
      hotkeyOk = true;
    }

    let saved;
    const loginChanged = next.openAtLogin !== previous.openAtLogin || loginWarning;
    try {
      if (loginChanged) applyLogin(app, next.openAtLogin);
      saved = await settingsStore.save(next);
      loginWarning = '';
    } catch (e) {
      if (next.hotkey !== previous.hotkey) hotkeyOk = registerHotkey(previous.hotkey);
      if (loginChanged) {
        try { applyLogin(app, previous.openAtLogin); } catch (err) { loginWarning = err.message; }
      }
      return { ok: false, error: e.message };
    }
    ballVisible = saved.ballVisible !== false;
    themePref = saved.theme || 'system';
    broadcastTheme();
    applyBallVisibility();
    return { ok: true, settings: publicSettings(saved) };
  });

  handle('settings:test', async (event, payload) => {
    const previous = await settingsStore.load();
    const merged = sanitizeSettings(payload, previous);
    if (!merged.apiKey && !merged.clearKey) {
      if (endpoint(merged.baseUrl) !== endpoint(previous.baseUrl)) return { ok: false, error: '更换服务请重新填写密钥' };
      merged.apiKey = previous.apiKey;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const reply = await require('./api').testConnection({ settings: merged, signal: controller.signal });
      return { ok: true, reply };
    } catch (error) {
      const message = controller.signal.aborted ? '连接超时（45 秒）' : (error.message || '连接失败');
      return { ok: false, error: message };
    } finally {
      clearTimeout(timeout);
    }
  });

  registerRequests(handle);

  handle('clipboard:load', async (_, token) => {
    const valid = () => token === panelToken && panelWin?.isVisible() && panelState !== 'collapsing';
    if (!(await settingsStore.load()).autoLoadClipboard || !valid()) return '';
    try {
      const text = await clipboard.readText();
      return valid() ? text : '';
    } catch { return ''; }
  });

  handle('clipboard:writeAndCollapse', async (event, text) => {
    try {
      await clipboard.writeText(typeof text === 'string' ? text : '');
    } catch (error) {
      return { ok: false, error: error.message || '复制失败' };
    }
    collapsePanel();
    return { ok: true };
  });

  handle('panel:collapse', () => {
    if (Date.now() - openedAt < 220) return;
    collapsePanel();
  });

  handle('panel:auto-collapse', () => {
    collapsePanel({ auto: true });
  });

  handle('panel:expand', (event, height) => {
    switchPanelMode('panel', height);
  });

  handle('panel:bar', () => {
    switchPanelMode('bar');
  });

  handle('panel:height', (event, payload) => {
    const height = payload && payload.height;
    const immediate = !!(payload && payload.immediate);
    applyPanelHeight(height, immediate);
  });

  handle('ui:report', (event, payload) => {
    preferPanel = !!(payload && payload.preferPanel);
    if (payload && Number.isFinite(payload.panelHeight)) {
      currentPanelHeight = clampPanelHeight(payload.panelHeight);
    }
    return true;
  });

  handle('panel:drag-start', () => {
    startPanelDrag();
  });

  handle('panel:drag-end', async () => {
    await finishPanelDrag();
  });

  handle('panel:resize-start', (event, edge) => {
    startPanelResize(edge);
  });

  handle('panel:resize-end', async () => {
    await finishPanelResize();
  });

  handle('ball:open', () => showPanel({ summon: true }));
  handle('ball:drag-start', () => {
    startBallDrag();
  });

  handle('ball:drag-end', async (event, activate) => {
    await finishBallDrag({ clicked: activate !== false });
  });

  handle('ball:menu', () => {
    if (!ballWin || ballWin.isDestroyed()) return;
    const menu = Menu.buildFromTemplate([
      { label: '打开', click: () => showPanel({ summon: true }) },
      { label: '设置', click: () => showPanel({ settings: true }) },
      { label: updateMenuLabel(), click: () => openSettingsAndCheckUpdate() },
      { type: 'separator' },
      { label: '隐藏悬浮球', click: () => setBallVisible(false) },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() }
    ]);
    menu.popup({ window: ballWin });
  });
}

function sanitizeSettings(payload, previous) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const text = (value, fallback) => (typeof value === 'string' ? value.trim() : fallback);
  const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
  return {
    baseUrl: text(source.baseUrl, previous.baseUrl),
    apiKey: text(source.apiKey, ''),
    clearKey: source.clearKey === true,
    sessionOnly: source.sessionOnly === true,
    mode: ['fast', 'deep'].includes(source.mode) ? source.mode : previous.mode,
    model: text(source.model, previous.model),
    hotkey: text(source.hotkey, previous.hotkey),
    theme: ['system', 'light', 'dark'].includes(source.theme) ? source.theme : previous.theme,
    openAtLogin: flag(source.openAtLogin, previous.openAtLogin),
    autoLoadClipboard: flag(source.autoLoadClipboard, previous.autoLoadClipboard),
    ballVisible: flag(source.ballVisible, previous.ballVisible)
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

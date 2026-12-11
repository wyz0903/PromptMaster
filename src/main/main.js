'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  globalShortcut,
  ipcMain,
  clipboard,
  screen
} = require('electron');

const settingsStore = require('./settings');
const { optimizeDraft, testConnection, settingsReady } = require('./api');
const { getLibrary } = require('../library');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const ICON_ICO = path.join(PROJECT_ROOT, 'assets', 'icon.ico');

const DEFAULT_WINDOW_WIDTH = 444;
const MIN_WINDOW_WIDTH = 340;
const MAX_WINDOW_WIDTH = 960;
const BAR_WINDOW_HEIGHT = 68;
const DEFAULT_PANEL_HEIGHT = 298;
const MIN_PANEL_HEIGHT = 100;
const MAX_PANEL_HEIGHT = 420;
const BALL_WIDTH = 68;
const BALL_HEIGHT = 68;

let panelWin = null;
let ballWin = null;
let tray = null;
let quitting = false;
let active = null;
let hotkeyOk = true;
let currentHotkey = 'Alt+P';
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

app.setName('PromptMaster');
if (process.platform === 'win32') app.setAppUserModelId('io.promptmaster.app');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,CalculateNativeWinOcclusion');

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

  createBallWindow();
  placeBallAt(settings.ballX, settings.ballY);
  if (!ballVisible || process.env.PM_SMOKE) {
    ensurePanelWindow();
  }

  hotkeyOk = registerHotkey(settings.hotkey);
  if (!hotkeyOk) {
    console.warn('[PromptMaster] 全局快捷键注册失败：', settings.hotkey);
  }
  applyOpenAtLogin(!!settings.openAtLogin);
  nativeTheme.on('updated', broadcastTheme);

  updateTrayMenu();
  setupSmokeTest();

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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  pinOnTop(panelWin);
  panelWin.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  panelWin.once('ready-to-show', () => {
    panelReady = true;
    if (pendingPanelShow) {
      const options = pendingPanelShow;
      pendingPanelShow = null;
      initialShowDone = true;
      showPanel(options);
    } else {
      maybeInitialShow();
    }
  });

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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  pinOnTop(ballWin);
  ballWin.loadFile(path.join(__dirname, '..', 'renderer', 'ball.html'));

  ballWin.once('ready-to-show', () => {
    ballReady = true;
    maybeInitialShow();
    setImmediate(ensurePanelWindow);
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
      sendNavSettings();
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

  if (options.settings) sendNavSettings();
  if (options.summon) {
    clipboard.readText().catch(() => '').then((clipboardText) => {
      if (panelWin && !panelWin.isDestroyed() && panelWin.isVisible() && panelState !== 'collapsing') {
        panelWin.webContents.send('app:summon', { clipboardText });
      }
    });
  }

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

function sendNavSettings() {
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send('app:nav', { view: 'settings' });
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
  if (!ballWin || ballWin.isDestroyed() || !ballVisible) return;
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

function getBallBounds() {
  if (ballWin && !ballWin.isDestroyed()) {
    const bounds = ballWin.getBounds();
    return { x: bounds.x, y: bounds.y, width: BALL_WIDTH, height: BALL_HEIGHT };
  }
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: area.x + area.width - BALL_WIDTH - 24,
    y: area.y + Math.round(area.height / 2 - BALL_HEIGHT / 2),
    width: BALL_WIDTH,
    height: BALL_HEIGHT
  };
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
  const ballPos = resolveBallPosition(ballX, bounds.y);
  if (ballWin && !ballWin.isDestroyed()) {
    ballWin.setPosition(ballPos.x, ballPos.y);
  }

  try {
    await settingsStore.save({ ballX: ballPos.x, ballY: ballPos.y });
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
  const ballPos = resolveBallPosition(ballX, bounds.y);
  if (ballWin && !ballWin.isDestroyed()) {
    ballWin.setPosition(ballPos.x, ballPos.y);
  }

  try {
    await settingsStore.save({ panelWidth: windowWidth, ballX: ballPos.x, ballY: ballPos.y });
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

function placeBallAt(x, y) {
  if (!ballWin || ballWin.isDestroyed()) return;
  const position = resolveBallPosition(x, y);
  ballWin.setPosition(position.x, position.y);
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
  const position = resolveBallPosition(x, y);
  ballWin.setPosition(position.x, position.y);

  try {
    await settingsStore.save({ ballX: position.x, ballY: position.y });
  } catch (error) {
    console.error('[PromptMaster] 保存悬浮球位置失败：', error);
  }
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

function applyOpenAtLogin(enabled) {
  if (process.env.PM_SMOKE) return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled });
  } catch (error) {
    console.error('[PromptMaster] 设置开机自启失败：', error);
  }
}

/* ---------- 快捷键 ---------- */

const COMMON_CTRL_KEYS = new Set([
  'C', 'V', 'X', 'A', 'Z', 'Y', 'S', 'W', 'F', 'P', 'N', 'T', 'R', 'O',
  'Tab', 'Backspace', 'Delete', 'Enter', 'Space'
]);
const COMMON_ALT_KEYS = new Set(['F4', 'Tab', 'Space']);

function validateHotkeyCombo(accelerator) {
  const raw = String(accelerator || '').trim();
  if (!raw) return { ok: false, error: '快捷键不能为空' };

  const parts = raw.split('+').filter(Boolean);
  if (parts.length < 2) return { ok: false, error: '至少需要一个修饰键加一个主键' };

  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);

  if (mods.includes('Meta')) {
    return { ok: false, error: 'Win 键组合通常被系统保留，建议改用 Alt+字母' };
  }
  if (mods.length === 1 && mods[0] === 'Shift') {
    return { ok: false, error: '不能仅用 Shift 搭配按键，会影响正常打字' };
  }
  if (mods.length === 1 && mods[0] === 'Control' && COMMON_CTRL_KEYS.has(key)) {
    return { ok: false, error: '会拦截系统常用快捷键，建议改用 Alt+字母' };
  }
  if (mods.length === 1 && mods[0] === 'Alt' && COMMON_ALT_KEYS.has(key)) {
    return { ok: false, error: '与 Windows 系统快捷键冲突，请换一个组合' };
  }
  return { ok: true, keyCount: parts.length };
}

function checkHotkeyAvailability(accelerator) {
  const valid = validateHotkeyCombo(accelerator);
  if (!valid.ok) return valid;

  if (accelerator === currentHotkey && hotkeyOk) {
    return { ok: true, status: '当前正在使用' };
  }

  try {
    const ok = globalShortcut.register(accelerator, () => {});
    if (!ok) return { ok: false, error: '已被其他程序占用，请换一个组合' };
    globalShortcut.unregister(accelerator);
    return { ok: true, status: valid.keyCount === 2 ? '可用（两键快捷）' : '可用' };
  } catch (error) {
    return { ok: false, error: '快捷键格式不受支持' };
  }
}

function registerHotkey(accelerator) {
  globalShortcut.unregisterAll();
  if (!accelerator) {
    currentHotkey = '';
    return false;
  }
  try {
    const ok = globalShortcut.register(accelerator, () => togglePanel());
    if (ok) currentHotkey = accelerator;
    return ok;
  } catch (error) {
    console.error('[PromptMaster] 注册快捷键出错：', error);
    return false;
  }
}

/* ---------- IPC ---------- */

function registerIpc() {
  ipcMain.handle('app:meta', () => ({
    hotkeyOk,
    resolvedTheme: getResolvedTheme(),
    systemTheme: getSystemTheme()
  }));

  ipcMain.handle('hotkey:check', (event, accelerator) => checkHotkeyAvailability(accelerator));

  ipcMain.handle('library:load', () => getLibrary());

  ipcMain.handle('settings:load', () => settingsStore.load());

  ipcMain.handle('settings:save', async (event, payload) => {
    const previous = await settingsStore.load();
    const next = sanitizeSettings(payload, previous);

    if (next.hotkey !== previous.hotkey || !hotkeyOk) {
      const valid = validateHotkeyCombo(next.hotkey);
      if (!valid.ok) return { ok: false, error: valid.error };
      if (!registerHotkey(next.hotkey)) {
        hotkeyOk = registerHotkey(previous.hotkey);
        return { ok: false, error: '快捷键已被其他程序占用，换一个组合再试' };
      }
      hotkeyOk = true;
    }

    const saved = await settingsStore.save(next);
    ballVisible = saved.ballVisible !== false;
    themePref = saved.theme || 'system';
    applyOpenAtLogin(!!saved.openAtLogin);
    broadcastTheme();
    applyBallVisibility();
    return { ok: true, settings: saved };
  });

  ipcMain.handle('settings:test', async (event, payload) => {
    const merged = sanitizeSettings(payload, await settingsStore.load());
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const reply = await testConnection({ settings: merged, signal: controller.signal });
      return { ok: true, reply };
    } catch (error) {
      const message = controller.signal.aborted ? '连接超时（45 秒）' : (error.message || '连接失败');
      return { ok: false, error: message };
    } finally {
      clearTimeout(timeout);
    }
  });

  ipcMain.handle('opt:start', async (event, message) => {
    const token = message && message.token;
    const draft = message && message.draft;
    if (!token) return { ok: false, error: '内部错误：缺少请求标识' };

    const settings = await settingsStore.load();
    const missing = settingsReady(settings);
    if (missing.length) return { ok: false, error: `请先在设置里填写：${missing.join('、')}` };
    if (!String(draft || '').trim()) return { ok: false, error: '草稿是空的' };

    active?.controller.abort();

    const controller = new AbortController();
    let idleTimer = null;
    let timedOut = false;
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 120000);
    };
    armIdle();

    active = { token, controller };
    const sender = event.sender;
    const isCurrent = () => active && active.token === token;

    optimizeDraft({
      draft,
      settings,
      signal: controller.signal,
      onActivity: armIdle,
      onDelta: (text) => {
        if (isCurrent() && !sender.isDestroyed()) sender.send('opt:delta', { token, text });
      }
    })
      .then((full) => {
        if (isCurrent() && !sender.isDestroyed()) sender.send('opt:done', { token, text: full });
      })
      .catch((error) => {
        if (sender.isDestroyed()) return;
        if (timedOut) {
          sender.send('opt:error', { token, message: '等待接口响应超时' });
        } else if (controller.signal.aborted) {
          sender.send('opt:aborted', { token });
        } else {
          sender.send('opt:error', { token, message: error.message || '整理失败' });
        }
      })
      .finally(() => {
        clearTimeout(idleTimer);
        if (isCurrent()) active = null;
      });

    return { ok: true };
  });

  ipcMain.handle('opt:abort', () => {
    active?.controller.abort();
  });

  ipcMain.handle('clipboard:writeAndCollapse', async (event, text) => {
    try {
      await clipboard.writeText(typeof text === 'string' ? text : '');
    } catch (error) {
      return { ok: false, error: error.message || '复制失败' };
    }
    collapsePanel();
    return { ok: true };
  });

  ipcMain.handle('panel:collapse', () => {
    if (Date.now() - openedAt < 220) return;
    collapsePanel();
  });

  ipcMain.handle('panel:auto-collapse', () => {
    collapsePanel({ auto: true });
  });

  ipcMain.handle('panel:expand', (event, height) => {
    switchPanelMode('panel', height);
  });

  ipcMain.handle('panel:bar', () => {
    switchPanelMode('bar');
  });

  ipcMain.handle('panel:height', (event, payload) => {
    const height = payload && payload.height;
    const immediate = !!(payload && payload.immediate);
    applyPanelHeight(height, immediate);
  });

  ipcMain.handle('ui:report', (event, payload) => {
    preferPanel = !!(payload && payload.preferPanel);
    if (payload && Number.isFinite(payload.panelHeight)) {
      currentPanelHeight = clampPanelHeight(payload.panelHeight);
    }
    return true;
  });

  ipcMain.handle('panel:drag-start', () => {
    startPanelDrag();
  });

  ipcMain.handle('panel:drag-end', async () => {
    await finishPanelDrag();
  });

  ipcMain.handle('panel:resize-start', (event, edge) => {
    startPanelResize(edge);
  });

  ipcMain.handle('panel:resize-end', async () => {
    await finishPanelResize();
  });

  ipcMain.handle('ball:drag-start', () => {
    startBallDrag();
  });

  ipcMain.handle('ball:drag-end', async (event, activate) => {
    await finishBallDrag({ clicked: activate !== false });
  });

  ipcMain.handle('ball:menu', () => {
    if (!ballWin || ballWin.isDestroyed()) return;
    const menu = Menu.buildFromTemplate([
      { label: '打开', click: () => showPanel({ summon: true }) },
      { label: '设置', click: () => showPanel({ settings: true }) },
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
    apiKey: text(source.apiKey, previous.apiKey),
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

/* ---------- 自动化测试 ---------- */

function setupSmokeTest() {
  const target = process.env.PM_SMOKE;
  if (!target || !panelWin) return;

  panelWin.webContents.on('console-message', (details) => {
    const text = details && typeof details.message === 'string' ? details.message : '';
    if (text) console.log('[renderer]', text);
  });

  panelWin.webContents.once('did-finish-load', async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const state = (label) => {
      console.log(
        `[smoke] ${label}: panel=${!!panelWin && !panelWin.isDestroyed() && panelWin.isVisible()} ball=${
          !!ballWin && !ballWin.isDestroyed() && ballWin.isVisible()
        }`
      );
    };
    const clickBall = async () => {
      if (!ballWin || ballWin.isDestroyed()) return false;
      ballWin.webContents.sendInputEvent({ type: 'mouseDown', x: 34, y: 34, button: 'left', clickCount: 1 });
      await wait(55);
      ballWin.webContents.sendInputEvent({ type: 'mouseUp', x: 34, y: 34, button: 'left', clickCount: 1 });
      await wait(450);
      return !!panelWin && panelWin.isVisible();
    };
    const clipboardBackup = await clipboard.readText();

    try {
      await wait(600);
      console.log('[smoke] hotkey registered (Alt+F9):', globalShortcut.isRegistered('Alt+F9'));
      console.log('[smoke] hotkey check Ctrl+C:', JSON.stringify(checkHotkeyAvailability('Control+C')));
      console.log('[smoke] hotkey check Shift+A:', JSON.stringify(checkHotkeyAvailability('Shift+A')));
      console.log('[smoke] hotkey check Alt+Q:', JSON.stringify(checkHotkeyAvailability('Alt+Q')));
      await clipboard.writeText('PM-CLIPBOARD-SELF-TEST-中文');
      console.log('[smoke] clipboard self-test:', JSON.stringify(await clipboard.readText()));
      state('initial');

      if (process.env.PM_SMOKE_BALL && ballWin && !ballWin.isDestroyed()) {
        if (ballVisible) {
          ballWin.showInactive();
          await wait(200);
        }
        if (ballWin.isVisible()) {
          const ballImage = await ballWin.webContents.capturePage();
          fs.writeFileSync(path.resolve(process.env.PM_SMOKE_BALL), ballImage.toPNG());
          console.log('[smoke] ball screenshot saved:', path.resolve(process.env.PM_SMOKE_BALL));
        }
      }

      console.log('[smoke] ball click opens panel:', await clickBall());
      state('after ball click');
      console.log(
        '[smoke] mode after ball click:',
        await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode")
      );
      console.log('[smoke] bar bounds:', JSON.stringify(panelWin.getBounds()));

      const barShot = path.join(path.dirname(target), 'bar.png');
      const barImage = await panelWin.webContents.capturePage();
      fs.writeFileSync(barShot, barImage.toPNG());
      console.log('[smoke] bar screenshot saved:', barShot);

      await panelWin.webContents.executeJavaScript("document.getElementById('btn-collapse').click()");
      await wait(360);
      console.log(
        '[smoke] mode after manual expand:',
        await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode")
      );
      console.log('[smoke] manual panel bounds:', JSON.stringify(panelWin.getBounds()));
      fs.writeFileSync(path.join(path.dirname(target), 'panel-empty.png'), (await panelWin.webContents.capturePage()).toPNG());

      await panelWin.webContents.executeJavaScript("document.getElementById('btn-collapse').click()");
      await wait(320);
      console.log(
        '[smoke] shrink to bar stays open:',
        panelWin.isVisible(),
        'mode:',
        await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode"),
        'alwaysOnTop:',
        panelWin.isAlwaysOnTop(),
        ballWin.isAlwaysOnTop()
      );

      collapsePanel();
      await wait(320);
      state('after manual collapse');

      console.log('[smoke] ball reopens bar:', await clickBall());
      console.log(
        '[smoke] mode after reopen:',
        await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode"),
        'scrollTop:',
        await panelWin.webContents.executeJavaScript("document.getElementById('sheet').scrollTop")
      );
      const reopenShot = path.join(path.dirname(target), 'reopen-bar.png');
      fs.writeFileSync(reopenShot, (await panelWin.webContents.capturePage()).toPNG());
      console.log('[smoke] reopen bar screenshot saved:', reopenShot);

      panelWin.setPosition(24, 24);
      await panelWin.webContents.executeJavaScript(`(() => {
        const sheet = document.getElementById('sheet');
        sheet.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
        sheet.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
      })()`);
      await wait(500);
      console.log('[smoke] held open right after pointerleave:', panelWin.isVisible());
      await wait(2300);
      state('after hold expires auto-collapse');

      console.log('[smoke] ball reopens bar after auto-collapse:', await clickBall());

      await panelWin.webContents.executeJavaScript("document.getElementById('btn-library').click()");
      await wait(260);
      fs.writeFileSync(path.join(path.dirname(target), 'library.png'), (await panelWin.webContents.capturePage()).toPNG());
      await panelWin.webContents.executeJavaScript("document.querySelector('#library-items .lib-card').click()");
      await wait(160);
      console.log(
        '[smoke] library card inserted:',
        await panelWin.webContents.executeJavaScript("document.getElementById('draft').value.length > 0")
      );
      await panelWin.webContents.executeJavaScript("document.getElementById('btn-library').click()");
      await wait(160);

      await panelWin.webContents.executeJavaScript(`(() => {
        const draft = document.getElementById('draft');
        draft.value = '/审稿';
        draft.setSelectionRange(3, 3);
        draft.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait(200);
      const slashCount = await panelWin.webContents.executeJavaScript("document.querySelectorAll('#slash-menu .slash-item').length");
      await panelWin.webContents.executeJavaScript("document.querySelector('#slash-menu .slash-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))");
      await wait(160);
      console.log(
        '[smoke] slash matched:',
        slashCount,
        'inserted:',
        await panelWin.webContents.executeJavaScript("document.getElementById('draft').value.includes('审稿人')")
      );

      if (process.env.PM_SMOKE_ACTION === 'optimize') {
        await panelWin.webContents.executeJavaScript(`(() => {
          const draft = document.getElementById('draft');
          draft.value = '我在写一个批量处理 CSV 的脚本，想让它读入文件后按地区汇总，并输出一份带表头的报表，但现在的代码遇到空行就报错，帮我整理成可以直接交给执行代理的提示。';
          draft.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await wait(360);
        console.log(
          '[smoke] mode after 3-line overflow:',
          await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode"),
          'compact 3-line bounds:',
          JSON.stringify(panelWin.getBounds())
        );

        const panelShot = path.join(path.dirname(target), 'panel.png');
        const panelImage = await panelWin.webContents.capturePage();
        fs.writeFileSync(panelShot, panelImage.toPNG());
        console.log('[smoke] panel screenshot saved:', panelShot);

        const b0 = panelWin.getBounds();
        windowWidth = 560;
        panelWin.setBounds({ x: b0.x - 116, y: b0.y, width: 560, height: b0.height });
        await wait(240);
        console.log('[smoke] wider 560px reflowed bounds:', JSON.stringify(panelWin.getBounds()));
        windowWidth = DEFAULT_WINDOW_WIDTH;
        panelWin.setBounds({ x: b0.x, y: b0.y, width: DEFAULT_WINDOW_WIDTH, height: currentPanelHeight });
        await wait(240);

        await panelWin.webContents.executeJavaScript(`(() => {
          const draft = document.getElementById('draft');
          draft.value = Array.from({ length: 14 }, (_, i) => '第 ' + (i + 1) + ' 行测试内容：超过最大行数限制后固定高度并切换为滚动视窗').join('\\n');
          draft.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await wait(260);
        console.log(
          '[smoke] 14-line capped bounds:',
          JSON.stringify(panelWin.getBounds()),
          'scrollable:',
          await panelWin.webContents.executeJavaScript("document.getElementById('draft').classList.contains('is-scrollable')")
        );
        const scrollShot = path.join(path.dirname(target), 'panel-scroll.png');
        fs.writeFileSync(scrollShot, (await panelWin.webContents.capturePage()).toPNG());

        await panelWin.webContents.executeJavaScript(`(() => {
          const draft = document.getElementById('draft');
          draft.value = '我在写一个批量处理 CSV 的脚本，想让它读入文件后按地区汇总，并输出一份带表头的报表，但现在的代码遇到空行就报错，帮我整理成可以直接交给执行代理的提示。';
          draft.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await wait(240);

        await panelWin.webContents.executeJavaScript("document.getElementById('btn-primary').click()");
      }

      await wait(Number(process.env.PM_SMOKE_DELAY || 2600));

      const image = await panelWin.webContents.capturePage();
      fs.writeFileSync(path.resolve(target), image.toPNG());
      console.log('[smoke] screenshot saved:', path.resolve(target));

      if (process.env.PM_SMOKE_ACTION === 'optimize') {
        await panelWin.webContents.executeJavaScript("document.getElementById('btn-suggest').click()");
        await wait(240);
        await panelWin.webContents.executeJavaScript("document.querySelector('.suggest-item').click()");
        await wait(240);
        fs.writeFileSync(path.join(path.dirname(target), 'suggest-reply.png'), (await panelWin.webContents.capturePage()).toPNG());
        await panelWin.webContents.executeJavaScript(`(() => {
          const input = document.getElementById('suggest-input');
          input.value = 'TypeError: Cannot read properties of undefined';
          document.getElementById('btn-suggest-apply').click();
        })()`);
        await wait(1200);
        const draftAfterFill = await panelWin.webContents.executeJavaScript("document.getElementById('draft').value");
        console.log('[smoke] suggestion filled into draft:', draftAfterFill.includes('补充（'));

        const resultText = await panelWin.webContents.executeJavaScript(
          "document.getElementById('result').value"
        );
        console.log('[smoke] result length:', String(resultText || '').length);

        await panelWin.webContents.executeJavaScript("document.getElementById('btn-primary').click()");
        await wait(400);
        state('after copy');
        const copied = await clipboard.readText();
        console.log(
          '[smoke] copy collapsed:',
          !panelWin.isVisible(),
          'clipboard matches:',
          copied.trim() === String(resultText || '').trim()
        );

        console.log('[smoke] ball reopens panel:', await clickBall());
        await panelWin.webContents.executeJavaScript("document.getElementById('btn-collapse').click()");
        await wait(350);
        state('after collapse');

        await setBallVisible(false);
        await wait(150);
        state('after ball hidden');
        await setBallVisible(true);
        await wait(150);
        state('after ball shown');
        collapsePanel();
        await wait(200);
        state('after collapse with setting restored');

        showPanel({ settings: true });
        await wait(450);
        await panelWin.webContents.executeJavaScript("document.getElementById('btn-test').click()");
        await wait(600);
        console.log(
          '[smoke] test status:',
          JSON.stringify(
            await panelWin.webContents.executeJavaScript(
              "document.getElementById('test-status').textContent"
            )
          )
        );
        const settingsShot = path.join(path.dirname(target), 'settings.png');
        const settingsImage = await panelWin.webContents.capturePage();
        fs.writeFileSync(settingsShot, settingsImage.toPNG());
        console.log('[smoke] settings bounds (collapsed advanced):', JSON.stringify(panelWin.getBounds()), 'saved:', settingsShot);

        await panelWin.webContents.executeJavaScript("document.getElementById('btn-advanced').click()");
        await wait(200);
        console.log('[smoke] settings bounds (expanded advanced):', JSON.stringify(panelWin.getBounds()));
        await panelWin.webContents.executeJavaScript("document.getElementById('btn-advanced').click()");
        await wait(180);

        await panelWin.webContents.executeJavaScript("document.querySelector('#theme-group [data-theme=\"dark\"]').click()");
        await wait(180);
        fs.writeFileSync(path.join(path.dirname(target), 'settings-dark.png'), (await panelWin.webContents.capturePage()).toPNG());
        await panelWin.webContents.executeJavaScript("document.querySelector('#theme-group [data-theme=\"light\"]').click()");
        await wait(120);

        await panelWin.webContents.executeJavaScript("document.getElementById('btn-primary').click()");
        await wait(500);
        console.log(
          '[smoke] save error:',
          JSON.stringify(
            await panelWin.webContents.executeJavaScript(
              "document.getElementById('save-error').textContent"
            )
          )
        );

        await panelWin.webContents.executeJavaScript("document.getElementById('btn-new').click()");
        await wait(360);
        console.log(
          '[smoke] mode after new task:',
          await panelWin.webContents.executeJavaScript("document.getElementById('sheet').dataset.mode")
        );
        console.log('[smoke] new task bounds:', JSON.stringify(panelWin.getBounds()));
      }
    } catch (error) {
      console.error('[smoke] failed:', error);
    } finally {
      await clipboard.writeText(clipboardBackup).catch((error) => console.error('[smoke] clipboard restore failed:', error));
      app.quit();
    }
  });
}

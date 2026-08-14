import { app, BrowserWindow, shell } from 'electron';
import { spawn, ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';

// Post-Phase-9 architecture: the Electron main process spawns the DSH
// runtime instead of the old bridge process. The DSH runtime hosts the
// web-transport plugin, which opens the same /ws port (7173) the web
// front-end has always talked to. Nothing in apps/web changes.
//
// DEV mode still expects the user to run `pnpm dev` at the repo root,
// which drives the DSH runtime + vite dev server in parallel. Production
// bundles run the runtime as a child of Electron main.

const DEV = process.env.GH_DEV === '1';
const WEB_DEV_URL = 'http://localhost:5173';
const DSH_PORT = process.env.HARNESS_PORT ?? '7173';

let runtimeProc: ChildProcess | null = null;
let win: BrowserWindow | null = null;

function startRuntime() {
  if (DEV) {
    // Dev leaves the runtime to the outer shell (`pnpm dev`).
    return;
  }
  // apps/desktop/src/main.ts → dist/main.js; runtime sits at
  // apps/dsh-runtime relative to the desktop app.
  const runtimeDir = resolve(__dirname, '..', '..', 'dsh-runtime');
  const dshBin = require.resolve('@deepseek-ai/dsh/lib/bin.js', {
    paths: [runtimeDir],
  });
  runtimeProc = spawn(
    process.execPath,
    [dshBin, '--profile', 'game-harness', runtimeDir],
    {
      cwd: runtimeDir,
      env: {
        ...process.env,
        PORT: DSH_PORT,
      },
      stdio: 'inherit',
    },
  );
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#0e0f1a',
    title: 'Game Harness',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (DEV) {
    await win.loadURL(WEB_DEV_URL);
  } else {
    await win.loadFile(join(__dirname, '..', '..', 'web', 'dist', 'index.html'));
  }
}

app.whenReady().then(async () => {
  startRuntime();
  await createWindow();
});

app.on('window-all-closed', () => {
  if (runtimeProc) runtimeProc.kill();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

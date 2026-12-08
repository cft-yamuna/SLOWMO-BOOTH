import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireBackend = createRequire(new URL('../backend/package.json', import.meta.url));
const workDir = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'SlowMoBooth', 'GoPro');
const python = path.join(workDir, 'venv', 'Scripts', 'python.exe');
let helper;

function run(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: root, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${program} exited with code ${code}.`)));
  });
}

async function request(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function settings() {
  try {
    const dotenv = requireBackend('dotenv');
    return dotenv.parse(await readFile(path.join(root, 'backend', '.env')));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function ensurePythonSdk() {
  await mkdir(workDir, { recursive: true });
  if (!existsSync(python)) {
    console.log('Preparing Python 3.12 for automatic GoPro pairing...');
    try {
      await run('py', ['-3.12', '-m', 'venv', path.join(workDir, 'venv')]);
    } catch {
      throw new Error('Python 3.12 is required for automatic GoPro pairing. Run setup.bat, then reopen this launcher.');
    }
  }
  try {
    await run(python, ['-c', 'import open_gopro'], { stdio: 'ignore' });
  } catch {
    console.log('Installing the Open GoPro Python SDK (first run only)...');
    await run(python, ['-m', 'pip', 'install', 'open-gopro']);
  }
}

async function connectGoPro(cameraStateUrl) {
  await ensurePythonSdk();
  console.log('Finding the GoPro over Bluetooth and connecting to its Wi-Fi...');
  console.log('Keep the camera awake with Pair Device open for the first pairing.');

  helper = spawn(python, ['-u', path.join(root, 'scripts', 'gopro-wifi.py')], {
    cwd: workDir,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  let spawnError;
  helper.on('error', (error) => { spawnError = error; });
  helper.stdin.on('error', () => undefined);
  const progress = createInterface({ input: helper.stdout });
  let bluetoothConnected = false;
  let sdkConnected = false;
  let helperAlreadyRunning = false;
  progress.on('line', (line) => {
    if (line === 'HELPER_ALREADY_RUNNING') helperAlreadyRunning = true;
    if (line === 'GOPRO_CONNECTED') sdkConnected = true;
    if (line === 'BLUETOOTH_CONNECTED' && !bluetoothConnected) {
      bluetoothConnected = true;
      console.log('Bluetooth connected. Waiting for the GoPro Wi-Fi network...');
    }
  });

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (helperAlreadyRunning) throw new Error('Another GoPro launcher is already connecting. Close it before retrying.');
    if (spawnError || helper.exitCode !== null || helper.signalCode !== null) {
      throw new Error('GoPro helper exited. Check the message above, turn on Bluetooth, and open Pair Device on the camera.');
    }
    if (sdkConnected && await request(cameraStateUrl)) {
      console.log('GoPro Wi-Fi is connected.');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(bluetoothConnected
    ? 'Bluetooth connected, but GoPro Wi-Fi did not respond. Keep the camera awake and retry.'
    : 'Bluetooth pairing did not finish. Open Pair Device on the camera and retry.');
}

function closeHelper() {
  if (!helper || helper.exitCode !== null || helper.signalCode !== null || helper.stdin.writableEnded) return;
  helper.stdin.end('\n');
  const timer = setTimeout(() => helper.kill(), 8000);
  timer.unref();
  helper.once('close', () => clearTimeout(timer));
}

async function launch() {
  const envSettings = await settings();
  const host = process.env.GOPRO_HOST || envSettings.GOPRO_HOST || '10.5.5.9';
  const port = process.env.PORT || envSettings.PORT || '4000';
  if (await request(`http://localhost:${port}/api/health`)) {
    throw new Error('The booth is already running. Close it before starting GoPro mode.');
  }

  const cameraStateUrl = `http://${host}:8080/gopro/camera/state`;
  await connectGoPro(cameraStateUrl);

  console.log('Starting SlowMo Booth in GoPro mode...');
  console.log('Laptop: http://localhost:5173/');
  console.log('Tablet: use the laptop network address with /tab');
  await run('cmd.exe', ['/d', '/c', 'npm.cmd', 'run', 'dev'], {
    env: { ...process.env, CAPTURE_INPUT_FORMAT: 'gopro', CAPTURE_DEVICE: 'GoPro Wi-Fi' },
  });
}

process.once('SIGINT', closeHelper);
process.once('SIGTERM', closeHelper);
try {
  await launch();
} catch (error) {
  console.error(`[GoPro Wi-Fi] ${error.message}`);
  process.exitCode = 1;
} finally {
  closeHelper();
}

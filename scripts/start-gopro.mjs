import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireBackend = createRequire(new URL('../backend/package.json', import.meta.url));
const workDir = path.join(process.env.LOCALAPPDATA || process.env.TEMP, 'SlowMoBooth', 'GoPro');
const python = path.join(workDir, 'venv', 'Scripts', 'python.exe');
const frontendPort = 5173;
const frontendUrl = `http://localhost:${frontendPort}/`;
let helper;

function run(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: root, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${program} exited with code ${code}.`)));
  });
}

async function ensureNodeDependencies() {
  for (const [directory, command] of [['.', 'concurrently'], ['backend', 'tsx'], ['frontend', 'vite']]) {
    const executable = path.join(root, directory, 'node_modules', '.bin', `${command}.cmd`);
    if (existsSync(executable)) continue;

    console.log(`Installing missing Node.js dependencies for ${directory === '.' ? 'the booth launcher' : directory}...`);
    await run('cmd.exe', ['/d', '/c', 'npm.cmd', 'ci', '--include=dev'], {
      cwd: path.join(root, directory),
    });
  }
}

function printBrowserLinks(cameraHost) {
  console.log(`\nOpen on this PC: ${frontendUrl}`);

  let foundLanAddress = false;
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const { address, family, internal, cidr } of addresses) {
      if (family !== 'IPv4' || internal || address.startsWith('169.254.')) continue;

      if (cidr && isIPv4(cameraHost)) {
        const subnet = new BlockList();
        subnet.addSubnet(address, Number(cidr.split('/')[1]));
        if (subnet.check(cameraHost)) continue;
      }

      foundLanAddress = true;
      console.log(`\nOn the same network (${name}):`);
      console.log(`  Open the booth display: http://${address}:${frontendPort}/`);
      console.log(`  Open tablet registration: http://${address}:${frontendPort}/tab`);
    }
  }

  if (!foundLanAddress) {
    console.log('Connect this PC and the tablet to a shared network to use tablet registration.');
  }
  console.log();
}

async function request(url, read = (response) => response.text()) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok ? await read(response) : null;
  } catch {
    return null;
  }
}

async function boothFrontendIsReady() {
  const html = await request(frontendUrl);
  return html?.includes('<title>SlowMo Booth</title>') && html.includes('id="root"');
}

function readBackendHealth(url) {
  return request(url, (response) => response.json());
}

async function openBooth(cameraHost) {
  printBrowserLinks(cameraHost);
  try {
    await run('cmd.exe', ['/d', '/c', 'start', frontendUrl]);
  } catch (error) {
    console.warn(`Could not open the browser automatically. Open ${frontendUrl} in your browser. ${error.message}`);
  }
}

async function openWhenReady(cameraHost, healthUrl, servicesRunning) {
  const deadline = Date.now() + 30_000;
  while (servicesRunning() && Date.now() < deadline) {
    const [frontendReady, health] = await Promise.all([boothFrontendIsReady(), readBackendHealth(healthUrl)]);
    if (frontendReady && health?.ok && health.capture?.inputFormat === 'gopro' && servicesRunning()) {
      await openBooth(cameraHost);
      return;
    }
    await delay(500);
  }
  if (servicesRunning()) {
    printBrowserLinks(cameraHost);
    console.warn('The booth did not become ready in time. Check the frontend and backend messages above.');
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
    await delay(1000);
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
  await ensureNodeDependencies();
  const envSettings = await settings();
  const host = process.env.GOPRO_HOST || envSettings.GOPRO_HOST || '10.5.5.9';
  const port = process.env.PORT || envSettings.PORT || '4000';
  const healthUrl = `http://localhost:${port}/api/health`;
  const [health, frontendReady] = await Promise.all([readBackendHealth(healthUrl), boothFrontendIsReady()]);
  const backendReady = health?.ok === true;
  if (backendReady && health.capture?.inputFormat !== 'gopro') {
    throw new Error('The booth backend is running in another capture mode. Close it before starting GoPro mode.');
  }

  if (backendReady && frontendReady) {
    await openBooth(host);
    return;
  }

  let devArgs;
  if (backendReady) {
    console.log('GoPro backend is already running. Starting the booth frontend...');
    devArgs = ['dev:frontend', '--', '--strictPort'];
  } else {
    await connectGoPro(`http://${host}:8080/gopro/camera/state`);
    console.log('Starting SlowMo Booth in GoPro mode...');
    devArgs = [frontendReady ? 'dev:backend' : 'dev:gopro'];
  }

  let servicesRunning = true;
  const completion = run('cmd.exe', ['/d', '/c', 'npm.cmd', 'run', ...devArgs], {
    env: { ...process.env, CAPTURE_INPUT_FORMAT: 'gopro', CAPTURE_DEVICE: 'GoPro Wi-Fi' },
  }).finally(() => {
    servicesRunning = false;
  });
  await Promise.all([completion, openWhenReady(host, healthUrl, () => servicesRunning)]);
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

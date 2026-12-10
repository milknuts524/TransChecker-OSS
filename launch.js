import { hasStoredStaff } from './staff-store.js';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { staffFile } from './staff.js';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) {
    throw new Error(`準備に失敗しました。上に表示された内容を確認してください。`, { cause: result.error });
  }
}

function openBrowser(url) {
  const [command, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const browser = spawn(command, args, { stdio: 'ignore' });
  const manual = () => console.log(`ブラウザで開いてください → ${url}`);
  browser.on('error', manual);
  browser.on('exit', code => { if (code) manual(); });
}

try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error('Node.js 22.13以降をインストールしてから、起動ファイルを開き直してください。');
  }

  const configPath = 'data/server.json';
  if (existsSync(configPath)) {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    for (const [key, variable] of Object.entries({
      host: 'TRANS_HOST', port: 'PORT', cert: 'TRANS_TLS_CERT', key: 'TRANS_TLS_KEY',
    })) {
      if (Object.hasOwn(config, key)) process.env[variable] = String(config[key]);
    }
  }

  if (!['node_modules/jsqr/dist/jsQR.js', 'node_modules/qrcode-generator/qrcode.js'].every(existsSync)) {
    console.log('初回に必要なライブラリを取得します。インターネット接続が必要です。');
    if (process.platform === 'win32') {
      run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'npm ci']);
    } else {
      run('npm', ['ci']);
    }
  }

  if (!hasStoredStaff() && !existsSync(staffFile)) run(process.execPath, ['setup-staff.js']);

  const { server } = await import('./server.js');
  if (!server.listening) await once(server, 'listening');
  const { address, port } = server.address();
  const host = process.env.TRANS_HOST ?? address;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  const url = `${process.env.TRANS_TLS_CERT ? 'https' : 'http'}://${urlHost}:${port}/?view=summary`;
  console.log(`管理画面画面 ${url}`);
  console.log('運用中はこのウィンドウを開いたままにしてください。停止は Ctrl+C です。');
  openBrowser(url);
} catch (error) {
  console.error(error.code === 'EADDRINUSE'
    ? '指定したポートは使用中です。先に起動したTransCheckerを確認してください。'
    : `起動できませんでした。 ${error.message}`);
  process.exitCode = 1;
}

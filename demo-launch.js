import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import { digest } from './staff.js';
import { demoAccounts, demoCode, seedDemo } from './demo/seed.js';

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(root);
const data = join(root, 'demo-data');
let initializer;
async function stopInitializer() {
  if (initializer && initializer.exitCode === null && initializer.signalCode === null) {
    const stopped = once(initializer, 'exit'); initializer.kill(); await stopped;
  }
}
try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('Node.js 22.13以降が必要です');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const marker = join(data, 'demo-state.json'), database = join(data, 'training.sqlite'), staff = join(data, 'staff.json');
  const env = { ...process.env, TRANS_DB: database, TRANS_STAFF_FILE: staff, TRANS_DEMO: '1',
    TRANS_DEMO_STATE: marker, TRANS_HOST: '127.0.0.1', PORT: '0', TRANS_TLS_CERT: '', TRANS_TLS_KEY: '' };
  if (!existsSync(marker)) {
    if (existsSync(database) || existsSync(staff)) throw new Error('デモ初期化が未完了です。新しいフォルダへ再解凍して起動してください（既存データは消していません）');
    writeFileSync(staff, JSON.stringify(demoAccounts.map(account => ({ ...account, hash: digest(demoCode) }))), { flag: 'wx', mode: 0o600 });
    initializer = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = ''; initializer.stderr.on('data', chunk => errors += chunk);
    const lines = createInterface({ input: initializer.stdout });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('デモ初期化の起動がタイムアウトしました')), 10000);
      initializer.once('error', error => { clearTimeout(timer); reject(error); });
      initializer.once('exit', () => { clearTimeout(timer); reject(new Error('デモ初期化を開始できません: ' + errors)); });
      lines.on('line', line => { const match = line.match(/^TransChecker: (http:\/\/127\.0\.0\.1:\d+)$/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    });
    const state = await seedDemo(base);
    await stopInitializer();
    writeFileSync(marker, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 });
  }
  const state = JSON.parse(readFileSync(marker, 'utf8'));
  if (!state.demo || state.version !== 1 || !existsSync(database) || !existsSync(staff)) throw new Error('デモの保存情報を確認してください');
  const check = new DatabaseSync(database, { readOnly: true });
  try {
    if (!check.prepare("SELECT 1 FROM sqlite_schema WHERE name='staff_registry'").get()
      || !check.prepare('SELECT 1 FROM staff_registry WHERE id=1').get()) throw new Error('初期化済みのデモDBではありません');
  } finally { check.close(); }
  const config = existsSync('demo.config.json') ? JSON.parse(readFileSync('demo.config.json', 'utf8')) : {};
  const portArgument = process.argv.find(arg => arg.startsWith('--port='));
  Object.assign(process.env, env, { TRANS_HOST: config.host ?? '127.0.0.1', PORT: String(portArgument ? Number(portArgument.slice(7)) : config.port ?? 3300),
    TRANS_TLS_CERT: config.cert ? resolve(root, config.cert) : '', TRANS_TLS_KEY: config.key ? resolve(root, config.key) : '' });
  const { server } = await import('./server.js');
  server.on('error', error => { console.error(`デモを起動できません: ${error.message}`); process.exitCode = 1; });
  if (!server.listening) await once(server, 'listening');
  const host = process.env.TRANS_HOST, urlHost = host.includes(':') ? `[${host}]` : host;
  const url = `${config.cert ? 'https' : 'http'}://${urlHost}:${server.address().port}/demo`;
  console.log(`デモ案内: ${url}`);
  console.log('架空データ専用です。終了はCtrl+C。次回も記録を保持します。初期状態へ戻す場合は新しいフォルダへ再解凍してください。');
  if (!process.argv.includes('--no-open')) {
    const [command, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    const browser = spawn(command, args, { stdio: 'ignore' }); browser.on('error', () => console.log(url));
  }
} catch (error) {
  await stopInitializer(); console.error(`デモを起動できません: ${error.message}`); process.exitCode = 1;
}

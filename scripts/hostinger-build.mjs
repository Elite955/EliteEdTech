#!/usr/bin/env node
// Builds the API dependencies and the four Vite frontends for the single-domain
// Hostinger deployment. Run from the repository root (`npm run build`).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const portals = [
  { name: 'home', base: '/' },
  { name: 'student', base: '/student/' },
  { name: 'teacher', base: '/teacher/' },
  { name: 'admin', base: '/admin/' },
];

function run(args, cwd, extraEnv = {}) {
  console.log(`\n$ ${npm} ${args.join(' ')}  (${path.relative(root, cwd) || '.'})`);
  execFileSync(npm, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
}

function install(appName) {
  run(['ci', '--include=dev', '--no-audit', '--no-fund'], path.join(root, appName));
}

function buildPortal({ name, base }) {
  run(['run', 'build', '--', `--base=${base}`], path.join(root, name), {
    // Same-origin Hostinger deployment: leave the API and socket URLs empty so
    // the clients use relative /api and the current origin.
    VITE_API_URL: '',
    VITE_SOCKET_URL: '',
    VITE_STUDENT_PORTAL_URL: '/student/',
    VITE_TEACHER_PORTAL_URL: '/teacher/',
    VITE_ADMIN_PORTAL_URL: '/admin/',
    NODE_ENV: 'production',
  });
}

console.log('Building ELITE for Hostinger (single domain, subfolder portals)');

install('backend');
for (const portal of portals) {
  install(portal.name);
  buildPortal(portal);
}

if (process.env.DATABASE_URL && process.env.SKIP_DB_MIGRATE !== 'true') {
  run(['run', 'db:migrate'], path.join(root, 'backend'));
} else {
  console.log('\nSkipping database migration (set DATABASE_URL, or leave SKIP_DB_MIGRATE unset).');
}

for (const { name } of portals) {
  const index = path.join(root, name, 'dist', 'index.html');
  if (!existsSync(index)) {
    throw new Error(`Build finished without ${index}`);
  }
}

console.log('\nHostinger build complete:');
console.log('  /            -> home/dist');
console.log('  /student/    -> student/dist');
console.log('  /teacher/    -> teacher/dist');
console.log('  /admin/      -> admin/dist');
console.log('  /api, /socket.io -> backend');

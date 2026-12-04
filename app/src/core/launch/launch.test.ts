import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { launchProfile, startCommand, type App, type Start, type StartContext } from './launch.ts';
import { CLONES, repoOf } from '../kinds/testing/repo.ts';

const api: App = {
  kind: 'dotnet',
  project: 'src/Api',
  launchSettings: 'p.json',
  baseProfile: 'QA',
  url: 'https://localhost:7089/',
};
const command = (start: Start) => start.command ?? [];
const script = (start: Start) => command(start)[2];

test('.NET: the -LOCAL profile wins when there is one, and stored secrets apply', () => {
  expect(startCommand(api, { repo: '/r', profiles: { QA: {}, 'QA-LOCAL': {} } })).toEqual({
    cwd: '/r',
    port: 7089,
    secrets: true,
    command: ['dotnet', 'run', '--project', 'src/Api', '--launch-profile', 'QA-LOCAL'],
  });
  expect(command(startCommand(api, { repo: '/r', profiles: { QA: {} } })).at(-1)).toBe('QA');
  expect(startCommand(api, { repo: '/r', profiles: {} }).error).toMatch(/QA not found/);
  expect(startCommand({ kind: 'dotnet' }).error).toMatch(/needs project/);
});

test('.NET: local libraries come in through their targets file, with or without the launch profile', () => {
  const libraryTargets = '/k/libraries/api.targets';
  const swap = '--property:CustomAfterMicrosoftCommonTargets=/k/libraries/api.targets';
  expect(command(startCommand(api, { repo: '/r', profiles: { QA: {} }, libraryTargets }))).toEqual([
    ...['dotnet', 'run', '--project', 'src/Api', swap, '--launch-profile', 'QA'],
  ]);
  const wired = command(startCommand(api, { repo: '/r', profiles: { QA: {} }, override: ['A'], libraryTargets }));
  expect(wired).toContain(swap);
  expect(command(startCommand(api, { repo: '/r', profiles: { QA: {} } }))).not.toContain(swap);
});

test('.NET: one rule for which profile, used for starting, wiring and checking', () => {
  const profiles = { DEV: {}, PROD: {}, 'PROD-LOCAL': {} };
  expect(launchProfile({ baseProfile: 'DEV' }, profiles, 'prod')).toEqual({
    base: 'PROD',
    local: 'PROD-LOCAL',
    name: 'PROD-LOCAL',
  });
  expect(launchProfile({ baseProfile: 'DEV' }, { DEV: {} }, 'qa')).toEqual({
    base: 'DEV',
    local: 'DEV-LOCAL',
    name: 'DEV',
  });
});

test('.NET: a profile that would hide a stored secret is refused, with what to do', () => {
  const app: App = { ...api, url: 'http://localhost:1', secrets: [{ env: 'ConnectionStrings__DB' }] };
  const hiding = { QA: {}, 'QA-LOCAL': { environmentVariables: { ConnectionStrings__DB: 'x' } } };
  expect(startCommand(app, { repo: '/r', profiles: hiding }).error).toMatch(
    /QA-LOCAL sets ConnectionStrings__DB, which hides the stored secret.*remove it from QA-LOCAL/,
  );
  const fine = {
    QA: { environmentVariables: { ConnectionStrings__DB: 'x' } },
    'QA-LOCAL': { environmentVariables: { OTHER: '1' } },
  };
  expect(command(startCommand(app, { repo: '/r', profiles: fine })).at(-1)).toBe('QA-LOCAL');
});

test(".NET: without a -LOCAL profile, the base profile's settings go in minus what is hidden", () => {
  const app: App = {
    ...api,
    baseProfile: 'DEV',
    url: 'http://localhost:58000',
    secrets: [{ env: 'ConnectionStrings__DB' }],
    prereqs: [{ sso: 'acct-prod-ops' }, { tunnel: 'db' }],
  };
  const profiles = {
    DEV: { environmentVariables: { AWS_PROFILE: 'dev' } },
    PROD: {
      applicationUrl: 'http://localhost:58000',
      environmentVariables: {
        ASPNETCORE_ENVIRONMENT: 'Development',
        AWS_PROFILE: 'prod',
        ConnectionStrings__DB: 'placeholder',
      },
    },
  };
  // The environment's own sign-in replaces the repo's AWS_PROFILE.
  expect(startCommand(app, { repo: '/r', env: 'prod', profiles }).command).toEqual([
    'env',
    'ASPNETCORE_ENVIRONMENT=Development',
    'AWS_PROFILE=acct-prod-ops',
    'ASPNETCORE_URLS=http://localhost:58000',
    ...['dotnet', 'run', '--project', 'src/Api', '--no-launch-profile'],
  ]);
  // No profile named after the environment: the stack's baseProfile is used, its AWS_PROFILE replaced too.
  expect(command(startCommand(app, { repo: '/r', env: 'qa', profiles }))).toEqual([
    'env',
    'AWS_PROFILE=acct-prod-ops',
    ...['dotnet', 'run', '--project', 'src/Api', '--no-launch-profile'],
  ]);
});

test(".NET: a profile whose AWS_PROFILE is not the app's sign-in is passed with the sign-in, even with nothing hidden", () => {
  const app: App = { ...api, url: 'http://localhost:5001', prereqs: [{ sso: 'acme-dev-ops' }] };
  const profiles = {
    QA: { environmentVariables: { AWS_PROFILE: 'dev', ASPNETCORE_ENVIRONMENT: 'QA' } },
    'QA-LOCAL': { environmentVariables: { AWS_PROFILE: 'mine' } },
  };
  expect(command(startCommand(app, { repo: '/r', env: 'qa', profiles: { QA: profiles.QA } }))).toEqual([
    'env',
    'AWS_PROFILE=acme-dev-ops',
    'ASPNETCORE_ENVIRONMENT=QA',
    ...['dotnet', 'run', '--project', 'src/Api', '--no-launch-profile'],
  ]);
  // Already the sign-in, or the user's own -LOCAL profile: the profile is used as it is.
  const same = { QA: { environmentVariables: { AWS_PROFILE: 'acme-dev-ops' } } };
  expect(command(startCommand(app, { repo: '/r', env: 'qa', profiles: same })).at(-1)).toBe('QA');
  expect(command(startCommand(app, { repo: '/r', env: 'qa', profiles })).at(-1)).toBe('QA-LOCAL');
});

test('.NET: a setting passed for this start wins over the profile', () => {
  const app: App = { ...api, url: 'http://localhost:1' };
  const profiles = { QA: { environmentVariables: { WalletUrl: 'https://wallet.qa', OTHER: '1' } } };
  const wired = command(startCommand(app, { repo: '/r', env: 'qa', profiles, override: ['WalletUrl'] }));
  expect(wired).toContain('--no-launch-profile');
  expect(wired.some(word => word.startsWith('WalletUrl='))).toBe(false);
  expect(wired).toContain('OTHER=1');
  expect(command(startCommand(app, { repo: '/r', env: 'qa', profiles })).at(-1)).toBe('QA');
});

test('.NET: opened to the network, it listens on its http port', () => {
  const opened = startCommand(api, { repo: '/r', profiles: { QA: {} }, lan: true, httpPort: 5089 });
  expect(command(opened).slice(-2)).toEqual(['--urls', 'http://0.0.0.0:5089']);
  expect(opened.port).toBe(5089);
  expect(startCommand(api, { repo: '/r', profiles: { QA: {} }, lan: true }).error).toMatch(/no http address/);
});

test('Flutter: run on the device and stay, its output the log, for hot reload; stopping closes the app', () => {
  const app: App = {
    kind: 'flutter',
    flutter: { fvm: true, flavor: true, defineFile: '.env_{env}.json' },
    mobile: { iosBundleId: 'com.acme.app', androidPackage: 'com.acme.app' },
  };
  const ios = startCommand(app, { repo: '/m', env: 'qa', device: { id: 'SIM-1', platform: 'ios' } });
  expect(command(ios).slice(0, 2)).toEqual(['sh', '-c']);
  const ends = '; s=$?; pkill -P $$ -x tail; exit $s; }';
  expect(script(ios)).toBe(
    `tail -f /dev/null | { fvm flutter run --flavor qa --dart-define-from-file=.env_qa.json -d SIM-1${ends}`,
  );
  // It stays, with its process id kept for hot reload.
  const kept = startCommand(app, {
    repo: '/m',
    env: 'qa',
    flutterPid: '/t/flutter-app.pid',
    device: { id: 'SIM-1', platform: 'ios' },
  });
  expect(script(kept)).toBe(
    `rm -f /t/flutter-app.pid; tail -f /dev/null | { fvm flutter run --pid-file /t/flutter-app.pid --flavor qa --dart-define-from-file=.env_qa.json -d SIM-1${ends}`,
  );
  expect(ios.onStop).toEqual([['xcrun', 'simctl', 'terminate', 'SIM-1', 'com.acme.app']]);
  const android = startCommand(app, { repo: '/m', env: 'prod', device: { id: 'emulator-5554', platform: 'android' } });
  expect(android.onStop).toEqual([['adb', '-s', 'emulator-5554', 'shell', 'am', 'force-stop', 'com.acme.app']]);
  expect(startCommand(app, { repo: '/m', env: 'qa' }).error).toMatch(/needs a device/);
  // A device id is one shell word whatever it holds.
  const odd = startCommand({ kind: 'flutter' }, { repo: '/m', env: 'qa', device: { id: "it's", platform: 'ios' } });
  expect(script(odd)).toBe(`tail -f /dev/null | { flutter run -d 'it'\\''s'${ends}`);
});

test('Flutter: what Koppler started ends when flutter run ends, with its exit status', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'koppler-flutter-'));
  fs.writeFileSync(path.join(bin, 'flutter'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  const start = startCommand({ kind: 'flutter' }, { repo: bin, device: { id: 'SIM-1', platform: 'ios' } });
  const [shell = '', ...args] = command(start);
  const env = { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` };
  const ran = spawnSync(shell, args, { env, timeout: 5000 });
  fs.rmSync(bin, { recursive: true, force: true });
  expect(ran.signal).toBeNull();
  expect(ran.status).toBe(3);
});

test("Node: the stack's script, else dev, else start", () => {
  const app: App = { kind: 'node', url: 'http://localhost:5173' };
  expect(startCommand(app, { repo: '/w', scripts: { dev: 'vite', start: 'node .' } })).toEqual({
    cwd: '/w',
    port: 5173,
    command: ['npm', 'run', 'dev'],
  });
  expect(command(startCommand(app, { repo: '/w', scripts: { start: 'node .' } })).at(-1)).toBe('start');
  expect(command(startCommand({ ...app, script: 'serve' }, { repo: '/w', scripts: { serve: 'x' } })).at(-1)).toBe(
    'serve',
  );
  expect(startCommand(app, { repo: '/w', scripts: {} }).error).toMatch(/no dev or start script/);
});

test("a web front end: its framework's port, and its own way of opening to the network", () => {
  const site: App = { kind: 'web' };
  const vite: StartContext = { repo: '/s', scripts: { dev: 'vite' }, pkg: { devDependencies: { vite: '5' } } };
  expect(startCommand(site, vite)).toEqual({ cwd: '/s', port: 5173, command: ['npm', 'run', 'dev'] });
  expect(startCommand(site, { ...vite, lan: true }).command).toEqual(['npm', 'run', 'dev', '--', '--host', '0.0.0.0']);
  const next: StartContext = {
    repo: '/s',
    scripts: { dev: 'next dev' },
    pkg: { dependencies: { next: '14' } },
    lan: true,
  };
  expect(startCommand(site, next).command).toEqual(['npm', 'run', 'dev', '--', '-H', '0.0.0.0']);
  const cra: StartContext = {
    repo: '/s',
    scripts: { start: 'x' },
    pkg: { dependencies: { 'react-scripts': '5' } },
    lan: true,
  };
  expect(startCommand(site, cra).command).toEqual(['env', 'HOST=0.0.0.0', 'npm', 'run', 'start']);
  expect(startCommand({ kind: 'web', url: 'http://localhost:4000' }, vite).port).toBe(4000);
  const plain = startCommand({ kind: 'node' }, { repo: '/n', scripts: { start: 'node .' }, lan: true });
  expect(plain.command).toEqual(['env', 'HOST=0.0.0.0', 'npm', 'run', 'start']);
  expect(plain).toMatchObject({ note: 'HOST=0.0.0.0 is set; check the app reads it' });
});

test('a Lambda and a SAM app start through their local runners', () => {
  const lambda: App = { kind: 'lambda', url: 'http://localhost:5080', lambda: { handler: 'A::B', runtime: 'dotnet8' } };
  const fn = startCommand(lambda, { repo: '/r', engine: '/e', id: 'fn' });
  expect(fn.port).toBe(5080);
  expect(command(fn).slice(0, 2)).toEqual(['node', '/e/lambda-local.mjs']);
  expect(command(fn).slice(3)).toEqual(['5080', '/e/temp/lambda-fn.json', 'fn']);
  expect(fn.onStop?.[0]?.at(-1)).toContain("--filter 'name=^koppler-fn-fn-[0-9a-f]+$'");
  expect(startCommand({ kind: 'lambda', lambda: { handler: 'A::B' } }).error).toMatch(/needs url and lambda/);

  const sam = startCommand(
    { kind: 'sam', url: 'http://localhost:3011' },
    { repo: '/r', env: 'qa', engine: '/e', envNames: ['qa', 'dev'] },
  );
  expect(sam.command).toEqual(['node', '/e/sam-local.mjs', '3011', '{"envs":["qa","dev"]}']);
  const named = startCommand(
    { kind: 'sam', sam: { template: 'api.yaml', envs: { qa: 'test' } } },
    { env: 'qa', engine: '/e' },
  );
  expect(command(named).slice(2)).toEqual(['3000', '{"template":"api.yaml","envs":["test"]}']);
});

test('any other kind starts with the command the stack gives it', () => {
  expect(
    startCommand({ kind: 'other', start: 'go run ./cmd/api', url: 'http://localhost:8080' }, { repo: '/repo' }),
  ).toEqual({
    cwd: '/repo',
    port: 8080,
    command: ['sh', '-c', 'go run ./cmd/api'],
  });
  expect(startCommand({ kind: 'other' }, { repo: '/repo' }).error).toMatch(
    /needs "start".*koppler stack set apps.<app>.start/,
  );
  expect(startCommand({ kind: 'cobol' }).error).toBe('kind cobol cannot start by id yet');
});

test('recipes: each technology is started the usual way, from what its repo holds', () => {
  const start = (kind: string, files: Record<string, string>, app: App = {}, ctx: StartContext = {}) =>
    startCommand({ kind, ...app }, { repo: '/r', files: repoOf(files), ...ctx });
  const run = (...args: Parameters<typeof start>) => script(start(...args));
  const clone = (kind: string) => CLONES[kind] ?? {};

  expect(run('go', { 'go.mod': '', 'main.go': '' })).toBe('go run .');
  expect(run('go', { 'go.mod': '', 'cmd/api/main.go': '' })).toBe('go run ./cmd/api');
  const twoCommands = { 'go.mod': '', 'cmd/api/main.go': '', 'cmd/worker/main.go': '' };
  expect(start('go', twoCommands).error).toMatch(
    /cannot tell how this Go app starts; set it with koppler stack set apps.<app>.start/,
  );
  expect(run('go', twoCommands, { start: 'go run ./cmd/api' })).toBe('go run ./cmd/api');
  expect(run('rust', clone('rust'))).toBe('cargo run');

  expect([run('java', clone('java')), start('java', clone('java')).port]).toEqual(['./gradlew bootRun', 8080]);
  expect(run('java', { 'pom.xml': '<artifactId>spring-boot-starter-web</artifactId>' })).toBe('mvn spring-boot:run');
  expect(run('java', { 'build.gradle': 'application {}' })).toBe('gradle run');
  expect(start('java', { 'pom.xml': '<project/>' }).error).toMatch(/cannot tell how this Java \/ Kotlin app starts/);

  expect(run('python', { 'manage.py': '', 'poetry.lock': '' })).toBe('poetry run python manage.py runserver 8000');
  expect(start('python', { 'manage.py': '' }).port).toBe(8000);
  expect(run('python', clone('python'), { url: 'http://localhost:9000' })).toBe(
    'uvicorn app.main:app --reload --port 9000',
  );
  expect(run('python', { 'requirements.txt': 'Flask==3.0', '.venv/bin/python': '' })).toBe(
    '.venv/bin/flask run --port 5000',
  );
  expect(start('python', { 'requirements.txt': 'numpy' }).error).toMatch(/cannot tell how this Python app starts/);

  expect(run('ruby', clone('ruby'))).toBe('bin/rails server -p 3000');
  expect(run('php', clone('php'))).toBe('php artisan serve --port=8000');
  expect(run('reactnative', clone('reactnative'), {}, { platform: 'android' })).toBe('npx expo start --android');
  expect(run('reactnative', { 'package.json': '{"dependencies":{"react-native":"0.74"}}' })).toBe(
    'npx react-native run-ios',
  );

  const compose = start('compose', clone('compose'));
  expect([script(compose), compose.port]).toEqual(['docker compose up', 8085]);
  expect(compose.onStop).toEqual([['sh', '-c', 'cd /r && docker compose down']]);
});

test("a stack's own kind starts as the stack says", () => {
  const stack = { kinds: { elixir: { label: 'Elixir', detect: ['mix.exs'], start: 'mix phx.server', port: 4000 } } };
  const elixir = startCommand({ kind: 'elixir' }, { repo: '/r', stack });
  expect([script(elixir), elixir.port]).toEqual(['mix phx.server', 4000]);
  expect(startCommand({ kind: 'elixir' }, { repo: '/r' }).error).toMatch(/cannot start by id yet/);
});

test('iOS: built for the simulator, installed, then launched with its output as the log; stopping closes it', () => {
  const app: App = { kind: 'ios', ios: { scheme: 'AcmeShop' }, mobile: { iosBundleId: 'com.acme.shop' } };
  const device = { id: 'SIM-1', platform: 'ios' };
  const ctx: StartContext = { repo: '/m', derivedData: '/t/ios-shop', override: ['ORDERS_API_URL'], device };
  const start = startCommand(app, ctx);
  expect(command(start).slice(0, 2)).toEqual(['sh', '-c']);
  expect(script(start)).toContain('scheme=AcmeShop\n');
  expect(script(start)).toContain('-destination id=SIM-1 -derivedDataPath /t/ios-shop');
  expect(start.onStop).toEqual([['xcrun', 'simctl', 'terminate', 'SIM-1', 'com.acme.shop']]);
  // No scheme set: the only one the project has. No bundle id: the built app's own.
  const found = startCommand({ kind: 'ios' }, ctx);
  expect(script(found)).toContain('xcodebuild -list -json');
  expect(script(found)).toContain('CFBundleIdentifier');
  expect(startCommand(app, { repo: '/m' }).error).toMatch(/needs a device/);
  const phone = { id: 'P', platform: 'ios', physical: true };
  expect(startCommand(app, { repo: '/m', device: phone }).error).toMatch(/simulator only for now/);
  const android = { id: 'emulator-5554', platform: 'android' };
  expect(startCommand(app, { repo: '/m', device: android }).error).toMatch(/iOS simulator/);
});

test('iOS: a setting given for the start reaches the app on the simulator', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koppler-ios-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, 'AcmeShop.xcodeproj'));
  // xcodebuild leaves the app where Xcode does; xcrun says what it was asked and what the app would see.
  fs.writeFileSync(
    path.join(bin, 'xcodebuild'),
    `#!/bin/sh
echo "$@" >> "$0.args"
all="$*"
products=
while [ $# -gt 0 ]; do [ "$1" = -derivedDataPath ] && products="$2/Build/Products/Debug-iphonesimulator"; shift; done
case "$all" in
  *-showBuildSettings*)
    printf '[{"buildSettings":{"TARGET_NAME":"AcmeShopTests","PRODUCT_TYPE":"com.apple.product-type.bundle.unit-test","TARGET_BUILD_DIR":"%s","FULL_PRODUCT_NAME":"AcmeShopTests.xctest"}},{"buildSettings":{"TARGET_NAME":"AcmeShop","PRODUCT_TYPE":"com.apple.product-type.application","TARGET_BUILD_DIR":"%s","FULL_PRODUCT_NAME":"AcmeShop.app"}}]' "$products" "$products" ;;
  *) mkdir -p "$products/AcmeShop.app" ;;
esac
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, 'xcrun'),
    '#!/bin/sh\necho "xcrun $*"\n[ "$2" = launch ] && echo "app sees ORDERS_API_URL=$SIMCTL_CHILD_ORDERS_API_URL"\nexit 0\n',
    { mode: 0o755 },
  );
  // plutil is on every Mac; elsewhere (the Linux CI) a stand-in reads the same key path from JSON on stdin.
  if (spawnSync('sh', ['-c', 'command -v plutil']).status !== 0)
    fs.writeFileSync(
      path.join(bin, 'plutil'),
      `#!/usr/bin/env node
let v = JSON.parse(require('fs').readFileSync(0, 'utf8'));
for (const key of process.argv[3].split('.')) v = v == null ? undefined : v[key];
if (v === undefined) process.exit(1);
process.stdout.write(typeof v === 'object' ? JSON.stringify(v) : String(v));
`,
      { mode: 0o755 },
    );
  const app: App = { kind: 'ios', ios: { scheme: 'AcmeShop' }, mobile: { iosBundleId: 'com.acme.shop' } };
  const derivedData = path.join(dir, 'dd');
  // Left by an earlier scheme: first by name, never the one to install.
  fs.mkdirSync(path.join(derivedData, 'Build/Products/Debug-iphonesimulator/AaaOld.app'), { recursive: true });
  const device = { id: 'SIM-1', platform: 'ios' };
  const start = startCommand(app, { repo: dir, derivedData, override: ['ORDERS_API_URL'], device });
  const [shell = '', ...args] = command(start);
  const env = { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, ORDERS_API_URL: 'http://localhost:5001' };
  const ran = spawnSync(shell, args, { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
  const built = fs.readFileSync(path.join(bin, 'xcodebuild.args'), 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  expect(ran.status, ran.stderr).toBe(0);
  expect(built).toMatch(/^-project AcmeShop\.xcodeproj -scheme AcmeShop /);
  expect(built).toMatch(/-showBuildSettings -json/);
  expect(ran.stdout).toContain(
    `xcrun simctl install SIM-1 ${derivedData}/Build/Products/Debug-iphonesimulator/AcmeShop.app\n`,
  );
  expect(ran.stdout).toContain('xcrun simctl launch --console-pty --terminate-running-process SIM-1 com.acme.shop');
  expect(ran.stdout).toContain('app sees ORDERS_API_URL=http://localhost:5001');
});

test('Android: installed on the emulator, then launched with its settings, its log as the log; stopping closes it', () => {
  const app: App = { kind: 'android', mobile: { androidPackage: 'com.acme.shop' } };
  const device = { id: 'emulator-5554', platform: 'android' };
  const ctx: StartContext = { repo: '/m', override: ['ORDERS_API_URL'], device };
  const start = startCommand(app, ctx);
  expect(command(start).slice(0, 2)).toEqual(['sh', '-c']);
  expect(script(start)).toContain('installDebug');
  expect(startCommand({ ...app, android: { variant: 'freeDebug' } }, ctx).command?.[2]).toContain('installFreeDebug');
  expect(start.onStop).toEqual([['adb', '-s', 'emulator-5554', 'shell', 'am', 'force-stop', 'com.acme.shop']]);
  // No package set: the id the variant installs as, from its Gradle file; unread, it asks instead of guessing.
  const gradle =
    'android {\n  defaultConfig {\n    applicationId = "com.acme.shop"\n  }\n  buildTypes {\n    debug {\n      applicationIdSuffix = ".debug"\n    }\n  }\n}\n';
  const read = startCommand({ kind: 'android' }, { ...ctx, gradle });
  expect(script(read)).toContain('pkg=com.acme.shop.debug\n');
  expect(read.onStop).toEqual([['adb', '-s', 'emulator-5554', 'shell', 'am', 'force-stop', 'com.acme.shop.debug']]);
  expect(startCommand({ kind: 'android' }, ctx).error).toMatch(/mobile\.androidPackage/);
  expect(startCommand(app, { repo: '/m' }).error).toMatch(/needs a device/);
  const phone = { id: 'R5CT', platform: 'android', physical: true };
  expect(startCommand(app, { repo: '/m', device: phone }).error).toMatch(/emulator only for now/);
  expect(startCommand(app, { repo: '/m', device: { id: 'SIM-1', platform: 'ios' } }).error).toMatch(/Android emulator/);
});

test('Android: the app id comes from its Gradle file, and a setting reaches the app as a launch extra', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koppler-android-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(dir, 'app', 'build.gradle.kts'),
    'android {\n  defaultConfig {\n    applicationId = "com.acme.shop"\n  }\n}\n',
  );
  fs.writeFileSync(path.join(dir, 'gradlew'), '#!/bin/sh\necho "gradlew $*"\n', { mode: 0o755 });
  // adb says what it was asked, as the device's shell would read it.
  fs.writeFileSync(
    path.join(bin, 'adb'),
    `#!/bin/sh
shift 2
case "$2 $3" in
  "cmd package") echo "com.acme.shop/.MainActivity" ;;
  "pidof -s") echo 4242 ;;
  *) echo "adb $*" ;;
esac
`,
    { mode: 0o755 },
  );
  const device = { id: 'emulator-5554', platform: 'android' };
  const gradle = fs.readFileSync(path.join(dir, 'app', 'build.gradle.kts'), 'utf8');
  const start = startCommand({ kind: 'android' }, { repo: dir, gradle, override: ['ORDERS_API_URL'], device });
  const [shell = '', ...args] = command(start);
  const address = "http://10.0.2.2:5001/api?a=1&b='2'";
  const env = { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, ORDERS_API_URL: address };
  const ran = spawnSync(shell, args, { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
  fs.rmSync(dir, { recursive: true, force: true });
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain('gradlew installDebug');
  expect(ran.stdout).toContain(
    `adb shell am start -W -n com.acme.shop/.MainActivity --es ORDERS_API_URL 'http://10.0.2.2:5001/api?a=1&b='\\''2'\\'''`,
  );
  expect(ran.stdout).toContain('adb logcat --pid=4242');
});

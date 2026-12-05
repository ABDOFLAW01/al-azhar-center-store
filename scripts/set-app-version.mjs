import { readFileSync, writeFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
const refName = process.env.GITHUB_REF_NAME ?? '';
const version = refName.startsWith('v') ? refName.slice(1) : packageJson.version;
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);

if (!match) {
  throw new Error(`Invalid application version: ${version}`);
}

const [major, minor, patch] = match.slice(1).map(Number);
if (major > 2100 || minor > 999 || patch > 999) {
  throw new Error(`Application version exceeds Android versionCode limits: ${version}`);
}

const versionCode = major * 1_000_000 + minor * 1_000 + patch;
if (versionCode > 2_100_000_000) {
  throw new Error(`Android versionCode exceeds its platform limit: ${versionCode}`);
}

packageJson.version = version;
writeFileSync('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);

const lockPath = 'package-lock.json';
const packageLock = JSON.parse(readFileSync(lockPath, 'utf8'));
if (!packageLock.packages?.['']) {
  throw new Error(`Could not update the root package entry in ${lockPath}`);
}
packageLock.version = version;
packageLock.packages[''].version = version;
writeFileSync(lockPath, `${JSON.stringify(packageLock, null, 2)}\n`);

const cargoPath = 'src-tauri/Cargo.toml';
const cargoToml = readFileSync(cargoPath, 'utf8');
const updatedCargoToml = cargoToml.replace(/^version = "[^"]+"$/m, `version = "${version}"`);
if (updatedCargoToml === cargoToml) {
  throw new Error(`Could not update ${cargoPath}`);
}
writeFileSync(cargoPath, updatedCargoToml);

const tauriPath = 'src-tauri/tauri.conf.json';
const tauriConfig = JSON.parse(readFileSync(tauriPath, 'utf8'));
tauriConfig.version = version;
writeFileSync(tauriPath, `${JSON.stringify(tauriConfig, null, 2)}\n`);

const androidPath = 'android/app/build.gradle';
const androidGradle = readFileSync(androidPath, 'utf8');
const codePattern = /^(\s*versionCode\s+)\d+$/m;
const namePattern = /^(\s*versionName\s+)"[^"]+"$/m;
if (!codePattern.test(androidGradle) || !namePattern.test(androidGradle)) {
  throw new Error(`Could not update ${androidPath}`);
}
const updatedAndroidGradle = androidGradle
  .replace(codePattern, `$1${versionCode}`)
  .replace(namePattern, `$1"${version}"`);
writeFileSync(androidPath, updatedAndroidGradle);

console.log(`Application version set to ${version} (Android versionCode ${versionCode}).`);

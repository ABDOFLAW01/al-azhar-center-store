import assert from 'node:assert/strict'
import test from 'node:test'
import { parseLatestRelease, releaseAssetLabel } from '../src/releases'

test('release parsing exposes installer files but excludes package internals', () => {
  const release = parseLatestRelease({
    tag_name: 'v1.0.24',
    name: 'Al Azhar Center v1.0.24',
    body: 'Release notes',
    published_at: '2026-12-08T11:49:37Z',
    html_url: 'https://github.com/ABDOFLAW01/al-azhar-center-store/releases/tag/v1.0.24',
    assets: [
      { name: 'app-Android-app-release-unsigned.apk', browser_download_url: 'https://github.com/ABDOFLAW01/al-azhar-center-store/releases/download/v1.0.24/app.apk', size: 40 },
      { name: 'app-Linux-control-control', browser_download_url: 'https://github.com/ABDOFLAW01/al-azhar-center-store/releases/download/v1.0.24/control', size: 10 },
      { name: 'app-Windows.x64-setup.exe', browser_download_url: 'https://github.com/ABDOFLAW01/al-azhar-center-store/releases/download/v1.0.24/app.exe', size: 30 },
    ],
  })

  assert.equal(release.tagName, 'v1.0.24')
  assert.deepEqual(release.assets.map(({ name }) => name), [
    'app-Android-app-release-unsigned.apk',
    'app-Windows.x64-setup.exe',
  ])
})

test('release parsing rejects malformed or non-GitHub release responses', () => {
  assert.throws(() => parseLatestRelease({ tag_name: 'v1', html_url: 'https://example.com/release', assets: [] }), /invalid release response/)
})

test('installer labels match the supported release architectures', () => {
  assert.equal(releaseAssetLabel('app-Windows.ARM64-setup.exe', 'en'), 'Windows — ARM64')
  assert.equal(releaseAssetLabel('app-Windows.32-bit-setup.exe', 'en'), 'Windows — 32-bit')
  assert.equal(releaseAssetLabel('app-Linux.rpm', 'ar'), 'لينكس — Fedora / Red Hat')
})

const latestReleaseUrl = 'https://api.github.com/repos/ABDOFLAW01/al-azhar-center-store/releases/latest'
const installerPattern = /\.(?:apk|exe|msi|deb|rpm|dmg|appimage)$/i

export type ReleaseAsset = {
  name: string
  downloadUrl: string
  size: number
}

export type AppRelease = {
  tagName: string
  name: string
  body: string
  publishedAt: string
  htmlUrl: string
  assets: ReleaseAsset[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isGitHubUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com'
  } catch {
    return false
  }
}

export function parseLatestRelease(value: unknown): AppRelease {
  if (!isRecord(value)
    || typeof value.tag_name !== 'string'
    || !isGitHubUrl(value.html_url)
    || !Array.isArray(value.assets)) {
    throw new Error('GitHub returned an invalid release response')
  }

  const assets = value.assets.flatMap((asset): ReleaseAsset[] => {
    if (!isRecord(asset)
      || typeof asset.name !== 'string'
      || !installerPattern.test(asset.name)
      || !isGitHubUrl(asset.browser_download_url)
      || typeof asset.size !== 'number'
      || !Number.isFinite(asset.size)
      || asset.size < 0) return []

    return [{ name: asset.name, downloadUrl: asset.browser_download_url, size: asset.size }]
  })
  const publishedAt = typeof value.published_at === 'string' && Number.isFinite(Date.parse(value.published_at))
    ? value.published_at
    : ''

  return {
    tagName: value.tag_name,
    name: typeof value.name === 'string' && value.name.trim() ? value.name : value.tag_name,
    body: typeof value.body === 'string' ? value.body : '',
    publishedAt,
    htmlUrl: value.html_url,
    assets,
  }
}

export async function fetchLatestRelease(signal?: AbortSignal): Promise<AppRelease> {
  const response = await fetch(latestReleaseUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal,
  })
  if (!response.ok) throw new Error(`Unable to load downloads (GitHub HTTP ${response.status})`)
  return parseLatestRelease(await response.json())
}

export function releaseAssetLabel(name: string, language: 'ar'|'en') {
  const normalized = name.toLowerCase()
  if (normalized.endsWith('.apk')) return language === 'ar' ? 'أندرويد' : 'Android'
  if (normalized.endsWith('.deb')) return language === 'ar' ? 'لينكس — Debian / Ubuntu' : 'Linux — Debian / Ubuntu'
  if (normalized.endsWith('.rpm')) return language === 'ar' ? 'لينكس — Fedora / Red Hat' : 'Linux — Fedora / Red Hat'
  if (/arm64|aarch64/.test(normalized)) return language === 'ar' ? 'ويندوز — ARM64' : 'Windows — ARM64'
  if (/32.bit|i[3-6]86|x86(?!_64)/.test(normalized)) return language === 'ar' ? 'ويندوز — 32 بت' : 'Windows — 32-bit'
  if (normalized.endsWith('.exe') || normalized.endsWith('.msi')) return language === 'ar' ? 'ويندوز — 64 بت' : 'Windows — 64-bit'
  if (normalized.endsWith('.dmg')) return 'macOS'
  if (normalized.endsWith('.appimage')) return language === 'ar' ? 'لينكس — AppImage' : 'Linux — AppImage'
  return language === 'ar' ? 'تطبيق' : 'Application'
}

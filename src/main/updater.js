'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REPO = 'wyz0903/PromptMaster';
const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE_URL = `https://github.com/${REPO}/releases`;
const DEFAULT_TIMEOUT_MS = 10000;

function parseSemver(input) {
  if (typeof input !== 'string') return null;
  const match = input.trim().match(/^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease
  };
}

function compareSemver(a, b) {
  const va = typeof a === 'string' ? parseSemver(a) : a;
  const vb = typeof b === 'string' ? parseSemver(b) : b;
  if (!va || !vb) return null;

  for (const field of ['major', 'minor', 'patch']) {
    if (va[field] !== vb[field]) return va[field] > vb[field] ? 1 : -1;
  }

  const pa = va.prerelease || [];
  const pb = vb.prerelease || [];
  if (pa.length === 0 && pb.length === 0) return 0;
  if (pa.length === 0) return 1;
  if (pb.length === 0) return -1;

  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.length) return -1;
    if (i >= pb.length) return 1;
    const xa = pa[i];
    const xb = pb[i];
    if (xa === xb) continue;
    const na = /^\d+$/.test(xa);
    const nb = /^\d+$/.test(xb);
    if (na && nb) return Number(xa) > Number(xb) ? 1 : -1;
    if (na) return -1;
    if (nb) return 1;
    return xa > xb ? 1 : -1;
  }
  return 0;
}

function isNewerVersion(candidate, current) {
  return compareSemver(candidate, current) === 1;
}

function isAllowedGithubUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return host === 'github.com'
    || host === 'api.github.com'
    || host.endsWith('.githubusercontent.com');
}

function summarizeReleaseNotes(body, maxLength = 360) {
  const text = String(body || '')
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
}

function parseSha256Sums(content, fileName) {
  if (typeof content !== 'string' || !content.trim()) return null;
  const target = path.basename(String(fileName || '').replace(/\\/g, '/')).toLowerCase();
  const bareHashes = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})(?:\s+\*?(.+?))?$/);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const entry = match[2] ? match[2].trim() : '';
    if (!entry) {
      bareHashes.push(hash);
      continue;
    }
    const base = path.basename(entry.replace(/\\/g, '/')).toLowerCase();
    if (target && base === target) return hash;
  }

  if (bareHashes.length === 1) return bareHashes[0];
  return null;
}

function pickAssets(rawAssets) {
  const list = Array.isArray(rawAssets) ? rawAssets : [];
  const valid = list.filter((item) => (
    item
    && typeof item === 'object'
    && typeof item.name === 'string'
    && isAllowedGithubUrl(item.browser_download_url)
  ));

  const exeCandidates = valid.filter((item) => /\.exe$/i.test(item.name));
  const preferredExe = exeCandidates.find((item) => /^PromptMaster.*setup.*\.exe$/i.test(path.basename(item.name)))
    || exeCandidates.find((item) => /setup.*\.exe$/i.test(path.basename(item.name)))
    || exeCandidates.find((item) => /^PromptMaster.*\.exe$/i.test(path.basename(item.name)))
    || exeCandidates[0]
    || null;

  const asset = preferredExe
    ? {
        name: path.basename(preferredExe.name),
        url: preferredExe.browser_download_url,
        size: Number.isFinite(preferredExe.size) && preferredExe.size > 0 ? preferredExe.size : 0
      }
    : null;

  let checksum = valid.find((item) => path.basename(item.name).toLowerCase() === 'sha256sums.txt') || null;
  if (!checksum && asset) {
    const sidecar = (asset.name + '.sha256').toLowerCase();
    checksum = valid.find((item) => path.basename(item.name).toLowerCase() === sidecar) || null;
  }

  const checksumAsset = checksum
    ? { name: path.basename(checksum.name), url: checksum.browser_download_url }
    : null;

  return { asset, checksumAsset };
}

function parseReleasePayload(payload, currentVersion) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: '无法解析更新信息' };
  }
  const rawTag = String(payload.tag_name || payload.name || '').trim();
  if (!parseSemver(rawTag)) {
    return { ok: false, error: '无法识别最新版本号' };
  }
  const latestVersion = rawTag.replace(/^[vV]/, '');
  const hasUpdate = isNewerVersion(latestVersion, currentVersion);
  const releaseUrl = isAllowedGithubUrl(payload.html_url) ? payload.html_url : RELEASES_PAGE_URL;
  const { asset, checksumAsset } = pickAssets(payload.assets);

  return {
    ok: true,
    hasUpdate,
    currentVersion: String(currentVersion || '').replace(/^[vV]/, ''),
    latestVersion,
    releaseUrl,
    publishedAt: typeof payload.published_at === 'string' ? payload.published_at : '',
    notes: summarizeReleaseNotes(payload.body),
    asset,
    checksumAsset
  };
}

function buildHeaders(currentVersion, accept) {
  return {
    'User-Agent': `PromptMaster/${String(currentVersion || '0.0.0').replace(/^[vV]/, '')}`,
    Accept: accept
  };
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const external = options.signal;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    if (timer) clearTimeout(timer);
    if (external) external.removeEventListener('abort', onAbort);
  }
}

async function checkForUpdates({
  currentVersion,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  apiUrl = LATEST_RELEASE_URL,
  signal
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '当前环境不支持网络检查' };
  }

  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      apiUrl,
      { method: 'GET', headers: buildHeaders(currentVersion, 'application/vnd.github+json'), signal },
      timeoutMs
    );
  } catch (error) {
    if (error && error.name === 'AbortError') {
      return { ok: false, error: '检查更新超时，请稍后再试' };
    }
    return { ok: false, error: '网络连接失败，请稍后再试' };
  }

  if (response.status === 404) {
    return { ok: false, code: 'no-release', error: '暂无已发布版本' };
  }
  if (response.status === 403) {
    return { ok: false, code: 'rate-limit', error: 'GitHub 接口请求受限，请稍后再试' };
  }
  if (!response.ok) {
    return { ok: false, error: `检查更新失败（HTTP ${response.status}）` };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, error: '无法解析更新信息' };
  }

  return parseReleasePayload(payload, currentVersion);
}

async function writeChunk(stream, chunk) {
  if (stream.write(chunk)) return;
  await new Promise((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(); };
    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      stream.removeListener('drain', onDrain);
      stream.removeListener('error', onError);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function finishStream(stream) {
  await new Promise((resolve, reject) => {
    const onFinish = () => { cleanup(); resolve(); };
    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      stream.removeListener('finish', onFinish);
      stream.removeListener('error', onError);
    };
    stream.once('finish', onFinish);
    stream.once('error', onError);
    stream.end();
  });
}

async function moveToDestination(partPath, downloadDir, safeName) {
  const basePath = path.join(downloadDir, safeName);
  try {
    await fsp.rename(partPath, basePath);
    return basePath;
  } catch (error) {
    if (error && (error.code === 'EEXIST' || error.code === 'EPERM' || error.code === 'EBUSY')) {
      const ext = path.extname(safeName);
      const stem = safeName.slice(0, safeName.length - ext.length);
      for (let i = 1; i <= 20; i += 1) {
        const candidate = path.join(downloadDir, `${stem} (${i})${ext}`);
        try {
          await fsp.access(candidate);
        } catch {
          await fsp.rename(partPath, candidate);
          return candidate;
        }
      }
    }
    throw error;
  }
}

async function downloadUpdate({
  asset,
  checksumAsset = null,
  currentVersion,
  downloadDir,
  onProgress = () => {},
  fetchImpl = globalThis.fetch,
  signal
} = {}) {
  if (!asset || typeof asset.url !== 'string' || typeof asset.name !== 'string') {
    return { ok: false, error: '该版本没有可下载的安装包' };
  }
  if (!isAllowedGithubUrl(asset.url)) {
    return { ok: false, error: '下载地址不受信任' };
  }
  const safeName = path.basename(asset.name);
  if (!/\.exe$/i.test(safeName) || /[<>:"/\\|?*]/.test(safeName)) {
    return { ok: false, error: '安装包文件名无效' };
  }
  if (!downloadDir) {
    return { ok: false, error: '无法定位下载目录' };
  }

  let expectedHash = null;
  if (checksumAsset && checksumAsset.url) {
    if (!isAllowedGithubUrl(checksumAsset.url)) {
      return { ok: false, error: '校验文件地址不受信任' };
    }
    try {
      const sumRes = await fetchWithTimeout(
        fetchImpl,
        checksumAsset.url,
        { method: 'GET', headers: buildHeaders(currentVersion, 'text/plain'), signal },
        15000
      );
      if (!sumRes.ok) {
        return { ok: false, error: `校验文件下载失败（HTTP ${sumRes.status}）` };
      }
      expectedHash = parseSha256Sums(await sumRes.text(), safeName);
    } catch (error) {
      if (error && error.name === 'AbortError') return { ok: false, error: '已取消下载' };
      return { ok: false, error: '校验文件下载失败，请稍后再试' };
    }
  }

  let response;
  try {
    response = await fetchImpl(asset.url, {
      method: 'GET',
      headers: buildHeaders(currentVersion, 'application/octet-stream'),
      signal
    });
  } catch (error) {
    if (error && error.name === 'AbortError') return { ok: false, error: '已取消下载' };
    return { ok: false, error: '下载失败，请检查网络后重试' };
  }

  if (!response.ok || !response.body) {
    return { ok: false, error: `下载失败（HTTP ${response.status}）` };
  }

  const headerLength = Number(response.headers?.get('content-length'));
  const total = Number.isFinite(headerLength) && headerLength > 0
    ? headerLength
    : (Number.isFinite(asset.size) && asset.size > 0 ? asset.size : 0);

  await fsp.mkdir(downloadDir, { recursive: true });
  const partPath = path.join(downloadDir, `${safeName}.part.${process.pid}.${Date.now()}`);
  const hash = createHash('sha256');
  const stream = fs.createWriteStream(partPath);
  let received = 0;
  let lastEmit = 0;

  try {
    onProgress({ received: 0, total, percent: total ? 0 : null, phase: 'downloading' });
    for await (const chunk of response.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buf);
      await writeChunk(stream, buf);
      received += buf.length;
      const now = Date.now();
      if (now - lastEmit >= 120 || (total && received >= total)) {
        lastEmit = now;
        const percent = total ? Math.min(100, Math.round((received / total) * 100)) : null;
        onProgress({ received, total, percent, phase: 'downloading' });
      }
    }
    await finishStream(stream);

    if (expectedHash) {
      onProgress({ received, total: total || received, percent: 100, phase: 'verifying' });
    }

    const actualHash = hash.digest('hex');
    if (expectedHash && actualHash !== expectedHash) {
      await fsp.rm(partPath, { force: true }).catch(() => {});
      return { ok: false, error: '安装包 SHA-256 校验失败，已删除异常文件' };
    }

    const finalPath = await moveToDestination(partPath, downloadDir, safeName);
    return {
      ok: true,
      filePath: finalPath,
      sha256: actualHash,
      verified: !!expectedHash,
      size: received
    };
  } catch (error) {
    stream.destroy();
    await fsp.rm(partPath, { force: true }).catch(() => {});
    if (error && error.name === 'AbortError') return { ok: false, error: '已取消下载' };
    return { ok: false, error: (error && error.message) || '写入更新包失败' };
  }
}

module.exports = {
  REPO,
  LATEST_RELEASE_URL,
  RELEASES_PAGE_URL,
  parseSemver,
  compareSemver,
  isNewerVersion,
  isAllowedGithubUrl,
  summarizeReleaseNotes,
  parseSha256Sums,
  parseReleasePayload,
  checkForUpdates,
  downloadUpdate
};

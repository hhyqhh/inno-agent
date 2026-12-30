import { stat } from "node:fs/promises";

const FILE_THUMBNAIL_CACHE_MAX = 64;
const FILE_THUMBNAIL_MAX_DATA_URL_CHARS = 1024 * 1024;
const MIN_THUMBNAIL_DIM = 64;
const MAX_THUMBNAIL_DIM = 1024;
const DEFAULT_THUMBNAIL_WIDTH = 640;
const DEFAULT_THUMBNAIL_HEIGHT = 380;
const DOWNSCALE_THRESHOLD_BYTES = 700 * 1024;

function clampDimension(value, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(MIN_THUMBNAIL_DIM, Math.min(MAX_THUMBNAIL_DIM, Math.round(value)));
}

/**
 * Create the IPC handler for `inno-workspace-file-thumbnail`.
 * Uses Electron's native QuickLook / Shell thumbnail generator on macOS & Windows
 * with a bounded LRU cache keyed by file path, size, mtimeMs, ctimeMs, and dimensions.
 */
export function createWorkspaceFileThumbnailHandler({
  nativeImage,
  isWorkspaceFileRequest,
  resolveWorkspaceFile,
}) {
  const cache = new Map();

  const readCache = (cacheKey) => {
    const cached = cache.get(cacheKey);
    if (cached === undefined) return undefined;
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached;
  };

  const writeCache = (cacheKey, value) => {
    if (cache.has(cacheKey)) cache.delete(cacheKey);
    cache.set(cacheKey, value);
    while (cache.size > FILE_THUMBNAIL_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  return async (event, request) => {
    if (!isWorkspaceFileRequest(event, request)) return null;
    if (process.platform !== "darwin" && process.platform !== "win32") return null;
    if (typeof nativeImage?.createThumbnailFromPath !== "function") return null;

    const width = clampDimension(request.size?.width, DEFAULT_THUMBNAIL_WIDTH);
    const height = clampDimension(request.size?.height, DEFAULT_THUMBNAIL_HEIGHT);
    try {
      const filePath = await resolveWorkspaceFile(request);
      const info = await stat(filePath);
      if (!info.isFile()) return null;

      // Include ctimeMs so same-size edits that preserve mtimeMs still invalidate the cache.
      const cacheKey = `${filePath}\0${info.size}\0${info.mtimeMs}\0${info.ctimeMs}\0${width}x${height}`;
      const cached = readCache(cacheKey);
      if (cached !== undefined) return cached;

      let image = await nativeImage.createThumbnailFromPath(filePath, { width, height });
      if (!image || image.isEmpty()) {
        writeCache(cacheKey, null);
        return null;
      }
      const imgSize = image.getSize();
      if (!imgSize || imgSize.width <= 0 || imgSize.height <= 0) {
        writeCache(cacheKey, null);
        return null;
      }

      // Keep PNG to avoid turning transparent QuickLook frames black. Resize oversized
      // frames before encoding so Retina/4K thumbnails are not encoded or decoded at full size.
      const maxHeight = Math.max(height, Math.round(width * 2));
      if (typeof image.resize === "function") {
        if (imgSize.width > width) {
          image = image.resize({ width });
        } else if (imgSize.height > maxHeight) {
          image = image.resize({ height: maxHeight });
        }
      }
      let png = image.toPNG();
      if (png.length > DOWNSCALE_THRESHOLD_BYTES && typeof image.resize === "function" && imgSize.width > width) {
        const nextWidth = Math.max(MIN_THUMBNAIL_DIM, Math.round(width * 0.75));
        image = image.resize({ width: nextWidth });
        png = image.toPNG();
      }
      const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
      const result = dataUrl.length <= FILE_THUMBNAIL_MAX_DATA_URL_CHARS ? dataUrl : null;
      writeCache(cacheKey, result);
      return result;
    } catch {
      return null;
    }
  };
}

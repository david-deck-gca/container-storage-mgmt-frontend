export type PhotoSize = 'small' | 'max';
export type CameraMaxResolutionMethod = 'takePhoto' | 'stream';

/** Setting persisted in the IndexedDB `settings` store. */
export type CameraMaxResolution = {
  key: typeof CAMERA_MAX_RESOLUTION_KEY;
  /** Long side, in pixels. */
  width: number;
  /** Short side, in pixels. */
  height: number;
  method: CameraMaxResolutionMethod;
  deviceId: string;
  measuredAt: string;
};

export const CAMERA_MAX_RESOLUTION_KEY = 'cameraMaxResolution';
export const SMALL_PHOTO_MAX_SIDE = 1500;
export const PREVIEW_VIDEO_CONSTRAINTS = { width: { ideal: 1920 }, height: { ideal: 1080 } } as const;
const STREAM_PROBE_SIZE = { width: 7680, height: 4320 };
const PROBE_TIMEOUT_MS = 30_000;
const JPEG_HEADER_BYTES = 1_048_576;
/** Tried in order, below the size announced by the device, when a still photo cannot be taken at that size. */
const TAKE_PHOTO_FALLBACK_SIZES: ReadonlyArray<readonly [number, number]> = [
  [8160, 6120], [4080, 3060], [4000, 3000], [3264, 2448], [1920, 1080],
];

type PhotoSettingsLike = { imageWidth?: number; imageHeight?: number };
type PhotoCapabilitiesLike = { imageWidth?: { max?: number }; imageHeight?: { max?: number } };

/** Minimal typing: `ImageCapture` is not part of the TypeScript DOM library. */
export interface ImageCaptureLike {
  getPhotoCapabilities(): Promise<PhotoCapabilitiesLike>;
  takePhoto(settings?: PhotoSettingsLike): Promise<Blob>;
}

export function createImageCapture(track: MediaStreamTrack): ImageCaptureLike | null {
  const constructor = (globalThis as { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  return constructor ? new constructor(track) : null;
}

/** Scales down so the long side is at most `maxSide`; never enlarges and keeps the aspect ratio. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longSide = Math.max(width, height);
  if (longSide <= maxSide) return { width, height };
  const scale = maxSide / longSide;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Reads the pixel size of a JPEG from its SOF marker, without decoding the image (a 50 MP decode needs ~200 MB). */
export async function readJpegSize(blob: Blob): Promise<{ width: number; height: number } | null> {
  const bytes = new Uint8Array(await blob.slice(0, JPEG_HEADER_BYTES).arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      return { height: (bytes[offset + 5] << 8) | bytes[offset + 6], width: (bytes[offset + 7] << 8) | bytes[offset + 8] };
    }
    offset += 2 + length;
  }
  return null;
}

/** Pixel size of an image file: cheap header read for JPEG, decode for other formats. */
export async function measureImage(blob: Blob): Promise<{ width: number; height: number }> {
  const size = await readJpegSize(blob);
  if (size && size.width > 0 && size.height > 0) return size;
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

function landscape(size: { width: number; height: number }): { width: number; height: number } {
  return { width: Math.max(size.width, size.height), height: Math.min(size.width, size.height) };
}

function candidateSizes(announced: { width: number; height: number } | null): Array<{ width: number; height: number } | null> {
  const candidates: Array<{ width: number; height: number } | null> = [];
  if (announced) candidates.push(announced);
  for (const [width, height] of TAKE_PHOTO_FALLBACK_SIZES) {
    if (!announced || width * height < announced.width * announced.height) candidates.push({ width, height });
  }
  // Last resort: let the device pick its default still size.
  candidates.push(null);
  return candidates;
}

async function probeWithTakePhoto(imageCapture: ImageCaptureLike): Promise<{ width: number; height: number } | null> {
  let announced: { width: number; height: number } | null = null;
  try {
    const capabilities = await imageCapture.getPhotoCapabilities();
    const width = capabilities.imageWidth?.max;
    const height = capabilities.imageHeight?.max;
    if (width && height) announced = { width, height };
  } catch {
    // Capabilities are optional: fall back to the candidate list.
  }
  for (const candidate of candidateSizes(announced)) {
    try {
      const blob = await imageCapture.takePhoto(candidate ? { imageWidth: candidate.width, imageHeight: candidate.height } : undefined);
      // The first photo that succeeds is the largest the device accepts; the temporary photo is discarded.
      return landscape(await measureImage(blob));
    } catch {
      // Try the next, smaller size.
    }
  }
  return null;
}

async function probeWithStream(): Promise<{ size: { width: number; height: number }; deviceId: string }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: STREAM_PROBE_SIZE.width }, height: { ideal: STREAM_PROBE_SIZE.height } },
    audio: false,
  });
  try {
    const settings = stream.getVideoTracks()[0]?.getSettings();
    if (!settings?.width || !settings.height) throw new Error('The camera did not report its resolution.');
    return { size: landscape({ width: settings.width, height: settings.height }), deviceId: settings.deviceId ?? '' };
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

/**
 * Measures the largest photo the device camera can produce. Photos taken here are temporary: only their
 * dimensions are kept. Prefers still capture (`ImageCapture.takePhoto`), falls back to the video stream size.
 */
export function probeCameraMaxResolution(timeoutMs = PROBE_TIMEOUT_MS): Promise<CameraMaxResolution> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The camera test did not finish within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
  });
  return Promise.race([probe(), timeout]).finally(() => clearTimeout(timer));
}

async function probe(): Promise<CameraMaxResolution> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('navigator.mediaDevices.getUserMedia is unavailable.');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  let measured: { width: number; height: number } | null = null;
  let deviceId = '';
  let method: CameraMaxResolutionMethod = 'takePhoto';
  try {
    const track = stream.getVideoTracks()[0];
    deviceId = track?.getSettings().deviceId ?? '';
    const imageCapture = track ? createImageCapture(track) : null;
    if (imageCapture) measured = await probeWithTakePhoto(imageCapture);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
  if (!measured) {
    const result = await probeWithStream();
    measured = result.size;
    deviceId = result.deviceId || deviceId;
    method = 'stream';
  }
  return { key: CAMERA_MAX_RESOLUTION_KEY, ...measured, method, deviceId, measuredAt: new Date().toISOString() };
}

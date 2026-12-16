import { fitWithin, probeCameraMaxResolution, readJpegSize } from './camera-resolution';

/** Minimal JPEG header: SOI, an APP1 segment, then SOF0 carrying the dimensions. */
function jpegHeader(width: number, height: number): Blob {
  const app1 = [0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return new Blob([new Uint8Array([0xff, 0xd8, ...app1, ...sof0, 0xff, 0xd9])], { type: 'image/jpeg' });
}

describe('fitWithin', () => {
  it('scales the long side down to the limit and keeps the aspect ratio', () => {
    expect(fitWithin(4000, 3000, 1500)).toEqual({ width: 1500, height: 1125 });
    expect(fitWithin(3000, 4000, 1500)).toEqual({ width: 1125, height: 1500 });
  });

  it('never enlarges a small source', () => {
    expect(fitWithin(1000, 800, 1500)).toEqual({ width: 1000, height: 800 });
  });
});

describe('readJpegSize', () => {
  it('reads the dimensions from the SOF marker without decoding', async () => {
    expect(await readJpegSize(jpegHeader(8160, 6120))).toEqual({ width: 8160, height: 6120 });
  });

  it('returns null for data that is not a JPEG', async () => {
    expect(await readJpegSize(new Blob([new Uint8Array([1, 2, 3, 4, 5])]))).toBeNull();
  });
});

describe('probeCameraMaxResolution', () => {
  const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const imageCapture = Object.getOwnPropertyDescriptor(globalThis, 'ImageCapture');
  let stopped: number;

  function stubCamera(options: { takePhoto?: (settings?: { imageWidth?: number; imageHeight?: number }) => Promise<Blob>; capabilities?: unknown; streamSize?: { width: number; height: number } }): void {
    stopped = 0;
    const track = {
      stop: () => { stopped += 1; },
      getSettings: () => ({ deviceId: 'camera-1', ...options.streamSize }),
    };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });
    if (options.takePhoto) {
      class FakeImageCapture {
        getPhotoCapabilities = vi.fn().mockResolvedValue(options.capabilities ?? {});
        takePhoto = vi.fn(options.takePhoto);
      }
      Object.defineProperty(globalThis, 'ImageCapture', { configurable: true, writable: true, value: FakeImageCapture });
    } else {
      delete (globalThis as { ImageCapture?: unknown }).ImageCapture;
    }
  }

  afterEach(() => {
    if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
    else delete (navigator as { mediaDevices?: MediaDevices }).mediaDevices;
    if (imageCapture) Object.defineProperty(globalThis, 'ImageCapture', imageCapture);
    else delete (globalThis as { ImageCapture?: unknown }).ImageCapture;
  });

  it('stores the size of the photo actually taken, not only the announced one', async () => {
    stubCamera({
      capabilities: { imageWidth: { max: 8160 }, imageHeight: { max: 6120 } },
      takePhoto: async (settings) => jpegHeader(settings?.imageWidth === 8160 ? 4080 : 1920, settings?.imageWidth === 8160 ? 3060 : 1080),
    });

    const result = await probeCameraMaxResolution();

    expect(result).toMatchObject({ key: 'cameraMaxResolution', width: 4080, height: 3060, method: 'takePhoto', deviceId: 'camera-1' });
    expect(stopped).toBeGreaterThan(0);
  });

  it('tries smaller sizes when the announced size cannot be taken', async () => {
    stubCamera({
      capabilities: { imageWidth: { max: 8160 }, imageHeight: { max: 6120 } },
      takePhoto: async (settings) => {
        if ((settings?.imageWidth ?? 0) > 4080) throw new Error('out of memory');
        return jpegHeader(settings?.imageWidth ?? 0, settings?.imageHeight ?? 0);
      },
    });

    const result = await probeCameraMaxResolution();

    expect(result).toMatchObject({ width: 4080, height: 3060, method: 'takePhoto' });
  });

  it('normalizes a portrait photo to landscape dimensions', async () => {
    stubCamera({ takePhoto: async () => jpegHeader(3060, 4080) });

    expect(await probeCameraMaxResolution()).toMatchObject({ width: 4080, height: 3060 });
  });

  it('falls back to the stream size when still capture is unavailable', async () => {
    stubCamera({ streamSize: { width: 3840, height: 2160 } });

    const result = await probeCameraMaxResolution();

    expect(result).toMatchObject({ width: 3840, height: 2160, method: 'stream' });
    expect(stopped).toBeGreaterThan(0);
  });

  it('rejects when camera access is refused', async () => {
    stubCamera({});
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('NotAllowedError'));

    await expect(probeCameraMaxResolution()).rejects.toThrow('NotAllowedError');
  });
});

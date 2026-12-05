export interface SensorPermissionResult {
  cameraGranted: boolean;
  imuGranted: boolean;
  stream: MediaStream | null;
  errorMessage: string | null;
  isSecureContext: boolean;
}

interface DeviceOrientationEventiOS extends DeviceOrientationEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

/**
 * Request Camera (rear environment 1080p@30fps preferred) and iOS DeviceOrientation
 * permissions directly inside a user tap handler (required by iPhone Safari).
 */
export async function requestCameraAndImuPermissions(): Promise<SensorPermissionResult> {
  const isSecure = typeof window !== 'undefined' ? window.isSecureContext : false;
  if (!isSecure) {
    return {
      cameraGranted: false,
      imuGranted: false,
      stream: null,
      isSecureContext: false,
      errorMessage: 'HTTPS is required by iPhone Safari for camera and motion sensor access.',
    };
  }

  let imuGranted = false;
  try {
    const devOrient = DeviceOrientationEvent as unknown as DeviceOrientationEventiOS;
    if (typeof devOrient !== 'undefined' && typeof devOrient.requestPermission === 'function') {
      const resp = await devOrient.requestPermission();
      imuGranted = resp === 'granted';
    } else {
      // Non-iOS or browsers that don't gate DeviceOrientationEvent behind requestPermission
      imuGranted = true;
    }
  } catch {
    imuGranted = false;
  }

  let stream: MediaStream | null = null;
  let cameraGranted = false;
  let errorMessage: string | null = null;

  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
      cameraGranted = true;
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? `Camera access failed: ${err.message}`
          : 'Camera access was denied.';
    }
  } else {
    errorMessage = 'Camera API (getUserMedia) is not available in this browser.';
  }

  return {
    cameraGranted,
    imuGranted,
    stream,
    errorMessage,
    isSecureContext: isSecure,
  };
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

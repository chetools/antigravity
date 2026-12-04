import type { GpuBackend } from '../types/models';

export interface GpuCapabilities {
  preferredBackend: GpuBackend;
  hasWebGPU: boolean;
  hasWebGL2: boolean;
  adapterInfo: string;
}

let cachedCapabilities: GpuCapabilities | null = null;

export async function detectGpuCapabilities(): Promise<GpuCapabilities> {
  if (cachedCapabilities) return cachedCapabilities;

  let hasWebGPU = false;
  let adapterInfo = 'CPU Reference';

  if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      if (adapter) {
        hasWebGPU = true;
        const info = (adapter as unknown as { info?: { vendor?: string; architecture?: string } }).info;
        adapterInfo = info?.vendor
          ? `WebGPU (${info.vendor} ${info.architecture ?? ''})`.trim()
          : 'WebGPU Adapter Ready';
      }
    } catch {
      hasWebGPU = false;
    }
  }

  let hasWebGL2 = false;
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      if (gl) {
        hasWebGL2 = true;
        if (!hasWebGPU) {
          adapterInfo = 'WebGL2 Fragment Fallback';
        }
      }
    } catch {
      hasWebGL2 = false;
    }
  }

  const preferredBackend: GpuBackend = hasWebGPU
    ? 'WebGPU'
    : hasWebGL2
      ? 'WebGL2 Fallback'
      : 'CPU Reference';

  cachedCapabilities = {
    preferredBackend,
    hasWebGPU,
    hasWebGL2,
    adapterInfo,
  };
  return cachedCapabilities;
}

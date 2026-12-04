import type { AdaptiveWeights, FrustumParams } from '../types/models';
import type { PrecomputedViewData } from './cpuReference';
import { REVERSE_RAYTRACE_COMPUTE_WGSL } from './rayTraceWgsl';

export interface GpuHypothesisInput {
  heightMm: number;
  deltaPitchRad: number;
}

export interface GpuHypothesisOutput {
  totalScore: number;
  tirScore: number;
  flipScore: number;
}

/**
 * WebGPU Compute Engine executing the two-pass reverse ray-tracing pipeline
 * (Spec Section 7.1 & 7.2). Releases all temporary textures and buffers promptly
 * to stay well below iPhone Safari's memory ceiling.
 */
export class WebGpuRayTraceEngine {
  private device: GPUDevice | null = null;
  private pipeline: GPUComputePipeline | null = null;
  private bindGroupLayout: GPUBindGroupLayout | null = null;

  async init(): Promise<boolean> {
    if (this.device && this.pipeline) return true;
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      if (!adapter) return false;
      this.device = await adapter.requestDevice();

      const shaderModule = this.device.createShaderModule({
        code: REVERSE_RAYTRACE_COMPUTE_WGSL,
      });

      this.pipeline = this.device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: shaderModule,
          entryPoint: 'main',
        },
      });
      this.bindGroupLayout = this.pipeline.getBindGroupLayout(0);
      return true;
    } catch {
      this.device = null;
      this.pipeline = null;
      return false;
    }
  }

  async evaluateBatch(
    views: PrecomputedViewData[],
    frustum: FrustumParams,
    weights: AdaptiveWeights,
    hypotheses: GpuHypothesisInput[]
  ): Promise<GpuHypothesisOutput[] | null> {
    const ready = await this.init();
    if (!ready || !this.device || !this.pipeline || !this.bindGroupLayout) return null;
    if (views.length === 0 || hypotheses.length === 0) return [];

    const device = this.device;
    const width = views[0].width;
    const height = views[0].height;
    const numViews = views.length;
    const numHyp = hypotheses.length;
    const primaryBbox = views[0].pose.cupBboxPx;
    const roiW = Math.max(8, Math.round(primaryBbox[2]));
    const roiH = Math.max(8, Math.round(primaryBbox[3]));

    // 1. Pack uniform buffer (16 x 4 bytes = 64 bytes)
    const uniformBufData = new ArrayBuffer(64);
    const uf = new Float32Array(uniformBufData);
    const uu = new Uint32Array(uniformBufData);
    uf[0] = frustum.rOut0;
    uf[1] = frustum.sOut;
    uf[2] = frustum.rIn0;
    uf[3] = frustum.sIn;
    uf[4] = frustum.zFloor;
    uf[5] = frustum.heightMm;
    uf[6] = frustum.nGlass;
    uf[7] = frustum.nLiquid;
    uu[8] = numViews;
    uu[9] = numHyp;
    uu[10] = width;
    uu[11] = height;
    uf[12] = weights.wMv;
    uf[13] = weights.wFlip;
    uf[14] = weights.wTir;
    uf[15] = (frustum.rOut0 + frustum.sOut * frustum.heightMm) * 4.0;

    const uniformBuffer = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniformBuffer, 0, uniformBufData);

    // 2. Pack CameraPose storage buffer (7 vec4<f32> = 28 floats per view)
    const poseFloats = new Float32Array(numViews * 28);
    for (let i = 0; i < numViews; i++) {
      const p = views[i].pose;
      const o = i * 28;
      poseFloats[o + 0] = p.fx;
      poseFloats[o + 1] = p.fy;
      poseFloats[o + 2] = p.cx;
      poseFloats[o + 3] = p.cy;

      poseFloats[o + 4] = p.origin[0];
      poseFloats[o + 5] = p.origin[1];
      poseFloats[o + 6] = p.origin[2];
      poseFloats[o + 7] = p.pitchRad;

      poseFloats[o + 8] = p.basisRight[0];
      poseFloats[o + 9] = p.basisRight[1];
      poseFloats[o + 10] = p.basisRight[2];
      poseFloats[o + 11] = p.yawRad;

      poseFloats[o + 12] = p.basisDown[0];
      poseFloats[o + 13] = p.basisDown[1];
      poseFloats[o + 14] = p.basisDown[2];
      poseFloats[o + 15] = 0;

      poseFloats[o + 16] = p.basisForward[0];
      poseFloats[o + 17] = p.basisForward[1];
      poseFloats[o + 18] = p.basisForward[2];
      poseFloats[o + 19] = 0;

      poseFloats[o + 20] = p.cupBboxPx[0];
      poseFloats[o + 21] = p.cupBboxPx[1];
      poseFloats[o + 22] = p.cupBboxPx[2];
      poseFloats[o + 23] = p.cupBboxPx[3];

      poseFloats[o + 24] = p.flankBoundsPx[0];
      poseFloats[o + 25] = p.flankBoundsPx[1];
      poseFloats[o + 26] = p.flankBoundsPx[2];
      poseFloats[o + 27] = p.flankBoundsPx[3];
    }
    const poseBuffer = device.createBuffer({
      size: poseFloats.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(poseBuffer, 0, poseFloats);

    // 3. Pack Hypotheses storage buffer (4 floats per hypothesis)
    const hypFloats = new Float32Array(numHyp * 4);
    for (let i = 0; i < numHyp; i++) {
      hypFloats[i * 4 + 0] = hypotheses[i].heightMm;
      hypFloats[i * 4 + 1] = hypotheses[i].deltaPitchRad;
    }
    const hypBuffer = device.createBuffer({
      size: hypFloats.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(hypBuffer, 0, hypFloats);

    // 4. Upload texture_2d_array<f32> via rgba8unorm (R=luma, G=|gx|, B=|gy|, A=gradMag)
    const texture = device.createTexture({
      size: [width, height, numViews],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const layerBytes = new Uint8Array(width * height * 4);
    for (let v = 0; v < numViews; v++) {
      const vd = views[v];
      for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        layerBytes[o] = Math.min(255, Math.max(0, Math.round(vd.luma[i] * 255)));
        layerBytes[o + 1] = Math.min(255, Math.max(0, Math.round(Math.abs(vd.gx[i]) * 255)));
        layerBytes[o + 2] = Math.min(255, Math.max(0, Math.round(Math.abs(vd.gy[i]) * 255)));
        layerBytes[o + 3] = Math.min(255, Math.max(0, Math.round(vd.mag[i] * 255)));
      }
      device.queue.writeTexture(
        { texture, origin: [0, 0, v] },
        layerBytes,
        { bytesPerRow: width * 4, rowsPerImage: height },
        [width, height, 1]
      );
    }

    const sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    // 5. Output atomic score buffer (4 x i32 = 16 bytes per hypothesis)
    const outBytes = numHyp * 16;
    const scoreBuffer = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(scoreBuffer, 0, new Int32Array(numHyp * 4));

    const readbackBuffer = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const bindGroup = device.createBindGroup({
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: poseBuffer } },
        {
          binding: 2,
          resource: texture.createView({ dimension: '2d-array' }),
        },
        { binding: 3, resource: sampler },
        { binding: 4, resource: { buffer: scoreBuffer } },
        { binding: 5, resource: { buffer: hypBuffer } },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(roiW / 8), Math.ceil(roiH / 8), numHyp);
    pass.end();

    encoder.copyBufferToBuffer(scoreBuffer, 0, readbackBuffer, 0, outBytes);
    device.queue.submit([encoder.finish()]);

    await readbackBuffer.mapAsync(GPUMapMode.READ);
    const mapped = new Int32Array(readbackBuffer.getMappedRange().slice(0));
    readbackBuffer.unmap();

    // Release GPU buffers/textures immediately to protect iPhone Safari memory ceiling
    uniformBuffer.destroy();
    poseBuffer.destroy();
    hypBuffer.destroy();
    scoreBuffer.destroy();
    readbackBuffer.destroy();
    texture.destroy();

    const results: GpuHypothesisOutput[] = [];
    for (let i = 0; i < numHyp; i++) {
      const scoreFixed = mapped[i * 4 + 0];
      const weightFixed = Math.max(1, mapped[i * 4 + 1]);
      const tirFixed = mapped[i * 4 + 2];
      const flipFixed = mapped[i * 4 + 3];
      results.push({
        totalScore: scoreFixed / weightFixed,
        tirScore: tirFixed / weightFixed,
        flipScore: flipFixed / weightFixed,
      });
    }
    return results;
  }
}

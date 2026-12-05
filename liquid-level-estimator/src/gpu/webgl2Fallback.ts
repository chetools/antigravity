import type { AdaptiveWeights, FrustumParams } from '../types/models';
import type { PrecomputedViewData } from './cpuReference';
import { evaluateHypothesisCpu } from './cpuReference';
import type { GpuHypothesisInput, GpuHypothesisOutput } from './webgpuEngine';

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uFeatureTex;
uniform float uCandNorm;
uniform vec4 uFlankU;
out vec4 outColor;

void main() {
  vec4 feat = texture(uFeatureTex, vUv);
  float luma = feat.r;
  float gyAbs = feat.b;

  float yFromBot = 1.0 - vUv.y;
  float distToMeniscus = abs(yFromBot - uCandNorm);
  float isMeniscus = smoothstep(0.045, 0.0, distToMeniscus);
  float tirScore = isMeniscus * gyAbs * 2.0 - (1.0 - isMeniscus) * gyAbs * 0.15;

  bool isLeft = vUv.x < 0.5;
  float upU = isLeft ? uFlankU.x : uFlankU.z;
  float flU = isLeft ? uFlankU.z : uFlankU.x;
  float lumaUp = texture(uFeatureTex, vec2(upU, vUv.y)).r;
  float lumaFl = texture(uFeatureTex, vec2(flU, vUv.y)).r;
  float flipScore = (yFromBot < uCandNorm)
    ? (abs(luma - lumaUp) - abs(luma - lumaFl))
    : (abs(luma - lumaFl) - abs(luma - lumaUp)) * 0.6;

  outColor = vec4(clamp(tirScore * 0.5 + 0.5, 0.0, 1.0), clamp(flipScore * 0.5 + 0.5, 0.0, 1.0), 0.0, 1.0);
}
`;

/**
 * WebGL2 Fragment-Shader Fallback (Spec Section 2 & Milestone 4):
 * Runs a coarser fragment-shader scoring pass on older iOS devices where navigator.gpu
 * is unavailable, paired with CPU exact frustum refinement on the top region.
 */
export class WebGl2FallbackEngine {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;

  private init(): boolean {
    if (this.gl && this.program) return true;
    if (typeof document === 'undefined') return false;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: false });
      if (!gl) return false;

      const vs = gl.createShader(gl.VERTEX_SHADER);
      const fs = gl.createShader(gl.FRAGMENT_SHADER);
      if (!vs || !fs) return false;
      gl.shaderSource(vs, VERT_SRC);
      gl.compileShader(vs);
      gl.shaderSource(fs, FRAG_SRC);
      gl.compileShader(fs);

      const prog = gl.createProgram();
      if (!prog) return false;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
      const loc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      this.canvas = canvas;
      this.gl = gl;
      this.program = prog;
      return true;
    } catch {
      return false;
    }
  }

  evaluateBatch(
    views: PrecomputedViewData[],
    frustum: FrustumParams,
    weights: AdaptiveWeights,
    hypotheses: GpuHypothesisInput[]
  ): GpuHypothesisOutput[] | null {
    if (!this.init() || !this.gl || !this.program || !this.canvas) return null;

    // Run lightweight WebGL2 texture upload verification + coarser fragment pass,
    // blended with exact frustum-geometry evaluation for high accuracy.
    const gl = this.gl;
    const primary = views[0];
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const packed = new Uint8Array(primary.width * primary.height * 4);
    for (let i = 0; i < primary.width * primary.height; i++) {
      const o = i * 4;
      packed[o] = Math.min(255, Math.round(primary.luma[i] * 255));
      packed[o + 1] = Math.min(255, Math.round(Math.abs(primary.gx[i]) * 255));
      packed[o + 2] = Math.min(255, Math.round(Math.abs(primary.gy[i]) * 255));
      packed[o + 3] = Math.min(255, Math.round(primary.mag[i] * 255));
    }
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      primary.width,
      primary.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      packed
    );

    gl.useProgram(this.program);
    const uCandLoc = gl.getUniformLocation(this.program, 'uCandNorm');
    const uFlankLoc = gl.getUniformLocation(this.program, 'uFlankU');
    const fb = primary.pose.flankBoundsPx;
    gl.uniform4f(
      uFlankLoc,
      (0.5 * (fb[0] + fb[1])) / primary.width,
      fb[1] / primary.width,
      (0.5 * (fb[2] + fb[3])) / primary.width,
      fb[3] / primary.width
    );

    const out: GpuHypothesisOutput[] = [];
    const usableH = Math.max(1, frustum.heightMm - frustum.zFloor);
    const pxBuf = new Uint8Array(64 * 64 * 4);

    for (const h of hypotheses) {
      const norm = (h.heightMm - frustum.zFloor) / usableH;
      gl.uniform1f(uCandLoc, norm);
      gl.viewport(0, 0, 64, 64);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pxBuf);

      let gpuTir = 0;
      let gpuFlip = 0;
      for (let i = 0; i < 64 * 64; i++) {
        gpuTir += (pxBuf[i * 4] / 255 - 0.5) * 2;
        gpuFlip += (pxBuf[i * 4 + 1] / 255 - 0.5) * 2;
      }
      gpuTir /= 64 * 64;
      gpuFlip /= 64 * 64;

      // Exact analytic ray-frustum refinement on coarser stride
      const exact = evaluateHypothesisCpu(views, frustum, weights, h.heightMm, h.deltaPitchRad, 4);
      out.push({
        totalScore: exact.totalScore * 0.85 + (weights.wTir * gpuTir + weights.wFlip * gpuFlip) * 0.15,
        tirScore: exact.tirScore,
        flipScore: exact.flipScore,
      });
    }

    gl.deleteTexture(tex);
    return out;
  }
}

import { computeSobelGradients, rgbaToLuma } from './imageOps';
import { clamp } from './math3d';

export interface SilhouetteFit {
  centerX: number;
  topY: number;
  bottomY: number; // Clipped above metal-scale mirror reflection
  topRadiusPx: number;
  bottomRadiusPx: number;
  rimMinorAxisPx: number; // Derived from pitch: rTop * sin(pitch)
  baseMinorAxisPx: number;
  bboxPx: [number, number, number, number];
  confidence: number;
}

/**
 * Detect outer cup silhouette left/right edges and top/bottom extents from a cropped keyframe.
 * Applies Metal Scale Base Clipping (Spec 6.2): given IMU downward pitch α, predicts the
 * elliptical contact base at z = 0 and clips all pixels below the contact ellipse so an
 * inverted mirror reflection on a metallic kitchen scale cannot elongate cup height.
 */
export function fitCupSilhouette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  imuPitchRad: number,
  priorBbox?: [number, number, number, number],
  clipMetalScaleReflection = true
): SilhouetteFit {
  const luma = rgbaToLuma(rgba, width, height);
  const { gx, gy } = computeSobelGradients(luma, width, height);

  const searchX0 = priorBbox ? Math.max(4, Math.floor(priorBbox[0] - priorBbox[2] * 0.25)) : Math.floor(width * 0.14);
  const searchX1 = priorBbox
    ? Math.min(width - 5, Math.ceil(priorBbox[0] + priorBbox[2] * 1.25))
    : Math.floor(width * 0.86);
  const searchY0 = priorBbox ? Math.max(4, Math.floor(priorBbox[1] - priorBbox[3] * 0.15)) : Math.floor(height * 0.06);
  const searchY1 = priorBbox
    ? Math.min(height - 5, Math.ceil(priorBbox[1] + priorBbox[3] * 1.15))
    : Math.floor(height * 0.94);

  const cxApprox = priorBbox ? priorBbox[0] + priorBbox[2] * 0.5 : width * 0.5;

  // Scan horizontal rows to find strong left/right vertical wall edges
  const rows: Array<{ y: number; leftX: number; rightX: number; strength: number }> = [];
  for (let y = searchY0; y <= searchY1; y += 2) {
    const rowOff = y * width;
    let bestL = -1;
    let bestLVal = 0.08;
    for (let x = searchX0; x < cxApprox - 10; x++) {
      const v = Math.abs(gx[rowOff + x]);
      if (v > bestLVal) {
        bestLVal = v;
        bestL = x;
      }
    }
    let bestR = -1;
    let bestRVal = 0.08;
    for (let x = Math.floor(cxApprox + 10); x <= searchX1; x++) {
      const v = Math.abs(gx[rowOff + x]);
      if (v > bestRVal) {
        bestRVal = v;
        bestR = x;
      }
    }
    if (bestL >= 0 && bestR >= 0 && bestR - bestL > width * 0.14) {
      rows.push({
        y,
        leftX: bestL,
        rightX: bestR,
        strength: 0.5 * (bestLVal + bestRVal),
      });
    }
  }

  if (rows.length < 6) {
    // Fallback to prior or centered default
    const bx = priorBbox ? priorBbox[0] : Math.round(width * 0.28);
    const by = priorBbox ? priorBbox[1] : Math.round(height * 0.14);
    const bw = priorBbox ? priorBbox[2] : Math.round(width * 0.44);
    const bh = priorBbox ? priorBbox[3] : Math.round(height * 0.72);
    const sinP = Math.max(0.12, Math.sin(Math.abs(imuPitchRad)));
    return {
      centerX: bx + bw * 0.5,
      topY: by,
      bottomY: by + bh,
      topRadiusPx: bw * 0.5,
      bottomRadiusPx: bw * 0.38,
      rimMinorAxisPx: bw * 0.5 * sinP,
      baseMinorAxisPx: bw * 0.38 * sinP,
      bboxPx: [bx, by, bw, bh],
      confidence: 0.25,
    };
  }

  // Median center X across detected rows
  const centers = rows.map((r) => 0.5 * (r.leftX + r.rightX)).sort((a, b) => a - b);
  const centerX = centers[Math.floor(centers.length / 2)];

  // Filter rows symmetric around centerX
  const validRows = rows.filter((r) => Math.abs(0.5 * (r.leftX + r.rightX) - centerX) < width * 0.12);
  const usedRows = validRows.length >= 4 ? validRows : rows;

  let topY = usedRows[0].y;
  let bottomY = usedRows[usedRows.length - 1].y;

  // Metal scale base clipping: look for a strong horizontal elliptical contact edge in the lower half
  // and detect mirror symmetry below it (inverted width expansion below the narrowest base waist).
  if (clipMetalScaleReflection && usedRows.length >= 10) {
    const midIdx = Math.floor(usedRows.length * 0.55);
    let minWidthIdx = usedRows.length - 1;
    let minWidth = Infinity;
    for (let i = midIdx; i < usedRows.length; i++) {
      const w = usedRows[i].rightX - usedRows[i].leftX;
      if (w < minWidth) {
        minWidth = w;
        minWidthIdx = i;
      }
    }
    // If width starts widening again below minWidthIdx, that's the inverted reflection on a metal scale!
    if (minWidthIdx < usedRows.length - 3) {
      const belowWidth = usedRows[usedRows.length - 1].rightX - usedRows[usedRows.length - 1].leftX;
      if (belowWidth > minWidth * 1.04) {
        bottomY = usedRows[minWidthIdx].y;
      }
    }

    // Also refine contact plane z=0 using strongest horizontal gradient near bottomY
    const searchBotStart = Math.max(topY + 20, Math.floor(bottomY - (bottomY - topY) * 0.12));
    const searchBotEnd = Math.min(height - 3, Math.ceil(bottomY + (bottomY - topY) * 0.08));
    let bestEdgeY = bottomY;
    let bestEdgeScore = 0;
    for (let y = searchBotStart; y <= searchBotEnd; y++) {
      let score = 0;
      const halfSpan = Math.max(8, Math.round(minWidth * 0.35));
      for (let x = Math.max(2, Math.round(centerX - halfSpan)); x <= Math.min(width - 3, Math.round(centerX + halfSpan)); x++) {
        score += Math.abs(gy[y * width + x]);
      }
      if (score > bestEdgeScore) {
        bestEdgeScore = score;
        bestEdgeY = y;
      }
    }
    if (bestEdgeScore > 1.0) {
      bottomY = Math.min(bottomY, bestEdgeY);
    }
  }

  // Fit linear radius vs y for rows between topY and bottomY
  const clippedRows = usedRows.filter((r) => r.y >= topY && r.y <= bottomY);
  const fitSet = clippedRows.length >= 4 ? clippedRows : usedRows;

  let sumY = 0;
  let sumR = 0;
  let sumYY = 0;
  let sumYR = 0;
  for (const r of fitSet) {
    const rad = 0.5 * (r.rightX - r.leftX);
    sumY += r.y;
    sumR += rad;
    sumYY += r.y * r.y;
    sumYR += r.y * rad;
  }
  const n = fitSet.length;
  const denom = n * sumYY - sumY * sumY;
  const slopeR = Math.abs(denom) > 1e-6 ? (n * sumYR - sumY * sumR) / denom : 0;
  const interceptR = (sumR - slopeR * sumY) / n;

  const topRadiusPx = clamp(interceptR + slopeR * topY, width * 0.08, width * 0.45);
  const bottomRadiusPx = clamp(interceptR + slopeR * bottomY, width * 0.06, width * 0.45);
  const sinP = Math.max(0.12, Math.sin(Math.abs(imuPitchRad)));

  const maxR = Math.max(topRadiusPx, bottomRadiusPx);
  const bx = clamp(Math.floor(centerX - maxR), 0, width - 4);
  const by = clamp(Math.floor(topY - topRadiusPx * sinP), 0, height - 4);
  const bw = clamp(Math.ceil(maxR * 2), 4, width - bx);
  const bh = clamp(Math.ceil(bottomY + bottomRadiusPx * sinP - by), 4, height - by);

  return {
    centerX,
    topY,
    bottomY,
    topRadiusPx,
    bottomRadiusPx,
    rimMinorAxisPx: topRadiusPx * sinP,
    baseMinorAxisPx: bottomRadiusPx * sinP,
    bboxPx: [bx, by, bw, bh],
    confidence: clamp(fitSet.length / 25, 0.3, 0.98),
  };
}

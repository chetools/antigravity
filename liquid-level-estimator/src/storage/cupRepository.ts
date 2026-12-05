import type { CupProfile, DebugBundle } from '../types/models';

const DB_NAME = 'itemtype-gravity-liquid-estimator';
const DB_VERSION = 1;
const STORE_NAME = 'cupProfiles';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function listCupProfiles(): Promise<CupProfile[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as CupProfile[]).sort((a, b) =>
          b.createdAtIso.localeCompare(a.createdAtIso)
        );
        resolve(items);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to list profiles'));
    });
  } catch {
    return [];
  }
}

export async function saveCupProfile(profile: CupProfile): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(profile);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save profile'));
  });
}

export async function deleteCupProfile(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete profile'));
  });
}

export function validateCupProfileJson(raw: unknown): CupProfile {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid JSON: expected a CupProfile object.');
  }
  const obj = raw as Record<string, unknown>;
  const requiredStrings = ['id', 'name', 'createdAtIso'];
  for (const key of requiredStrings) {
    if (typeof obj[key] !== 'string' || !(obj[key] as string).trim()) {
      throw new Error(`Invalid CupProfile: missing string field "${key}".`);
    }
  }
  const requiredNumbers = [
    'glassRefractiveIndex',
    'emptyWeightGrams',
    'heightMm',
    'innerFloorHeightMm',
    'maxFillHeightMm',
  ];
  for (const key of requiredNumbers) {
    if (typeof obj[key] !== 'number' || !Number.isFinite(obj[key] as number)) {
      throw new Error(`Invalid CupProfile: missing numeric field "${key}".`);
    }
  }
  if (
    !Array.isArray(obj.axialKnotsNorm) ||
    !Array.isArray(obj.outerRadiusMm) ||
    !Array.isArray(obj.innerRadiusMm) ||
    obj.axialKnotsNorm.length < 2
  ) {
    throw new Error('Invalid CupProfile: axial geometry arrays are incomplete.');
  }
  if (!Array.isArray(obj.volumeCurve) || obj.volumeCurve.length < 2) {
    throw new Error('Invalid CupProfile: volumeCurve must contain at least 2 points.');
  }
  return obj as unknown as CupProfile;
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCupProfileJson(profile: CupProfile): void {
  const safeName = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cup';
  downloadJsonFile(`cup-profile-${safeName}.json`, profile);
}

export function exportDebugBundleJson(bundle: DebugBundle): void {
  const safeName = bundle.profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cup';
  downloadJsonFile(`debug-bundle-${safeName}.json`, bundle);
}

export function createDefaultSampleProfile(): CupProfile {
  const heightMm = 148;
  const innerFloorHeightMm = 14;
  const maxFillHeightMm = heightMm - innerFloorHeightMm;
  const rOut0 = 31;
  const rOutTop = 43;
  const rIn0 = 28;
  const rInTop = 40.5;
  const knots = 16;

  const axialKnotsNorm: number[] = [];
  const outerRadiusMm: number[] = [];
  const innerRadiusMm: number[] = [];

  for (let i = 0; i < knots; i++) {
    const t = i / (knots - 1);
    const z = t * heightMm;
    axialKnotsNorm.push(Number(t.toFixed(4)));
    outerRadiusMm.push(Number((rOut0 + t * (rOutTop - rOut0)).toFixed(2)));
    const zIn = Math.max(0, z - innerFloorHeightMm);
    const tIn = zIn / maxFillHeightMm;
    innerRadiusMm.push(Number((rIn0 + tIn * (rInTop - rIn0)).toFixed(2)));
  }

  const volumeCurve = [];
  const steps = 21;
  for (let i = 0; i < steps; i++) {
    const fillPercent = (i / (steps - 1)) * 100;
    const h = innerFloorHeightMm + (fillPercent / 100) * maxFillHeightMm;
    const dz = h - innerFloorHeightMm;
    const rTop = rIn0 + (dz / maxFillHeightMm) * (rInTop - rIn0);
    // Frustum volume in mm^3 -> mL (divide by 1000)
    const volMl = ((Math.PI * dz) / 3) * (rIn0 * rIn0 + rIn0 * rTop + rTop * rTop) / 1000;
    volumeCurve.push({
      fillPercent: Number(fillPercent.toFixed(1)),
      heightMm: Number(h.toFixed(2)),
      volumeMl: Number(volMl.toFixed(2)),
      massGrams: Number(volMl.toFixed(2)),
    });
  }

  return {
    id: 'sample-pint-glass-v1',
    name: 'Standard Pint Glass (Sample)',
    createdAtIso: new Date().toISOString(),
    liquidPreset: { name: 'Water', refractiveIndex: 1.333, densityGPerMl: 1.0 },
    glassRefractiveIndex: 1.51,
    emptyWeightGrams: 342,
    isTaredWithCup: false,
    rimDiameterMm: 86,
    heightMm,
    innerFloorHeightMm,
    maxFillHeightMm,
    axialKnotsNorm,
    outerRadiusMm,
    innerRadiusMm,
    volumeCurve,
    calibrationDiagnostics: {
      numLevelsCaptured: 5,
      rmsVolumeResidualMl: 2.1,
      rmsHeightResidualMm: 0.7,
      quality: 'Good',
    },
  };
}

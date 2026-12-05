import { useRef, useState } from 'react';
import {
  deleteCupProfile,
  exportCupProfileJson,
  saveCupProfile,
  validateCupProfileJson,
} from '../../storage/cupRepository';
import type { CupProfile } from '../../types/models';

interface ProfileManagerProps {
  profiles: CupProfile[];
  onProfilesChanged: () => Promise<void>;
  onSelectForMeasure: (profile: CupProfile) => void;
}

export function ProfileManager({
  profiles,
  onProfilesChanged,
  onSelectForMeasure,
}: ProfileManagerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setStatusMsg(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const profile = validateCupProfileJson(parsed);
      await saveCupProfile(profile);
      await onProfilesChanged();
      setStatusMsg(`Imported "${profile.name}" into local IndexedDB.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to import profile JSON.');
    } finally {
      e.target.value = '';
    }
  };

  const handleDelete = async (profile: CupProfile) => {
    await deleteCupProfile(profile.id);
    await onProfilesChanged();
    setStatusMsg(`Deleted "${profile.name}".`);
  };

  return (
    <section className="panel stack" aria-labelledby="saved-cups-heading">
      <div className="row-between">
        <div>
          <h2 id="saved-cups-heading">Saved Cup Profiles</h2>
          <p className="hint" style={{ margin: 0 }}>
            Stored locally in IndexedDB (~3 KB each, zero camera images saved).
          </p>
        </div>
        <div className="row">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="visually-hidden"
            onChange={handleImportFile}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            Import JSON
          </button>
        </div>
      </div>

      {statusMsg && <div className="banner ok">{statusMsg}</div>}
      {errorMsg && <div className="banner error">{errorMsg}</div>}

      {profiles.length === 0 ? (
        <div className="panel-subtle" style={{ color: 'var(--muted)', fontSize: '0.9rem' }}>
          No cup profiles saved yet. Run Phase 1 Calibration or import a profile JSON.
        </div>
      ) : (
        <div className="stack" style={{ gap: '0.65rem' }}>
          {profiles.map((p) => {
            const maxVol = p.volumeCurve[p.volumeCurve.length - 1]?.volumeMl ?? 0;
            const qualClass =
              p.calibrationDiagnostics.quality === 'Good'
                ? 'good'
                : p.calibrationDiagnostics.quality === 'Fair'
                  ? 'fair'
                  : 'retake';
            return (
              <div key={p.id} className="panel-subtle row-between">
                <div>
                  <div className="row" style={{ gap: '0.5rem' }}>
                    <strong>{p.name}</strong>
                    <span className={`badge ${qualClass}`}>
                      {p.calibrationDiagnostics.quality}
                    </span>
                  </div>
                  <div className="mono hint" style={{ marginTop: '0.2rem' }}>
                    H={p.heightMm}mm · Base={p.innerFloorHeightMm}mm · n={p.glassRefractiveIndex} · Max≈{maxVol.toFixed(0)} mL ({p.liquidPreset.name})
                  </div>
                </div>
                <div className="row" style={{ gap: '0.45rem' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onSelectForMeasure(p)}
                  >
                    Measure
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => exportCupProfileJson(p)}
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => handleDelete(p)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

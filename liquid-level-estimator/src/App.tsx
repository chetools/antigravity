import { useCallback, useEffect, useState } from 'react';
import { detectGpuCapabilities } from './gpu/capabilities';
import {
  createDefaultSampleProfile,
  listCupProfiles,
  saveCupProfile,
} from './storage/cupRepository';
import type { CupProfile, GpuBackend } from './types/models';
import { TopNav, type AppView } from './ui/components/TopNav';
import { CalibrationWizard } from './ui/views/CalibrationWizard';
import { HomeView } from './ui/views/HomeView';
import { MeasurementWizard } from './ui/views/MeasurementWizard';
import { SyntheticBenchView } from './ui/views/SyntheticBenchView';

export function App() {
  const [view, setView] = useState<AppView>('home');
  const [profiles, setProfiles] = useState<CupProfile[]>([]);
  const [selectedMeasureProfileId, setSelectedMeasureProfileId] = useState<string | undefined>();
  const [backend, setBackend] = useState<GpuBackend>('CPU Reference');
  const [adapterInfo, setAdapterInfo] = useState<string>('Detecting…');

  const refreshProfiles = useCallback(async () => {
    const stored = await listCupProfiles();
    if (stored.length === 0) {
      // Seed one sample pint glass profile so users can immediately try Measure & Synthetic Bench
      const sample = createDefaultSampleProfile();
      try {
        await saveCupProfile(sample);
        setProfiles([sample]);
      } catch {
        setProfiles([sample]);
      }
    } else {
      setProfiles(stored);
    }
  }, []);

  useEffect(() => {
    void refreshProfiles();
    void detectGpuCapabilities().then((caps) => {
      setBackend(caps.preferredBackend);
      setAdapterInfo(caps.adapterInfo);
    });
  }, [refreshProfiles]);

  const handleSelectForMeasure = (profile: CupProfile) => {
    setSelectedMeasureProfileId(profile.id);
    setView('measure');
  };

  return (
    <div className="app-shell">
      <TopNav currentView={view} backend={backend} onNavigate={setView} />

      <main className="main-content">
        {view === 'home' && (
          <HomeView
            profiles={profiles}
            backend={backend}
            adapterInfo={adapterInfo}
            onNavigate={setView}
            onProfilesChanged={refreshProfiles}
            onSelectForMeasure={handleSelectForMeasure}
          />
        )}

        {view === 'calibrate' && (
          <CalibrationWizard
            backend={backend}
            onProfileSaved={async (saved) => {
              await refreshProfiles();
              setSelectedMeasureProfileId(saved.id);
              setView('home');
            }}
            onCancel={() => setView('home')}
          />
        )}

        {view === 'measure' && (
          <MeasurementWizard
            profiles={profiles}
            initialProfileId={selectedMeasureProfileId}
            onGoToCalibrate={() => setView('calibrate')}
          />
        )}

        {view === 'synthetic' && <SyntheticBenchView profiles={profiles} />}
      </main>
    </div>
  );
}
export default App;

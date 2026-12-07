import { describe, expect, it } from 'vitest';
import {
  createInitialStoreState,
  createPendingTake,
  projectStoreReducer,
} from './projectReducer';
import { SerializedProjectSession, StreamInfo } from '../types/project';

function mockStream(): StreamInfo {
  return {
    videoCodec: 'avc',
    videoCodecString: 'avc1.640028',
    width: 1280,
    height: 720,
    fps: 30,
    rotation: 0,
    descriptionHex: '',
    audioCodec: 'aac',
    sampleRate: 48000,
    channels: 2,
    audioTracks: [
      { trackIndex: 0, id: 1, codec: 'aac', sampleRate: 48000, channels: 2, language: null, name: 'Track 1' },
    ],
  };
}

describe('projectStoreReducer', () => {
  it('ingests, scans, edits manual markers, toggles segments, and supports undo/redo', () => {
    let store = createInitialStoreState();
    const file1 = new File(['a'], '2026-12-04 10-00-02.mp4', { type: 'video/mp4' });
    const file2 = new File(['b'], '2026-12-04 10-00-01.mp4', { type: 'video/mp4' });
    const take1 = createPendingTake(file1, store.present.settings, 'take-1');
    const take2 = createPendingTake(file2, store.present.settings, 'take-2');

    store = projectStoreReducer(store, { type: 'ADD_TAKES', takes: [take1, take2] });
    // Sorted chronologically by OBS timestamp: take-2 before take-1
    expect(store.present.takes.map((t) => t.id)).toEqual(['take-2', 'take-1']);
    expect(store.present.activeTakeId).toBe('take-2');

    store = projectStoreReducer(store, {
      type: 'COMPLETE_TAKE_SCAN',
      takeId: 'take-2',
      duration: 10,
      streamInfo: mockStream(),
      waveformPeaks: new Float32Array(800),
    });

    const readyTake = store.present.takes[0];
    expect(readyTake.scanStatus).toBe('ready');
    expect(readyTake.markers).toHaveLength(0);
    // No markers yet: the whole take is a single kept segment
    expect(readyTake.segments.map((s) => s.excluded)).toEqual([false]);

    // Non-undoable action does not pollute history stack
    const pastLenBefore = store.past.length;
    store = projectStoreReducer(store, { type: 'TOGGLE_TRIM_APPLIED', value: true });
    expect(store.present.trimApplied).toBe(true);
    expect(store.past.length).toBe(pastLenBefore);

    // Manual markers govern segments: markers at 2s and 8s keep only [2, 8]
    store = projectStoreReducer(store, { type: 'ADD_MARKER', takeId: 'take-2', time: 2.0 });
    store = projectStoreReducer(store, { type: 'ADD_MARKER', takeId: 'take-2', time: 8.0 });
    expect(store.present.takes[0].markers).toHaveLength(2);
    expect(store.present.takes[0].segments.map((s) => s.excluded)).toEqual([true, false, true]);
    expect(store.past.length).toBe(pastLenBefore + 2);

    const middleSegId = store.present.takes[0].segments[1].id;
    store = projectStoreReducer(store, {
      type: 'TOGGLE_SEGMENT',
      takeId: 'take-2',
      segmentId: middleSegId,
    });
    expect(store.present.takes[0].segments[1].excluded).toBe(true);

    // Undo segment toggle + undo second marker addition
    store = projectStoreReducer(store, { type: 'UNDO' });
    expect(store.present.takes[0].segments[1].excluded).toBe(false);
    store = projectStoreReducer(store, { type: 'UNDO' });
    expect(store.present.takes[0].markers).toHaveLength(1);

    // Redo back
    store = projectStoreReducer(store, { type: 'REDO' });
    expect(store.present.takes[0].markers).toHaveLength(2);
  });

  it('caps undo stack at 60 entries and restores session metadata', () => {
    let store = createInitialStoreState();
    const f = new File(['a'], '2026-12-04 10-00-01.mp4', { type: 'video/mp4' });
    const t = createPendingTake(f, store.present.settings, 'take-a');
    store = projectStoreReducer(store, { type: 'ADD_TAKES', takes: [t] });
    store = projectStoreReducer(store, {
      type: 'COMPLETE_TAKE_SCAN',
      takeId: 'take-a',
      duration: 10,
      streamInfo: mockStream(),
      waveformPeaks: new Float32Array(800),
    });

    const segId = store.present.takes[0].segments[0].id;
    for (let i = 0; i < 75; i++) {
      store = projectStoreReducer(store, {
        type: 'TOGGLE_SEGMENT',
        takeId: 'take-a',
        segmentId: segId,
      });
    }
    expect(store.past.length).toBe(60);

    const session: SerializedProjectSession = {
      version: 1,
      savedAt: Date.now(),
      sortMode: 'obs_filename',
      trimApplied: true,
      settings: { ...store.present.settings },
      takes: [
        {
          filename: '2026-12-04 10-00-01.mp4',
          fileSize: f.size,
          selectedAudioTrackIndex: 0,
          markers: [{ id: 'm-saved', time: 4.5 }],
          segments: [],
        },
      ],
    };

    store = projectStoreReducer(store, { type: 'RESTORE_SESSION_METADATA', session });
    expect(store.present.trimApplied).toBe(true);
    expect(store.present.takes[0].markers).toEqual([{ id: 'm-saved', time: 4.5 }]);
    // One manual marker at 4.5s: bookend before it excluded, remainder kept
    expect(store.present.takes[0].segments.map((s) => s.excluded)).toEqual([true, false]);
  });

  it('tolerates legacy detection fields in a restored session', () => {
    let store = createInitialStoreState();
    const f = new File(['a'], '2026-12-04 10-00-01.mp4', { type: 'video/mp4' });
    const t = createPendingTake(f, store.present.settings, 'take-a');
    store = projectStoreReducer(store, { type: 'ADD_TAKES', takes: [t] });
    store = projectStoreReducer(store, {
      type: 'COMPLETE_TAKE_SCAN',
      takeId: 'take-a',
      duration: 10,
      streamInfo: mockStream(),
      waveformPeaks: new Float32Array(800),
    });

    // A session saved by an older build: extra fields are ignored on load.
    const legacy = {
      version: 1,
      savedAt: Date.now(),
      sortMode: 'obs_filename',
      trimApplied: false,
      settings: {
        segmentRule: 'bookends',
        paddingMode: 'symmetric-all',
        globalClickPaddingSec: 0.25,
        preClickPaddingSec: 0.25,
        postClickPaddingSec: 0.25,
        defaultHpfCutoffHz: 5000,
        defaultAudioTrackIndex: 0,
      },
      takes: [
        {
          filename: '2026-12-04 10-00-01.mp4',
          fileSize: f.size,
          selectedAudioTrackIndex: 0,
          sensitivity: 0.7,
          markers: [
            { id: 'm-old', time: 3.0, source: 'auto', crestFactor: 9.1, peak: 0.8 },
          ],
          segments: [],
        },
      ],
    } as unknown as SerializedProjectSession;

    store = projectStoreReducer(store, { type: 'RESTORE_SESSION_METADATA', session: legacy });
    expect(store.present.takes[0].markers).toEqual([{ id: 'm-old', time: 3.0 }]);
    expect(store.present.settings).toEqual({ defaultAudioTrackIndex: 0 });
  });
});

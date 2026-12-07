import { describe, expect, it } from 'vitest';
import {
  buildMasterTimeline,
  buildSegmentsFromMarkers,
  checkStreamCompatibility,
  computeKeptIntervals,
  formatTimecode,
  masterTimeToTakeTime,
  normalizeMarkers,
  parseObsTimestamp,
  sortTakes,
  takeTimeToMasterTime,
} from './timeline';
import { Marker, StreamInfo, Take } from '../types/project';

function makeTake(overrides: Partial<Take> = {}): Take {
  const defaultStream: StreamInfo = {
    videoCodec: 'avc',
    videoCodecString: 'avc1.640028',
    width: 1920,
    height: 1080,
    fps: 30,
    rotation: 0,
    descriptionHex: '01640028ffe1000467640028',
    audioCodec: 'aac',
    sampleRate: 48000,
    channels: 2,
    audioTracks: [
      { trackIndex: 0, id: 1, codec: 'aac', sampleRate: 48000, channels: 2, language: null, name: 'Track 1' },
    ],
  };

  return {
    id: overrides.id ?? 'take-1',
    file: new File(['demo'], overrides.filename ?? '2026-12-04 10-00-05.mp4', { type: 'video/mp4' }),
    filename: overrides.filename ?? '2026-12-04 10-00-05.mp4',
    fileSize: 1024,
    container: 'mp4',
    duration: 20,
    obsTimestamp: parseObsTimestamp(overrides.filename ?? '2026-12-04 10-00-05.mp4'),
    lastModified: 1000,
    streamInfo: defaultStream,
    selectedAudioTrackIndex: 0,
    markers: [],
    segments: [],
    waveformPeaks: new Float32Array(0),
    scanStatus: 'ready',
    scanProgress: 1,
    ...overrides,
  };
}

describe('parseObsTimestamp & sortTakes', () => {
  it('parses standard OBS filename timestamps accurately', () => {
    const a = parseObsTimestamp('2026-12-04 10-00-05.mp4');
    const b = parseObsTimestamp('2026-12-04_10-05-05.mkv');
    const c = parseObsTimestamp('demo-take.mp4');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b! - a!).toBe(5 * 60 * 1000);
    expect(c).toBeNull();
  });

  it('sorts takes by OBS timestamp, file modified time, or manual order', () => {
    const tLate = makeTake({ id: 'late', filename: '2026-12-04 10-10-00.mp4', lastModified: 100 });
    const tEarly = makeTake({ id: 'early', filename: '2026-12-04 10-00-00.mp4', lastModified: 500 });

    expect(sortTakes([tLate, tEarly], 'obs_filename').map((t) => t.id)).toEqual(['early', 'late']);
    expect(sortTakes([tLate, tEarly], 'file_modified').map((t) => t.id)).toEqual(['late', 'early']);
    expect(sortTakes([tLate, tEarly], 'manual').map((t) => t.id)).toEqual(['late', 'early']);
  });
});

describe('normalizeMarkers & buildSegmentsFromMarkers', () => {
  it('sorts and deduplicates nearby markers and clamps them inside the take', () => {
    const markers: Marker[] = [
      { id: 'a1', time: 5.0 },
      { id: 'm1', time: 5.01 },
      { id: 'edge', time: 0.0 },
    ];
    const norm = normalizeMarkers(markers, 10);
    expect(norm).toHaveLength(2);
    expect(norm[0].time).toBe(0.02);
    expect(norm[1].id).toBe('a1');
  });

  it('derives segments from manual markers across 0, 1, and 2+ markers', () => {
    const seg0 = buildSegmentsFromMarkers(12, []);
    expect(seg0).toHaveLength(1);
    expect(seg0[0].excluded).toBe(false);

    const seg1 = buildSegmentsFromMarkers(12, [{ id: 'm1', time: 2 }]);
    expect(seg1.map((s) => [s.start, s.end, s.excluded])).toEqual([
      [0, 2, true],
      [2, 12, false],
    ]);

    const seg3 = buildSegmentsFromMarkers(12, [
      { id: 'm1', time: 2 },
      { id: 'm2', time: 6 },
      { id: 'm3', time: 10 },
    ]);
    expect(seg3.map((s) => s.excluded)).toEqual([true, false, false, true]);
    expect(seg3.map((s) => s.role)).toEqual(['bookend-start', 'middle', 'middle', 'bookend-end']);
  });

  it('preserves user overrides when rebuilding segments from markers', () => {
    const markers: Marker[] = [
      { id: 'm1', time: 2 },
      { id: 'm2', time: 5 },
      { id: 'm3', time: 8 },
    ];
    const prev = buildSegmentsFromMarkers(12, markers);
    prev[1] = { ...prev[1], excluded: true, userOverride: true };
    const rebuilt = buildSegmentsFromMarkers(12, markers, prev, true);
    expect(rebuilt[1].excluded).toBe(true);
    expect(rebuilt[1].userOverride).toBe(true);
  });
});

describe('computeKeptIntervals', () => {
  const markers: Marker[] = [
    { id: 'm1', time: 2 },
    { id: 'm2', time: 6 },
    { id: 'm3', time: 10 },
  ];
  const segments = buildSegmentsFromMarkers(12, markers);

  it('keeps exactly the regions between manual markers, merging adjacent kept segments', () => {
    const take = makeTake({ duration: 12, markers, segments });
    const intervals = computeKeptIntervals(take);
    expect(intervals.map((i) => [i.start, i.end])).toEqual([[2, 10]]);
  });

  it('returns the whole take when there are no segments', () => {
    const take = makeTake({ duration: 12, markers: [], segments: [] });
    expect(computeKeptIntervals(take).map((i) => [i.start, i.end])).toEqual([[0, 12]]);
  });

  it('honours a user-toggled excluded middle segment', () => {
    const toggled = segments.map((seg, idx) =>
      idx === 1 ? { ...seg, excluded: true, userOverride: true } : seg,
    );
    const take = makeTake({ duration: 12, markers, segments: toggled });
    expect(computeKeptIntervals(take).map((i) => [i.start, i.end])).toEqual([[6, 10]]);
  });
});

describe('buildMasterTimeline & bidirectional coordinate mapping', () => {
  it('maps between master timeline and source take coordinates in trimmed preview mode', () => {
    const markers1: Marker[] = [
      { id: 'a', time: 2 },
      { id: 'b', time: 8 },
    ];
    const t1 = makeTake({
      id: 't1',
      duration: 10,
      markers: markers1,
      segments: buildSegmentsFromMarkers(10, markers1),
    });
    const markers2: Marker[] = [
      { id: 'c', time: 1 },
      { id: 'd', time: 5 },
    ];
    const t2 = makeTake({
      id: 't2',
      duration: 6,
      markers: markers2,
      segments: buildSegmentsFromMarkers(6, markers2),
    });

    // t1 kept: [2, 8] (len 6); t2 kept: [1, 5] (len 4)
    const tl = buildMasterTimeline([t1, t2], true);
    expect(tl.rawDuration).toBe(16);
    expect(tl.keptDuration).toBeCloseTo(10.0, 3);
    expect(tl.totalDuration).toBeCloseTo(10.0, 3);

    const mapped1 = masterTimeToTakeTime(tl, 2.0);
    expect(mapped1?.takeId).toBe('t1');
    expect(mapped1?.sourceTime).toBeCloseTo(4.0, 3);

    const mapped2 = masterTimeToTakeTime(tl, 6.5);
    expect(mapped2?.takeId).toBe('t2');
    expect(mapped2?.sourceTime).toBeCloseTo(1.5, 3);

    const rev2 = takeTimeToMasterTime(tl, 't2', 1.5);
    expect(rev2).toBeCloseTo(6.5, 3);
  });

  it('formats timecodes cleanly with and without hours', () => {
    expect(formatTimecode(12.345)).toBe('0:12.34');
    expect(formatTimecode(3661.5, false)).toBe('1:01:01');
    expect(formatTimecode(3662.0, false)).toBe('1:01:02');
  });
});

describe('checkStreamCompatibility', () => {
  it('marks identical OBS AVC takes as smartCutCompatible and flags codec/resolution mismatches', () => {
    const t1 = makeTake({ id: 't1', filename: 'take1.mp4' });
    const t2 = makeTake({ id: 't2', filename: 'take2.mp4' });
    const ok = checkStreamCompatibility([t1, t2]);
    expect(ok.smartCutCompatible).toBe(true);
    expect(ok.requiresInBandParamSets).toBe(true);
    expect(ok.mismatchedTakeIds).toEqual([]);

    const bad = makeTake({
      id: 'bad',
      filename: 'take3.mkv',
      streamInfo: {
        ...t1.streamInfo,
        width: 1280,
        height: 720,
        fps: 60,
      },
    });
    const report = checkStreamCompatibility([t1, bad]);
    expect(report.smartCutCompatible).toBe(false);
    expect(report.mismatchedTakeIds).toContain('bad');
    expect(report.reasons.length).toBeGreaterThanOrEqual(2);
  });
});

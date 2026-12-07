import {
  Marker,
  ProjectSettings,
  ProjectState,
  Segment,
  SerializedProjectSession,
  SortMode,
  StreamInfo,
  Take,
} from '../types/project';
import {
  buildSegmentsFromMarkers,
  DEFAULT_SETTINGS,
  normalizeMarkers,
  parseObsTimestamp,
  sortTakes,
} from './timeline';

export type ProjectAction =
  | { type: 'ADD_TAKES'; takes: Take[] }
  | { type: 'REMOVE_TAKE'; takeId: string }
  | { type: 'REORDER_TAKES'; activeId: string; overId: string }
  | { type: 'SET_SORT_MODE'; sortMode: SortMode }
  | { type: 'SET_ACTIVE_TAKE'; takeId: string | null }
  | { type: 'SELECT_MARKER'; markerId: string | null }
  | { type: 'TOGGLE_TRIM_APPLIED'; value?: boolean }
  | { type: 'UPDATE_TAKE_SCAN_PROGRESS'; takeId: string; progress: number }
  | {
      type: 'COMPLETE_TAKE_SCAN';
      takeId: string;
      duration: number;
      streamInfo: StreamInfo;
      waveformPeaks: Float32Array;
      preservedMarkers?: Marker[];
      preservedSegments?: Segment[];
    }
  | { type: 'FAIL_TAKE_SCAN'; takeId: string; error: string }
  | { type: 'START_TAKE_RESCAN'; takeId: string; audioTrackIndex?: number }
  | { type: 'ADD_MARKER'; takeId: string; time: number }
  | { type: 'MOVE_MARKER'; takeId: string; markerId: string; time: number }
  | { type: 'DELETE_MARKER'; takeId: string; markerId: string }
  | { type: 'TOGGLE_SEGMENT'; takeId: string; segmentId: string }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<ProjectSettings> }
  | { type: 'RESTORE_SESSION_METADATA'; session: SerializedProjectSession }
  | { type: 'CLEAR_PROJECT' }
  | { type: 'UNDO' }
  | { type: 'REDO' };

export interface ProjectStoreState {
  present: ProjectState;
  past: ProjectState[];
  future: ProjectState[];
}

const MAX_HISTORY = 60;

export function createInitialProjectState(): ProjectState {
  return {
    takes: [],
    activeTakeId: null,
    selectedMarkerId: null,
    sortMode: 'obs_filename',
    trimApplied: false,
    settings: { ...DEFAULT_SETTINGS },
  };
}

export function createInitialStoreState(): ProjectStoreState {
  return {
    present: createInitialProjectState(),
    past: [],
    future: [],
  };
}

export function createPendingTake(
  file: File,
  settings: ProjectSettings,
  id?: string,
): Take {
  const lower = file.name.toLowerCase();
  const container: 'mp4' | 'mkv' = lower.endsWith('.mkv') ? 'mkv' : 'mp4';
  return {
    id: id ?? `take-${crypto.randomUUID()}`,
    file,
    filename: file.name,
    fileSize: file.size,
    container,
    duration: 0,
    obsTimestamp: parseObsTimestamp(file.name),
    lastModified: file.lastModified,
    streamInfo: {
      videoCodec: '',
      videoCodecString: '',
      width: 0,
      height: 0,
      fps: 30,
      rotation: 0,
      descriptionHex: '',
      audioCodec: '',
      sampleRate: 48000,
      channels: 2,
      audioTracks: [],
    },
    selectedAudioTrackIndex: settings.defaultAudioTrackIndex,
    markers: [],
    segments: [],
    waveformPeaks: new Float32Array(0),
    scanStatus: 'scanning',
    scanProgress: 0,
  };
}

function arrayMove<T>(arr: T[], from: number, to: number): T[] {
  const copy = [...arr];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

const UNDOABLE_ACTIONS = new Set<ProjectAction['type']>([
  'REMOVE_TAKE',
  'REORDER_TAKES',
  'SET_SORT_MODE',
  'ADD_MARKER',
  'MOVE_MARKER',
  'DELETE_MARKER',
  'TOGGLE_SEGMENT',
  'UPDATE_SETTINGS',
]);

function applyProjectAction(state: ProjectState, action: ProjectAction): ProjectState {
  switch (action.type) {
    case 'ADD_TAKES': {
      const existingKeys = new Set(state.takes.map((t) => `${t.filename}:${t.fileSize}`));
      const uniqueNew = action.takes.filter(
        (t) => !existingKeys.has(`${t.filename}:${t.fileSize}`),
      );
      if (uniqueNew.length === 0) return state;
      const merged = sortTakes([...state.takes, ...uniqueNew], state.sortMode);
      return {
        ...state,
        takes: merged,
        activeTakeId: state.activeTakeId ?? merged[0]?.id ?? null,
      };
    }

    case 'REMOVE_TAKE': {
      const nextTakes = state.takes.filter((t) => t.id !== action.takeId);
      const nextActive =
        state.activeTakeId === action.takeId
          ? nextTakes[0]?.id ?? null
          : state.activeTakeId;
      return {
        ...state,
        takes: nextTakes,
        activeTakeId: nextActive,
        selectedMarkerId: null,
      };
    }

    case 'REORDER_TAKES': {
      const oldIdx = state.takes.findIndex((t) => t.id === action.activeId);
      const newIdx = state.takes.findIndex((t) => t.id === action.overId);
      if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return state;
      return {
        ...state,
        sortMode: 'manual',
        takes: arrayMove(state.takes, oldIdx, newIdx),
      };
    }

    case 'SET_SORT_MODE': {
      return {
        ...state,
        sortMode: action.sortMode,
        takes: sortTakes(state.takes, action.sortMode),
      };
    }

    case 'SET_ACTIVE_TAKE': {
      if (state.activeTakeId === action.takeId) return state;
      return {
        ...state,
        activeTakeId: action.takeId,
        selectedMarkerId: null,
      };
    }

    case 'SELECT_MARKER': {
      return {
        ...state,
        selectedMarkerId: action.markerId,
      };
    }

    case 'TOGGLE_TRIM_APPLIED': {
      return {
        ...state,
        trimApplied: action.value ?? !state.trimApplied,
      };
    }

    case 'UPDATE_TAKE_SCAN_PROGRESS': {
      return {
        ...state,
        takes: state.takes.map((t) =>
          t.id === action.takeId
            ? { ...t, scanStatus: 'scanning', scanProgress: action.progress }
            : t,
        ),
      };
    }

    case 'COMPLETE_TAKE_SCAN': {
      return {
        ...state,
        takes: state.takes.map((t) => {
          if (t.id !== action.takeId) return t;
          // Legacy session files may carry extra marker fields; normalizeMarkers
          // strips everything except id/time, so they are ignored on load.
          const markers = action.preservedMarkers
            ? normalizeMarkers(action.preservedMarkers, action.duration)
            : normalizeMarkers(t.markers, action.duration);
          const segments = action.preservedSegments
            ? action.preservedSegments
            : buildSegmentsFromMarkers(action.duration, markers, t.segments, false);
          return {
            ...t,
            duration: action.duration,
            streamInfo: action.streamInfo,
            waveformPeaks: action.waveformPeaks,
            markers,
            segments,
            scanStatus: 'ready',
            scanProgress: 1,
            scanError: undefined,
          };
        }),
      };
    }

    case 'FAIL_TAKE_SCAN': {
      return {
        ...state,
        takes: state.takes.map((t) =>
          t.id === action.takeId
            ? { ...t, scanStatus: 'error', scanError: action.error }
            : t,
        ),
      };
    }

    case 'START_TAKE_RESCAN': {
      return {
        ...state,
        takes: state.takes.map((t) =>
          t.id === action.takeId
            ? {
                ...t,
                selectedAudioTrackIndex: action.audioTrackIndex ?? t.selectedAudioTrackIndex,
                scanStatus: 'scanning',
                scanProgress: 0,
                scanError: undefined,
              }
            : t,
        ),
      };
    }

    case 'ADD_MARKER': {
      let createdMarkerId: string | null = null;
      const nextTakes = state.takes.map((t) => {
        if (t.id !== action.takeId || t.duration <= 0) return t;
        const newMarker: Marker = {
          id: `manual-${crypto.randomUUID().slice(0, 8)}`,
          time: Number(action.time.toFixed(4)),
        };
        createdMarkerId = newMarker.id;
        const markers = normalizeMarkers([...t.markers, newMarker], t.duration);
        const segments = buildSegmentsFromMarkers(t.duration, markers, t.segments, true);
        return { ...t, markers, segments };
      });
      return {
        ...state,
        takes: nextTakes,
        selectedMarkerId: createdMarkerId ?? state.selectedMarkerId,
      };
    }

    case 'MOVE_MARKER': {
      return {
        ...state,
        takes: state.takes.map((t) => {
          if (t.id !== action.takeId || t.duration <= 0) return t;
          const updated = t.markers.map((m) =>
            m.id === action.markerId
              ? { ...m, time: Number(action.time.toFixed(4)) }
              : m,
          );
          const markers = normalizeMarkers(updated, t.duration);
          const segments = buildSegmentsFromMarkers(t.duration, markers, t.segments, true);
          return { ...t, markers, segments };
        }),
      };
    }

    case 'DELETE_MARKER': {
      return {
        ...state,
        selectedMarkerId:
          state.selectedMarkerId === action.markerId ? null : state.selectedMarkerId,
        takes: state.takes.map((t) => {
          if (t.id !== action.takeId) return t;
          const markers = t.markers.filter((m) => m.id !== action.markerId);
          const segments = buildSegmentsFromMarkers(t.duration, markers, t.segments, true);
          return { ...t, markers, segments };
        }),
      };
    }

    case 'TOGGLE_SEGMENT': {
      return {
        ...state,
        takes: state.takes.map((t) => {
          if (t.id !== action.takeId) return t;
          return {
            ...t,
            segments: t.segments.map((s) =>
              s.id === action.segmentId
                ? { ...s, excluded: !s.excluded, userOverride: true }
                : s,
            ),
          };
        }),
      };
    }

    case 'UPDATE_SETTINGS': {
      return {
        ...state,
        settings: { ...state.settings, ...action.settings },
      };
    }

    case 'RESTORE_SESSION_METADATA': {
      const { session } = action;
      const byExact = new Map(
        session.takes.map((st) => [`${st.filename}:${st.fileSize}`, st]),
      );
      const byName = new Map(session.takes.map((st) => [st.filename, st]));
      const restoredTakes = state.takes.map((t) => {
        const match =
          byExact.get(`${t.filename}:${t.fileSize}`) ?? byName.get(t.filename);
        if (!match) return t;
        // Tolerate legacy fields on saved markers/segments by keeping only
        // the fields the current types define.
        const markers: Marker[] = (match.markers ?? []).map((m) => ({
          id: m.id,
          time: m.time,
        }));
        const segments: Segment[] =
          match.segments && match.segments.length > 0 && t.duration > 0
            ? match.segments.map((seg) => ({
                id: seg.id,
                start: seg.start,
                end: seg.end,
                role: seg.role,
                excluded: seg.excluded,
                ...(seg.userOverride ? { userOverride: true } : {}),
              }))
            : buildSegmentsFromMarkers(t.duration, markers);
        return {
          ...t,
          selectedAudioTrackIndex: match.selectedAudioTrackIndex ?? t.selectedAudioTrackIndex,
          markers,
          segments,
        };
      });

      // Preserve saved take ordering when filenames match
      const orderIndex = new Map(session.takes.map((st, idx) => [st.filename, idx]));
      const sorted =
        session.sortMode === 'manual'
          ? [...restoredTakes].sort((a, b) => {
              const ia = orderIndex.get(a.filename) ?? 9999;
              const ib = orderIndex.get(b.filename) ?? 9999;
              return ia - ib;
            })
          : sortTakes(restoredTakes, session.sortMode);

      return {
        ...state,
        sortMode: session.sortMode,
        trimApplied: session.trimApplied,
        settings: {
          defaultAudioTrackIndex:
            session.settings?.defaultAudioTrackIndex ?? DEFAULT_SETTINGS.defaultAudioTrackIndex,
        },
        takes: sorted,
        activeTakeId: sorted[0]?.id ?? state.activeTakeId,
      };
    }

    case 'CLEAR_PROJECT': {
      return createInitialProjectState();
    }

    default:
      return state;
  }
}

export function projectStoreReducer(
  store: ProjectStoreState,
  action: ProjectAction,
): ProjectStoreState {
  if (action.type === 'UNDO') {
    if (store.past.length === 0) return store;
    const previous = store.past[store.past.length - 1];
    const nextPast = store.past.slice(0, -1);
    return {
      past: nextPast,
      present: previous,
      future: [store.present, ...store.future].slice(0, MAX_HISTORY),
    };
  }

  if (action.type === 'REDO') {
    if (store.future.length === 0) return store;
    const [next, ...restFuture] = store.future;
    return {
      past: [...store.past, store.present].slice(-MAX_HISTORY),
      present: next,
      future: restFuture,
    };
  }

  const nextPresent = applyProjectAction(store.present, action);
  if (nextPresent === store.present) return store;

  if (action.type === 'CLEAR_PROJECT') {
    return {
      past: [],
      present: nextPresent,
      future: [],
    };
  }

  if (UNDOABLE_ACTIONS.has(action.type)) {
    return {
      past: [...store.past, store.present].slice(-MAX_HISTORY),
      present: nextPresent,
      future: [],
    };
  }

  return {
    ...store,
    present: nextPresent,
  };
}

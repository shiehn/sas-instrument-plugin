/** #585: a scene with instrument tracks but no contract still lists them; only adding new ones waits for a contract. */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { PluginHost, PluginTrackHandle, PluginUIProps } from '@signalsandsorcery/plugin-sdk';

/* eslint-disable @typescript-eslint/no-explicit-any */
const fn = (): jest.Mock<any> => jest.fn<any>();

// Swapped per test: the object usePanelBus returns. Stable across renders,
// like the real hook's notifyTracksChanged (a useCallback with [] deps).
let mockPanelBus: Record<string, unknown> = {};

// Stable across renders: loadTracks lists soundHistory in its deps, so a new
// object per render would re-create loadTracks on every render.
const mockSoundHistory = {
  reset: jest.fn(),
  restore: jest.fn(),
  record: jest.fn(),
  clear: jest.fn(),
  restoreTo: jest.fn(),
  toggleFavorite: jest.fn(),
  list: () => ({ entries: [], cursor: -1 }),
};
const mockReorder = { dragPropsFor: () => ({}) };

jest.mock('@signalsandsorcery/plugin-sdk', () => ({
  TrackRow: () => require('react').createElement('div', { 'data-testid': 'track-row' }),
  PanelMasterStrip: () => null,
  ImportTrackModal: () => null,
  CrossfadeTrackRow: () => null,
  TransitionDesigner: () => null,
  FadeTrackRow: () => null,
  SamplePackCTACard: () => null,
  usePanelBus: () => mockPanelBus,
  useAnySolo: () => false,
  useSoundHistory: () => mockSoundHistory,
  useTrackReorder: () => mockReorder,
  useTrackLevels: () => null,
  formatConcurrentTracks: () => '',
  parseCrossfadePairs: () => [],
  parseFades: () => [],
  asCrossfadeMeta: () => null,
  asFadeMeta: () => null,
  soundIdentity: () => '',
  buildCrossfadeInpaintPrompt: () => '',
  buildCrossfadeVolumeCurves: () => ({ origin: [], target: [] }),
  buildFadeVolumeCurve: () => [],
  EQUAL_POWER_GAIN: 0.7071,
  panelClipEndSeconds: () => 8,
  panelQuarterNotesPerBar: () => 4,
  panelMeter: () => ({ numerator: 4, denominator: 4 }),
}));

// One installed category, so Add Track isn't refused as "Empty library".
jest.mock('../src/instrument-resolver', () => ({
  loadLibraries: jest.fn(async () => ({ categories: ['plucks'], byCategory: {}, instruments: [] })),
  invalidateInstrumentLibraryCache: jest.fn(),
  pickInstrument: jest.fn(),
}));

import { InstrumentGeneratorPanel } from '../InstrumentGeneratorPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeHandle(id: string): PluginTrackHandle {
  return { id, name: id, dbId: `db-${id}` } as PluginTrackHandle;
}

function makeHost(): PluginHost {
  const host: Record<string, any> = {
    // Sample pack: installed + current, so loadTracks does a full pass.
    isSamplePackCurrent: fn().mockResolvedValue(true),
    getSamplePackInstalledVersion: fn().mockResolvedValue('1'),
    getSamplePackRoot: fn().mockResolvedValue('/lib'),
    onSamplePackProgress: fn().mockReturnValue(() => {}),
    // Track load.
    adoptSceneTracks: fn().mockResolvedValue(undefined),
    getPluginTracks: fn().mockResolvedValue([makeHandle('t1')]),
    getAllSceneData: fn().mockResolvedValue({}),
    getTrackInfo: fn().mockResolvedValue({ muted: false, soloed: false, volume: 0.75, pan: 0, hasMidi: false }),
    // Listeners.
    onEngineReady: fn().mockReturnValue(() => {}),
    onAfterAgentMutation: fn().mockReturnValue(() => {}),
    // Add Track.
    createTrack: fn().mockResolvedValue(makeHandle('t2')),
    showToast: fn(),
  };
  return host as unknown as PluginHost;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Let every pending promise chain (and the React commits they cause) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}


describe('InstrumentGeneratorPanel in a scene with no contract (#585)', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function mountPanel(host: PluginHost, hasContract: boolean): Promise<void> {
    const props = {
      host,
      activeSceneId: 'scene-1',
      isAuthenticated: true,
      isConnected: true,
      onHeaderContent: () => undefined,
      onOpenContract: jest.fn(),
      onExpandSelf: jest.fn(),
      sceneContext: { hasContract, sceneType: 'normal' },
      isExpanded: false,
    } as unknown as PluginUIProps;
    await act(async () => {
      root.render(<InstrumentGeneratorPanel {...props} />);
    });
    await settle();
  }

  const rows = (): number => container.querySelectorAll('[data-testid="track-row"]').length;
  const has = (id: string): boolean => container.querySelector(`[data-testid="${id}"]`) !== null;

  beforeEach(() => {
    mockPanelBus = { supported: false, bus: null, notifyTracksChanged: jest.fn() };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
  });

  it('lists the scene\'s instrument tracks under a notice instead of the placeholder', async () => {
    await mountPanel(makeHost(), false);
    expect(rows()).toBe(1);
    expect(has('no-contract-notice-instrument')).toBe(true);
    expect(has('no-contract-placeholder-instrument')).toBe(false);
  });

  it('shows the placeholder when the scene has no instrument tracks', async () => {
    const host = makeHost();
    (host.getPluginTracks as unknown as jest.Mock<any>).mockResolvedValue([]);
    await mountPanel(host, false);
    expect(rows()).toBe(0);
    expect(has('no-contract-placeholder-instrument')).toBe(true);
  });

  it('shows no notice with a contract', async () => {
    await mountPanel(makeHost(), true);
    expect(rows()).toBe(1);
    expect(has('no-contract-notice-instrument')).toBe(false);
  });
});

/** With no sample pack installed the panel still lists its tracks; only adding or generating new ones waits. */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { PluginHost, PluginTrackHandle, PluginUIProps } from '@signalsandsorcery/plugin-sdk';

/* eslint-disable @typescript-eslint/no-explicit-any */
const fn = (): jest.Mock<any> => jest.fn<any>();

let mockPanelBus: Record<string, unknown> = {};
// The props of every TrackRow rendered, so a test can press its buttons.
let mockRowProps: Array<Record<string, any>> = [];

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
  TrackRow: (props: Record<string, any>) => {
    mockRowProps.push(props);
    return require('react').createElement('div', { 'data-testid': 'track-row' });
  },
  PanelMasterStrip: () => null,
  ImportTrackModal: () => null,
  CrossfadeTrackRow: () => null,
  TransitionDesigner: () => null,
  FadeTrackRow: () => null,
  SamplePackCTACard: () => require('react').createElement('div', { 'data-testid': 'sample-pack-cta' }),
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

jest.mock('../src/instrument-resolver', () => ({
  loadLibraries: jest.fn(async () => ({ categories: ['plucks'], byCategory: new Map(), instruments: [] })),
  invalidateInstrumentLibraryCache: jest.fn(),
  pickInstrument: jest.fn(),
}));

import { InstrumentGeneratorPanel } from '../InstrumentGeneratorPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeHandle(id: string): PluginTrackHandle {
  return { id, name: id, dbId: `db-${id}` } as PluginTrackHandle;
}

function makeHost(packInstalled: boolean): PluginHost {
  const host: Record<string, any> = {
    isSamplePackCurrent: fn().mockResolvedValue(packInstalled),
    getSamplePackInstalledVersion: fn().mockResolvedValue(packInstalled ? '1' : null),
    getSamplePackRoot: fn().mockResolvedValue(packInstalled ? '/lib' : null),
    onSamplePackProgress: fn().mockReturnValue(() => {}),
    adoptSceneTracks: fn().mockResolvedValue(undefined),
    getPluginTracks: fn().mockResolvedValue([makeHandle('t1')]),
    getAllSceneData: fn().mockResolvedValue({ 'track:db-t1:prompt': 'warm pad', 'track:db-t1:category': 'plucks' }),
    getTrackInfo: fn().mockResolvedValue({ muted: false, soloed: false, volume: 0.75, pan: 0, hasMidi: true }),
    onEngineReady: fn().mockReturnValue(() => {}),
    onAfterAgentMutation: fn().mockReturnValue(() => {}),
    setTrackMute: fn().mockResolvedValue(undefined),
    createTrack: fn().mockResolvedValue(makeHandle('t2')),
    duplicateTrack: fn().mockResolvedValue(makeHandle('t3')),
    getMusicalContext: fn().mockResolvedValue({ bars: 4, bpm: 120 }),
    getGenerationContext: fn().mockResolvedValue({}),
    generateWithLLM: fn().mockResolvedValue({ content: '' }),
    showToast: fn(),
  };
  return host as unknown as PluginHost;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('InstrumentGeneratorPanel with no sample pack installed', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onHeaderContent: jest.Mock<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  async function mountPanel(host: PluginHost): Promise<void> {
    const props = {
      host,
      activeSceneId: 'scene-1',
      isAuthenticated: true,
      isConnected: true,
      onHeaderContent,
      onOpenContract: jest.fn(),
      onExpandSelf: jest.fn(),
      sceneContext: { hasContract: true, sceneType: 'normal' },
      isExpanded: false,
    } as unknown as PluginUIProps;
    await act(async () => {
      root.render(<InstrumentGeneratorPanel {...props} />);
    });
    await settle();
  }

  const rows = (): number => container.querySelectorAll('[data-testid="track-row"]').length;
  const has = (id: string): boolean => container.querySelector(`[data-testid="${id}"]`) !== null;
  const lastRow = (): Record<string, any> => mockRowProps[mockRowProps.length - 1]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const toastTitles = (host: PluginHost): unknown[] =>
    (host.showToast as unknown as jest.Mock).mock.calls.map((c) => c[1]);

  beforeEach(() => {
    mockPanelBus = { supported: false, bus: null, notifyTracksChanged: jest.fn() };
    mockRowProps = [];
    onHeaderContent = jest.fn();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
  });

  it('lists the panel\'s tracks with their controls under a notice and the pack card', async () => {
    const host = makeHost(false);
    await mountPanel(host);
    expect(rows()).toBe(1);
    expect(has('no-sample-pack-notice-instrument')).toBe(true);
    expect(has('sample-pack-cta')).toBe(true);
    expect(typeof lastRow().onMuteToggle).toBe('function');
    await act(async () => { await lastRow().onMuteToggle(); });
    expect(host.setTrackMute).toHaveBeenCalledWith('t1', true);
  });

  it('shows only the pack card when the panel has no tracks', async () => {
    const host = makeHost(false);
    (host.getPluginTracks as unknown as jest.Mock<any>).mockResolvedValue([]); // eslint-disable-line @typescript-eslint/no-explicit-any
    await mountPanel(host);
    expect(rows()).toBe(0);
    expect(has('sample-pack-cta')).toBe(true);
    expect(has('no-sample-pack-notice-instrument')).toBe(false);
    expect(has('instrument-section')).toBe(false);
  });

  it('refuses generating or copying a track, and offers no Add, until a pack is installed', async () => {
    const host = makeHost(false);
    await mountPanel(host);
    await act(async () => { await lastRow().onGenerate(); });
    await act(async () => { await lastRow().onCopy(); });
    expect(host.generateWithLLM).not.toHaveBeenCalled();
    expect(host.duplicateTrack).not.toHaveBeenCalled();
    expect(toastTitles(host).filter((t) => t === 'Sample pack required')).toHaveLength(2);
    expect(onHeaderContent).toHaveBeenLastCalledWith(null);
  });

  it('shows no notice or card with the pack installed, and copying works', async () => {
    const host = makeHost(true);
    await mountPanel(host);
    expect(rows()).toBe(1);
    expect(has('no-sample-pack-notice-instrument')).toBe(false);
    expect(has('sample-pack-cta')).toBe(false);
    expect(onHeaderContent).not.toHaveBeenLastCalledWith(null);
    await act(async () => { await lastRow().onCopy(); });
    expect(host.duplicateTrack).toHaveBeenCalledWith('t1');
  });
});

/**
 * S-223 (D-094): the library scan moved into the host (SDK 3.21.0
 * `host.scanInstrumentLibrary`), cached in main so a page reload no longer
 * re-walks ~68K paths and re-reads ~5.5K manifests over IPC.
 *
 * EQUIVALENCE: the library built from a host scan must deep-equal the one the
 * old renderer walk (`listAudioFiles` + `readTextFile`) builds, on a fixture
 * covering every classification and failure case. The fake 3.21 host below
 * implements the scan from the design (sas-app's host spec), independently of
 * the plugin's own walk.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import {
  loadLibrary,
  scanLibrary,
  buildLibraryFromScan,
  invalidateInstrumentLibraryCache,
} from '../src/instrument-resolver';
import type { InstrumentLibraryScan, InstrumentManifestFields, PluginHost } from '@signalsandsorcery/plugin-sdk';

const ROOT = '/pack';

function manifest(over: Record<string, unknown>): string {
  return JSON.stringify(
    {
      schema_version: 1,
      instrument_id: 'x',
      category_id: 'plucks',
      category_display: 'Plucks',
      prompt: 'a pluck',
      open_ended: false,
      model: 'stable-audio',
      generated_at: '2026-06-01T00:00:00Z',
      sources: [{ file: 'sources/060.wav', target_pitch_midi: 60 }],
      zones: [{ sample: 'zones/060.flac', root_midi: 60, min_midi: 0, max_midi: 127, rms_dbfs: -18 }],
      ...over,
    },
    null,
    2,
  );
}

/** Audio paths in the order the host's walker yields them (both hosts share it). */
const AUDIO = [
  `${ROOT}/keys/rhodes.wav`,
  `${ROOT}/keys/noprompt.flac`,
  `${ROOT}/plucks/warm-pluck/zones/060.flac`,
  `${ROOT}/plucks/warm-pluck/sources/060.wav`,
  `${ROOT}/plucks/abs-zone/zones/x.wav`,
  `${ROOT}/pads/bad-json/zones/a.wav`,
  `${ROOT}/pads/no-manifest/zones/a.wav`,
  `${ROOT}/pads/v2/zones/a.wav`,
  `${ROOT}/pads/no-zones/zones/a.wav`,
  `${ROOT}/pads/airy-pad/zones/072.flac`,
  `${ROOT}/_failures/keys/x.wav`,
  `${ROOT}/keys/_wip/zones/y.wav`,
  `${ROOT}/stray.wav`,
];

const TEXT: Record<string, string> = {
  [`${ROOT}/_pack-version.json`]: JSON.stringify({ version: '3.0.2' }),
  [`${ROOT}/keys/rhodes.txt`]: '  Warm electric piano, tine bell attack\n',
  [`${ROOT}/plucks/warm-pluck/manifest.json`]: manifest({
    instrument_id: 'warm-pluck',
    prompt: 'bright warm acoustic guitar pluck single note, soft attack, natural decay',
    open_ended: true,
  }),
  [`${ROOT}/plucks/abs-zone/manifest.json`]: manifest({
    instrument_id: 'abs-zone',
    category_display: undefined,
    open_ended: undefined,
    zones: [{ sample: '/shared/drums/kick.wav', root_midi: 36, min_midi: 0, max_midi: 127 }],
  }),
  [`${ROOT}/pads/bad-json/manifest.json`]: '{ "schema_version": 1, ',
  [`${ROOT}/pads/v2/manifest.json`]: manifest({ instrument_id: 'v2', schema_version: 2 }),
  [`${ROOT}/pads/no-zones/manifest.json`]: manifest({ instrument_id: 'no-zones', zones: [] }),
  [`${ROOT}/pads/airy-pad/manifest.json`]: manifest({
    instrument_id: 'airy-pad',
    category_display: 'Pads',
    prompt: 'airy pad',
    open_ended: true,
    zones: [
      { sample: 'zones/060.flac', root_midi: 60, min_midi: 0, max_midi: 65 },
      { sample: 'zones/072.flac', root_midi: 72, min_midi: 66, max_midi: 127 },
    ],
  }),
};

/** A pre-3.21.0 host: the renderer walks it file by file. */
function makeLegacyHost() {
  const listAudioFiles = jest.fn(async () => [...AUDIO]);
  const readTextFile = jest.fn(async (p: string) => TEXT[p] ?? null);
  return { host: { listAudioFiles, readTextFile } as unknown as PluginHost, listAudioFiles, readTextFile };
}

/** The design's host scan (sas-app main), written independently of the plugin's walk. */
function hostScan(root: string): InstrumentLibraryScan {
  const flat: InstrumentLibraryScan['flat'] = [];
  const folders: InstrumentLibraryScan['folders'] = [];
  const seen = new Set<string>();
  for (const abs of AUDIO) {
    if (!/\.(wav|flac)$/i.test(abs) || !abs.startsWith(`${root}/`)) continue;
    const segs = abs.slice(root.length + 1).split('/');
    if (segs.length < 2 || segs.some((s) => s.startsWith('_'))) continue;
    if (segs.length === 2) {
      const txt = `${root}/${segs[0]}/${segs[1].replace(/\.(wav|flac)$/i, '')}.txt`;
      flat.push({ categoryId: segs[0], filename: segs[1], prompt: TEXT[txt] ?? null });
      continue;
    }
    const key = `${segs[0]}/${segs[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const raw = TEXT[`${root}/${key}/manifest.json`];
    if (raw === undefined) {
      folders.push({ categoryId: segs[0], subdir: segs[1], manifest: null, error: 'ENOENT: manifest.json' });
      continue;
    }
    try {
      const m = JSON.parse(raw) as InstrumentManifestFields & Record<string, unknown>;
      // Trimmed to the plugin's fields (what crosses the IPC).
      const trimmed: InstrumentManifestFields = {
        schema_version: m.schema_version,
        instrument_id: m.instrument_id,
        category_display: m.category_display,
        open_ended: m.open_ended,
        prompt: m.prompt,
        zones: (m.zones ?? []).map(({ sample, root_midi, min_midi, max_midi }) => ({ sample, root_midi, min_midi, max_midi })),
      };
      folders.push({ categoryId: segs[0], subdir: segs[1], manifest: trimmed });
    } catch (err) {
      folders.push({ categoryId: segs[0], subdir: segs[1], manifest: null, error: (err as Error).message });
    }
  }
  return { root, version: '3.0.2', flat, folders };
}

/** A 3.21.0+ host: one scan call; the only per-file read left is `_pack-version.json`. */
function makeScanHost(opts: { fail?: boolean; echoRoot?: string } = {}) {
  const scanInstrumentLibrary = jest.fn(async (root: string, _o?: { refresh?: boolean }) => {
    if (opts.fail) throw new Error('host scan exploded');
    return { ...hostScan(root), root: opts.echoRoot ?? root };
  });
  const listAudioFiles = jest.fn(async () => [...AUDIO]);
  const readTextFile = jest.fn(async (p: string) => TEXT[p] ?? null);
  return {
    host: { scanInstrumentLibrary, listAudioFiles, readTextFile } as unknown as PluginHost,
    scanInstrumentLibrary,
    listAudioFiles,
    readTextFile,
  };
}

const nonVersionReads = (readTextFile: jest.Mock): string[] =>
  readTextFile.mock.calls.map((c) => String(c[0])).filter((p) => !p.endsWith('_pack-version.json'));

describe('instrument library: host scan ≡ renderer walk (S-223)', () => {
  beforeEach(() => {
    invalidateInstrumentLibraryCache();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds a deep-equal library from the host scan and from the old walk', async () => {
    const walked = await loadLibrary(makeLegacyHost().host, ROOT);
    invalidateInstrumentLibraryCache();
    const scanned = await loadLibrary(makeScanHost().host, ROOT);

    expect(scanned).toEqual(walked);
    // The fixture really exercised every case: 2 flat + warm-pluck + abs-zone + airy-pad;
    // bad-json / no-manifest / v2 / no-zones / _-prefixed / 1-segment all dropped.
    expect(walked.all.map((i) => i.instrumentId)).toEqual(['rhodes', 'noprompt', 'warm-pluck', 'abs-zone', 'airy-pad']);
    expect(walked.categories).toEqual(['keys', 'pads', 'plucks']);
    expect(walked.all.find((i) => i.instrumentId === 'abs-zone')?.zones[0].samplePath).toBe('/shared/drums/kick.wav');
  });

  it('the two scans themselves agree on what the build reads', async () => {
    const walk = await scanLibrary(makeLegacyHost().host, ROOT);
    const scan = await scanLibrary(makeScanHost().host, ROOT);

    expect(scan.flat).toEqual(walk.flat);
    expect(scan.folders.map((f) => [f.categoryId, f.subdir, f.manifest === null])).toEqual(
      walk.folders.map((f) => [f.categoryId, f.subdir, f.manifest === null]),
    );
    expect(buildLibraryFromScan(scan)).toEqual(buildLibraryFromScan(walk));
  });

  it('uses the host scan when present: one call, no walk, no manifest / prompt reads', async () => {
    const h = makeScanHost();
    await loadLibrary(h.host, ROOT);

    expect(h.scanInstrumentLibrary).toHaveBeenCalledTimes(1);
    expect(h.listAudioFiles).not.toHaveBeenCalled();
    expect(nonVersionReads(h.readTextFile as unknown as jest.Mock)).toEqual([]);
  });

  it('falls back to the walk when the host scan fails, with the same library', async () => {
    const walked = await loadLibrary(makeLegacyHost().host, ROOT);
    invalidateInstrumentLibraryCache();
    const h = makeScanHost({ fail: true });
    const lib = await loadLibrary(h.host, ROOT);

    expect(h.scanInstrumentLibrary).toHaveBeenCalledTimes(1);
    expect(h.listAudioFiles).toHaveBeenCalledTimes(1);
    expect(lib).toEqual(walked);
  });

  it('joins paths onto the root the plugin asked for, whatever root the host echoes', async () => {
    const lib = buildLibraryFromScan(await scanLibrary(makeScanHost({ echoRoot: '/private/pack' }).host, ROOT));

    expect(lib.all.every((i) => i.manifestDir.startsWith(`${ROOT}/`))).toBe(true);
  });

  it('asks the host to refresh once after an invalidation', async () => {
    const h = makeScanHost();
    const refreshFlags = () => h.scanInstrumentLibrary.mock.calls.map((c) => c[1]?.refresh);

    await scanLibrary(h.host, ROOT); // beforeEach's invalidate-all → refresh once
    await scanLibrary(h.host, ROOT);
    invalidateInstrumentLibraryCache(ROOT);
    await scanLibrary(h.host, ROOT);
    await scanLibrary(h.host, ROOT);

    expect(refreshFlags()).toEqual([true, false, true, false]);
  });
});

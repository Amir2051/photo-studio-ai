// Opt-in memory probe for long-form editing. Nothing runs on a timer, persists,
// or leaves the page. Samples are taken only after an explicit user action.
export interface FrameCacheStats {
  readers: number;
  cursors: number;
  images: number;
  imageBytes: number;
  frames: number;
}

export type HeapSource = 'measure' | 'performance-memory' | 'none';

export interface MemoryReport {
  collectedAt: number;
  heap: { source: HeapSource; usedBytes: number | null; totalBytes: number | null; limitBytes: number | null };
  dom: { source: 'count' | 'none'; nodes: number | null };
  peaks: { entries: number; bytes: number };
  frames: FrameCacheStats | null;
  timeline: { logicalClips: number };
}

export interface MemoryCollectorOptions {
  timelineLogicalClips?: number;
  peaks?: { entries: number; bytes: number };
  frames?: FrameCacheStats | null;
  dom?: { source: 'count' | 'none'; nodes: number | null };
  now?: () => number;
  // Injectable seam for deterministic tests; production uses the browser API.
  measureMemory?: () => Promise<number>;
}

type PerformanceWithMemory = Performance & {
  memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number };
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
};

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

function browserHeap(): MemoryReport['heap'] {
  if (typeof performance === 'undefined') {
    return { source: 'none', usedBytes: null, totalBytes: null, limitBytes: null };
  }
  const memory = (performance as PerformanceWithMemory).memory;
  if (!memory || typeof memory.usedJSHeapSize !== 'number') {
    return { source: 'none', usedBytes: null, totalBytes: null, limitBytes: null };
  }
  return {
    source: 'performance-memory',
    usedBytes: memory.usedJSHeapSize,
    totalBytes: null,
    limitBytes: typeof memory.jsHeapSizeLimit === 'number' ? memory.jsHeapSizeLimit : null,
  };
}

function resolveDom(source: 'count' | 'none', nodes: number | null): MemoryReport['dom'] {
  if (source !== 'count') return { source: 'none', nodes: null };
  const count = nodes ?? (typeof document === 'undefined' ? null : document.querySelectorAll('*').length);
  return { source: 'count', nodes: count };
}

function baseReport(opts: MemoryCollectorOptions): MemoryReport {
  return {
    collectedAt: opts.now?.() ?? nowMs(),
    heap: browserHeap(),
    dom: resolveDom(opts.dom?.source ?? 'none', opts.dom?.nodes ?? null),
    peaks: { entries: opts.peaks?.entries ?? 0, bytes: opts.peaks?.bytes ?? 0 },
    frames: opts.frames ?? null,
    timeline: { logicalClips: opts.timelineLogicalClips ?? 0 },
  };
}

// Synchronous fallback for callers that need a best-effort sample.
export function collectMemory(opts: MemoryCollectorOptions = {}): MemoryReport {
  return baseReport(opts);
}

// Prefer the browser's origin-scoped measurement when available (secure,
// cross-origin-isolated contexts); fall back to performance.memory, if exposed.
export async function collectMemoryAsync(opts: MemoryCollectorOptions = {}): Promise<MemoryReport> {
  const report = baseReport(opts);
  try {
    let bytes: number | undefined;
    if (opts.measureMemory) {
      bytes = await opts.measureMemory();
    } else if (typeof performance !== 'undefined') {
      const measure = (performance as PerformanceWithMemory).measureUserAgentSpecificMemory?.bind(performance);
      if (measure) bytes = (await measure()).bytes;
    }
    if (bytes !== undefined && Number.isFinite(bytes) && bytes >= 0) {
      report.heap = { source: 'measure', usedBytes: bytes, totalBytes: null, limitBytes: null };
    }
  } catch {
    // Permission/policy/browser support may vary; keep the honest fallback.
  }
  return report;
}

export interface MemoryDelta {
  heapUsedDeltaBytes: number | null;
  domNodesDelta: number | null;
}

// Deltas are calculated only when both samples contain comparable measurements.
export function memoryDeltas(before: MemoryReport, after: MemoryReport): MemoryDelta {
  const comparableHeap = before.heap.source !== 'none' &&
    before.heap.source === after.heap.source &&
    before.heap.usedBytes !== null && after.heap.usedBytes !== null;
  const heapUsedDeltaBytes = comparableHeap ? after.heap.usedBytes! - before.heap.usedBytes! : null;
  const domNodesDelta =
    before.dom.source === 'count' && after.dom.source === 'count' && before.dom.nodes !== null && after.dom.nodes !== null
      ? after.dom.nodes - before.dom.nodes
      : null;
  return { heapUsedDeltaBytes, domNodesDelta };
}

import * as THREE from "three/webgpu";

export interface RenderBenchmarkSnapshot {
    readonly avgFps: number;
    readonly low1PercentFps: number;
    readonly frameMs: number;
    readonly cpuRenderMs: number;
    readonly cpuMeshMs: number;
    readonly gpuRenderMs: number | null;
    readonly gpuTimestampsSupported: boolean;
    readonly drawCalls: number;
    readonly triangles: number;
    readonly quads: number;
    readonly loadedChunks: number;
    readonly dirtyChunks: number;
    readonly totalMeshedChunks: number;
    readonly totalMeshMs: number;
    readonly jsHeapMB: number | null;
}

class RollingWindow {
    private readonly samples: Float64Array;
    private cursor = 0;
    private count = 0;
    private sum = 0;

    constructor(public readonly capacity: number) {
        this.samples = new Float64Array(capacity);
    }

    public push(value: number): void {
        if (this.count === this.capacity) {
            this.sum -= this.samples[this.cursor];
        } else {
            this.count++;
        }
        this.samples[this.cursor] = value;
        this.sum += value;
        this.cursor = (this.cursor + 1) % this.capacity;
    }

    public get average(): number {
        return this.count > 0 ? this.sum / this.count : 0;
    }

    /** Returns the 99th-percentile (worst 1%) value in the window. */
    public get p99(): number {
        if (this.count === 0) return 0;
        const copy = Array.from(this.samples.subarray(0, this.count));
        copy.sort((a, b) => a - b);
        const idx = Math.min(copy.length - 1, Math.floor(copy.length * 0.99));
        return copy[idx];
    }

    public reset(): void {
        this.samples.fill(0);
        this.cursor = 0;
        this.count = 0;
        this.sum = 0;
    }
}

/**
 * Lightweight frame & WebGPU benchmark profiler.
 * Collects rolling CPU render time, meshing time, draw calls, triangles/quads,
 * and asynchronous WebGPU `timestamp-query` GPU pass durations with minimal GC overhead.
 */
export class RenderProfiler {
    private readonly frameWindow: RollingWindow;
    private readonly cpuRenderWindow: RollingWindow;
    private readonly cpuMeshWindow: RollingWindow;
    private readonly gpuRenderWindow: RollingWindow;

    private lastFrameTime = 0;
    private meshStartTime = 0;
    private renderStartTime = 0;

    private gpuResolveInFlight = false;
    private gpuTimestampsSupported = false;
    private hasGpuSample = false;

    private drawCalls = 0;
    private triangles = 0;
    private loadedChunks = 0;
    private dirtyChunks = 0;
    private totalMeshedChunks = 0;
    private totalMeshMs = 0;

    constructor(windowSize: number = 120) {
        this.frameWindow = new RollingWindow(windowSize);
        this.cpuRenderWindow = new RollingWindow(windowSize);
        this.cpuMeshWindow = new RollingWindow(windowSize);
        this.gpuRenderWindow = new RollingWindow(windowSize);
    }

    public beginFrame(): void {
        const now = performance.now();
        if (this.lastFrameTime > 0) {
            this.frameWindow.push(now - this.lastFrameTime);
        }
        this.lastFrameTime = now;
    }

    public beginMesh(): void {
        this.meshStartTime = performance.now();
    }

    public endMesh(meshedCount: number, loadedChunks: number, dirtyChunks: number): void {
        const elapsed = performance.now() - this.meshStartTime;
        this.loadedChunks = loadedChunks;
        this.dirtyChunks = dirtyChunks;

        if (meshedCount > 0) {
            this.cpuMeshWindow.push(elapsed);
            this.totalMeshedChunks += meshedCount;
            this.totalMeshMs += elapsed;
        }
    }

    public beginRender(): void {
        this.renderStartTime = performance.now();
    }

    public endRender(renderer: THREE.WebGPURenderer): void {
        const cpuMs = performance.now() - this.renderStartTime;
        this.cpuRenderWindow.push(cpuMs);

        const renderInfo = renderer.info?.render;
        if (renderInfo) {
            this.drawCalls = renderInfo.calls;
            this.triangles = renderInfo.triangles;
        }

        // Poll WebGPU timestamp queries asynchronously without stalling the frame loop.
        const backend = (renderer as any).backend;
        this.gpuTimestampsSupported = Boolean(backend?.trackTimestamp);
        if (this.gpuTimestampsSupported && !this.gpuResolveInFlight) {
            this.gpuResolveInFlight = true;
            renderer.resolveTimestampsAsync("render")
                .then((gpuMs) => {
                    if (typeof gpuMs === "number" && Number.isFinite(gpuMs) && gpuMs >= 0) {
                        this.gpuRenderWindow.push(gpuMs);
                        this.hasGpuSample = true;
                    }
                })
                .catch(() => {
                    // Ignore transient timestamp readback failures during resize/disposal
                })
                .finally(() => {
                    this.gpuResolveInFlight = false;
                });
        }
    }

    public getSnapshot(): RenderBenchmarkSnapshot {
        const avgFrameMs = this.frameWindow.average;
        const p99FrameMs = this.frameWindow.p99;
        const mem = (performance as any).memory;

        return {
            avgFps: avgFrameMs > 0 ? 1000 / avgFrameMs : 0,
            low1PercentFps: p99FrameMs > 0 ? 1000 / p99FrameMs : 0,
            frameMs: avgFrameMs,
            cpuRenderMs: this.cpuRenderWindow.average,
            cpuMeshMs: this.cpuMeshWindow.average,
            gpuRenderMs: this.hasGpuSample ? this.gpuRenderWindow.average : null,
            gpuTimestampsSupported: this.gpuTimestampsSupported,
            drawCalls: this.drawCalls,
            triangles: this.triangles,
            quads: Math.floor(this.triangles / 2),
            loadedChunks: this.loadedChunks,
            dirtyChunks: this.dirtyChunks,
            totalMeshedChunks: this.totalMeshedChunks,
            totalMeshMs: this.totalMeshMs,
            jsHeapMB: mem?.usedJSHeapSize ? mem.usedJSHeapSize / (1024 * 1024) : null,
        };
    }

    /** Formats the current snapshot as a Markdown benchmark table row. */
    public formatMarkdownRow(label: string = "baseline"): string {
        const s = this.getSnapshot();
        const gpu = s.gpuRenderMs !== null ? `${s.gpuRenderMs.toFixed(2)} ms` : "n/a";
        return `| ${label} | ${s.loadedChunks} | ${s.quads.toLocaleString()} | ${s.drawCalls} | ${s.cpuRenderMs.toFixed(2)} ms | ${gpu} | ${s.avgFps.toFixed(1)} (${s.low1PercentFps.toFixed(1)}) | ${s.totalMeshMs.toFixed(0)} ms |`;
    }

    public logSummary(label: string = "baseline"): RenderBenchmarkSnapshot {
        const snapshot = this.getSnapshot();
        console.log(
            `| Label | Chunks | Quads | Calls | CPU Render | GPU Render | FPS (1% low) | Mesh Total |\n` +
            `|---|---|---|---|---|---|---|---|\n` +
            this.formatMarkdownRow(label)
        );
        return snapshot;
    }

    public reset(): void {
        this.frameWindow.reset();
        this.cpuRenderWindow.reset();
        this.cpuMeshWindow.reset();
        this.gpuRenderWindow.reset();
        this.totalMeshedChunks = 0;
        this.totalMeshMs = 0;
        this.hasGpuSample = false;
    }
}

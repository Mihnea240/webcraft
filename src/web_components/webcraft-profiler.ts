import type { Player } from "@engine/player";
import type { World } from "@engine/world";
import { compose, query, reflect, shadowRoot, shadowStyle } from "web-components";
import type { WebcraftWorld } from "./webcraft-world";

interface SavedCameraPose {
	position: [number, number, number];
	quaternion: [number, number, number, number];
}

@compose("webcraft-profiler")
export class WebcraftProfiler extends HTMLElement {
	@shadowRoot()
	accessor html = /*html*/ `
		<div class="panel" id="panel">
			<div class="header">
				<span class="title">Profiler</span>
				<button id="toggle-btn" title="Collapse / expand">–</button>
			</div>
			<div class="body" id="body">
				<pre id="stats">Waiting for world...</pre>
				<div class="controls">
					<input id="label-input" type="text" value="baseline" placeholder="milestone label" />
					<div class="btn-row">
						<button id="save-pose-btn" title="Save current camera position & angle">Save Pose</button>
						<button id="load-pose-btn" title="Jump back to saved camera pose">Go Pose</button>
						<button id="capture-btn" class="primary" title="Download PNG + copy Markdown row (F2)">Capture (F2)</button>
					</div>
					<div class="status" id="status"></div>
				</div>
			</div>
		</div>
	`;

	@shadowStyle()
	accessor css = /*css*/ `
		:host {
			position: fixed;
			top: 64px;
			left: 10px;
			z-index: 99999;
			font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
			color: #d8f3dc;
			user-select: none;
		}

		.panel {
			background: rgba(12, 14, 18, 0.85);
			border: 1px solid rgba(255, 255, 255, 0.14);
			border-radius: 6px;
			padding: 6px 8px;
			min-width: 240px;
			backdrop-filter: blur(4px);
		}

		.header {
			display: flex;
			align-items: center;
			justify-content: space-between;
			margin-bottom: 4px;
			border-bottom: 1px solid rgba(255, 255, 255, 0.1);
			padding-bottom: 3px;
		}

		.title {
			font-weight: 600;
			color: #95d5b2;
			letter-spacing: 0.03em;
		}

		#stats {
			margin: 0;
			white-space: pre;
		}

		.controls {
			margin-top: 6px;
			padding-top: 6px;
			border-top: 1px solid rgba(255, 255, 255, 0.1);
			display: flex;
			flex-direction: column;
			gap: 5px;
		}

		#label-input {
			width: 100%;
			box-sizing: border-box;
			background: rgba(255, 255, 255, 0.08);
			border: 1px solid rgba(255, 255, 255, 0.18);
			border-radius: 4px;
			color: #f1faee;
			font: inherit;
			padding: 3px 6px;
			outline: none;
		}

		#label-input:focus {
			border-color: #74c69d;
		}

		.btn-row {
			display: flex;
			gap: 4px;
		}

		button {
			background: rgba(255, 255, 255, 0.1);
			border: 1px solid rgba(255, 255, 255, 0.18);
			border-radius: 4px;
			color: #e9f5db;
			font: inherit;
			padding: 3px 6px;
			cursor: pointer;
		}

		button:hover {
			background: rgba(255, 255, 255, 0.2);
		}

		button.primary {
			background: rgba(64, 145, 108, 0.55);
			border-color: #74c69d;
			flex: 1;
		}

		button.primary:hover {
			background: rgba(64, 145, 108, 0.8);
		}

		.status {
			min-height: 14px;
			color: #74c69d;
			font-size: 10px;
		}

		.body.collapsed {
			display: none;
		}
	`;

	@query("#panel") accessor panelEl!: HTMLDivElement;
	@query("#body") accessor bodyEl!: HTMLDivElement;
	@query("#stats") accessor statsEl!: HTMLPreElement;
	@query("#label-input") accessor labelInput!: HTMLInputElement;
	@query("#toggle-btn") accessor toggleBtn!: HTMLButtonElement;
	@query("#save-pose-btn") accessor savePoseBtn!: HTMLButtonElement;
	@query("#load-pose-btn") accessor loadPoseBtn!: HTMLButtonElement;
	@query("#capture-btn") accessor captureBtn!: HTMLButtonElement;
	@query("#status") accessor statusEl!: HTMLDivElement;

	@reflect("interval")
	accessor intervalMs = 250;

	@reflect("storage-key")
	accessor storageKey = "webcraft:camera-pose";

	private world?: World;
	private timerId?: number;
	private statusTimeoutId?: number;

	private readonly onKeyDown = (e: KeyboardEvent) => {
		if (e.code === "F2") {
			e.preventDefault();
			this.captureMilestone();
		}
	};

	connectedCallback() {
		const worldEl = this.closest("webcraft-world") as WebcraftWorld | null;
		this.world = worldEl?.world;

		// Prevent clicks inside the HUD from bubbling to <webcraft-player> pointer lock
		const stop = (e: Event) => e.stopPropagation();
		this.panelEl.addEventListener("click", stop);
		this.panelEl.addEventListener("mousedown", stop);
		this.panelEl.addEventListener("keydown", stop);

		this.toggleBtn.addEventListener("click", () => {
			const collapsed = this.bodyEl.classList.toggle("collapsed");
			this.toggleBtn.textContent = collapsed ? "+" : "–";
		});

		this.savePoseBtn.addEventListener("click", () => this.saveCameraPose());
		this.loadPoseBtn.addEventListener("click", () => this.loadCameraPose());
		this.captureBtn.addEventListener("click", () => this.captureMilestone());

		window.addEventListener("keydown", this.onKeyDown);
		this.timerId = window.setInterval(() => this.refresh(), Math.max(50, Number(this.intervalMs) || 250));
		this.refresh();
	}

	disconnectedCallback() {
		if (this.timerId !== undefined) {
			window.clearInterval(this.timerId);
			this.timerId = undefined;
		}
		if (this.statusTimeoutId !== undefined) {
			window.clearTimeout(this.statusTimeoutId);
			this.statusTimeoutId = undefined;
		}
		window.removeEventListener("keydown", this.onKeyDown);
	}

	private getActivePlayer(): Player | undefined {
		const players = this.world?.playerRegistry.getPlayers();
		if (!players) return undefined;
		for (const p of players) return p;
		return undefined;
	}

	private flashStatus(msg: string) {
		this.statusEl.textContent = msg;
		if (this.statusTimeoutId !== undefined) {
			window.clearTimeout(this.statusTimeoutId);
		}
		this.statusTimeoutId = window.setTimeout(() => {
			this.statusEl.textContent = "";
		}, 2500);
	}

	public saveCameraPose(): void {
		const player = this.getActivePlayer();
		if (!player) {
			this.flashStatus("No active player");
			return;
		}
		const { x, y, z } = player.camera.position;
		const q = player.camera.quaternion;
		const pose: SavedCameraPose = {
			position: [x, y, z],
			quaternion: [q.x, q.y, q.z, q.w],
		};
		localStorage.setItem(this.storageKey, JSON.stringify(pose));
		this.flashStatus(`Saved pose (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)})`);
	}

	public loadCameraPose(): void {
		const player = this.getActivePlayer();
		const raw = localStorage.getItem(this.storageKey);
		if (!player || !raw) {
			this.flashStatus("No saved pose");
			return;
		}
		try {
			const pose = JSON.parse(raw) as SavedCameraPose;
			player.camera.position.set(...pose.position);
			player.camera.quaternion.set(...pose.quaternion);
			player.camera.updateMatrixWorld();
			this.flashStatus("Restored camera pose");
		} catch {
			this.flashStatus("Invalid saved pose");
		}
	}

	public captureMilestone(customLabel?: string): void {
		if (!this.world) return;

		const label = (customLabel ?? this.labelInput.value.trim()) || "milestone";
		const row = this.world.profiler.formatMarkdownRow(label);
		const player = this.getActivePlayer();

		// Re-render one immediate frame so the WebGPU canvas swapchain is populated before toDataURL
		if (player?.canvasTarget && this.world.sceneManager.renderer) {
			const renderer = this.world.sceneManager.renderer;
			renderer.setCanvasTarget(player.canvasTarget);
			renderer.render(this.world.sceneManager.scene, player.camera);

			const canvas = player.webcraftPlayer.canvas;
			const safeName = label.replace(/[^a-zA-Z0-9._-]+/g, "-");
			const a = document.createElement("a");
			a.href = canvas.toDataURL("image/png");
			a.download = `${safeName}.png`;
			a.click();
		}

		console.log(
			`| Label | Chunks | Quads | Calls | CPU Render | GPU Render | FPS (1% low) | Mesh Total |\n` +
			`|---|---|---|---|---|---|---|---|\n` +
			row
		);

		if (navigator.clipboard?.writeText) {
			navigator.clipboard.writeText(row).then(
				() => this.flashStatus(`Captured "${label}.png" + copied row`),
				() => this.flashStatus(`Captured "${label}.png" (logged row)`)
			);
		} else {
			this.flashStatus(`Captured "${label}.png" (logged row)`);
		}
	}

	private refresh(): void {
		if (!this.world) {
			const worldEl = this.closest("webcraft-world") as WebcraftWorld | null;
			this.world = worldEl?.world;
			if (!this.world) return;
		}

		const s = this.world.profiler.getSnapshot();
		const gpuText = s.gpuRenderMs !== null
			? `${s.gpuRenderMs.toFixed(2)} ms`
			: s.gpuTimestampsSupported ? "waiting..." : "unsupported";
		const heapText = s.jsHeapMB !== null ? `${s.jsHeapMB.toFixed(1)} MB` : "n/a";

		this.statsEl.textContent = [
			`FPS:        ${s.avgFps.toFixed(1)} (1% low: ${s.low1PercentFps.toFixed(1)})`,
			`Frame:      ${s.frameMs.toFixed(2)} ms`,
			`CPU Render: ${s.cpuRenderMs.toFixed(2)} ms`,
			`GPU Render: ${gpuText}`,
			`CPU Mesh:   ${s.cpuMeshMs.toFixed(2)} ms (total ${s.totalMeshMs.toFixed(0)} ms / ${s.totalMeshedChunks})`,
			`Draw Calls: ${s.drawCalls.toLocaleString()}`,
			`Quads:      ${s.quads.toLocaleString()} (${s.triangles.toLocaleString()} tris)`,
			`Chunks:     ${s.loadedChunks.toLocaleString()} loaded (${s.dirtyChunks.toLocaleString()} dirty)`,
			`JS Heap:    ${heapText}`,
		].join("\n");
	}
}

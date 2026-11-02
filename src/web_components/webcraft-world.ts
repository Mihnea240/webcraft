import { World } from "@engine/world";
import { WorldMetadata } from "@engine/world/worldMetadata";
import { ResourcePack } from "@engine/resource_manager/RP";
import { compose, event, reflect, shadowRoot, shadowStyle, watcher } from 'web-components';

declare global {
	interface DocumentEventMap {
		"request-resource-pack": CustomEvent<World>;
	}
}

@compose("webcraft-world")
export class WebcraftWorld extends HTMLElement {
	@shadowRoot()
	accessor html = `<slot></slot>`;

	@shadowStyle()
	accessor css = `
		:host {
			display: block;
		}
	`;

	@reflect("world-id")
	accessor worldId = "default";

	@reflect("name")
	accessor worldName = "My world";

	@reflect("seed")
	accessor seed = 0;

	@reflect("show-stats")
	accessor showStats = false;

	@reflect("show-grid")
	accessor showGrid = false;

	@reflect("show-axis")
	accessor showAxis = false;

	@reflect("show-atlas")
	accessor showAtlas = false;

	@reflect("auto-save")
	accessor autoSave = true;

	public world = new World();

	@event("player-join")
	onPlayerJoin(e: CustomEvent) {
		const { player } = e.detail;
		console.log(`Player ${player.metadata.id} joined the world.`);
		this.registerPlayer(player);
	}

	@watcher("show-stats", { after: true })
	onShowStatsChanged() {
		this.syncSceneDebugOptions();
	}

	@watcher("show-grid", { after: true })
	onShowGridChanged() {
		this.syncSceneDebugOptions();
	}

	@watcher("show-axis", { after: true })
	onShowAxisChanged() {
		this.syncSceneDebugOptions();
	}

	@watcher("show-atlas", { after: true })
	onShowAtlasChanged() {
		this.syncSceneDebugOptions();
	}

	private syncSceneDebugOptions() {
		if (this.world?.sceneManager) {
			this.world.sceneManager.setOptions({
				showStatistics: Boolean(this.showStats),
				showGrid: Boolean(this.showGrid),
				showAxis: Boolean(this.showAxis),
				showAtlasSlices: Boolean(this.showAtlas),
			}, this.world.resourcePack?.gpuResources);
		}
	}

	set resourcePack(pack: ResourcePack) {
		this.world.setResourcePack(pack);
		this.syncSceneDebugOptions();
	}

	get resourcePack(): ResourcePack {
		return this.world.resourcePack;
	}

	connectedCallback() {
		const metadata = new WorldMetadata(this.worldId);
		metadata.name = this.worldName;
		metadata.seed = this.seed;
		this.world.metadata = metadata;

		this.syncSceneDebugOptions();

		this.world.worldDatabaseManager.init().then(() => {
			if (this.autoSave) {
				this.world.worldDatabaseManager.startAutoSave();
			}
		});

		const event = new CustomEvent("request-resource-pack", {
			detail: this.world,
			bubbles: true,
			composed: true
		});
		this.dispatchEvent(event);
		document.dispatchEvent(event);
	}

	disconnectedCallback() {
		this.world.worldDatabaseManager.stopAutoSave();
	}

	private registerPlayer(player: any) {
		this.world.addPlayer(player);
	}

	public unregisterPlayer(player: any) {
		this.world.removePlayer(player);
	}
}

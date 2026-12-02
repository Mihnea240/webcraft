import { GPUResourceManager } from "@engine/render/resources/gpuResourceManager";
import { WorldGpuResourceManager } from "@engine/render/resources/worldLocalGpuResourceManager";
import { AssetContext } from "@engine/resource_manager/assetContext";
import { CORE_REGISTRIES, PackStackSlot } from "@engine/resource_manager/registry";
import { WorldRegistryContext } from "@engine/resource_manager/worldRegistryContext";
import { SceneManager } from "./scene/sceneManager";

import { Player } from "@engine/player";

import { BlockRefrence } from "@engine/block/blockRefrence";
import { Chunk } from "../chunk";
import { ChunkManager } from "../chunk/chunkManager";
import { PlayerRegistry } from "../player/playerRegistry";
import { BlockDescriptor } from "../resource_manager/rp_registries/blockTypeRegistry";
import { Raycaster } from "./dda";
import { WorldMetadata } from "./worldMetadata";

export class World {
	playerRegistry = new PlayerRegistry();
	sceneManager = new SceneManager();
	worldGpuResources = new WorldGpuResourceManager(this);
	chunkManager = new ChunkManager(this);
	rayCaster = new Raycaster(this);
	metadata: WorldMetadata;

	readonly blockCursor = new BlockRefrence(this);

	public assetContext!: AssetContext;
	public registryContext!: WorldRegistryContext;
	public isWorldLoaded = false;
	private isRendererInitialized = false;
	private lastTime = 0;

	constructor(worldMetadata: WorldMetadata = new WorldMetadata("default")) {
		this.metadata = worldMetadata;
	}

	setAssetContext(assetContext: AssetContext, stack?: PackStackSlot[]) {
		if (this.assetContext !== assetContext) {
			this.registryContext?.dispose();
			this.assetContext = assetContext;
			this.registryContext = new WorldRegistryContext(assetContext);
		}

		if (stack) {
			this.registryContext.setPackStack(stack);
		}

		this.worldGpuResources.initMaterial(assetContext);
		this.sceneManager.setOptions(this.sceneManager.options, assetContext.gpuResources);

		if (!this.isRendererInitialized) {
			this.isRendererInitialized = true;
			this.init();
		}
	}

	async init() {
		const device = await GPUResourceManager.getDevice();
		const renderer = await this.sceneManager.initRenderer(device);

		renderer.setAnimationLoop(this.renderLoop.bind(this));
	}

	renderLoop(time: number) {
		this.sceneManager.beginFrame();

		const delta = time ? (time - this.lastTime) / 1000 : 0;
		this.lastTime = time || 0;

		this.chunkManager.meshChunks();

		this.sceneManager.render(this.playerRegistry, delta);

		this.sceneManager.endFrame();
	}

	getBlock(x: number, y: number, z: number): BlockRefrence {
		return this.blockCursor.setPosition(x, y, z);
	}

	addPlayer(player: Player) {
		player.setWorld(this);
		this.playerRegistry.addPlayer(player);
	}

	removePlayer(player: Player) {
		player.cleanup();
		this.playerRegistry.removePlayer(player);
	}

	getBlockDescriptor(name: string, _states?: Record<string, any>): BlockDescriptor {
		const typeId = this.registryContext.resolveBucket1ByName(CORE_REGISTRIES.BLOCK_TYPES, name);
		if (typeId === undefined) {
			console.error(`Block type "${name}" not found in registry.`);
			return 0;
		}
		return typeId & 0xFFFF;
	}

	// Placeholder for future world loading logic
	loadWorld() {
		if (this.isWorldLoaded) return;
		this.isWorldLoaded = true;

		for (let i = 0; i < 10; i++) {
			for (let j = 0; j < 10; j++) {
				const chunk = new Chunk(this, [i, 0, j]);
				this.chunkManager.addChunk(chunk);
			}
		}

		testWorld(this);
	}
}


function testWorld(world: World) {
	const blocks = [
		world.getBlockDescriptor("minecraft:magma_block"),
		world.getBlockDescriptor("minecraft:dirt"),
		world.getBlockDescriptor("minecraft:stone"),
		world.getBlockDescriptor("minecraft:warped_nylium"),
		world.getBlockDescriptor("minecraft:diamond_block"),
		world.getBlockDescriptor("minecraft:warped_stairs"),
	].filter(b => b !== 0);

	if (blocks.length === 0) return;

	// Place a dirt ground plane across chunks using the reusable cursor
	const cursor = world.blockCursor;
	for (let x = 0; x < 32; x++) {
		for (let z = 0; z < 32; z++) {
			const height = Math.sin((x / 32) * Math.PI * 2) * 3 + 5;

			for (let y = height - 1; y < height; y++) {
				const pick = Math.floor(Math.random() * blocks.length);
				cursor.setPosition(x, y, z).setBlock(blocks[pick]);
			}
		}
	}
}

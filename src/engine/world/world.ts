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

	public get profiler() {
		return this.sceneManager.profiler;
	}

	renderLoop(time: number) {
		this.sceneManager.beginFrame();

		const delta = time ? (time - this.lastTime) / 1000 : 0;
		this.lastTime = time || 0;

		this.profiler.beginMesh();
		const meshedCount = this.chunkManager.meshChunks(64);
		this.profiler.endMesh(meshedCount, this.chunkManager.loadedChunks.size, this.chunkManager.dirtyChunks.size);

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

		const chunksPerAxis = 50;
		for (let i = 0; i < chunksPerAxis; i++) {
			for (let j = 0; j < chunksPerAxis; j++) {
				const chunk = new Chunk(this, [i, 0, j]);
				this.chunkManager.addChunk(chunk);
			}
		}

		testWorld(this, chunksPerAxis);
	}
}


function testWorld(world: World, chunksPerAxis: number) {
	const stone = world.getBlockDescriptor("minecraft:stone");
	const dirt = world.getBlockDescriptor("minecraft:dirt");
	const moss = world.getBlockDescriptor("minecraft:moss_block") || dirt;
	const sand = world.getBlockDescriptor("minecraft:sand") || dirt;
	const sandstone = world.getBlockDescriptor("minecraft:sandstone") || sand;
	const cobble = world.getBlockDescriptor("minecraft:cobblestone") || stone;
	const andesite = world.getBlockDescriptor("minecraft:andesite") || stone;
	const snow = world.getBlockDescriptor("minecraft:snow") || stone;
	const deepslate = world.getBlockDescriptor("minecraft:deepslate") || stone;
	const oakLog = world.getBlockDescriptor("minecraft:oak_log") || dirt;
	const craftingTable = world.getBlockDescriptor("minecraft:crafting_table") || oakLog;

	if (!stone && !dirt) return;

	for (let cx = 0; cx < chunksPerAxis; cx++) {
		for (let cz = 0; cz < chunksPerAxis; cz++) {
			const chunk = world.chunkManager.getChunkAt(cx, 0, cz);
			if (!chunk) continue;

			const pStone = chunk.pallet.addBlock(stone);
			const pDirt = chunk.pallet.addBlock(dirt);
			const pMoss = chunk.pallet.addBlock(moss);
			const pSand = chunk.pallet.addBlock(sand);
			const pSandstone = chunk.pallet.addBlock(sandstone);
			const pCobble = chunk.pallet.addBlock(cobble);
			const pAndesite = chunk.pallet.addBlock(andesite);
			const pSnow = chunk.pallet.addBlock(snow);
			const pDeepslate = chunk.pallet.addBlock(deepslate);
			const pOakLog = chunk.pallet.addBlock(oakLog);
			const pCrafting = chunk.pallet.addBlock(craftingTable);

			chunk.allocate();
			const data = chunk.data!;
			const baseX = cx * Chunk.SIZE;
			const baseZ = cz * Chunk.SIZE;

			for (let lx = 0; lx < Chunk.SIZE; lx++) {
				const wx = baseX + lx;
				for (let lz = 0; lz < Chunk.SIZE; lz++) {
					const wz = baseZ + lz;
					// Multi-frequency organic hills (non-harmonic ratios avoid polka-dot tiling)
					const h1 = Math.sin(wx * 0.031) * Math.cos(wz * 0.027) * 4.2;
					const h2 = Math.sin(wx * 0.017 + wz * 0.023) * 2.8;
					const h3 = Math.cos(wx * 0.071 - wz * 0.059) * 1.1;
					const height = Math.max(2, Math.min(14, Math.floor(7.5 + h1 + h2 + h3)));

					const desertBand = Math.sin(wx * 0.008 - wz * 0.006) > 0.35;

					for (let y = 0; y < height; y++) {
						let pId: number;
						if (y === height - 1) {
							if (height >= 12) {
								pId = pSnow;
							} else if (height >= 10) {
								pId = ((wx + wz) & 1) === 0 ? pCobble : pAndesite;
							} else if (desertBand || height <= 4) {
								pId = pSand;
							} else {
								pId = pMoss;
							}
						} else if (y >= height - 3) {
							pId = (desertBand || height <= 4) ? pSandstone : height >= 10 ? pStone : pDirt;
						} else {
							pId = y <= 1 ? pDeepslate : pStone;
						}
						data.set(lx, y, lz, pId);
					}

					// Sparse surface landmarks (oak log posts / crafting tables)
					if (height >= 5 && height <= 9 && !desertBand && lx === 8 && lz === 8 && ((cx * 7 + cz * 13) % 9) === 0) {
						data.set(lx, height, lz, ((cx + cz) & 1) === 0 ? pOakLog : pCrafting);
					}
				}
			}

			chunk.markDirty();
		}
	}
}

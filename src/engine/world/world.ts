import { ResourcePack } from "src/engine/resource_manager/RP";
import { SceneManager } from "./scene/sceneManager";

import { Player } from "@engine/player";

import { BlockRefrence } from "@engine/block/blockRefrence";
import { Chunk } from "../chunk";
import { ChunkManager } from "../chunk/chunkManager";
import { PlayerRegistry } from "../player/playerRegistry";
import { BlockDescriptor, BlockPermutationRegistry, BlockTypeRegistry } from "../resource_manager/registry/blockTypeRegistry";
import { Raycaster } from "./dda";
import { WorldDatabaseManager } from "./io/worldDatabaseManager";
import { WorldIDB } from "./io/worldIDB";
import { WorldMetadata } from "./worldMetadata";

export class World {
	playerRegistry = new PlayerRegistry();
	sceneManager = new SceneManager();
	chunkManager = new ChunkManager(this);
	rayCaster = new Raycaster(this);
	worldIDB = new WorldIDB(this);
	worldDatabaseManager = new WorldDatabaseManager(this);
	metadata: WorldMetadata;

	readonly blockCursor = new BlockRefrence(this);

	public resourcePack!: ResourcePack;
	public isWorldLoaded = false;
	private lastTime = 0;

	constructor(worldMetadata: WorldMetadata = new WorldMetadata("default")) {
		this.metadata = worldMetadata;
	}

	setResourcePack(resourcePack: ResourcePack) {
		this.resourcePack = resourcePack;
		this.chunkManager.initMaterial();
		this.sceneManager.setOptions(this.sceneManager.options, resourcePack.gpuResources);

		this.init();
	}

	async init() {
		const { scene, renderer } = this.sceneManager;
		await renderer.init();

		renderer.shadowMap.enabled = false;

		// Pre-compile terrain shader in background matching full scene state
		if (this.chunkManager.chunkMaterial && this.resourcePack?.gpuResources) {
			this.resourcePack.gpuResources.precompile(renderer, this.chunkManager.chunkMaterial, scene).catch(console.error);
		}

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
		this.worldDatabaseManager.hydratePlayer(player);
	}

	removePlayer(player: Player) {
		player.cleanup();
		this.playerRegistry.removePlayer(player);
	}

	getBlockDescriptor(name: string, states?: Record<string, any>): BlockDescriptor {
		const typeRegistry = this.resourcePack.get(BlockTypeRegistry);
		const permutationRegistry = this.resourcePack.get(BlockPermutationRegistry);

		let typeId = typeRegistry.keyToId(name);

		if (typeId === undefined) {
			console.error(`Block type "${name}" not found in registry.`);
			return 0;
		}

		const blockType = typeRegistry.storage.get(typeId)!;
		const stateBits = states ? blockType.states.encode(states) : 0;
		const descriptor: BlockDescriptor = (stateBits | typeId) >>> 0;

		const existing = permutationRegistry.getByDescriptor(descriptor);
		if (existing) {
			return descriptor;
		}

		let basePermutation = permutationRegistry.getByDescriptor(typeId)!;
		const newPermutation = blockType.onStateChanges(stateBits, basePermutation) ?? basePermutation;

		if (newPermutation !== basePermutation) {
			typeRegistry.bakePermutation(newPermutation, blockType, this.resourcePack);
		}
		permutationRegistry.register(descriptor, newPermutation);

		return descriptor;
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
		// world.getBlockDescriptor("minecraft:redstone"),
	]

	// Place a dirt ground plane across chunks using the reusable cursor
	const cursor = world.blockCursor;
	for (let x = 0; x < 32; x++) {
		for (let z = 0; z < 32; z++) {
			const height = Math.sin((x / 32) * Math.PI * 2) * 3 + 5; // Example height function

			for (let y = height-1; y < height; y++) {
				const pick = Math.floor(Math.random() * blocks.length);
				cursor.setPosition(x, y, z).setBlock(blocks[pick]);
			}
		}
	}
}
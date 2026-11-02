import { extractHeaders, fileToJson, ZipFileEntry } from '@engine/utils/decoders';
import { AtlasRegistry } from './registry/atlasRegistry';
import { AtlasTileRegistry } from './registry/atlasTileRegistry';
import { BlockModelRegistry } from './registry/blockModelRegistry';
import { BlockTextureRegistry } from "./registry/blockTextureRegistry";
import { BlockPermutationRegistry, BlockTypeRegistry } from './registry/blockTypeRegistry';
import { CubeGeometryRegistry } from './registry/cubeGeometryRegistry';
import { WorkerEventType } from './worker/workerDataProtocol';
import { WorkerEntryPoint } from './workerEntryPoint';

import { GPUResourceManager } from '@engine/render/gpuResourceManager';
import { BlockMapper } from './parsers/blockMapper';
import { CullingLayerRegistry, CullingRegistry } from './registry/cullingRegistry';
import { PackCacheManager } from './cache/packCacheManager';
import { applyDeltas } from './worker/payloadPacker';
import { BaseRegistryDelta, restoreDeltaFromCacheRecord } from './delta';

export interface ResourcePackData {
    name: string;
    version: string;
    description: string;
}

export type RegistryConstructor<T = any> = new (...args: any[]) => T;

export class ResourcePack {
    private fileMap: Map<string, ZipFileEntry> = new Map();
    private zipBuffer!: ArrayBuffer;
    
    public parent?: ResourcePack;
    public metadata!: ResourcePackData;
    public gpuResources!: GPUResourceManager;

    public get pipeline(): GPUResourceManager {
        return this.gpuResources;
    }

    public set pipeline(val: GPUResourceManager) {
        this.gpuResources = val;
    }

    // Store registries keyed by their Class Constructor type
    public readonly registries = new Map<RegistryConstructor, any>();

    constructor(public packUrl: string) {}

    /**
     * Retrieve a registry dynamically by its class type.
     * Fully type-safe and autocompleted at compile time.
     */
    public get<T>(ctor: RegistryConstructor<T>): T {
        const registry = this.registries.get(ctor);
        if (!registry) {
            throw new Error(`Registry "${ctor.name}" not found in pack`);
        }
        return registry as T;
    }

    default() {
        this.registries.set(BlockTextureRegistry, new BlockTextureRegistry());
        this.registries.set(AtlasTileRegistry, new AtlasTileRegistry());
        this.registries.set(AtlasRegistry, new AtlasRegistry());
        this.registries.set(CubeGeometryRegistry, new CubeGeometryRegistry());
        this.registries.set(BlockModelRegistry, new BlockModelRegistry());
        this.registries.set(BlockTypeRegistry, new BlockTypeRegistry());
        this.registries.set(BlockPermutationRegistry, new BlockPermutationRegistry());

        this.registries.set(CullingLayerRegistry, new CullingLayerRegistry());
        this.registries.set(CullingRegistry, new CullingRegistry());

        this.gpuResources = new GPUResourceManager(this);
    }

    linkedClone(newUrl: string): ResourcePack {
        const clone = new ResourcePack(newUrl);
        clone.parent = this;
        clone.gpuResources = this.gpuResources;

        // Clone each registry using its constructor type dynamically
        for (const [Ctor, registry] of this.registries.entries()) {
            clone.registries.set(Ctor, new Ctor(registry));
        }

        return clone;
    }

    /**
     * Logically removes a pack from the active cascading chain.
     * Returns the new head of the active ResourcePack chain.
     */
    public removePack(packToRemove: ResourcePack): ResourcePack {
        if (this === packToRemove) {
            return this.parent!;
        }

        let current: ResourcePack | undefined = this;
        while (current) {
            if (current.parent === packToRemove) {
                current.parent = packToRemove.parent;

                // Loop through constructors to bypass registry parents
                for (const [Ctor, registry] of current.registries.entries()) {
                    const targetRegistry = packToRemove.registries.get(Ctor);
                    if (targetRegistry) {
                        registry.removeNode(targetRegistry);
                    }
                }
                break;
            }
            current = current.parent;
        }

        return this; // We remain the head of the chain
    }

    async load() {
        const response = await fetch(this.packUrl);
        if (!response.ok) {
            throw new Error(`Failed to fetch resource pack from ${this.packUrl}: ${response.statusText}`);
        }

        this.zipBuffer = await response.arrayBuffer();
        this.fileMap = extractHeaders(this.zipBuffer);

        await this.extractMetadata();

        // 1. Eagerly pull block JSONs into memory before transferring zipBuffer
        const blockMapper = new BlockMapper(
            this.zipBuffer,
            this.fileMap,
            this.get(BlockTypeRegistry),
            this.get(BlockPermutationRegistry)
        );

        // 2. Transfer zipBuffer to worker to parse textures, atlases, and models
        const assetsPromise = this.parseAssets();

        // 3. Concurrently parse block definitions on the main thread
        blockMapper.parse();

        // 4. Await worker completion and payload unpack
        await assetsPromise;

        // 5. Marry block definitions to textures and models
        const typeRegistry = this.get(BlockTypeRegistry);
        typeRegistry.bindToRp(this);

        // 6. Synchronize newly unpacked binary registry data to GPU pipeline storage buffers and textures
        this.gpuResources?.syncFromRegistries();
    }

    private async extractMetadata() {
        const manifestFile = this.fileMap.get('resource_pack/manifest.json')
            || this.fileMap.get('manifest.json');

        if (!manifestFile) {
            this.metadata = {
                name: "Unnamed Pack",
                version: "1.0.0",
                description: ""
            };
            return;
        }

        const manifestJson = await fileToJson(this.zipBuffer, manifestFile);
        this.metadata = {
            name: manifestJson.header?.name ?? "Unnamed Pack",
            version: manifestJson.header?.version?.join('.') ?? "0.0.0",
            description: manifestJson.header?.description ?? ""
        };
    }

    private async parseAssets() {
        const registries = {
            blockTextures: this.get(BlockTextureRegistry),
            atlasTiles: this.get(AtlasTileRegistry),
            atlasLayers: this.get(AtlasRegistry),
            cubeGeometries: this.get(CubeGeometryRegistry),
            blockModels: this.get(BlockModelRegistry)
        };

        // Check IndexedDB cache first
        const cached = await PackCacheManager.getPackDeltas(this.packUrl);
        if (cached) {
            console.log(`[ResourcePack] Loaded delta from IndexedDB cache for: ${this.packUrl}`);
            applyDeltas(registries, cached.deltas);
            return;
        }

        // Cache miss: dispatch ZIP slice to worker
        const entryPoint = WorkerEntryPoint.getInstance();
        const zipCopy = this.zipBuffer.slice(0);

        const result = await entryPoint.parsePackToDeltas(zipCopy, this.packUrl);

        // Rehydrate worker postMessage payload into active executable delta proxies
        const executableDeltas: Record<string, BaseRegistryDelta> = {};
        for (const [key, deltaRecord] of Object.entries(result.deltas)) {
            executableDeltas[key] = restoreDeltaFromCacheRecord(deltaRecord);
        }

        applyDeltas(registries, executableDeltas);

        // Cache deltas in IndexedDB for instant warm loads
        await PackCacheManager.savePackDeltas(this.packUrl, this.metadata, executableDeltas);
    }
}
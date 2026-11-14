import { extractHeaders, fileToJson, ZipFileEntry } from '@engine/utils/decoders';
import { AtlasRegistry } from './rp_registries/atlasRegistry';
import { AtlasTileRegistry } from './rp_registries/atlasTileRegistry';
import { BlockModelRegistry } from './rp_registries/blockModelRegistry';
import { BlockTextureRegistry } from "./rp_registries/blockTextureRegistry";
import { BlockPermutationRegistry, BlockTypeRegistry } from './rp_registries/blockTypeRegistry';
import { CubeGeometryRegistry } from './rp_registries/cubeGeometryRegistry';
import { WorkerEntryPoint } from './worker/main';

import { GPUResourceManager } from '@engine/render/resources/gpuResourceManager';
import { ResourcePackIO } from './io/resourcePackIO';
import { BlockMapper } from './parsers/blockMapper';
import { CullingLayerRegistry, CullingRegistry } from './rp_registries/cullingRegistry';

export interface ResourcePackData {
    name: string;
    version: string;
    description: string;
}

export type RegistryConstructor<T = any> = (new (...args: any[]) => T) & {
    readonly registryName?: string;
};

export class ResourcePack {
    private fileMap: Map<string, ZipFileEntry> = new Map();
    private zipBuffer!: ArrayBuffer;

    public parent?: ResourcePack;
    public metadata!: ResourcePackData;
    public gpuResources!: GPUResourceManager;

    // Store registries keyed by their unique static registryName (e.g. "blockTextures", "cubeGeometries")
    public readonly registries = new Map<string, any>();

    constructor(public packUrl: string = "") {}

    /**
     * Retrieve a registry dynamically by its class type.
     * Fully type-safe and autocompleted at compile time.
     */
    public get<T>(ctor: RegistryConstructor<T>): T {
        const key = ctor.registryName ?? ctor.name;
        const registry = this.registries.get(key);
        if (!registry) {
            throw new Error(`Registry "${key}" not found in pack`);
        }
        return registry as T;
    }

    /**
     * Retrieve a registry dynamically by its string name.
     */
    public getByName(name: string): any {
        return this.registries.get(name);
    }

    /**
     * Registers a registry instance into the pack keyed by its static registryName.
     */
    public register<T extends object>(registry: T): T {
        const ctor = (registry as any).constructor;
        const key = (registry as any).registryName ?? ctor?.registryName ?? ctor?.name;
        this.registries.set(key, registry);
        return registry;
    }

    default() {
        this.register(new BlockTextureRegistry());
        this.register(new AtlasTileRegistry());
        this.register(new AtlasRegistry());
        this.register(new CubeGeometryRegistry());
        this.register(new BlockModelRegistry());
        this.register(new BlockTypeRegistry());
        this.register(new BlockPermutationRegistry());

        this.register(new CullingLayerRegistry());
        this.register(new CullingRegistry());

        this.gpuResources = new GPUResourceManager();
    }

    linkedClone(newUrl: string): ResourcePack {
        const clone = new ResourcePack(newUrl);
        clone.parent = this;
        clone.gpuResources = this.gpuResources;

        // Clone each registry using its constructor type dynamically
        for (const [name, registry] of this.registries.entries()) {
            const Ctor = registry.constructor as new (parent?: any) => any;
            clone.registries.set(name, new Ctor(registry));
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
                for (const [name, registry] of current.registries.entries()) {
                    const targetRegistry = packToRemove.registries.get(name);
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
        this.gpuResources?.syncFromRegistries(this);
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
        const entryPoint = WorkerEntryPoint.getInstance();
        const result = await entryPoint.parsePackToDeltas(this.zipBuffer, this.packUrl);

        ResourcePackIO.applyRecord(this, result.delta);
    }
}

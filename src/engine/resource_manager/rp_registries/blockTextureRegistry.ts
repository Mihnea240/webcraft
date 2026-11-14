import { InferCPUType } from "bitpacker";
import { TextureStruct } from "@engine/resource_manager/packing_schemas/rp/texture";
import * as Constants from "../constants";
import type { ResourcePack } from "../RP";
import { BufferStorageUnit } from "../storage/bufferStorageUnit";
import { ResourceRegistry } from "../storage/resourceRegistry";

// The data layout that gets packed for the GPU
export type BlockTextureDescriptor = InferCPUType<typeof TextureStruct>;

export interface BlockTextureVolatileEntry {
    localId: number;
    basePath: string;
    ao: number;
}

/**
 * Holds the local mappings and forwards descriptor storage operations to the GlobalStorage unit.
 */
export class BlockTextureRegistry extends ResourceRegistry<
    BlockTextureDescriptor,
    any,
    string,
    BlockTextureVolatileEntry
> {
    public static override readonly registryName = "blockTextures";
    declare public readonly storage: BufferStorageUnit<typeof TextureStruct, any>;

    createStorageUnit(): BufferStorageUnit<typeof TextureStruct, any> {
        return new BufferStorageUnit(
            TextureStruct,
            Constants.INITIAL_TEXTURE_DESCRIPTOR_BUFFER_SIZE / TextureStruct.stride,
            true
        );
    }

    public override bindVolatile(entries: BlockTextureVolatileEntry[], activeHead: ResourcePack): void {
        const headTextures = activeHead.get(BlockTextureRegistry);
        for (const entry of entries) {
            const baseTexId = headTextures.keyToId(entry.basePath);
            if (baseTexId !== undefined) {
                const targetId = this.sliceStart + entry.localId;
                this.storage.copySlot(baseTexId, targetId);
                // TODO: Set view.ambient_occlusion = entry.ao once TextureStruct (§2.3) includes ambient_occlusion
            }
        }
    }
}

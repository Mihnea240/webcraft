import { BinaryBlockPermutation } from "@engine/block/ecs";
import type { ParsedBlockTypeDef } from "@engine/resource_manager/parsers/ecsBlockMapper";
import { CORE_REGISTRIES } from "@engine/resource_manager/registry";
import { BlockDescriptor } from "@engine/resource_manager/rp_registries/blockTypeRegistry";
import type { World } from "@engine/world";

export const enum RemeshFlags {
    None = 0,
    Visual = 1 << 0,
    Lighting = 1 << 1,
    Collision = 1 << 2,
}

export class BlockDescriptorView {
    public descriptor!: BlockDescriptor;
    blockType?: ParsedBlockTypeDef;
    blockPermutation?: BinaryBlockPermutation;

    beforeUpdate?: (oldDescriptor: BlockDescriptor, newDescriptor: BlockDescriptor, flags: RemeshFlags) => void;

    constructor(private context: World, descriptor?: BlockDescriptor) {
        if (descriptor !== undefined) {
            this.setDescriptor(descriptor);
        }
    }

    setDescriptor(descriptor: BlockDescriptor) {
        this.descriptor = descriptor;
        this.blockType = undefined;
        this.blockPermutation = undefined;
    }

    getDescriptor() {
        return this.descriptor;
    }

    getBlockType(): ParsedBlockTypeDef | undefined {
        return this.blockType ??= this.context.registryContext.getBlockTypeDef(this.descriptor);
    }

    getBlockPermutation(): BinaryBlockPermutation {
        return this.blockPermutation ??= this.context.registryContext.getPermutationByDescriptor(this.descriptor);
    }

    /** Returns the block's selection AABB in `[0..1]` block-local units (default full cube). */
    getSelectionBox(): [number, number, number, number, number, number] {
        const selId = this.getBlockPermutation().selectionBoxId;
        if (selId === 0) return [0, 0, 0, 1, 1, 1];
        const box = this.context.assetContext
            .getRegistryByName(CORE_REGISTRIES.SELECTION_BOX_COMPONENT)
            .storage.get(selId);
        return [
            box.min_x / 16, box.min_y / 16, box.min_z / 16,
            (box.max_x - box.min_x) / 16, (box.max_y - box.min_y) / 16, (box.max_z - box.min_z) / 16,
        ];
    }

    update(): RemeshFlags {
        return RemeshFlags.None;
    }
}

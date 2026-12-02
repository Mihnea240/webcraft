import {
    ComponentMaskLayout,
    getComponentDenseIndex,
    StaticComponentSlot,
} from "./componentSlots";

/**
 * Flat binary BlockPermutation backed by a `Uint16Array` of component registry entry IDs:
 * - `slots[0..5]`: fixed static header (`Geometry`, `MaterialInstances`, `Transformation`,
 *   `Light`, `CollisionBox`, `SelectionBox`) — direct O(1) indexing with zero popcount.
 * - `slots[6+]`: dense optional Bedrock & custom components indexed via `ComponentMaskLayout`.
 * - Value `0` in any slot represents that component registry's implicit Bedrock default.
 */
export class BinaryBlockPermutation {
    public readonly slots: Uint16Array;

    constructor(slotCountOrSlots: number | Uint16Array) {
        this.slots = typeof slotCountOrSlots === "number"
            ? new Uint16Array(slotCountOrSlots)
            : slotCountOrSlots;
    }

    // --- Hot Static Header Accessors (perm[0..5], zero popcount) ---

    public get geometryId(): number { return this.slots[StaticComponentSlot.GEOMETRY]; }
    public set geometryId(id: number) { this.slots[StaticComponentSlot.GEOMETRY] = id; }

    public get materialInstancesId(): number { return this.slots[StaticComponentSlot.MATERIAL_INSTANCES]; }
    public set materialInstancesId(id: number) { this.slots[StaticComponentSlot.MATERIAL_INSTANCES] = id; }

    public get transformationId(): number { return this.slots[StaticComponentSlot.TRANSFORMATION]; }
    public set transformationId(id: number) { this.slots[StaticComponentSlot.TRANSFORMATION] = id; }

    public get lightId(): number { return this.slots[StaticComponentSlot.LIGHT]; }
    public set lightId(id: number) { this.slots[StaticComponentSlot.LIGHT] = id; }

    public get collisionBoxId(): number { return this.slots[StaticComponentSlot.COLLISION_BOX]; }
    public set collisionBoxId(id: number) { this.slots[StaticComponentSlot.COLLISION_BOX] = id; }

    public get selectionBoxId(): number { return this.slots[StaticComponentSlot.SELECTION_BOX]; }
    public set selectionBoxId(id: number) { this.slots[StaticComponentSlot.SELECTION_BOX] = id; }

    // --- Unified Static + Sparse Accessors ---

    public getComponentId(layout: ComponentMaskLayout, componentSlotId: number): number {
        const denseIdx = getComponentDenseIndex(layout.masks, layout.prefixPopCount, componentSlotId);
        return denseIdx === -1 ? 0 : this.slots[denseIdx];
    }

    public setComponentId(layout: ComponentMaskLayout, componentSlotId: number, entryId: number): boolean {
        const denseIdx = getComponentDenseIndex(layout.masks, layout.prefixPopCount, componentSlotId);
        if (denseIdx === -1) return false;
        this.slots[denseIdx] = entryId;
        return true;
    }

    public clone(): BinaryBlockPermutation {
        return new BinaryBlockPermutation(new Uint16Array(this.slots));
    }
}

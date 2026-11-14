import { ResourceRegistry } from "@engine/resource_manager/resourceRegistry";
import * as Constants from "../constants";
import { ArrayStorageUnit } from "../storage/arrayStorageUnit";

export const enum AtlasCategory {
    /** Block textures, including color and MERS data. */
    Terrain = 0,
    Items = 1,
    Entities = 2,
    MISC = 3
}

/**
 * Pure descriptor data for an atlas layer slice in the 2D texture array.
 * Contains only primitives so it can be transformed into a binary struct or GPU buffer.
 */
export interface AtlasLayer {
    category: AtlasCategory;
    layerIndex: number;
    lastRow: number;
}

/**
 * An allocated band of 16-pixel rows within an atlas layer.
 */
export interface AtlasBand {
    rowStart: number;
    rowCount: number;
    packId: string;
}

export class AtlasRegistry extends ResourceRegistry<AtlasLayer, AtlasBand[], string> {
    public static override readonly registryName = "atlasLayers";
    declare public readonly storage: ArrayStorageUnit<AtlasLayer, AtlasBand[]>;

    public colorBuffer!: ArrayBuffer;
    public mersBuffer?: ArrayBuffer;

    /** Row bands allocated by this specific pack node (used to free rows on pack unload). */
    public readonly allocatedBands: AtlasBand[] = [];

    constructor(parent?: AtlasRegistry) {
        super(parent);
        if (parent) {
            this.colorBuffer = parent.colorBuffer;
            this.mersBuffer = parent.mersBuffer;
        } else {
            this.colorBuffer = new ArrayBuffer(Constants.INITIAL_ATLAS_SIZE);
        }
    }

    createStorageUnit() {
        return new ArrayStorageUnit<AtlasLayer, AtlasBand[]>(0, true);
    }

}

import { ArrayStorageUnit } from "../../registry/arrayStorageUnit";
import * as Constants from "../constants";
import { ResourceRegistry } from "./resourceRegistry";

export type AtlasLayer = {
    filledSpots: number;
    mers: boolean;
    offset: number;
    padding: number;
    occupancy?: Uint8Array;
    pointer?: { x: number; y: number };
};

export class AtlasRegistry extends ResourceRegistry<AtlasLayer, any> {
    public static override readonly registryName = "atlasLayers";
    declare public readonly storage: ArrayStorageUnit<AtlasLayer, any>;
    atlasBuffer!: ArrayBuffer;

    constructor(parent?: AtlasRegistry) {
        super(parent);
        if (parent) {
            this.atlasBuffer = parent.atlasBuffer;
        } else {
            this.atlasBuffer = new ArrayBuffer(Constants.INITIAL_ATLAS_SIZE);
        }
    }

    createStorageUnit() {
        return new ArrayStorageUnit<AtlasLayer, any>(0, true);
    }
}

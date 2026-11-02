import { ArrayStorageUnit } from "../memory_management/arrayStorageUnit";
import { ResourceRegistry } from "./resourceRegistry";
import * as Constants from "../constants";

export type AtlasLayer = {
    filledSpots: number;
    mers: boolean;
    offset: number;
    padding: number;
    occupancy?: Uint8Array;
    pointer?: { x: number; y: number };
}

export class AtlasRegistry extends ResourceRegistry<AtlasLayer, any> { 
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
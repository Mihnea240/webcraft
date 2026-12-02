export interface BoneData {
    pivot?: [number, number, number];
    cubeStartId: number;
    cubeCount: number;
}

export class BlockModel {
    boneNameToId: Map<string, number> = new Map();
    boneParents: number[] = [];
    boneData: BoneData[] = [];
    visibleBounds = {
        width: 0,
        height: 0,
    };
}

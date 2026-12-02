import { CullingCondition } from "../parsers/cullingMapper";

export interface CullingRule {
    cullingCondition: CullingCondition;
    direction: number;
    cullAgainstFullAndOpaque: boolean;
    boneId: number;
    cubeRelativeId: number;
    face: number;
}

export const enum CullingMode {
    NONE = 0,
    FULL_OPAQUE = 1,
    FULL_LAYER = 2,
    CUSTOM_START = 3,
}

import { CullingCondition } from "../parsers/cullingMapper";
import { ArrayStorageUnit } from "../storage";
import { ResourceRegistry } from "../storage/resourceRegistry";

export class CullingLayerRegistry {
    public static readonly registryName = "cullingLayer";
    nameToId: Map<string, number> = new Map();

    constructor() {
        this.nameToId.set("default", 0);
    }

    push(name: string) {
        const id = this.nameToId.get(name);
        if (id !== undefined) {
            return id;
        }

        const newId = this.nameToId.size;
        this.nameToId.set(name, newId);
        return newId;
    }

    keyToId(name: string) {
        return this.nameToId.get(name);
    }
}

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

export class CullingRegistry extends ResourceRegistry<CullingRule[], string[]> {
    public static override readonly registryName = "culling";
    declare public readonly storage: ArrayStorageUnit<CullingRule[], string[]>;

    static default = {
        cullingCondition: CullingCondition.OPAQUE,
        direction: 0,
        cullAgainstFullAndOpaque: true,
        boneId: 0,
        cubeRelativeId: 0,
        face: 0
    };

    constructor(parent?: ResourceRegistry<CullingRule[], string[]>) {
        super(parent);
        if (!parent) {
            this.register("none", [], []);
            this.register("geometry.full_block", [], []);
            this.register("full_layer", [], []);
        }
    }

    createStorageUnit(): ArrayStorageUnit<CullingRule[], string[]> {
        return new ArrayStorageUnit<CullingRule[], string[]>(1024, true);
    }

    moldToModel(cullingRule: string, boneNamesToId: Map<string, number>) {
        const id = this.keyToId(cullingRule);
        if (!id) {
            return 0;
        }

        const rules = this.storage.get(id);
        const meta = this.storage.getMeta(id);
        if (!rules || !meta) return id;

        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            const boneName = meta[i];
            const boneId = boneNamesToId.get(boneName) ?? 0;
            rule.boneId = boneId;
        }

        return id;
    }
}

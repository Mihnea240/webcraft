import { hash3D } from "src/engine/utils/hash3D";
import { VariableBufferStorageUnit } from "../../registry/variableBufferStorageUnit";
import type { ResourcePack } from "../RP";
import { BlockTextureRegistry } from "./blockTextureRegistry";
import { ResourceRegistry } from "./resourceRegistry";

export type AtlasTileVolatileEntry = [localWordOffset: number, texturePath: string];

export class AtlasTileRegistry extends ResourceRegistry<
    number,
    void,
    string,
    AtlasTileVolatileEntry
> {
    public static override readonly registryName = "atlasTiles";
    declare public readonly storage: VariableBufferStorageUnit<Uint16Array, void>;

    createStorageUnit(): VariableBufferStorageUnit<Uint16Array, void> {
        return new VariableBufferStorageUnit<Uint16Array, void>(Uint16Array, 4096, false);
    }

    public override bindVolatile(entries: AtlasTileVolatileEntry[], activeHead: ResourcePack): void {
        const headTextures = activeHead.get(BlockTextureRegistry);
        for (const [localWordOffset, texturePath] of entries) {
            const texId = headTextures.keyToId(texturePath);
            if (texId !== undefined) {
                this.storage.set(this.sliceStart + localWordOffset, texId);
            }
        }
    }

    /**
     * Resolves the final texture ID in BlockTextureRegistry from a single-buffer `length | elements` entry:
     * - `len === 1` (`1 | textureId`): Fast path, returns `textureId` with zero hash math.
     * - `len > 1` (`2N | texId0 | weight0 | ...`): Slow path, hashes 3D block coordinates and picks weighted variant.
     */
    public getTextureId(
        tileId: number,
        worldX: number,
        worldY: number,
        worldZ: number
    ): number {
        const len = this.storage.get(tileId);
        if (!len) return 0;

        // Fast path: Single texture (1 | textureId)
        if (len === 1) {
            return this.storage.get(tileId + 1);
        }

        // Slow path: Weighted variations (2N | texId0 | weight0 | ...)
        const variationCount = len >> 1;
        const blockHash = hash3D(worldX, worldY, worldZ);
        const roll = blockHash % 100;
        let cumulativeWeight = 0;

        for (let i = 0; i < variationCount; i++) {
            const pairIndex = tileId + 1 + (i << 1);
            const textureId = this.storage.get(pairIndex);
            const weight = this.storage.get(pairIndex + 1);

            cumulativeWeight += weight;
            if (roll < cumulativeWeight || i === variationCount - 1) {
                return textureId;
            }
        }

        return 0;
    }
}

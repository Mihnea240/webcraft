import { BlockPallet, Chunk } from "@engine/chunk";
import { CORE_REGISTRIES } from "@engine/resource_manager/registry";
import { World } from "../world";

export type PalletRecord = {
    blockDescriptors: string[];
    descriptorInstances: number[];
    palletHoles: number;
}

export type ChunkRecord = {
    worldId: string;
    chunkX: number;
    chunkY: number;
    chunkZ: number;

    data: ArrayBuffer;
    pallet: PalletRecord;
}

export class ChunkIDB {
    constructor(public world: World) {}

    getChunkKey(chunk: Chunk): [string, number, number, number] {
        const [chunkX, chunkY, chunkZ] = chunk.worldPosition;
        const worldId = this.world.metadata.id;
        return [worldId, chunkX, chunkY, chunkZ];
    }

    toChunkRecord(chunk: Chunk): ChunkRecord {
        const [chunkX, chunkY, chunkZ] = chunk.worldPosition;
        const palletRecord = this.toPalletRecord(chunk.pallet);
        const metadata = this.world.metadata;

        return {
            worldId: metadata.id,
            chunkX,
            chunkY,
            chunkZ,
            data: chunk.data!.data.buffer,
            pallet: palletRecord,
        };
    }

    fromChunkRecord(record: ChunkRecord): Chunk {
        const chunk = new Chunk(this.world, [record.chunkX, record.chunkY, record.chunkZ]);
        chunk.pallet = this.fromPalletRecord(record.pallet);

        chunk.allocate();
        chunk.data!.data = record.data;

        return chunk;
    }

    toPalletRecord(pallet: BlockPallet): PalletRecord {
        const palletRecord: PalletRecord = {
            blockDescriptors: ["minecraft:air"],
            descriptorInstances: pallet.descriptorInstances,
            palletHoles: pallet.palletHoles,
        };

        for (let i = 1; i < pallet.descriptors.length; i++) {
            const descriptor = pallet.descriptors[i];
            const def = this.world.registryContext.getBlockTypeDef(descriptor);
            palletRecord.blockDescriptors.push(def?.identifier ?? "minecraft:air");
        }

        return palletRecord;
    }

    fromPalletRecord(record: PalletRecord): BlockPallet {
        const pallet = new BlockPallet(this.world);
        pallet.palletHoles = record.palletHoles;
        pallet.descriptorInstances = record.descriptorInstances;

        for (let i = 1; i < record.blockDescriptors.length; i++) {
            const name = record.blockDescriptors[i];
            const typeId = this.world.registryContext.resolveBucket1ByName(CORE_REGISTRIES.BLOCK_TYPES, name) ?? 0;
            pallet.descriptorToId.set(typeId, i);
            pallet.descriptors[i] = typeId;
            const perm = this.world.registryContext.getPermutationByDescriptor(typeId);
            if (perm) {
                pallet.permutations[i - 1] = perm;
            }
        }

        return pallet;
    }
}

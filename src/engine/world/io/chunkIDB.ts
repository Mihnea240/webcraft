import { BlockPallet, Chunk } from "src/engine/chunk";
import { BlockPermutationRegistry, BlockTypeRegistry } from "src/engine/resource_manager/registry";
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

export class ChunkIDB{
    constructor(public world: World) {
        
    }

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
        const blockTypeRegistry = this.world.resourcePack.get(BlockTypeRegistry);

        const palletRecord: PalletRecord = {
            blockDescriptors: ["air"],
            descriptorInstances: pallet.descriptorInstances,
            palletHoles: pallet.palletHoles,
        };

        for (const descriptor of pallet.descriptors) {
            const blockType = blockTypeRegistry.storage.get(descriptor)!;
            const blockName = blockTypeRegistry.idToKey(descriptor)!;

            if (blockType.states === undefined) {
                console.log(`Block type "${blockName}" does not have states defined.`);
                continue;
            }
            const decodeStates = blockType.states.decode(descriptor);

            const StringDescriptor = blockName + JSON.stringify(decodeStates);
            console.log(StringDescriptor);

            //To do implement state serialization and deserialization
            palletRecord.blockDescriptors.push(blockName);
        }

        return palletRecord;
    }

    fromPalletRecord(record: PalletRecord): BlockPallet {
        const pallet = new BlockPallet(this.world);
        const rp = this.world.resourcePack;
        const blockTypeRegistry = rp.get(BlockTypeRegistry);
        const permutationRegistry = rp.get(BlockPermutationRegistry);

        pallet.palletHoles = record.palletHoles;
        pallet.descriptorInstances = record.descriptorInstances;

        for (let i = 0; i < record.blockDescriptors.length; i++) {
            const descriptor = record.blockDescriptors[i];

            const blockDescriptor = blockTypeRegistry.keyToId(descriptor) ?? 0;
            pallet.descriptorToId.set(blockDescriptor, i);
            pallet.descriptors[i] = blockDescriptor;

            const permutation = permutationRegistry.getByDescriptor(blockDescriptor);
            pallet.permutations[i] = permutation!;
        }

        return pallet;
    }


}
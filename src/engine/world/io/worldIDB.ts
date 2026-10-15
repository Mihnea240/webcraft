import { Chunk } from "src/engine/chunk";
import { World } from "../world";
import { ChunkIDB, ChunkRecord } from "./chunkIDB";
import { PlayerIDB, PlayerRecord } from "./playerIDB";

import * as IDB from "idb";
import { Player } from "src/engine/player";

export type WorldRecord = {
    worldId: string;
    seed: number;
    name: string;
    createdAt: number;
    modifiedAt: number;
}

export interface WorldDatabase extends IDB.DBSchema {
    worlds: {
        key: string;
        value: WorldRecord;
    };

    players: {
        key: [string, string];
        value: PlayerRecord;
    };

    chunks: {
        key: [string, number, number, number];
        value: ChunkRecord;
    };
}

const dbPromise = IDB.openDB<WorldDatabase>("webcraft", 1, {
    upgrade(db) {
        db.createObjectStore("worlds");
        db.createObjectStore("chunks");
        db.createObjectStore("players");
    },
});

export class WorldIDB {
    chunkIDB: ChunkIDB;
    playerIDB: PlayerIDB;
    db!: IDB.IDBPDatabase<WorldDatabase>;

    constructor(public world: World) {
        this.chunkIDB = new ChunkIDB(world);
        this.playerIDB = new PlayerIDB(world);
    }

    toRecord(): WorldRecord {
        const metadata = this.world.metadata;

        return {
            worldId: metadata.id,
            seed: metadata.seed,
            name: metadata.name,
            createdAt: metadata.createdAt,
            modifiedAt: metadata.modifiedAt,
        };
    }

    fromRecord(record: WorldRecord) {
        const metadata = this.world.metadata;

        metadata.id = record.worldId;
        metadata.seed = record.seed;
        metadata.name = record.name;
        metadata.createdAt = record.createdAt;
        metadata.modifiedAt = record.modifiedAt;

        this.world.metadata = metadata;
    }

    saveWorldMetadata() {
        const worldRecord = this.toRecord();
        return this.db.put("worlds", worldRecord, worldRecord.worldId);
    }

    async aquireDatabase() {
        this.db = await dbPromise;
    }

    saveChunks(chunks: Iterable<Chunk>, transaction = this.db.transaction("chunks", "readwrite")) {
        const chunkStore = transaction.objectStore("chunks");
        for (const chunk of chunks) {
            const chunkRecord = this.chunkIDB.toChunkRecord(chunk);
            const key = this.chunkIDB.getChunkKey(chunk);

            chunkStore.put(chunkRecord, key);
        }

        return transaction.done;
    }

    savePlayers(players: Iterable<Player>, transaction = this.db.transaction("players", "readwrite")) {
        const playerStore = transaction.objectStore("players");
        for (const player of players) {
            const playerRecord = this.playerIDB.toRecord(player);
            const key = this.playerIDB.getPlayerKey(player);

            playerStore.put(playerRecord, key);
        }

        return transaction.done;
    }

    getChunks(center: [number, number, number], radius: number, transaction = this.db.transaction("chunks", "readonly")) {
        const chunkStore = transaction.objectStore("chunks");
        const chunks: Chunk[] = [];

        const [centerX, centerY, centerZ] = center;

        for (let x = centerX - radius; x <= centerX + radius; x++) {
            for (let y = centerY - radius; y <= centerY + radius; y++) {
                for (let z = centerZ - radius; z <= centerZ + radius; z++) {
                    const key: [string, number, number, number] = [this.world.metadata.id, x, y, z];
                    const chunkRecordPromise = chunkStore.get(key);

                    chunkRecordPromise.then((chunkRecord) => {
                        if (chunkRecord) {
                            const chunk = this.chunkIDB.fromChunkRecord(chunkRecord);
                            chunks.push(chunk);
                        }
                    });
                }
            }
        }

        return transaction.done.then(() => chunks);
    }

    getPlayer(playerId: string, transaction = this.db.transaction("players", "readonly")) {
        const playerStore = transaction.objectStore("players");
        const key: [string, string] = [this.world.metadata.id, playerId];
        const playerRecordPromise = playerStore.get(key);

        return playerRecordPromise;
    }

    getMetadata(transaction = this.db.transaction("worlds", "readonly")) {
        const worldStore = transaction.objectStore("worlds");
        const key = this.world.metadata.id;
        const worldRecordPromise = worldStore.get(key);

        return worldRecordPromise.then((worldRecord) => {
            if (worldRecord) {
                this.fromRecord(worldRecord);
                return worldRecord;
            } else {
                return undefined;
            }
        });
    }
}
import { Player } from "src/engine/player";
import { World } from "../world";

export type PlayerRecord = {
    worldId: string;
    transform: number[];
    inventory: any;
};

export class PlayerIDB {
    constructor(public world: World) {}

    getPlayerKey(player: Player): [string, string] {
        const worldId = this.world.metadata.id;
        const playerId = player.metadata.id;

        return [worldId, playerId];
    }

    toRecord(player: Player): PlayerRecord {
        player.camera.updateMatrix();
        return {
            worldId: this.world.metadata.id,
            transform: player.camera.matrix.toArray(),
            inventory: "To do implement inventory serialization and deserialization"
        };
    }

    fromRecord(player: Player, record: PlayerRecord) {
        if (record.transform && record.transform.length === 16) {
            player.camera.matrix.fromArray(record.transform);
            player.camera.matrix.decompose(player.camera.position, player.camera.quaternion, player.camera.scale);
            player.camera.updateMatrixWorld(true);
        }
    }
}
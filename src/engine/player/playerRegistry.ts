import { Player } from "../player/player";

export class PlayerRegistry {
    players: Map<string, Player> = new Map();

    addPlayer(player: Player): void {
        this.players.set(player.metadata.id, player);
    }

    getPlayer(id: string): Player | undefined {
        return this.players.get(id);
    }

    removePlayer(player: Player): void {
        this.players.delete(player.metadata.id);
    }

    *getPlayers() {
        yield* this.players.values();
    }
}

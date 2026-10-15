export class PlayerMetadata {
    id: string;
    name: string;
    createdAt: number;
    modifiedAt: number;

    constructor(id: string = "player-1", name: string = "Steve") {
        this.id = id;
        this.name = name;
        this.createdAt = Date.now();
        this.modifiedAt = Date.now();
    }
}


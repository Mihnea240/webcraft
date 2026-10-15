


export class WorldMetadata {
    id: string = "";
    seed: number = 0;
    name: string = "My world";
    createdAt: number = Date.now();
    modifiedAt: number = Date.now();

    constructor(id: string) {
        this.id = id;
    }
}
import { Player } from "src/engine/player";
import { World } from "../world";

export class WorldDatabaseManager {
    private autoSaveTimer?: number;
    private isInitialized = false;

    constructor(public world: World) {}

    async init(): Promise<void> {
        if (this.isInitialized) return;

        try {
            await this.world.worldIDB.aquireDatabase();
            const existingMetadata = await this.world.worldIDB.getMetadata();
            if (!existingMetadata) {
                await this.world.worldIDB.saveWorldMetadata();
                console.log(`[WorldDatabaseManager] Initialized world metadata for: ${this.world.metadata.id}`);
            } else {
                console.log(`[WorldDatabaseManager] Loaded existing world metadata:`, existingMetadata);
            }
            this.isInitialized = true;
        } catch (err) {
            console.error("[WorldDatabaseManager] Failed to initialize database:", err);
        }
    }

    async saveUnsavedChunks(): Promise<number> {
        if (!this.isInitialized) return 0;

        const chunks = this.world.chunkManager.getAndClearUnsavedChunks();
        if (chunks.length === 0) return 0;

        try {
            await this.world.worldIDB.saveChunks(chunks);
            console.log(`[WorldDatabaseManager] Saved ${chunks.length} modified chunk(s) to IndexedDB.`);
            return chunks.length;
        } catch (err) {
            console.error("[WorldDatabaseManager] Failed to save unsaved chunks:", err);
            // Re-queue chunks so changes aren't lost
            for (const chunk of chunks) {
                this.world.chunkManager.unsavedChunks.add(chunk);
            }
            return 0;
        }
    }

    async savePlayers(): Promise<void> {
        if (!this.isInitialized) return;

        const players = Array.from(this.world.playerRegistry.getPlayers());
        if (players.length === 0) return;

        try {
            await this.world.worldIDB.savePlayers(players);
        } catch (err) {
            console.error("[WorldDatabaseManager] Failed to save players:", err);
        }
    }

    async hydratePlayer(player: Player): Promise<boolean> {
        if (!this.isInitialized) {
            await this.init();
        }

        try {
            const playerId = player.metadata.id;
            const record = await this.world.worldIDB.getPlayer(playerId);
            if (record) {
                this.world.worldIDB.playerIDB.fromRecord(player, record);
                console.log(`[WorldDatabaseManager] Hydrated player "${playerId}" from database.`);
                return true;
            } else {
                console.log(`[WorldDatabaseManager] No saved record found for player "${playerId}".`);
            }
        } catch (err) {
            console.error(`[WorldDatabaseManager] Error hydrating player "${player.metadata.id}":`, err);
        }
        return false;
    }

    async saveAll(): Promise<void> {
        if (!this.isInitialized) return;

        await this.saveUnsavedChunks();
        await this.savePlayers();
        await this.world.worldIDB.saveWorldMetadata();
    }

    startAutoSave(intervalMs: number = 30000): void {
        if (typeof window === "undefined") return;

        this.stopAutoSave();
        this.autoSaveTimer = window.setInterval(async () => {
            await this.saveUnsavedChunks();
            await this.savePlayers();
        }, intervalMs);

        window.addEventListener("beforeunload", this.handleBeforeUnload);
    }

    stopAutoSave(): void {
        if (this.autoSaveTimer) {
            clearInterval(this.autoSaveTimer);
            this.autoSaveTimer = undefined;
        }
        if (typeof window !== "undefined") {
            window.removeEventListener("beforeunload", this.handleBeforeUnload);
        }
    }

    private handleBeforeUnload = () => {
        this.saveUnsavedChunks();
        this.savePlayers();
    };
}


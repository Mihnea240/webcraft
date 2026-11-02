import { ResourcePack } from "@engine/resource_manager/RP";
import { World } from "@engine/world";
import { compose, reflect, shadowRoot, shadowStyle, watcher } from 'web-components';

@compose("webcraft-pack")
export class WebcraftPack extends HTMLElement {
    @shadowRoot()
    accessor html = `<slot></slot>`;

    @shadowStyle()
    accessor css = `
        :host {
            display: contents;
        }
    `;

    @reflect("packs")
    accessor packsStr = "";

    public rootPack?: ResourcePack;
    public activePack?: ResourcePack;
    private loadedPacks = new Map<string, ResourcePack>();
    private attachedWorlds = new Set<World>();
    private isSyncing = false;

    connectedCallback() {
        this.addEventListener("request-resource-pack", this.onRequestResourcePack as EventListener);
        document.addEventListener("request-resource-pack", this.onRequestResourcePack as EventListener);

        if (this.packsStr) {
            this.syncPacks();
        }
    }

    disconnectedCallback() {
        this.removeEventListener("request-resource-pack", this.onRequestResourcePack as EventListener);
        document.removeEventListener("request-resource-pack", this.onRequestResourcePack as EventListener);
    }

    @watcher("packs", { after: true })
    onPacksChanged() {
        this.syncPacks();
    }

    public get packs(): string[] {
        return this.packsStr
            ? this.packsStr.split(",").map(p => p.trim()).filter(Boolean)
            : [];
    }

    public set packs(list: string[]) {
        this.packsStr = list.join(", ");
    }

    /**
     * Dynamically appends a resource pack into the active cascade chain.
     */
    public async addPack(url: string): Promise<ResourcePack> {
        const cleanUrl = url.trim();
        if (this.loadedPacks.has(cleanUrl)) {
            return this.loadedPacks.get(cleanUrl)!;
        }

        console.log(`[WebcraftPack] Loading resource pack: ${cleanUrl}`);

        let newPack: ResourcePack;
        if (!this.activePack) {
            newPack = new ResourcePack(cleanUrl);
            newPack.default();
            this.rootPack = newPack;
        } else {
            newPack = this.activePack.linkedClone(cleanUrl);
        }

        await newPack.load();
        this.activePack = newPack;
        this.loadedPacks.set(cleanUrl, newPack);

        // Keep reflected attribute synchronized
        const currentList = this.packs;
        if (!currentList.includes(cleanUrl)) {
            currentList.push(cleanUrl);
            this.packsStr = currentList.join(", ");
        }

        // Notify and update all attached worlds
        for (const world of this.attachedWorlds) {
            world.setResourcePack(this.activePack);
            if (!world.isWorldLoaded) {
                world.loadWorld();
            } else {
                world.chunkManager.remeshAllChunks?.();
            }
        }

        this.dispatchEvent(new CustomEvent("pack-loaded", {
            detail: { pack: newPack, url: cleanUrl },
            bubbles: true
        }));

        console.log(`[WebcraftPack] Successfully loaded and synchronized pack: ${cleanUrl}`);
        return newPack;
    }

    /**
     * Removes a pack from the cascade chain and updates child worlds.
     */
    public removePack(url: string): void {
        const cleanUrl = url.trim();
        const packToRemove = this.loadedPacks.get(cleanUrl);
        if (!packToRemove || !this.activePack) return;

        this.activePack = this.activePack.removePack(packToRemove);
        this.loadedPacks.delete(cleanUrl);

        const currentList = this.packs.filter(p => p !== cleanUrl);
        this.packsStr = currentList.join(", ");

        for (const world of this.attachedWorlds) {
            world.setResourcePack(this.activePack);
            world.chunkManager.remeshAllChunks?.();
        }

        this.dispatchEvent(new CustomEvent("pack-removed", {
            detail: { url: cleanUrl },
            bubbles: true
        }));
    }

    private async syncPacks() {
        if (this.isSyncing) return;
        this.isSyncing = true;
        try {
            const urls = this.packs;
            for (const url of urls) {
                if (!this.loadedPacks.has(url)) {
                    await this.addPack(url);
                }
            }
        } finally {
            this.isSyncing = false;
        }
    }

    private onRequestResourcePack = (e: CustomEvent<World>) => {
        const world = e.detail;
        if (!world) return;

        this.attachedWorlds.add(world);

        if (this.activePack) {
            world.setResourcePack(this.activePack);
            world.loadWorld();
        } else {
            this.syncPacks().then(() => {
                if (this.activePack) {
                    world.setResourcePack(this.activePack);
                    world.loadWorld();
                }
            });
        }
    };
}


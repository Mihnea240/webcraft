import { AssetContext } from "@engine/resource_manager/assetContext";
import { PackStackSlot } from "@engine/resource_manager/registry";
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

    public assetContext = new AssetContext();
    private packStack: PackStackSlot[] = [];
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

    public async addPack(url: string) {
        const cleanUrl = url.trim();
        const existing = this.packStack.find(s => s.url === cleanUrl);
        if (existing) return this.assetContext.loadedPacks.get(existing.packId!)!;

        console.log(`[WebcraftPack] Loading resource pack: ${cleanUrl}`);
        const loaded = await this.assetContext.loadPack(cleanUrl);
        this.packStack.push({
            url: cleanUrl,
            packId: loaded.handle.packId,
            handle: loaded.handle,
            enabled: true,
        });

        const currentList = this.packs;
        if (!currentList.includes(cleanUrl)) {
            currentList.push(cleanUrl);
            this.packsStr = currentList.join(", ");
        }

        for (const world of this.attachedWorlds) {
            world.setAssetContext(this.assetContext, this.packStack);
            if (!world.isWorldLoaded) {
                world.loadWorld();
            } else {
                world.chunkManager.remeshAllChunks();
            }
        }

        this.dispatchEvent(new CustomEvent("pack-loaded", {
            detail: { pack: loaded, url: cleanUrl },
            bubbles: true
        }));

        console.log(`[WebcraftPack] Loaded pack: ${cleanUrl}`);
        return loaded;
    }

    private async syncPacks() {
        if (this.isSyncing) return;
        this.isSyncing = true;
        try {
            for (const url of this.packs) {
                if (!this.packStack.some(s => s.url === url)) {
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

        if (this.packStack.length > 0) {
            world.setAssetContext(this.assetContext, this.packStack);
            world.loadWorld();
        } else {
            this.syncPacks().then(() => {
                if (this.packStack.length > 0) {
                    world.setAssetContext(this.assetContext, this.packStack);
                    world.loadWorld();
                }
            });
        }
    };
}

import { AtlasBuilder } from "@engine/utils/atlasBuilder";
import { extractFromImageFile, fileToJson, ZipFileEntry } from "@engine/utils/decoders";
import { AtlasCategory } from "../rp_registries";
import { CORE_REGISTRIES, PackBuilder, Registry } from "../registry";
import type { BlockTextureDescriptor } from "../rp_registries/blockTextureRegistry";

import * as Constants from "../constants";

import { colorFromHex, imageWithOverlay, imageWithTint } from "@engine/utils/imageManipulations";

import type { FlipbookTexture, FlipbookTextureFile } from "@bedrock-types/rp/textures/flipbook_textures";
import type { TerrainTextureFile, Texture2, TextureData1, Variantions } from "@bedrock-types/rp/textures/terrain_texture";

type ImageConfig = {
    position?: { x: number, y: number }; // Optional position for placing the image in the atlas
    frames?: number[]; // Optional frames for flipbook textures

    // The name registered in the texture registry for this entry
    // For entries with tint/overlay, it will be different from the path
    textureRegistryName: string;
    path: string; // Path to the texture file (without extension)
} & Texture2;

type TextureSetResult = {
    colorTexture: { width: number, height: number, data: Uint8Array };
    mersTexture?: { width: number, height: number, data: Uint8Array };
};

export interface AtlasWorkerBand {
    category: AtlasCategory;
    localLayerIndex: number;
    rowCount: number;
    padding: number;
    colorBuffer: ArrayBuffer;
    mersBuffer?: ArrayBuffer;
}

export interface TileDef {
    readonly key: string;
    readonly variants: Array<{ readonly textureKey: string; readonly weight?: number }>;
    readonly aliasOf?: string;
}

interface LocalLayer {
    color: AtlasBuilder;
    mers?: AtlasBuilder;
    hasMers: boolean;
}

class TerrainParser {
    constructor(private terrainTextureJson: TerrainTextureFile) {}

    *enties(entry: TextureData1) {
        if (Array.isArray(entry.textures)) {
            for (let i = 0; i < entry.textures!.length; i++) {
                let texture = entry.textures![i];
                if (typeof texture === "string") {
                    texture = { path: texture };
                    entry.textures![i] = texture;
                }

                const variations = (texture as Texture2).variations;
                if (variations) {
                    this.resolveVariations(variations);
                }
                yield texture as Texture2;
            }
        } else if (typeof entry.textures === "string") {
            const texture = { path: entry.textures };
            entry.textures = texture as any;
            yield texture;
        } else {
            const texture = entry.textures as Texture2;
            const variations = texture.variations;
            if (variations) {
                this.resolveVariations(variations);
            }

            yield texture;
        }
    }

    resolveVariations(variations: Variantions) {
        const nullWeightCount = variations.filter(v => v.weight === undefined).length;
        const totalWeight = variations.reduce((sum, v) => sum + (v.weight ?? 0), 0);
        const weightDistribution = Math.floor((100 - totalWeight) / nullWeightCount);

        for (const variation of variations) {
            variation.weight ??= weightDistribution;
        }
    }

    getTextureEntry(atlas_tile: string, index?: number): Texture2 {
        const entry = this.terrainTextureJson.texture_data![atlas_tile];
        if (!entry) {
            throw new Error(`Terrain texture entry not found for atlas_tile: ${atlas_tile}`);
        }

        let tex = entry.textures;
        if (Array.isArray(tex)) {
            const idx = index !== undefined ? index : 0;
            const texture = tex[idx];
            if (typeof texture === "string") {
                const obj = { path: texture } as Texture2;
                tex[idx] = obj;
                return obj;
            }
            return texture as Texture2;
        } else {
            if (typeof tex === "string") {
                const obj = { path: tex } as Texture2;
                entry.textures = obj as any;
                return obj;
            }
            return tex as Texture2;
        }
    }

    incorporateVariation(config: ImageConfig, variationIndex: number) {
        const variation = config.variations![variationIndex];
        config.path = variation.path;
        config.textureRegistryName = !!(config.tint_color || config.overlay_color) ? `${config.path}__${variationIndex}` : config.path;
    }
}

export class TextureMapper {
    terrainTextureJson!: TerrainTextureFile;
    flipbookTextureJson!: FlipbookTextureFile;

    public localLayers: LocalLayer[] = [];
    public padding: number = 8;
    public category: AtlasCategory = AtlasCategory.Terrain;

    public fallbackTextureId!: number;
    terrainParser!: TerrainParser;
    private readonly blockTextures: Registry<BlockTextureDescriptor, any>;
    private readonly seenTileKeys = new Set<string>();

    constructor(
        public zipBuffer: ArrayBuffer,
        public headers: Map<string, ZipFileEntry>,
        public pack: PackBuilder,
        public useMers: boolean = false
    ) {
        this.blockTextures = pack.getRegistry(CORE_REGISTRIES.BLOCK_TEXTURES);
    }

    get colorAtlasBuilder(): AtlasBuilder {
        return this.localLayers[0]?.color;
    }

    get mersAtlasBuilder(): AtlasBuilder | undefined {
        return this.localLayers[0]?.mers;
    }

    private createLocalLayer(padding: number): LocalLayer {
        const [width, height] = Constants.ATLAS_DIMENSIONS;
        const layerBytes = width * height * 4;
        const colorArray = new Uint8Array(layerBytes);
        const colorBuilder = new AtlasBuilder(colorArray, width, height, 16, padding);

        const layer: LocalLayer = {
            color: colorBuilder,
            mers: undefined,
            hasMers: false
        };
        this.localLayers.push(layer);
        return layer;
    }

    get missing() {
        if (this.fallbackTextureId === undefined) {
            const entry = this.terrainParser.getTextureEntry("missing");    
            this.fallbackTextureId = this.addTile(entry as ImageConfig);
        }
        return this.fallbackTextureId;
    }

    searchForTextureSet(path: string) {
        const candidatePaths = [path, `rp/${path}`, `resource_pack/${path}`];
        for (const candidate of candidatePaths) {
            const textureSetJsonFile = this.headers.get(candidate + ".texture_set.json");
            if (textureSetJsonFile) {
                return textureSetJsonFile;
            }
        }
        return undefined;
    }

    searchForTexture(path: string) {
        const candidatePaths = [path, `rp/${path}`, `resource_pack/${path}`];
        for (const candidate of candidatePaths) {
            const texturePngFile = this.headers.get(candidate + ".png");
            if (texturePngFile) {
                return texturePngFile;
            }

            const textureTgaFile = this.headers.get(candidate + ".tga");
            if (textureTgaFile) {
                return textureTgaFile;
            }

            const textureJpgFile = this.headers.get(candidate + ".jpg");
            if (textureJpgFile) {
                return textureJpgFile;
            }
        }

        return undefined;
    }

    extractTextureFile(path: string): TextureSetResult {
        const textureSet = this.searchForTextureSet(path);
        if (textureSet && this.useMers) {
            const textureSetJson = fileToJson(this.zipBuffer, textureSet);
            const { color, metalness_emissive_roughness_subsurface } = textureSetJson["minecraft:texture_set"];

            const colorPath = path.replace(/[^/]+$/, color);
            const mersPath = path.replace(/[^/]+$/, metalness_emissive_roughness_subsurface);
            const colorTexture = this.searchForTexture(colorPath);
            const mersTexture = this.searchForTexture(mersPath);

            if (!colorTexture) {
                throw new Error(`Color texture "${colorPath}" not found in ZIP for set: ${path}`);
            }

            const result: TextureSetResult = {
                colorTexture: extractFromImageFile(this.zipBuffer, colorTexture),
                mersTexture: mersTexture ? extractFromImageFile(this.zipBuffer, mersTexture) : undefined
            };

            return result;
        }

        const texture = this.searchForTexture(path);
        if (texture) {
            return {
                colorTexture: extractFromImageFile(this.zipBuffer, texture),
            } as TextureSetResult;
        }

        throw new Error(`Texture image file "${path}" not found in ZIP`);
    }

    parse() {
        // Extract terrain texture json
        const terrainTextureFile = this.headers.get("rp/textures/terrain_texture.json")
            || this.headers.get("resource_pack/textures/terrain_texture.json")
            || this.headers.get("textures/terrain_texture.json");

        if (!terrainTextureFile) {
            return;
        }

        this.terrainTextureJson = fileToJson(this.zipBuffer, terrainTextureFile);
        this.padding = this.terrainTextureJson.padding ?? 8;
        this.createLocalLayer(this.padding);
        this.terrainParser = new TerrainParser(this.terrainTextureJson);

        // Extract flipbook texture json
        const flipbookTextureFile = this.headers.get("rp/textures/flipbook_textures.json")
            || this.headers.get("resource_pack/textures/flipbook_textures.json")
            || this.headers.get("textures/flipbook_textures.json");

        if (flipbookTextureFile) {
            this.flipbookTextureJson = fileToJson(this.zipBuffer, flipbookTextureFile);

            for (const entry of this.flipbookTextureJson) {
                try {
                    this.addFlipbookEntry(entry);
                } catch (error) {
                    console.error("[Flipbook]", error);
                }
            }
        }

        for (const [atlasTile, entry] of Object.entries(this.terrainTextureJson.texture_data!)) {
            try {
                this.addTerrainEntry(atlasTile, entry);
            } catch (error) {
                console.error("[Terrain]", error);
            }
        }
    }

    public extractAtlasBands(): AtlasWorkerBand[] {
        const bands: AtlasWorkerBand[] = [];
        for (let i = 0; i < this.localLayers.length; i++) {
            const layer = this.localLayers[i];
            const rowCount = layer.color.getUsedSlotRows();
            if (rowCount <= 0) continue;

            bands.push({
                category: this.category,
                localLayerIndex: i,
                rowCount,
                padding: this.padding,
                colorBuffer: layer.color.atlas.buffer as ArrayBuffer,
                mersBuffer: layer.hasMers && layer.mers ? (layer.mers.atlas.buffer as ArrayBuffer) : undefined
            });
        }
        return bands;
    }

    addTerrainEntry(name: string, entry: TextureData1) {
        const isMultiArray = Array.isArray(entry.textures) && entry.textures.length > 1;
        let firstTileKey: string | undefined;
        let firstTileIndex: number | undefined;
        let i = 0;

        for (const texture of this.terrainParser.enties(entry)) {
            const config = texture as ImageConfig;
            const tainted = config.tint_color || config.overlay_color;
            const rawPath = config.path || config.variations?.[0]?.path || "";
            const baseName = rawPath.split("/").pop() || `${name}_${i}`;
            const tileKey = isMultiArray ? baseName : name;

            if (config.variations) {
                const variations = config.variations;
                const variants: Array<{ textureKey: string; weight?: number }> = [];

                for (let v = 0; v < variations.length; v++) {
                    this.terrainParser.incorporateVariation(config, v);
                    this.addTile(config);
                    const texKey = config.textureRegistryName ?? config.path;
                    variants.push({ textureKey: texKey, weight: variations[v].weight });
                }

                const idx = this.pack.addUnlinked(CORE_REGISTRIES.ATLAS_TILES, { key: tileKey, variants } as TileDef);
                this.seenTileKeys.add(tileKey);
                if (firstTileIndex === undefined) {
                    firstTileIndex = idx;
                    firstTileKey = tileKey;
                }
                i++;
                continue;
            }

            i++;
            if (tainted) {
                config.textureRegistryName = `${config.path}__${name}__${i}`;
            }

            this.addTile(config);
            const texKey = config.textureRegistryName ?? config.path;
            const idx = this.pack.addUnlinked(CORE_REGISTRIES.ATLAS_TILES, {
                key: tileKey,
                variants: [{ textureKey: texKey }],
            } as TileDef);
            this.seenTileKeys.add(tileKey);
            if (firstTileIndex === undefined) {
                firstTileIndex = idx;
                firstTileKey = tileKey;
            }
        }

        if (isMultiArray && firstTileKey !== undefined && !this.seenTileKeys.has(name)) {
            this.pack.addUnlinked(CORE_REGISTRIES.ATLAS_TILES, {
                key: name,
                variants: [],
                aliasOf: firstTileKey,
            } as TileDef);
            this.seenTileKeys.add(name);
        }

        return firstTileIndex ?? 0;
    }

    addFlipbookEntry({
        flipbook_texture,
        atlas_tile, frames,
        blend_frames,
        atlas_index,
        atlas_tile_variant,
        ticks_per_frame,
    }: FlipbookTexture
    ) {
        const terrainTextureEntry = this.terrainTextureJson.texture_data![atlas_tile!];

        if (!terrainTextureEntry) {
            console.warn(`Terrain texture entry not found for atlas_tile: ${atlas_tile}`);
            return;
        }

        const textures = this.extractTextureFile(flipbook_texture!);

        // If frames is omitted, generate the natural frame order: [0, 1, 2, ..., N-1]
        let animationFrames = frames;
        const width = textures.colorTexture.width;
        const height = textures.colorTexture.height;

        if (!animationFrames) {
            const frameCount = Math.floor(height / width);
            animationFrames = Array.from({ length: frameCount }, (_, i) => i);
        }

        const config = this.terrainParser.getTextureEntry(atlas_tile!, atlas_index) as ImageConfig;
        if (atlas_tile_variant !== undefined) {
            if (config.variations) {
                config.variations[atlas_tile_variant].path = flipbook_texture!;
            }
        }

        config.textureRegistryName = config.path = flipbook_texture!;
        config.frames = animationFrames;

        const pos = this.addTexture(textures.colorTexture, config, textures.mersTexture);

        const id = this.blockTextures.alloc();
        this.pack.mapKey(CORE_REGISTRIES.BLOCK_TEXTURES, config.textureRegistryName, id);
        const view = this.blockTextures.storage.get(id)!;

        view.atlas_u = pos.x;
        view.atlas_v = pos.y;
        view.atlas_w = pos.localLayerIndex;
        view.texture_v_exponent = view.texture_u_exponent = Math.log2(width);
        view.a_framae_cnt = animationFrames.length;
        view.a_speed = ticks_per_frame ?? 1;
        view.blend_frames = blend_frames ? 1 : 0;
    }

    addTile(config: ImageConfig): number {
        const name = config.textureRegistryName ?? config.path;
        const existingId = this.pack.keyMaps.get(CORE_REGISTRIES.BLOCK_TEXTURES)?.get(name);
        if (existingId !== undefined) {
            return existingId;
        }

        const { colorTexture, mersTexture } = this.extractTextureFile(config.path);
        if (colorTexture.height > colorTexture.width) { 
            console.warn(`Texture ${config.path} has height greater than width. This may cause issues with texture mapping.`);
            return this.missing;
        }

        const pos = this.addTexture(colorTexture, config, mersTexture);

        const width = colorTexture.width;
        const height = config.frames ? colorTexture.width : colorTexture.height;

        const id = this.blockTextures.alloc();
        this.pack.mapKey(CORE_REGISTRIES.BLOCK_TEXTURES, name, id);
        const view = this.blockTextures.storage.get(id)!;
        view.atlas_u = pos.x;
        view.atlas_v = pos.y;
        view.atlas_w = pos.localLayerIndex;
        view.texture_u_exponent = Math.log2(width);
        view.texture_v_exponent = Math.log2(height);

        return id;
    }

    private getNextPosition(neededWidth: number, neededHeight: number): { position: { x: number; y: number }; layerIndex: number } {
        for (let i = 0; i < this.localLayers.length; i++) {
            const layer = this.localLayers[i];
            const pos = layer.color.getNextAvailablePosition(neededWidth, neededHeight);
            if (pos) {
                return { position: pos, layerIndex: i };
            }
        }

        const newLayer = this.createLocalLayer(this.padding);
        const layerIndex = this.localLayers.length - 1;
        const pos = newLayer.color.getNextAvailablePosition(neededWidth, neededHeight);
        if (!pos) {
            throw new Error(`Could not find available position in new atlas layer for image of size ${neededWidth}x${neededHeight}`);
        }
        return { position: pos, layerIndex };
    }

    // Used to attach the texture to the atlas and return the position of the texture in the atlas
    addTexture(
        texture: { width: number, height: number, data: Uint8Array },
        config?: ImageConfig,
        mersTexture?: { width: number, height: number, data: Uint8Array }
    ): { x: number; y: number; localLayerIndex: number } {
        const { width, height, data } = texture;

        if (config?.tint_color) {
            imageWithTint(data, width, height, colorFromHex(config.tint_color));
        } else if (config?.overlay_color) {
            imageWithOverlay(data, width, height, colorFromHex(config.overlay_color as any));
        }

        if (config?.frames) {
            const totalHeight = config.frames.length * (width + this.padding * 2) - this.padding * 2;
            const { position, layerIndex } = this.getNextPosition(width, totalHeight);
            const layer = this.localLayers[layerIndex];

            if (mersTexture && this.useMers) {
                layer.hasMers = true;
                if (!layer.mers) {
                    const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
                    layer.mers = new AtlasBuilder(new Uint8Array(atlasWidth * atlasHeight * 4), atlasWidth, atlasHeight, 16, this.padding);
                }
            }

            const frameSize = width * width * 4; // Assuming RGBA format
            const frameSpan = Math.ceil((width + 2 * this.padding) / layer.color.unitSize);
            let framePosition = { x: position.x, y: position.y };

            for (const frameIndex of config.frames) {
                const frameOffset = frameIndex * frameSize;
                const frameData = new Uint8Array(data.buffer, data.byteOffset + frameOffset, frameSize);
                layer.color.addImage(frameData, width, width, framePosition);

                if (mersTexture && layer.mers) {
                    const mersData = mersTexture.data;
                    const mersFrameData = new Uint8Array(mersData.buffer, mersData.byteOffset + frameOffset, frameSize);
                    layer.mers.addImage(mersFrameData, width, width, framePosition);
                }

                framePosition.y += frameSpan; // Move to the next row for the next frame
            }

            return { x: position.x, y: position.y, localLayerIndex: layerIndex };
        }

        const { position, layerIndex } = this.getNextPosition(width, height);
        const layer = this.localLayers[layerIndex];

        if (mersTexture && this.useMers) {
            layer.hasMers = true;
            if (!layer.mers) {
                const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
                layer.mers = new AtlasBuilder(new Uint8Array(atlasWidth * atlasHeight * 4), atlasWidth, atlasHeight, 16, this.padding);
            }
        }

        layer.color.addImage(data, width, height, position);

        if (mersTexture && layer.mers) {
            layer.mers.addImage(mersTexture.data, width, height, position);
        }

        return { x: position.x, y: position.y, localLayerIndex: layerIndex };
    }
}

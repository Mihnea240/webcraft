import { extractHeaders } from "@engine/utils/decoders";
import { GeometryMapper } from "../parsers/geometryMapper";
import { TextureMapper } from "../parsers/textureMapper";
import {
    BlockTextureRegistry,
    AtlasTileRegistry,
    AtlasRegistry,
    CubeGeometryRegistry,
    BlockModelRegistry
} from "../registry";
import { AtlasDelta, AtlasTileDelta, StandardRegistryDelta } from "../delta";
import { packDeltas } from "./payloadPacker";
import { WorkerEventType, WorkerRequest, WorkerResponse } from "./workerDataProtocol";

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const request = event.data;

    if (request.type === WorkerEventType.PARSE_RESOURCE_PACK) {
        try {
            const registries = {
                blockTextures: new BlockTextureRegistry(),
                atlasTiles: new AtlasTileRegistry(),
                atlasLayers: new AtlasRegistry(),
                cubeGeometries: new CubeGeometryRegistry(),
                blockModels: new BlockModelRegistry()
            };

            // 1. Extract ZIP headers once for all mappers
            const headers = extractHeaders(request.zipBuffer);

            // 2. Run Texture parsing & Atlas building
            const startTime = performance.now();
            const textureMapper = new TextureMapper(
                request.zipBuffer,
                headers,
                registries.blockTextures,
                registries.atlasTiles,
                registries.atlasLayers
            );
            textureMapper.parse();

            // 3. Run Geometry & 3D model parsing
            const geometryMapper = new GeometryMapper(
                request.zipBuffer,
                headers,
                registries.cubeGeometries,
                registries.blockModels
            );
            await geometryMapper.parse();

            const duration = performance.now() - startTime;
            console.log(`[Worker] RP asset parsing took ${duration.toFixed(2)}ms`);

            // 4. Construct dedicated delta proxies referencing the registries and builders
            const deltas = {
                blockTextures: new StandardRegistryDelta("blockTextures", registries.blockTextures),
                atlasTiles: new AtlasTileDelta(registries.atlasTiles),
                atlasLayers: new AtlasDelta(registries.atlasLayers, {
                    color: textureMapper.colorAtlasBuilder,
                    mers: textureMapper.mersAtlasBuilder
                }),
                cubeGeometries: new StandardRegistryDelta("cubeGeometries", registries.cubeGeometries),
                blockModels: new StandardRegistryDelta("blockModels", registries.blockModels)
            };

            const { buffers } = packDeltas(deltas);

            const response: WorkerResponse = {
                type: WorkerEventType.RESOURCE_PACK_PARSED,
                packUrl: request.packUrl,
                deltas,
                buffers
            };

            // Transfer the delta buffers back to the main thread
            self.postMessage(response, { transfer: buffers });
        } catch (error) {
            console.error("Worker resource extraction failed:", error);
            throw error;
        }
    }
};
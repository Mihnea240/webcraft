import { AtlasRegistry } from "@engine/resource_manager/rp_registries";
import { texture, userData, uv, vec2 } from "three/tsl";
import * as ThREE from "three/webgpu";
import { World } from "../world";


export class AtlasViewer {
    layerQuads: ThREE.Mesh[] = [];
    quadMaterial = new ThREE.MeshBasicNodeMaterial({
        color: 0xffffff,
        side: ThREE.DoubleSide,
    });

    addToScene(scene: ThREE.Scene) {
        for (const quad of this.layerQuads) {
            scene.add(quad);
        }
    }

    removeFromScene(scene: ThREE.Scene) {
        for (const quad of this.layerQuads) {
            scene.remove(quad);
        }
    }

    generateQuads(world: World) {
        const atlasRegistry = world.resourcePack.get(AtlasRegistry);
        const terrainTexture = world.resourcePack.gpuResources.terrainTexture;
        const layerCount = atlasRegistry.storage.size;

        this.quadMaterial.colorNode = texture(
            terrainTexture,
            vec2(uv().x, uv().y.oneMinus())
        ).depth(userData("layer", "int"));

        for (let layerIndex = 0; layerIndex < layerCount; layerIndex++) {
            const quadGeometry = new ThREE.PlaneGeometry(10, 10);
            const mesh = new ThREE.Mesh(quadGeometry, this.quadMaterial);
            mesh.position.set(0, 5, -15 - layerIndex * 11);
            mesh.userData.layer = layerIndex;
            this.layerQuads.push(mesh);
        }
    }
}
import { PlayerRegistry } from "@engine/player/playerRegistry";
import { RenderProfiler } from "@engine/render/renderProfiler";
import { GPUResourceManager } from "@engine/render/resources/gpuResourceManager";
import Stats from "three/addons/libs/stats.module.js";
import * as THREE from "three/webgpu";
import { RaycastHit } from "../dda";
import { SelectionMesh } from "./selectionMesh";

export interface SceneOptions {
    showStatistics?: boolean;
    showAxis?: boolean;
    showGrid?: boolean;
    showAtlasSlices?: boolean;

    powerPreference?: GPUPowerPreference;
    
}

export class SceneManager {
    scene: THREE.Scene;
    renderer!: THREE.WebGPURenderer;

    selectionMesh = new SelectionMesh();
    axisHelper = new THREE.AxesHelper(96);
    gridHelper = new THREE.GridHelper(96, 96, 0xff4444, 0x444444);

    public options: SceneOptions = {};
    public readonly profiler = new RenderProfiler();
    private stats?: Stats;
    private atlasPlaneMesh?: THREE.Mesh;

    constructor(options: SceneOptions = {}) {
        this.scene = new THREE.Scene();

        this.selectionMesh.addToScene(this.scene);
        this.scene.add(this.axisHelper);
        this.scene.add(this.gridHelper);

        this.setOptions(options);
    }

    /**
     * Initializes the WebGPURenderer with the target device.
     */
    public async initRenderer(device: GPUDevice) {

        this.renderer = new THREE.WebGPURenderer({
            device,
            antialias: true,
            trackTimestamp: true,
            powerPreference: this.options.powerPreference || "low-power",
        });

        await this.renderer.init();

		this.renderer.shadowMap.enabled = false;


        return this.renderer;
    }

    sizeRenderer(width: number, height: number) {
        this.renderer.setSize(width, height);
    }

    setOptions(options: Partial<SceneOptions>, gpuResources?: GPUResourceManager) {
        Object.assign(this.options, options);

        this.axisHelper.visible = !!this.options.showAxis;
        this.gridHelper.visible = !!this.options.showGrid;

        if (this.options.showStatistics) {
            if (!this.stats && typeof document !== "undefined") {
                this.stats = new Stats();
                this.stats.showPanel(0); // 0: fps, 1: ms, 2: mb
                this.stats.dom.style.position = "absolute";
                this.stats.dom.style.top = "10px";
                this.stats.dom.style.left = "10px";
                this.stats.dom.style.zIndex = "99999";
                document.body.appendChild(this.stats.dom);
            }
            if (this.stats) {
                this.stats.dom.style.display = "block";
            }
        } else if (this.stats) {
            this.stats.dom.style.display = "none";
        }

        if (this.options.showAtlasSlices && gpuResources) {
            // this.showAtlasSlice(gpuResources, 0);
        } else if (this.atlasPlaneMesh) {
            // this.atlasPlaneMesh.visible = false;
        }
    }

    debugVisuals(options?: Partial<SceneOptions>, gpuResources?: GPUResourceManager) {
        if (options) {
            this.setOptions(options, gpuResources);
        }
    }

    showAtlasSlice(gpuResources?: GPUResourceManager, layer: number = 0) {
        if (!gpuResources) return;

        if (!this.atlasPlaneMesh) {
            const planeGeometry = new THREE.PlaneGeometry(10, 10);
            this.atlasPlaneMesh = new THREE.Mesh(
                planeGeometry,
                gpuResources.createAtlasPlaneMaterial(layer)
            );
            this.atlasPlaneMesh.position.set(0, 5, -15);
            this.scene.add(this.atlasPlaneMesh);
        } else {
            this.atlasPlaneMesh.material = gpuResources.createAtlasPlaneMaterial(layer);
        }

        this.atlasPlaneMesh.visible = true;
    }

    beginFrame() {
        this.stats?.begin();
        this.profiler.beginFrame();
    }

    endFrame() {
        this.stats?.end();
    }

    render(playerRegistry: PlayerRegistry, delta: number = 0) {
        this.profiler.beginRender();
        for (const player of playerRegistry.getPlayers()) {
            player.renderWorld(delta);

            if (player.canvasTarget) {
                this.renderer.setCanvasTarget(player.canvasTarget);
                this.renderer.render(this.scene, player.camera);
            }
        }
        this.profiler.endRender(this.renderer);
    }

    showSelectionMesh(hit?: RaycastHit) {
        if (!hit) {
            this.selectionMesh.hide();
            return;
        }

        const block = hit.block;
        const view = block.getBlockView()!;

        const data = view.getSelectionBox();
        this.selectionMesh.setPosition(block.worldX + data[0], block.worldY + data[1], block.worldZ + data[2]);
        this.selectionMesh.setScale(data[3], data[4], data[5]);

        const { x, y, z } = hit.geometryIntersection;
        this.selectionMesh.setIntersectionPoint(x, y, z);

        this.selectionMesh.show();
    }

    dispose() {
        if (this.stats?.dom.parentElement) {
            this.stats.dom.remove();
        }
        this.renderer.dispose();
    }
}

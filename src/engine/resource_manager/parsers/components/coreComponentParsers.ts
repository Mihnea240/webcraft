import { StaticComponentSlot } from "@engine/block/ecs";
import { CORE_REGISTRIES, PackBuilder } from "../../registry";
import { ComponentParserRegistry, componentParserRegistry } from "./componentParserRegistry";

export interface GeometryTemplate {
    readonly identifier: string;
    readonly boneVisibility?: Record<string, boolean | string>;
    readonly uvLock: boolean | string[];
    readonly cullingLayer: string;
    readonly cullingRule?: string;
}

export interface MaterialSlotTemplate {
    readonly slotName: string;
    readonly texture: string;
    readonly ambientOcclusion: number;
    readonly faceDimming: boolean;
    readonly renderMethod: string;
}

export interface MaterialInstancesTemplate {
    readonly slots: MaterialSlotTemplate[];
}

function encodePlacement(rotation?: [number, number, number]): number {
    if (!rotation) return 0;
    const ry = ((Math.round(rotation[1] / 90) % 4) + 4) % 4;
    const rx = ((Math.round(rotation[0] / 90) % 4) + 4) % 4;
    return (rx * 4 + ry) % 24;
}

function bedrockBoxToMinMax(origin: [number, number, number], size: [number, number, number]) {
    const min_x = origin[0] + 8;
    const min_y = origin[1];
    const min_z = origin[2] + 8;
    return {
        min_x,
        min_y,
        min_z,
        max_x: min_x + size[0],
        max_y: min_y + size[1],
        max_z: min_z + size[2],
    };
}

/**
 * Registers the standalone Bedrock JSON parsers for the 6 core static-header components (`perm[0..5]`).
 */
export function registerCoreComponentParsers(
    registry: ComponentParserRegistry = componentParserRegistry
): ComponentParserRegistry {
    // perm[0]: minecraft:geometry -> unlinked entry
    registry.register({
        componentSlotId: StaticComponentSlot.GEOMETRY,
        aliases: ["minecraft:geometry", "geometry"],
        parse(json: any, pack: PackBuilder): number {
            const tpl: GeometryTemplate = typeof json === "string"
                ? { identifier: json, uvLock: false, cullingLayer: "default" }
                : {
                    identifier: json?.identifier ?? "",
                    boneVisibility: json?.bone_visibility,
                    uvLock: json?.uv_lock ?? false,
                    cullingLayer: json?.culling_layer ?? "default",
                    cullingRule: json?.culling,
                };
            return pack.addUnlinked(CORE_REGISTRIES.GEOMETRY_COMPONENT, tpl);
        },
    });

    // perm[1]: minecraft:material_instances -> unlinked entry (resolves string aliases & `#var`)
    registry.register({
        componentSlotId: StaticComponentSlot.MATERIAL_INSTANCES,
        aliases: ["minecraft:material_instances", "material_instances"],
        parse(json: Record<string, any>, pack: PackBuilder): number {
            if (!json || typeof json !== "object") return 0;

            const resolveEntry = (name: string, depth = 0): any => {
                if (depth > 8) return undefined;
                const val = json[name];
                if (typeof val === "string") return resolveEntry(val, depth + 1);
                return val;
            };

            const slots: MaterialSlotTemplate[] = [];
            for (const slotName of Object.keys(json)) {
                const mat = resolveEntry(slotName);
                if (!mat || typeof mat !== "object") continue;

                let tex = typeof mat.texture === "string" ? mat.texture : "";
                if (tex.startsWith("#")) {
                    const ref = resolveEntry(tex.slice(1));
                    if (ref && typeof ref.texture === "string") {
                        tex = ref.texture;
                    }
                }
                tex = tex.replace(/^minecraft:block\/|^block\//, "");

                const ao = typeof mat.ambient_occlusion === "number"
                    ? mat.ambient_occlusion
                    : mat.ambient_occlusion === false
                        ? 0
                        : 1;

                slots.push({
                    slotName,
                    texture: tex,
                    ambientOcclusion: ao,
                    faceDimming: mat.face_dimming !== false,
                    renderMethod: typeof mat.render_method === "string" ? mat.render_method : "opaque",
                });
            }

            return pack.addUnlinked(CORE_REGISTRIES.MATERIAL_INSTANCES_COMPONENT, { slots } as MaterialInstancesTemplate);
        },
    });

    // perm[2]: minecraft:transformation -> 1-byte TypedArrayStorageUnit (deduplicated 0..23; returns 1-based local ID)
    registry.register({
        componentSlotId: StaticComponentSlot.TRANSFORMATION,
        aliases: ["minecraft:transformation", "transformation"],
        parse(json: any, pack: PackBuilder): number {
            if (!json || typeof json !== "object") return 0;
            const placement = encodePlacement(json.rotation);
            if (placement === 0) return 0;
            const key = String(placement);
            const existing = pack.keyMaps.get(CORE_REGISTRIES.TRANSFORMATION_COMPONENT)?.get(key);
            if (existing !== undefined) return existing + 1;
            const id = pack.getRegistry(CORE_REGISTRIES.TRANSFORMATION_COMPONENT).alloc({ placement });
            pack.mapKey(CORE_REGISTRIES.TRANSFORMATION_COMPONENT, key, id);
            return id + 1;
        },
    });

    // perm[3]: minecraft:light_emission + minecraft:light_dampening -> 1-byte LightComponentStruct (deduplicated; returns 1-based local ID)
    registry.register({
        componentSlotId: StaticComponentSlot.LIGHT,
        aliases: [
            "minecraft:light_emission",
            "light_emission",
            "minecraft:light_dampening",
            "light_dampening",
        ],
        parse(_json: any, pack: PackBuilder, allComponents: Record<string, any>): number {
            const rawEmission = allComponents["minecraft:light_emission"] ?? allComponents["light_emission"] ?? 0;
            const rawDampening = allComponents["minecraft:light_dampening"] ?? allComponents["light_dampening"] ?? 15;
            const emission = typeof rawEmission === "number" ? Math.max(0, Math.min(15, rawEmission)) : 0;
            const dampening = typeof rawDampening === "number" ? Math.max(0, Math.min(15, rawDampening)) : 15;
            if (emission === 0 && dampening === 15) return 0;
            const key = `${emission}:${dampening}`;
            const existing = pack.keyMaps.get(CORE_REGISTRIES.LIGHT_COMPONENT)?.get(key);
            if (existing !== undefined) return existing + 1;
            const id = pack.getRegistry(CORE_REGISTRIES.LIGHT_COMPONENT).alloc({ emission, dampening });
            pack.mapKey(CORE_REGISTRIES.LIGHT_COMPONENT, key, id);
            return id + 1;
        },
    });

    // perm[4]: minecraft:collision_box -> VariableBufferStorageUnit (1..N AABBs; returns 1-based local offset)
    registry.register({
        componentSlotId: StaticComponentSlot.COLLISION_BOX,
        aliases: ["minecraft:collision_box", "collision_box"],
        parse(json: any, pack: PackBuilder): number {
            const reg = pack.getRegistry(CORE_REGISTRIES.COLLISION_BOX_COMPONENT);
            if (json === false) {
                return reg.storage.add([] as any) + 1;
            }
            if (json === true || !json || typeof json !== "object") {
                return 0; // implicit default full 16^3 AABB
            }
            const origin: [number, number, number] = Array.isArray(json.origin) ? json.origin : [-8, 0, -8];
            const size: [number, number, number] = Array.isArray(json.size) ? json.size : [16, 16, 16];
            const box = bedrockBoxToMinMax(origin, size);
            const words = [
                Math.round(box.min_x * 16) & 0xFFFF,
                Math.round(box.min_y * 16) & 0xFFFF,
                Math.round(box.min_z * 16) & 0xFFFF,
                Math.round(box.max_x * 16) & 0xFFFF,
                Math.round(box.max_y * 16) & 0xFFFF,
                Math.round(box.max_z * 16) & 0xFFFF,
            ];
            return reg.storage.add(words as any) + 1;
        },
    });

    // perm[5]: minecraft:selection_box -> BufferStorageUnit (12-byte AABBStruct; returns 1-based local ID)
    registry.register({
        componentSlotId: StaticComponentSlot.SELECTION_BOX,
        aliases: ["minecraft:selection_box", "selection_box"],
        parse(json: any, pack: PackBuilder): number {
            const reg = pack.getRegistry(CORE_REGISTRIES.SELECTION_BOX_COMPONENT);
            if (json === false) {
                return reg.alloc({ min_x: 0, min_y: 0, min_z: 0, max_x: 0, max_y: 0, max_z: 0 }) + 1;
            }
            if (json === true || !json || typeof json !== "object") {
                return 0; // implicit default full 16^3 AABB
            }
            const origin: [number, number, number] = Array.isArray(json.origin) ? json.origin : [-8, 0, -8];
            const size: [number, number, number] = Array.isArray(json.size) ? json.size : [16, 16, 16];
            return reg.alloc(bedrockBoxToMinMax(origin, size)) + 1;
        },
    });

    return registry;
}

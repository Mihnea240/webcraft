import { BlockCulling } from "@bedrock-types/rp/block_culling/block_culling";
import { fileToJson, ZipFileEntry } from "@engine/utils/decoders";
import Faces from "@engine/utils/faces";
import { CORE_REGISTRIES, PackBuilder, Registry } from "../registry";
import { CullingRule } from "../rp_registries/cullingRegistry";

export const enum CullingCondition {
    OPAQUE = 0,
    SAME_BLOCK = 1,
    SAME_BLOCK_PERMUTATION = 2,
    SAME_CULLING_LAYER = 3,
}

const cullingConditionStrings = ["default", "same_block", "same_block_permutation", "same_culling_layer"];

function parseCullingCondition(condition: string): CullingCondition {
    const index = cullingConditionStrings.indexOf(condition.toLowerCase());
    return index !== -1 ? (index as CullingCondition) : CullingCondition.OPAQUE;
}

export class CullingMapper {
    private readonly culling: Registry<CullingRule[], string[]>;

    constructor(
        public zipBuffer: ArrayBuffer,
        public headers: Map<string, ZipFileEntry>,
        public pack: PackBuilder
    ) {
        this.culling = pack.getRegistry(CORE_REGISTRIES.CULLING);
    }

    public parse(): void {
        for (const [path, entry] of this.headers.entries()) {
            if (!path.match(/^(?:resource_pack\/block_culling|rp\/block_culling|block_culling)\/.*\.json$/)) {
                continue;
            }
            const ruleDefinition = fileToJson(this.zipBuffer, entry) as BlockCulling;
            this.parseRule(ruleDefinition);
        }
    }

    public parseRule(ruleDefinition: BlockCulling): void {
        const ruleBody = ruleDefinition["minecraft:block_culling_rules"];
        const name = ruleBody?.description?.identifier;
        if (!ruleBody || !name) return;

        const rules: CullingRule[] = [];
        const boneNames: string[] = [];

        for (const rule of ruleBody.rules ?? []) {
            const ruleCondition: CullingRule = {
                cullingCondition: parseCullingCondition(rule.condition || "default"),
                direction: Faces.fromString(rule.direction || "up"),
                cullAgainstFullAndOpaque: rule.cull_against_full_and_opaque ?? true,
                boneId: 0,
                cubeRelativeId: rule.geometry_part?.cube ?? -1,
                face: rule.geometry_part?.face ? Faces.fromString(rule.geometry_part.face) : -1,
            };

            boneNames.push(rule.geometry_part?.bone ?? "");
            rules.push(ruleCondition);
        }

        const id = this.culling.alloc(rules, boneNames);
        this.pack.mapKey(CORE_REGISTRIES.CULLING, name, id);
    }
}

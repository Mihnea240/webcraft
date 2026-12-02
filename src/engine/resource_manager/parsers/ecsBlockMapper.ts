import { BlockBehavior, BlockDefinitions } from "@bedrock-types/bp/blocks/blocks";
import { BinaryBlockPermutation, buildComponentMaskLayout, ComponentMaskLayout } from "@engine/block/ecs";
import { fileToJson, ZipFileEntry } from "@engine/utils/decoders";
import { CORE_REGISTRIES, PackBuilder, RegistryCatalog, registryCatalog, RegistryDelta, RegistryName } from "../registry";
import {
    ComponentParserRegistry,
    componentParserRegistry,
    registerCoreComponentParsers,
} from "./components";

export interface ParsedPermutationRule {
    readonly condition: string;
    readonly overrides: Array<{ readonly componentSlotId: number; readonly entryId: number }>;
}

export interface ParsedBlockTypeDef {
    readonly identifier: string;
    readonly states: Record<string, unknown>;
    readonly maskLayout: ComponentMaskLayout;
    readonly basePermutation: BinaryBlockPermutation;
    readonly permutationRules: ParsedPermutationRule[];
}

export interface BlockParseResult {
    readonly deltas: RegistryDelta[];
    readonly unlinked: Map<RegistryName, unknown[]>;
}

/**
 * Isolated binary ECS block parser: writes into a `PackBuilder` (`registries` + `unlinked`)
 * and emits 0-based `RegistryDelta[]` ready for `AssetContext.applyDeltas()`.
 */
export class EcsBlockMapper {
    public readonly pack: PackBuilder;
    private readonly parsers: ComponentParserRegistry;

    constructor(
        packOrCatalog: PackBuilder | RegistryCatalog = registryCatalog,
        parsers: ComponentParserRegistry = registerCoreComponentParsers(componentParserRegistry)
    ) {
        this.pack = packOrCatalog instanceof PackBuilder ? packOrCatalog : new PackBuilder(packOrCatalog);
        this.parsers = parsers;
    }

    public parseFromZip(zipBuffer: ArrayBuffer, headers: Map<string, ZipFileEntry>): BlockParseResult {
        for (const [path, entry] of headers.entries()) {
            if (!path.match(/^(?:behavior_pack|bp|blocks)\/.*\.json$/)) continue;
            const json = fileToJson(zipBuffer, entry) as BlockDefinitions | BlockBehavior;
            this.parseBlockJson(json);
        }
        return this.finish();
    }

    public parseBlockJson(blockJson: BlockDefinitions | BlockBehavior): ParsedBlockTypeDef | undefined {
        const blockDef: BlockDefinitions = (blockJson as any)["minecraft:block"] ?? blockJson;
        if (!blockDef?.description?.identifier) return undefined;

        const identifier = blockDef.description.identifier;
        const states = (blockDef.description.states ?? {}) as Record<string, unknown>;
        const baseComponentsJson = (blockDef.components ?? {}) as Record<string, any>;
        const rawPerms = blockDef.permutations ?? [];

        // 1. Collect all component slot IDs present across base + permutations for mask layout
        const allSlotIds = new Set<number>();
        for (const name of Object.keys(baseComponentsJson)) {
            const p = this.parsers.get(name);
            if (p) allSlotIds.add(p.componentSlotId);
        }
        for (const perm of rawPerms) {
            const comps = (perm.components ?? {}) as Record<string, any>;
            for (const name of Object.keys(comps)) {
                const p = this.parsers.get(name);
                if (p) allSlotIds.add(p.componentSlotId);
            }
        }
        const maskLayout = buildComponentMaskLayout(allSlotIds);

        // 2. Parse base components into BinaryBlockPermutation
        const basePermutation = new BinaryBlockPermutation(maskLayout.totalSlots);
        for (const { componentSlotId, entryId } of this.parseComponentBag(baseComponentsJson)) {
            basePermutation.setComponentId(maskLayout, componentSlotId, entryId);
        }

        // 3. Parse permutation overrides
        const permutationRules: ParsedPermutationRule[] = [];
        for (const perm of rawPerms) {
            const overrides = this.parseComponentBag((perm.components ?? {}) as Record<string, any>);
            permutationRules.push({
                condition: String(perm.condition ?? ""),
                overrides,
            });
        }

        const def: ParsedBlockTypeDef = {
            identifier,
            states,
            maskLayout,
            basePermutation,
            permutationRules,
        };

        const id = this.pack.getRegistry(CORE_REGISTRIES.BLOCK_TYPES).alloc(def);
        this.pack.mapKey(CORE_REGISTRIES.BLOCK_TYPES, identifier, id);
        return def;
    }

    private parseComponentBag(componentsJson: Record<string, any>): Array<{ componentSlotId: number; entryId: number }> {
        const seenSlots = new Set<number>();
        const results: Array<{ componentSlotId: number; entryId: number }> = [];

        for (const [jsonName, value] of Object.entries(componentsJson)) {
            const parser = this.parsers.get(jsonName);
            if (!parser || seenSlots.has(parser.componentSlotId)) continue;
            seenSlots.add(parser.componentSlotId);

            const entryId = parser.parse(value, this.pack, componentsJson);
            results.push({ componentSlotId: parser.componentSlotId, entryId });
        }

        return results;
    }

    public finish(): BlockParseResult {
        return {
            deltas: this.pack.extractDeltas(),
            unlinked: this.pack.unlinked,
        };
    }
}

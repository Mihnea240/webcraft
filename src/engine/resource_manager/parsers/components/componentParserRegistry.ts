import { PackBuilder } from "../../registry";

export interface ComponentParser {
    readonly componentSlotId: number;
    readonly aliases: readonly string[];
    parse(json: any, pack: PackBuilder, allComponentsJson: Record<string, any>): number;
}

/**
 * Maps Bedrock JSON component names (e.g. `"minecraft:light_emission"`) to standalone
 * parser implementations — completely decoupled from `RegistryDescriptor`.
 */
export class ComponentParserRegistry {
    private readonly parsersByName = new Map<string, ComponentParser>();

    public register(parser: ComponentParser): void {
        for (const alias of parser.aliases) {
            this.parsersByName.set(alias, parser);
        }
    }

    public get(jsonName: string): ComponentParser | undefined {
        return this.parsersByName.get(jsonName);
    }

    public has(jsonName: string): boolean {
        return this.parsersByName.has(jsonName);
    }
}

export const componentParserRegistry = new ComponentParserRegistry();

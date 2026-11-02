declare module 'web-components' {
    export function compose(tagName: string): ClassDecorator;
    export function shadowRoot(options?: ShadowRootInit): any;
    export function shadowStyle(options?: any): any;
    export function reflect(attributeName?: string, options?: any): any;
    export function query(selector: string): any;
    export function event(eventName: string, options?: any): any;
    export function watcher(attributeName: string, options?: { after?: boolean }): any;
}


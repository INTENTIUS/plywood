export interface Manifest {
  path: string;
  json: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
}
export declare const OWN_MANIFESTS: string[];
export declare const PEER_MANIFESTS: string[];
export declare const PEER_MAIN: string;
export declare function chantPins(manifests: Manifest[]): Map<string, Map<string, string[]>>;
export declare function comparePins(own: Manifest[], peer: Manifest[]): { shared: string[]; problems: string[] };
export declare function main(argv: string[], io?: { root?: string; out?: (line: string) => void; err?: (line: string) => void }): Promise<number>;

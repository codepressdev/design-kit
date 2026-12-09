export declare const BUNDLED_MODULES: string[];
export declare const BUNDLED_PACKAGES: string[];
export type CompileResult =
  | { ok: true; code: string; imports: string[]; unsupported: string[] }
  | {
      ok: false;
      error: { message: string; line: number | null; column: number | null };
    };
export declare function compileArtifact(
  source: string,
  options?: { typescript?: boolean },
): CompileResult;
export declare function evaluateArtifact(
  code: string,
  modules: Record<string, unknown>,
): Record<string, unknown>;
export declare const ARTIFACT_PARAMS: string[];
export declare function runArtifact(
  run: (require: unknown, module: unknown, exports: unknown) => void,
  modules: Record<string, unknown>,
): Record<string, unknown>;
export declare function pickComponent(
  exports: Record<string, unknown> | null | undefined,
): unknown;
export declare function asModule(namespace: object): Record<string, unknown>;

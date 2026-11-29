/** Types for the generated Emscripten glue (vendor/piper-phonemize.js). */
export interface PiperPhonemizeModule {
  callMain(args: string[]): number;
}

export interface PiperPhonemizeOptions {
  print(line: string): void;
  printErr(line: string): void;
  wasmBinary: ArrayBuffer;
  /** espeak-ng-data, handed over instead of fetched. */
  getPreloadedPackage(name: string, size: number): ArrayBuffer;
  locateFile?(path: string): string;
}

declare const createPiperPhonemize: (options: PiperPhonemizeOptions) => Promise<PiperPhonemizeModule>;
export default createPiperPhonemize;

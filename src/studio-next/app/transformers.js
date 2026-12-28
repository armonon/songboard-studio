// What the lyric worker gets for '@huggingface/transformers' in the studio build. By default the
// library fetches its ONNX runtime from a public CDN, which the studio's content security policy
// and cross-origin isolation refuse. Here it uses the copy built into this origin instead. The
// relative paths are to the library's own nested runtime, a different version from the one Split uses.
import { env } from '@huggingface/transformers';
import wasm from '../../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjs from '../../../node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';

env.backends.onnx.wasm.wasmPaths = { wasm, mjs };
// The library's cache would import the runtime from a blob: URL, which the policy refuses.
env.useWasmCache = false;

export * from '@huggingface/transformers';

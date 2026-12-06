import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { transform } from "esbuild";

const require = createRequire(import.meta.url);
const cascade = join(dirname(require.resolve("replicad-opencascadejs/package.json")), "src");
const output = resolve(import.meta.dirname, "../../../../artifacts/gridfinity-replicad");
const runtime = join(output, "runtime");
const wasm = join(cascade, "replicad_single.wasm");
const translated = join(output, "opencascade-0.23.0-binaryen-132-dataview.mjs");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const original = await readFile(join(cascade, "replicad_single.js"), "utf8");
assert.equal(sha256(original), "0fefcfb51bb8aefbff826f5d25cd06781117197eef1e60700cf71ff4b754e90a");
assert.equal(sha256(await readFile(wasm)), "2e07c45b83267b38d3102ec411fad11e7ce2ed71854084e461c5ab5fee94aaff");

await mkdir(runtime, { recursive: true });
let kernel = await readFile(translated, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return "";
});
if (!kernel) {
  const binaryen = join(dirname(require.resolve("binaryen")), "bin");
  const wat = join(output, "opencascade.wat");
  const adjusted = join(output, "opencascade-f64-alignment.wasm");
  function run(tool, args) {
    const child = spawnSync(process.execPath, [join(binaryen, tool), ...args], {
      encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error((child.stderr || `${tool} failed`).slice(0, 2000));
  }
  // Wasm alignment hints do not change the byte address of a memory operation.
  // Use little-endian DataView imports for f64 accesses. wasm2js's typed-array
  // indexing otherwise loses low address bits that the CAD kernel needs.
  run("wasm-dis", [wasm, "-o", wat]);
  const instructions = await readFile(wat, "utf8");
  assert(instructions.startsWith("(module\n") && !/^\s*\(start /m.test(instructions),
    "The translated kernel must expose its memory before constructors run");
  const imports = [
    ' (import "a" "cspLoadF64" (func $cspLoadF64 (param i32 i32) (result f64)))',
    ' (import "a" "cspStoreF64" (func $cspStoreF64 (param i32 i32 f64)))',
  ];
  const rewritten = instructions.replace(
    /^([ \t]*)\(f64\.(load|store)(?: offset=(\d+))?(?: align=\d+)?(?=\s|\))/gm,
    (_, indent, operation, offset = "0") => {
      const callee = operation === "load" ? "$cspLoadF64" : "$cspStoreF64";
      return `${indent}(call ${callee}\n${indent} (i32.const ${offset})`;
    },
  );
  await writeFile(wat, "(module\n" + imports.join("\n") + "\n" + rewritten.slice("(module\n".length));
  run("wasm-as", [wat, "-o", adjusted]);
  run("wasm2js", [adjusted, "--emscripten", "-O1", "-o", translated + ".tmp"]);
  await rename(translated + ".tmp", translated);
  kernel = await readFile(translated, "utf8");
}
assert(kernel.startsWith("function instantiate(info) {"), "Unexpected Binaryen output");

function replaceSection(source, start, end, replacement) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, `Missing loader section: ${start}`);
  return source.slice(0, first) + replacement + source.slice(last);
}

// Keep the generated Embind wrappers and imports. Replace only the runtime
// name factory and the native Wasm startup with ordinary JavaScript.
let glue = replaceSection(original, "function createNamedFunction(", "function extendError(", `
function createNamedFunction(name, body) {
  const wrapper = function (...args) { return body.apply(this, args); };
  return Object.defineProperty(wrapper, "name", { value: makeLegalFunctionName(name), configurable: true });
}
`);
glue = replaceSection(glue, "function craftInvokerFunction(", "function heap32VectorToArray(", `
function craftInvokerFunction(name, types, classType, invoke, target) {
  if (types.length < 2) throwBindingError("An invoker requires return and receiver types");
  const isMethod = types[1] !== null && classType !== null;
  const parameterTypes = types.slice(isMethod ? 1 : 2);
  const needsDestructors = parameterTypes.some((type) => type.destructorFunction === undefined);
  const returnType = types[0];
  return createNamedFunction(name, function (...args) {
    if (args.length !== types.length - 2) {
      throwBindingError("function " + name + " called with " + args.length + " arguments, expected " + (types.length - 2));
    }
    const destructors = needsDestructors ? [] : null;
    const values = isMethod ? [this, ...args] : args;
    const wired = parameterTypes.map((type, index) => type.toWireType(destructors, values[index]));
    const result = invoke(target, ...wired);
    if (destructors) runDestructors(destructors);
    else parameterTypes.forEach((type, index) => type.destructorFunction?.(wired[index]));
    if (returnType.name !== "void") return returnType.fromWireType(result);
  });
}
`);
glue = replaceSection(glue, "function __emval_get_method_caller(", "function __emval_get_property(", `
function __emval_get_method_caller(count, pointer) {
  const [returnType, ...types] = emval_lookupTypes(count, pointer);
  const signature = returnType.name + "_$" + types.map((type) => type.name).join("_") + "$";
  const registered = emval_registeredMethods[signature];
  if (registered !== undefined) return registered;
  const caller = (handle, name, destructors, args) => {
    let offset = args;
    const values = types.map((type) => {
      const value = type.readValueFromPointer(offset);
      offset += type.argPackAdvance;
      return value;
    });
    const result = handle[name](...values);
    types.forEach((type, index) => type.deleteObject?.(values[index]));
    if (!returnType.isVoid) return returnType.toWireType(destructors, result);
  };
  const id = emval_addMethodCaller(caller);
  emval_registeredMethods[signature] = id;
  return id;
}
`);
glue = replaceSection(glue, "function emval_get_global(", "function __emval_get_global(", `
function emval_get_global() { return globalThis; }
`);
glue = replaceSection(glue, "function createWasm(){", "var tempDouble;", `
function createWasm() {
  let view;
  const memoryView = () => {
    const buffer = wasmMemory.buffer;
    if (view?.buffer !== buffer) view = new DataView(buffer);
    return view;
  };
  const exports = instantiate({ a: {
    ...asmLibraryArg,
    cspLoadF64: (offset, address) => memoryView().getFloat64((address >>> 0) + (offset >>> 0), true),
    cspStoreF64: (offset, address, value) => memoryView().setFloat64((address >>> 0) + (offset >>> 0), value, true),
  } });
  Module["asm"] = exports;
  wasmMemory = exports.oa;
  updateGlobalBufferAndViews(wasmMemory.buffer);
  wasmTable = exports.va;
  addOnInit(exports.pa);
  return exports;
}
`);
glue = glue
  .replace('if(typeof WebAssembly!="object"){abort("no native wasm support detected")}', "")
  .replace("new WebAssembly.RuntimeError(what)", "new Error(what)");
assert(!/\bFunction\s*\(|\bnew_\(Function,|\beval\(|\bWebAssembly\./.test(glue),
  "Dynamic code remains in the generated loader");

const target = join(runtime, "opencascade-csp.mjs");
const { code } = await transform(kernel + "\n" + glue, { minify: true, format: "esm", sourcefile: "opencascade-csp.mjs" });
await writeFile(target + ".tmp", "// Generated from replicad-opencascadejs 0.23.0 by build-csp-loader.mjs.\n" + code);
await rename(target + ".tmp", target);

import { expect, test } from "bun:test";
import { tempDir } from "harness";
import { join } from "node:path";

import { binaryExpectations } from "../../scripts/build/binary-expectations.ts";
import { resolveConfig, type Config, type PartialConfig, type Toolchain } from "../../scripts/build/config.ts";
import { computeFlags, extraLinkArgs } from "../../scripts/build/flags.ts";

// An embedder links its own static archives into the executable and reaches
// them with dlopen(process.execPath): --link-inputs, --link-flags-file,
// --exports-file, --keep-unwind and --remap-paths.

function mockToolchain(): Toolchain {
  return {
    cc: "/fake/llvm/bin/clang",
    cxx: "/fake/llvm/bin/clang++",
    hostCc: undefined,
    hostCxx: undefined,
    clangVersion: "23.1.1",
    clangResourceDir: "/fake/llvm/lib/clang/23",
    ar: "/fake/llvm/bin/llvm-ar",
    ld: "/fake/llvm/bin/ld.lld",
    ld64Lld: "/fake/llvm/bin/ld64.lld",
    rustLlvmVersion: "23.1.1",
    rustSysroot: undefined,
    rustHostTriple: undefined,
    strip: "/fake/bin/strip",
    llvmStrip: "/fake/llvm/bin/llvm-strip",
    nm: "/fake/llvm/bin/llvm-nm",
    readobj: "/fake/llvm/bin/llvm-readobj",
    objdump: "/fake/llvm/bin/llvm-objdump",
    cxxfilt: "/fake/llvm/bin/llvm-cxxfilt",
    dsymutil: "/fake/llvm/bin/dsymutil",
    bun: "/fake/bin/bun",
    jsRuntime: "/fake/bin/bun",
    esbuild: "/fake/bin/esbuild",
    ccache: undefined,
    cmake: "/fake/bin/cmake",
    cargo: undefined,
    cargoHome: undefined,
    rustupHome: undefined,
    msvcLinker: undefined,
    rc: undefined,
    nasm: undefined,
  };
}

function config(partial: PartialConfig, buildDir: string): Config {
  return resolveConfig(
    {
      os: "darwin",
      arch: "aarch64",
      buildType: "Release",
      webkit: "local",
      buildDir,
      ...partial,
    },
    mockToolchain(),
  );
}

test("--remap-paths maps the build directory too, and is off for a local build by default", () => {
  using dir = tempDir("build-embedder-link", {});
  const on = computeFlags(config({ remapPaths: true }, String(dir))).cflags;
  expect(on).toContain(`-ffile-prefix-map=${String(dir)}=build`);
  expect(on.some(flag => flag.startsWith("-ffile-prefix-map="))).toBe(true);
  const off = computeFlags(config({}, String(dir))).cflags;
  expect(off.some(flag => flag.startsWith("-ffile-prefix-map="))).toBe(false);
});

test("--keep-unwind keeps compact unwind and the unwind sections", () => {
  using dir = tempDir("build-embedder-link", {});
  const kept = computeFlags(config({ keepUnwind: true }, String(dir)));
  expect(kept.ldflags).not.toContain("-Wl,-no_compact_unwind");
  expect(kept.stripflags.join(" ")).not.toContain("__unwind_info");
  const dropped = computeFlags(config({}, String(dir)));
  expect(dropped.ldflags).toContain("-Wl,-no_compact_unwind");
  expect(dropped.stripflags.join(" ")).toContain("__unwind_info");
});

test("the embedder's exports are exported, rooted and expected", () => {
  using dir = tempDir("build-embedder-link", { "exports.txt": "# entry points\n_embed_open\n\n_embed_draw\n" });
  const exportsFile = join(String(dir), "exports.txt");
  const cfg = config({ exportsFile, linkInputs: join(String(dir), "libembed.a") }, String(dir));
  const { ldflags } = computeFlags(cfg);
  expect(ldflags).toContain(`-Wl,-exported_symbols_list,${exportsFile}`);
  expect(ldflags).toContain("-Wl,-u,_embed_open");
  expect(ldflags).toContain("-Wl,-u,_embed_draw");
  expect(extraLinkArgs(cfg)).toEqual([join(String(dir), "libembed.a")]);
  const expectations = binaryExpectations(cfg);
  expect(expectations.exports.exact).toEqual(expect.arrayContaining(["_embed_open", "_embed_draw"]));
  expect(expectations.neededLibs.allowed).toEqual(expect.arrayContaining(["/usr/lib/*", "/System/Library/Frameworks/*"]));
});

test("linked archives that throw keep their throw path, and bring their own initializers", () => {
  using dir = tempDir("build-embedder-link", {});
  const embedder = binaryExpectations(config({ linkInputs: "libembed.a", keepUnwind: true }, String(dir)));
  expect(embedder.forbiddenImports).not.toContain("__cxa_throw");
  expect(embedder.staticInitializers).toBeUndefined();
  const plain = binaryExpectations(config({}, String(dir)));
  expect(plain.forbiddenImports).toContain("__cxa_throw");
  expect(plain.staticInitializers).toBeDefined();
});

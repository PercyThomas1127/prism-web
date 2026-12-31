#!/usr/bin/env python3
"""Makes leaningtech's OpenAL Soft build (libopenal.so) runnable by CheerpJ.

CheerpJ's native-code JIT stops on WebAssembly instructions it does not
implement ("WasmJIT: Opcode 7a" is i64.ctz), which OpenAL Soft hits as soon as
it allocates a source or buffer. This replaces every such instruction with a
call to a helper from openal-helpers.wat that computes exactly the same result
with instructions CheerpJ does run. Nothing else in the module changes: the
code is decoded and copied byte for byte, the helpers are appended after all
existing functions, and their types after all existing types. Every function
also gets explicit zeroing of its locals at entry (see zero_locals).

It also adds the wrappers from openal-loopback.wat, which send the game's
audio to a loopback device that the page plays through Web Audio (this build
has no playback backend). --no-loopback leaves them out.

Usage: patch-openal.py <in libopenal.so> <out libopenal.so> [--no-loopback]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wasmpatch import enc_uleb, functions, instructions, memarg_fields, sections, uleb  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))

# CheerpJ 5.1's native JIT dispatches on the opcode byte; these are the
# opcodes OpenAL Soft uses that the dispatch table sends to the
# "WasmJIT: Opcode %x" error (its JIT) or "Wasm: Unimplemented" (its interpreter). (0xfc 8/9, memory.init and data.drop, also go
# there, but every CheerpJ library has thousands of them and they work: CheerpJ
# handles data initialisation outside the JIT. They are left alone.)
PLAIN = {
    0x7A: "i64_ctz",
    0x79: "i64_clz",
    0x82: "i64_rem_u",
    0x81: "i64_rem_s",
    0x98: "f32_copysign",
    0xA6: "f64_copysign",
    0x90: "f32_nearest",
    0x9E: "f64_nearest",
    0xB5: "f32_convert_i64_u",
    # f32.abs and f64.abs pass the JIT's opcode check, but its block compiler
    # emits a trap for them (first hit in the mixer's gain ramp).
    0x8B: "f32_abs",
    0x99: "f64_abs",
}
# Atomic instructions: (prefix, subop, align, offset) -> helper. CheerpJ's
# interpreter and scanner reject i32.atomic.rmw8.xchg_u (0xfe 0x43).
MEM = {
    (0xFE, 0x43, 0, 0): "xchg8_0",
    (0xFE, 0x43, 0, 20): "xchg8_20",
}
TARGET_OPS = set(PLAIN) | {(p, s) for p, s, _, _ in MEM}


def vec(items):
    return enc_uleb(len(items)) + b"".join(items)


def section(sid, payload):
    return bytes([sid]) + enc_uleb(len(payload)) + payload


def read_vec_raw(b, a, z, item_end):
    """Splits a vector section payload into raw item byte strings."""
    n, i = uleb(b, a)
    items = []
    for _ in range(n):
        j = item_end(b, i)
        items.append(b[i:j])
        i = j
    assert i == z
    return items


def functype_end(b, i):
    assert b[i] == 0x60, "only plain function types are supported"
    i += 1
    for _ in range(2):  # params, results
        n, i = uleb(b, i)
        i += n
    return i


def export_end(b, i):
    ln, i = uleb(b, i)
    return uleb(b, i + ln + 1)[1]


def uleb_end(b, i):
    return uleb(b, i)[1]


def global_end(b, i):
    i += 2  # valtype, mutability
    for s, op, n in instructions(b, i, len(b)):
        if op == 0x0B:
            return n
    raise ValueError("unterminated global initialiser")


def imports(b, a, z):
    """Returns (function imports as [(module, name)], number of global imports)."""
    n, i = uleb(b, a)
    funcs, nglob = [], 0
    for _ in range(n):
        names = []
        for _ in range(2):  # module, name
            ln, i = uleb(b, i)
            names.append(b[i:i + ln].decode())
            i += ln
        kind = b[i]
        i += 1
        if kind == 0x00:
            funcs.append(tuple(names))
            _, i = uleb(b, i)
        elif kind == 0x01:  # table: reftype + limits
            i += 1
            flags, i = uleb(b, i)
            _, i = uleb(b, i)
            if flags & 1:
                _, i = uleb(b, i)
        elif kind == 0x02:  # memory: limits
            flags, i = uleb(b, i)
            _, i = uleb(b, i)
            if flags & 1:
                _, i = uleb(b, i)
        elif kind == 0x03:  # global: valtype + mut
            nglob += 1
            i += 2
        else:
            raise ValueError(f"unknown import kind {kind}")
    assert i == z
    return funcs, nglob


def exports(b, a, z):
    n, i = uleb(b, a)
    out = {}
    for _ in range(n):
        ln, i = uleb(b, i)
        name = b[i:i + ln].decode()
        i += ln
        kind = b[i]
        idx, i = uleb(b, i + 1)
        if kind == 0:
            out[name] = idx
    return out


def rewrite_code(b, cs, be, replace):
    """Copies the instructions of one body, applying replace(start, op, next) ->
    bytes | None."""
    out = bytearray()
    for s, op, n in instructions(b, cs, be):
        r = replace(s, op, n)
        out += b[s:n] if r is None else r
    return bytes(out)


ZERO = {0x7F: b"\x41\x00", 0x7E: b"\x42\x00", 0x7D: b"\x43" + bytes(4), 0x7C: b"\x44" + bytes(8)}


def zero_locals(b, bs, n_params):
    """Code that sets every declared local to zero. The WebAssembly spec
    zero-initialises locals and compilers rely on it (OpenAL Soft reads at
    least one loop variable before its first write), but CheerpJ leaves them
    holding stale values, so this makes the guarantee explicit."""
    out = bytearray()
    nloc, i = uleb(b, bs)
    idx = n_params
    for _ in range(nloc):
        cnt, i = uleb(b, i)
        t = b[i]
        i += 1
        if t not in ZERO:
            raise ValueError(f"local of type {t:#x} not supported")
        for _ in range(cnt):
            out += ZERO[t] + b"\x21" + enc_uleb(idx)
            idx += 1
    return bytes(out)


def body_bytes(b, bs, cs, code, n_params):
    code = zero_locals(b, bs, n_params) + code
    return enc_uleb(len(b[bs:cs]) + len(code)) + b[bs:cs] + code


def param_counts(types):
    return [uleb(t, 1)[0] for t in types]


class Module:
    """The library being patched: its sections split into editable lists."""

    def __init__(self, src):
        self.src = src
        self.secs = {sid: (a, z) for sid, a, z in sections(src)}
        for need in (1, 3, 6, 7, 10):
            assert need in self.secs, f"section {need} missing"
        self.types = read_vec_raw(src, *self.secs[1], functype_end)
        self.funcs = read_vec_raw(src, *self.secs[3], uleb_end)
        self.globals = read_vec_raw(src, *self.secs[6], global_end)
        self.export_items = read_vec_raw(src, *self.secs[7], export_end)
        self.exports = exports(src, *self.secs[7])
        fimp, self.n_imp_globals = imports(src, *self.secs[2]) if 2 in self.secs else ([], 0)
        self.n_imp = len(fimp)
        self.bodies = []
        self.redirect = {}  # export name -> new function index

    def append(self, mod):
        """Appends every function, type and global of mod. Its imports must be
        ("lib", <export name of this library>); calls to them go to that export
        as it was before any redirection. Returns {export name: new index}."""
        ms = {sid: (a, z) for sid, a, z in sections(mod)}
        mtypes = read_vec_raw(mod, *ms[1], functype_end)
        mfuncs = [uleb(f, 0)[0] for f in read_vec_raw(mod, *ms[3], uleb_end)]
        mimp, mglob_imp = imports(mod, *ms[2]) if 2 in ms else ([], 0)
        assert mglob_imp == 0, "appended modules must not import globals"
        # CheerpJ does not keep writes to a library's globals (a value set by
        # one call was not seen by the next), so appended code must not have any.
        assert 6 not in ms, "appended modules must not define globals (CheerpJ does not keep writes to them)"
        mglobals = []
        tbase = len(self.types)
        fbase = self.n_imp + len(self.funcs)
        gbase = self.n_imp_globals + len(self.globals)
        fmap = {}
        for k, (module, name) in enumerate(mimp):
            assert module == "lib" and name in self.exports, f"cannot resolve import {module}.{name}"
            fmap[k] = self.exports[name]
        for k in range(len(mfuncs)):
            fmap[len(mimp) + k] = fbase + k

        def remap(s, op, n):
            if op == 0x10:
                k, _ = uleb(mod, s + 1)
                return b"\x10" + enc_uleb(fmap[k])
            if op in (0x23, 0x24):
                k, _ = uleb(mod, s + 1)
                return bytes([op]) + enc_uleb(gbase + k)
            assert op not in (0x11, 0xD2), "appended modules must not use call_indirect or ref.func"
            return None

        for g in mglobals:  # initialisers are constants (no global.get)
            assert all(op != 0x23 for _, op, _ in instructions(g, 2, len(g))), "global initialiser uses global.get"
        mparams = param_counts(mtypes)
        for k, (bs, be, cs) in enumerate(functions(mod)):
            self.bodies.append(body_bytes(mod, bs, cs, rewrite_code(mod, cs, be, remap), mparams[mfuncs[k]]))
        self.types += mtypes
        self.funcs += [enc_uleb(tbase + t) for t in mfuncs]
        self.globals += mglobals
        return {name: fmap[idx] for name, idx in exports(mod, *ms[7]).items()}

    def build(self, extra_exports=()):
        items = []
        for it in self.export_items:
            ln, i = uleb(it, 0)
            name = it[i:i + ln].decode()
            if name in self.redirect:
                assert it[i + ln] == 0, f"{name} is not a function export"
                it = it[:i + ln + 1] + enc_uleb(self.redirect[name])
            items.append(it)
        items += [enc_uleb(len(n)) + n.encode() + b"\x00" + enc_uleb(i) for n, i in extra_exports]
        out = bytearray(self.src[:8])
        for sid, a, z in sections(self.src):
            if sid == 1:
                out += section(1, vec(self.types))
            elif sid == 3:
                out += section(3, vec(self.funcs))
            elif sid == 6:
                out += section(6, vec(self.globals))
            elif sid == 7:
                out += section(7, vec(items))
            elif sid == 10:
                out += section(10, vec(self.bodies))
            else:
                out += self.src[a - 1 - len(enc_uleb(z - a)):z]  # copy the section verbatim
        return bytes(out)


def patch(src, helpers, wrappers=None, export_helpers=False):
    m = Module(src)
    # Helper indices are needed while rewriting the library's own bodies, and
    # the helpers come after them, so compute where they will land first.
    hbase = m.n_imp + len(m.funcs)
    hs = {sid: (a, z) for sid, a, z in sections(helpers)}
    assert 2 not in hs, "helpers must not import anything"
    hexp = exports(helpers, *hs[7])
    new_idx = {name: hbase + k for name, k in hexp.items()}
    for name in list(PLAIN.values()) + list(MEM.values()):
        assert name in new_idx, f"helper {name} missing"

    counts = {}

    def replace(s, op, n):
        if op not in TARGET_OPS:
            return None
        if isinstance(op, tuple):
            align, off = memarg_fields(src, s + 2)
            key = op + (align, off)
            if key not in MEM:
                raise ValueError(f"no helper for {op} align={align} offset={off} at {s:#x}")
            name = MEM[key]
        else:
            name = PLAIN[op]
        counts[name] = counts.get(name, 0) + 1
        return b"\x10" + enc_uleb(new_idx[name])

    nparams = param_counts(m.types)
    for k, (bs, be, cs) in enumerate(functions(src)):
        np = nparams[uleb(m.funcs[k], 0)[0]]
        m.bodies.append(body_bytes(src, bs, cs, rewrite_code(src, cs, be, replace), np))
    got = m.append(helpers)
    assert got == new_idx
    extra = []
    if export_helpers:  # test builds: make helpers callable via dlsym
        extra += [(f"pw_{n}", i) for n, i in sorted(new_idx.items())]
    if wrappers is not None:
        for name, idx in m.append(wrappers).items():
            assert name in m.exports, f"wrapper {name} replaces no export"
            m.redirect[name] = idx
    return m.build(extra), counts, sorted(m.redirect)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    opts = sys.argv[1:]
    src = open(args[0], "rb").read()
    hpath = os.path.join(HERE, "openal-helpers.wasm")
    if "--helpers" in opts:  # test builds: helpers plus test wrappers
        hpath = opts[opts.index("--helpers") + 1]
        args.remove(hpath)
    wrappers = None
    if "--no-loopback" not in opts:
        wrappers = open(os.path.join(HERE, "openal-loopback.wasm"), "rb").read()
    helpers = open(hpath, "rb").read()
    out, counts, redirected = patch(src, helpers, wrappers, export_helpers="--export-helpers" in opts)
    # Self-check: no target instruction is left in the library's own code.
    left = sum(1 for bs, be, cs in functions(out) for _, op, _ in instructions(out, cs, be) if op in TARGET_OPS)
    assert left == 0, f"{left} target instructions left"
    open(args[1], "wb").write(out)
    total = sum(counts.values())
    print(f"patched {total} instructions: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    if redirected:
        print("loopback wrappers: " + ", ".join(redirected))


if __name__ == "__main__":
    main()

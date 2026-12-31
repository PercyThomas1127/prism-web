#!/usr/bin/env python3
"""Minimal WebAssembly binary decoder/patcher for CheerpJ native libraries.

CheerpJ runs native .so files (WebAssembly modules) through its own JIT, which
does not implement every WebAssembly instruction. This tool replaces chosen
instructions with calls to helper functions that compute exactly the same
result using only instructions CheerpJ supports, and leaves every other byte
of the module unchanged (no re-encoding through a compiler).

Helpers are appended after all existing functions and their types after all
existing types, so no existing index moves.
"""
import struct


def uleb(b, i):
    r = s = 0
    while True:
        x = b[i]
        i += 1
        r |= (x & 0x7F) << s
        s += 7
        if x < 0x80:
            return r, i


def sleb(b, i):
    r = s = 0
    while True:
        x = b[i]
        i += 1
        r |= (x & 0x7F) << s
        s += 7
        if x < 0x80:
            if x & 0x40:
                r -= 1 << s
            return r, i


def enc_uleb(n):
    out = bytearray()
    while True:
        x = n & 0x7F
        n >>= 7
        if n:
            out.append(x | 0x80)
        else:
            out.append(x)
            return bytes(out)


def sections(b):
    assert b[:8] == b"\0asm\1\0\0\0", "not a wasm v1 module"
    out = []
    i = 8
    while i < len(b):
        sid = b[i]
        size, j = uleb(b, i + 1)
        out.append((sid, j, j + size))  # payload [j, j+size)
        i = j + size
    assert i == len(b)
    return out


def blocktype(b, i):
    if b[i] == 0x40 or b[i] in (0x7F, 0x7E, 0x7D, 0x7C, 0x7B, 0x70, 0x6F):
        return i + 1
    _, i = sleb(b, i)  # type index (s33)
    return i


def memarg(b, i):
    align, i = uleb(b, i)
    if align & 0x40:  # multi-memory: explicit memory index
        _, i = uleb(b, i)
    _, i = uleb(b, i)  # offset
    return i


def instructions(b, i, end):
    """Yields (start, opcode_key, next) for each instruction in [i, end).
    opcode_key is an int for single-byte opcodes, or (prefix, subop)."""
    while i < end:
        s = i
        op = b[i]
        i += 1
        if op in (0x02, 0x03, 0x04):
            i = blocktype(b, i)
        elif op in (0x0C, 0x0D, 0x10, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0xD2):
            _, i = uleb(b, i)
        elif op == 0x0E:
            n, i = uleb(b, i)
            for _ in range(n + 1):
                _, i = uleb(b, i)
        elif op == 0x11:
            _, i = uleb(b, i)
            _, i = uleb(b, i)
        elif op == 0x1C:
            n, i = uleb(b, i)
            i += n
        elif 0x28 <= op <= 0x3E:
            i = memarg(b, i)
        elif op in (0x3F, 0x40):
            i += 1
        elif op == 0x41:
            _, i = sleb(b, i)
        elif op == 0x42:
            _, i = sleb(b, i)
        elif op == 0x43:
            i += 4
        elif op == 0x44:
            i += 8
        elif op == 0xD0:
            i += 1
        elif op == 0xFC:
            sub, i = uleb(b, i)
            if sub <= 7:
                pass
            elif sub == 8:
                _, i = uleb(b, i)
                i += 1
            elif sub in (9, 13, 15, 16, 17):
                _, i = uleb(b, i)
            elif sub == 10:
                i += 2
            elif sub == 11:
                i += 1
            elif sub in (12, 14):
                _, i = uleb(b, i)
                _, i = uleb(b, i)
            else:
                raise ValueError(f"unknown 0xfc {sub} at {s:#x}")
            op = (0xFC, sub)
        elif op == 0xFE:
            sub, i = uleb(b, i)
            if sub == 0x03:
                i += 1
            elif sub <= 0x02 or 0x10 <= sub <= 0x4E:
                i = memarg(b, i)
            else:
                raise ValueError(f"unknown 0xfe {sub:#x} at {s:#x}")
            op = (0xFE, sub)
        elif op == 0xFD:
            raise ValueError(f"SIMD not supported by this tool (at {s:#x})")
        elif op in (0x00, 0x01, 0x05, 0x0B, 0x0F, 0x1A, 0x1B, 0xD1) or 0x45 <= op <= 0xC4:
            pass
        else:
            raise ValueError(f"unknown opcode {op:#x} at {s:#x}")
        yield s, op, i
    assert i == end, f"decoder overran function end ({i:#x} != {end:#x})"


def functions(b):
    """Yields (body_start, body_end, code_start) for each function body:
    body = [locals + code], code_start = first instruction."""
    for sid, a, z in sections(b):
        if sid != 10:
            continue
        n, i = uleb(b, a)
        for _ in range(n):
            size, j = uleb(b, i)
            body_end = j + size
            k = j
            nloc, k = uleb(b, k)
            for _ in range(nloc):
                _, k = uleb(b, k)
                k += 1
            yield j, body_end, k
            i = body_end
        assert i == z


def memarg_fields(b, i):
    align, j = uleb(b, i)
    assert not align & 0x40
    off, j = uleb(b, j)
    return align, off

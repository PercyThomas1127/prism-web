;; Exact replacements for the WebAssembly instructions that CheerpJ 5.1's
;; native-code JIT rejects ("WasmJIT: Opcode <xx>") and that OpenAL Soft uses.
;; They are built only from instructions the JIT implements, and every local is
;; set before it is read: CheerpJ does not zero-initialise locals as the
;; WebAssembly spec requires (Cheerp-compiled code never relies on it). The supported set
;; comes from the JIT's own opcode dispatch table (see patch-openal.py).
;; Each helper is tested side by side with the real instruction.
(module
 ;; Only for validating the atomics below; the patched library's own memory
 ;; (index 0, shared) is what they use after patching.
 (memory $0 1 65536 shared)

 ;; i64.ctz: count trailing zero bits (64 for zero)
 (func $i64_ctz (export "i64_ctz") (param $x i64) (result i64)
  (local $n i64)
  (local.set $n (i64.const 0))
  (if (i64.eqz (local.get $x)) (then (return (i64.const 64))))
  (block $done
   (loop $next
    (br_if $done (i64.ne (i64.and (local.get $x) (i64.const 1)) (i64.const 0)))
    (local.set $x (i64.shr_u (local.get $x) (i64.const 1)))
    (local.set $n (i64.add (local.get $n) (i64.const 1)))
    (br $next)))
  (local.get $n))

 ;; i64.clz: count leading zero bits (64 for zero)
 (func $i64_clz (export "i64_clz") (param $x i64) (result i64)
  (local $n i64)
  (local.set $n (i64.const 0))
  (if (i64.eqz (local.get $x)) (then (return (i64.const 64))))
  (block $done
   (loop $next
    (br_if $done (i64.ne (i64.and (local.get $x) (i64.const 0x8000000000000000)) (i64.const 0)))
    (local.set $x (i64.shl (local.get $x) (i64.const 1)))
    (local.set $n (i64.add (local.get $n) (i64.const 1)))
    (br $next)))
  (local.get $n))

 ;; i64.rem_u: a - (a / b) * b; i64.div_u traps on b == 0 exactly like rem_u
 (func $i64_rem_u (export "i64_rem_u") (param $a i64) (param $b i64) (result i64)
  (i64.sub (local.get $a) (i64.mul (i64.div_u (local.get $a) (local.get $b)) (local.get $b))))

 ;; i64.rem_s: a - (a / b) * b, except b == -1, where the remainder is always 0
 ;; but i64.div_s would trap on INT64_MIN / -1 (rem_s must not trap there).
 ;; b == 0 traps in i64.div_s, like rem_s.
 (func $i64_rem_s (export "i64_rem_s") (param $a i64) (param $b i64) (result i64)
  (if (i64.eq (local.get $b) (i64.const -1)) (then (return (i64.const 0))))
  (i64.sub (local.get $a) (i64.mul (i64.div_s (local.get $a) (local.get $b)) (local.get $b))))

 ;; f32.copysign: magnitude bits of a, sign bit of b
 ;; f32.abs / f64.abs: clear the sign bit, exactly as the spec defines them
 ;; (CheerpJ's block compiler turns both into a trap).
 (func $f32_abs (export "f32_abs") (param $x f32) (result f32)
  (f32.reinterpret_i32 (i32.and (i32.reinterpret_f32 (local.get $x)) (i32.const 0x7fffffff))))
 (func $f64_abs (export "f64_abs") (param $x f64) (result f64)
  (f64.reinterpret_i64 (i64.and (i64.reinterpret_f64 (local.get $x)) (i64.const 0x7fffffffffffffff))))
 (func $f32_copysign (export "f32_copysign") (param $a f32) (param $b f32) (result f32)
  (f32.reinterpret_i32
   (i32.or
    (i32.and (i32.reinterpret_f32 (local.get $a)) (i32.const 0x7fffffff))
    (i32.and (i32.reinterpret_f32 (local.get $b)) (i32.const 0x80000000)))))

 ;; f64.copysign: magnitude bits of a, sign bit of b
 (func $f64_copysign (export "f64_copysign") (param $a f64) (param $b f64) (result f64)
  (f64.reinterpret_i64
   (i64.or
    (i64.and (i64.reinterpret_f64 (local.get $a)) (i64.const 0x7fffffffffffffff))
    (i64.and (i64.reinterpret_f64 (local.get $b)) (i64.const 0x8000000000000000)))))

 ;; f64.nearest (round half to even). For |x| < 2^52, adding and subtracting
 ;; 2^52 rounds |x| to an integer with round-half-even (the default IEEE mode);
 ;; the sign is copied back so -0.4 gives -0. From 2^52 up every double is an
 ;; integer, and NaN fails the comparison, so x is returned as is.
 (func $f64_nearest (export "f64_nearest") (param $x f64) (result f64)
  (local $a f64)
  (local.set $a (f64.reinterpret_i64 (i64.and (i64.reinterpret_f64 (local.get $x)) (i64.const 0x7fffffffffffffff))))
  (if (i32.eqz (f64.lt (local.get $a) (f64.const 0x1p52))) (then (return (local.get $x))))
  (call $f64_copysign
   (f64.sub (f64.add (local.get $a) (f64.const 0x1p52)) (f64.const 0x1p52))
   (local.get $x)))

 ;; f32.nearest via f64: promotion is exact, and the rounded result is an
 ;; integer below 2^23 in magnitude, so demoting it back is exact too. From
 ;; 2^23 up every float is an integer; NaN fails the comparison.
 (func $f32_nearest (export "f32_nearest") (param $x f32) (result f32)
  (if (i32.eqz
       (f32.lt
        (f32.reinterpret_i32 (i32.and (i32.reinterpret_f32 (local.get $x)) (i32.const 0x7fffffff)))
        (f32.const 0x1p23)))
   (then (return (local.get $x))))
  (f32.demote_f64 (call $f64_nearest (f64.promote_f32 (local.get $x)))))

 ;; f32.convert_i64_u with a single rounding step. Below 2^53 the conversion
 ;; to f64 is exact, so demoting rounds once. From 2^53 up, the low 11 bits are
 ;; folded into a sticky bit 11: the value then fits f64's 53 bits exactly and
 ;; still rounds to the same f32 (the f32 rounding position is bit 29 or
 ;; higher here).
 (func $f32_convert_i64_u (export "f32_convert_i64_u") (param $x i64) (result f32)
  (if (i64.lt_u (local.get $x) (i64.const 0x20000000000000))
   (then (return (f32.demote_f64 (f64.convert_i64_u (local.get $x))))))
  (f32.demote_f64
   (f64.convert_i64_u
    (i64.or
     (i64.and (local.get $x) (i64.const -2048))
     (i64.shl
      (i64.extend_i32_u (i64.ne (i64.and (local.get $x) (i64.const 2047)) (i64.const 0)))
      (i64.const 11))))))
 ;; i32.atomic.rmw8.xchg_u offset=N: compare-and-swap loop on the aligned
 ;; 32-bit word that holds the byte (little-endian), so it stays atomic even
 ;; if CheerpJ runs native threads in parallel. Returns the old byte.
 (func $xchg8_0 (export "xchg8_0") (param $a i32) (param $v i32) (result i32)
  (local $sh i32) (local $w i32) (local $old i32)
  (local.set $sh (i32.shl (i32.and (local.get $a) (i32.const 3)) (i32.const 3)))
  (local.set $w (i32.and (local.get $a) (i32.const -4)))
  (loop $retry
   (local.set $old (i32.atomic.load (local.get $w)))
   (br_if $retry
    (i32.ne
     (i32.atomic.rmw.cmpxchg (local.get $w) (local.get $old)
      (i32.or
       (i32.and (local.get $old) (i32.xor (i32.shl (i32.const 255) (local.get $sh)) (i32.const -1)))
       (i32.shl (i32.and (local.get $v) (i32.const 255)) (local.get $sh))))
     (local.get $old))))
  (i32.and (i32.shr_u (local.get $old) (local.get $sh)) (i32.const 255)))
 (func $xchg8_20 (export "xchg8_20") (param $a i32) (param $v i32) (result i32)
  (call $xchg8_0 (i32.add (local.get $a) (i32.const 20)) (local.get $v)))
)

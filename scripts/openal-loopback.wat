;; Routes the game's OpenAL output to the browser.
;;
;; leaningtech's OpenAL Soft build has no playback backend (only "null" and
;; loopback), so alcOpenDevice always fails and Minecraft runs silent. These
;; wrappers replace five exports of the patched library:
;;
;;   alcOpenDevice        opens a loopback device instead (any name)
;;   alcCreateContext     when the caller gives no output format, prepends the
;;                        loopback format (stereo, 32-bit float, 48 kHz) to the
;;                        caller's attributes; loopback devices need one, and
;;                        this build has no other kind of device
;;   alcRenderSamplesSOFT renders only the device of the current context, so
;;                        the pump thread never renders a device the game has
;;                        just destroyed (the check and the render happen in
;;                        one native call)
;;   alcDestroyContext    only detaches the context (if it is current, nothing
;;                        is current afterwards); it is not freed
;;   alcCloseDevice       reports success but leaves the device open
;;
;; Why the last two: freeing a context stops its event thread (sem_post, then
;; pthread_join), and CheerpJ never wakes a native thread blocked in
;; memory.atomic.wait32, so alcDestroyContext (and alcCloseDevice, which
;; destroys any context left on the device) hangs forever. Minecraft destroys
;; and recreates its context when the sound engine reloads (resource pack
;; changes), so each reload leaves one idle context and device behind, about
;; 1-2 MB, instead of freezing the game. Nothing renders them: the pump only
;; renders the current context's device. OpenAL Soft 1.24 does no cleanup at
;; exit, so they don't block quitting either.
;;
;; The pump thread in java/ (pw.web.AudioPump) renders the device and hands
;; the samples to Web Audio. LWJGL resolves ALC functions by export name
;; first (ALC.java), so it picks these up with no change to LWJGL or the game.
;; Imports from "lib" are the patched library's own exports.
;;
;; The wrappers keep no state: under CheerpJ, a value written to a global of
;; the library by one call was not seen by the next (its globals are otherwise
;; only constant symbol addresses).
(module
 (import "lib" "alcLoopbackOpenDeviceSOFT" (func $lb_open (param i32) (result i32)))
 (import "lib" "alcCreateContext" (func $create (param i32 i32) (result i32)))
 (import "lib" "alcRenderSamplesSOFT" (func $render (param i32 i32 i32)))
 (import "lib" "alcGetCurrentContext" (func $current (result i32)))
 (import "lib" "alcGetContextsDevice" (func $device_of (param i32) (result i32)))
 (import "lib" "alcMakeContextCurrent" (func $make_current (param i32) (result i32)))
 (import "lib" "alcCloseDevice" (func $close (param i32) (result i32)))
 (import "lib" "malloc" (func $malloc (param i32) (result i32)))
 (import "lib" "free" (func $free (param i32)))
 (memory $0 1 65536 shared)

 (func (export "alcOpenDevice") (param $name i32) (result i32)
  (call $lb_open (i32.const 0)))

 (func (export "alcCreateContext") (param $d i32) (param $attrs i32) (result i32)
  (local $n i32) (local $buf i32) (local $i i32) (local $ctx i32) (local $key i32)
  (local.set $n (i32.const 0))
  (local.set $buf (i32.const 0))
  (local.set $i (i32.const 0))
  (local.set $ctx (i32.const 0))
  (local.set $key (i32.const 0))
  ;; $n = number of ints before the terminating 0 key (attributes are pairs);
  ;; pass the call through unchanged if it already names an output format
  (if (local.get $attrs)
   (then
    (block $done
     (loop $count
      (local.set $key (i32.load (i32.add (local.get $attrs) (i32.shl (local.get $n) (i32.const 2)))))
      (br_if $done (i32.eqz (local.get $key)))
      (if (i32.eq (local.get $key) (i32.const 0x1990)) ;; ALC_FORMAT_CHANNELS_SOFT
       (then (return (call $create (local.get $d) (local.get $attrs)))))
      (local.set $n (i32.add (local.get $n) (i32.const 2)))
      (br $count)))))
  ;; 6 format ints + the caller's $n ints + terminator
  (local.set $buf (call $malloc (i32.shl (i32.add (local.get $n) (i32.const 7)) (i32.const 2))))
  (if (i32.eqz (local.get $buf))
   (then (return (call $create (local.get $d) (local.get $attrs)))))
  (i32.store offset=0 (local.get $buf) (i32.const 0x1990))  ;; ALC_FORMAT_CHANNELS_SOFT
  (i32.store offset=4 (local.get $buf) (i32.const 0x1501))  ;; ALC_STEREO_SOFT
  (i32.store offset=8 (local.get $buf) (i32.const 0x1991))  ;; ALC_FORMAT_TYPE_SOFT
  (i32.store offset=12 (local.get $buf) (i32.const 0x1406)) ;; ALC_FLOAT_SOFT
  (i32.store offset=16 (local.get $buf) (i32.const 0x1007)) ;; ALC_FREQUENCY
  (i32.store offset=20 (local.get $buf) (i32.const 48000))
  (block $copied
   (loop $copy
    (br_if $copied (i32.ge_u (local.get $i) (local.get $n)))
    (i32.store offset=24
     (i32.add (local.get $buf) (i32.shl (local.get $i) (i32.const 2)))
     (i32.load (i32.add (local.get $attrs) (i32.shl (local.get $i) (i32.const 2)))))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br $copy)))
  (i32.store offset=24 (i32.add (local.get $buf) (i32.shl (local.get $n) (i32.const 2))) (i32.const 0))
  (local.set $ctx (call $create (local.get $d) (local.get $buf)))
  (call $free (local.get $buf))
  (local.get $ctx))

 (func (export "alcDestroyContext") (param $ctx i32)
  (if (i32.and (i32.ne (local.get $ctx) (i32.const 0)) (i32.eq (call $current) (local.get $ctx)))
   (then (drop (call $make_current (i32.const 0))))))

 (func (export "alcCloseDevice") (param $d i32) (result i32)
  ;; a null device goes through, so OpenAL reports the error as usual
  (if (i32.eqz (local.get $d)) (then (return (call $close (i32.const 0)))))
  (i32.const 1))

 (func (export "alcRenderSamplesSOFT") (param $d i32) (param $buf i32) (param $n i32)
  (local $ctx i32)
  (local.set $ctx (i32.const 0))
  ;; a null device goes through, so OpenAL reports the error as usual
  (if (local.get $d)
   (then
    (local.set $ctx (call $current))
    (if (i32.eqz (local.get $ctx)) (then (return)))
    (if (i32.ne (call $device_of (local.get $ctx)) (local.get $d)) (then (return)))))
  (call $render (local.get $d) (local.get $buf) (local.get $n)))
)

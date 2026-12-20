import Foundation

// Regression tests for ClientRegistry. Run with tests/run.sh (plain swiftc, no Expo, no Rust).
var failures = 0
func check(_ ok: Bool, _ what: String) {
  if ok { print("PASS", what) } else { print("FAIL", what); failures += 1 }
}

let lock = NSLock()
var freed = 0
func countFree(_ p: OpaquePointer) { lock.lock(); freed += 1; lock.unlock() }
let registry = ClientRegistry(free: countFree)
let fake = OpaquePointer(bitPattern: 7)!

// A connect still dialing when the module is destroyed must not leave a client behind.
let dialing = DispatchSemaphore(value: 0), mayFinish = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
var lateHandle: Int? = -1
DispatchQueue.global().async {
  dialing.signal()
  mayFinish.wait()
  lateHandle = registry.register(fake)
  done.signal()
}
dialing.wait()
registry.destroyAll()
mayFinish.signal()
done.wait()
check(lateHandle == nil, "a connect that finishes after destroy is refused")
check(registry.count == 0, "nothing is registered after destroy")
check(freed == 1, "the late client was freed (\(freed))")

// Ordinary lifetime: close waits for the running request.
let live = ClientRegistry(free: countFree)
let h = live.register(fake)!
let entry = live.acquire(h)!
let closed = DispatchSemaphore(value: 0)
DispatchQueue.global().async { live.remove(h)?.closeWhenIdle(); closed.signal() }
Thread.sleep(forTimeInterval: 0.1)
lock.lock(); let busyFreed = freed; lock.unlock()
check(busyFreed == 1, "close waits for the running request")
entry.end()
closed.wait()
check(freed == 2, "closed once the request ended")
check(live.acquire(h) == nil, "a closed handle is gone")

exit(failures == 0 ? 0 : 1)

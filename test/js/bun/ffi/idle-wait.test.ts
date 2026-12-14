import { expect, it } from "bun:test";
import { bunEnv, bunExe, isASAN, isWindows, tempDir } from "harness";

// us_loop_set_idle_wait_v2 lets native code supply the blocking wait of the thread's own loop.
// The wait here polls the loop's descriptor until the deadline, so timers, sockets and fetch
// must still complete through it; when it asks, the wake callback runs JavaScript after the
// wait. It serves only the loop it was installed for: not the isolated loop spawnSync ticks on
// the same thread, and not a worker's. TinyCC's setjmp/longjmp error handling conflicts with
// ASan.
it.skipIf(isWindows || isASAN)("an idle wait installed from native code runs the loop", async () => {
  using dir = tempDir("bun-ffi-idle-wait", {
    "wait.c": /* c */ `
      struct timespec { long tv_sec; long tv_nsec; };
      struct pollfd { int fd; short events; short revents; };
      int poll(struct pollfd *fds, unsigned long nfds, int timeout);
      unsigned long pthread_self(void);
      int us_loop_set_idle_wait_v2(int (*wait)(void *, void *, int, const struct timespec *),
                                   void (*wake)(void *, void *), void *ctx);

      static int waits;
      static int bad_calls;
      static int other_threads;
      static int wake_requested;
      static int ctx_value = 42;
      static void *installed_loop;
      static unsigned long installed_thread;
      static void (*on_wake)(void);

      static int wait_for_loop(void *ctx, void *loop, int fd, const struct timespec *timeout) {
        if (ctx != &ctx_value || fd < 0 || !loop) bad_calls++;
        if (!installed_loop) installed_loop = loop;
        if (loop != installed_loop) bad_calls++;
        if (pthread_self() != installed_thread) other_threads++;
        waits++;
        if (wake_requested) {
          wake_requested = 0;
          return 1;
        }
        int ms = -1;
        if (timeout) ms = (int)(timeout->tv_sec * 1000 + (timeout->tv_nsec + 999999) / 1000000);
        struct pollfd p = { fd, 1 /* POLLIN */, 0 };
        poll(&p, 1, ms);
        return 0;
      }

      static void wake(void *ctx, void *loop) {
        if (ctx != &ctx_value || loop != installed_loop) bad_calls++;
        on_wake();
      }

      int install(void (*callback)(void)) {
        on_wake = callback;
        installed_thread = pthread_self();
        return us_loop_set_idle_wait_v2(wait_for_loop, wake, &ctx_value);
      }
      int uninstall(void) { return us_loop_set_idle_wait_v2(0, 0, 0); }
      void request_wake(void) { wake_requested = 1; }
      int wait_count(void) { return waits; }
      int bad_count(void) { return bad_calls; }
      int other_thread_count(void) { return other_threads; }
    `,
    "worker.js": /* js */ `
      await Bun.sleep(30);
      postMessage("done");
    `,
    "fixture.js": /* js */ `
      import { cc, JSCallback } from "bun:ffi";
      import path from "path";

      const { symbols } = cc({
        source: path.join(import.meta.dir, "wait.c"),
        symbols: {
          install: { args: ["function"], returns: "i32" },
          uninstall: { args: [], returns: "i32" },
          request_wake: { args: [], returns: "void" },
          wait_count: { args: [], returns: "i32" },
          bad_count: { args: [], returns: "i32" },
          other_thread_count: { args: [], returns: "i32" },
        },
      });

      let wakes = 0;
      let woken;
      let uninstallInWake = false;
      let uninstalledInWake = null;
      const onWake = new JSCallback(() => {
        wakes++;
        if (uninstallInWake) uninstalledInWake = symbols.uninstall();
        woken?.();
      }, { args: [], returns: "void" });
      const installed = symbols.install(onWake.ptr);

      const start = performance.now();
      await Bun.sleep(50);
      const slept = performance.now() - start;
      const afterSleep = symbols.wait_count();

      using server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
      const body = await (await fetch(server.url)).text();

      // Nothing else keeps the loop busy: the next idle wait asks for the wake, which
      // resolves this promise from JavaScript.
      let wakeRan = new Promise((resolve) => (woken = resolve));
      symbols.request_wake();
      let timer = setTimeout(() => {}, 5000);
      await wakeRan;
      clearTimeout(timer);

      // A synchronous child process ticks an isolated loop on this thread: the wait is not
      // the one it blocks in.
      const beforeSpawn = symbols.wait_count();
      const child = Bun.spawnSync({
        cmd: [process.execPath, "-e", "await Bun.sleep(100); console.log('child')"],
        stdout: "pipe",
        stderr: "inherit",
      });
      const spawnWaits = symbols.wait_count() - beforeSpawn;

      // A worker's loop is its own thread's: the wait never runs there.
      const worker = new Worker(path.join(import.meta.dir, "worker.js"));
      const message = await new Promise((resolve) => (worker.onmessage = (e) => resolve(e.data)));
      worker.terminate();

      // The wake may remove the hook; the loop goes on with its own wait.
      uninstallInWake = true;
      wakeRan = new Promise((resolve) => (woken = resolve));
      symbols.request_wake();
      timer = setTimeout(() => {}, 5000);
      await wakeRan;
      clearTimeout(timer);
      const afterUninstall = symbols.wait_count();
      const sleepStart = performance.now();
      await Bun.sleep(20);
      const sleptAfter = performance.now() - sleepStart;
      onWake.close();

      console.log(JSON.stringify({
        installed,
        sleptEnough: slept >= 45,
        waitedForSleep: afterSleep > 0,
        body,
        child: child.stdout.toString().trim(),
        spawnWaits,
        message,
        otherThreads: symbols.other_thread_count(),
        wakes,
        uninstalledInWake,
        uninstalled: symbols.wait_count() === afterUninstall,
        sleptAfterUninstall: sleptAfter >= 15,
        bad: symbols.bad_count(),
      }));
    `,
  });
  await using proc = Bun.spawn({
    cmd: [bunExe(), "fixture.js"],
    env: bunEnv,
    cwd: String(dir),
    stdout: "pipe",
    stderr: "inherit",
  });
  const [stdout, exitCode] = await Promise.all([proc.stdout.text(), proc.exited]);
  expect(JSON.parse(stdout)).toEqual({
    installed: 1,
    sleptEnough: true,
    waitedForSleep: true,
    body: "ok",
    child: "child",
    spawnWaits: 0,
    message: "done",
    otherThreads: 0,
    wakes: 2,
    uninstalledInWake: 1,
    uninstalled: true,
    sleptAfterUninstall: true,
    bad: 0,
  });
  expect(exitCode).toBe(0);
});

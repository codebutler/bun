import { expect, it } from "bun:test";
import { bunEnv, bunExe, isASAN, isWindows, tempDir } from "harness";

// us_loop_set_idle_wait lets native code supply the thread's blocking wait. The wait here
// polls the loop's descriptor until the deadline, so timers, sockets and fetch must still
// complete through it; when it asks, the wake callback runs JavaScript after the wait.
// TinyCC's setjmp/longjmp error handling conflicts with ASan.
it.skipIf(isWindows || isASAN)("an idle wait installed from native code runs the loop", async () => {
  using dir = tempDir("bun-ffi-idle-wait", {
    "wait.c": /* c */ `
      struct timespec { long tv_sec; long tv_nsec; };
      struct pollfd { int fd; short events; short revents; };
      int poll(struct pollfd *fds, unsigned long nfds, int timeout);
      void us_loop_set_idle_wait(int (*wait)(void *, int, const struct timespec *),
                                 void (*wake)(void *), void *ctx);

      static int waits;
      static int bad_calls;
      static int wake_requested;
      static int ctx_value = 42;
      static void (*on_wake)(void);

      static int wait_for_loop(void *ctx, int fd, const struct timespec *timeout) {
        if (ctx != &ctx_value || fd < 0) bad_calls++;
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

      static void wake(void *ctx) {
        if (ctx != &ctx_value) bad_calls++;
        on_wake();
      }

      void install(void (*callback)(void)) {
        on_wake = callback;
        us_loop_set_idle_wait(wait_for_loop, wake, &ctx_value);
      }
      void uninstall(void) { us_loop_set_idle_wait(0, 0, 0); }
      void request_wake(void) { wake_requested = 1; }
      int wait_count(void) { return waits; }
      int bad_count(void) { return bad_calls; }
    `,
    "fixture.js": /* js */ `
      import { cc, JSCallback } from "bun:ffi";
      import path from "path";

      const { symbols } = cc({
        source: path.join(import.meta.dir, "wait.c"),
        symbols: {
          install: { args: ["function"], returns: "void" },
          uninstall: { args: [], returns: "void" },
          request_wake: { args: [], returns: "void" },
          wait_count: { args: [], returns: "i32" },
          bad_count: { args: [], returns: "i32" },
        },
      });

      let wakes = 0;
      let woken;
      const onWake = new JSCallback(() => {
        wakes++;
        woken?.();
      }, { args: [], returns: "void" });
      symbols.install(onWake.ptr);

      const start = performance.now();
      await Bun.sleep(50);
      const slept = performance.now() - start;
      const afterSleep = symbols.wait_count();

      using server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
      const body = await (await fetch(server.url)).text();

      // Nothing else keeps the loop busy: the next idle wait asks for the wake, which
      // resolves this promise from JavaScript.
      const wakeRan = new Promise((resolve) => (woken = resolve));
      symbols.request_wake();
      const timer = setTimeout(() => {}, 5000);
      await wakeRan;
      clearTimeout(timer);

      symbols.uninstall();
      const installed = symbols.wait_count();
      await Bun.sleep(20);
      onWake.close();

      console.log(JSON.stringify({
        sleptEnough: slept >= 45,
        waitedForSleep: afterSleep > 0,
        body,
        wakes,
        uninstalled: symbols.wait_count() === installed,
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
    sleptEnough: true,
    waitedForSleep: true,
    body: "ok",
    wakes: 1,
    uninstalled: true,
    bad: 0,
  });
  expect(exitCode).toBe(0);
});

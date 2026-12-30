import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, SILENCE_TIMEOUT_MS, storeTokens, upload } from "../api/client";

class FakeXHR {
  static all: FakeXHR[] = [];
  upload: { onprogress: ((e: unknown) => void) | null; onload: (() => void) | null } = {
    onprogress: null,
    onload: null,
  };
  headers: Record<string, string> = {};
  status = 0;
  statusText = "";
  responseText = "";
  onload: (() => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  withCredentials = false;
  constructor() {
    FakeXHR.all.push(this);
  }
  open() {}
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send() {}
  abort() {
    this.onabort?.();
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    return this.onload?.();
  }
}

const refreshOk = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ access_token: "new", token_type: "bearer" }))),
  );

beforeEach(() => {
  FakeXHR.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
  localStorage.clear();
  storeTokens({ access_token: "old", token_type: "bearer" });
});
afterEach(() => vi.unstubAllGlobals());

test("sends the bearer token and reports progress", async () => {
  const seen: number[] = [];
  const p = upload("/x", new FormData(), { onProgress: (n) => seen.push(n) });
  const xhr = FakeXHR.all[0];
  expect(xhr.headers.Authorization).toBe("Bearer old");
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
  await xhr.respond(200, { ok: 1 });
  await expect(p).resolves.toEqual({ ok: 1 });
  expect(seen).toEqual([25, 100]);
});

test("cancel aborts the request and rejects with AbortError", async () => {
  const ac = new AbortController();
  const p = upload("/x", new FormData(), { signal: ac.signal });
  ac.abort();
  await expect(p).rejects.toMatchObject({ name: "AbortError" });
});

test("an already-cancelled signal never opens a request", async () => {
  const ac = new AbortController();
  ac.abort();
  await expect(upload("/x", new FormData(), { signal: ac.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(FakeXHR.all).toHaveLength(0);
});

test("a 401 refreshes once and sends again with the new token", async () => {
  refreshOk();
  const onReconnect = vi.fn();
  const onProgress = vi.fn();
  const p = upload("/x", new FormData(), { onProgress, onReconnect });
  await FakeXHR.all[0].respond(401, { detail: "expired" });
  await vi.waitFor(() => expect(FakeXHR.all).toHaveLength(2));
  expect(FakeXHR.all[1].headers.Authorization).toBe("Bearer new");
  await FakeXHR.all[1].respond(200, { done: true });
  await expect(p).resolves.toEqual({ done: true });
  // told it is reconnecting, never given a fake 0%
  expect(onReconnect).toHaveBeenCalledTimes(1);
  expect(onProgress).not.toHaveBeenCalled();
});

test("a second 401 is an error, not a loop", async () => {
  refreshOk();
  const p = upload("/x", new FormData());
  await FakeXHR.all[0].respond(401, { detail: "expired" });
  await vi.waitFor(() => expect(FakeXHR.all).toHaveLength(2));
  await FakeXHR.all[1].respond(401, { detail: "still no" });
  await expect(p).rejects.toMatchObject({ status: 401 });
  expect(FakeXHR.all).toHaveLength(2);
});

test("a failed refresh surfaces the 401", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 401 })),
  );
  const p = upload("/x", new FormData());
  await FakeXHR.all[0].respond(401, { detail: "expired" });
  await expect(p).rejects.toBeInstanceOf(ApiError);
});

test("server errors carry the server's message", async () => {
  const p = upload("/x", new FormData());
  await FakeXHR.all[0].respond(413, { detail: "File too large" });
  await expect(p).rejects.toMatchObject({ status: 413, message: "File too large" });
});

test("no connection is a TypeError, as with fetch", async () => {
  const p = upload("/x", new FormData());
  FakeXHR.all[0].onerror?.();
  await expect(p).rejects.toBeInstanceOf(TypeError);
});

test("a size the browser cannot compute reports no percentage", async () => {
  const onProgress = vi.fn();
  const p = upload("/x", new FormData(), { onProgress });
  FakeXHR.all[0].upload.onprogress?.({ lengthComputable: false, loaded: 10, total: 0 });
  await FakeXHR.all[0].respond(200, {});
  await p;
  expect(onProgress).not.toHaveBeenCalled();
});

test("onSent fires when the body has gone, before the answer", async () => {
  const onSent = vi.fn();
  const p = upload("/x", new FormData(), { onSent });
  FakeXHR.all[0].upload.onload?.();
  expect(onSent).toHaveBeenCalledTimes(1);
  await FakeXHR.all[0].respond(200, {});
  await p;
});

test("a 204 or empty answer resolves undefined, as api() does", async () => {
  const p = upload("/x", new FormData());
  const xhr = FakeXHR.all[0];
  xhr.status = 204;
  xhr.responseText = "";
  await xhr.onload?.();
  await expect(p).resolves.toBeUndefined();
});

test("a 2xx body that is not JSON rejects rather than resolving null", async () => {
  const p = upload("/x", new FormData());
  const xhr = FakeXHR.all[0];
  xhr.status = 200;
  xhr.responseText = "<html>proxy page</html>";
  await xhr.onload?.();
  await expect(p).rejects.toBeInstanceOf(ApiError);
});

test("a failure inside the retry path rejects instead of hanging", async () => {
  refreshOk();
  const p = upload("/x", new FormData());
  await FakeXHR.all[0].respond(401, { detail: "expired" });
  await vi.waitFor(() => expect(FakeXHR.all).toHaveLength(2));
  FakeXHR.all[1].onerror?.();
  await expect(p).rejects.toBeInstanceOf(TypeError);
});

test("no answer after everything is sent is a lost connection, not a wait for ever", async () => {
  vi.useFakeTimers();
  try {
    const p = upload("/x", new FormData());
    const failed = expect(p).rejects.toBeInstanceOf(TypeError);
    const xhr = FakeXHR.all[0];
    const abort = vi.spyOn(xhr, "abort");
    // The clock starts again here: the server gets the whole wait to answer in.
    vi.advanceTimersByTime(SILENCE_TIMEOUT_MS - 1);
    xhr.upload.onload?.();
    vi.advanceTimersByTime(SILENCE_TIMEOUT_MS - 1);
    expect(abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(abort).toHaveBeenCalledTimes(1);
    await failed;
  } finally {
    vi.useRealTimers();
  }
});

test("an answer in time stops the clock", async () => {
  vi.useFakeTimers();
  try {
    const p = upload("/x", new FormData());
    const xhr = FakeXHR.all[0];
    const abort = vi.spyOn(xhr, "abort");
    xhr.upload.onload?.();
    await xhr.respond(200, { ok: 1 });
    vi.advanceTimersByTime(SILENCE_TIMEOUT_MS * 2);
    expect(abort).not.toHaveBeenCalled();
    await expect(p).resolves.toEqual({ ok: 1 });
  } finally {
    vi.useRealTimers();
  }
});

test("a sign-in refresh that never answers ends the wait too, as a bad connection", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const p = upload("/x", new FormData());
    const failed = expect(p).rejects.toBeInstanceOf(TypeError);
    void FakeXHR.all[0].respond(401, { detail: "expired" });
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS);
    await failed;
    // And it is not sent a second time behind the student's back.
    expect(FakeXHR.all).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a sign-in refresh with no connection says so, not that sign-in failed", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  const p = upload("/x", new FormData());
  const failed = expect(p).rejects.toBeInstanceOf(TypeError);
  void FakeXHR.all[0].respond(401, { detail: "expired" });
  await failed;
});

test("a send that goes silent part way is given up", async () => {
  vi.useFakeTimers();
  try {
    const p = upload("/x", new FormData());
    const failed = expect(p).rejects.toBeInstanceOf(TypeError);
    const xhr = FakeXHR.all[0];
    const abort = vi.spyOn(xhr, "abort");
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS);
    await failed;
    expect(abort).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("a send that never starts moving is given up, the second time round as well", async () => {
  vi.useFakeTimers();
  try {
    refreshOk();
    const p = upload("/x", new FormData());
    const failed = expect(p).rejects.toBeInstanceOf(TypeError);
    await FakeXHR.all[0].respond(401, { detail: "expired" });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeXHR.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS);
    await failed;
  } finally {
    vi.useRealTimers();
  }
});

test("a slow send is left alone for as long as it moves", async () => {
  vi.useFakeTimers();
  try {
    const p = upload("/x", new FormData());
    const xhr = FakeXHR.all[0];
    const abort = vi.spyOn(xhr, "abort");
    for (let loaded = 10; loaded <= 90; loaded += 10) {
      await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS - 1000);
      xhr.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 });
    }
    expect(abort).not.toHaveBeenCalled();
    await xhr.respond(200, { ok: 1 });
    await expect(p).resolves.toEqual({ ok: 1 });
  } finally {
    vi.useRealTimers();
  }
});

test("100 percent means every byte has gone", () => {
  const onProgress = vi.fn();
  void upload("/x", new FormData(), { onProgress });
  FakeXHR.all[0].upload.onprogress?.({ lengthComputable: true, loaded: 999, total: 1000 });
  expect(onProgress).toHaveBeenCalledWith(99);
});

test("cancel while the sign-in is being refreshed is a cancel, at once", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  const ac = new AbortController();
  const p = upload("/x", new FormData(), { signal: ac.signal });
  const cancelled = expect(p).rejects.toMatchObject({ name: "AbortError" });
  void FakeXHR.all[0].respond(401, { detail: "expired" });
  await Promise.resolve();
  ac.abort();
  await cancelled;
  expect(FakeXHR.all).toHaveLength(1);
});

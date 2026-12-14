import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";

import { createPublicFormUploadHandler, type PublicUploadDeps } from "./public-upload.handler";
import {
  checkPublicUploadFile,
  clientKeyOf,
  createUploadRateLimiter,
  enabledPublicUploadForms,
  hasEnoughDiskSpace,
  isLegacyPublicFormUpload,
  rateKeyOfAddress,
} from "./public-upload.policy";

const GB = 1024 * 1024 * 1024;

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const STEP = Buffer.from("ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n");

function multipartBody(filename: string, mime: string, content: Buffer) {
  const boundary = "----test-boundary-7d3a";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, content, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

function makeDeps(overrides: Partial<PublicUploadDeps> = {}) {
  let n = 0;
  const deps = {
    getConfig: mock(async () => ({ driver: "local" as const, cloudName: "local" })),
    upload: mock(async (_cfg: unknown, _buf: Buffer, opts: { folder?: string; publicId?: string }) => ({
      public_id: `${opts.folder}/${opts.publicId}`,
      secure_url: `/uploads/${opts.folder}/${opts.publicId}`,
      bytes: 1,
      width: null,
      height: null,
      format: null,
      resource_type: "image",
      version: null,
      etag: null,
    })),
    insert: mock(async () => {}),
    findByBucketPath: mock(async () => null),
    isDup: mock((e: unknown) => (e as { code?: string })?.code === "ER_DUP_ENTRY"),
    cleanup: mock(async () => {}),
    limiter: createUploadRateLimiter({ perIp: { max: 100, windowMs: 60_000 }, global: { max: 1000, windowMs: 60_000 } }),
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    maxBytes: 1024,
    isFormEnabled: mock((form: string) => form === "quote-requests"),
    diskSpace: mock(async () => ({ free: 30 * GB, total: 48 * GB })),
    ...overrides,
  };
  return deps as unknown as PublicUploadDeps & typeof deps;
}

async function buildApp(deps: PublicUploadDeps) {
  const app = Fastify({ logger: false });
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });
  app.post("/storage/public-uploads/:form", createPublicFormUploadHandler(deps));
  app.post("/storage/:bucket/upload", createPublicFormUploadHandler(deps, "quote-requests", { skipRejectedFiles: true }));
  await app.ready();
  return app;
}

describe("public form attachment upload", () => {
  let app: FastifyInstance;
  let deps: ReturnType<typeof makeDeps>;

  beforeEach(async () => {
    deps = makeDeps();
    app = await buildApp(deps);
  });

  afterEach(async () => {
    await app.close();
  });

  it("stores an allowed file under a server-generated, unguessable name", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("Teknik Çizim (rev 2).pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.path).toMatch(/^quote-requests\/[0-9a-f-]{36}\.pdf$/);
    expect(body.bucket).toBe("uploads");
    expect(body.url).toBe(`/uploads/${body.path}`);
    expect(body.name).toBe("Teknik Çizim _rev 2_.pdf");

    expect(deps.upload).toHaveBeenCalledTimes(1);
    const [, , opts] = deps.upload.mock.calls[0] as unknown as [unknown, Buffer, { folder: string; publicId: string; mime: string }];
    expect(opts).toEqual({ folder: "quote-requests", publicId: body.path.split("/")[1], mime: "application/pdf" });

    const record = (deps.insert.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(record).toMatchObject({
      bucket: "uploads",
      folder: "quote-requests",
      path: body.path,
      user_id: null,
      mime: "application/pdf",
      metadata: { origin: "public_form", form: "quote-requests" },
    });
  });

  it("accepts CAD files that browsers send as octet-stream", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("part.stp", "application/octet-stream", STEP),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().path).toMatch(/\.step$/);
    expect(res.json().mime).toBe("application/step");
  });

  it("rejects forms that are not on the allow-list without touching storage", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/products",
      ...multipartBody("x.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(404);
    expect(deps.getConfig).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  for (const [filename, mime, content, status] of [
    ["page.html", "text/html", Buffer.from("<html><script>alert(1)</script></html>"), 415],
    ["logo.svg", "image/svg+xml", Buffer.from("<svg onload=alert(1)>"), 415],
    ["run.exe", "application/octet-stream", Buffer.from("MZ"), 415],
    ["noext", "application/pdf", PDF, 415],
    ["fake.png", "image/png", PDF, 415],
    ["fake.pdf", "text/html", PDF, 415],
    ["trap.stl", "application/octet-stream", Buffer.from("<!DOCTYPE html><html><body>x</body></html>"), 415],
    ["empty.pdf", "application/pdf", Buffer.alloc(0), 400],
  ] as const) {
    it(`rejects ${filename} (${mime}) with ${status}`, async () => {
      const res = await app.inject({
        method: "POST",
        url: "/storage/public-uploads/quote-requests",
        ...multipartBody(filename, mime, content),
      });

      expect(res.statusCode).toBe(status);
      expect(deps.upload).not.toHaveBeenCalled();
      expect(deps.insert).not.toHaveBeenCalled();
    });
  }

  it("rejects files over the size limit with 413", async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(2048, 0x20)]);
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("big.pdf", "application/pdf", big),
    });

    expect(res.statusCode).toBe(413);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("requires a file part", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      headers: { "content-type": "multipart/form-data; boundary=----empty" },
      payload: "------empty--\r\n",
    });

    expect(res.statusCode).toBe(400);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("ignores client path and upsert on the transition alias", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/uploads/upload?path=quote-requests/evil.html&upsert=1",
      ...multipartBody("evil.html.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().path).toMatch(/^quote-requests\/[0-9a-f-]{36}\.pdf$/);
  });

  it("never overwrites: an existing path is a conflict and storage is not written", async () => {
    deps.findByBucketPath.mockImplementation((async () => ({ id: "existing" })) as never);
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("a.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(409);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("removes the stored file when the record cannot be inserted", async () => {
    deps.insert.mockImplementation((async () => {
      throw Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
    }) as never);
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("a.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(409);
    expect(deps.cleanup).toHaveBeenCalledTimes(1);
  });

  it("treats a form that is not enabled on this site as unknown", async () => {
    deps.isFormEnabled.mockImplementation(() => false);
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("a.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(404);
    expect(deps.getConfig).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("refuses to write when the disk is below the free-space floor or unreadable", async () => {
    for (const space of [{ free: 3 * GB, total: 48 * GB }, null]) {
      deps.diskSpace.mockImplementation((async () => space) as never);
      const res = await app.inject({
        method: "POST",
        url: "/storage/public-uploads/quote-requests",
        ...multipartBody("a.pdf", "application/pdf", PDF),
      });
      expect(res.statusCode).toBe(507);
    }
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("skips a rejected file on the transition alias so the old form still sends the offer", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/uploads/upload?path=quote-requests/notes.txt&upsert=1",
      ...multipartBody("notes.txt", "text/plain", Buffer.from("hello")),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ skipped: true, url: null, error: { code: "extension_not_allowed" } });
    expect(deps.upload).not.toHaveBeenCalled();
    expect(deps.insert).not.toHaveBeenCalled();
  });

  it("returns 501 when storage is not configured", async () => {
    deps.getConfig.mockImplementation((async () => null) as never);
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      ...multipartBody("a.pdf", "application/pdf", PDF),
    });

    expect(res.statusCode).toBe(501);
  });
});

describe("public form upload rate limit", () => {
  it("limits per client IP behind the local proxy and keeps other clients working", async () => {
    const deps = makeDeps({
      limiter: createUploadRateLimiter({ perIp: { max: 2, windowMs: 60_000 }, global: { max: 100, windowMs: 60_000 } }),
    });
    const app = await buildApp(deps);
    const send = (ip: string) =>
      app.inject({
        method: "POST",
        url: "/storage/public-uploads/quote-requests",
        remoteAddress: "127.0.0.1",
        ...(() => {
          const b = multipartBody("a.png", "image/png", PNG);
          return { payload: b.payload, headers: { ...b.headers, "x-real-ip": ip } };
        })(),
      });

    expect((await send("203.0.113.5")).statusCode).toBe(201);
    expect((await send("203.0.113.5")).statusCode).toBe(201);
    const limited = await send("203.0.113.5");
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await send("198.51.100.7")).statusCode).toBe(201);
    await app.close();
  });

  it("ignores a spoofed X-Real-IP from a non-proxy peer", async () => {
    const deps = makeDeps({
      limiter: createUploadRateLimiter({ perIp: { max: 1, windowMs: 60_000 }, global: { max: 100, windowMs: 60_000 } }),
    });
    const app = await buildApp(deps);
    const send = (spoof: string) => {
      const b = multipartBody("a.png", "image/png", PNG);
      return app.inject({
        method: "POST",
        url: "/storage/public-uploads/quote-requests",
        remoteAddress: "192.0.2.10",
        payload: b.payload,
        headers: { ...b.headers, "x-real-ip": spoof },
      });
    };

    expect((await send("1.1.1.1")).statusCode).toBe(201);
    expect((await send("2.2.2.2")).statusCode).toBe(429);
    await app.close();
  });

  it("stops writing once the hourly byte budget is used up", async () => {
    const deps = makeDeps({
      limiter: createUploadRateLimiter({
        perIp: { max: 100, windowMs: 60_000 },
        global: { max: 100, windowMs: 60_000 },
        globalBytes: { max: PDF.length * 2, windowMs: 60_000 },
      }),
    });
    const app = await buildApp(deps);
    const send = () =>
      app.inject({ method: "POST", url: "/storage/public-uploads/quote-requests", ...multipartBody("a.pdf", "application/pdf", PDF) });

    expect((await send()).statusCode).toBe(201);
    expect((await send()).statusCode).toBe(201);
    const capped = await send();
    expect(capped.statusCode).toBe(429);
    expect(capped.json().error.code).toBe("upload_capacity_reached");
    expect(deps.upload).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("groups IPv6 clients by /64 so one machine cannot rotate addresses", async () => {
    const deps = makeDeps({
      limiter: createUploadRateLimiter({ perIp: { max: 1, windowMs: 60_000 }, global: { max: 100, windowMs: 60_000 } }),
    });
    const app = await buildApp(deps);
    const send = (ip: string) => {
      const b = multipartBody("a.png", "image/png", PNG);
      return app.inject({
        method: "POST",
        url: "/storage/public-uploads/quote-requests",
        remoteAddress: "127.0.0.1",
        payload: b.payload,
        headers: { ...b.headers, "x-real-ip": ip },
      });
    };

    expect((await send("2001:db8:1:2::1")).statusCode).toBe(201);
    expect((await send("2001:db8:1:2:ffff:ffff:ffff:fffe")).statusCode).toBe(429);
    expect((await send("2001:db8:1:3::1")).statusCode).toBe(201);
    await app.close();
  });

  it("applies the global cap across clients and resets after the window", () => {
    let t = 0;
    const limiter = createUploadRateLimiter(
      { perIp: { max: 10, windowMs: 1000 }, global: { max: 2, windowMs: 5000 } },
      () => t,
    );
    expect(limiter.hit("a").ok).toBe(true);
    expect(limiter.hit("b").ok).toBe(true);
    const capped = limiter.hit("c");
    expect(capped).toEqual({ ok: false, scope: "global", retryAfterSec: 5 });
    t = 5000;
    expect(limiter.hit("c").ok).toBe(true);
  });
});

describe("public upload policy", () => {
  it("maps extension aliases to one stored extension", () => {
    expect(checkPublicUploadFile("a.JPEG", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      ok: true,
      ext: "jpg",
      mime: "image/jpeg",
    });
    expect(checkPublicUploadFile("a.igs", "", Buffer.from("START"))).toEqual({ ok: true, ext: "iges", mime: "model/iges" });
  });

  it("opens forms only through PUBLIC_UPLOAD_FORMS and ignores unknown names", () => {
    expect([...enabledPublicUploadForms(undefined)]).toEqual([]);
    expect([...enabledPublicUploadForms("")]).toEqual([]);
    expect([...enabledPublicUploadForms(" quote-requests , products,__proto__")]).toEqual(["quote-requests"]);
  });

  it("keys IPv4 as is and IPv6 by its /64 prefix", () => {
    expect(rateKeyOfAddress("203.0.113.5")).toBe("203.0.113.5");
    expect(rateKeyOfAddress("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(rateKeyOfAddress("2001:DB8:0001:0002:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(rateKeyOfAddress("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateKeyOfAddress("[2001:db8:1:2::9]")).toBe("2001:db8:1:2::/64");
    expect(rateKeyOfAddress("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    const req = { socket: { remoteAddress: "2001:db8:5:6::7" }, headers: {} } as never;
    expect(clientKeyOf(req)).toBe("2001:db8:5:6::/64");
  });

  it("does not fail open on an unknown disk size", () => {
    expect(hasEnoughDiskSpace({ free: 30 * GB, total: 48 * GB }, 1024)).toBe(true);
    expect(hasEnoughDiskSpace({ free: 4 * GB, total: 48 * GB }, 1024)).toBe(false);
    expect(hasEnoughDiskSpace({ free: 2.5 * GB, total: 10 * GB }, GB)).toBe(false);
    expect(hasEnoughDiskSpace(null, 1)).toBe(false);
    expect(hasEnoughDiskSpace({ free: 1, total: 0 }, 1)).toBe(false);
  });

  it("matches only the old quote-request upload shape for the transition alias", () => {
    const saved = process.env.PUBLIC_UPLOAD_FORMS;
    process.env.PUBLIC_UPLOAD_FORMS = "quote-requests";
    const req = (bucket: string, path?: string) =>
      ({ params: { bucket }, query: path === undefined ? {} : { path } }) as never;
    expect(isLegacyPublicFormUpload(req("uploads", "quote-requests/1765-a.pdf"))).toBe(true);
    expect(isLegacyPublicFormUpload(req("uploads", "quote-requests/x/a.pdf"))).toBe(false);
    expect(isLegacyPublicFormUpload(req("uploads", "quote-requests/..\\a.pdf"))).toBe(false);
    expect(isLegacyPublicFormUpload(req("uploads", "products/a.png"))).toBe(false);
    expect(isLegacyPublicFormUpload(req("uploads"))).toBe(false);
    expect(isLegacyPublicFormUpload(req("media", "quote-requests/a.pdf"))).toBe(false);
    process.env.PUBLIC_UPLOAD_FORMS = "";
    expect(isLegacyPublicFormUpload(req("uploads", "quote-requests/1765-a.pdf"))).toBe(false);
    if (saved === undefined) delete process.env.PUBLIC_UPLOAD_FORMS;
    else process.env.PUBLIC_UPLOAD_FORMS = saved;
  });
});

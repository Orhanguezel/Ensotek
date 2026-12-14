import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";

const upload = mock(async (_cfg: unknown, _buf: Buffer, opts: { folder?: string; publicId?: string }) => ({
  public_id: `${opts.folder}/${opts.publicId}`,
  secure_url: `/uploads/${opts.folder}/${opts.publicId}`,
  bytes: 1, width: null, height: null, format: null, resource_type: "image", version: null, etag: null,
}));
const findByPath = mock(async (): Promise<unknown> => null);
const insert = mock(async () => {});

mock.module("../_shared", () => ({
  handleRouteError: (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, _req: unknown, e: unknown) =>
    reply.code(500).send({ error: String((e as Error)?.message ?? e) }),
}));
mock.module("./cloudinary", () => ({
  getCloudinaryConfig: mock(async () => ({ driver: "local", cloudName: "local" })),
  uploadBufferAuto: upload,
}));
mock.module("./repository", () => ({
  repoGetByBucketPath: findByPath,
  repoInsert: insert,
  repoIsDup: () => false,
}));

const { uploadToBucket } = await import("./controller");

function body(filename = "a.png") {
  const boundary = "----ctl-boundary";
  return {
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("generic uploader path handling", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    await app.register(multipart);
    app.post("/storage/:bucket/upload", uploadToBucket);
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    upload.mockClear();
    insert.mockClear();
    findByPath.mockReset();
    findByPath.mockImplementation(async () => null);
  });

  for (const url of [
    "/storage/uploads/upload?path=../../../packages/shared-backend/x.ts",
    "/storage/uploads/upload?path=quote-requests/../../x.ts",
    "/storage/uploads/upload?path=a%5C..%5Cb.png",
    "/storage/uploads/upload?path=%2E%2E%2Fx.png",
  ]) {
    it(`answers ${url} with 400 and writes nothing`, async () => {
      const res = await app.inject({ method: "POST", url, ...body() });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("invalid_storage_path");
      expect(upload).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
    });
  }

  it("never leaves the bucket folder for a traversal file name in the multipart part", async () => {
    const res = await app.inject({ method: "POST", url: "/storage/uploads/upload", ...body("../../x.ts") });
    if (res.statusCode === 200) {
      expect(res.json().path).toBe("uploads/x.ts");
      expect((upload.mock.calls[0] as unknown as [unknown, Buffer, { folder: string }])[2].folder).toBe("uploads");
    } else {
      expect(res.statusCode).toBe(400);
      expect(upload).not.toHaveBeenCalled();
    }
  });

  it("does not route a dot-dot bucket to the uploader", async () => {
    const res = await app.inject({ method: "POST", url: "/storage/%2E%2E/upload?path=x.png", ...body() });
    expect(res.statusCode).not.toBe(200);
    expect(upload).not.toHaveBeenCalled();
  });

  it("stores an ordinary path under its folder", async () => {
    const res = await app.inject({ method: "POST", url: "/storage/uploads/upload?path=products/logo.png", ...body() });
    expect(res.statusCode).toBe(200);
    expect(res.json().path).toBe("products/logo.png");
    expect((upload.mock.calls[0] as unknown as [unknown, Buffer, { folder: string }])[2].folder).toBe("products");
  });

  it("does not overwrite an existing asset without upsert", async () => {
    findByPath.mockImplementation(async () => ({ id: "existing" }));
    const res = await app.inject({ method: "POST", url: "/storage/uploads/upload?path=products/logo.png", ...body() });
    expect(res.statusCode).toBe(409);
    expect(upload).not.toHaveBeenCalled();
  });
});

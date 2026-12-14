import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyJwt from "@fastify/jwt";

const publicServe = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(200).send({ ok: true, handler: "publicServe" });
});

const uploadToBucket = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(200).send({ ok: true, handler: "uploadToBucket" });
});

const signPut = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(200).send({ ok: true, handler: "signPut" });
});

const signMultipart = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(200).send({ ok: true, handler: "signMultipart" });
});

const publicFormUpload = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(201).send({ ok: true, handler: "publicFormUpload" });
});

const legacyPublicFormUpload = mock(async (_req: FastifyRequest, reply: FastifyReply) => {
  return reply.code(201).send({ ok: true, handler: "legacyPublicFormUpload" });
});

mock.module("../../plugins/sentry", () => ({ setSentryUserContext: mock() }));
mock.module("./public-upload", () => ({ publicFormUpload, legacyPublicFormUpload }));
mock.module("./controller", () => ({
  publicServe,
  uploadToBucket,
  signPut,
  signMultipart,
}));

const writeEndpoints = [
  {
    name: "uploadToBucket",
    url: "/storage/media/upload",
    handler: uploadToBucket,
    payload: { filename: "sample.png" },
  },
  {
    name: "signPut",
    url: "/storage/uploads/sign-put",
    handler: signPut,
    payload: { filename: "sample.png", content_type: "image/png" },
  },
  {
    name: "signMultipart",
    url: "/storage/uploads/sign-multipart",
    handler: signMultipart,
    payload: { filename: "sample.png", content_type: "image/png" },
  },
] as const;

function expectNoControllersCalled() {
  expect(publicFormUpload).not.toHaveBeenCalled();
  expect(legacyPublicFormUpload).not.toHaveBeenCalled();
  expect(publicServe).not.toHaveBeenCalled();
  expect(uploadToBucket).not.toHaveBeenCalled();
  expect(signPut).not.toHaveBeenCalled();
  expect(signMultipart).not.toHaveBeenCalled();
}

describe("storage router auth regression", () => {
  let app: FastifyInstance;
  let validAccessToken: string;
  let adminToken: string;
  let editorToken: string;
  let purposeToken: string;
  const savedForms = process.env.PUBLIC_UPLOAD_FORMS;

  beforeAll(async () => {
    process.env.PUBLIC_UPLOAD_FORMS = "quote-requests";
    const { registerStorage } = await import("./router");

    app = Fastify({ logger: false });
    await app.register(fastifyJwt, {
      secret: randomBytes(32).toString("hex"),
    });
    await app.register(registerStorage);
    await app.ready();

    // Imzasiz kayitla herkesin alabilecegi oturum: genel yazma icin yetmez.
    validAccessToken = app.jwt.sign({
      sub: "user-123",
      email: "user@example.com",
      role: "user",
    });
    adminToken = app.jwt.sign({ sub: "admin-1", email: "admin@example.com", role: "admin" });
    editorToken = app.jwt.sign({ sub: "editor-1", email: "editor@example.com", role: "editor" });

    purposeToken = app.jwt.sign({
      sub: "user-123",
      purpose: "password_reset",
    });
  });

  beforeEach(() => {
    publicServe.mockClear();
    uploadToBucket.mockClear();
    signPut.mockClear();
    signMultipart.mockClear();
    publicFormUpload.mockClear();
    legacyPublicFormUpload.mockClear();
  });

  afterAll(async () => {
    await app.close();
    if (savedForms === undefined) delete process.env.PUBLIC_UPLOAD_FORMS;
    else process.env.PUBLIC_UPLOAD_FORMS = savedForms;
  });

  it("allows unauthenticated GET requests to publicServe", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/storage/public/images/logo.png",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, handler: "publicServe" });
    expect(publicServe).toHaveBeenCalledTimes(1);
    expect(uploadToBucket).not.toHaveBeenCalled();
    expect(signPut).not.toHaveBeenCalled();
    expect(signMultipart).not.toHaveBeenCalled();
  });

  for (const endpoint of writeEndpoints) {
    it(`rejects unauthenticated POST ${endpoint.url} with 401 without running controller`, async () => {
      const res = await app.inject({
        method: "POST",
        url: endpoint.url,
        payload: endpoint.payload,
      });

      expect(res.statusCode).toBe(401);
      expectNoControllersCalled();
    });

    it(`rejects invalid Bearer token on POST ${endpoint.url} with 401 without running controller`, async () => {
      const res = await app.inject({
        method: "POST",
        url: endpoint.url,
        headers: {
          authorization: "Bearer invalid.token.value",
        },
        payload: endpoint.payload,
      });

      expect(res.statusCode).toBe(401);
      expectNoControllersCalled();
    });

    it(`rejects token with non-access purpose on POST ${endpoint.url} with 401 without running controller`, async () => {
      const res = await app.inject({
        method: "POST",
        url: endpoint.url,
        headers: {
          authorization: `Bearer ${purposeToken}`,
        },
        payload: endpoint.payload,
      });

      expect(res.statusCode).toBe(401);
      expectNoControllersCalled();
    });

    it(`rejects a user-role session on POST ${endpoint.url} with 403 without running controller`, async () => {
      const res = await app.inject({
        method: "POST",
        url: endpoint.url,
        headers: { authorization: `Bearer ${validAccessToken}` },
        payload: endpoint.payload,
      });

      expect(res.statusCode).toBe(403);
      expectNoControllersCalled();
    });

    for (const [role, token] of [["admin", () => adminToken], ["editor", () => editorToken]] as const) {
      it(`accepts an ${role} token on POST ${endpoint.url} and invokes ${endpoint.name}`, async () => {
        const res = await app.inject({
          method: "POST",
          url: endpoint.url,
          headers: { authorization: `Bearer ${token()}` },
          payload: endpoint.payload,
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true, handler: endpoint.name });
        expect(endpoint.handler).toHaveBeenCalledTimes(1);
        expect(publicServe).not.toHaveBeenCalled();
        for (const other of writeEndpoints) {
          if (other.name !== endpoint.name) {
            expect(other.handler).not.toHaveBeenCalled();
          }
        }
      });
    }
  }

  it("rejects a user-role session that targets products, even with a traversal path", async () => {
    for (const url of ["/storage/uploads/upload?path=products/logo.png&upsert=1", "/storage/uploads/upload?path=../../packages/x.ts"]) {
      const res = await app.inject({
        method: "POST",
        url,
        headers: { authorization: `Bearer ${validAccessToken}` },
        payload: { filename: "x.png" },
      });
      expect(res.statusCode).toBe(403);
    }
    expectNoControllersCalled();
  });
  it("routes unauthenticated form attachments to the limited public uploader", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/public-uploads/quote-requests",
      payload: { filename: "drawing.pdf" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true, handler: "publicFormUpload" });
    expect(publicFormUpload).toHaveBeenCalledTimes(1);
    expect(uploadToBucket).not.toHaveBeenCalled();
    expect(legacyPublicFormUpload).not.toHaveBeenCalled();
  });

  it("sends the old unauthenticated quote-request upload shape to the limited uploader, never the general one", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/uploads/upload?path=quote-requests/1765700000000-drawing.pdf&upsert=1",
      payload: { filename: "drawing.pdf" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true, handler: "legacyPublicFormUpload" });
    expect(legacyPublicFormUpload).toHaveBeenCalledTimes(1);
    expect(uploadToBucket).not.toHaveBeenCalled();
    expect(publicFormUpload).not.toHaveBeenCalled();
  });

  for (const url of [
    "/storage/uploads/upload",
    "/storage/uploads/upload?path=products/logo.png",
    "/storage/uploads/upload?path=quote-requests/../products/logo.png",
    "/storage/uploads/upload?path=quote-requests/nested/logo.png",
    "/storage/media/upload?path=quote-requests/drawing.pdf",
  ]) {
    it(`keeps ${url} session-gated for anything outside the old quote-request shape`, async () => {
      const res = await app.inject({ method: "POST", url, payload: { filename: "x.png" } });

      expect(res.statusCode).toBe(401);
      expectNoControllersCalled();
    });
  }

  it("uses the general uploader for a writer session with the old quote-request shape", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/uploads/upload?path=quote-requests/drawing.pdf",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { filename: "drawing.pdf" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, handler: "uploadToBucket" });
    expect(legacyPublicFormUpload).not.toHaveBeenCalled();
  });

  it("sends a user-role session with the old quote-request shape to the limited uploader", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/storage/uploads/upload?path=quote-requests/drawing.pdf&upsert=1",
      headers: { authorization: `Bearer ${validAccessToken}` },
      payload: { filename: "drawing.pdf" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true, handler: "legacyPublicFormUpload" });
    expect(uploadToBucket).not.toHaveBeenCalled();
  });

  it("keeps the old shape session-gated when the quote-requests form is not enabled on this site", async () => {
    process.env.PUBLIC_UPLOAD_FORMS = "";
    try {
      const res = await app.inject({
        method: "POST",
        url: "/storage/uploads/upload?path=quote-requests/drawing.pdf&upsert=1",
        payload: { filename: "drawing.pdf" },
      });
      expect(res.statusCode).toBe(401);
      expectNoControllersCalled();
    } finally {
      process.env.PUBLIC_UPLOAD_FORMS = "quote-requests";
    }
  });
});

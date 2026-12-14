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

mock.module("../../plugins/sentry", () => ({ setSentryUserContext: mock() }));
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
  expect(publicServe).not.toHaveBeenCalled();
  expect(uploadToBucket).not.toHaveBeenCalled();
  expect(signPut).not.toHaveBeenCalled();
  expect(signMultipart).not.toHaveBeenCalled();
}

describe("storage router auth regression", () => {
  let app: FastifyInstance;
  let validAccessToken: string;
  let purposeToken: string;

  beforeAll(async () => {
    const { registerStorage } = await import("./router");

    app = Fastify({ logger: false });
    await app.register(fastifyJwt, {
      secret: randomBytes(32).toString("hex"),
    });
    await app.register(registerStorage);
    await app.ready();

    validAccessToken = app.jwt.sign({
      sub: "user-123",
      email: "user@example.com",
      role: "user",
    });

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
  });

  afterAll(async () => {
    await app.close();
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

    it(`accepts valid access token on POST ${endpoint.url} and invokes ${endpoint.name}`, async () => {
      const res = await app.inject({
        method: "POST",
        url: endpoint.url,
        headers: {
          authorization: `Bearer ${validAccessToken}`,
        },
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
});

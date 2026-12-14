import { describe, expect, it } from "bun:test";
import * as path from "node:path";

import { resolveInsideRoot, safeUploadTarget } from "./upload-path";

describe("generic upload target", () => {
  it("keeps ordinary panel paths", () => {
    expect(safeUploadTarget("uploads", "products/logo.png")).toEqual({ folder: "products", name: "logo.png" });
    expect(safeUploadTarget("uploads", "/uploads/site-settings/a_b-1.webp")).toEqual({ folder: "site-settings", name: "a_b-1.webp" });
    expect(safeUploadTarget("media", "Teknik Çizim.pdf")).toEqual({ folder: "media", name: "Teknik_izim.pdf" });
  });

  for (const raw of [
    "../x.ts",
    "../../../packages/shared-backend/x.ts",
    "quote-requests/../../x.ts",
    "a/./b.png",
    "a//../b.png",
    "a\\..\\b.png",
    "a/b\u0000.png",
    "..",
    "a/..",
    "kat alog/x.png",
  ]) {
    it(`rejects ${JSON.stringify(raw)}`, () => {
      expect(safeUploadTarget("uploads", raw)).toBeNull();
    });
  }

  it("rejects unsafe bucket names", () => {
    for (const bucket of ["..", ".", "a/b", "", "up loads"]) expect(safeUploadTarget(bucket, "x.png")).toBeNull();
  });
});

describe("local storage root containment", () => {
  const root = "/var/www/site/backend/uploads";

  it("resolves paths inside the root", () => {
    expect(resolveInsideRoot(root, "quote-requests/a.pdf")).toBe(path.join(root, "quote-requests/a.pdf"));
    expect(resolveInsideRoot(root, ".")).toBe(root);
  });

  for (const rel of ["../../../packages/shared-backend/x.ts", "/root/.ssh/authorized_keys", "a/../../x", "../uploads-evil/x"]) {
    it(`refuses ${rel} with 400`, () => {
      expect(() => resolveInsideRoot(root, rel)).toThrow(expect.objectContaining({ message: "invalid_storage_path", statusCode: 400 }));
    });
  }
});

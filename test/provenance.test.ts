import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { VerifyOptions } from "sigstore";
import pkg from "../package.json" with { type: "json" };
import { verifyRelease } from "../scripts/verify-release.mjs";

const verify = vi.hoisted(() =>
  vi.fn<(bundle: unknown, options: VerifyOptions) => Promise<void>>(),
);
vi.mock("sigstore", () => ({ verify }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const artifact = Buffer.from("tested package");
const digest = createHash("sha512").update(artifact).digest();
const commit = "d".repeat(40);
const workflow = {
  repository: "https://github.com/jvm/raindrop-cli",
  path: ".github/workflows/release.yml",
  ref: `refs/tags/v${pkg.version}`,
};
const tarball = `https://registry.npmjs.org/${pkg.name}/-/raindrop-cli-${pkg.version}.tgz`;
function registry(change = "") {
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://slsa.dev/provenance/v1",
    subject: [
      {
        name: `pkg:npm/%40mocito/raindrop-cli@${change === "version" ? "different" : pkg.version}`,
        digest: { sha512: change === "digest" ? "wrong" : digest.toString("hex") },
      },
    ],
    predicate: {
      buildDefinition: {
        buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
        externalParameters: {
          workflow: { ...workflow, ...(change === "ref" ? { ref: "refs/heads/main" } : {}) },
        },
        resolvedDependencies: [
          {
            uri: change === "source" ? "other" : `git+${workflow.repository}@${workflow.ref}`,
            digest: { gitCommit: commit },
          },
        ],
      },
    },
  };
  const bundle = {
    dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString("base64") },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ dist: { tarball, integrity: `sha512-${digest.toString("base64")}` } }),
      )
      .mockResolvedValueOnce(new Response(change === "bytes" ? "changed" : artifact))
      .mockResolvedValueOnce(
        Response.json({ attestations: [{ predicateType: statement.predicateType, bundle }] }),
      ),
  );
}

it("binds the signature verifier to the exact release workflow identity and issuer", async () => {
  registry();
  await expect(verifyRelease(artifact, commit)).resolves.toBe(tarball);
  expect(globalThis.fetch).toHaveBeenCalledWith(
    `https://registry.npmjs.org/-/npm/v1/attestations/@mocito%2fraindrop-cli@${pkg.version}`,
    expect.objectContaining({ redirect: "error" }),
  );
  const options = verify.mock.calls[0]?.[1];
  expect(options).toMatchObject({
    certificateIssuer: "https://token.actions.githubusercontent.com",
    ctLogThreshold: 1,
    tlogThreshold: 1,
  });
  const identity = `${workflow.repository}/${workflow.path}@${workflow.ref}`;
  const matcher = new RegExp(String(options?.certificateIdentityURI));
  expect(matcher.test(identity)).toBe(true);
  expect(matcher.test(identity + "0")).toBe(false);
  expect(matcher.test(identity.replace(".yml", "-yml"))).toBe(false);
});
it.each(["bytes", "version", "digest", "ref", "source", "commit", "signature"])(
  "rejects mismatched %s",
  async (change) => {
    registry(change);
    if (change === "signature") verify.mockRejectedValueOnce(new Error("invalid signature"));
    await expect(
      verifyRelease(artifact, change === "commit" ? "f".repeat(40) : commit),
    ).rejects.toThrow();
  },
);

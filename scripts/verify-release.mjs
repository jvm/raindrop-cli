import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { env, argv } from "node:process";
import { Buffer } from "node:buffer";
import { pathToFileURL } from "node:url";
import { verify } from "sigstore";
import pkg from "../package.json" with { type: "json" };

// The registry can take a short time to expose the new version and attestations.
async function registryResponse(url) {
  for (let attempt = 0; ; attempt++) {
    const response = await globalThis.fetch(url, {
      signal: globalThis.AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (response.ok) return response;
    if (response.status !== 404 || attempt >= 5)
      throw new Error(`npm registry HTTP ${response.status}`);
    await delay(5000);
  }
}

export async function verifyRelease(tarball, commit) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  const digest = createHash("sha512").update(tarball).digest();
  const registry = "https://registry.npmjs.org";
  const { dist } = await (await registryResponse(`${registry}/${pkg.name}/${pkg.version}`)).json();
  assert.equal(dist.integrity, `sha512-${digest.toString("base64")}`);
  assert.equal(dist.tarball, `${registry}/${pkg.name}/-/raindrop-cli-${pkg.version}.tgz`);
  const published = await registryResponse(dist.tarball);
  let size = 0;
  const hash = createHash("sha512");
  for await (const chunk of published.body) {
    size += chunk.length;
    assert(size <= tarball.length, "Oversize registry tarball");
    hash.update(chunk);
  }
  assert(hash.digest().equals(digest), "Registry tarball mismatch");
  const name = pkg.name.replaceAll("/", "%2f");
  const { attestations } = await (
    await registryResponse(`${registry}/-/npm/v1/attestations/${name}@${pkg.version}`)
  ).json();
  const provenance = attestations.find((a) => a.predicateType === "https://slsa.dev/provenance/v1");
  assert(provenance, "Missing npm SLSA provenance");
  const repository = "https://github.com/jvm/raindrop-cli";
  const path = ".github/workflows/release.yml";
  const ref = `refs/tags/v${pkg.version}`;
  const identity = `${repository}/${path}@${ref}`;
  await verify(provenance.bundle, {
    certificateIssuer: "https://token.actions.githubusercontent.com",
    certificateIdentityURI: `^${identity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
    ctLogThreshold: 1,
    tlogThreshold: 1,
  });
  const statement = JSON.parse(
    Buffer.from(provenance.bundle.dsseEnvelope.payload, "base64").toString(),
  );
  assert.equal(statement._type, "https://in-toto.io/Statement/v1");
  assert.equal(statement.predicateType, provenance.predicateType);
  assert(
    statement.subject.some(
      (s) =>
        s.name === `pkg:npm/${pkg.name.replaceAll("@", "%40")}@${pkg.version}` &&
        s.digest.sha512 === digest.toString("hex"),
    ),
    "Provenance artifact mismatch",
  );
  const build = statement.predicate.buildDefinition;
  assert.equal(
    build.buildType,
    "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
  );
  const workflow = build.externalParameters.workflow;
  assert.equal(workflow.repository, repository);
  assert.equal(workflow.path, path);
  assert.equal(workflow.ref, ref);
  assert(
    build.resolvedDependencies.some(
      (d) => d.uri === `git+${repository}@${ref}` && d.digest.gitCommit === commit,
    ),
    "Release commit mismatch",
  );
  return dist.tarball;
}

// Generate the release attachment from the verified artifact, never a stale
// version or a second local pack. The tap updates independently from npm.
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  const tarball = await readFile(argv[2]);
  const url = await verifyRelease(tarball, env.GITHUB_SHA);
  const template = await readFile("formula/raindrop-cli.rb.in", "utf8");
  await writeFile(
    "formula/raindrop-cli.rb",
    template
      .replace("@TARBALL@", url)
      .replace("@SHA256@", createHash("sha256").update(tarball).digest("hex")),
  );
}

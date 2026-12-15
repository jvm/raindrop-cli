import { ApiClient } from "../../src/core/client.js";

if (!process.env.RAINDROP_ACCESS_TOKEN) {
  console.error("Set RAINDROP_ACCESS_TOKEN to run live smoke tests.");
  process.exit(2);
}

try {
  const data = (await new ApiClient().request({
    method: "GET",
    path: "/user",
    operationName: "smoke",
    retryable: false,
  })) as { result?: boolean; user?: { _id?: number } };
  if (data.result !== true || !Number.isSafeInteger(data.user?._id)) throw new Error();
  process.stdout.write("Smoke passed\n");
} catch {
  process.stderr.write("Smoke failed\n");
  process.exitCode = 1;
}

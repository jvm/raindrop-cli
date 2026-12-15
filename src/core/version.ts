import { readFileSync } from "./safe-io.js";

export const version = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version as string;

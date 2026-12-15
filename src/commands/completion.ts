import { Command } from "commander";
import { completionScript } from "../core/completion.js";
import { validateEnum } from "../core/validators.js";
import { withErrors } from "./shared.js";

export function registerCompletion(program: Command): void {
  program
    .command("completion")
    .argument("<shell>")
    .action(
      withErrors(async (shell, _opts, _cmd) => {
        const sh = validateEnum(
          shell,
          ["bash", "zsh", "fish", "powershell"],
          "shell",
          "raindrop completion bash",
        );
        const script = completionScript(program, sh);
        process.stdout.write(script.endsWith("\n") ? script : `${script}\n`);
      }),
    );
}

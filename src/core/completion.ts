import type { Command } from "commander";
import { commandPaths, walkCommands } from "./interface.js";

// Only static command and flag names enter the generated scripts. Never
// interpolate profile names, arguments or other data from the invocation.
export function completionScript(program: Command, shell: string): string {
  const commands = [...walkCommands(program)];
  const flags = (cmd: Command) => cmd.options.flatMap((o) => (o.long ? [o.long] : []));
  const global = [...flags(program), "--help"];
  const entries = commands.flatMap((cmd) =>
    commandPaths(cmd).map((path) => ({
      path: path.replaceAll(".", " "),
      words: [
        ...cmd.commands.flatMap((c) => [c.name(), ...c.aliases()]),
        ...new Set([...flags(cmd), ...global]),
      ].join(" "),
    })),
  );
  if (shell === "fish") {
    return entries
      .map(({ path, words }) => {
        const count = path ? path.split(" ").length : 0;
        const condition = count
          ? `test (string join " " (commandline -opc)[2..${count + 1}]) = "${path}"; and test (count (commandline -opc)) -eq ${count + 1}`
          : "test (count (commandline -opc)) -eq 1";
        return `complete -c raindrop -f -n '${condition}' -a '${words}'`;
      })
      .join("\n");
  }
  if (shell === "powershell") {
    return `Register-ArgumentCompleter -Native -CommandName raindrop -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $parts = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.EndOffset -le ($cursorPosition - $wordToComplete.Length) })
  $path = ($parts | ForEach-Object { $_.Extent.Text }) -join ' '
  $choices = switch ($path) {
${entries.map(({ path, words }) => `    '${path}' { '${words}' }`).join("\n")}
  }
  if ($choices) { $choices.Split(' ') | Where-Object { $_.StartsWith($wordToComplete) } }
}`;
  }
  const cases = entries
    .map(({ path, words }) => `    '${path}') candidates='${words}' ;;`)
    .join("\n");
  if (shell === "zsh")
    return `#compdef raindrop
_raindrop_complete() {
  local path="" candidates=""
  if (( CURRENT > 2 )); then path="\${(j: :)words[2,CURRENT-1]}"; fi
  case "$path" in
${cases}
  esac
  compadd -- \${=candidates}
}
compdef _raindrop_complete raindrop`;
  return `_raindrop_complete() {
  local path="\${COMP_WORDS[*]:1:COMP_CWORD-1}" candidates="" match
  case "$path" in
${cases}
  esac
  COMPREPLY=()
  while IFS= read -r match; do COMPREPLY+=("$match"); done < <(compgen -W "$candidates" -- "\${COMP_WORDS[COMP_CWORD]}")
}
complete -F _raindrop_complete raindrop`;
}

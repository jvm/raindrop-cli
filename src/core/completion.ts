import type { Command } from "commander";
import { commandPaths, walkCommands } from "./interface.js";

// Only static command and flag names enter the generated scripts. Never
// interpolate profile names, arguments or other data from the invocation.
export function completionScript(program: Command, shell: string): string {
  const commands = [...walkCommands(program)];
  const flags = (cmd: Command) => cmd.options.flatMap((o) => (o.long ? [o.long] : []));
  const global = [...flags(program), "--help"];
  // Match exact (command, token) pairs. Values that look like subcommands
  // must be consumed, and the same flag can have different arity by command.
  const transitions = new Map<string, string>();
  const valueFlags = (cmd: Command) =>
    cmd.options
      .filter((opt) => opt.required)
      .flatMap((opt) => [opt.long, opt.short])
      .filter((flag): flag is string => !!flag);
  const globalValues = valueFlags(program);
  const entries = commands.flatMap((cmd) => {
    const children = cmd.commands.flatMap((c) => [c.name(), ...c.aliases()]);
    const words = [...children, ...new Set([...flags(cmd), ...global])].join(" ");
    const values = cmd === program ? [] : valueFlags(cmd);
    return commandPaths(cmd).map((id) => {
      const path = id.replaceAll(".", " ");
      for (const child of children)
        transitions.set(`${path}:${child}`, path ? `${path} ${child}` : child);
      for (const flag of values) transitions.set(`${path}:${flag}`, "");
      return { path, words };
    });
  });
  const steps = [...transitions];
  if (shell === "fish") {
    return `function __raindrop_complete
  set -l cmd ''
  set -l pending 0
  for word in (commandline -opc)[2..-1]
    if test $pending = 1
      set pending 0
      continue
    end
    test "$word" = --; and return
    if contains -- "$word" ${globalValues.join(" ")}
      set pending 1
      continue
    end
    switch "$cmd:$word"
${steps.map(([key, next]) => `      case '${key}'\n        set ${next ? `cmd '${next}'` : "pending 1"}`).join("\n")}
    end
  end
  test $pending = 0; or return
  switch "$cmd"
${entries.map(({ path, words }) => `    case '${path}'\n      string split ' ' -- '${words}'`).join("\n")}
  end
end
complete -c raindrop -f -a '(__raindrop_complete)'`;
  }
  if (shell === "powershell") {
    return `Register-ArgumentCompleter -Native -CommandName raindrop -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $parts = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.EndOffset -le ($cursorPosition - $wordToComplete.Length) })
  $cmd = ''
  $pending = $false
  foreach ($part in $parts) {
    if ($pending) { $pending = $false; continue }
    if ($part.Extent.Text -eq '--') { return }
    if ($part.Extent.Text -cin '${globalValues.join("', '")}') { $pending = $true; continue }
    switch -CaseSensitive ($cmd + ':' + $part.Extent.Text) {
${steps.map(([key, next]) => `      '${key}' { ${next ? `$cmd = '${next}'` : "$pending = $true"} }`).join("\n")}
    }
  }
  if ($pending) { return }
  $choices = switch ($cmd) {
${entries.map(({ path, words }) => `    '${path}' { '${words}' }`).join("\n")}
  }
  if ($choices) { $choices.Split(' ') | Where-Object { $_.StartsWith($wordToComplete) } }
}`;
  }
  const tokens =
    shell === "zsh" ? '"${words[@]:1:$((CURRENT-2))}"' : '"${COMP_WORDS[@]:1:COMP_CWORD-1}"';
  const lookup = `  local cmd="" candidates="" word pending=0
  for word in ${tokens}; do
    if (( pending )); then
      ${shell === "bash" ? '[[ "$word" == "=" ]] && continue\n      ' : ""}pending=0
      continue
    fi
    [[ "$word" == "--" ]] && return
    case "$word" in
      ${globalValues.join("|")}) pending=1; continue ;;
    esac
    case "$cmd:$word" in
${steps.map(([key, next]) => `      '${key}') ${next ? `cmd='${next}'` : "pending=1"} ;;`).join("\n")}
    esac
  done
  (( pending )) && return
  case "$cmd" in
${entries.map(({ path, words }) => `    '${path}') candidates='${words}' ;;`).join("\n")}
  esac`;
  if (shell === "zsh")
    return `#compdef raindrop
_raindrop_complete() {
${lookup}
  compadd -- \${=candidates}
}
compdef _raindrop_complete raindrop`;
  return `_raindrop_complete() {
  local match
  COMPREPLY=()
${lookup}
  while IFS= read -r match; do COMPREPLY+=("$match"); done < <(compgen -W "$candidates" -- "\${COMP_WORDS[COMP_CWORD]}")
}
complete -F _raindrop_complete raindrop`;
}

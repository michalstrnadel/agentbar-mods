// What a tool call can reach, said in a few words: `deletes`, `outside repo`,
// `network`, `secrets`. A port of AgentBar's BlastRadius.swift (and the parts of
// RuleEngine.swift it reads), kept line for line where it can be, so the chips here
// and the chips on the island say the same thing about the same command.
// https://github.com/michalstrnadel/AgentBar/blob/main/Sources/AgentBar/BlastRadius.swift
//
// Display only. Nothing here answers anything: a chip too many costs a glance, a
// chip too few is a yes nobody weighed, so where in doubt it says more.
//
// Pure: no `$`, no clock, no disk. The home directory is passed in.

// ---- Severity and kinds ------------------------------------------------------

export const LOW = 0;
export const MEDIUM = 1;
export const HIGH = 2;
export const SEVERITY_NAMES = ["low", "medium", "high"];

// Declaration order is display order among chips of one severity.
export const KINDS = [
  "privileged", "deletes", "discards", "publishes", "pipesToShell", "network",
  "agentConfig", "secrets", "system", "outsideRepo", "inlineCode",
  "processes", "machineSettings", "permissions", "substitution",
  "truncated", "invisible",
];

export const DEFAULT_LABEL = {
  privileged: "sudo", deletes: "deletes", discards: "discards changes",
  publishes: "publishes", pipesToShell: "pipes into a shell", network: "network",
  agentConfig: "agent config", secrets: "secrets", system: "system files",
  outsideRepo: "outside repo", inlineCode: "inline code", processes: "kills processes",
  machineSettings: "macOS settings", permissions: "permissions",
  substitution: "substitution", truncated: "cut off", invisible: "hidden characters",
};

export const DEFAULT_SEVERITY = {
  privileged: HIGH, deletes: MEDIUM, discards: HIGH, publishes: MEDIUM,
  pipesToShell: HIGH, network: MEDIUM, agentConfig: HIGH, secrets: HIGH,
  system: MEDIUM, outsideRepo: MEDIUM, inlineCode: MEDIUM, processes: MEDIUM,
  machineSettings: MEDIUM, permissions: MEDIUM, substitution: MEDIUM,
  truncated: HIGH, invisible: HIGH,
};

export const chip = (kind, label, severity) => ({
  kind,
  label: label ?? DEFAULT_LABEL[kind],
  severity: severity ?? DEFAULT_SEVERITY[kind],
});

/** The highest severity among `chips`, LOW when there are none. */
export const severityOf = (chips) => chips.reduce((m, c) => Math.max(m, c.severity), LOW);

// ---- Tables (BlastRadius.swift) ------------------------------------------------

/** Tools whose whole job is to reach off the machine. */
export const NETWORK_TOOLS = new Set(["WebFetch", "WebSearch"]);
const PRIVILEGED = new Set(["sudo", "doas", "su", "pkexec", "run0"]);
/** Words that run the command after them: stepped over, not judged. */
const PASS_THROUGH = new Set(["command", "env", "time", "nice", "nohup",
  "timeout", "stdbuf", "caffeinate", "exec"]);
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh"]);
const NETWORK_COMMANDS = new Set(["curl", "wget", "nc", "ncat", "netcat", "ngrok",
  "ssh", "scp", "rsync", "sftp", "ftp", "telnet"]);
const PROCESS_COMMANDS = new Set(["kill", "killall", "pkill", "shutdown", "reboot", "halt"]);
const SETTINGS_COMMANDS = new Set(["launchctl", "defaults", "crontab", "systemsetup",
  "diskutil", "csrutil", "security", "codesign", "spctl", "xattr", "pmset", "networksetup"]);
const INLINE_FLAGS = {
  sh: ["-c"], bash: ["-c"], zsh: ["-c"],
  python: ["-c"], python3: ["-c"], node: ["-e", "--eval", "-p", "--print"],
  perl: ["-e", "-E"], ruby: ["-e"], php: ["-r"],
};
const DISCARDING_GIT = new Set(["clean", "reset", "checkout", "restore", "stash", "rm"]);
const HISTORY_GIT = new Set(["rebase", "filter-branch", "update-ref", "reflog", "gc", "prune"]);
const PUBLISHERS = new Set(["npm", "pnpm", "yarn", "cargo", "twine", "gem", "pod"]);

// RuleEngine.refusedPaths; its first group (up to "/.ssh/") is how permission
// itself is configured: an agent editing these edits its own leash.
const REFUSED_PATHS = [
  "/.agentbar/", "/.claude/", "/.claude-", "/.codex/", "/.copilot/", "/.cursor/",
  "/.gemini/", "/.qwen/", "/.config/opencode/", "/.git/hooks", "/.git/config",
  "/.ssh/", "/.aws/", "/.gnupg/", "/.netrc", "/.npmrc", "/.pypirc",
  "/etc/", "/dev/", "/System/", "/Library/LaunchAgents", "/Library/LaunchDaemons",
  "authorized_keys", "id_rsa", "id_ed25519", ".pem", ".p12", ".keychain",
  "credentials", ".env",
];
export const AGENT_CONFIG_PATHS = REFUSED_PATHS.slice(0, REFUSED_PATHS.indexOf("/.ssh/"));
const SECRET_PATHS = ["/.ssh/", "/.aws/", "/.gnupg/", "/.netrc", "/.npmrc", "/.pypirc",
  "authorized_keys", "id_rsa", "id_ed25519", ".pem", ".p12",
  ".keychain", "credentials", "/.env", ".env."];
const SYSTEM_PATHS = ["/etc/", "/private/etc/", "/System/", "/Library/"];
/** Where reaching outside the project is routine: temp space and device sinks. */
const SCRATCH_PATHS = ["/tmp/", "/private/tmp/", "/var/folders/", "/dev/null",
  "/dev/stdout", "/dev/stderr"];

// RuleEngine.refusedArguments: flags that turn a tool into a different kind of act.
const REFUSED_ARGUMENTS = {
  rm: ["-r", "-rf", "-fr", "-R", "-f", "--recursive", "--force", "-drf"],
  git: ["--force", "-f", "--force-with-lease", "--hard",
    "-O", "--open-files-in-pager", "--ext-diff", "--textconv",
    "--upload-pack", "--receive-pack", "--exec", "--exec-path", "--config-env"],
  chmod: ["777", "666", "+s", "-R", "--recursive", "a+w"],
  mv: ["-f", "--force"],
  cp: ["-f", "--force"],
  npm: ["--force", "-f"],
  brew: ["--force", "-f"],
  find: ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprintf", "-fls"],
  python: ["-c"], python3: ["-c"], node: ["-e", "--eval", "-p", "--print"],
  perl: ["-e", "-E"], ruby: ["-e"], php: ["-r"], deno: ["eval"],
};

/** RuleEngine.maxCommandLength: AgentBar's hook cuts a command here. */
export const MAX_COMMAND_LENGTH = 2000;

// ---- RuleEngine helpers ------------------------------------------------------------

/** A token worth checking as a path. `.` and `..` are places with no separator. */
export const looksLikePath = (w) =>
  w.startsWith("/") || w.startsWith("~") || w.includes("/") || w === "." || w === "..";

/** NSString.standardizingPath for an absolute path: `.`, `..` and `//` folded. */
export const standardize = (p) => {
  const out = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { out.pop(); continue; }
    out.push(part);
  }
  return "/" + out.join("/");
};

export const absolute = (path, cwd, home) => {
  let p = path;
  if (p.startsWith("~")) p = (home || "") + p.slice(1);
  if (!p.startsWith("/")) p = cwd + "/" + p;
  return standardize(p);
};

/** Whether `path` is `base` or below it, compared component by component. */
export const isInside = (path, base) => {
  const p = path.split("/").filter(Boolean);
  const b = base.split("/").filter(Boolean);
  return p.length >= b.length && b.every((x, i) => p[i] === x);
};

/** A chmod mode that hands out rights: setuid/setgid/sticky, or write for everybody. */
export const refusedMode = (mode) => {
  if (mode.length > 0 && mode.length <= 4 && /^[0-7]+$/.test(mode)) {
    const digits = [...mode].map(Number);
    if (digits.length === 4 && digits[0] !== 0) return true;
    return (digits[digits.length - 1] & 2) !== 0;
  }
  for (const clause of mode.split(",")) {
    if (!clause) continue;
    const who = clause.match(/^[ugoa]*/)[0];
    const rest = clause.slice(who.length);
    const op = rest[0];
    if (op !== "+" && op !== "=") continue;
    const perms = rest.slice(1);
    if (perms.includes("s") || perms.includes("t")) return true;
    if (perms.includes("w") && (who === "" || who.includes("o") || who.includes("a"))) return true;
  }
  return false;
};

/** A refused flag in a spelling the table does not list (`-Rf`, `--rec`), or null. */
export const refusedSpelling = (name, words) => {
  const refused = REFUSED_ARGUMENTS[name] || [];
  const letters = new Set(refused
    .filter((f) => [...f].length === 2 && f.startsWith("-") && f !== "--")
    .map((f) => f[1]));
  const long = refused.filter((f) => f.startsWith("--"));
  for (const word of words) {
    if (word.startsWith("--")) {
      const flag = word.split("=")[0];
      if (flag.length > 2 && long.some((l) => l.startsWith(flag))) return word;
    } else if (word.startsWith("-") && [...word].length > 2 &&
               [...word.slice(1)].some((ch) => letters.has(ch))) {
      return word;
    }
  }
  if (name !== "chmod") return null;
  for (const word of words) if (!word.startsWith("-") && refusedMode(word)) return word;
  return null;
};

// ---- Small helpers ---------------------------------------------------------------

/** NSString.lastPathComponent. */
const lastPathComponent = (w) => {
  const trimmed = w.replace(/\/+$/, "");
  if (trimmed === "") return w.startsWith("/") ? "/" : "";
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
};

/** The first word that is not an option, stepping over git's `-C dir` and `-c k=v`. */
export const subcommand = (args) => {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "-C" || a === "-c") { i += 2; continue; }
    if (!a.startsWith("-")) return a;
    i += 1;
  }
  return "";
};

/** One chip per kind, keeping the most severe; most severe first, then kind order. */
export const ordered = (chips) => {
  const best = new Map();
  for (const c of chips) {
    const had = best.get(c.kind);
    if (!had || had.severity < c.severity) best.set(c.kind, c);
  }
  return [...best.values()].sort((a, b) =>
    a.severity !== b.severity ? b.severity - a.severity : KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
};

// ---- The tokenizer -----------------------------------------------------------------

/**
 * The line cut into commands at `|`, `||`, `&&`, `;`, `&` and line breaks outside
 * quotes, each command cut into unquoted words. A redirect's target becomes a word
 * of its own, so it is judged as a path like any other.
 */
export const split = (line) => {
  const segments = [];
  let words = [], word = "", inWord = false, open = null;
  const endWord = () => { if (inWord) { words.push(word); word = ""; inWord = false; } };
  const endSegment = (joiner) => {
    endWord();
    if (words.length) segments.push({ words, joiner });
    words = [];
  };
  const chars = Array.from(String(line));
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (open !== null) {
      if (ch === open) open = null; else word += ch;
    } else if (ch === "'" || ch === "\"") {
      open = ch; inWord = true;
    } else if (ch === " " || ch === "\t") {
      endWord();
    } else if (ch === "\n" || ch === "\r" || ch === ";") {
      endSegment(";");
    } else if (ch === "|" || ch === "&") {
      const doubled = i + 1 < chars.length && chars[i + 1] === ch;
      if (ch === "&" && i > 0 && (chars[i - 1] === ">" || (i + 1 < chars.length && chars[i + 1] === ">"))) {
        // `2>&1`, `&>file`: a redirect, not a joiner.
        word += ch; inWord = true;
      } else {
        endSegment(doubled ? ch + ch : ch);
        if (doubled) i += 1;
      }
    } else if (ch === ">" || ch === "<") {
      // `2>err.log`, `>>out`, `> file`: the descriptor stays behind, the target
      // starts a word of its own.
      if (inWord && /^\d*$/.test(word)) { word = ""; inWord = false; }
      endWord();
      while (i + 1 < chars.length && (chars[i + 1] === ">" || chars[i + 1] === "&")) i += 1;
    } else {
      word += ch; inWord = true;
    }
    i += 1;
  }
  endSegment("");
  return segments.filter((s) => s.words.length > 0);
};

// ---- Paths -------------------------------------------------------------------------

export const pathChips = (path, cwd, home) => {
  const base = cwd ? cwd : "/";
  const full = absolute(path, base, home);
  const found = [];
  const hit = AGENT_CONFIG_PATHS.find((p) => full.includes(p));
  if (hit) found.push(chip("agentConfig", hit === "/.git/hooks" || hit === "/.git/config" ? "git config" : "agent config"));
  if (SECRET_PATHS.some((p) => full.includes(p))) found.push(chip("secrets"));
  if (SYSTEM_PATHS.some((p) => full.startsWith(p)) ||
      full.includes("/Library/LaunchAgents") || full.includes("/Library/LaunchDaemons")) {
    found.push(chip("system"));
  }
  if (cwd && !isInside(full, cwd) && !SCRATCH_PATHS.some((p) => full.startsWith(p))) {
    found.push(chip("outsideRepo"));
  }
  return found;
};

// ---- Commands ----------------------------------------------------------------------

/** One command of a line: its head word decides most of it, its paths the rest. */
const segmentChips = (words, afterPipe, cwd, home) => {
  const found = [];
  let rest = words.slice();
  // Assignments and wrappers sit in front of the command the line is about.
  while (rest.length) {
    const w = rest[0];
    if (w.includes("=") && !w.startsWith("-") && !w.startsWith("/") && w.indexOf("=") > 0) {
      rest = rest.slice(1); continue;
    }
    const n = lastPathComponent(w);
    if (PRIVILEGED.has(n)) {
      found.push(chip("privileged", n));
      rest = rest.slice(1);
      while (rest.length && rest[0].startsWith("-")) rest = rest.slice(1);
      continue;
    }
    if (PASS_THROUGH.has(n)) {
      rest = rest.slice(1);
      while (rest.length && rest[0].startsWith("-")) rest = rest.slice(1);
      continue;
    }
    break;
  }
  if (!rest.length) return found;
  const name = lastPathComponent(rest[0]);
  const args = rest.slice(1);
  const sub = subcommand(args);
  const flags = new Set(args.filter((a) => a.startsWith("-")));
  const has = (...fs) => fs.some((f) => flags.has(f));
  const refusedFlag = refusedSpelling(name, args) !== null ||
    (REFUSED_ARGUMENTS[name] || []).some((f) => args.includes(f));

  if (SHELLS.has(name) && afterPipe) found.push(chip("pipesToShell"));

  if (["rm", "rmdir", "unlink", "shred", "srm"].includes(name)) {
    found.push(refusedFlag || name === "shred" ? chip("deletes", "deletes", HIGH) : chip("deletes"));
  } else if (["dd", "mkfs", "truncate"].includes(name)) {
    found.push(chip("deletes", "overwrites", HIGH));
  } else if (name === "find" && has("-delete")) {
    found.push(chip("deletes", "deletes", HIGH));
  } else if (name === "find" && has("-exec", "-execdir", "-ok", "-okdir")) {
    found.push(chip("inlineCode", "find -exec"));
  } else if (name === "git") {
    if (sub === "push") {
      const forced = has("--force", "-f", "--force-with-lease", "--mirror", "--delete", "-d");
      found.push(forced ? chip("discards", "force push", HIGH) : chip("publishes", "git push"));
    } else if (DISCARDING_GIT.has(sub) || flags.has("--hard")) {
      found.push(chip("discards", "discards changes", HIGH));
    } else if (HISTORY_GIT.has(sub)) {
      found.push(chip("discards", "rewrites history"));
    } else if (["clone", "fetch", "pull"].includes(sub)) {
      found.push(chip("network"));
    }
  } else if (name === "gh" && ["release", "repo", "secret", "auth", "ssh-key", "api"].includes(sub)) {
    found.push(chip("publishes", `gh ${sub}`, sub === "secret" || sub === "auth" ? HIGH : MEDIUM));
  } else if (PUBLISHERS.has(name) && ["publish", "unpublish", "push"].includes(sub)) {
    found.push(chip("publishes", `${name} ${sub}`, HIGH));
  } else if (name === "docker" && sub === "push") {
    found.push(chip("publishes", "docker push", HIGH));
  } else if (name === "kubectl" && ["delete", "apply", "drain", "exec"].includes(sub)) {
    found.push(chip("publishes", `kubectl ${sub}`, HIGH));
  } else if (name === "chmod" && (args.some(refusedMode) || flags.has("-R"))) {
    found.push(chip("permissions"));
  } else if (name === "chown" || name === "chgrp") {
    found.push(chip("permissions"));
  }

  if (NETWORK_COMMANDS.has(name)) found.push(chip("network"));
  if (PROCESS_COMMANDS.has(name)) found.push(chip("processes"));
  if (SETTINGS_COMMANDS.has(name)) found.push(chip("machineSettings"));
  const inline = (INLINE_FLAGS[name] || []).filter((f) => flags.has(f)).sort()[0];
  if (inline) found.push(chip("inlineCode", `${name} ${inline}`));
  else if (name === "eval" || name === "osascript") found.push(chip("inlineCode", name));

  for (const word of args) {
    if (word.startsWith("-")) continue;
    if (looksLikePath(word)) found.push(...pathChips(word, cwd, home));
    // `cat .env` names a credential in the working folder without a slash (AgentBar 1.68.2).
    else if (isSecretName(word)) found.push(chip("secrets"));
  }
  return found;
};

/** A bare file name that names a credential: `.env`, `id_rsa`, `server.pem`, `credentials.json`. */
export const isSecretName = (word) => {
  if (!word || word.includes("=") || !(word.includes(".") || word.startsWith("id_"))) return false;
  const probe = "/" + word;
  return SECRET_PATHS.some((p) => probe.includes(p));
};

export const commandChips = (command, cwd, home) => {
  const found = [];
  if (command.includes("$(") || command.includes("`")) found.push(chip("substitution"));
  const segments = split(command);
  segments.forEach((segment, index) => {
    const afterPipe = index > 0 && segments[index - 1].joiner === "|";
    found.push(...segmentChips(segment.words, afterPipe, cwd, home));
  });
  return found;
};

// ---- A tool call ---------------------------------------------------------------------

// DecisionLedger.filePath: the other spellings of "the file this call names".
const PATH_KEYS = ["file_path", "notebook_path", "path", "filePath"];
// The tools whose ask is a question or a plan, never a reach (`.question`, `.plan`).
const NO_REACH_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);
const SHELL_TOOLS = new Set(["Bash"]);

/**
 * Characters a terminal draws as nothing: zero-width spaces and joiners, the
 * bidirectional controls, the byte-order mark. AgentBar's `invisible` chip is for
 * a BOM its JSON reader drops; a terminal hides all of these, so all of them count.
 */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/;

export const hasInvisible = (value, depth = 0) => {
  if (typeof value === "string") return INVISIBLE.test(value);
  if (depth > 4 || !value || typeof value !== "object") return false;
  const vals = Array.isArray(value) ? value.slice(0, 64) : Object.values(value).slice(0, 64);
  return vals.some((v) => hasInvisible(v, depth + 1));
};

export const filePathOf = (input) => {
  if (!input || typeof input !== "object") return null;
  for (const k of PATH_KEYS) {
    const v = input[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
};

/**
 * Every reach a tool call has, most severe first, each kind once.
 * `cwd` is the session's directory; empty, nothing is called outside it.
 * `maxCommandLength`: a command this long was cut before it got here (AgentBar's
 * hook cuts at 2,000). A Claude Code mod sees the whole command: pass Infinity.
 */
export const chipsFor = ({ tool, input, cwd = "", home = "", maxCommandLength = MAX_COMMAND_LENGTH }) => {
  const found = [];
  if (hasInvisible(input)) found.push(chip("invisible"));
  if (NO_REACH_TOOLS.has(tool)) return ordered(found);
  if (SHELL_TOOLS.has(tool)) {
    const command = input && typeof input.command === "string" ? input.command : "";
    if (command.length >= maxCommandLength) found.push(chip("truncated"));
    found.push(...commandChips(command, cwd, home));
  } else {
    const path = filePathOf(input);
    if (path) found.push(...pathChips(path, cwd, home));
    if (NETWORK_TOOLS.has(tool)) found.push(chip("network"));
  }
  return ordered(found);
};

// ---- Words (BlastChipsView.swift) ------------------------------------------------------

/** At most this many chips are drawn; the rest are counted. */
export const SHOWN = 5;

/** "deletes, outside repo" for a line with no colour. */
export const plain = (chips) => chips.slice(0, SHOWN).map((c) => c.label).join(", ");

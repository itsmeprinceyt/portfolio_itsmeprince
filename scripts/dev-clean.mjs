import { execFileSync, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const rootNorm = root.replace(/\\/g, "/").toLowerCase();

function parseWindowsProcesses() {
  const psScript = `
    $ErrorActionPreference = 'SilentlyContinue'
    $procs = Get-CimInstance Win32_Process |
      Where-Object { $_.Name -match '^(node|nodejs|bun|deno)(\\.exe)?$' -and $_.CommandLine } |
      Select-Object ProcessId, ParentProcessId, Name, CommandLine
    if ($procs) { $procs | ConvertTo-Json -Compress -Depth 3 }
  `;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    { encoding: "utf8", windowsHide: true }
  ).trim();

  if (!output) return [];
  const parsed = JSON.parse(output);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function parsePosixProcesses() {
  const output = execFileSync("ps", ["-eo", "pid=,ppid=,args="], {
    encoding: "utf8",
  });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, args]) => ({
      ProcessId: Number(pid),
      ParentProcessId: Number(ppid),
      CommandLine: args,
    }));
}

function getAncestorPids(processes) {
  const parentByPid = new Map(
    processes.map((p) => [p.ProcessId, p.ParentProcessId])
  );
  const ancestors = new Set([process.pid]);
  let current = process.ppid;
  while (current && !ancestors.has(current)) {
    ancestors.add(current);
    current = parentByPid.get(current);
  }
  return ancestors;
}

function findProjectNextProcesses(processes) {
  const ancestors = getAncestorPids(processes);
  return processes.filter((proc) => {
    if (ancestors.has(proc.ProcessId)) return false;
    const cmdline = (proc.CommandLine ?? "").replace(/\\/g, "/").toLowerCase();
    const inThisProject = cmdline.includes(rootNorm);
    const isNext = /(^|[\s"'/])next([\s"'/-]|$)/i.test(cmdline);
    return inThisProject && isNext;
  });
}

function killProcessTree(pid) {
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Process may have already exited.
    }
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process may have already exited.
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const processes =
  process.platform === "win32" ? parseWindowsProcesses() : parsePosixProcesses();
const targets = findProjectNextProcesses(processes);

if (targets.length > 0) {
  const pids = [...new Set(targets.map((p) => p.ProcessId))];
  console.log(
    `[dev:clean] Stopping ${pids.length} project process(es): ${pids.join(", ")}`
  );
  for (const pid of pids) {
    killProcessTree(pid);
  }
  await sleep(500);
} else {
  console.log("[dev:clean] No running project processes found.");
}

const nextDir = path.join(root, ".next");
await rm(nextDir, {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 200,
});
console.log("[dev:clean] Removed .next folder.");

console.log("[dev:clean] Starting npm run dev...\n");
const dev = spawn("npm run dev", {
  cwd: root,
  stdio: "inherit",
  shell: true,
});

dev.on("error", (error) => {
  console.error("[dev:clean] Failed to start dev server:", error);
  process.exit(1);
});

dev.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});

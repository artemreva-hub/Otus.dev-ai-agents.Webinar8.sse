import { spawn } from "node:child_process";

const backend = spawn("npx", ["tsx", "watch", "src/index.ts"], {
  stdio: "inherit",
  shell: true,
});

setTimeout(() => {
  const proxy = spawn("npx", ["tsx", "src/proxy.ts"], {
    stdio: "inherit",
    shell: true,
  });

  process.on("SIGINT", () => {
    proxy.kill();
    backend.kill();
    process.exit(0);
  });
}, 2000);

import { execFileSync } from "node:child_process";
import console from "node:console";
import { chmodSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const [directory, openssl = "openssl", ...extra] = process.argv.slice(2);

if (!directory || extra.length) {
  console.error(
    "Usage: node infra/release/local-certificate.mjs <new private directory> [openssl executable]",
  );
  process.exit(1);
}

try {
  const destination = resolve(directory);
  mkdirSync(destination, { mode: 0o700 });
  if (process.platform === "win32") {
    const options = { encoding: "utf8", timeout: 8000, windowsHide: true };
    const principal = execFileSync(
      "whoami.exe",
      ["/user", "/fo", "csv", "/nh"],
      options,
    ).match(/"((?:S-\d+)(?:-\d+)+)"/)?.[1];
    if (!principal) throw new Error("Local principal could not be determined.");
    execFileSync(
      "icacls.exe",
      [destination, "/inheritance:r", "/grant:r", `*${principal}:(OI)(CI)F`],
      options,
    );
  }
  const key = join(destination, "tls-key.pem");
  execFileSync(
    openssl,
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=InvoNext Loopback",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-addext",
      "extendedKeyUsage=serverAuth",
      "-keyout",
      key,
      "-out",
      join(destination, "tls-cert.pem"),
    ],
    { timeout: 20_000, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  chmodSync(key, 0o600);
  console.log("Loopback TLS files created in the dedicated directory.");
} catch {
  console.error(
    "Certificate creation failed. Check OpenSSL and the private output directory.",
  );
  process.exitCode = 1;
}

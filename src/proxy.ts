import http2 from "node:http2";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BACKEND_PORT = process.env.BACKEND_PORT || "3001";
const PROXY_PORT = parseInt(process.env.PROXY_PORT || "3443", 10);
const CERT_DIR = path.join(__dirname, "..", "certs");
const KEY_PATH = path.join(CERT_DIR, "localhost-key.pem");
const CERT_PATH = path.join(CERT_DIR, "localhost-cert.pem");

function ensureCerts(): { key: string; cert: string } {
  if (!fs.existsSync(KEY_PATH) || !fs.existsSync(CERT_PATH)) {
    console.log("[Proxy] Generating self-signed TLS certs for localhost...");
    fs.mkdirSync(CERT_DIR, { recursive: true });

    try {
      execSync(
        `openssl req -x509 -newkey rsa:2048 -keyout ${KEY_PATH} -out ${CERT_PATH} -days 365 -nodes -subj "/CN=localhost"`,
        { stdio: "ignore" }
      );
      console.log("[Proxy] Certs generated successfully.");
    } catch {
      console.error(
        "[Proxy] openssl not found. Please generate certs manually:\n" +
        `  mkdir -p certs && openssl req -x509 -newkey rsa:2048 -keyout certs/localhost-key.pem -out certs/localhost-cert.pem -days 365 -nodes -subj "/CN=localhost"`
      );
      process.exit(1);
    }
  }
  return {
    key: fs.readFileSync(KEY_PATH, "utf8"),
    cert: fs.readFileSync(CERT_PATH, "utf8"),
  };
}

const { key, cert } = ensureCerts();
const proxy = http2.createSecureServer({ key, cert });

proxy.on("stream", (clientStream, headers) => {
  const method = headers[":method"] || "GET";
  const path = headers[":path"] || "/";
  const authority = headers[":authority"] || `localhost:${BACKEND_PORT}`;

  // Strip pseudo-headers before forwarding
  const fwdHeaders: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!k.startsWith(":")) fwdHeaders[k] = v;
  }
  fwdHeaders["host"] = authority;

  const backendReq = http.request(
    {
      hostname: "localhost",
      port: parseInt(BACKEND_PORT, 10),
      path,
      method: method as string,
      headers: fwdHeaders,
    },
    (backendRes) => {
      const responseHeaders: http2.OutgoingHttpHeaders = {
        ":status": backendRes.statusCode || 200,
      };

      // HTTP/1 connection-specific headers are forbidden in HTTP/2
      const forbidden = new Set([
        "connection", "keep-alive", "transfer-encoding", "upgrade",
        "proxy-connection", "proxy-authenticate", "te", "trailer",
      ]);

      for (const [k, v] of Object.entries(backendRes.headers)) {
        if (v !== undefined && !forbidden.has(k.toLowerCase())) {
          responseHeaders[k] = v;
        }
      }

      clientStream.respond(responseHeaders);
      backendRes.pipe(clientStream as unknown as NodeJS.WritableStream);
    }
  );

  backendReq.on("error", (err) => {
    console.error("[Proxy] Backend error:", err.message);
    try {
      clientStream.respond({ ":status": 502 });
      clientStream.end("Bad Gateway");
    } catch {
      // stream may already be closed
    }
  });

  clientStream.on("error", () => {
    backendReq.destroy();
  });

  clientStream.pipe(backendReq as unknown as NodeJS.WritableStream);
});

proxy.on("error", (err) => {
  console.error("[Proxy] Server error:", err.message);
});

proxy.listen(PROXY_PORT, () => {
  console.log(`[Proxy] HTTP/2 proxy listening on https://localhost:${PROXY_PORT}`);
  console.log(`[Proxy] Forwarding to Express backend on http://localhost:${BACKEND_PORT}`);
  console.log(`[Proxy] Open https://localhost:${PROXY_PORT} in your browser (accept the self-signed cert warning)`);
});

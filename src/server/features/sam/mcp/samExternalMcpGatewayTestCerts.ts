import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type TestCertBundle = {
  dir: string;
  caCert: string;
  leafA: { key: string; cert: string };
  leafB: { key: string; cert: string };
  wrongLeaf: { key: string; cert: string };
  cleanup: () => void;
};

function generateSignedLeaf(
  dir: string,
  name: string,
  san: string,
  caKey: string,
  caCert: string,
): { key: string; cert: string } {
  const keyPath = path.join(dir, `${name}.key`);
  const csrPath = path.join(dir, `${name}.csr`);
  const extPath = path.join(dir, `${name}.ext`);
  const certPath = path.join(dir, `${name}.crt`);
  fs.writeFileSync(extPath, `subjectAltName=${san}\n`);
  execFileSync("openssl", [
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    keyPath,
    "-subj",
    `/CN=${name}.local`,
    "-out",
    csrPath,
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    csrPath,
    "-CA",
    caCert,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    certPath,
    "-days",
    "2",
    "-extfile",
    extPath,
  ]);
  return {
    key: fs.readFileSync(keyPath, "utf8"),
    cert: fs.readFileSync(certPath, "utf8"),
  };
}

export function createGatewayTestCerts(): TestCertBundle {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sam-mcp-gw-certs-"));
  const caKey = path.join(dir, "ca.key");
  const caCertPath = path.join(dir, "ca.crt");
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    caKey,
    "-out",
    caCertPath,
    "-days",
    "2",
    "-subj",
    "/CN=SAM-MCP-Test-CA",
  ]);
  const leafA = generateSignedLeaf(
    dir,
    "mcp-a",
    "DNS:mcp-test.example",
    caKey,
    caCertPath,
  );
  const leafB = generateSignedLeaf(
    dir,
    "mcp-b",
    "DNS:mcp-b.example",
    caKey,
    caCertPath,
  );
  const wrongLeaf = generateSignedLeaf(
    dir,
    "wrong",
    "DNS:wrong.example",
    caKey,
    caCertPath,
  );
  return {
    dir,
    caCert: fs.readFileSync(caCertPath, "utf8"),
    leafA,
    leafB,
    wrongLeaf,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

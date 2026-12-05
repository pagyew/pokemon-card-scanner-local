import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { webcrypto, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const curve = { name: "ECDSA", namedCurve: "P-256" },
  signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
function dates(days) {
  return {
    notBefore: new Date(Date.now() - 300_000),
    notAfter: new Date(Date.now() + days * 86400000),
  };
}
async function keys() {
  return webcrypto.subtle.generateKey(curve, true, ["sign", "verify"]);
}
async function pem(key) {
  const bytes = Buffer.from(await webcrypto.subtle.exportKey("pkcs8", key)).toString("base64");
  return (
    "-----BEGIN PRIVATE KEY-----\n" +
    bytes.match(/.{1,64}/g).join("\n") +
    "\n-----END PRIVATE KEY-----\n"
  );
}
export async function certificates(directory, ip) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = (name) => path.join(directory, name);
  const caFile = file("pokelocal-ca.crt"),
    caKey = file("ca.key"),
    leaf = file("server.crt"),
    leafKey = file("server.key");
  if (existsSync(caFile) !== existsSync(caKey))
    throw Error("В папке TLS отсутствует часть локального удостоверяющего центра.");
  if (existsSync(leaf) && existsSync(leafKey) && existsSync(caFile)) {
    const cert = new X509Certificate(await readFile(leaf));
    if (
      cert.checkIP(ip) &&
      new Date(cert.validTo) > new Date(Date.now() + 86400000) &&
      cert.verify(new X509Certificate(await readFile(caFile)).publicKey)
    )
      return { cert: await readFile(leaf), key: await readFile(leafKey), caFile };
  }
  let ca, signingKey;
  if (existsSync(caFile)) {
    ca = new x509.X509Certificate(await readFile(caFile, "utf8"));
    const base64 = (await readFile(caKey, "utf8")).replace(/-----[^-]+-----|\s/g, "");
    signingKey = await webcrypto.subtle.importKey(
      "pkcs8",
      Buffer.from(base64, "base64"),
      curve,
      false,
      ["sign"],
    );
  } else {
    const pair = await keys();
    signingKey = pair.privateKey;
    ca = await x509.X509CertificateGenerator.createSelfSigned({
      name: "CN=Pokemon Card Scanner Local - personal CA",
      keys: pair,
      signingAlgorithm,
      ...dates(3650),
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(
          x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
          true,
        ),
      ],
    });
    await writeFile(caKey, await pem(signingKey), { flag: "wx", mode: 0o600 });
    await writeFile(caFile, ca.toString("pem"), { flag: "wx" });
  }
  const pair = await keys();
  const names = [
    { type: "dns", value: "localhost" },
    ...Array.from(new Set([ip, "127.0.0.1"]), (value) => ({ type: "ip", value })),
  ];
  const cert = await x509.X509CertificateGenerator.create({
    subject: "CN=Pokemon Card Scanner Local",
    issuer: ca.subject,
    publicKey: pair.publicKey,
    signingKey,
    signingAlgorithm,
    ...dates(180),
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.SubjectAlternativeNameExtension(names),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension(["1.3.6.1.5.5.7.3.1"]),
    ],
  });
  const key = await pem(pair.privateKey);
  await writeFile(leafKey, key, { mode: 0o600 });
  await writeFile(leaf, cert.toString("pem"));
  return { cert: cert.toString("pem"), key, caFile };
}
